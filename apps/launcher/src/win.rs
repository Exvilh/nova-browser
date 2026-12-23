//! The few Win32 calls NOVA needs.
use std::ffi::OsStr;
use std::fs::File;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::FromRawHandle;
use std::path::Path;

use sha2::{Digest, Sha256};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Cryptography::*;
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::NetworkManagement::IpHelper::*;
use windows_sys::Win32::Networking::WinSock::AF_INET;
use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{CreateMutexW, OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE};
use windows_sys::Win32::UI::HiDpi::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}

pub fn message_box(title: &str, text: &str) {
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_ICONERROR) };
}

pub fn notice(title: &str, text: &str) {
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_ICONINFORMATION) };
}
pub fn ask(title: &str, text: &str) -> bool {
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_ICONQUESTION | MB_YESNO) == IDYES }
}
/// For what cannot be undone: "no" is the default answer.
pub fn ask_no(title: &str, text: &str) -> bool {
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_ICONWARNING | MB_YESNO | MB_DEFBUTTON2) == IDYES }
}

/// Deletes a file shortly after this process ends.
pub fn delete_after_exit(file: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("cmd")
        .raw_arg(format!("/c ping -n 3 127.0.0.1 >nul & del \"{}\"", file.display()))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

/// Named mutex held for as long as a profile is in use.
pub struct SingleInstance(HANDLE);

impl SingleInstance {
    pub fn acquire(user_data: &Path) -> Option<Self> {
        Self::named(user_data, "")
    }
    /// Held while a new profile is being prepared.
    pub fn setup(user_data: &Path) -> Option<Self> {
        Self::named(user_data, "-setup")
    }
    fn named(user_data: &Path, suffix: &str) -> Option<Self> {
        let canonical = std::fs::canonicalize(user_data).unwrap_or_else(|_| user_data.into());
        let id = Sha256::digest(canonical.to_string_lossy().to_lowercase().as_bytes());
        let hex: String = id[..12].iter().map(|b| format!("{b:02x}")).collect();
        let name = wide(format!("Local\\NOVA-Browser-{hex}{suffix}"));
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            if handle.is_null() {
                return Some(Self(handle));
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                return None;
            }
            Some(Self(handle))
        }
    }
}

impl Drop for SingleInstance {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// A pipe whose `child` end is inheritable and given to the engine by number.
pub struct ChildPipe {
    pub ours: File,
    pub child: HANDLE,
}

/// Creates a pipe. With `child_reads`, the engine reads what we write.
pub fn child_pipe(child_reads: bool) -> std::io::Result<ChildPipe> {
    let (mut read, mut write): (HANDLE, HANDLE) = (std::ptr::null_mut(), std::ptr::null_mut());
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: 1,
    };
    unsafe {
        if CreatePipe(&mut read, &mut write, &attributes, 0) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let (child, ours) = if child_reads { (read, write) } else { (write, read) };
        SetHandleInformation(ours, HANDLE_FLAG_INHERIT, 0);
        Ok(ChildPipe { ours: File::from_raw_handle(ours as _), child })
    }
}

/// Encrypts for the current Windows user (DPAPI), or decrypts with `seal` false.
/// A copy of the profile is of no use on another computer or account.
pub fn protect(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
    let blob = |d: &[u8]| CRYPT_INTEGER_BLOB { cbData: d.len() as u32, pbData: d.as_ptr() as *mut u8 };
    let (input, purpose) = (blob(data), blob(b"NOVA Browser/secrets/v1"));
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let null = std::ptr::null_mut();
    unsafe {
        let ok = if seal {
            CryptProtectData(&input, std::ptr::null(), &purpose, null, null as _, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&input, null as _, &purpose, null, null as _, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err("Windows no pudo cifrar o descifrar el dato".into());
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Ok(bytes)
    }
}

/// (process, parent) of everything that runs now.
fn processes() -> Vec<(u32, u32)> {
    let mut list = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return list;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            list.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    list
}

/// Process at the other end of a loopback connection to `server_port`.
fn peer_process(client_port: u16, server_port: u16) -> Option<u32> {
    let mut size = 0u32;
    // The table can grow between the two calls, hence the attempts.
    for _ in 0..5 {
        let mut buffer = vec![0u64; size as usize / 8 + 1];
        size = (buffer.len() * 8) as u32;
        let table = buffer.as_mut_ptr() as *mut MIB_TCPTABLE_OWNER_PID;
        unsafe {
            match GetExtendedTcpTable(table as _, &mut size, 0, AF_INET as u32, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) {
                NO_ERROR => {
                    let rows = std::slice::from_raw_parts((*table).table.as_ptr(), (*table).dwNumEntries as usize);
                    let port = |p: u32| u16::from_be(p as u16);
                    return rows
                        .iter()
                        .find(|r| port(r.dwLocalPort) == client_port && port(r.dwRemotePort) == server_port)
                        .map(|r| r.dwOwningPid);
                }
                ERROR_INSUFFICIENT_BUFFER => size += 4096,
                _ => return None,
            }
        }
    }
    None
}

/// Whether a connection comes from this browser: its main process or one of its
/// children (network requests leave from a child). Another NOVA on the same
/// computer, maybe of another Windows user, has the same extension id.
pub fn is_from_process(client_port: u16, server_port: u16, pid: u32) -> bool {
    pid != 0
        && peer_process(client_port, server_port)
            .is_some_and(|peer| peer == pid || processes().contains(&(peer, pid)))
}

/// Chromium can restart itself (chrome://restart, a language change). The new
/// main process is a child of the old one and owns the profile's message window.
pub fn relaunched(old: u32, user_data: &Path) -> Option<u32> {
    let (class, title) = (wide("Chrome_MessageWindow"), wide(user_data));
    for _ in 0..50 {
        let children: Vec<u32> = processes().into_iter().filter(|p| p.1 == old).map(|p| p.0).collect();
        if children.is_empty() {
            return None;
        }
        let mut pid = 0;
        unsafe {
            let hwnd = FindWindowExW(HWND_MESSAGE, std::ptr::null_mut(), class.as_ptr(), title.as_ptr());
            if !hwnd.is_null() {
                GetWindowThreadProcessId(hwnd, &mut pid);
            }
        }
        if children.contains(&pid) {
            return Some(pid);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    None
}

pub fn wait_for(pid: u32) {
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            WaitForSingleObject(handle, INFINITE);
            CloseHandle(handle);
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn connections_are_traced_to_their_process() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let server = listener.local_addr().unwrap().port();
        let client = std::net::TcpStream::connect(("127.0.0.1", server)).unwrap();
        let port = client.local_addr().unwrap().port();
        let me = std::process::id();
        assert!(super::is_from_process(port, server, me));
        let parent = super::processes().iter().find(|p| p.0 == me).unwrap().1;
        assert!(super::is_from_process(port, server, parent));
        assert!(!super::is_from_process(port, server, 4));
        assert!(!super::is_from_process(port, server, 0));
    }

    #[test]
    fn protected_data_comes_back_and_is_unreadable() {
        let sealed = super::protect(b"secreto", true).unwrap();
        assert!(!sealed.windows(7).any(|w| w == b"secreto"));
        assert_eq!(super::protect(&sealed, false).unwrap(), b"secreto");
        assert!(super::protect(b"not sealed", false).is_err());
    }
}

/// A small notice for the first start, which takes a few seconds.
pub struct Splash(std::sync::mpsc::Receiver<isize>);

impl Splash {
    pub fn show(text: &'static str) -> Self {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let scale = |v: i32| v * GetDpiForSystem() as i32 / 96;
            let (w, h) = (scale(360), scale(96));
            let (x, y) = ((GetSystemMetrics(SM_CXSCREEN) - w) / 2, (GetSystemMetrics(SM_CYSCREEN) - h) / 2);
            let class = wide("NovaSplash");
            let module = GetModuleHandleW(std::ptr::null());
            let mut info: WNDCLASSW = std::mem::zeroed();
            info.lpfnWndProc = Some(splash_proc);
            info.hInstance = module;
            info.hCursor = LoadCursorW(std::ptr::null_mut(), IDC_APPSTARTING);
            info.hbrBackground = CreateSolidBrush(0x002a_1a12);
            info.lpszClassName = class.as_ptr();
            RegisterClassW(&info);
            let title = wide(text);
            let hwnd = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_TOPMOST, class.as_ptr(), title.as_ptr(), WS_POPUP | WS_VISIBLE, x, y, w, h, std::ptr::null_mut(), std::ptr::null_mut(), module, std::ptr::null());
            SetWindowRgn(hwnd, CreateRoundRectRgn(0, 0, w + 1, h + 1, scale(28), scale(28)), 1);
            let _ = tx.send(hwnd as isize);
            let mut message: MSG = std::mem::zeroed();
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&message);
            }
        });
        Self(rx)
    }
}

impl Drop for Splash {
    fn drop(&mut self) {
        if let Ok(hwnd) = self.0.recv() {
            unsafe { PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0) };
        }
    }
}

unsafe extern "system" fn splash_proc(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match message {
        WM_PAINT => {
            let mut paint: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(hwnd, &mut paint);
            let mut area: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut area);
            let mut text = [0u16; 128];
            let length = GetWindowTextW(hwnd, text.as_mut_ptr(), text.len() as i32);
            let size = -(15 * GetDpiForWindow(hwnd) as i32 / 96);
            let font = CreateFontW(size, 0, 0, 0, 500, 0, 0, 0, 1, 0, 0, 5, 0, wide("Segoe UI Variable Text").as_ptr());
            let old = SelectObject(dc, font as _);
            SetBkMode(dc, TRANSPARENT as i32);
            SetTextColor(dc, 0x00f5_ece8);
            DrawTextW(dc, text.as_mut_ptr(), length, &mut area, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            SelectObject(dc, old);
            DeleteObject(font as _);
            EndPaint(hwnd, &paint);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, message, w, l),
    }
}

pub fn close(handle: HANDLE) {
    unsafe { CloseHandle(handle) };
}

unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> BOOL {
    let out = &mut *(param as *mut (u32, Vec<HWND>));
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if pid == out.0 {
        let mut class = [0u16; 32];
        let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
        let class = String::from_utf16_lossy(&class[..n.max(0) as usize]);
        if class.starts_with("Chrome_WidgetWin_1") && IsWindowVisible(hwnd) != 0 {
            out.1.push(hwnd);
        }
    }
    1
}

/// Ends the browser the way a Windows log-off does: Chromium saves the whole
/// session, including every window, and exits.
pub fn end_session(pid: u32) -> bool {
    let mut found: (u32, Vec<HWND>) = (pid, Vec::new());
    unsafe {
        EnumWindows(Some(collect), &mut found as *mut _ as LPARAM);
        let Some(&hwnd) = found.1.first() else { return false };
        let mut result = 0usize;
        SendMessageTimeoutW(hwnd, WM_QUERYENDSESSION, 0, 0, SMTO_ABORTIFHUNG, 5000, &mut result);
        SendMessageTimeoutW(hwnd, WM_ENDSESSION, 1, 0, SMTO_ABORTIFHUNG, 5000, &mut result);
    }
    true
}

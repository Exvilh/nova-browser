//! Windows shell: registry values of the current user and shortcuts.
use std::ffi::c_void;
use std::path::{Path, PathBuf};

use windows_sys::core::{GUID, HRESULT};
use windows_sys::Win32::System::Com::*;
use windows_sys::Win32::System::Registry::*;
use windows_sys::Win32::UI::Shell::*;

use crate::win::wide;

pub fn set_value(key: &str, name: &str, value: &str) -> Result<(), String> {
    let data = wide(value);
    let status = unsafe {
        RegSetKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), REG_SZ, data.as_ptr() as _, (data.len() * 2) as u32)
    };
    (status == 0).then_some(()).ok_or_else(|| format!("No se pudo escribir en el registro (error {status})."))
}
/// Whether Windows asks applications to be dark.
pub fn dark_apps() -> bool {
    let (mut value, mut size) = (1u32, 4u32);
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER, key.as_ptr(), wide("AppsUseLightTheme").as_ptr(), RRF_RT_REG_DWORD,
            std::ptr::null_mut(), &mut value as *mut u32 as _, &mut size,
        )
    };
    status == 0 && value == 0
}
pub fn delete_key(key: &str) {
    unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(key).as_ptr()) };
}
pub fn delete_value(key: &str, name: &str) {
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr()) };
}
pub fn associations_changed() {
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
}

pub fn desktop() -> Option<PathBuf> {
    unsafe {
        let mut text: *mut u16 = std::ptr::null_mut();
        let ok = SHGetKnownFolderPath(&FOLDERID_Desktop, 0, std::ptr::null_mut(), &mut text) == 0;
        let path = ok.then(|| {
            let length = (0..).take_while(|i| *text.add(*i) != 0).count();
            PathBuf::from(String::from_utf16_lossy(std::slice::from_raw_parts(text, length)))
        });
        CoTaskMemFree(text as _);
        path
    }
}

const IID_SHELL_LINK: GUID = GUID::from_u128(0x000214f9_0000_0000_c000_000000000046);
const IID_PERSIST_FILE: GUID = GUID::from_u128(0x0000010b_0000_0000_c000_000000000046);

/// A COM object, called by position in its table of functions.
struct Com(*mut c_void);
impl Com {
    unsafe fn slot(&self, index: usize) -> *const c_void {
        *(*(self.0 as *const *const *const c_void)).add(index)
    }
    /// Calls a function that takes one text.
    unsafe fn text(&self, index: usize, value: &str) -> HRESULT {
        let f: unsafe extern "system" fn(*mut c_void, *const u16) -> HRESULT = std::mem::transmute(self.slot(index));
        f(self.0, wide(value).as_ptr())
    }
    unsafe fn query(&self, iid: &GUID) -> Option<Com> {
        let f: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT = std::mem::transmute(self.slot(0));
        let mut out = std::ptr::null_mut();
        (f(self.0, iid, &mut out) == 0).then_some(Com(out))
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        unsafe {
            let release: unsafe extern "system" fn(*mut c_void) -> u32 = std::mem::transmute(self.slot(2));
            release(self.0);
        }
    }
}

pub fn create_link(link: &Path, target: &Path, description: &str) -> Result<(), String> {
    const SET_DESCRIPTION: usize = 7;
    const SET_WORKING_DIRECTORY: usize = 9;
    const SET_PATH: usize = 20;
    const SAVE: usize = 6;
    let created = unsafe {
        CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        let mut out = std::ptr::null_mut();
        if CoCreateInstance(&ShellLink, std::ptr::null_mut(), CLSCTX_INPROC_SERVER, &IID_SHELL_LINK, &mut out) != 0 {
            return Err("No se pudo crear el acceso directo.".into());
        }
        let shell_link = Com(out);
        shell_link.text(SET_PATH, &target.display().to_string());
        shell_link.text(SET_DESCRIPTION, description);
        shell_link.text(SET_WORKING_DIRECTORY, &target.parent().unwrap_or(target).display().to_string());
        shell_link.query(&IID_PERSIST_FILE).is_some_and(|file| {
            let save: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> HRESULT = std::mem::transmute(file.slot(SAVE));
            save(file.0, wide(link).as_ptr(), 1) == 0
        })
    };
    created.then_some(()).ok_or_else(|| format!("No se pudo crear {}.", link.display()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn links_are_written() {
        let link = std::env::temp_dir().join(format!("nova-link-{}.lnk", std::process::id()));
        super::create_link(&link, &std::env::current_exe().unwrap(), "prueba").unwrap();
        let bytes = std::fs::read(&link).unwrap();
        assert_eq!(bytes[..4], [0x4c, 0, 0, 0]);
        std::fs::remove_file(link).unwrap();
    }
}

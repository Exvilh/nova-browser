//! Installer and uninstaller, for the current user and without administrator rights.
//!
//! NOVA-Setup.exe is this same program followed by the update package. A zip
//! file is read from its end, so the program can open itself as the package.
//!   NOVA-Setup.exe [--silent] [--dir=<folder>]
//!   nova.exe --uninstall [--silent] [--delete-profile]
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};

use crate::install::{valid_version, write_json, Install};
use crate::{shell, update, win};

const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\NOVA Browser";
const CLIENT: &str = r"Software\Clients\StartMenuInternet\NOVA Browser";
const PROG_ID: &str = "NOVAHTML";
const TITLE: &str = "NOVA Browser";
const LINK: &str = "NOVA Browser.lnk";

/// Version inside this program, if it is an installer.
pub fn embedded_version() -> Option<String> {
    let file = fs::File::open(std::env::current_exe().ok()?).ok()?;
    let mut zip = zip::ZipArchive::new(file).ok()?;
    let mut text = String::new();
    zip.by_name("nova.json").ok()?.read_to_string(&mut text).ok()?;
    let info: Value = serde_json::from_str(&text).ok()?;
    info["version"].as_str().filter(|v| valid_version(v)).map(String::from)
}

fn option(name: &str) -> Option<String> {
    std::env::args().skip(1).find_map(|a| a.strip_prefix(name).map(String::from))
}
fn flag(name: &str) -> bool {
    std::env::args().skip(1).any(|a| a == name)
}
fn finish(silent: bool, result: Result<(), String>) -> ! {
    if let Err(e) = &result {
        if silent {
            eprintln!("{e}");
        } else {
            win::message_box(TITLE, e);
        }
    }
    std::process::exit(result.is_err() as i32)
}

pub fn install(version: &str) -> ! {
    let silent = flag("--silent");
    let root = option("--dir=").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("Programs").join("NOVA")
    });
    if !silent && !win::ask(TITLE, &format!("Se instalará NOVA Browser {version} para tu usuario en:\n{}\n\n¿Continuar?", root.display())) {
        std::process::exit(0);
    }
    let splash = (!silent).then(|| win::Splash::show("Instalando NOVA…"));
    let result = copy(&root, version).and_then(|()| register(&root, version));
    drop(splash);
    if result.is_ok() && !silent {
        let _ = Command::new(root.join("nova.exe")).spawn();
    }
    finish(silent, result)
}

fn copy(root: &Path, version: &str) -> Result<(), String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("versions")).map_err(|e| format!("No se puede crear {}: {e}", root.display()))?;
    let old = Install::load(root).ok();
    if old.as_ref().is_some_and(|o| o.version == version && update::in_use(&o.dir())) {
        return Err("NOVA está abierto. Ciérralo y vuelve a ejecutar el instalador.".into());
    }
    update::unpack(&me, root, version)?;
    let dir = root.join("versions").join(version);
    let previous = old.map(|o| o.version).filter(|v| v != version);
    write_json(&root.join("current.json"), &json!({"version": version, "previous": previous, "trial": false})).map_err(|e| e.to_string())?;
    let launcher = root.join("nova.exe");
    if launcher.exists() {
        Install::load(root)?.sync_launcher();
    } else {
        fs::copy(dir.join("nova.exe"), &launcher).map_err(|e| e.to_string())?;
    }
    for name in ["LICENSE", "NOTICE.md"] {
        let _ = fs::copy(dir.join(name), root.join(name));
    }
    Ok(())
}

fn links() -> Vec<PathBuf> {
    let menu = std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(r"Microsoft\Windows\Start Menu\Programs"));
    menu.into_iter().chain(shell::desktop()).map(|d| d.join(LINK)).collect()
}

fn register(root: &Path, version: &str) -> Result<(), String> {
    let exe = root.join("nova.exe");
    let (exe_text, icon) = (exe.display().to_string(), format!("{},0", exe.display()));
    let open = format!("\"{exe_text}\" --single-argument %1");
    let mut values: Vec<(String, &str, String)> = vec![
        (UNINSTALL.into(), "DisplayName", TITLE.into()),
        (UNINSTALL.into(), "DisplayVersion", version.into()),
        (UNINSTALL.into(), "Publisher", "NOVA Browser contributors".into()),
        (UNINSTALL.into(), "DisplayIcon", icon.clone()),
        (UNINSTALL.into(), "InstallLocation", root.display().to_string()),
        (UNINSTALL.into(), "UninstallString", format!("\"{exe_text}\" --uninstall")),
        (UNINSTALL.into(), "QuietUninstallString", format!("\"{exe_text}\" --uninstall --silent")),
        // What Windows needs to offer NOVA as the default browser. The user decides.
        (format!(r"Software\Classes\{PROG_ID}"), "", "Documento de NOVA".into()),
        (format!(r"Software\Classes\{PROG_ID}\DefaultIcon"), "", icon.clone()),
        (format!(r"Software\Classes\{PROG_ID}\shell\open\command"), "", open),
        (CLIENT.into(), "", TITLE.into()),
        (format!(r"{CLIENT}\DefaultIcon"), "", icon.clone()),
        (format!(r"{CLIENT}\shell\open\command"), "", format!("\"{exe_text}\"")),
        (format!(r"{CLIENT}\Capabilities"), "ApplicationName", TITLE.into()),
        (format!(r"{CLIENT}\Capabilities"), "ApplicationIcon", icon),
        (format!(r"{CLIENT}\Capabilities"), "ApplicationDescription", "Navegador privado y personalizable basado en Chromium.".into()),
        (r"Software\RegisteredApplications".into(), TITLE, format!(r"{CLIENT}\Capabilities")),
    ];
    for scheme in ["http", "https"] {
        values.push((format!(r"{CLIENT}\Capabilities\URLAssociations"), scheme, PROG_ID.into()));
    }
    for kind in [".htm", ".html", ".pdf", ".svg", ".webp", ".xhtml"] {
        values.push((format!(r"{CLIENT}\Capabilities\FileAssociations"), kind, PROG_ID.into()));
    }
    for (key, name, value) in &values {
        shell::set_value(key, name, value)?;
    }
    for link in links() {
        shell::create_link(&link, &exe, "Navegar con NOVA")?;
    }
    shell::associations_changed();
    Ok(())
}

pub fn uninstall() -> ! {
    let silent = flag("--silent");
    let me = std::env::current_exe().unwrap_or_default();
    // A running program cannot delete its own folder, so a copy does the work.
    let Some(root) = option("--from=").map(PathBuf::from) else {
        let root = me.parent().map(Path::to_path_buf).unwrap_or_default();
        if !silent && !win::ask(TITLE, "¿Quitar NOVA Browser de este equipo?") {
            std::process::exit(0);
        }
        let mut args = vec!["--uninstall".to_string(), format!("--from={}", root.display())];
        let delete = flag("--delete-profile")
            || !silent && win::ask_no(TITLE, "¿Borrar también tu perfil: marcadores, historial, temas y ajustes?\n\nNo se puede deshacer.");
        args.extend(delete.then(|| "--delete-profile".into()));
        args.extend(silent.then(|| "--silent".into()));
        let copy = std::env::temp_dir().join(format!("nova-uninstall-{}.exe", std::process::id()));
        let started = fs::copy(&me, &copy).and_then(|_| Command::new(&copy).args(args).spawn());
        finish(silent, started.map(drop).map_err(|e| e.to_string()));
    };

    let result = remove(&root, flag("--delete-profile"));
    if result.is_ok() && !silent {
        win::notice(TITLE, "NOVA Browser se ha quitado de este equipo.");
    }
    win::delete_after_exit(&me);
    finish(silent, result)
}

fn remove(root: &Path, profile: bool) -> Result<(), String> {
    // Only a folder that holds an installation is ever deleted, and only NOVA's part of it.
    let install = Install::load(root).map_err(|_| format!("No hay una instalación de NOVA en {}.", root.display()))?;
    for attempt in 0.. {
        if !update::in_use(&install.dir()) && fs::remove_file(root.join("nova.exe")).is_ok() {
            break;
        }
        if attempt == 40 {
            return Err("NOVA está abierto. Ciérralo y vuelve a intentarlo.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    for key in [UNINSTALL.to_string(), CLIENT.to_string(), format!(r"Software\Classes\{PROG_ID}")] {
        shell::delete_key(&key);
    }
    shell::delete_value(r"Software\RegisteredApplications", TITLE);
    for link in links() {
        let _ = fs::remove_file(link);
    }
    shell::associations_changed();
    fs::remove_dir_all(root.join("versions")).map_err(|e| e.to_string())?;
    for name in ["current.json", "nova.old.exe", "LICENSE", "NOTICE.md"] {
        let _ = fs::remove_file(root.join(name));
    }
    let _ = fs::remove_dir(root); // stays if the user kept something there
    if profile {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let _ = fs::remove_dir_all(PathBuf::from(local).join("NOVA").join("User Data"));
        }
    }
    Ok(())
}

//! NOVA host process.
//!
//! Starts the Chromium engine with the NOVA components and stays alive next to
//! it, serving the loopback API that the NOVA pages and the extension store use.
#![windows_subsystem = "windows"]

mod install;
mod look;
mod prefs;
mod provision;
mod server;
mod setup;
mod shell;
mod store;
mod update;
mod widevine;
mod win;
mod window;

use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use install::Install;

/// Id derived from the `key` in extensions/nova/manifest.json.
pub const NOVA_EXTENSION_ID: &str = env!("NOVA_EXTENSION_ID");

/// The engine's own updater would replace NOVA with another browser. It is given an
/// address of this computer where nothing answers.
const NO_ENGINE_UPDATES: &str = "--custom-update-server-url=http://127.0.0.1:9/";

struct Cli {
    user_data: PathBuf,
    engine_args: Vec<String>,
}

fn parse_cli(install_root: &Path) -> Cli {
    let mut user_data = None;
    let mut engine_args = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--single-argument" {
            // How Windows hands over a link: the rest is one address, never a switch.
            let page = args.by_ref().collect::<Vec<_>>().join(" ");
            if !page.is_empty() && !page.starts_with('-') {
                engine_args.push(page);
            }
        } else if let Some(v) = arg.strip_prefix("--nova-user-data=") {
            user_data = Some(PathBuf::from(v));
        } else if arg.starts_with("--user-data-dir=") || arg.starts_with("--load-extension=") || arg.starts_with("--custom-") {
            // Owned by NOVA: a shortcut must not be able to swap these.
        } else {
            engine_args.push(arg);
        }
    }
    let user_data = user_data.unwrap_or_else(|| {
        if install_root.join("portable.flag").exists() {
            install_root.join("data")
        } else {
            let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default();
            local.join("NOVA").join("User Data")
        }
    });
    Cli { user_data, engine_args }
}

/// Opens pages in the running browser: Chromium passes them to its main process.
pub fn open_pages(install: &Install, user_data: &Path, pages: &[String]) {
    if !pages.is_empty() {
        let _ = engine_command(install, user_data).args(pages).spawn();
    }
}

fn engine_command(install: &Install, user_data: &Path) -> Command {
    let mut extensions = ["ublock", "nova-dark", "nova"].map(|n| install.extension(n).display().to_string()).to_vec();
    extensions.extend(window::theme(user_data).map(|t| t.display().to_string()));
    let mut cmd = Command::new(install.engine_exe());
    cmd.arg(format!("--user-data-dir={}", user_data.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg(NO_ENGINE_UPDATES)
        .arg(format!("--load-extension={}", extensions.join(",")))
        .arg(format!("--custom-ntp=chrome-extension://{NOVA_EXTENSION_ID}/newtab.html"));
    cmd
}

fn fail(message: &str) -> ! {
    win::message_box("NOVA Browser", message);
    std::process::exit(1)
}

fn main() {
    if std::env::args().skip(1).any(|a| a == "--uninstall") {
        setup::uninstall();
    }
    if let Some(version) = setup::embedded_version() {
        setup::install(&version);
    }
    let root = match std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        Some(r) => r,
        None => fail("No se pudo localizar la carpeta de instalación."),
    };
    let cli = parse_cli(&root);
    if let Err(e) = std::fs::create_dir_all(&cli.user_data) {
        fail(&format!("No se puede crear el perfil en {}: {e}", cli.user_data.display()));
    }

    let mut install = match Install::load(&root) {
        Ok(i) => i,
        Err(e) => fail(&format!("La instalación de NOVA está incompleta: {e}")),
    };

    // One host per profile. Chromium hands the arguments to the running browser.
    let _guard = match win::SingleInstance::acquire(&cli.user_data) {
        Some(g) => g,
        None => {
            // While a new profile is being prepared there is no browser to talk to yet.
            if win::SingleInstance::setup(&cli.user_data).is_none() {
                return;
            }
            let _ = engine_command(&install, &cli.user_data).args(&cli.engine_args).spawn();
            return;
        }
    };
    install.sync_launcher();

    let state = Arc::new(server::State::new(cli.user_data.clone(), install.clone()));
    let port = match server::start(state.clone()) {
        Ok(p) => p,
        Err(e) => fail(&format!("No se pudo iniciar el servicio local de NOVA: {e}")),
    };

    let mut extra = cli.engine_args;
    let mut first = true;
    loop {
        if prefs::is_new_profile(&cli.user_data) {
            prefs::seed(&cli.user_data);
        }
        // Services must point at this process before any engine start.
        prefs::set_services_origin(&cli.user_data, port);
        prefs::apply_pending(&cli.user_data);
        window::prepare(&cli.user_data);
        look::wear(&install.dir().join("engine"), prefs::wants_original_engine(&cli.user_data));

        if provision::needed(&cli.user_data) {
            let _setup = win::SingleInstance::setup(&cli.user_data);
            let _splash = win::Splash::show("Preparando NOVA…");
            match provision::run(engine_command(&install, &cli.user_data), &cli.user_data) {
                Ok(()) => provision::mark_done(&cli.user_data),
                // Not fatal: the browser works, and the next start tries again.
                Err(e) => drop(std::fs::write(cli.user_data.join("nova-provision-error.txt"), e)),
            }
        }

        // The engine opens its first tab before extensions are in place. It gets a
        // blank page, which the NOVA extension swaps for the start page, or for the
        // pages asked for, so that no site loads before the blocker does.
        let ordinary = |a: &String| a != "--restore-last-session" && a != "--incognito" && !a.starts_with("--app");
        if extra.iter().all(ordinary) && prefs::starts_with_new_tab(&cli.user_data) {
            let (switches, mut pages): (Vec<_>, Vec<_>) = extra.into_iter().partition(|a| a.starts_with("--"));
            pages.retain(|p| p != "about:blank"); // ours, from an attempt that was rolled back
            extra = switches;
            extra.push("about:blank".into());
            if !pages.is_empty() {
                *state.held.lock().unwrap() = pages;
                // Whatever happens to the extension, the pages do open.
                let state = state.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(20));
                    state.release_pages();
                });
            }
        }

        if std::mem::take(&mut first) {
            provision::retry_lists_later(cli.user_data.clone());
            update::keep_updated(state.clone());
        }

        let started = Instant::now();
        let child: std::io::Result<Child> =
            engine_command(&install, &cli.user_data).args(&extra).spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(e) => match install.roll_back() {
                Ok(previous) if install.trial => {
                    install = previous;
                    state.set_install(install.clone());
                    continue;
                }
                _ => fail(&format!("No se pudo iniciar el motor Chromium: {e}")),
            },
        };
        state.engine_pid.store(child.id(), Ordering::SeqCst);
        let mut status = child.wait();
        let mut last = child.id();
        while !state.restart.load(Ordering::SeqCst) {
            let Some(next) = win::relaunched(last, &cli.user_data) else { break };
            state.engine_pid.store(next, Ordering::SeqCst);
            win::wait_for(next);
            last = next;
            status = Ok(Default::default());
        }
        state.engine_pid.store(0, Ordering::SeqCst);

        if state.restart.swap(false, Ordering::SeqCst) {
            extra = vec!["--restore-last-session".into()];
            if let Ok(fresh) = Install::load(&root) {
                install = fresh;
                state.set_install(install.clone());
            }
            continue;
        }

        // A new version that dies right after starting is rolled back once.
        let crashed = status.map(|s| !s.success()).unwrap_or(true);
        if install.trial && crashed && started.elapsed() < Duration::from_secs(20) {
            if let Ok(previous) = install.roll_back() {
                install = previous;
                state.set_install(install.clone());
                continue;
            }
        }
        if install.trial && !crashed {
            install.confirm();
        }
        break;
    }
}

//! NOVA's defaults and the window settings that NOVA Studio can change.
//!
//! Chromium only reads these files at startup, so changes made while it runs
//! are queued in `nova-pending.json` and written before the next start.
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::install::{read_json, write_json};

#[derive(Clone, Copy, PartialEq)]
enum File {
    Profile,
    LocalState,
    /// NOVA's own: Chromium never sees it.
    Window,
}

#[derive(Clone, Copy)]
enum Kind {
    Bool,
    Int(i64, i64),
    OneOf(&'static [&'static str]),
    HttpsTemplate,
}

struct Setting {
    name: &'static str,
    file: File,
    path: &'static str,
    kind: Kind,
}

const fn s(name: &'static str, file: File, path: &'static str, kind: Kind) -> Setting {
    Setting { name, file, path, kind }
}

/// Everything the NOVA pages may change. Nothing else is writable.
const SETTINGS: &[Setting] = &[
    s("layout", File::Profile, "helium.browser.layout", Kind::Int(0, 3)),
    // The engine hides its own bar, and NOVA draws one over the page (bar.ts).
    s("floatingBar", File::Profile, "helium.browser.zen_mode", Kind::Bool),
    s("centeredAddressBar", File::Profile, "helium.browser.centered_location_bar", Kind::Bool),
    s("minimalAddressBar", File::Profile, "helium.browser.minimal_location_bar", Kind::Bool),
    s("roundedFrame", File::Profile, "helium.browser.rounded_frame", Kind::Bool),
    s("tabsOnRight", File::Profile, "helium.browser.vertical_right_aligned", Kind::Bool),
    s("backButton", File::Profile, "helium.browser.show_back_button", Kind::Bool),
    s("reloadButton", File::Profile, "helium.browser.show_reload_button", Kind::Bool),
    s("avatarButton", File::Profile, "helium.browser.show_avatar_button", Kind::Bool),
    s("extensionsButton", File::Profile, "helium.browser.show_extensions_button", Kind::Bool),
    s("mediaButton", File::Profile, "helium.browser.show_media_button", Kind::Bool),
    s("homeButton", File::Profile, "browser.show_home_button", Kind::Bool),
    s("bookmarksBar", File::Profile, "bookmark_bar.show_on_all_tabs", Kind::Bool),
    s("progressBar", File::Profile, "helium.browser.show_progress_bar", Kind::Bool),
    s("colorScheme", File::Profile, "browser.theme.color_scheme2", Kind::Int(0, 2)),
    // A signed 32-bit ARGB value, as Chromium stores colours.
    s("accent", File::Profile, "browser.theme.user_color2", Kind::Int(i32::MIN as i64, i32::MAX as i64)),
    s("grayscale", File::Profile, "browser.theme.is_grayscale2", Kind::Bool),
    s("fingerprintNoise", File::Profile, "helium.noise.enabled", Kind::Bool),
    s("globalPrivacyControl", File::Profile, "helium.global_privacy_control", Kind::Bool),
    s("httpsOnly", File::Profile, "https_only_mode_enabled", Kind::Bool),
    s("extensionStore", File::Profile, "helium.services.ext_proxy", Kind::Bool),
    s("windowGlass", File::Window, "glass", Kind::Bool),
    s("originalEngine", File::Window, "originalEngine", Kind::Bool),
    s("protectedContent", File::LocalState, "helium.protected_content_enabled", Kind::Bool),
    s("density", File::LocalState, "helium.browser.ui_density", Kind::Int(0, 1)),
    s("dohMode", File::LocalState, "dns_over_https.mode", Kind::OneOf(&["off", "automatic", "secure"])),
    s("dohTemplate", File::LocalState, "dns_over_https.templates", Kind::HttpsTemplate),
    s("memorySaver", File::LocalState, "performance_tuning.high_efficiency_mode.state", Kind::Int(0, 2)),
    s("hardwareAcceleration", File::LocalState, "hardware_acceleration_mode.enabled", Kind::Bool),
];

fn profile_file(user_data: &Path) -> PathBuf {
    user_data.join("Default").join("Preferences")
}
fn file_path(user_data: &Path, file: File) -> PathBuf {
    match file {
        File::Profile => profile_file(user_data),
        File::LocalState => user_data.join("Local State"),
        File::Window => user_data.join("nova-window.json"),
    }
}
fn pending_path(user_data: &Path) -> PathBuf {
    user_data.join("nova-pending.json")
}

fn set_path(root: &mut Value, path: &str, value: Value) {
    let mut node = root;
    for part in path.split('.') {
        if !node.is_object() {
            *node = json!({});
        }
        node = node.as_object_mut().unwrap().entry(part).or_insert(Value::Null);
    }
    *node = value;
}

fn get_path<'a>(root: &'a Value, path: &str) -> &'a Value {
    path.split('.').fold(root, |node, part| &node[part])
}

fn valid(kind: Kind, value: &Value) -> bool {
    match kind {
        Kind::Bool => value.is_boolean(),
        Kind::Int(min, max) => value.as_i64().is_some_and(|v| (min..=max).contains(&v)),
        Kind::OneOf(options) => value.as_str().is_some_and(|v| options.contains(&v)),
        Kind::HttpsTemplate => value.as_str().is_some_and(|v| {
            v.is_empty() || (v.starts_with("https://") && v.len() < 512 && !v.contains(char::is_whitespace))
        }),
    }
}

pub fn is_new_profile(user_data: &Path) -> bool {
    !profile_file(user_data).exists()
}

/// Whether the browser would open on a new tab, and not on the last session or
/// on pages of the user's choice (1 and 4 in Chromium's own numbering).
pub fn starts_with_new_tab(user_data: &Path) -> bool {
    ["Secure Preferences", "Preferences"].iter().all(|name| {
        let prefs = read_json(&user_data.join("Default").join(name)).unwrap_or_default();
        !matches!(get_path(&prefs, "session.restore_on_startup").as_i64(), Some(1 | 4))
    })
}

/// Defaults for a new profile. Users can change all of them afterwards.
pub fn seed(user_data: &Path) {
    let _ = fs::create_dir_all(user_data.join("Default"));
    let profile = json!({
        "helium": {
            "completed_onboarding": true,
            "browser": {
                "layout": 3,
                "centered_location_bar": true,
                "minimal_location_bar": true,
                "rounded_frame": false,
                "show_avatar_button": false,
                "default_browser_infobar_rejected": true
            },
            "noise": {"enabled": true},
            "global_privacy_control": true,
            // Everything that would contact Helium's own servers stays off.
            // The store proxy is served by NOVA on this computer.
            "services": {
                "enabled": true,
                "user_consented": true,
                "disable_schema_alerts": true,
                "schema_version": 1,
                "ext_proxy": true,
                "spellcheck_files": true,
                "bangs": false,
                "browser_updates": false,
                "ublock_assets": false,
                "web_push": false,
                "connectivity_check": false
            }
        },
        "https_only_mode_enabled": true,
        "profile": {"cookie_controls_mode": 1, "name": "NOVA"}
    });
    let local_state = json!({
        "dns_over_https": {"mode": "secure", "templates": "https://dns.quad9.net/dns-query"},
        "helium": {"browser": {"ui_density": 1}},
        "performance_tuning": {"high_efficiency_mode": {"state": 2}}
    });
    let _ = write_json(&profile_file(user_data), &profile);
    let local_state_path = user_data.join("Local State");
    if !local_state_path.exists() {
        let _ = write_json(&local_state_path, &local_state);
    }
}

fn edit(path: &Path, change: impl FnOnce(&mut Value)) -> std::io::Result<()> {
    // An unreadable file is left alone: Chromium has its own recovery.
    let Some(mut root) = read_json(path) else { return Ok(()) };
    let before = root.clone();
    change(&mut root);
    if root == before {
        return Ok(());
    }
    write_json(path, &root)
}

pub fn set_services_origin(user_data: &Path, port: u16) {
    let local = read_json(&file_path(user_data, File::LocalState)).unwrap_or(Value::Null);
    let protected = get_path(&local, "helium.protected_content_enabled").as_bool().unwrap_or(true);
    let _ = edit(&profile_file(user_data), |root| {
        set_path(root, "helium.services.origin_override", json!(format!("http://127.0.0.1:{port}")));
        // The engine only installs Widevine while its updates are on. Its own updater,
        // which the same switch wakes, is sent to an empty address by NO_ENGINE_UPDATES.
        set_path(root, "helium.services.browser_updates", json!(protected));
        if get_path(root, "helium.services.schema_version").as_i64().unwrap_or(0) < 1 {
            set_path(root, "helium.services.schema_version", json!(1));
        }
    });
}

/// Whether the engine must run with its own signed files (look.rs).
pub fn wants_original_engine(user_data: &Path) -> bool {
    read_json(&file_path(user_data, File::Window)).is_some_and(|w| w["originalEngine"] == true)
}

/// What decides how the window's glass is drawn.
pub struct Look {
    pub theme: String,
    pub own_colour: bool,
    pub scheme: i64,
    pub layout: i64,
    /// Back, forward and reload, or 0 when their places are not the usual ones.
    pub buttons: i64,
    pub rounded: bool,
    pub spacious: bool,
}

pub fn look(user_data: &Path) -> Look {
    let p = read_json(&profile_file(user_data)).unwrap_or(Value::Null);
    let local = read_json(&file_path(user_data, File::LocalState)).unwrap_or(Value::Null);
    let is = |path: &str, usual: bool| get_path(&p, path).as_bool().unwrap_or(usual);
    let usual = is("helium.browser.show_back_button", true)
        && !is("browser.show_home_button", false);
    Look {
        theme: get_path(&p, "extensions.theme.id").as_str().unwrap_or("").into(),
        own_colour: get_path(&p, "browser.theme.user_color2").as_i64().unwrap_or(0) != 0 && !is("browser.theme.is_grayscale2", false),
        scheme: get_path(&p, "browser.theme.color_scheme2").as_i64().unwrap_or(0),
        layout: get_path(&p, "helium.browser.layout").as_i64().unwrap_or(0),
        spacious: get_path(&local, "helium.browser.ui_density").as_i64() == Some(1),
        rounded: is("helium.browser.rounded_frame", true),
        buttons: if usual { 2 + is("helium.browser.show_reload_button", true) as i64 } else { 0 },
    }
}

/// The bar of a new profile, for one made by an older version: the page reaches the
/// edges of the window, the address shows only the site and the bar has room around
/// its capsules. What the user had already chosen stays.
pub fn new_bar(user_data: &Path, first_glass: bool) {
    let _ = edit(&profile_file(user_data), |root| {
        if first_glass {
            set_path(root, "helium.browser.rounded_frame", json!(false));
        }
        // Stored only once it has been changed by hand.
        if get_path(root, "helium.browser.minimal_location_bar").is_null() {
            set_path(root, "helium.browser.minimal_location_bar", json!(true));
        }
        // NOVA 0.1.4 turned its floating bar on by itself. Now it is a choice.
        set_path(root, "helium.browser.zen_mode", json!(false));
    });
    let _ = edit(&file_path(user_data, File::LocalState), |root| {
        if get_path(root, "helium.browser.ui_density").is_null() {
            set_path(root, "helium.browser.ui_density", json!(1));
        }
    });
}

/// Back to Chromium's own look, in grey unless there is a colour.
pub fn forget_theme(user_data: &Path) {
    let _ = edit(&profile_file(user_data), |root| {
        set_path(root, "extensions.theme", json!({}));
        if get_path(root, "browser.theme.user_color2").as_i64().unwrap_or(0) == 0 {
            set_path(root, "browser.theme.is_grayscale2", json!(true));
        }
    });
}

pub fn apply_pending(user_data: &Path) {
    let path = pending_path(user_data);
    let Some(Value::Object(pending)) = read_json(&path) else { return };
    let mut ok = true;
    let window = file_path(user_data, File::Window);
    if !window.exists() {
        let _ = write_json(&window, &json!({}));
    }
    for file in [File::Profile, File::LocalState, File::Window] {
        ok &= edit(&file_path(user_data, file), |root| {
            for setting in SETTINGS.iter().filter(|s| s.file == file) {
                if let Some(value) = pending.get(setting.name).filter(|v| valid(setting.kind, v)) {
                    set_path(root, setting.path, value.clone());
                }
            }
        })
        .is_ok();
    }
    if ok {
        let _ = fs::remove_file(path);
    }
}

/// Current values, with queued changes on top, and whether any are queued.
pub fn read(user_data: &Path) -> Value {
    let profile = read_json(&file_path(user_data, File::Profile)).unwrap_or(Value::Null);
    let local = read_json(&file_path(user_data, File::LocalState)).unwrap_or(Value::Null);
    let window = read_json(&file_path(user_data, File::Window)).unwrap_or(Value::Null);
    let pending = read_json(&pending_path(user_data)).unwrap_or(json!({}));
    let mut values = Map::new();
    for setting in SETTINGS {
        let root = match setting.file {
            File::Profile => &profile,
            File::LocalState => &local,
            File::Window => &window,
        };
        let value = pending.get(setting.name).unwrap_or_else(|| get_path(root, setting.path));
        values.insert(setting.name.into(), value.clone());
    }
    json!({"values": values, "pending": pending.as_object().map_or(0, Map::len)})
}

/// Queues changes. Unknown names or invalid values reject the whole request.
pub fn queue(user_data: &Path, changes: &Value) -> Result<(), String> {
    let changes = changes.as_object().ok_or("se esperaba un objeto")?;
    for (name, value) in changes {
        let setting = SETTINGS.iter().find(|s| s.name == name).ok_or(format!("ajuste desconocido: {name}"))?;
        if !valid(setting.kind, value) {
            return Err(format!("valor no válido para {name}"));
        }
    }
    let path = pending_path(user_data);
    let mut pending = read_json(&path).filter(Value::is_object).unwrap_or(json!({}));
    for (name, value) in changes {
        pending[name] = value.clone();
    }
    write_json(&path, &pending).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nova-prefs-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn seed_keeps_helium_servers_off() {
        let d = temp("seed");
        seed(&d);
        set_services_origin(&d, 47811);
        let p = read_json(&profile_file(&d)).unwrap();
        let services = &p["helium"]["services"];
        assert_eq!(services["origin_override"], "http://127.0.0.1:47811");
        for off in ["bangs", "ublock_assets", "web_push", "connectivity_check"] {
            assert_eq!(services[off], false, "{off}");
        }
        // Widevine needs the engine's updates; without protected video they go off again.
        assert_eq!(services["browser_updates"], true);
        queue(&d, &json!({"protectedContent": false})).unwrap();
        apply_pending(&d);
        set_services_origin(&d, 47811);
        assert_eq!(read_json(&profile_file(&d)).unwrap()["helium"]["services"]["browser_updates"], false);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn queued_changes_reach_the_right_file() {
        let d = temp("queue");
        seed(&d);
        queue(&d, &json!({"layout": 1, "dohMode": "off"})).unwrap();
        assert_eq!(read(&d)["values"]["layout"], 1);
        assert_eq!(read(&d)["pending"], 2);
        assert_eq!(read_json(&profile_file(&d)).unwrap()["helium"]["browser"]["layout"], 3);
        apply_pending(&d);
        assert_eq!(read(&d)["pending"], 0);
        assert_eq!(read_json(&profile_file(&d)).unwrap()["helium"]["browser"]["layout"], 1);
        assert_eq!(read_json(&d.join("Local State")).unwrap()["dns_over_https"]["mode"], "off");
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn the_original_engine_is_only_used_when_asked() {
        let d = temp("engine");
        seed(&d);
        assert!(!wants_original_engine(&d));
        queue(&d, &json!({"originalEngine": true})).unwrap();
        apply_pending(&d);
        assert!(wants_original_engine(&d));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn rejects_unknown_and_invalid_settings() {
        let d = temp("reject");
        seed(&d);
        for bad in [
            json!({"extensions.settings": {}}),
            json!({"layout": 9}),
            json!({"layout": "1"}),
            json!({"dohMode": "plain"}),
            json!({"dohTemplate": "http://insecure.example/dns"}),
            json!([1]),
        ] {
            assert!(queue(&d, &bad).is_err(), "{bad}");
        }
        assert!(!pending_path(&d).exists());
        fs::remove_dir_all(d).unwrap();
    }
}

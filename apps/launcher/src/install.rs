//! Installed versions.
//!
//! <root>/nova.exe              this process
//! <root>/current.json          {"version", "previous", "trial"}
//! <root>/versions/<v>/         engine/, extensions/, nova.exe, nova.json
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

#[derive(Clone)]
pub struct Install {
    pub root: PathBuf,
    pub version: String,
    pub previous: Option<String>,
    /// The version has not completed a clean run yet.
    pub trial: bool,
    pub info: Value,
}

pub fn read_json(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// Replaces a file without ever leaving a half-written one behind.
pub fn write_json(path: &Path, value: &Value) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec(value)?)?;
    fs::rename(&tmp, path)
}

/// Versions become folder names, so only plain ones are accepted.
pub fn valid_version(v: &str) -> bool {
    !v.is_empty()
        && v.len() < 32
        && v.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

impl Install {
    pub fn load(root: &Path) -> Result<Self, String> {
        let current = read_json(&root.join("current.json")).ok_or("falta current.json")?;
        let version = current["version"].as_str().unwrap_or_default().to_string();
        let previous = current["previous"].as_str().map(str::to_string);
        let trial = current["trial"].as_bool().unwrap_or(false);
        let build = |version: String, previous, trial| -> Option<Self> {
            if !valid_version(&version) {
                return None;
            }
            let dir = root.join("versions").join(&version);
            let info = read_json(&dir.join("nova.json"))?;
            dir.join("engine").join("chrome.exe").exists().then(|| Self {
                root: root.into(),
                version,
                previous,
                trial,
                info,
            })
        };
        build(version, previous.clone(), trial)
            .or_else(|| build(previous?, None, false))
            .ok_or_else(|| "no hay ninguna versión utilizable".into())
    }

    pub fn dir(&self) -> PathBuf {
        self.root.join("versions").join(&self.version)
    }
    pub fn engine_exe(&self) -> PathBuf {
        self.dir().join("engine").join("chrome.exe")
    }
    pub fn extension(&self, name: &str) -> PathBuf {
        self.dir().join("extensions").join(name)
    }

    fn save(&self) -> std::io::Result<()> {
        write_json(
            &self.root.join("current.json"),
            &json!({"version": self.version, "previous": self.previous, "trial": self.trial}),
        )
    }

    /// Makes an unpacked version the one used from the next start.
    pub fn activate(root: &Path, version: &str) -> std::io::Result<()> {
        let old = read_json(&root.join("current.json")).unwrap_or(Value::Null);
        write_json(
            &root.join("current.json"),
            &json!({"version": version, "previous": old["version"], "trial": true}),
        )
    }

    pub fn confirm(&mut self) {
        self.trial = false;
        let _ = self.save();
        self.prune();
    }

    pub fn roll_back(&self) -> Result<Self, String> {
        let previous = self.previous.clone().ok_or("no hay versión anterior")?;
        write_json(
            &self.root.join("current.json"),
            &json!({"version": previous, "previous": null, "trial": false, "rolledBackFrom": self.version}),
        )
        .map_err(|e| e.to_string())?;
        Self::load(&self.root)
    }

    /// Keeps the running version and the one to go back to.
    fn prune(&self) {
        let Ok(entries) = fs::read_dir(self.root.join("versions")) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let keep = name == self.version || Some(&name) == self.previous.as_ref();
            if !keep && valid_version(name.trim_end_matches(".partial")) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    /// Each version carries its launcher; a running exe can be renamed but not
    /// overwritten.
    pub fn sync_launcher(&self) {
        let bundled = self.dir().join("nova.exe");
        let current = self.root.join("nova.exe");
        let old = self.root.join("nova.old.exe");
        let _ = fs::remove_file(&old);
        let (Ok(a), Ok(b)) = (fs::read(&bundled), fs::read(&current)) else { return };
        if a != b && fs::rename(&current, &old).is_ok() && fs::write(&current, &a).is_err() {
            let _ = fs::rename(&old, &current);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake(root: &Path, v: &str) {
        let d = root.join("versions").join(v);
        fs::create_dir_all(d.join("engine")).unwrap();
        fs::write(d.join("engine/chrome.exe"), b"x").unwrap();
        fs::write(d.join("nova.json"), format!("{{\"version\":\"{v}\"}}")).unwrap();
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nova-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rejects_path_like_versions() {
        for bad in ["", "..", "1/2", "1\\2", "1..2", "a.b", "1.0-x"] {
            assert!(!valid_version(bad), "{bad}");
        }
        assert!(valid_version("0.1.0"));
    }

    #[test]
    fn activates_and_rolls_back() {
        let root = temp("rollback");
        fake(&root, "0.1.0");
        fake(&root, "0.2.0");
        write_json(&root.join("current.json"), &json!({"version": "0.1.0"})).unwrap();
        Install::activate(&root, "0.2.0").unwrap();
        let new = Install::load(&root).unwrap();
        assert_eq!((new.version.as_str(), new.trial), ("0.2.0", true));
        let back = new.roll_back().unwrap();
        assert_eq!((back.version.as_str(), back.trial), ("0.1.0", false));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn falls_back_when_current_is_missing() {
        let root = temp("fallback");
        fake(&root, "0.1.0");
        write_json(&root.join("current.json"), &json!({"version": "0.9.0", "previous": "0.1.0"})).unwrap();
        assert_eq!(Install::load(&root).unwrap().version, "0.1.0");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn confirm_prunes_older_versions() {
        let root = temp("prune");
        for v in ["0.1.0", "0.2.0", "0.3.0"] {
            fake(&root, v);
        }
        write_json(&root.join("current.json"), &json!({"version": "0.3.0", "previous": "0.2.0", "trial": true})).unwrap();
        Install::load(&root).unwrap().confirm();
        assert!(!root.join("versions/0.1.0").exists());
        assert!(root.join("versions/0.2.0").exists());
        fs::remove_dir_all(root).unwrap();
    }
}

//! Signed updates.
//!
//! The feed is a JSON file next to an Ed25519 signature of its exact bytes. The
//! public key is part of the installed version, so neither the host nor the
//! network has to be trusted. Older versions are refused.
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::install::{read_json, valid_version, Install};
use crate::server::State;

const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;

pub fn feed(install: &Install) -> Option<(String, String)> {
    let url = install.info["updateFeed"].as_str()?.to_string();
    let key = install.info["updateKey"].as_str()?.to_string();
    (allowed(&url) && !key.is_empty()).then_some((url, key))
}

/// HTTPS only, except for a server on this computer, used to test updates. The
/// signature is checked in every case.
fn allowed(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://127.0.0.1:")
}

/// Whether the engine of a version is running: Windows keeps running files locked.
pub fn in_use(version_dir: &Path) -> bool {
    let exe = version_dir.join("engine").join("chrome.exe");
    exe.exists() && fs::OpenOptions::new().write(true).open(exe).is_err()
}

pub fn newer(candidate: &str, current: &str) -> bool {
    let parse = |v: &str| v.split('.').map(|p| p.parse().unwrap_or(0)).collect::<Vec<u64>>();
    valid_version(candidate) && parse(candidate) > parse(current)
}

pub fn verify(key: &str, message: &[u8], signature: &str) -> Result<(), String> {
    let decode = |s: &str| STANDARD.decode(s.trim()).map_err(|_| "firma ilegible".to_string());
    let key: [u8; 32] = decode(key)?.try_into().map_err(|_| "clave no válida")?;
    let signature: [u8; 64] = decode(signature)?.try_into().map_err(|_| "firma no válida")?;
    VerifyingKey::from_bytes(&key)
        .and_then(|k| k.verify_strict(message, &Signature::from_bytes(&signature)))
        .map_err(|_| "la firma de la actualización no es válida".into())
}

fn get(url: &str) -> Result<ureq::Response, String> {
    if !allowed(url) {
        return Err("la dirección no es segura".into());
    }
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(60))
        .https_only(url.starts_with("https://"))
        .user_agent("NOVA-Updater")
        .build()
        .get(url)
        .call()
        .map_err(|e| format!("no se pudo descargar: {e}"))
}

fn fetch_manifest(install: &Install) -> Result<Option<Value>, String> {
    let (url, key) = feed(install).ok_or("no hay canal de actualizaciones configurado")?;
    let text = |url: &str| -> Result<String, String> {
        let mut s = String::new();
        get(url)?.into_reader().take(256 * 1024).read_to_string(&mut s).map_err(|e| e.to_string())?;
        Ok(s)
    };
    let manifest = text(&url)?;
    verify(&key, manifest.as_bytes(), &text(&format!("{url}.sig"))?)?;
    let manifest: Value = serde_json::from_str(&manifest).map_err(|e| e.to_string())?;
    let version = manifest["version"].as_str().unwrap_or_default();
    Ok(newer(version, &install.version).then_some(manifest))
}

pub fn check(install: &Install) -> Value {
    match fetch_manifest(install) {
        Ok(Some(m)) => json!({"state": "available", "version": m["version"], "chromium": m["chromium"], "notes": m["notes"]}),
        Ok(None) => json!({"state": "current"}),
        Err(e) => json!({"state": "error", "error": e}),
    }
}

/// Unpacks into <version>.partial and renames, so a version folder is always
/// complete. `enclosed_name` rejects entries that would leave the folder.
pub fn unpack(archive: &Path, root: &Path, version: &str) -> Result<(), String> {
    if !valid_version(version) {
        return Err("versión no válida".into());
    }
    let versions = root.join("versions");
    let partial = versions.join(format!("{version}.partial"));
    let _ = fs::remove_dir_all(&partial);
    let file = fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.enclosed_name().ok_or("el paquete contiene rutas no válidas")?;
        let target = partial.join(name);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else {
            fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
            let mut out = fs::File::create(&target).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        }
    }
    if !partial.join("engine/chrome.exe").exists() || !partial.join("nova.json").exists() {
        let _ = fs::remove_dir_all(&partial);
        return Err("el paquete está incompleto".into());
    }
    let target = versions.join(version);
    let _ = fs::remove_dir_all(&target);
    fs::rename(&partial, &target).map_err(|e| e.to_string())
}

fn install_now(state: &State) -> Result<String, String> {
    let install = state.install();
    let manifest = fetch_manifest(&install)?.ok_or("ya tienes la última versión")?;
    let version = manifest["version"].as_str().unwrap_or_default().to_string();
    let url = manifest["url"].as_str().ok_or("falta la dirección del paquete")?;
    let expected = manifest["sha256"].as_str().ok_or("falta el hash del paquete")?.to_lowercase();

    let archive = state.user_data.join("nova-update.zip");
    let result = (|| {
        let mut out = fs::File::create(&archive).map_err(|e| e.to_string())?;
        let mut body = get(url)?.into_reader().take(MAX_PACKAGE);
        let (mut hasher, mut chunk) = (Sha256::new(), vec![0u8; 1 << 16]);
        loop {
            let n = body.read(&mut chunk).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hasher.update(&chunk[..n]);
            out.write_all(&chunk[..n]).map_err(|e| e.to_string())?;
        }
        drop(out);
        let actual: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if actual != expected {
            return Err("el paquete descargado no coincide con su hash".to_string());
        }
        unpack(&archive, &install.root, &version)?;
        Install::activate(&install.root, &version).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_file(&archive);
    result.map(|_| version)
}

pub fn install_in_background(state: Arc<State>) {
    if state.updating.swap(true, Ordering::SeqCst) {
        return;
    }
    *state.update.lock().unwrap() = json!({"state": "installing"});
    std::thread::spawn(move || {
        let outcome = match install_now(&state) {
            Ok(v) => json!({"state": "ready", "version": v}),
            Err(e) => json!({"state": "error", "error": e}),
        };
        *state.update.lock().unwrap() = outcome;
        state.updating.store(false, Ordering::SeqCst);
    });
}

/// Looks for updates by itself, soon after the start and then every few hours. A
/// new version is prepared next to the running one and used from the next start.
pub fn keep_updated(state: Arc<State>) {
    std::thread::spawn(move || {
        let mut wait = state.install().info["updateDelay"].as_u64().unwrap_or(60);
        loop {
            std::thread::sleep(Duration::from_secs(wait));
            wait = 6 * 3600;
            let install = state.install();
            if feed(&install).is_none() || state.updating.load(Ordering::SeqCst) {
                continue;
            }
            let found = check(&install);
            let current = read_json(&install.root.join("current.json")).unwrap_or(Value::Null);
            if wanted(&found, &current) {
                *state.update.lock().unwrap() = found;
                install_in_background(state.clone());
            }
        }
    });
}

/// Not what is already prepared, and not what already failed on this computer.
fn wanted(found: &Value, current: &Value) -> bool {
    found["state"] == "available" && found["version"] != current["version"] && found["version"] != current["rolledBackFrom"]
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn only_moves_forward() {
        assert!(newer("0.2.0", "0.1.9"));
        assert!(newer("0.1.10", "0.1.9"));
        assert!(!newer("0.1.0", "0.1.0"));
        assert!(!newer("0.0.9", "0.1.0"));
        assert!(!newer("../9", "0.1.0"));
    }

    #[test]
    fn a_version_that_failed_is_not_installed_again() {
        let found = json!({"state": "available", "version": "0.2.0"});
        assert!(wanted(&found, &json!({"version": "0.1.0"})));
        assert!(!wanted(&found, &json!({"version": "0.1.0", "rolledBackFrom": "0.2.0"})));
        assert!(!wanted(&found, &json!({"version": "0.2.0", "previous": "0.1.0"})));
        assert!(!wanted(&json!({"state": "current"}), &json!({"version": "0.1.0"})));
    }

    #[test]
    fn detects_tampering() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let public = STANDARD.encode(key.verifying_key().to_bytes());
        let signature = STANDARD.encode(key.sign(b"{\"version\":\"1.0\"}").to_bytes());
        assert!(verify(&public, b"{\"version\":\"1.0\"}", &signature).is_ok());
        assert!(verify(&public, b"{\"version\":\"9.0\"}", &signature).is_err());
        let other = STANDARD.encode(SigningKey::from_bytes(&[8; 32]).verifying_key().to_bytes());
        assert!(verify(&other, b"{\"version\":\"1.0\"}", &signature).is_err());
    }

    #[test]
    fn unpacks_only_complete_and_contained_packages() {
        let root = std::env::temp_dir().join(format!("nova-unpack-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let build = |name: &str, entries: &[&str]| {
            let path = root.join(name);
            let mut z = zip::ZipWriter::new(fs::File::create(&path).unwrap());
            for e in entries {
                z.start_file(*e, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(b"{}").unwrap();
            }
            z.finish().unwrap();
            path
        };
        let good = build("good.zip", &["engine/chrome.exe", "nova.json"]);
        unpack(&good, &root, "1.0.0").unwrap();
        assert!(root.join("versions/1.0.0/nova.json").exists());
        let evil = build("evil.zip", &["engine/chrome.exe", "nova.json", "../../escaped.txt"]);
        assert!(unpack(&evil, &root, "1.0.1").is_err());
        assert!(!root.join("versions/1.0.1").exists());
        let partial = build("partial.zip", &["nova.json"]);
        assert!(unpack(&partial, &root, "1.0.2").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

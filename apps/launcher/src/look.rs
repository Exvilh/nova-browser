//! The engine's files with NOVA's look, or as their author signed them.
//!
//! The package brings the engine with NOVA's icon and shapes. Some video services
//! only accept a browser whose files carry a valid Widevine signature, and that is
//! the original engine's. For them, and only if the user asks, the original files
//! come back. Made by tools/look.mjs.
use std::fs::{self, File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

use crate::install::read_json;

const SIGNATURES: [&str; 2] = ["chrome.exe.sig", "chrome.dll.sig"];

fn edit_library(file: &mut File, plan: &Value, side: &str) -> Option<()> {
    let size = plan["size"].as_u64()?;
    let mut end = size;
    let mut writes = Vec::new();
    for change in plan["changes"].as_array()? {
        let at = change["at"].as_u64()?;
        let bytes = STANDARD.decode(change[side].as_str()?).ok()?;
        if bytes.is_empty() {
            end = at; // the signature, which goes at the end of the file
        }
        if at + bytes.len() as u64 > size {
            return None;
        }
        writes.push((at, bytes));
    }
    file.set_len(end).ok()?;
    for (at, bytes) in writes.iter().filter(|(_, b)| !b.is_empty()) {
        file.seek(SeekFrom::Start(*at)).ok()?;
        file.write_all(bytes).ok()?;
    }
    file.sync_all().ok()
}

/// Leaves the engine as wanted. Must run while it is closed; if another window of
/// NOVA is using it, nothing changes until the next start.
pub fn wear(engine: &Path, original: bool) -> bool {
    let look = engine.join("look");
    let Some(plan) = read_json(&look.join("chrome.dll.json")) else { return false };
    // The signatures are the last to arrive and the first to go: they are only
    // there when every file is the original one.
    let signed = SIGNATURES.iter().all(|n| engine.join(n).exists());
    if signed == original {
        return true;
    }
    let side = if original { "original" } else { "nova" };
    // Windows does not let a program in use be opened for writing.
    let open = |name: &str| OpenOptions::new().write(true).open(engine.join(name)).ok();
    let (Some(mut library), Some(program)) = (open("chrome.dll"), open("chrome.exe")) else { return false };
    drop(program);
    for name in SIGNATURES {
        let _ = fs::remove_file(engine.join(name));
    }
    let done = edit_library(&mut library, &plan, side).is_some() && fs::copy(look.join(side).join("chrome.exe"), engine.join("chrome.exe")).is_ok();
    done && (!original || SIGNATURES.iter().all(|n| fs::copy(look.join(side).join(n), engine.join(n)).is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn goes_to_the_original_and_back() {
        let engine = std::env::temp_dir().join(format!("nova-look-{}", std::process::id()));
        for side in ["original", "nova"] {
            fs::create_dir_all(engine.join("look").join(side)).unwrap();
            fs::write(engine.join("look").join(side).join("chrome.exe"), side).unwrap();
        }
        for name in SIGNATURES {
            fs::write(engine.join("look/original").join(name), "signature").unwrap();
        }
        let b = |s: &str| STANDARD.encode(s);
        fs::write(engine.join("chrome.dll"), "ab16efgh").unwrap();
        fs::write(engine.join("chrome.exe"), "nova").unwrap();
        let plan = json!({"size": 12, "changes": [
            {"at": 2, "original": b("08"), "nova": b("16")},
            {"at": 8, "original": b("SIGN"), "nova": ""}
        ]});
        fs::write(engine.join("look/chrome.dll.json"), plan.to_string()).unwrap();
        let read = |n: &str| fs::read_to_string(engine.join(n)).unwrap_or_default();

        assert!(wear(&engine, false));
        assert_eq!((read("chrome.dll").as_str(), read("chrome.exe").as_str()), ("ab16efgh", "nova"));
        assert!(wear(&engine, true));
        assert_eq!((read("chrome.dll").as_str(), read("chrome.exe").as_str()), ("ab08efghSIGN", "original"));
        assert_eq!(read("chrome.dll.sig"), "signature");
        assert!(wear(&engine, false));
        assert_eq!((read("chrome.dll").as_str(), read("chrome.exe").as_str()), ("ab16efgh", "nova"));
        assert_eq!(read("chrome.dll.sig"), "");
        // A change that was cut short is finished the next time.
        fs::write(engine.join("chrome.exe.sig"), "signature").unwrap();
        assert!(wear(&engine, true));
        assert_eq!(read("chrome.dll"), "ab08efghSIGN");
        fs::remove_dir_all(engine).unwrap();
    }
}

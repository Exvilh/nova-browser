//! First-run setup that only the browser itself can do.
//!
//! The engine ships its own modified uBlock Origin and Chromium protects
//! extension state against edits from outside. So, once per profile, NOVA
//! starts the engine headless and uses the same calls as the extensions page
//! to switch that copy off in favour of the original uBlock Origin.
//!
//! The control channel is a private pipe that only exists during this step; no
//! debugging port is ever opened.
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::win;

const REVISION: &str = "3";
/// EasyPrivacy blocks a Google log request that the cookie notice waits for, so
/// the Chrome Web Store never opens after answering it. Listed in "My filters".
const FILTERS: &str = "! NOVA: permite responder al aviso de cookies de Google\n@@||play.google.com/log^$xhr,domain=consent.google.com";
const ENGINE_UBLOCK_ID: &str = "blockjmkbacgjkknlgpkjjiijinjdanf";

fn marker(user_data: &Path) -> PathBuf {
    user_data.join("nova-provisioned")
}

pub fn needed(user_data: &Path) -> bool {
    fs::read_to_string(marker(user_data)).map_or(true, |v| v.trim() != REVISION)
}

pub fn mark_done(user_data: &Path) {
    let _ = fs::write(marker(user_data), REVISION);
}

struct Cdp {
    out: File,
    messages: Receiver<Value>,
    id: u64,
    deadline: Instant,
}

impl Cdp {
    fn call(&mut self, method: &str, params: Value, session: Option<&str>) -> Result<Value, String> {
        self.id += 1;
        let mut message = json!({"id": self.id, "method": method, "params": params});
        if let Some(s) = session {
            message["sessionId"] = json!(s);
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(0);
        self.out.write_all(&bytes).map_err(|e| e.to_string())?;
        loop {
            let left = self.deadline.saturating_duration_since(Instant::now());
            let reply = self.messages.recv_timeout(left).map_err(|_| format!("{method}: sin respuesta"))?;
            if reply["id"] == self.id {
                if let Some(error) = reply.get("error") {
                    return Err(format!("{method}: {error}"));
                }
                return Ok(reply["result"].clone());
            }
        }
    }

    fn eval(&mut self, session: &str, expression: &str) -> Result<Value, String> {
        let params = json!({"expression": expression, "awaitPromise": true, "returnByValue": true, "userGesture": true});
        let r = self.call("Runtime.evaluate", params, Some(session))?;
        match r.get("exceptionDetails") {
            Some(e) => Err(e.to_string()),
            None => Ok(r["result"]["value"].clone()),
        }
    }
}

pub fn run(mut cmd: Command, user_data: &Path) -> Result<(), String> {
    let to_engine = win::child_pipe(true).map_err(|e| e.to_string())?;
    let from_engine = win::child_pipe(false).map_err(|e| e.to_string())?;
    let mut child = cmd
        .arg("--headless=new")
        .arg("--remote-debugging-pipe")
        .arg(format!(
            "--remote-debugging-io-pipes={},{}",
            to_engine.child as usize, from_engine.child as usize
        ))
        .spawn()
        .map_err(|e| e.to_string())?;
    win::close(to_engine.child);
    win::close(from_engine.child);

    let (tx, messages) = channel();
    let mut input = from_engine.ours;
    std::thread::spawn(move || {
        let (mut buffer, mut chunk) = (Vec::new(), [0u8; 16384]);
        while let Ok(n @ 1..) = input.read(&mut chunk) {
            buffer.extend_from_slice(&chunk[..n]);
            while let Some(end) = buffer.iter().position(|b| *b == 0) {
                let message: Vec<u8> = buffer.drain(..=end).collect();
                if let Ok(v) = serde_json::from_slice(&message[..end]) {
                    if tx.send(v).is_err() {
                        return;
                    }
                }
            }
        }
    });

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut cdp = Cdp { out: to_engine.ours, messages, id: 0, deadline };
    let result = configure(&mut cdp, user_data);
    let _ = cdp.call("Browser.close", json!({}), None);

    // Preferences are written during shutdown, so wait for it.
    let end = Instant::now() + Duration::from_secs(8);
    while Instant::now() < end {
        if let Ok(Some(_)) = child.try_wait() {
            return result;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    let _ = child.kill();
    let _ = child.wait();
    result.and(Err("el motor no se cerró a tiempo".into()))
}

fn configure(cdp: &mut Cdp, user_data: &Path) -> Result<(), String> {
    let target = cdp.call("Target.createTarget", json!({"url": "chrome://extensions/"}), None)?;
    let attached = cdp.call(
        "Target.attachToTarget",
        json!({"targetId": target["targetId"], "flatten": true}),
        None,
    )?;
    let session = attached["sessionId"].as_str().ok_or("sin sesión")?.to_string();

    // Extensions installed from a folder need this to stay enabled.
    let developer = r#"(async () => {
      for (let i = 0; i < 80 && !globalThis.chrome?.developerPrivate; i++) await new Promise(r => setTimeout(r, 50));
      await chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode: true});
    })()"#;
    // The page may still be navigating, so allow a second attempt.
    if cdp.eval(&session, developer).is_err() {
        std::thread::sleep(Duration::from_millis(500));
        cdp.eval(&session, developer)?;
    }

    let script = format!(
        r#"(async () => {{
          const wait = ms => new Promise(r => setTimeout(r, ms));
          const list = async () => (await chrome.developerPrivate.getExtensionsInfo(
            {{includeDisabled: true, includeTerminated: true}}));
          for (let i = 0; i < 80 && (await list()).filter(e => e.location === 'UNPACKED').length < 3; i++) await wait(50);
          const enable = (id, on) => new Promise(r => chrome.management.setEnabled(id, on, () => r(chrome.runtime.lastError?.message)));
          const original = (await list()).find(e => e.location === 'UNPACKED' && e.name.startsWith('uBlock'));
          if (!original) return 'missing uBlock Origin';
          if (original.state !== 'ENABLED') await enable(original.id, true);
          // Only drop the bundled copy once the original is running.
          if ((await list()).find(e => e.id === original.id).state !== 'ENABLED') return 'uBlock Origin did not start';
          await enable('{ENGINE_UBLOCK_ID}', false);
          await chrome.developerPrivate.updateExtensionConfiguration({{extensionId: original.id, incognitoAccess: true}});
          // The button may take a moment to exist, and is not worth failing for.
          for (let i = 0; i < 20; i++) {{
            const pinned = await chrome.developerPrivate.updateExtensionConfiguration({{extensionId: original.id, pinnedToToolbar: true}}).then(() => true, () => false);
            if (pinned) break;
            await wait(100);
          }}
          for (const e of (await list()).filter(e => e.location === 'UNPACKED' && e.id !== original.id)) {{
            await chrome.developerPrivate.updateExtensionConfiguration({{extensionId: e.id, incognitoAccess: true}});
          }}
          await wait(300);
          return 'ok ' + original.id;
        }})()"#
    );
    let reply = cdp.eval(&session, &script)?;
    let Some(id) = reply.as_str().and_then(|s| s.strip_prefix("ok ")) else {
        return Err(reply.to_string());
    };
    prepare_ublock(cdp, id, user_data);
    Ok(())
}

/// One look at uBlock Origin. Answers "wait", "ready", "slow", or the lists that
/// had to be set aside. Placeholders: __FILTERS__, __RESTORE__, __FINAL__.
const PREPARE: &str = r#"(async () => {
  const u = self['\u00b5Block'];
  const known = u?.availableFilterLists ?? {};
  if (!Object.keys(known).length || !u.selectedFilterLists?.length) return 'wait';
  if (!self.novaPrepared) {
    self.novaPrepared = { loading: false };
    const mine = await u.loadUserFilters();
    if (!mine.content.includes('! NOVA:')) await u.saveUserFilters(mine.content + '\n' + __FILTERS__);
    const back = __RESTORE__.filter(k => known[k] && !u.selectedFilterLists.includes(k));
    if (back.length) {
      await u.saveSelectedFilterLists(back, true);
      self.novaPrepared.loading = true;
      u.loadFilterLists().then(() => { self.novaPrepared.loading = false; });
    }
  }
  if (u.readyToFilter && !self.novaPrepared.loading) return 'ready';
  if (!__FINAL__) return 'wait';
  const stored = await chrome.storage.local.get(null);
  const missing = u.selectedFilterLists.filter(k => k !== 'user-filters' && !('cache/compiled/' + k in stored));
  const address = k => [].concat(known[k]?.contentURL ?? []);
  // Only lists that must come from the network can be set aside.
  if (!missing.length || !missing.every(k => address(k).length && address(k).every(a => /^https?:/.test(a)))) return 'slow';
  await u.saveSelectedFilterLists(u.selectedFilterLists.filter(k => !missing.includes(k)));
  return missing.map(k => k + ' ' + address(k)[0]).join('\n');
})()"#;

/// Lets uBlock Origin compile its lists now, so that it is ready sooner when the
/// first window opens.
///
/// It blocks nothing until every selected list has arrived, including those for
/// the user's language, which it downloads. If such a server does not answer,
/// that list is set aside so that the others protect from the start, and it is
/// added again once the server is back.
fn prepare_ublock(cdp: &mut Cdp, id: &str, user_data: &Path) {
    let aside = user_data.join(LISTS_ASIDE);
    let restore: Vec<String> = lists_aside(user_data).into_iter().map(|(id, _)| id).collect();
    let script = |last: bool| {
        PREPARE
            .replace("__FILTERS__", &json!(FILTERS).to_string())
            .replace("__RESTORE__", &json!(restore).to_string())
            .replace("__FINAL__", if last { "true" } else { "false" })
    };
    let prefix = format!("chrome-extension://{id}/");
    let end = Instant::now() + Duration::from_secs(6);
    // On its very first run the extension restarts itself, so look for it again each time.
    loop {
        let last = Instant::now() >= end;
        let page = cdp
            .call("Target.getTargets", json!({"filter": [{}]}), None)
            .ok()
            .and_then(|r| r["targetInfos"].as_array().cloned())
            .and_then(|l| l.into_iter().find(|t| t["type"] == "background_page" && t["url"].as_str().is_some_and(|u| u.starts_with(&prefix))));
        let session = page.and_then(|p| {
            let attached = cdp.call("Target.attachToTarget", json!({"targetId": p["targetId"], "flatten": true}), None);
            attached.ok().and_then(|a| a["sessionId"].as_str().map(String::from))
        });
        if let Some(session) = session {
            let reply = cdp.eval(&session, &script(last)).ok().and_then(|v| v.as_str().map(String::from));
            let _ = cdp.call("Target.detachFromTarget", json!({"sessionId": session}), None);
            match reply.as_deref() {
                Some("ready") => {
                    let _ = fs::remove_file(aside);
                    return;
                }
                None | Some("wait") | Some("slow") => {}
                Some(lists) => {
                    let _ = fs::write(aside, lists);
                    return;
                }
            }
        }
        if last {
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

const LISTS_ASIDE: &str = "nova-lists-aside";

fn lists_aside(user_data: &Path) -> Vec<(String, String)> {
    let text = fs::read_to_string(user_data.join(LISTS_ASIDE)).unwrap_or_default();
    text.lines().filter_map(|l| l.split_once(' ')).map(|(id, url)| (id.into(), url.into())).collect()
}

/// Has the next start add the lists again if their servers answer now.
pub fn retry_lists_later(user_data: PathBuf) {
    let lists = lists_aside(&user_data);
    if lists.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        if lists.iter().all(|(_, url)| crate::store::answers(url)) {
            let _ = fs::remove_file(marker(&user_data));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_set_aside_are_remembered() {
        let dir = std::env::temp_dir().join(format!("nova-lists-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert!(lists_aside(&dir).is_empty());
        fs::write(dir.join(LISTS_ASIDE), "spa-1 https://lists.example/9.txt\nita-0 https://lists.example/it.txt").unwrap();
        let ids: Vec<String> = lists_aside(&dir).into_iter().map(|l| l.0).collect();
        assert_eq!(ids, ["spa-1", "ita-0"]);
        fs::remove_dir_all(dir).unwrap();
    }
}

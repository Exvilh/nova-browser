//! Lets the engine install Widevine, Google's module for protected video.
//!
//! NOVA does not include or redistribute it. When the user accepts on a page
//! that needs it, the engine asks this process where to find it; the question
//! is rebuilt here with only the component's id and versions, and the engine
//! downloads the package from Google and checks Google's signature on it.
//! Any other component that the engine asks about is answered "unknown" here,
//! without contacting anyone.
use std::io::Read;

use serde_json::{json, Value};

use crate::store::agent;

const SERVICE: &str = "https://update.googleapis.com/service/update2/json";
const ID: &str = "oimompecagnajdejgnnjijobebaeigek";
const MAX_ANSWER: u64 = 1024 * 1024;
/// Google puts this before its JSON so that a page cannot run it as a script.
const GUARD: &str = ")]}'";

fn apps(request: &Value) -> impl Iterator<Item = &Value> {
    request["request"]["apps"].as_array().into_iter().flatten()
}

fn is_version(v: &str) -> bool {
    !v.is_empty() && v.len() < 32 && v.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

/// The version the engine has, when it asks for Widevine with the user's consent.
fn wanted(request: &Value) -> Option<String> {
    let app = apps(request).find(|a| a["appid"] == ID)?;
    // The engine marks the request once the user has said yes; an installed copy counts too.
    let version = app["version"].as_str().filter(|v| is_version(v)).unwrap_or("0.0.0.0");
    let consent = app["_consent"] == "1" || version != "0.0.0.0" && version != "0";
    (consent && app.get("updatecheck").is_some()).then(|| version.to_string())
}

fn question(version: &str, chromium: &str) -> Value {
    let major = chromium.split('.').next().unwrap_or("");
    let browser = format!("{major}.0.0.0");
    json!({"request": {
        "protocol": "4.0", "@updater": "chrome", "prodversion": browser, "updaterversion": browser,
        "@os": "win", "arch": "x64", "os": {"platform": "Windows", "arch": "x86_64"},
        "acceptformat": "crx3,download,run",
        "apps": [{"appid": ID, "version": version, "updatecheck": {}}]
    }})
}

/// Google's own addresses over HTTPS, and nothing else.
fn trusted(url: &str) -> bool {
    let host = url.strip_prefix("https://").and_then(|rest| rest.split('/').next()).unwrap_or("");
    host == "google.com" || host.ends_with(".google.com") || host.ends_with(".gvt1.com")
}

fn keep_trusted(node: &mut Value) {
    match node {
        Value::Array(items) => items.iter_mut().for_each(keep_trusted),
        Value::Object(map) => {
            if let Some(Value::Array(urls)) = map.get_mut("urls") {
                urls.retain(|u| u["url"].as_str().is_some_and(trusted));
            }
            map.values_mut().for_each(keep_trusted);
        }
        _ => {}
    }
}

fn ask(version: &str, chromium: &str) -> Option<Value> {
    let reply = agent()
        .post(SERVICE)
        .set("Content-Type", "application/json")
        .send_string(&question(version, chromium).to_string())
        .ok()?;
    let mut text = String::new();
    reply.into_reader().take(MAX_ANSWER).read_to_string(&mut text).ok()?;
    let answer: Value = serde_json::from_str(text.trim_start().strip_prefix(GUARD).unwrap_or(&text)).ok()?;
    let mut app = answer["response"]["apps"].as_array()?.iter().find(|a| a["appid"] == ID)?.clone();
    keep_trusted(&mut app);
    Some(app)
}

fn compose(request: &Value, widevine: Option<Value>) -> String {
    let answers: Vec<Value> = apps(request)
        .map(|app| match (&widevine, app["appid"] == ID) {
            (Some(found), true) => found.clone(),
            // A report of how an installation went. It ends here.
            _ if app.get("updatecheck").is_none() => json!({"appid": app["appid"], "status": "ok"}),
            _ => json!({"appid": app["appid"], "status": "error-unknownApplication"}),
        })
        .collect();
    let body = json!({"response": {"server": "nova", "protocol": "4.0", "apps": answers}});
    format!("{GUARD}\n{body}")
}

/// Answers the engine, or None when Google cannot be reached.
pub fn answer(body: &[u8], chromium: &str) -> Option<String> {
    let request: Value = serde_json::from_slice(body).ok()?;
    let widevine = match wanted(&request) {
        Some(version) => Some(ask(&version, chromium)?),
        None => None,
    };
    Some(compose(&request, widevine))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asks(app: Value) -> Value {
        json!({"request": {"sessionid": "{private}", "hw": {"physmemory": 32}, "apps": [app]}})
    }

    #[test]
    fn asks_google_only_with_consent() {
        assert_eq!(wanted(&asks(json!({"appid": ID, "version": "0.0.0.0", "updatecheck": {}}))), None);
        assert_eq!(wanted(&asks(json!({"appid": ID, "version": "0.0.0.0", "_consent": "1"}))), None);
        assert_eq!(wanted(&asks(json!({"appid": "another", "_consent": "1", "updatecheck": {}}))), None);
        let yes = asks(json!({"appid": ID, "version": "0.0.0.0", "_consent": "1", "updatecheck": {}}));
        assert_eq!(wanted(&yes).as_deref(), Some("0.0.0.0"));
        let installed = asks(json!({"appid": ID, "version": "4.10.1.0", "updatecheck": {}}));
        assert_eq!(wanted(&installed).as_deref(), Some("4.10.1.0"));
    }

    #[test]
    fn sends_nothing_about_the_computer() {
        let sent = question("0.0.0.0", "159.0.8154.112").to_string();
        assert!(sent.contains(ID) && sent.contains("159.0.0.0"));
        for private in ["8154", "sessionid", "physmemory", "private"] {
            assert!(!sent.contains(private), "{private}");
        }
    }

    #[test]
    fn other_components_are_answered_here() {
        let text = compose(&asks(json!({"appid": "another", "updatecheck": {}})), None);
        let value: Value = serde_json::from_str(text.strip_prefix(GUARD).unwrap()).unwrap();
        assert_eq!(value["response"]["apps"][0]["status"], "error-unknownApplication");
    }

    #[test]
    fn keeps_only_https_addresses_of_google() {
        let mut found = json!({"pipelines": [{"operations": [{"urls": [
            {"url": "http://dl.google.com/a"}, {"url": "https://dl.google.com/a"},
            {"url": "https://edgedl.me.gvt1.com/a"}, {"url": "https://google.com.evil.example/a"},
            {"url": "https://evil.example/.google.com"}
        ]}]}]});
        keep_trusted(&mut found);
        assert_eq!(
            found["pipelines"][0]["operations"][0]["urls"],
            json!([{"url": "https://dl.google.com/a"}, {"url": "https://edgedl.me.gvt1.com/a"}])
        );
    }
}

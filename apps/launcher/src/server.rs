//! Loopback HTTP service.
//!
//! /ext/, /dict/   used by the browser process to reach the extension store
//! /com            used by the browser process to install Widevine, if accepted
//! /api/*          used only by the NOVA pages
//!
//! Any website can send requests to 127.0.0.1, so each route checks who asks:
//! the Host header defeats DNS rebinding, and the Origin header, which pages
//! cannot forge, limits the API to the NOVA extension. Connections must also come
//! from the engine that this process started, not from any other program.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use crate::install::Install;
use crate::{prefs, store, update, widevine, win, window, NOVA_EXTENSION_ID};

pub const FIRST_PORT: u16 = 47811;
const PORT_TRIES: u16 = 10;
const MAX_HEAD: u64 = 32 * 1024;
const MAX_BODY: usize = 64 * 1024;

pub struct State {
    pub user_data: PathBuf,
    install: Mutex<Install>,
    pub engine_pid: AtomicU32,
    pub restart: AtomicBool,
    pub update: Mutex<Value>,
    pub updating: AtomicBool,
    /// Pages asked for on the command line that wait for the extensions.
    pub held: Mutex<Vec<String>>,
    /// How many of them were opened, by the extension or by the safety timer.
    released: AtomicUsize,
}

impl State {
    pub fn new(user_data: PathBuf, install: Install) -> Self {
        Self {
            user_data,
            install: Mutex::new(install),
            engine_pid: AtomicU32::new(0),
            restart: AtomicBool::new(false),
            update: Mutex::new(json!({"state": "idle"})),
            updating: AtomicBool::new(false),
            held: Mutex::new(Vec::new()),
            released: AtomicUsize::new(0),
        }
    }
    pub fn install(&self) -> Install {
        self.install.lock().unwrap().clone()
    }
    fn chromium(&self) -> String {
        self.install().info["chromium"].as_str().unwrap_or("").to_string()
    }
    pub fn release_pages(&self) -> usize {
        let (pages, released) = {
            let mut held = self.held.lock().unwrap();
            let pages = std::mem::take(&mut *held);
            let released = self.released.fetch_add(pages.len(), Ordering::SeqCst) + pages.len();
            (pages, released)
        };
        crate::open_pages(&self.install(), &self.user_data, &pages);
        // All of them, not just these: whoever asks second must know that they are coming.
        released
    }
    pub fn set_install(&self, install: Install) {
        *self.install.lock().unwrap() = install;
    }
}

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
}

pub fn start(state: Arc<State>) -> std::io::Result<u16> {
    let mut last = None;
    for port in FIRST_PORT..FIRST_PORT + PORT_TRIES {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            Ok(listener) => {
                std::thread::spawn(move || {
                    for stream in listener.incoming().flatten() {
                        let state = state.clone();
                        std::thread::spawn(move || handle(stream, port, &state));
                    }
                });
                return Ok(port);
            }
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap())
}

fn parse(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream.take(MAX_HEAD + MAX_BODY as u64));
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 || headers.len() > 100 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':')?;
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
    let mut request = Request { method, path: path.into(), query: query.into(), headers, body: Vec::new() };
    let length: usize = request.header("content-length").map_or(Some(0), |v| v.parse().ok())?;
    if length > MAX_BODY {
        return None;
    }
    request.body.resize(length, 0);
    reader.read_exact(&mut request.body).ok()?;
    Some(request)
}

pub fn respond(
    mut stream: &TcpStream,
    status: &str,
    content_type: &str,
    extra: &str,
    body: &[u8],
) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n{extra}\r\n",
        body.len()
    )?;
    stream.write_all(body)
}

#[derive(Debug, PartialEq)]
enum Access {
    Api,
    Store,
    Components,
    Denied,
}

fn access(r: &Request, port: u16) -> Access {
    let host_ok = r
        .header("host")
        .is_some_and(|h| h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"));
    if !host_ok {
        return Access::Denied;
    }
    let origin = r.header("origin");
    if r.path.starts_with("/api/") {
        let expected = format!("chrome-extension://{NOVA_EXTENSION_ID}");
        let method_ok = r.method == "POST" || r.method == "OPTIONS";
        return if origin == Some(expected.as_str()) && method_ok { Access::Api } else { Access::Denied };
    }
    // Browser-process requests carry no Origin and are not cross-site.
    let from_page = origin.is_some()
        || r.header("sec-fetch-site").is_some_and(|s| s != "none")
            && r.header("sec-fetch-mode").is_some_and(|m| m != "navigate");
    let store = r.path.starts_with("/ext/") || r.path.starts_with("/dict/");
    if store && r.method == "GET" && !from_page {
        Access::Store
    } else if r.path == "/com" && r.method == "POST" && !from_page {
        Access::Components
    } else {
        Access::Denied
    }
}

fn handle(stream: TcpStream, port: u16, state: &Arc<State>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
    let Some(request) = parse(&stream) else {
        let _ = respond(&stream, "400 Bad Request", "text/plain", "", b"");
        return;
    };
    let engine = state.engine_pid.load(Ordering::SeqCst);
    let ours = stream.peer_addr().is_ok_and(|a| win::is_from_process(a.port(), port, engine));
    let allowed = if ours { access(&request, port) } else { Access::Denied };
    let _ = match allowed {
        Access::Denied => respond(&stream, "403 Forbidden", "text/plain", "", b""),
        Access::Store => store::serve(&stream, &request.path, &request.query, &state.chromium()),
        Access::Components => match widevine::answer(&request.body, &state.chromium()) {
            Some(text) => respond(&stream, "200 OK", "application/json", "", text.as_bytes()),
            None => respond(&stream, "502 Bad Gateway", "text/plain", "", b""),
        },
        Access::Api => {
            let cors = format!(
                "Access-Control-Allow-Origin: chrome-extension://{NOVA_EXTENSION_ID}\r\nAccess-Control-Allow-Headers: content-type\r\nAccess-Control-Allow-Private-Network: true\r\nVary: Origin\r\n"
            );
            if request.method == "OPTIONS" {
                respond(&stream, "204 No Content", "text/plain", &cors, b"")
            } else {
                let body = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
                let (status, value) = match api(&request.path, &body, state) {
                    Ok(v) => ("200 OK", v),
                    Err(e) => ("400 Bad Request", json!({"error": e})),
                };
                respond(&stream, status, "application/json", &cors, value.to_string().as_bytes())
            }
        }
    };
}

fn api(path: &str, body: &Value, state: &Arc<State>) -> Result<Value, String> {
    match path {
        "/api/status" => {
            let install = state.install();
            Ok(json!({
                "nova": install.version,
                "previous": install.previous,
                "info": install.info,
                "update": *state.update.lock().unwrap(),
                "updatesConfigured": update::feed(&install).is_some(),
                "settings": prefs::read(&state.user_data),
            }))
        }
        "/api/settings" => {
            prefs::queue(&state.user_data, body)?;
            Ok(prefs::read(&state.user_data))
        }
        "/api/window" => {
            window::save(&state.user_data, body)?;
            Ok(json!({"ok": true}))
        }
        "/api/protect" | "/api/unprotect" => {
            let data = body["data"].as_str().and_then(|s| STANDARD.decode(s).ok()).ok_or("datos no válidos")?;
            Ok(json!({"data": STANDARD.encode(win::protect(&data, path == "/api/protect")?)}))
        }
        "/api/ready" => Ok(json!({"opening": state.release_pages()})),
        "/api/restart" => {
            state.restart.store(true, Ordering::SeqCst);
            if win::end_session(state.engine_pid.load(Ordering::SeqCst)) {
                Ok(json!({"ok": true}))
            } else {
                state.restart.store(false, Ordering::SeqCst);
                Err("no se encontró la ventana del navegador".into())
            }
        }
        "/api/update/check" => {
            let found = update::check(&state.install());
            *state.update.lock().unwrap() = found.clone();
            Ok(found)
        }
        "/api/update/install" => {
            update::install_in_background(state.clone());
            Ok(json!({"ok": true}))
        }
        _ => Err("ruta desconocida".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(method: &str, path: &str, headers: &[(&str, &str)]) -> Request {
        Request {
            method: method.into(),
            path: path.into(),
            query: String::new(),
            headers: headers.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect(),
            body: vec![],
        }
    }

    #[test]
    fn api_is_only_for_the_nova_extension() {
        let nova = format!("chrome-extension://{NOVA_EXTENSION_ID}");
        let host = ("host", "127.0.0.1:47811");
        let ask = |m: &str, h: &[(&str, &str)]| access(&request(m, "/api/status", h), 47811);
        assert_eq!(ask("POST", &[host, ("origin", &nova)]), Access::Api);
        assert_eq!(ask("POST", &[host]), Access::Denied);
        assert_eq!(ask("GET", &[host, ("origin", &nova)]), Access::Denied);
        assert_eq!(ask("POST", &[host, ("origin", "https://evil.example")]), Access::Denied);
        assert_eq!(ask("POST", &[host, ("origin", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]), Access::Denied);
        assert_eq!(ask("POST", &[("host", "rebound.example:47811"), ("origin", &nova)]), Access::Denied);
    }

    #[test]
    fn store_refuses_web_pages() {
        let host = ("host", "127.0.0.1:47811");
        let ask = |h: &[(&str, &str)]| access(&request("GET", "/ext/", h), 47811);
        assert_eq!(ask(&[host]), Access::Store);
        assert_eq!(ask(&[host, ("origin", "https://evil.example")]), Access::Denied);
        assert_eq!(ask(&[host, ("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "no-cors")]), Access::Denied);
        assert_eq!(access(&request("GET", "/other", &[host]), 47811), Access::Denied);
    }

    #[test]
    fn components_refuse_web_pages() {
        let host = ("host", "127.0.0.1:47811");
        let ask = |m: &str, h: &[(&str, &str)]| access(&request(m, "/com", h), 47811);
        assert_eq!(ask("POST", &[host]), Access::Components);
        assert_eq!(ask("GET", &[host]), Access::Denied);
        assert_eq!(ask("POST", &[host, ("origin", "https://evil.example")]), Access::Denied);
        assert_eq!(ask("POST", &[host, ("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "no-cors")]), Access::Denied);
    }
}

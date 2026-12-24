//! Talks to the Chrome Web Store for the browser.
//!
//! The request is rebuilt here with only the extension ids and versions, so
//! nothing else about the browser reaches Google. The packages are returned
//! untouched and Chromium verifies their signatures.
use std::io::Read;
use std::net::TcpStream;
use std::time::Duration;

use crate::server::respond;

const STORE: &str = "https://clients2.google.com/service/update2/crx";
const DICTIONARIES: &str = "https://redirector.gvt1.com/edgedl/chrome/dict/";
const MAX_SIZE: u64 = 512 * 1024 * 1024;

pub fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(30))
        .redirects(5)
        .https_only(true)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome Safari/537.36")
        .build()
}

/// Whether a public address can be reached right now.
pub fn answers(url: &str) -> bool {
    url.starts_with("https://") && agent().get(url).call().is_ok()
}

fn safe_query_value(v: &str) -> bool {
    v.bytes().all(|b| b.is_ascii_alphanumeric() || b"%._-,+".contains(&b))
}

/// Upstream address for a request, or None if it is not one we forward.
pub fn upstream(path: &str, query: &str, chromium: &str) -> Option<String> {
    if let Some(name) = path.strip_prefix("/dict/") {
        let ok = name.ends_with(".bdic")
            && name.len() < 64
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b));
        return ok.then(|| format!("{DICTIONARIES}{name}"));
    }
    if path != "/ext/" {
        return None;
    }
    let major = chromium.split('.').next().unwrap_or("");
    let mut url = format!("{STORE}?os=win&arch=x64&prod=chromecrx&acceptformat=crx3&prodversion={major}.0.0.0");
    let mut items = 0;
    for pair in query.split('&') {
        let Some((name, value)) = pair.split_once('=') else { continue };
        let wanted = name == "x" || (name == "response" && matches!(value, "redirect" | "updatecheck"));
        if wanted && safe_query_value(value) {
            items += (name == "x") as usize;
            url.push_str(&format!("&{name}={value}"));
        }
    }
    (items > 0).then_some(url)
}

pub fn serve(stream: &TcpStream, path: &str, query: &str, chromium: &str) -> std::io::Result<()> {
    let Some(url) = upstream(path, query, chromium) else {
        return respond(stream, "404 Not Found", "text/plain", "", b"");
    };
    match agent().get(&url).call() {
        Ok(reply) if reply.status() == 200 => {
            let kind = reply.header("content-type").unwrap_or("application/octet-stream").replace(['\r', '\n'], "");
            let mut body = Vec::new();
            reply.into_reader().take(MAX_SIZE).read_to_end(&mut body)?;
            respond(stream, "200 OK", &kind, "", &body)
        }
        // 204 is how the store says "no such extension for this version".
        Ok(_) => respond(stream, "404 Not Found", "text/plain", "", b""),
        Err(ureq::Error::Status(code, _)) => {
            respond(stream, &format!("{code} Upstream"), "text/plain", "", b"")
        }
        Err(_) => respond(stream, "502 Bad Gateway", "text/plain", "", b""),
    }
}

#[cfg(test)]
mod tests {
    use super::upstream;

    #[test]
    fn forwards_only_ids_and_versions() {
        let url = upstream(
            "/ext/",
            "response=redirect&os=win&hl=es&brand=XYZ&x=id%3Dabc%26installsource%3Dondemand%26uc&cid=secret",
            "159.0.8154.112",
        )
        .unwrap();
        assert!(url.starts_with("https://clients2.google.com/"));
        assert!(url.contains("&response=redirect") && url.contains("&x=id%3Dabc"));
        assert!(url.contains("prodversion=159.0.0.0"));
        for private in ["secret", "XYZ", "hl="] {
            assert!(!url.contains(private), "{private}");
        }
    }

    #[test]
    fn refuses_everything_else() {
        assert!(upstream("/ext/", "response=redirect", "159").is_none());
        assert!(upstream("/ext/", "x=id http://evil", "159").is_none());
        assert!(upstream("/dict/../../secret", "", "159").is_none());
        assert!(upstream("/dict/a%2Fb.bdic", "", "159").is_none());
        assert!(upstream("/dict/es-ES-3-0.bdic", "", "159").is_some());
    }
}

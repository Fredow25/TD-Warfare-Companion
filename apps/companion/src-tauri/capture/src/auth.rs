//! Sign-in: PKCE + a one-shot loopback listener. The browser does EVE SSO with the TD
//! Warfare server; the companion only ever sees a one-time code, then its device token.

use crate::api::{Api, AuthExchangeRequest, AuthStartRequest};
use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

fn random_b64(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).expect("OS randomness");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

pub struct Pkce { pub verifier: String, pub challenge: String }
pub fn pkce() -> Pkce {
    let verifier = random_b64(32);
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Pkce { verifier, challenge }
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>TD Warfare Companion</title>\
<body style=\"font:15px system-ui;background:#0a0f1c;color:#e8edf7;text-align:center;padding-top:80px\">\
<h1 style=\"font-size:20px\">Signed in</h1><p>You can close this tab and return to the companion.</p>";
const FAIL_PAGE: &str = "<!doctype html><meta charset=utf-8><title>TD Warfare Companion</title>\
<body style=\"font:15px system-ui;background:#0a0f1c;color:#e8edf7;text-align:center;padding-top:80px\">\
<h1 style=\"font-size:20px\">Sign-in did not complete</h1><p>Return to the companion and try again.</p>";

/// Run the whole flow. `open_browser` opens the URL in the system browser.
/// Blocks until the browser comes back or `timeout` passes. Returns the device token.
/// With `current` (already signed in), the character is added to this device; the server
/// then issues a new token and the old one stops working. If the server no longer knows
/// `current`, a new device is signed in instead.
pub fn sign_in(api: &dyn Api, device_name: &str, timeout: Duration, current: Option<&str>, open_browser: &dyn Fn(&str) -> Result<(), String>) -> Result<String, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "could not open a local port for sign-in")?;
    let port = listener.local_addr().map_err(|_| "local port")?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let p = pkce();
    let state = random_b64(16);
    let req = AuthStartRequest { code_challenge: p.challenge.clone(), code_challenge_method: "S256".into(), redirect_uri: redirect_uri.clone(), state: state.clone() };
    let start = match api.auth_start(&req, current) {
        Err(crate::api::ApiError::Status { status: 401, .. }) if current.is_some() => api.auth_start(&req, None),
        r => r,
    }.map_err(|e| format!("sign-in could not start ({e:?})"))?;
    open_browser(&start.authorize_url)?;

    listener.set_nonblocking(true).map_err(|_| "local port")?;
    let deadline = Instant::now() + timeout;
    let code = loop {
        if Instant::now() > deadline { return Err("sign-in timed out".into()); }
        let (mut sock, _) = match listener.accept() {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => { std::thread::sleep(Duration::from_millis(100)); continue; }
            Err(_) => return Err("sign-in listener failed".into()),
        };
        let _ = sock.set_nonblocking(false);
        let _ = sock.set_read_timeout(Some(Duration::from_secs(5)));
        let mut first = String::new();
        if BufReader::new(&sock).read_line(&mut first).is_err() { continue; }
        // "GET /callback?code=…&state=… HTTP/1.1"
        let target = first.split_whitespace().nth(1).unwrap_or("");
        let parsed = url::Url::parse(&format!("http://127.0.0.1{target}")).ok();
        let q = |k: &str| parsed.as_ref().and_then(|u| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned()));
        let ok = parsed.as_ref().map(|u| u.path() == "/callback").unwrap_or(false) && q("state").as_deref() == Some(state.as_str());
        let body = if ok && q("code").is_some() { DONE_PAGE } else { FAIL_PAGE };
        let _ = write!(sock, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}", body.len(), body);
        if ok { if let Some(c) = q("code") { break c; } }
        // The server refused (e.g. that character's corp has no access): stop waiting.
        if ok && q("error").as_deref() == Some("access_denied") { return Err("That character can't use TD Warfare: its corporation or alliance has no access.".into()); }
        if ok && q("error").is_some() { return Err("Sign-in was cancelled.".into()); }
    };
    let ex = api.auth_exchange(&AuthExchangeRequest { code, code_verifier: p.verifier, redirect_uri, device_name: Some(device_name.into()) })
        .map_err(|e| format!("sign-in was refused ({e:?})"))?;
    Ok(ex.device_token)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pkce_is_s256_base64url() {
        let p = pkce();
        assert_eq!(p.verifier.len(), 43);
        assert!(p.challenge.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(pkce().verifier, p.verifier);
    }
}

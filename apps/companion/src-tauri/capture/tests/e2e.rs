//! End to end against the real mock server (tools/mock-server, Node): HTTP client, PKCE
//! sign-in through the loopback listener, batches, dedup, close, offline.
//! Skipped (with a note) if `node` is not on PATH.

use capture::api::{Api, HttpApi};
use capture::engine::{Config, Engine};
use capture::logline::iso;
use capture::token::{MemoryStore, TokenStore};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Mock { child: Child, base: String }
impl Drop for Mock { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); } }

// <repo>/apps/companion/src-tauri/capture → <repo>. No canonicalize(): on Windows it returns a
// \\?\ verbatim path, which Node cannot open as its entry script.
fn repo_root() -> PathBuf { std::path::Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(4).unwrap().to_path_buf() }

fn start_mock() -> Option<Mock> {
    if Command::new("node").arg("--version").output().is_err() { eprintln!("node not found: skipping e2e"); return None; }
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let main = repo_root().join("tools/mock-server/src/main.ts");
    let child = Command::new("node").args(["--experimental-strip-types", "--no-warnings=ExperimentalWarning"]).arg(&main).args(["--port", &port.to_string()])
        .current_dir(repo_root()).stdout(Stdio::null()).stderr(Stdio::inherit()).spawn().expect("start mock");
    let base = format!("http://127.0.0.1:{port}");
    let http = reqwest::blocking::Client::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if http.get(format!("{base}/mock/state")).send().map(|r| r.status().is_success()).unwrap_or(false) { return Some(Mock { child, base }); }
        std::thread::sleep(Duration::from_millis(200));
    }
    panic!("mock server did not start");
}

fn ctl(base: &str, method: &str, path: &str, body: serde_json::Value) -> serde_json::Value {
    let http = reqwest::blocking::Client::new();
    let rb = match method { "GET" => http.get(format!("{base}/mock{path}")), _ => http.post(format!("{base}/mock{path}")).json(&if body.is_null() { serde_json::json!({}) } else { body }) };
    rb.send().unwrap().json().unwrap()
}

/// Plays the browser: picker page → pick characters → follow the redirect to the app's loopback.
fn browser(characters: &'static [i64]) -> impl Fn(&str) -> Result<(), String> {
    move |url: &str| {
        let url = url.to_string();
        std::thread::spawn(move || {
            let http = reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
            let flow = url::Url::parse(&url).unwrap().query_pairs().find(|(k, _)| k == "flow").unwrap().1.into_owned();
            let picker = http.get(&url).send().unwrap();
            assert!(picker.headers()["content-security-policy"].to_str().unwrap().contains("default-src 'none'"));
            let base = url.split("/mock/").next().unwrap().to_string();
            let mut form = vec![("flow".to_string(), flow)];
            for c in characters { form.push(("c".into(), c.to_string())); }
            let body: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(form.iter()).finish();
            let res = http.post(format!("{base}/mock/sso")).header("content-type", "application/x-www-form-urlencoded").body(body).send().unwrap();
            let loc = res.headers()["location"].to_str().unwrap().to_string();
            http.get(loc).send().unwrap();
        });
        Ok(())
    }
}

struct Session { path: PathBuf }
impl Session {
    fn new(dir: &std::path::Path, cid: i64, started: i64) -> Self {
        let s = iso(started);
        let (d, t) = (s[..10].replace('-', ""), s[11..19].replace(':', ""));
        let path = dir.join(format!("{d}_{t}_{cid}.txt"));
        let mut f = std::fs::File::create(&path).unwrap();
        write!(f, "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Pilot {cid:02}\r\n  Session Started: {}\r\n------------------------------------------------------------\r\n",
            s[..19].replace('-', ".").replace('T', " ")).unwrap();
        Session { path }
    }
    fn write(&self, kind: &str, body: &str) -> String {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let s = iso(now);
        let l = format!("[ {} ] ({kind}) {body}", s[..19].replace('-', ".").replace('T', " "));
        write!(std::fs::OpenOptions::new().append(true).open(&self.path).unwrap(), "{l}\r\n").unwrap();
        l
    }
    fn combat(&self, n: u32) -> String { self.write("combat", &format!("<color=0xff00ffff><b>{n}</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffffffff>Pilot 9[TK9](Rifter)</b><font size=10><color=0x77ffffff> - 200mm AutoCannon II - Hits")) }
}

fn lines_on_server(base: &str, report: &str) -> Vec<(i64, String)> {
    let v = ctl(base, "GET", &format!("/lines?reportId={report}"), serde_json::Value::Null);
    v["lines"].as_array().unwrap().iter().map(|l| (l["characterId"].as_i64().unwrap(), l["raw"].as_str().unwrap().to_string())).collect()
}

#[test]
fn end_to_end_against_the_mock_server() {
    let Some(mock) = start_mock() else { return };
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("Gamelogs");
    std::fs::create_dir_all(&logs).unwrap();

    let api: Arc<dyn Api> = Arc::new(HttpApi::new(&mock.base).unwrap());
    let tokens = Arc::new(MemoryStore::default());
    let mut cfg = Config::new(dir.path().join("q.sqlite3"), logs.clone());
    cfg.status_interval = Duration::from_secs(10);
    let engine = Engine::new(cfg, api, tokens.clone()).unwrap();

    // Sign in: PKCE + loopback, two characters.
    engine.sign_in(&browser(&[90000001])).expect("sign-in");
    let first = tokens.get().unwrap();
    assert!(first.len() >= 32);
    // Add a character to the same device: same device id, new token, old token dead.
    let api2 = HttpApi::new(&mock.base).unwrap();
    let dev = api2.me(&first).unwrap().device_id;
    engine.sign_in(&browser(&[90000002])).expect("add character");
    let second = tokens.get().unwrap();
    assert_ne!(first, second);
    let me = api2.me(&second).unwrap();
    assert_eq!(me.device_id, dev);
    let mut ids: Vec<i64> = me.characters.iter().map(|c| c.character_id).collect(); ids.sort();
    assert_eq!(ids, vec![90000001, 90000002]);
    assert!(matches!(api2.me(&first), Err(capture::api::ApiError::Status { status: 401, .. })), "old token revoked");

    // Two clients, both in the fight.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let report = ctl(&mock.base, "POST", "/reports", serde_json::json!({ "systems": [{ "systemId": 30004759, "name": "4M6-GJ" }], "startedAt": iso(now - 60) }));
    let rid = report["reportId"].as_str().unwrap().to_string();
    let a = Session::new(&logs, 90000001, now - 120);
    let b = Session::new(&logs, 90000002, now - 120);
    a.write("None", "Jumping from Somewhere to 4M6-GJ");
    b.write("None", "Jumping from Somewhere to 4M6-GJ");
    let handles = engine.start();
    let mut want = Vec::new();
    for i in 0..30 { want.push((90000001, a.combat(i))); want.push((90000002, b.combat(i + 1000))); }
    a.write("notify", "Trade with Pilot 3 completed.");      // never sent

    let deadline = Instant::now() + Duration::from_secs(30);
    while lines_on_server(&mock.base, &rid).len() < want.len() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(300)); }
    let got = lines_on_server(&mock.base, &rid);
    let mut g = got.clone(); g.sort();
    let mut w = want.clone(); w.sort();
    assert_eq!(g, w, "both characters, each line once");

    // Offline for a while: lines wait, then arrive.
    ctl(&mock.base, "POST", "/offline", serde_json::json!({ "seconds": 6 }));
    for i in 0..10 { want.push((90000001, a.combat(2000 + i))); }
    let deadline = Instant::now() + Duration::from_secs(40);
    while lines_on_server(&mock.base, &rid).len() < want.len() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(500)); }
    assert_eq!(lines_on_server(&mock.base, &rid).len(), want.len(), "everything after reconnecting");

    // Close: sharing stops within 10 s.
    ctl(&mock.base, "POST", &format!("/reports/{rid}/close"), serde_json::Value::Null);
    let closed = Instant::now();
    while engine.snapshot().reports.iter().any(|r| r.state == "live") && closed.elapsed() < Duration::from_secs(15) {
        a.combat(9999);
        std::thread::sleep(Duration::from_millis(500));
    }
    assert!(closed.elapsed() <= Duration::from_secs(11), "stopped after {:?}", closed.elapsed());
    std::thread::sleep(Duration::from_secs(3));
    assert_eq!(lines_on_server(&mock.base, &rid).len(), want.len(), "nothing after close");

    // Revoked token → signed out.
    ctl(&mock.base, "POST", "/revoke", serde_json::Value::Null);
    let deadline = Instant::now() + Duration::from_secs(15);
    while tokens.get().is_some() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(300)); }
    assert!(tokens.get().is_none(), "401 deletes the token");

    engine.stop();
    for h in handles { let _ = h.join(); }
}

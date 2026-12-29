//! The real engine against a real TD Warfare server in development mode.
//! Skipped unless TDW_SERVER_CHECK_URL is set, e.g.
//!   $env:TDW_SERVER_CHECK_URL = "http://127.0.0.1:8099"; cargo test -p capture --test server
//! The server must run with AUTH_DEV_MODE=1 and no EVE credentials. Writes to its database.

use capture::api::HttpApi;
use capture::engine::{Config, Engine};
use capture::logline::iso;
use capture::token::{MemoryStore, TokenStore};
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};

const FC_ID: i64 = 90000002;        // the server's dev "fc" character, Kestrel_Vey

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64 }
fn stamp(t: i64) -> String { iso(t)[..19].replace('-', ".").replace('T', " ") }

/// Plays the browser on the server's dev sign-in page.
fn browser(base: String, preset: &'static str) -> impl Fn(&str) -> Result<(), String> {
    move |url: &str| {
        let (url, base) = (url.to_string(), base.clone());
        std::thread::spawn(move || {
            let http = reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
            let state = url::Url::parse(&url).unwrap().query_pairs().find(|(k, _)| k == "state").unwrap().1.into_owned();
            assert!(http.get(&url).send().unwrap().status().is_success());
            let body: String = url::form_urlencoded::Serializer::new(String::new()).append_pair("state", &state).append_pair("preset", preset).finish();
            let res = http.post(format!("{base}/companion/auth/dev")).header("content-type", "application/x-www-form-urlencoded").body(body).send().unwrap();
            let loc = res.headers()["location"].to_str().unwrap().to_string();
            http.get(loc).send().unwrap();
        });
        Ok(())
    }
}

#[test]
fn engine_against_a_dev_td_warfare_server() {
    let Ok(base) = std::env::var("TDW_SERVER_CHECK_URL") else { eprintln!("TDW_SERVER_CHECK_URL not set: skipping"); return };
    let base = base.trim_end_matches('/').to_string();
    let web = reqwest::blocking::Client::new();

    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("Gamelogs");
    std::fs::create_dir_all(&logs).unwrap();
    let tokens = Arc::new(MemoryStore::default());
    let mut cfg = Config::new(dir.path().join("q.sqlite3"), logs.clone());
    cfg.status_interval = Duration::from_secs(10);
    let engine = Engine::new(cfg, Arc::new(HttpApi::new(&base).unwrap()), tokens.clone()).unwrap();
    engine.sign_in(&browser(base.clone(), "fc")).expect("sign-in");
    assert!(tokens.get().is_some());

    // The FC opens a report on the website.
    let login = web.post(format!("{base}/auth/dev-login")).json(&serde_json::json!({ "preset": "fc" })).send().unwrap();
    let cookie = login.headers()["set-cookie"].to_str().unwrap().split(';').next().unwrap().to_string();
    let t0 = now();
    let rep: serde_json::Value = web.post(format!("{base}/api/reports")).header("cookie", &cookie)
        .json(&serde_json::json!({ "systems": ["Ala"], "title": "engine check", "startedAt": iso(t0 - 120) })).send().unwrap().json().unwrap();
    let code = rep["code"].as_str().unwrap().to_string();

    // A log session for the FC: arrives in Ala, then shoots.
    let s = iso(t0 - 300);
    let path = logs.join(format!("{}_{}_{FC_ID}.txt", s[..10].replace('-', ""), s[11..19].replace(':', "")));
    let mut f = std::fs::File::create(&path).unwrap();
    write!(f, "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Kestrel_Vey\r\n  Session Started: {}\r\n------------------------------------------------------------\r\n", stamp(t0 - 300)).unwrap();
    write!(f, "[ {} ] (None) Jumping from Malpais to Ala\r\n", stamp(t0 - 200)).unwrap();
    let mut want = 0;
    for i in 0..20u32 {
        let n = 100 + i;
        want += n;
        write!(f, "[ {} ] (combat) <color=0xff00ffff><b>{n}</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffffffff>Pilot 9[TK9](Rifter)</b><font size=10><color=0x77ffffff> - 200mm AutoCannon II - Hits\r\n", stamp(t0 - 60 + i as i64)).unwrap();
    }
    write!(f, "[ {} ] (notify) Trade with someone completed.\r\n", stamp(t0)).unwrap();   // never sent
    drop(f);

    let handles = engine.start();
    let read = || -> serde_json::Value { web.get(format!("{base}/api/reports/{code}/logs")).header("cookie", &cookie).send().unwrap().json().unwrap() };
    let deadline = Instant::now() + Duration::from_secs(40);
    let mut got = read();
    while got["lines"].as_u64().unwrap_or(0) < 20 && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(500)); got = read(); }
    assert_eq!(got["lines"].as_u64(), Some(20), "every combat line, and only those: {got}");
    let p = &got["pilots"][0];
    assert_eq!(p["characterId"].as_i64(), Some(FC_ID));
    assert_eq!(p["name"].as_str(), Some("Kestrel_Vey"));
    assert_eq!(p["damageDealt"].as_u64(), Some(want as u64));

    // Closing the report on the website stops sharing within ~10 s.
    web.patch(format!("{base}/api/reports/{code}")).header("cookie", &cookie).json(&serde_json::json!({ "status": "closed" })).send().unwrap();
    let closed = Instant::now();
    while engine.snapshot().reports.iter().any(|r| r.report_id == code && r.state == "live") && closed.elapsed() < Duration::from_secs(15) { std::thread::sleep(Duration::from_millis(300)); }
    assert!(closed.elapsed() <= Duration::from_secs(11), "stopped after {:?}", closed.elapsed());

    engine.sign_out();
    assert!(tokens.get().is_none());
    engine.stop();
    for h in handles { let _ = h.join(); }
}

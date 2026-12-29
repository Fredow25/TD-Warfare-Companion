//! Engine behaviour against a fake server, with a controllable clock. Each test maps to a
//! "Done means" item of the brief or a sharing rule.

use capture::api::*;
use capture::engine::{CharacterState, Config, Engine, ShareMode};
use capture::logline::{iso, unix_seconds};
use capture::token::{MemoryStore, TokenStore};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

// ---------------------------------------------------------------- fake server

#[derive(Default)]
struct FakeState {
    linked: Vec<i64>,
    reports: Vec<ActiveReport>,
    /// (report, session, offset) → raw. What the server holds.
    stored: BTreeMap<(String, String, u64), (i64, String)>,
    /// Arrival order of stored lines: (session, offset).
    order: Vec<(String, u64)>,
    duplicates: u64,
    offline: bool,
    lose_next_response: bool,
    fail_lines_with: Option<u16>,
    batches: Vec<usize>,
    /// Characters signed in with the location scope, and what ESI "saw".
    location_shared: Vec<i64>,
    locations: Vec<CharacterLocation>,
}
#[derive(Default, Clone)]
struct Fake(Arc<Mutex<FakeState>>);

impl Fake {
    fn s(&self) -> std::sync::MutexGuard<'_, FakeState> { self.0.lock().unwrap() }
    fn open(&self, id: &str, systems: &[&str], started_at: i64) {
        self.s().reports.push(ActiveReport {
            report_id: id.into(), title: format!("{id} fight"), started_at: iso(started_at), state: "live".into(), url: None,
            systems: systems.iter().enumerate().map(|(i, n)| ReportSystem { system_id: 30000000 + i as i64, name: n.to_string() }).collect(),
        });
    }
    fn share_location(&self, ids: &[i64]) { self.s().location_shared = ids.to_vec(); }
    fn see(&self, cid: i64, system: &str, at: i64) {
        self.s().locations.push(CharacterLocation { character_id: cid, system_id: 30009999, name: system.into(), observed_at: iso(at) });
    }
    fn close(&self, id: &str) { for r in self.s().reports.iter_mut().filter(|r| r.report_id == id) { r.state = "closed".into(); } }
    fn raws(&self) -> Vec<String> { self.s().stored.values().map(|(_, r)| r.clone()).collect() }
    fn raws_for(&self, cid: i64) -> Vec<String> { self.s().stored.values().filter(|(c, _)| *c == cid).map(|(_, r)| r.clone()).collect() }
}

impl Api for Fake {
    fn auth_start(&self, _: &AuthStartRequest, _: Option<&str>) -> Result<AuthStartResponse, ApiError> { Err(ApiError::Network) }
    fn auth_exchange(&self, _: &AuthExchangeRequest) -> Result<AuthExchangeResponse, ApiError> { Err(ApiError::Network) }
    fn delete_device(&self, _: &str) -> Result<(), ApiError> { Ok(()) }
    fn me(&self, _: &str) -> Result<MeResponse, ApiError> {
        let s = self.s();
        if s.offline { return Err(ApiError::Network); }
        Ok(MeResponse { device_id: "dev".into(), characters: s.linked.iter().map(|&id| LinkedCharacter { character_id: id, character_name: format!("Pilot {id}"), corporation_ticker: None, alliance_ticker: None, location_shared: s.location_shared.contains(&id) }).collect() })
    }
    fn status(&self, _: &str) -> Result<StatusResponse, ApiError> {
        let s = self.s();
        if s.offline { return Err(ApiError::Network); }
        Ok(StatusResponse { server_time: iso(0), poll_after_seconds: 10, reports: s.reports.clone(), locations: s.locations.clone() })
    }
    fn lines(&self, _: &str, req: &LinesRequest) -> Result<LinesResponse, ApiError> {
        let mut s = self.s();
        if s.offline { return Err(ApiError::Network); }
        if let Some(code) = s.fail_lines_with { return Err(ApiError::Status { status: code, code: "x".into(), retry_after: None }); }
        assert!(!req.lines.is_empty() && req.lines.len() <= MAX_LINES_PER_BATCH, "batch size {}", req.lines.len());
        if !s.linked.contains(&req.character_id) { return Err(ApiError::Status { status: 403, code: "character_not_linked".into(), retry_after: None }); }
        let state = match s.reports.iter().find(|r| r.report_id == req.report_id) { None => return Err(ApiError::Status { status: 404, code: "report_not_found".into(), retry_after: None }), Some(r) => r.state.clone() };
        if state != "live" { return Err(ApiError::Status { status: 409, code: "report_closed".into(), retry_after: None }); }
        s.batches.push(req.lines.len());
        let mut accepted = 0;
        for l in &req.lines {
            let k = (req.report_id.clone(), req.session_id.clone(), l.offset);
            if s.stored.contains_key(&k) { s.duplicates += 1; continue; }
            s.stored.insert(k, (req.character_id, l.raw.clone()));
            s.order.push((req.session_id.clone(), l.offset));
            accepted += 1;
        }
        if s.lose_next_response { s.lose_next_response = false; return Err(ApiError::Network); }   // stored, but the app never hears back
        Ok(LinesResponse { accepted, duplicates: 0, accepted_offset: req.lines.last().unwrap().offset, report_state: state })
    }
}

// ---------------------------------------------------------------- harness

struct Rig { dir: tempfile::TempDir, logs: PathBuf, db: PathBuf, fake: Fake, clock: Arc<AtomicI64>, tokens: Arc<MemoryStore> }

impl Rig {
    fn new(linked: &[i64]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("EVE").join("logs").join("Gamelogs");
        std::fs::create_dir_all(&logs).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let fake = Fake::default();
        fake.s().linked = linked.to_vec();
        let tokens = Arc::new(MemoryStore::default());
        tokens.set("test-token-test-token-test-token-0000").unwrap();
        Rig { db: dir.path().join("queue.sqlite3"), logs, dir, fake, clock: Arc::new(AtomicI64::new(now * 1000)), tokens }
    }
    fn engine(&self) -> Arc<Engine> {
        let mut cfg = Config::new(self.db.clone(), self.logs.clone());
        let c = self.clock.clone();
        cfg.clock = Arc::new(move || c.load(Ordering::SeqCst));
        Engine::new(cfg, Arc::new(self.fake.clone()), self.tokens.clone()).unwrap()
    }
    fn now(&self) -> i64 { self.clock.load(Ordering::SeqCst) / 1000 }
    fn advance(&self, secs: i64) { self.clock.fetch_add(secs * 1000, Ordering::SeqCst); }
    /// Capture + network, `n` rounds of 2.5 s.
    fn run(&self, e: &Engine, n: usize) { for _ in 0..n { while e.capture_tick() {} e.net_tick(); self.advance(2); self.clock.fetch_add(500, Ordering::SeqCst); } }
    fn session(&self, character_id: i64, started: i64) -> Log {
        let (y, mo, d, h, mi, s) = civil(started);
        let path = self.logs.join(format!("{y:04}{mo:02}{d:02}_{h:02}{mi:02}{s:02}_{character_id}.txt"));
        let mut f = std::fs::File::create(&path).unwrap();
        write!(f, "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Pilot {character_id}\r\n  Session Started: {y:04}.{mo:02}.{d:02} {h:02}:{mi:02}:{s:02}\r\n------------------------------------------------------------\r\n").unwrap();
        Log { path }
    }
    #[allow(dead_code)]
    fn root(&self) -> &Path { self.dir.path() }
}

fn civil(ts: i64) -> (i64, i64, i64, i64, i64, i64) {
    let s = iso(ts);   // 2026-11-25T01:32:22Z
    let n = |r: std::ops::Range<usize>| s[r].parse::<i64>().unwrap();
    (n(0..4), n(5..7), n(8..10), n(11..13), n(14..16), n(17..19))
}

struct Log { path: PathBuf }
impl Log {
    fn line(&self, ts: i64, kind: &str, body: &str) -> String {
        let (y, mo, d, h, mi, s) = civil(ts);
        let l = format!("[ {y:04}.{mo:02}.{d:02} {h:02}:{mi:02}:{s:02} ] ({kind}) {body}");
        let mut f = std::fs::OpenOptions::new().append(true).open(&self.path).unwrap();
        write!(f, "{l}\r\n").unwrap();
        l
    }
    fn combat(&self, ts: i64, n: u32) -> String {
        self.line(ts, "combat", &format!("<color=0xff00ffff><b>{n}</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffffffff>Pilot 9[TK9](Rifter)</b><font size=10><color=0x77ffffff> - 200mm AutoCannon II - Hits"))
    }
    fn jump(&self, ts: i64, to: &str) -> String { self.line(ts, "None", &format!("Jumping from Somewhere to {to}")) }
    fn reload(&self, ts: i64) -> String { self.line(ts, "notify", "Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.") }
    fn raw(&self, s: &str) { let mut f = std::fs::OpenOptions::new().append(true).open(&self.path).unwrap(); write!(f, "{s}").unwrap(); }
}

// ---------------------------------------------------------------- tests

#[test]
fn done_6_only_combat_and_reload_lines_are_queued() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    let log = rig.session(1, t - 100);
    log.jump(t, "4M6-GJ");
    let c1 = log.combat(t + 1, 100);
    log.line(t + 2, "notify", "Trade with Pilot 3 completed.");
    log.line(t + 3, "question", "Are you sure you want to join the fleet commanded by Pilot 2?");
    log.line(t + 4, "hint", "Attempting to join a channel");
    log.raw("You will receive the following items: 1 x Something\r\n");          // dialog continuation, no frame
    log.raw(&format!("[ 2026.11.25 01:32:22 ] Pilot 4 > hello o7\r\n"));       // chat-shaped line
    log.line(t + 5, "info", "Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.");
    let r1 = log.reload(t + 6);
    log.jump(t + 7, "4M6-GJ");
    log.line(t + 8, "bounty", "123 ISK added to next bounty payout");
    let c2 = log.combat(t + 9, 200);
    let e = rig.engine();
    rig.run(&e, 4);
    assert_eq!(rig.fake.raws(), vec![c1, r1, c2]);
}

#[test]
fn done_5_a_character_in_another_system_shares_nothing() {
    let rig = Rig::new(&[1, 2]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ", "V-3YG7"], t - 30);
    let a = rig.session(1, t - 100);
    let b = rig.session(2, t - 100);
    a.jump(t, "V-3YG7");
    b.jump(t, "Jita");
    let a1 = a.combat(t + 1, 1);
    b.combat(t + 1, 2);
    b.jump(t + 5, "Perimeter");
    b.combat(t + 6, 3);
    let e = rig.engine();
    rig.run(&e, 4);
    assert_eq!(rig.fake.raws(), vec![a1.clone()]);
    // b jumps into the fight: from then on it shares; a leaves: it stops.
    b.jump(t + 20, "4M6-GJ");
    let b2 = b.combat(t + 21, 4);
    a.jump(t + 22, "Amarr");
    a.combat(t + 23, 5);
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws_for(1), vec![a1]);
    assert_eq!(rig.fake.raws_for(2), vec![b2]);
}

#[test]
fn unknown_system_asks_and_sends_nothing_until_answered() {
    let rig = Rig::new(&[1, 2]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    let yes = rig.session(1, t - 100);
    let no = rig.session(2, t - 100);
    let y1 = yes.combat(t, 1);
    no.combat(t, 2);
    let e = rig.engine();
    rig.run(&e, 3);
    assert!(rig.fake.raws().is_empty());
    let qs = e.snapshot().questions;
    assert_eq!(qs.len(), 2);
    let sid = |cid: i64| qs.iter().find(|q| q.character_id == cid).unwrap().session_id.clone();
    e.answer("BR-1", &sid(1), true);
    e.answer("BR-1", &sid(2), false);
    let y2 = yes.combat(t + 1, 3);
    no.combat(t + 1, 4);
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws(), vec![y1, y2]);
    assert!(e.snapshot().questions.is_empty());
    // A known system overrides the answer.
    no.jump(t + 2, "4M6-GJ");
    let n3 = no.combat(t + 3, 5);
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws_for(2), vec![n3]);
}

#[test]
fn done_4_lines_written_while_paused_never_arrive_even_after_restart() {
    let rig = Rig::new(&[1, 2]);
    let t = rig.now();
    let a = rig.session(1, t - 600);
    let b = rig.session(2, t - 600);
    a.jump(t - 500, "4M6-GJ");
    b.jump(t - 500, "4M6-GJ");
    let e = rig.engine();
    rig.run(&e, 2);
    let before = a.combat(rig.now(), 1);
    rig.advance(2);
    e.set_paused(true);
    rig.advance(1);
    a.combat(rig.now(), 666);                       // written while paused
    rig.advance(3);
    e.set_paused(false);
    rig.advance(2);
    e.set_character_enabled(2, false);
    rig.advance(1);
    b.combat(rig.now(), 777);                       // character switched off
    rig.advance(2);
    e.set_character_enabled(2, true);
    rig.advance(2);
    let after_a = a.combat(rig.now(), 2);
    let after_b = b.combat(rig.now(), 3);
    // The report opens only now and catches up from before all of that.
    rig.fake.open("BR-1", &["4M6-GJ"], t - 400);
    rig.run(&e, 4);
    let mut want = vec![before.clone(), after_a.clone(), after_b.clone()];
    want.sort();
    let mut got = rig.fake.raws(); got.sort();
    assert_eq!(got, want);
    // Restart with a fresh database view, and a second report over the same window.
    drop(e);
    let e2 = rig.engine();
    rig.fake.open("BR-2", &["4M6-GJ"], t - 400);
    rig.run(&e2, 4);
    let all = rig.fake.raws();
    assert!(!all.iter().any(|r| r.contains("<b>666</b>") || r.contains("<b>777</b>")), "paused lines leaked");
    assert_eq!(all.len(), 6);
}

#[test]
fn catch_up_starts_at_started_at() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 300;
    let log = rig.session(1, t - 100);
    log.jump(t - 90, "4M6-GJ");
    log.combat(t - 50, 1);                          // before the report started
    let c2 = log.combat(t + 10, 2);
    let c3 = log.combat(t + 20, 3);
    let e = rig.engine();
    rig.run(&e, 2);
    assert!(rig.fake.raws().is_empty());            // no report yet → nothing
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    rig.run(&e, 6);                                  // next status poll is ≤ 10 s away
    assert_eq!(rig.fake.raws(), vec![c2, c3]);
}

#[test]
fn done_2_kill_and_restart_mid_fight_no_gaps_no_duplicates() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 600;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    let mut want = Vec::new();
    for i in 0..1200 { want.push(log.combat(t + (i / 10) as i64, i)); }
    // First run: queue everything, then the server stores a batch but the reply is lost.
    let e = rig.engine();
    while e.capture_tick() {}
    e.net_tick();                                    // me + status, first batch
    rig.fake.s().lose_next_response = true;
    rig.advance(3);
    e.net_tick();
    drop(e);                                         // killed: queue still holds the lost batch
    // More fighting while the app is down.
    for i in 1200..1300 { want.push(log.combat(t + 130 + (i / 10) as i64, i)); }
    log.raw("[ 2026.11.25 01:32:22 ] (combat) half a li");    // EVE mid-write
    let e2 = rig.engine();
    rig.run(&e2, 12);
    let s = rig.fake.s();
    let got: Vec<String> = s.stored.values().map(|(_, r)| r.clone()).collect();
    assert_eq!(got.len(), want.len(), "no gaps");
    let mut w = want.clone(); w.sort();
    let mut g = got.clone(); g.sort();
    assert_eq!(g, w);
    // In order per session: offsets arrive increasing.
    let offsets: Vec<u64> = s.order.iter().map(|(_, o)| *o).collect();
    assert!(offsets.windows(2).all(|p| p[0] < p[1]), "out of order");
    assert!(s.duplicates > 0, "the lost batch was resent and ignored by the server");
    assert!(s.batches.iter().all(|&n| n <= 500));
}

#[test]
fn done_1_two_clients_each_line_once_in_order() {
    let rig = Rig::new(&[1, 2]);
    let t = rig.now() - 300;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let a = rig.session(1, t - 10);
    let b = rig.session(2, t - 10);
    a.jump(t - 5, "4M6-GJ");
    b.jump(t - 5, "4M6-GJ");
    let e = rig.engine();
    let (mut wa, mut wb) = (vec![], vec![]);
    for round in 0..5 {
        for i in 0..40 { wa.push(a.combat(t + round * 10 + i / 10, (round * 100 + i) as u32)); wb.push(b.combat(t + round * 10 + i / 10, (round * 100 + i + 50) as u32)); }
        rig.run(&e, 2);
    }
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws_for(1).len(), 200);
    let s = rig.fake.s();
    for (cid, want) in [(1, &wa), (2, &wb)] {
        let mut rows: Vec<(&(String, String, u64), &(i64, String))> = s.stored.iter().filter(|(_, (c, _))| *c == cid).collect();
        rows.sort_by_key(|(k, _)| k.2);
        assert_eq!(rows.iter().map(|(_, (_, r))| r.clone()).collect::<Vec<_>>(), *want);
    }
    assert_eq!(s.duplicates, 0);
    for sess in s.order.iter().map(|(sid, _)| sid.clone()).collect::<std::collections::HashSet<_>>() {
        let offs: Vec<u64> = s.order.iter().filter(|(x, _)| *x == sess).map(|(_, o)| *o).collect();
        assert!(offs.windows(2).all(|p| p[0] < p[1]), "out of order within a session");
    }
}

#[test]
fn done_3_five_minutes_offline_then_everything_arrives() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    let e = rig.engine();
    rig.run(&e, 2);
    rig.fake.s().offline = true;
    let mut want = vec![];
    for i in 0..120 {                                // 5 minutes of fighting, offline
        want.push(log.combat(rig.now(), i));
        rig.run(&e, 1);
    }
    assert!(rig.fake.raws().is_empty());
    assert_eq!(e.snapshot().connectivity, capture::engine::Connectivity::Offline);
    assert_eq!(e.queued(), 120);
    rig.fake.s().offline = false;
    rig.run(&e, 8);                                  // ≤ 20 s after reconnecting
    assert_eq!(rig.fake.raws(), want);
    assert_eq!(e.queued(), 0);
}

#[test]
fn done_8_closing_the_report_stops_sharing_within_10_seconds() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    let e = rig.engine();
    log.combat(rig.now(), 1);
    rig.run(&e, 2);
    assert_eq!(rig.fake.raws().len(), 1);
    rig.fake.close("BR-1");
    let closed_at = rig.now();
    // Keep fighting; the app must notice within 10 s and stop queueing/sending.
    let mut stopped_after = None;
    for _ in 0..8 {
        log.combat(rig.now(), 2);
        rig.run(&e, 1);
        if e.snapshot().reports.iter().all(|r| r.state != "live") && stopped_after.is_none() { stopped_after = Some(rig.now() - closed_at); }
    }
    assert!(stopped_after.expect("never noticed") <= 10, "noticed after {:?} s", stopped_after);
    assert_eq!(e.queued(), 0);
    assert_eq!(rig.fake.raws().len(), 1);
}

#[test]
fn a_401_signs_out_and_stops() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    log.combat(t, 1);
    let e = rig.engine();
    rig.fake.s().fail_lines_with = Some(401);
    rig.run(&e, 2);
    assert!(rig.tokens.get().is_none(), "token deleted");
    assert_eq!(e.snapshot().connectivity, capture::engine::Connectivity::SignedOut);
    assert_eq!(e.queued(), 1, "kept until the pilot signs in again");
}

#[test]
fn unsent_lines_expire_after_24_hours() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    let e = rig.engine();
    rig.run(&e, 1);
    rig.fake.s().offline = true;
    log.combat(rig.now(), 1);
    rig.run(&e, 2);
    assert_eq!(e.queued(), 1);
    rig.advance(24 * 3600 + 10);
    e.net_tick();
    assert_eq!(e.queued(), 0);
}

#[test]
fn unlinked_characters_and_ask_mode_share_nothing() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let other = rig.session(99, t - 10);              // on this PC, but not linked
    other.jump(t - 5, "4M6-GJ");
    other.combat(t, 1);
    let e = rig.engine();
    e.set_share_mode(ShareMode::Ask);
    let mine = rig.session(1, t - 10);
    mine.jump(t - 5, "4M6-GJ");
    let m1 = mine.combat(t, 2);
    rig.run(&e, 3);
    assert!(rig.fake.raws().is_empty(), "ask mode: nothing before consent");
    e.set_consent("BR-1", true);
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws(), vec![m1]);
}

#[test]
fn done_7_a_50_mb_log_is_read_in_bounded_slices() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 3000;
    rig.fake.open("BR-1", &["4M6-GJ"], t);
    let log = rig.session(1, t - 10);
    log.jump(t - 5, "4M6-GJ");
    {
        let mut f = std::io::BufWriter::new(std::fs::OpenOptions::new().append(true).open(&log.path).unwrap());
        let (y, mo, d, h, mi, s) = civil(t);
        let line = format!("[ {y:04}.{mo:02}.{d:02} {h:02}:{mi:02}:{s:02} ] (combat) <color=0xff00ffff><b>412</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffffffff>Pilot 9[TK9](Rifter)</b><font size=10><color=0x77ffffff> - 200mm AutoCannon II - Hits\r\n");
        let n = (50 << 20) / line.len();
        for _ in 0..n { f.write_all(line.as_bytes()).unwrap(); }
    }
    let size = std::fs::metadata(&log.path).unwrap().len();
    assert!(size >= 50 << 20);
    let e = rig.engine();
    e.net_tick();                                     // learn linked + report
    let mut ticks = 0;
    let mut worst = std::time::Duration::ZERO;
    loop {
        let start = std::time::Instant::now();
        let more = e.capture_tick();
        worst = worst.max(start.elapsed());
        ticks += 1;
        if !more { break; }
        assert!(ticks < 200);
    }
    eprintln!("queued {} after {ticks} ticks; snapshot reports {:?}", e.queued(), e.snapshot().reports.len());
    assert!(ticks > 20, "work was split into slices ({ticks})");
    // The slicing itself is checked above. Wall time is only a guard: shared CI runners
    // (unoptimized build, antivirus on a fresh 50 MB file) are several times slower.
    let limit = if std::env::var_os("CI").is_some() { 10_000 } else { 1500 };
    assert!(worst < std::time::Duration::from_millis(limit), "a slice took {worst:?} (limit {limit} ms)");
    eprintln!("50 MB: {ticks} ticks, worst {:?}", worst);
    assert!(e.queued() > 200_000, "every line queued");
    let _ = unix_seconds;
}

// ---------------------------------------------------------------- location from EVE (0.1.1)

#[test]
fn eve_places_a_pilot_whose_log_has_no_location_yet() {
    let rig = Rig::new(&[1, 2]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    rig.fake.share_location(&[1, 2]);
    let here = rig.session(1, t - 100);     // logged in in space: no undock or jump line
    let there = rig.session(2, t - 100);
    let h1 = here.combat(t, 1);
    there.combat(t, 2);
    rig.fake.see(1, "4M6-GJ", t + 20);
    rig.fake.see(2, "Jita", t + 20);
    let e = rig.engine();
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws(), vec![h1], "EVE says 1 is in the fight and 2 is not");
    let snap = e.snapshot();
    assert!(snap.questions.is_empty(), "nobody is asked");
    let c1 = snap.characters.iter().find(|c| c.character_id == 1).unwrap();
    assert_eq!(c1.last_system.as_deref(), Some("4M6-GJ"));
    assert!(c1.system_from_eve && c1.location_shared);
    assert!(matches!(c1.state, CharacterState::Sharing));
}

#[test]
fn with_location_on_the_app_waits_for_eve_before_asking() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    rig.fake.share_location(&[1]);
    let log = rig.session(1, t - 100);
    let c1 = log.combat(t, 1);
    let e = rig.engine();
    rig.run(&e, 3);
    assert!(rig.fake.raws().is_empty());
    assert!(e.snapshot().questions.is_empty(), "no question while a sighting may still come");
    rig.fake.see(1, "4M6-GJ", rig.now());
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws(), vec![c1], "the backlog goes once EVE has placed the pilot");
}

#[test]
fn a_sighting_after_the_first_jump_cannot_place_lines_before_it() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    rig.fake.share_location(&[1]);
    let log = rig.session(1, t - 100);
    log.combat(t, 1);                       // where? the log does not say
    log.jump(t + 5, "4M6-GJ");
    let after = log.combat(t + 6, 2);
    rig.fake.see(1, "4M6-GJ", t + 10);      // after the jump: says nothing about t
    let e = rig.engine();
    rig.run(&e, 3);
    assert!(rig.fake.raws().is_empty(), "the line before the jump holds the rest back");
    rig.advance(100);                       // past the wait for a sighting
    rig.run(&e, 2);
    let qs = e.snapshot().questions;
    assert_eq!(qs.len(), 1, "so the pilot is asked");
    e.answer("BR-1", &qs[0].session_id, false);
    rig.run(&e, 3);
    assert_eq!(rig.fake.raws(), vec![after], "after the jump the log decides");
}

#[test]
fn without_location_the_app_asks_at_once_and_ignores_stray_sightings() {
    let rig = Rig::new(&[1]);
    let t = rig.now() - 60;
    rig.fake.open("BR-1", &["4M6-GJ"], t - 30);
    let log = rig.session(1, t - 100);
    log.combat(t, 1);
    rig.fake.see(2, "4M6-GJ", t);           // another device's character: never stored
    let e = rig.engine();
    rig.run(&e, 3);
    assert!(rig.fake.raws().is_empty());
    assert_eq!(e.snapshot().questions.len(), 1);
}

//! The capture engine.
//!
//! Two loops, both driven by plain ticks so tests can step them by hand:
//!
//! * **capture** (every second): find session files, read new complete lines from each
//!   (tracking the character's solar system), then for every live report evaluate lines
//!   against the sharing rules and queue the ones that may leave the PC.
//! * **net** (every 2 s for sending; status every 10 s; /me every 5 min): send queued
//!   lines in batches, refresh the active reports, react to errors.
//!
//! Crash safety: queuing a line and advancing that report's scan position happen in ONE
//! SQLite transaction, and a queued line is deleted only after the server accepted it. A
//! crash can therefore cause a resend (the server ignores it: same sessionId + offset), but
//! never a gap. Pause/switch-off intervals are persisted, so a line written while paused is
//! rejected on every later pass — catch-up and restarts included.

use crate::api::{ActiveReport, Api, ApiError, LinesRequest, LinkedCharacter, RawLine, MAX_LINES_PER_BATCH, MAX_RAW_LENGTH};
use crate::logline;
use crate::tail;
use crate::token::TokenStore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;   // ms since the Unix epoch

pub fn system_clock() -> Clock {
    Arc::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0))
}

#[derive(Clone)]
pub struct Config {
    pub db_path: PathBuf,
    pub gamelogs_dir: PathBuf,
    pub device_name: String,
    pub tail_interval: Duration,
    pub send_interval: Duration,
    pub status_interval: Duration,
    pub me_interval: Duration,
    /// Bytes read per capture tick across all files; more is left for the next tick.
    pub read_budget: usize,
    /// Session files whose name says they started longer ago than this are ignored.
    pub track_window_secs: i64,
    /// Queued lines older than this are dropped unsent.
    pub queue_ttl_secs: i64,
    pub max_backoff_secs: u64,
    pub clock: Clock,
}

impl Config {
    pub fn new(db_path: PathBuf, gamelogs_dir: PathBuf) -> Self {
        Self {
            db_path, gamelogs_dir, device_name: "Windows PC".into(),
            tail_interval: Duration::from_secs(1), send_interval: Duration::from_secs(2),
            status_interval: Duration::from_secs(10), me_interval: Duration::from_secs(300),
            read_budget: 2 << 20, track_window_secs: 48 * 3600, queue_ttl_secs: 24 * 3600, max_backoff_secs: 300,
            clock: system_clock(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Connectivity { SignedOut, Connecting, Online, Offline }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShareMode { Auto, Ask }

#[derive(Debug, Clone, Serialize)]
pub struct SentLine { pub seq: u64, pub character_id: i64, pub report_id: String, pub timestamp: String, pub raw: String }

/// "Is this character in the fight?" — the system is unknown and a shareable line is waiting.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Question { pub report_id: String, pub report_title: String, pub session_id: String, pub character_id: i64, pub character_name: Option<String> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CharacterState { NotLinked, Off, Idle, Sharing, OtherSystem, Waiting }

#[derive(Debug, Clone, Serialize)]
pub struct CharacterView {
    pub character_id: i64,
    pub name: Option<String>,
    pub linked: bool,
    pub enabled: bool,
    pub last_system: Option<String>,
    /// last_system came from EVE (ESI), not from the log.
    pub system_from_eve: bool,
    /// Signed in with the location scope.
    pub location_shared: bool,
    pub active: bool,          // its log was written in the last 10 minutes
    pub state: CharacterState,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReportView { pub report_id: String, pub title: String, pub systems: Vec<String>, pub started_at: String, pub state: String, pub url: Option<String>, pub consent: Option<bool> }

#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub connectivity: Connectivity,
    pub last_error: Option<String>,
    pub paused: bool,
    pub share_mode: ShareMode,
    pub folder: String,
    pub folder_found: bool,
    pub characters: Vec<CharacterView>,
    pub reports: Vec<ReportView>,
    pub questions: Vec<Question>,
    pub queued: u64,
    pub sent_total: u64,
    pub last_seq: u64,
    pub unrecognized_lines: u64,
}

#[derive(Default)]
struct Shared {
    connectivity: Option<Connectivity>,
    last_error: Option<String>,
    linked: Vec<LinkedCharacter>,
    reports: Vec<ActiveReport>,
    questions: Vec<Question>,
    folder_found: bool,
    next_send_at: i64,
    failures: u32,
    batch_size: usize,
    next_status_at: i64,
    status_every_ms: i64,
    next_me_at: i64,
    feed: VecDeque<SentLine>,
    seq: u64,
    sent_total: u64,
    unrecognized: u64,
    /// When this engine first saw each live report (ms): with location from EVE, the question waits a little for a sighting.
    report_seen_at: HashMap<String, i64>,
}

pub struct Engine {
    cfg: Config,
    db: Mutex<Connection>,
    api: Arc<dyn Api>,
    tokens: Arc<dyn TokenStore>,
    shared: Mutex<Shared>,
    stop: AtomicBool,
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, character_id INTEGER NOT NULL, file_started INTEGER NOT NULL,
  session_id TEXT, listener TEXT, read_offset INTEGER NOT NULL DEFAULT 0,
  last_ts INTEGER, last_system TEXT
);
-- How far each report has evaluated each file, and the system the character was in there.
CREATE TABLE IF NOT EXISTS scans (
  report_id TEXT NOT NULL, path TEXT NOT NULL, offset INTEGER NOT NULL DEFAULT 0, system TEXT,
  PRIMARY KEY (report_id, path)
);
CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id TEXT NOT NULL, character_id INTEGER NOT NULL, session_id TEXT NOT NULL,
  offset INTEGER NOT NULL, ts TEXT NOT NULL, raw TEXT NOT NULL, enqueued_at INTEGER NOT NULL,
  UNIQUE (report_id, session_id, offset)
);
-- Sharing paused (character_id NULL) or a character switched off. end_ms NULL = still on.
CREATE TABLE IF NOT EXISTS pauses (id INTEGER PRIMARY KEY AUTOINCREMENT, character_id INTEGER, start_ms INTEGER NOT NULL, end_ms INTEGER);
CREATE TABLE IF NOT EXISTS answers (report_id TEXT NOT NULL, session_id TEXT NOT NULL, in_fight INTEGER NOT NULL, PRIMARY KEY (report_id, session_id));
CREATE TABLE IF NOT EXISTS consent (report_id TEXT PRIMARY KEY, granted INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Where EVE (ESI, via the server) saw a linked character, and when (unix seconds).
CREATE TABLE IF NOT EXISTS sightings (character_id INTEGER NOT NULL, at INTEGER NOT NULL, system TEXT NOT NULL, PRIMARY KEY (character_id, at));
"#;

/// How long a live report waits for a first sighting before asking "Is X in the fight?".
const SIGHTING_GRACE_MS: i64 = 90_000;

struct Pause { character_id: Option<i64>, start_ms: i64, end_ms: Option<i64> }

/// A line with timestamp `ts` (whole seconds) falls in the interval if any part of that
/// second overlaps it — the conservative reading.
fn paused_at(pauses: &[Pause], character_id: i64, ts: i64) -> bool {
    let (a, b) = (ts * 1000, ts * 1000 + 999);
    pauses.iter().any(|p| (p.character_id.is_none() || p.character_id == Some(character_id)) && p.start_ms <= b && p.end_ms.map_or(true, |e| e >= a))
}

fn parse_iso(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 { return None; }
    let n = |r: std::ops::Range<usize>| s.get(r).and_then(|x| x.parse::<i64>().ok());
    logline::unix_seconds(n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?)
}

impl Engine {
    pub fn new(cfg: Config, api: Arc<dyn Api>, tokens: Arc<dyn TokenStore>) -> Result<Arc<Self>, String> {
        if let Some(p) = cfg.db_path.parent() { std::fs::create_dir_all(p).map_err(|e| format!("data folder: {e}"))?; }
        let db = Connection::open(&cfg.db_path).map_err(|e| format!("queue database: {e}"))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;").map_err(|e| e.to_string())?;
        db.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        // 0.1.1: timestamp of a session's first location line. Files read by 0.1.0 that already
        // found one get their start time, so a sighting is never used for them.
        let has_col = db.prepare("SELECT 1 FROM pragma_table_info('files') WHERE name='first_loc_ts'").and_then(|mut s| s.exists([])).unwrap_or(false);
        if !has_col {
            db.execute_batch("ALTER TABLE files ADD COLUMN first_loc_ts INTEGER; UPDATE files SET first_loc_ts = file_started WHERE last_system IS NOT NULL;").map_err(|e| e.to_string())?;
        }
        let signed_in = tokens.get().is_some();
        let e = Arc::new(Self {
            cfg, db: Mutex::new(db), api, tokens,
            shared: Mutex::new(Shared { connectivity: Some(if signed_in { Connectivity::Connecting } else { Connectivity::SignedOut }), batch_size: MAX_LINES_PER_BATCH, status_every_ms: 0, ..Default::default() }),
            stop: AtomicBool::new(false),
        });
        e.shared.lock().unwrap().status_every_ms = e.cfg.status_interval.as_millis() as i64;
        Ok(e)
    }

    fn now(&self) -> i64 { (self.cfg.clock)() }

    // ------------------------------------------------------------------ settings

    fn setting(&self, key: &str) -> Option<String> {
        self.db.lock().unwrap().query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0)).optional().ok().flatten()
    }
    fn set_setting(&self, key: &str, value: &str) {
        let _ = self.db.lock().unwrap().execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value]);
    }
    /// Interface preferences (first-run done, tray notice seen…). Kept apart from engine keys.
    pub fn ui_setting(&self, key: &str) -> Option<String> { self.setting(&format!("ui.{key}")) }
    pub fn set_ui_setting(&self, key: &str, value: &str) { self.set_setting(&format!("ui.{key}"), value) }
    pub fn share_mode(&self) -> ShareMode { if self.setting("share_mode").as_deref() == Some("ask") { ShareMode::Ask } else { ShareMode::Auto } }
    pub fn set_share_mode(&self, m: ShareMode) { self.set_setting("share_mode", if m == ShareMode::Ask { "ask" } else { "auto" }); }
    pub fn folder(&self) -> PathBuf { self.setting("gamelogs_dir").map(PathBuf::from).unwrap_or_else(|| self.cfg.gamelogs_dir.clone()) }
    pub fn set_folder(&self, p: &Path) -> Result<(), String> {
        if tail::is_forbidden(p) { return Err("That is the Chatlogs folder. The companion only reads Gamelogs.".into()); }
        if !p.is_dir() { return Err("Folder not found.".into()); }
        self.set_setting("gamelogs_dir", &p.to_string_lossy());
        Ok(())
    }

    // ------------------------------------------------------------------ commands

    fn open_pause(&self, character_id: Option<i64>) -> bool {
        let db = self.db.lock().unwrap();
        db.query_row("SELECT 1 FROM pauses WHERE character_id IS ? AND end_ms IS NULL", [character_id], |_| Ok(())).optional().ok().flatten().is_some()
    }
    fn set_pause(&self, character_id: Option<i64>, on: bool) {
        let now = self.now();
        let open = self.open_pause(character_id);
        let db = self.db.lock().unwrap();
        if on && !open { let _ = db.execute("INSERT INTO pauses(character_id,start_ms) VALUES(?,?)", params![character_id, now]); }
        if !on && open { let _ = db.execute("UPDATE pauses SET end_ms=? WHERE character_id IS ? AND end_ms IS NULL", params![now, character_id]); }
    }
    /// Pause all sharing. Lines written meanwhile are never sent.
    pub fn set_paused(&self, paused: bool) { self.set_pause(None, paused) }
    pub fn is_paused(&self) -> bool { self.open_pause(None) }
    /// Switch one character's sharing. Lines written while off are never sent.
    pub fn set_character_enabled(&self, character_id: i64, enabled: bool) { self.set_pause(Some(character_id), !enabled) }

    pub fn answer(&self, report_id: &str, session_id: &str, in_fight: bool) {
        let _ = self.db.lock().unwrap().execute("INSERT OR REPLACE INTO answers(report_id,session_id,in_fight) VALUES(?,?,?)", params![report_id, session_id, in_fight]);
        self.shared.lock().unwrap().questions.retain(|q| !(q.report_id == report_id && q.session_id == session_id));
    }
    pub fn set_consent(&self, report_id: &str, granted: bool) {
        let _ = self.db.lock().unwrap().execute("INSERT OR REPLACE INTO consent(report_id,granted) VALUES(?,?)", params![report_id, granted]);
    }
    fn consent(&self, report_id: &str) -> Option<bool> {
        self.db.lock().unwrap().query_row("SELECT granted FROM consent WHERE report_id=?", [report_id], |r| r.get::<_, bool>(0)).optional().ok().flatten()
    }

    pub fn sign_in(&self, open_browser: &dyn Fn(&str) -> Result<(), String>) -> Result<(), String> {
        // Already signed in: this adds a character to the same device (the server rotates the token).
        let current = self.tokens.get();
        let token = crate::auth::sign_in(self.api.as_ref(), &self.cfg.device_name, Duration::from_secs(600), current.as_deref(), open_browser)?;
        self.tokens.set(&token)?;
        let mut s = self.shared.lock().unwrap();
        s.connectivity = Some(Connectivity::Connecting);
        s.last_error = None; s.next_me_at = 0; s.next_status_at = 0; s.next_send_at = 0; s.failures = 0;
        Ok(())
    }
    pub fn sign_out(&self) {
        if let Some(t) = self.tokens.get() { let _ = self.api.delete_device(&t); }
        self.tokens.delete();
        let mut s = self.shared.lock().unwrap();
        s.connectivity = Some(Connectivity::SignedOut); s.linked.clear(); s.reports.clear(); s.questions.clear();
    }

    // ------------------------------------------------------------------ capture

    /// One capture pass. Returns true if a read budget ran out (more to do right away).
    pub fn capture_tick(&self) -> bool {
        let dir = self.folder();
        let found = dir.is_dir() && !tail::is_forbidden(&dir);
        self.shared.lock().unwrap().folder_found = found;
        if !found { return false; }
        self.discover(&dir);
        let mut budget = self.cfg.read_budget;
        let mut backlog = self.track_files(&mut budget);
        backlog |= self.evaluate(&mut budget);
        backlog
    }

    fn discover(&self, dir: &Path) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let horizon = self.now() / 1000 - self.cfg.track_window_secs;
        let db = self.db.lock().unwrap();
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().into_owned();
            let Some((started, Some(cid))) = logline::filename(&name) else { continue };
            if started < horizon { continue; }
            let path = ent.path();
            if tail::is_forbidden(&path) || !ent.file_type().map(|t| t.is_file()).unwrap_or(false) { continue; }
            let _ = db.execute("INSERT OR IGNORE INTO files(path,character_id,file_started) VALUES(?,?,?)", params![path.to_string_lossy(), cid, started]);
        }
    }

    /// Read new complete lines of every recent file: header, last timestamp, last system.
    fn track_files(&self, budget: &mut usize) -> bool {
        let horizon = self.now() / 1000 - self.cfg.track_window_secs;
        let rows: Vec<(String, Option<String>, i64)> = {
            let db = self.db.lock().unwrap();
            let mut st = db.prepare("SELECT path, session_id, read_offset FROM files WHERE file_started >= ? ORDER BY file_started").unwrap();
            st.query_map([horizon], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().flatten().collect()
        };
        let mut backlog = false;
        for (path, session_id, offset) in rows {
            if *budget == 0 { return true; }
            let p = PathBuf::from(&path);
            let Ok((lines, next)) = tail::read_lines(&p, offset as u64, *budget) else { continue };
            let used = (next - offset as u64) as usize;
            *budget = budget.saturating_sub(used);
            if used > 0 && *budget == 0 { backlog = true; }
            let db = self.db.lock().unwrap();
            let mut skip = 0usize;
            if session_id.is_none() {
                // Header first: wait until it is complete.
                let texts: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
                let h = logline::header(&texts);
                if !h.complete { continue; }
                skip = lines.iter().position(|l| logline::frame(&l.text).is_some()).unwrap_or(lines.len());
                let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let sid = logline::session_key(&name, &h);
                let _ = db.execute("UPDATE files SET session_id=?, listener=? WHERE path=?", params![sid, h.listener, path]);
            }
            let (mut last_ts, mut last_sys, mut first_loc): (Option<i64>, Option<String>, Option<i64>) = (None, None, None);
            for l in &lines[skip..] {
                if let Some(f) = logline::frame(&l.text) {
                    last_ts = Some(f.ts);
                    if let Some(s) = logline::location(&f) { last_sys = Some(s); first_loc.get_or_insert(f.ts); }
                }
            }
            let _ = db.execute(
                "UPDATE files SET read_offset=?, last_ts=COALESCE(?, last_ts), last_system=COALESCE(?, last_system), first_loc_ts=COALESCE(first_loc_ts, ?) WHERE path=?",
                params![next as i64, last_ts, last_sys, first_loc, path]);
        }
        backlog
    }

    fn live_reports(&self) -> Vec<ActiveReport> {
        self.shared.lock().unwrap().reports.iter().filter(|r| r.state == "live").cloned().collect()
    }

    /// Apply the sharing rules for every live report and queue what may be sent.
    fn evaluate(&self, budget: &mut usize) -> bool {
        let linked: HashMap<i64, LinkedCharacter> = self.shared.lock().unwrap().linked.iter().map(|c| (c.character_id, c.clone())).collect();
        let mode = self.share_mode();
        let mut questions = Vec::new();
        let mut backlog = false;
        let mut unrecognized = 0u64;
        for report in self.live_reports() {
            match self.consent(&report.report_id) {
                Some(true) => {}
                Some(false) => continue,
                None if mode == ShareMode::Auto => self.set_consent(&report.report_id, true),
                None => continue,     // "Ask me each time": the UI asks.
            }
            let Some(started) = parse_iso(&report.started_at) else { continue };
            let systems: HashSet<String> = report.systems.iter().map(|s| s.name.to_lowercase()).collect();
            let (files, pauses, answers) = {
                let db = self.db.lock().unwrap();
                let mut st = db.prepare("SELECT path, character_id, session_id, read_offset, file_started, first_loc_ts FROM files WHERE session_id IS NOT NULL AND last_ts >= ?").unwrap();
                let files: Vec<(String, i64, String, i64, i64, Option<i64>)> = st.query_map([started], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).unwrap().flatten().collect();
                let mut st = db.prepare("SELECT character_id, start_ms, end_ms FROM pauses").unwrap();
                let pauses: Vec<Pause> = st.query_map([], |r| Ok(Pause { character_id: r.get(0)?, start_ms: r.get(1)?, end_ms: r.get(2)? })).unwrap().flatten().collect();
                let mut st = db.prepare("SELECT session_id, in_fight FROM answers WHERE report_id=?").unwrap();
                let answers: HashMap<String, bool> = st.query_map([&report.report_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect();
                (files, pauses, answers)
            };
            let waiting_for_sighting = |cid: i64| linked.get(&cid).map_or(false, |c| c.location_shared)
                && self.shared.lock().unwrap().report_seen_at.get(&report.report_id).map_or(true, |&t| self.now() - t < SIGHTING_GRACE_MS);
            for (path, cid, sid, read_offset, file_started, first_loc_ts) in files {
                if !linked.contains_key(&cid) { continue; }        // never linked → never shared
                if *budget == 0 { return true; }
                let (mut offset, mut system): (i64, Option<String>) = self.db.lock().unwrap()
                    .query_row("SELECT offset, system FROM scans WHERE report_id=? AND path=?", params![report.report_id, path], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional().ok().flatten().unwrap_or((0, None));
                if offset >= read_offset { continue; }
                let want = ((read_offset - offset) as usize).min(*budget);
                let Ok((lines, _)) = tail::read_lines(Path::new(&path), offset as u64, want) else { continue };
                // Sightings that can place this session's lines before its first location line: a
                // jump or undock always writes one, so until then the pilot has not changed system
                // since the session started (a pod death can still move them; hence the closest one).
                let seen: Vec<(i64, String)> = if system.is_none() { self.sightings_for(cid, file_started, first_loc_ts) } else { Vec::new() };
                let mut queued: Vec<RawLine> = Vec::new();
                let mut blocked = false;
                let start_offset = offset;
                for l in &lines {
                    if l.offset as i64 >= read_offset { break; }
                    if let Some(f) = logline::frame(&l.text) {
                        if let Some(s) = logline::location(&f) {
                            system = Some(s);
                        } else if logline::shareable(&f) && f.ts >= started && !paused_at(&pauses, cid, f.ts) {
                            let in_fight = match &system {
                                Some(s) => Some(systems.contains(&s.to_lowercase())),
                                // The pilot's own answer first, then the sighting closest in time.
                                None => answers.get(&sid).copied().or_else(|| {
                                    seen.iter().min_by_key(|(at, _)| (at - f.ts).abs()).map(|(_, s)| systems.contains(&s.to_lowercase()))
                                }),
                            };
                            match in_fight {
                                None => { blocked = true; break; }       // ask (or wait for a sighting); send nothing until then
                                Some(true) => {
                                    if l.text.len() <= MAX_RAW_LENGTH {
                                        queued.push(RawLine { offset: l.offset, timestamp: logline::iso(f.ts), raw: l.text.clone() });
                                    } else { unrecognized += 1; }
                                }
                                Some(false) => {}
                            }
                        }
                    }
                    offset = l.end as i64;     // evaluated: never looked at again for this report
                }
                *budget = budget.saturating_sub((offset - start_offset).max(0) as usize);
                if blocked && !waiting_for_sighting(cid) {
                    questions.push(Question { report_id: report.report_id.clone(), report_title: report.title.clone(), session_id: sid.clone(), character_id: cid, character_name: linked.get(&cid).map(|c| c.character_name.clone()) });
                }
                // Queue + scan position, atomically.
                let now = self.now();
                let mut db = self.db.lock().unwrap();
                let tx = db.transaction().unwrap();
                for q in &queued {
                    let _ = tx.execute("INSERT OR IGNORE INTO queue(report_id,character_id,session_id,offset,ts,raw,enqueued_at) VALUES(?,?,?,?,?,?,?)",
                        params![report.report_id, cid, sid, q.offset as i64, q.timestamp, q.raw, now]);
                }
                let _ = tx.execute("INSERT INTO scans(report_id,path,offset,system) VALUES(?,?,?,?) ON CONFLICT(report_id,path) DO UPDATE SET offset=excluded.offset, system=excluded.system",
                    params![report.report_id, path, offset, system]);
                if tx.commit().is_err() { continue; }
                if !blocked && offset < read_offset { backlog = true; }
            }
        }
        let mut s = self.shared.lock().unwrap();
        s.questions = questions;
        s.unrecognized += unrecognized;
        backlog
    }

    // ------------------------------------------------------------------ net

    pub fn net_tick(&self) {
        let Some(token) = self.tokens.get() else {
            self.shared.lock().unwrap().connectivity = Some(Connectivity::SignedOut);
            return;
        };
        let now = self.now();
        let (me_due, status_due, send_due) = {
            let s = self.shared.lock().unwrap();
            (now >= s.next_me_at, now >= s.next_status_at, now >= s.next_send_at)
        };
        if me_due { self.refresh_me(&token); }
        if status_due { self.refresh_status(&token); }
        self.expire_queue();
        if send_due { self.send(&token); }
    }

    fn net_error(&self, e: &ApiError) {
        let mut s = self.shared.lock().unwrap();
        match e {
            ApiError::Status { status: 401, .. } => {
                drop(s);
                self.tokens.delete();
                let mut s = self.shared.lock().unwrap();
                s.connectivity = Some(Connectivity::SignedOut);
                s.last_error = Some("signed_out".into());
            }
            ApiError::Network => { s.connectivity = Some(Connectivity::Offline); s.last_error = Some("offline".into()); }
            ApiError::Status { code, .. } => { s.last_error = Some(code.clone()); }
            ApiError::Decode => { s.last_error = Some("bad_response".into()); }
        }
    }

    fn refresh_me(&self, token: &str) {
        let now = self.now();
        match self.api.me(token) {
            Ok(me) => {
                let mut s = self.shared.lock().unwrap();
                s.linked = me.characters;
                s.next_me_at = now + self.cfg.me_interval.as_millis() as i64;
                if s.connectivity != Some(Connectivity::Online) { s.connectivity = Some(Connectivity::Online); s.last_error = None; }
            }
            Err(e) => { self.net_error(&e); self.shared.lock().unwrap().next_me_at = now + 10_000; }
        }
    }

    fn refresh_status(&self, token: &str) {
        let now = self.now();
        match self.api.status(token) {
            Ok(st) => {
                let every = (st.poll_after_seconds.clamp(1, 60) * 1000) as i64;
                let every = every.min(self.cfg.status_interval.as_millis() as i64);
                let live: HashSet<String> = st.reports.iter().filter(|r| r.state == "live").map(|r| r.report_id.clone()).collect();
                self.store_sightings(&st.locations);
                {
                    let mut s = self.shared.lock().unwrap();
                    for r in &live { s.report_seen_at.entry(r.clone()).or_insert(now); }
                    s.report_seen_at.retain(|r, _| live.contains(r));
                    s.reports = st.reports;
                    s.status_every_ms = every;
                    s.next_status_at = now + every;
                    s.connectivity = Some(Connectivity::Online);
                    if s.last_error.as_deref() == Some("offline") { s.last_error = None; }
                    // Back online: don't sit out a long backoff, send now.
                    if s.failures > 0 { s.failures = 0; s.next_send_at = now; }
                }
                // A report that is no longer live: nothing more for it leaves the PC.
                let db = self.db.lock().unwrap();
                let queued: Vec<String> = { let mut q = db.prepare("SELECT DISTINCT report_id FROM queue").unwrap(); q.query_map([], |r| r.get(0)).unwrap().flatten().collect() };
                for rid in queued.into_iter().filter(|r| !live.contains(r)) {
                    let _ = db.execute("DELETE FROM queue WHERE report_id=?", [rid]);
                }
            }
            Err(e) => {
                self.net_error(&e);
                let every = self.shared.lock().unwrap().status_every_ms.max(1000);
                self.shared.lock().unwrap().next_status_at = now + every;
            }
        }
    }

    /// Keep what the server says about this device's characters' systems (linked ones only).
    fn store_sightings(&self, locations: &[crate::api::CharacterLocation]) {
        let linked: HashSet<i64> = self.shared.lock().unwrap().linked.iter().map(|c| c.character_id).collect();
        let horizon = self.now() / 1000 - self.cfg.track_window_secs;
        let db = self.db.lock().unwrap();
        for l in locations.iter().filter(|l| linked.contains(&l.character_id) && !l.name.is_empty()) {
            if let Some(at) = parse_iso(&l.observed_at) {
                let _ = db.execute("INSERT OR IGNORE INTO sightings(character_id, at, system) VALUES(?,?,?)", params![l.character_id, at, l.name]);
            }
        }
        let _ = db.execute("DELETE FROM sightings WHERE at < ?", [horizon]);
    }

    /// Sightings of `cid` from the session start up to (not including) its first location line.
    fn sightings_for(&self, cid: i64, session_start: i64, first_loc_ts: Option<i64>) -> Vec<(i64, String)> {
        let db = self.db.lock().unwrap();
        let mut st = db.prepare("SELECT at, system FROM sightings WHERE character_id=? AND at >= ? AND at < ? ORDER BY at").unwrap();
        st.query_map(params![cid, session_start, first_loc_ts.unwrap_or(i64::MAX)], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect()
    }

    fn expire_queue(&self) {
        let cutoff = self.now() - self.cfg.queue_ttl_secs * 1000;
        let _ = self.db.lock().unwrap().execute("DELETE FROM queue WHERE enqueued_at < ?", [cutoff]);
    }

    fn close_report_locally(&self, report_id: &str) {
        let _ = self.db.lock().unwrap().execute("DELETE FROM queue WHERE report_id=?", [report_id]);
        let mut s = self.shared.lock().unwrap();
        for r in s.reports.iter_mut().filter(|r| r.report_id == report_id) { r.state = "closed".into(); }
    }

    fn backoff(&self, retry_after: Option<u64>) {
        let mut s = self.shared.lock().unwrap();
        s.failures = s.failures.saturating_add(1);
        let exp = 2u64.saturating_pow(s.failures.min(16)).min(self.cfg.max_backoff_secs);
        let mut j = [0u8; 2];
        let _ = getrandom::fill(&mut j);
        let jitter = 0.5 + (u16::from_le_bytes(j) as f64 / u16::MAX as f64);   // 0.5–1.5
        let wait_ms = ((exp as f64 * 1000.0 * jitter) as i64).max(retry_after.unwrap_or(0) as i64 * 1000);
        s.next_send_at = self.now() + wait_ms;
    }

    /// Send queued lines: one batch per (report, character, session), oldest group first.
    fn send(&self, token: &str) {
        for _ in 0..20 {
            let batch_size = self.shared.lock().unwrap().batch_size.clamp(1, MAX_LINES_PER_BATCH);
            let group: Option<(String, i64, String)> = self.db.lock().unwrap()
                .query_row("SELECT report_id, character_id, session_id FROM queue ORDER BY id LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional().ok().flatten();
            let Some((report_id, character_id, session_id)) = group else { break };
            let rows: Vec<(i64, RawLine)> = {
                let db = self.db.lock().unwrap();
                let mut st = db.prepare("SELECT id, offset, ts, raw FROM queue WHERE report_id=? AND character_id=? AND session_id=? ORDER BY offset LIMIT ?").unwrap();
                st.query_map(params![report_id, character_id, session_id, batch_size as i64], |r| Ok((r.get(0)?, RawLine { offset: r.get::<_, i64>(1)? as u64, timestamp: r.get(2)?, raw: r.get(3)? })))
                    .unwrap().flatten().collect()
            };
            let req = LinesRequest { report_id: report_id.clone(), character_id, session_id, lines: rows.iter().map(|(_, l)| l.clone()).collect() };
            match self.api.lines(token, &req) {
                Ok(res) => {
                    {
                        let mut db = self.db.lock().unwrap();
                        let tx = db.transaction().unwrap();
                        for (id, _) in &rows { let _ = tx.execute("DELETE FROM queue WHERE id=?", [id]); }
                        let _ = tx.commit();
                    }
                    let mut s = self.shared.lock().unwrap();
                    s.failures = 0; s.next_send_at = self.now() + self.cfg.send_interval.as_millis() as i64;
                    s.connectivity = Some(Connectivity::Online);
                    if s.last_error.as_deref() == Some("offline") { s.last_error = None; }
                    s.sent_total += res.accepted;
                    for (_, l) in rows {
                        s.seq += 1;
                        let seq = s.seq;
                        s.feed.push_back(SentLine { seq, character_id, report_id: report_id.clone(), timestamp: l.timestamp, raw: l.raw });
                        while s.feed.len() > 500 { s.feed.pop_front(); }
                    }
                    drop(s);
                    if res.report_state != "live" { self.close_report_locally(&report_id); }
                }
                Err(e) => {
                    match &e {
                        ApiError::Status { status: 401, .. } => { self.net_error(&e); return; }
                        ApiError::Status { status: 403, .. } => {
                            let _ = self.db.lock().unwrap().execute("DELETE FROM queue WHERE character_id=?", [character_id]);
                            let mut s = self.shared.lock().unwrap();
                            s.linked.retain(|c| c.character_id != character_id);
                            s.next_me_at = 0;
                        }
                        ApiError::Status { status: 404 | 409, .. } => self.close_report_locally(&report_id),
                        ApiError::Status { status: 413, .. } => { let mut s = self.shared.lock().unwrap(); s.batch_size = (batch_size / 2).max(1); }
                        ApiError::Status { status: 400, .. } => {
                            // The server can't take this batch as it is; drop it rather than loop forever.
                            let db = self.db.lock().unwrap();
                            for (id, _) in &rows { let _ = db.execute("DELETE FROM queue WHERE id=?", [id]); }
                        }
                        _ => {}
                    }
                    if e.is_retryable() {
                        let ra = if let ApiError::Status { retry_after, .. } = &e { *retry_after } else { None };
                        self.net_error(&e);
                        self.backoff(ra);
                        return;
                    }
                    if !matches!(e, ApiError::Status { status: 413, .. }) { self.net_error(&e); }
                }
            }
        }
    }

    // ------------------------------------------------------------------ views

    pub fn sent_since(&self, seq: u64) -> Vec<SentLine> {
        self.shared.lock().unwrap().feed.iter().filter(|l| l.seq > seq).cloned().collect()
    }

    pub fn queued(&self) -> u64 {
        self.db.lock().unwrap().query_row("SELECT COUNT(*) FROM queue", [], |r| r.get::<_, i64>(0)).unwrap_or(0) as u64
    }

    pub fn snapshot(&self) -> Snapshot {
        let now = self.now();
        let paused = self.is_paused();
        let (files, off, seen): (Vec<(i64, Option<String>, Option<String>, Option<i64>, String)>, HashSet<i64>, HashMap<i64, String>) = {
            let db = self.db.lock().unwrap();
            let mut st = db.prepare("SELECT character_id, listener, last_system, last_ts, path FROM files ORDER BY file_started").unwrap();
            let f = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap().flatten().collect();
            let mut st = db.prepare("SELECT character_id FROM pauses WHERE character_id IS NOT NULL AND end_ms IS NULL").unwrap();
            let o = st.query_map([], |r| r.get(0)).unwrap().flatten().collect();
            // Latest sighting per character, if under 10 minutes old.
            let mut st = db.prepare("SELECT character_id, system FROM sightings s WHERE at >= ? AND at = (SELECT MAX(at) FROM sightings WHERE character_id=s.character_id)").unwrap();
            let seen = st.query_map([now / 1000 - 600], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect();
            (f, o, seen)
        };
        let s = self.shared.lock().unwrap();
        let live: Vec<&ActiveReport> = s.reports.iter().filter(|r| r.state == "live").collect();
        let mut by_char: HashMap<i64, CharacterView> = HashMap::new();
        let mut newest_located: HashMap<i64, bool> = HashMap::new();     // newest log file has a location line
        let blank = |cid: i64, linked: bool| CharacterView { character_id: cid, name: None, linked, enabled: true, last_system: None, system_from_eve: false, location_shared: false, active: false, state: CharacterState::Idle };
        for (cid, listener, sys, last_ts, _path) in files {
            let v = by_char.entry(cid).or_insert(blank(cid, false));
            if listener.is_some() { v.name = listener; }
            newest_located.insert(cid, sys.is_some());
            if sys.is_some() { v.last_system = sys; }
            if last_ts.map_or(false, |t| t * 1000 >= now - 600_000) { v.active = true; }
        }
        for c in &s.linked {
            let v = by_char.entry(c.character_id).or_insert(blank(c.character_id, true));
            v.linked = true;
            v.location_shared = c.location_shared;
            v.name = Some(c.character_name.clone());
            // The log has not placed this session yet: show where EVE saw the character.
            if !newest_located.get(&c.character_id).copied().unwrap_or(false) {
                if let Some(sys) = seen.get(&c.character_id) { v.last_system = Some(sys.clone()); v.system_from_eve = true; }
            }
        }
        let mut characters: Vec<CharacterView> = by_char.into_values().map(|mut v| {
            v.enabled = !off.contains(&v.character_id);
            v.state = if !v.linked { CharacterState::NotLinked }
                else if !v.enabled { CharacterState::Off }
                else if s.questions.iter().any(|q| q.character_id == v.character_id) { CharacterState::Waiting }
                else if live.is_empty() || paused { CharacterState::Idle }
                else if let Some(sys) = &v.last_system {
                    if live.iter().any(|r| r.systems.iter().any(|x| x.name.eq_ignore_ascii_case(sys))) { CharacterState::Sharing } else { CharacterState::OtherSystem }
                } else { CharacterState::Idle };
            v
        }).collect();
        characters.sort_by(|a, b| b.active.cmp(&a.active).then(a.name.cmp(&b.name)));
        let reports = s.reports.iter().map(|r| ReportView {
            report_id: r.report_id.clone(), title: r.title.clone(), systems: r.systems.iter().map(|x| x.name.clone()).collect(),
            started_at: r.started_at.clone(), state: r.state.clone(), url: r.url.clone(), consent: None,
        }).collect::<Vec<_>>();
        let snapshot = Snapshot {
            connectivity: s.connectivity.unwrap_or(Connectivity::SignedOut), last_error: s.last_error.clone(), paused,
            share_mode: ShareMode::Auto, folder: String::new(), folder_found: s.folder_found, characters, reports,
            questions: s.questions.clone(), queued: 0, sent_total: s.sent_total, last_seq: s.seq, unrecognized_lines: s.unrecognized,
        };
        drop(s);
        let mut snap = snapshot;
        snap.queued = self.queued();
        snap.share_mode = self.share_mode();
        snap.folder = self.folder().to_string_lossy().into_owned();
        for r in snap.reports.iter_mut() { r.consent = self.consent(&r.report_id); }
        snap
    }

    // ------------------------------------------------------------------ threads

    /// Run both loops on background threads until `stop()`.
    pub fn start(self: &Arc<Self>) -> Vec<std::thread::JoinHandle<()>> {
        let a = Arc::clone(self);
        let capture = std::thread::Builder::new().name("capture".into()).spawn(move || {
            while !a.stop.load(Ordering::Relaxed) {
                let more = a.capture_tick();
                std::thread::sleep(if more { Duration::from_millis(20) } else { a.cfg.tail_interval });
            }
        }).expect("capture thread");
        let b = Arc::clone(self);
        let net = std::thread::Builder::new().name("net".into()).spawn(move || {
            while !b.stop.load(Ordering::Relaxed) {
                b.net_tick();
                std::thread::sleep(Duration::from_millis(250));
            }
        }).expect("net thread");
        vec![capture, net]
    }

    pub fn stop(&self) { self.stop.store(true, Ordering::Relaxed); }
}

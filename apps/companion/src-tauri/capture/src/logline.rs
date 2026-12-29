//! Minimal line reading for the capture engine: the frame, reload and location lines, the
//! file header, and the session key. The full parse (damage, reps, ammo…) lives in the
//! TypeScript `@td-warfare/log-parser` and on the server — the engine only decides what
//! may leave the PC. Patterns: docs/log-format.md.

use regex::Regex;
use std::sync::OnceLock;

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("valid regex"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame<'a> {
    /// Seconds since the Unix epoch (EVE time is UTC).
    pub ts: i64,
    /// "combat", "notify", "None"…
    pub line_type: &'a str,
    pub body: &'a str,
}

/// "[ 2026.11.25 01:32:22 ] (combat) body"
pub fn frame(line: &str) -> Option<Frame<'_>> {
    static R: OnceLock<Regex> = OnceLock::new();
    let line = line.strip_prefix('\u{feff}').unwrap_or(line);
    let c = re(&R, r"^\[\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\]\s*\(([^)]*)\)\s?").captures(line)?;
    let n = |i: usize| c.get(i).unwrap().as_str().parse::<i64>().ok();
    let ts = unix_seconds(n(1)?, n(2)?, n(3)?, n(4)?, n(5)?, n(6)?)?;
    let whole = c.get(0).unwrap();
    Some(Frame { ts, line_type: c.get(7).unwrap().as_str(), body: &line[whole.end()..] })
}

/// Civil date → Unix seconds (UTC). None for impossible dates.
pub fn unix_seconds(y: i64, m: i64, d: i64, hh: i64, mm: i64, ss: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 { return None; }
    let mdays = [31, if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if d > mdays[(m - 1) as usize] { return None; }
    // days_from_civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146097 + doe - 719468) * 86400 + hh * 3600 + mm * 60 + ss)
}

pub fn iso(ts: i64) -> String {
    let days = ts.div_euclid(86400);
    let secs = ts.rem_euclid(86400);
    // civil_from_days
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs % 3600 / 60, secs % 60)
}

pub fn strip_markup(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    let t = re(&R, r"<[^>]*>").replace_all(s, "");
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "(notify) Loading the <charge> into the <module>; this will take approximately <n> seconds."
pub fn is_reload(f: &Frame) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    f.line_type == "notify"
        && re(&R, r"^Loading the .+? into the .+?; this will take approximately \d+(?:\.\d+)? seconds\.?$").is_match(&strip_markup(f.body))
}

/// The solar system a jump or undock line puts the character in.
pub fn location(f: &Frame) -> Option<String> {
    static J: OnceLock<Regex> = OnceLock::new();
    static U: OnceLock<Regex> = OnceLock::new();
    let plain = strip_markup(f.body);
    if let Some(c) = re(&U, r"^Undocking from .+ to (.+?) solar system\.?$").captures(&plain) {
        return Some(c[1].trim().to_string());
    }
    if let Some(c) = re(&J, r"^Jumping from .+? to (.+?)\.?$").captures(&plain) {
        return Some(c[1].trim().to_string());
    }
    None
}

/// DEFAULT DENY: only "(combat)" lines and recognised reload lines may leave the PC.
pub fn shareable(f: &Frame) -> bool {
    f.line_type == "combat" || is_reload(f)
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Header {
    pub listener: Option<String>,
    /// ISO UTC, e.g. "2026-01-01T12:00:00Z".
    pub session_started: Option<String>,
    /// True once the closing dashed line was seen.
    pub complete: bool,
}

/// Header from the first lines of a file. Real files: a dashed block of 5 lines.
pub fn header(lines: &[&str]) -> Header {
    static L: OnceLock<Regex> = OnceLock::new();
    static S: OnceLock<Regex> = OnceLock::new();
    let mut h = Header::default();
    let mut dashes = 0;
    for raw in lines.iter().take(12) {
        let l = raw.strip_prefix('\u{feff}').unwrap_or(raw);
        if frame(l).is_some() { h.complete = true; break; }
        if l.trim_start().starts_with("----") { dashes += 1; if dashes == 2 { h.complete = true; break; } continue; }
        if let Some(c) = re(&L, r"^\s*Listener:\s*(.*?)\s*$").captures(l) {
            h.listener = Some(c[1].to_string()).filter(|s| !s.is_empty());
        }
        if let Some(c) = re(&S, r"^\s*Session Started:\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*$").captures(l) {
            let n = |i: usize| c[i].parse::<i64>().unwrap_or(-1);
            h.session_started = unix_seconds(n(1), n(2), n(3), n(4), n(5), n(6)).map(iso);
        }
    }
    h
}

/// "YYYYMMDD_HHMMSS_<characterID>.txt" → (session start, character id). Files without an
/// id were written before character selection and carry nothing.
pub fn filename(name: &str) -> Option<(i64, Option<i64>)> {
    static R: OnceLock<Regex> = OnceLock::new();
    let c = re(&R, r"(?i)^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_(\d+))?\.txt$").captures(name)?;
    let n = |i: usize| c[i].parse::<i64>().ok();
    Some((unix_seconds(n(1)?, n(2)?, n(3)?, n(4)?, n(5)?, n(6)?)?, c.get(7).and_then(|m| m.as_str().parse().ok())))
}

/// FNV-1a 64 of "file\nlistener\nsessionStarted" — byte-for-byte the same as
/// `sessionKey` in @td-warfare/log-parser.
pub fn session_key(file_name: &str, h: &Header) -> String {
    let base = file_name.rsplit(['\\', '/']).next().unwrap_or(file_name);
    let s = format!("{base}\n{}\n{}", h.listener.as_deref().unwrap_or(""), h.session_started.as_deref().unwrap_or(""));
    let mut x: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() { x ^= *b as u64; x = x.wrapping_mul(0x100000001b3); }
    format!("{x:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "[ 2026.11.25 01:32:22 ]";

    #[test]
    fn frames() {
        let line = format!("{T} (combat) <b>412</b> to X");
        let f = frame(&line).unwrap();
        assert_eq!((f.ts, f.line_type, f.body), (unix_seconds(2026, 11, 25, 1, 32, 22).unwrap(), "combat", "<b>412</b> to X"));
        assert_eq!(iso(f.ts), "2026-11-25T01:32:22Z");
        assert!(frame("garbage").is_none());
        assert!(frame("[ 2026.13.45 01:00:00 ] (combat) x").is_none());
        assert!(frame(&format!("\u{feff}{T} (None) Jumping from A to B")).is_some());
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(unix_seconds(2024, 2, 29, 23, 59, 59).unwrap()), "2024-02-29T23:59:59Z");
    }

    #[test]
    fn default_deny() {
        let ok = |l: String| shareable(&frame(&l).unwrap());
        assert!(ok(format!("{T} (combat) Pilot 70 misses you completely - 425mm AutoCannon II")));
        assert!(ok(format!("{T} (notify) Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.")));
        assert!(!ok(format!("{T} (info) Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.")));
        assert!(!ok(format!("{T} (notify) Trade with Pilot 3 completed.")));
        assert!(!ok(format!("{T} (None) Jumping from Palas to Gidali")));
        assert!(!ok(format!("{T} (question) Are you sure you want to join the fleet commanded by Pilot 2?")));
        assert!(!ok(format!("{T} (hint) Attempting to join a channel")));
        assert!(frame("[ 2026.11.25 01:32:22 ] Pilot 4 > hello o7").is_none());
    }

    #[test]
    fn locations() {
        let loc = |l: String| location(&frame(&l).unwrap());
        assert_eq!(loc(format!("{T} (None) Jumping from Palas to Gidali")).as_deref(), Some("Gidali"));
        assert_eq!(loc(format!("{T} (None) Undocking from Amarr VIII (Oris) - Emperor Family Academy to Amarr solar system.")).as_deref(), Some("Amarr"));
        assert_eq!(loc(format!("{T} (None) Jumping from 4M6-GJ to V-3YG7")).as_deref(), Some("V-3YG7"));
        assert_eq!(loc(format!("{T} (notify) Autopilot jumping to Jita")), None);
    }

    #[test]
    fn headers_and_names() {
        let lines = ["\u{feff}------------------------------------------------------------", "  Gamelog", "  Listener: Pilot 01",
            "  Session Started: 2026.01.01 12:00:00", "------------------------------------------------------------"];
        let h = header(&lines);
        assert_eq!(h, Header { listener: Some("Pilot 01".into()), session_started: Some("2026-01-01T12:00:00Z".into()), complete: true });
        assert!(!header(&lines[..3]).complete);
        assert_eq!(filename("20261124_151647_90000001.txt"), Some((unix_seconds(2026, 11, 24, 15, 16, 47).unwrap(), Some(90000001))));
        assert_eq!(filename("20261124_151529.txt").unwrap().1, None);
        assert_eq!(filename("Fleet_20261124.txt"), None);
    }

    #[test]
    fn session_key_matches_typescript() {
        // Same inputs as the TS test; value computed by @td-warfare/log-parser sessionKey().
        let h = Header { listener: Some("Pilot 01".into()), session_started: Some("2026-01-01T12:00:00Z".into()), complete: true };
        assert_eq!(session_key("C:\\x\\20260101_120000_1.txt", &h), session_key("20260101_120000_1.txt", &h));
        assert_eq!(session_key("20260101_120000_1.txt", &h), TS_SESSION_KEY);
    }
    pub const TS_SESSION_KEY: &str = "3f402abb52707463";
}

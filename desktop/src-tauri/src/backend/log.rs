//! A small local log, so a friend can see why a sync failed. It never leaves
//! this computer. Long hex strings (tokens, codes, group ids) are masked.
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: usize = 200_000;
const MAX_LINE: usize = 1000;

static FILE: OnceLock<PathBuf> = OnceLock::new();
static WRITING: Mutex<()> = Mutex::new(());

/// Until this is called (tests, the driver) nothing is written.
pub fn init(path: PathBuf) {
    let _ = FILE.set(path);
}

pub fn path() -> Option<&'static Path> {
    FILE.get().map(PathBuf::as_path)
}

/// Failing to log must never stop a sync, so errors are dropped.
pub fn line(text: &str) {
    if let Some(path) = path() {
        let _writing = WRITING.lock();
        let _ = append(path, text);
    }
}

fn append(path: &Path, text: &str) -> io::Result<()> {
    let seconds = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let line = format!("{} {}\n", utc(seconds), mask(&super::clean(text, MAX_LINE)));
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    if fs::metadata(path).is_ok_and(|m| m.len() as usize + line.len() > MAX_BYTES) {
        // Keep the newest half, from the start of a line.
        let old = fs::read(path)?;
        let half = &old[old.len().saturating_sub(MAX_BYTES / 2)..];
        let start = half.iter().position(|b| *b == b'\n').map_or(0, |i| i + 1);
        fs::write(path, &half[start..])?;
    }
    fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(line.as_bytes())
}

fn mask(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while !rest.is_empty() {
        let hex = rest.bytes().take_while(u8::is_ascii_hexdigit).count();
        let other = rest[hex..].find(|c: char| c.is_ascii_hexdigit()).unwrap_or(rest.len() - hex);
        out.push_str(if hex >= 32 { "[hidden]" } else { &rest[..hex] });
        out.push_str(&rest[hex..hex + other]);
        rest = &rest[hex + other..];
    }
    out
}

/// `2026-12-23T14:02:03Z`. The standard library has no calendar.
fn utc(seconds: u64) -> String {
    let (mut days, time) = (seconds / 86400, seconds % 86400);
    let leap = |y: u64| (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let mut year = 1970;
    while days >= 365 + leap(year) as u64 {
        days -= 365 + leap(year) as u64;
        year += 1;
    }
    let lengths = [31, 28 + leap(year) as u64, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 0;
    while days >= lengths[month] {
        days -= lengths[month];
        month += 1;
    }
    let (h, m, s) = (time / 3600, time / 60 % 60, time % 60);
    format!("{year}-{:02}-{:02}T{h:02}:{m:02}:{s:02}Z", month + 1, days + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_time_in_utc() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(1_709_210_096), "2024-02-29T12:34:56Z");
        assert_eq!(utc(1_798_761_599), "2026-12-31T23:59:59Z");
        assert_eq!(utc(1_798_761_600), "2027-01-01T00:00:00Z");
    }

    #[test]
    fn hides_tokens_and_codes() {
        let token = "0123456789abcdef".repeat(4);
        assert_eq!(mask(&format!("Bearer {token}, café #{}!", &token[..32])), "Bearer [hidden], café #[hidden]!");
        assert_eq!(mask("409 rows, deadbeef"), "409 rows, deadbeef");
    }

    #[test]
    fn stays_small_and_keeps_the_newest_lines() {
        let folder = std::env::temp_dir().join(format!("token-arena-log-{}", std::process::id()));
        let path = folder.join("test.log");
        for i in 0..600 {
            append(&path, &format!("line {i} {}\nsame entry", "x".repeat(900))).unwrap();
        }
        let text = fs::read_to_string(&path).unwrap();
        fs::remove_dir_all(&folder).unwrap();
        assert!(text.len() <= MAX_BYTES && text.len() > MAX_BYTES / 3, "{}", text.len());
        let lines: Vec<&str> = text.lines().collect();
        assert!(lines.last().unwrap().contains("line 599 "));
        assert!(lines.iter().all(|l| l.starts_with("20") && l.contains("Z line ")));
    }
}

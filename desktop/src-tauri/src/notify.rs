//! Windows notification when a friend passes you on today's board.
use crate::{backend, logged, main_visible, mini, App, NAME};
use serde_json::Value;
use std::collections::HashSet;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt as _;

#[derive(Default)]
pub struct Tracker {
    group_id: String,
    today: String,
    prev: Option<Value>,
    notified: HashSet<String>,
}

impl Tracker {
    pub fn reset(&mut self) {
        self.group_id.clear();
        self.today.clear();
        self.prev = None;
        self.notified.clear();
    }

    /// Updates the baseline with `board` and returns friends to notify about.
    /// When `show` is false, only the baseline moves.
    pub fn observe(&mut self, group_id: &str, me: &str, board: &Value, show: bool) -> Vec<String> {
        let Some(today) = board["today"].as_str().filter(|d| !d.is_empty()) else {
            return Vec::new();
        };
        if self.group_id != group_id || self.today != today {
            self.group_id = group_id.to_string();
            self.today = today.to_string();
            self.prev = Some(board.clone());
            self.notified.clear();
            return Vec::new();
        }
        let passed = match &self.prev {
            Some(prev) => backend::overtaken(prev, board, me),
            None => Vec::new(),
        };
        self.prev = Some(board.clone());
        if !show {
            return Vec::new();
        }
        let mut fresh = Vec::new();
        for name in passed {
            if self.notified.insert(name.clone()) {
                fresh.push(name);
            }
        }
        fresh
    }
}

/// Cleans foreign names and formats a short body for the notification.
fn message(passed: &[String]) -> Option<String> {
    let names: Vec<String> = passed
        .iter()
        .map(|n| backend::clean(n, 40))
        .filter(|n| !n.is_empty())
        .collect();
    match names.as_slice() {
        [] => None,
        [one] => Some(format!("{one} passed you on today's board.")),
        [a, b] => Some(format!("{a} and {b} passed you on today's board.")),
        [first, rest @ ..] => Some(format!("{first} and {} others passed you on today's board.", rest.len())),
    }
}

pub fn reset(app: &AppHandle) {
    app.state::<App>().overtake.lock().unwrap().reset();
}

pub fn check(app: &AppHandle, board: &Value) {
    let Ok(Some(config)) = backend::config::read() else { return };
    let show = mini::has_marker(app, "notify") && !main_visible(app);
    let passed = app
        .state::<App>()
        .overtake
        .lock()
        .unwrap()
        .observe(&config.group_id, &config.name, board, show);
    if let Some(body) = message(&passed) {
        let _ = logged(
            "showing notification",
            app.notification().builder().title(NAME).body(body).show().map_err(|e| e.to_string()),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn board(today: &str, list: &[(&str, u64)]) -> Value {
        serde_json::json!({
            "today": today,
            "members": list.iter().map(|(n, t)| serde_json::json!({ "name": n, "today": { "tokens": t } })).collect::<Vec<_>>(),
        })
    }

    #[test]
    fn notifies_at_most_once_per_friend_per_day_and_respects_visibility() {
        let mut t = Tracker::default();
        // First board is only the baseline.
        assert!(t.observe("g1", "me", &board("2026-06-15", &[("me", 100), ("sam", 50)]), true).is_empty());
        // sam passes while hidden -> notifies once.
        assert_eq!(t.observe("g1", "me", &board("2026-06-15", &[("me", 100), ("sam", 200)]), true), vec!["sam"]);
        // me retakes the lead, then sam passes again the same day -> no second notification.
        assert!(t.observe("g1", "me", &board("2026-06-15", &[("me", 300), ("sam", 200)]), true).is_empty());
        assert!(t.observe("g1", "me", &board("2026-06-15", &[("me", 300), ("sam", 400)]), true).is_empty());

        // Passing while the window is visible only moves the baseline.
        let mut v = Tracker::default();
        v.observe("g1", "me", &board("2026-06-15", &[("me", 100), ("sam", 50)]), false);
        assert!(v.observe("g1", "me", &board("2026-06-15", &[("me", 100), ("sam", 200)]), false).is_empty());
        // Now hidden: sam is already ahead on the baseline, so no delayed alert.
        assert!(v.observe("g1", "me", &board("2026-06-15", &[("me", 100), ("sam", 250)]), true).is_empty());

        // Switching group or day starts a fresh baseline.
        assert!(t.observe("g2", "me", &board("2026-06-15", &[("me", 0), ("sam", 999)]), true).is_empty());
        assert!(t.observe("g2", "me", &board("2026-06-16", &[("me", 0), ("sam", 999)]), true).is_empty());
        // Next day sam can notify again after passing.
        t.observe("g2", "me", &board("2026-06-16", &[("me", 1000), ("sam", 999)]), true);
        assert_eq!(t.observe("g2", "me", &board("2026-06-16", &[("me", 1000), ("sam", 1200)]), true), vec!["sam"]);
    }

    #[test]
    fn cleans_names_and_formats_messages() {
        assert_eq!(message(&[]), None);
        assert_eq!(
            message(&["  Maya\r\n\u{202e} ".into()]),
            Some("Maya passed you on today's board.".into())
        );
        assert_eq!(
            message(&["Maya".into(), "Sam".into()]),
            Some("Maya and Sam passed you on today's board.".into())
        );
        assert_eq!(
            message(&["Maya".into(), "Sam".into(), "Noor".into()]),
            Some("Maya and 2 others passed you on today's board.".into())
        );
    }
}

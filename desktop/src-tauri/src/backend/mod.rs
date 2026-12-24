//! Everything that does not need a window.
pub mod api;
pub mod config;
pub mod log;
pub mod usage;

use config::Config;
use std::{
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

/// A computer that is on but idle builds the same upload every time. The free
/// database has a monthly limit, so an unchanged one is sent once an hour.
const RESEND: Duration = Duration::from_secs(55 * 60);

struct Sent {
    at: Instant,
    token: String,
    body: String,
}

static LAST: Mutex<Option<Sent>> = Mutex::new(None);

pub struct Synced {
    pub stored: u64,
    pub skipped: u64,
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct LocalTool {
    pub id: String,
    pub last: String,
    pub tokens: u64,
}

/// One line of plain text, for words that come from a server or another program.
pub fn clean(text: &str, max: usize) -> String {
    // The ranges draw nothing, or reverse the text around them.
    let odd = |c: char| {
        c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    let spaced: String = text.chars().map(|c| if odd(c) { ' ' } else { c }).collect();
    spaced.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

fn member() -> Result<Config, String> {
    config::read()?.ok_or_else(|| "not in a group yet".to_string())
}

/// `name` is only used with an invite link: another computer of a member keeps
/// the member's name.
pub fn join(link: &str, name: &str) -> Result<Config, String> {
    // Overwriting a membership would lose its token for good.
    if config::read()?.is_some() {
        return Err("this computer already belongs to a group".to_string());
    }
    let link = api::parse_link(link)?;
    let name = name.trim();
    if !link.device && name.is_empty() {
        return Err("enter your name".to_string());
    }
    config::check_writable()?;
    let old = config::set_aside_for(&link.server);
    let data = if link.device {
        api::join_device(&link.server, &link.code, old.as_ref().map(|o| o.token.clone()))?
    } else {
        api::join(&link.server, &link.code, name)?
    };
    let mut joined = membership(link, name, &data)?;
    // Only the group's creator has one, and the server never sends it.
    joined.invite_code = old.filter(|o| o.group_id == joined.group_id).and_then(|o| o.invite_code);
    config::write(&joined)?;
    Ok(joined)
}

/// What to save after joining. `typed` is the name from the form.
fn membership(link: api::Link, typed: &str, data: &serde_json::Value) -> Result<Config, String> {
    let text = |key: &str| {
        data[key]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| format!("server reply has no {key}"))
    };
    let joined = Config {
        server: link.server,
        group_id: text("groupId")?,
        group_name: clean(&text("groupName")?, 80),
        timezone: text("timezone")?,
        // The server may tidy a name, and the board shows its version. Older
        // servers do not send it after an invite link.
        name: match text("name") {
            Ok(name) => clean(&name, 80),
            Err(e) if link.device => return Err(e),
            Err(_) => typed.to_string(),
        },
        token: text("token")?,
        invite_code: None,
    };
    joined.check()?;
    Ok(joined)
}

/// The exact body `sync` uploads.
fn body(ccusage: &Path, timezone: &str) -> Result<String, String> {
    serde_json::to_string_pretty(&usage::collect(ccusage, timezone)?).map_err(|e| e.to_string())
}

pub fn payload(ccusage: &Path) -> Result<String, String> {
    body(ccusage, &member()?.timezone)
}

pub fn local_tools(ccusage: &Path) -> Result<Vec<LocalTool>, String> {
    Ok(summarize_tools(&usage::collect(ccusage, &member()?.timezone)?.rows))
}

/// Sums local usage rows per tool, newest date and highest token count first.
fn summarize_tools(rows: &[usage::Row]) -> Vec<LocalTool> {
    let mut tools = std::collections::BTreeMap::<String, (String, u64)>::new();
    for row in rows {
        let tokens = row.input_tokens + row.output_tokens + row.cache_creation_tokens + row.cache_read_tokens;
        if tokens == 0 {
            continue;
        }
        let entry = tools.entry(row.tool.clone()).or_insert_with(|| (row.date.clone(), 0));
        if row.date > entry.0 {
            entry.0 = row.date.clone();
        }
        entry.1 = entry.1.saturating_add(tokens);
    }
    let mut list: Vec<LocalTool> = tools
        .into_iter()
        .map(|(id, (last, tokens))| LocalTool { id, last, tokens })
        .collect();
    list.sort_by(|a, b| b.tokens.cmp(&a.tokens).then_with(|| a.id.cmp(&b.id)));
    list
}

/// None: nothing changed since the last upload. `always` sends it all the same.
pub fn sync(ccusage: &Path, always: bool) -> Result<Option<Synced>, String> {
    let config = member()?;
    let body = body(ccusage, &config.timezone)?;
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let known = last.as_ref().is_some_and(|s| s.at.elapsed() < RESEND && s.token == config.token && s.body == body);
    if known && !always {
        return Ok(None);
    }
    // Forgotten until the server has it.
    *last = None;
    let reply = api::upload(&config.server, &config.token, &body)?;
    *last = Some(Sent { at: Instant::now(), token: config.token, body });
    Ok(Some(Synced {
        stored: reply["stored"].as_u64().ok_or("unexpected server reply")?,
        // Absent on older servers.
        skipped: reply["skipped"].as_u64().unwrap_or(0),
    }))
}

pub fn board() -> Result<serde_json::Value, String> {
    let config = member()?;
    api::board(&config.server, &config.group_id)
}

pub fn stats() -> Result<serde_json::Value, String> {
    let config = member()?;
    api::stats(&config.server, &config.group_id)
}

/// Tray text for a board just read. None if this computer left the group.
pub fn standing_on(board: &serde_json::Value) -> Option<String> {
    Some(standing(board, &member().ok()?.name))
}

/// Windows cuts the hover text of a tray icon at 127 characters.
const MAX_STANDING: usize = 127;

fn today_tokens(member: &serde_json::Value) -> u64 {
    member["today"]["tokens"].as_u64().unwrap_or(0)
}

fn tidy_name(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_me(member: &serde_json::Value, me: &str) -> bool {
    member["name"].as_str().is_some_and(|name| tidy_name(name) == tidy_name(me))
}

/// The same order as on the board: highest today's tokens first, ties by name.
fn ahead_of(other: &serde_json::Value, mine: &serde_json::Value) -> bool {
    let (a, b) = (today_tokens(other), today_tokens(mine));
    a > b || (a == b && other["name"].as_str() < mine["name"].as_str())
}

/// Friends who were behind `me` on `prev` and are now ahead on `next`, by
/// today's tokens over all tools. Both boards must be for the same `today`.
pub fn overtaken(prev: &serde_json::Value, next: &serde_json::Value, me: &str) -> Vec<String> {
    let (Some(day_a), Some(day_b)) = (prev["today"].as_str(), next["today"].as_str()) else {
        return Vec::new();
    };
    if day_a.is_empty() || day_a != day_b {
        return Vec::new();
    }
    let (Some(prev_members), Some(next_members)) = (prev["members"].as_array(), next["members"].as_array()) else {
        return Vec::new();
    };
    let (Some(prev_me), Some(next_me)) = (
        prev_members.iter().find(|m| is_me(m, me)),
        next_members.iter().find(|m| is_me(m, me)),
    ) else {
        return Vec::new();
    };
    let mut passed: Vec<&serde_json::Value> = next_members
        .iter()
        .filter(|m| !is_me(m, me) && ahead_of(m, next_me))
        .filter(|m| {
            m["name"].as_str().is_some_and(|name| {
                prev_members
                    .iter()
                    .find(|p| p["name"].as_str() == Some(name))
                    .is_some_and(|p| !ahead_of(p, prev_me))
            })
        })
        .collect();
    passed.sort_by(|a, b| today_tokens(b).cmp(&today_tokens(a)).then_with(|| a["name"].as_str().cmp(&b["name"].as_str())));
    passed.into_iter().filter_map(|m| m["name"].as_str().map(str::to_string)).collect()
}

/// Who is where today, over all tools. It carries the board's date, because it
/// can stand there past midnight.
fn standing(board: &serde_json::Value, me: &str) -> String {
    let empty = Vec::new();
    let members = board["members"].as_array().unwrap_or(&empty);
    let mut lines = vec![format!("Token Arena, {}", clean(board["today"].as_str().unwrap_or("?"), 10))];
    if let Some(mine) = members.iter().find(|m| is_me(m, me)) {
        let rank = members.iter().filter(|m| ahead_of(m, mine)).count() + 1;
        lines.push(format!("You: #{rank} of {}, {} tokens", members.len(), compact(today_tokens(mine))));
    }
    lines.push(format!("Group: {} tokens", compact(members.iter().map(today_tokens).sum())));
    lines.join("\n").chars().take(MAX_STANDING).collect()
}

/// "950", "9.5K", "41.2M", "1.8B", like the window writes them.
fn compact(n: u64) -> String {
    let (mut value, mut unit) = (n as f64, "");
    for next in ["K", "M", "B", "T"] {
        // 999,950 would round to "1000K".
        if value < 999.95 || (unit.is_empty() && n < 1000) {
            break;
        }
        (value, unit) = (value / 1000.0, next);
    }
    if unit.is_empty() {
        return n.to_string();
    }
    let text = format!("{value:.1}");
    format!("{}{unit}", text.strip_suffix(".0").unwrap_or(&text))
}

pub fn board_link() -> Result<String, String> {
    let config = member()?;
    Ok(format!("{}/board/{}", config.server, config.group_id))
}

pub fn invite_link() -> Result<String, String> {
    let config = member()?;
    let code = config.invite_code.ok_or("only the group creator can invite")?;
    Ok(format!("{}/join#{code}", config.server))
}

pub fn invite_message() -> Result<String, String> {
    Ok(message(&member()?.group_name, &invite_link()?))
}

fn message(group: &str, link: &str) -> String {
    format!(
        "Join \"{group}\" on Token Arena, a leaderboard of how many AI coding tokens we use. Windows only.\n\
         \n\
         1. Open the link below and download the installer.\n\
         2. Run it. The app is not signed, so Windows may show a blue SmartScreen warning: \
         click \"More info\", then \"Run anyway\".\n\
         3. Paste the link into the app, type your name and press Join.\n\
         \n\
         {link}\n"
    )
}

/// A link that adds one more computer of this member. Works once, for an hour.
pub fn device_link() -> Result<String, String> {
    let config = member()?;
    Ok(format!("{}/device#{}", config.server, api::device_code(&config.server, &config.token)?))
}

pub fn sign_out_others() -> Result<u64, String> {
    let config = member()?;
    api::sign_out_others(&config.server, &config.token)
}

pub fn devices() -> Result<serde_json::Value, String> {
    let config = member()?;
    api::devices(&config.server, &config.token)
}

pub fn sign_out_one(id: &str) -> Result<(), String> {
    let config = member()?;
    api::sign_out_one(&config.server, &config.token, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_text_becomes_one_short_line() {
        assert_eq!(clean("  a\r\n\u{1b}[31mb\u{202e}c\0 ", 20), "a [31mb c");
        assert_eq!(clean(&"é".repeat(300), 200).chars().count(), 200);
    }

    #[test]
    fn saves_the_name_the_server_stored() {
        let id = "0123456789abcdef0123456789abcdef";
        let name = |device: bool, stored: Option<&str>, zone: &str| {
            let link = api::Link { server: "https://arena.example".into(), code: id.into(), device };
            let mut reply = serde_json::json!({ "groupId": id, "token": "t", "groupName": "Crew", "timezone": zone });
            if let Some(stored) = stored {
                reply["name"] = stored.into();
            }
            membership(link, "typed  name", &reply).map(|c| c.name)
        };
        assert_eq!(name(false, Some("typed name"), "UTC").unwrap(), "typed name");
        assert_eq!(name(false, None, "UTC").unwrap(), "typed  name");
        assert_eq!(name(true, Some("owner"), "UTC").unwrap(), "owner");
        assert!(name(true, None, "UTC").is_err());
        assert!(name(false, None, "--config=x").is_err());
    }

    #[test]
    fn large_numbers_are_short() {
        for (n, text) in [
            (0, "0"), (999, "999"), (1000, "1K"), (9_540, "9.5K"), (999_949, "999.9K"), (999_950, "1M"),
            (41_200_000, "41.2M"), (1_834_915_434, "1.8B"), (u64::MAX, "18446744.1T"),
        ] {
            assert_eq!(compact(n), text, "{n}");
        }
    }

    #[test]
    fn the_tray_text_has_the_rank_and_the_group() {
        let person = |name: &str, tokens: u64| serde_json::json!({ "name": name, "today": { "tokens": tokens } });
        let board = serde_json::json!({
            "today": "2026-06-15",
            "members": [person("zoe", 5_000_000), person("bob", 41_200_000), person("amy", 5_000_000)],
        });
        let text = |me| standing(&board, me);
        assert_eq!(text("bob"), "Token Arena, 2026-06-15\nYou: #1 of 3, 41.2M tokens\nGroup: 51.2M tokens");
        assert!(text("amy").contains("#2 of 3") && text(" zoe ").contains("#3 of 3"));
        assert_eq!(text("gone"), "Token Arena, 2026-06-15\nGroup: 51.2M tokens");
        let odd = serde_json::json!({ "today": "x".repeat(500), "members": 5 });
        assert!(standing(&odd, "bob").chars().count() <= MAX_STANDING);
    }

    #[test]
    fn the_invite_message_has_the_steps_and_the_link() {
        let text = message("Crew", "https://arena.example/join#c0de");
        for part in ["\"Crew\"", "Windows only", "More info", "Run anyway", "press Join"] {
            assert!(text.contains(part), "{part}");
        }
        assert!(text.ends_with("\n\nhttps://arena.example/join#c0de\n"));
    }

    #[test]
    fn sums_local_tools_by_tokens_and_newest_date() {
        let row = |date: &str, tool: &str, model: &str, i, o, cc, cr| usage::Row {
            date: date.into(),
            tool: tool.into(),
            model: model.into(),
            input_tokens: i,
            output_tokens: o,
            cache_creation_tokens: cc,
            cache_read_tokens: cr,
            cost_usd: 0.0,
        };
        let rows = [
            row("2026-06-10", "codex", "gpt-5", 100, 20, 0, 30),
            row("2026-06-12", "claude", "opus", 10, 5, 2, 3),
            row("2026-06-14", "claude", "sonnet", 40, 10, 5, 25),
            row("2026-06-15", "gemini", "flash", 0, 0, 0, 0),
            row("2026-06-11", "amp", "m", 100, 0, 0, 0),
        ];
        assert_eq!(
            summarize_tools(&rows),
            vec![
                LocalTool { id: "codex".into(), last: "2026-06-10".into(), tokens: 150 },
                LocalTool { id: "amp".into(), last: "2026-06-11".into(), tokens: 100 },
                LocalTool { id: "claude".into(), last: "2026-06-14".into(), tokens: 100 },
            ]
        );
    }

    #[test]
    fn finds_friends_who_passed_me_today() {
        let board = |today: &str, list: &[(&str, u64)]| {
            serde_json::json!({
                "today": today,
                "members": list.iter().map(|(n, t)| serde_json::json!({ "name": n, "today": { "tokens": t } })).collect::<Vec<_>>(),
            })
        };
        let prev = board("2026-06-15", &[("amy", 500), ("bob", 200), ("sam", 100), ("zoe", 200)]);
        // amy was already ahead; sam and zoe passed bob (zoe was behind on tie-break); new_kid was not on prev.
        let next = board("2026-06-15", &[("amy", 600), ("bob", 200), ("sam", 400), ("zoe", 250), ("new_kid", 900)]);
        assert_eq!(overtaken(&prev, &next, " bob "), vec!["sam", "zoe"]);
        // Equal tie-break: "carol" > "bob" so carol is still behind at 200; "dan" was behind at 100, now ahead at 201.
        let prev2 = board("2026-06-15", &[("bob", 200), ("carol", 100), ("dan", 100)]);
        let next2 = board("2026-06-15", &[("bob", 200), ("carol", 200), ("dan", 201)]);
        assert_eq!(overtaken(&prev2, &next2, "bob"), vec!["dan"]);
        // Different day -> never compares.
        let tomorrow = board("2026-06-16", &[("bob", 0), ("sam", 500)]);
        assert!(overtaken(&prev, &tomorrow, "bob").is_empty());
    }
}

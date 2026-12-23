//! ~/.token-arena/config.json, the same file and format the CLI uses.
use serde::{Deserialize, Serialize};
use std::{env, fs, io::ErrorKind, path::PathBuf};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub server: String,
    pub group_id: String,
    pub group_name: String,
    pub timezone: String,
    pub name: String,
    pub token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invite_code: Option<String>,
}

impl Config {
    /// These come from a server or an edited file, and end up in a URL or on a
    /// command line.
    pub fn check(&self) -> Result<(), String> {
        super::api::server_url(&self.server)?;
        if !super::api::is_id(&self.group_id) {
            return Err("the group id is not valid".to_string());
        }
        if !is_timezone(&self.timezone) {
            return Err("the time zone is not valid".to_string());
        }
        Ok(())
    }
}

/// A name such as `Asia/Tokyo`, never something that looks like an option.
fn is_timezone(value: &str) -> bool {
    value.len() <= 64
        && value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'/' | b'-'))
}

/// Reads USERPROFILE directly, like Node does, so a test with another home
/// folder can never touch the real config.
pub fn home() -> Result<PathBuf, String> {
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| "cannot find the home folder".to_string())
}

fn path() -> Result<PathBuf, String> {
    Ok(home()?.join(".token-arena").join("config.json"))
}

pub fn read() -> Result<Option<Config>, String> {
    let path = path()?;
    let fail = |e: String| format!("cannot read {}: {e}", path.display());
    match fs::read_to_string(&path) {
        Ok(text) => {
            let mut config: Config = serde_json::from_str(&text).map_err(|e| fail(e.to_string()))?;
            config.check().map_err(fail)?;
            config.server = super::api::server_url(&config.server).map_err(fail)?;
            Ok(Some(config))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(fail(e.to_string())),
    }
}

/// An empty settings file for ccusage. Pointing it there makes it ignore the
/// user's own ccusage settings, which can hide days or tools.
pub fn empty_ccusage_config() -> Result<PathBuf, String> {
    let path = path()?.with_file_name("ccusage.json");
    if fs::read_to_string(&path).is_ok_and(|text| text.trim() == "{}") {
        return Ok(path);
    }
    let fail = |e: std::io::Error| format!("cannot save {}: {e}", path.display());
    fs::create_dir_all(path.parent().expect("config path has a parent")).map_err(fail)?;
    fs::write(&path, "{}").map_err(fail)?;
    Ok(path)
}

/// Joining spends the name on the server, so check first that it can be saved.
pub fn check_writable() -> Result<(), String> {
    let path = path()?;
    let fail = |e: std::io::Error| format!("cannot save {}: {e}", path.display());
    fs::create_dir_all(path.parent().expect("config path has a parent")).map_err(fail)?;
    let probe = path.with_extension("json.tmp");
    fs::write(&probe, "").map_err(fail)?;
    fs::remove_file(&probe).map_err(fail)
}

/// Moves a membership the server refuses out of the way. It is kept, not deleted.
pub fn set_aside() -> Result<(), String> {
    let path = path()?;
    fs::rename(&path, path.with_file_name("config-old.json"))
        .map_err(|e| format!("cannot move {}: {e}", path.display()))
}

/// The token of a membership set aside after this computer was signed out. It no
/// longer works, but shows the server that the same computer is coming back, so
/// its days are not counted twice.
pub fn old_token(server: &str) -> Option<String> {
    let text = fs::read_to_string(path().ok()?.with_file_name("config-old.json")).ok()?;
    let old: Config = serde_json::from_str(&text).ok()?;
    let valid = old.token.len() == 64 && old.token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (old.server == server && valid).then_some(old.token)
}

/// Writes a temporary file and renames it over the old one, so a crash cannot
/// leave a half-written token behind.
pub fn write(config: &Config) -> Result<(), String> {
    let path = path()?;
    let fail = |e: std::io::Error| format!("cannot save {}: {e}", path.display());
    fs::create_dir_all(path.parent().expect("config path has a parent")).map_err(fail)?;
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())? + "\n";
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, text).map_err(fail)?;
    fs::rename(&temp, &path).map_err(fail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(server: &str, group_id: &str, timezone: &str) -> Config {
        Config {
            server: server.into(),
            group_id: group_id.into(),
            group_name: "Crew".into(),
            timezone: timezone.into(),
            name: "me".into(),
            token: "t".into(),
            invite_code: None,
        }
    }

    #[test]
    fn checks_what_reaches_a_url_or_a_command_line() {
        let (server, id) = ("https://arena.example", "0123456789abcdef0123456789abcdef");
        for zone in ["UTC", "Asia/Kuala_Lumpur", "America/Port-au-Prince", "Etc/GMT+8"] {
            assert!(config(server, id, zone).check().is_ok(), "{zone}");
        }
        for zone in ["", "--config=x", "+08:00", "Asia/Tokyo --all", "Asia/Tokyo\n", "Zürich", &"a".repeat(65)] {
            assert!(config(server, id, zone).check().is_err(), "{zone}");
        }
        for id in ["", "../usage", "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef0123456789abcde/"] {
            assert!(config(server, id, "UTC").check().is_err(), "{id}");
        }
        for server in ["http://arena.example", "https://me:pw@arena.example", "arena.example"] {
            assert!(config(server, id, "UTC").check().is_err(), "{server}");
        }
    }
}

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
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|e| fail(e.to_string())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(fail(e.to_string())),
    }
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

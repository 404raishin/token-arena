//! Everything that does not need a window.
pub mod api;
pub mod config;
pub mod usage;

use std::path::Path;

pub fn join(link: &str, name: &str) -> Result<config::Config, String> {
    // Overwriting a membership would lose its token for good.
    if config::read()?.is_some() {
        return Err("this computer already belongs to a group".to_string());
    }
    let (server, code) = api::parse_invite(link)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("enter your name".to_string());
    }
    config::check_writable()?;
    let data = api::join(&server, &code, name)?;
    let text = |key: &str| {
        data[key]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| format!("server reply has no {key}"))
    };
    let joined = config::Config {
        server,
        group_id: text("groupId")?,
        group_name: text("groupName")?,
        timezone: text("timezone")?,
        name: name.to_string(),
        token: text("token")?,
        invite_code: None,
    };
    config::write(&joined)?;
    Ok(joined)
}

/// The exact body `sync` uploads.
pub fn payload(ccusage: &Path, timezone: &str) -> Result<String, String> {
    serde_json::to_string_pretty(&usage::collect(ccusage, timezone)?).map_err(|e| e.to_string())
}

pub fn sync(ccusage: &Path) -> Result<u64, String> {
    let config = config::read()?.ok_or("not in a group yet")?;
    let body = payload(ccusage, &config.timezone)?;
    let reply = api::upload(&config.server, &config.token, &body)?;
    reply["stored"].as_u64().ok_or_else(|| "unexpected server reply".to_string())
}

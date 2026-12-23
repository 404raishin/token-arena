//! Reads local usage through the bundled ccusage. Mirrors cli/src/usage.js:
//! only the fields of `Row` ever leave this module.
use chrono::{Days, NaiveDate, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Command};

pub const SYNC_DAYS: u64 = 30;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub date: String,
    pub tool: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_creation_tokens: u64,
    pub cache_read_tokens: u64,
    #[serde(rename = "costUSD")]
    pub cost_usd: f64,
}

#[derive(Serialize)]
pub struct Payload {
    pub rows: Vec<Row>,
}

// Every field is required, so a changed ccusage output fails loudly instead of
// uploading blanks.
#[derive(Deserialize)]
struct Report {
    daily: Vec<Day>,
}

#[derive(Deserialize)]
struct Day {
    period: String,
    agents: Vec<Agent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    agent: String,
    model_breakdowns: Vec<Model>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    model_name: String,
    input_tokens: u64,
    output_tokens: u64,
    cache_creation_tokens: u64,
    cache_read_tokens: u64,
    cost: f64,
}

/// First day of the sync window in the group's time zone.
pub fn since(timezone: &str, today_utc: chrono::DateTime<Utc>) -> Result<NaiveDate, String> {
    let zone: Tz = timezone.parse().map_err(|_| format!("unknown time zone {timezone}"))?;
    today_utc
        .with_timezone(&zone)
        .date_naive()
        .checked_sub_days(Days::new(SYNC_DAYS - 1))
        .ok_or_else(|| "date out of range".to_string())
}

pub fn parse_report(json: &[u8]) -> Result<Vec<Row>, String> {
    let report: Report =
        serde_json::from_slice(json).map_err(|e| format!("unexpected ccusage output: {e}"))?;
    let mut rows: Vec<Row> = Vec::new();
    for day in report.daily {
        for agent in day.agents {
            if agent.agent != "claude" && agent.agent != "codex" {
                continue;
            }
            for m in agent.model_breakdowns {
                let seen = rows
                    .iter_mut()
                    .find(|r| r.date == day.period && r.tool == agent.agent && r.model == m.model_name);
                match seen {
                    Some(r) => {
                        r.input_tokens += m.input_tokens;
                        r.output_tokens += m.output_tokens;
                        r.cache_creation_tokens += m.cache_creation_tokens;
                        r.cache_read_tokens += m.cache_read_tokens;
                        r.cost_usd += m.cost;
                    }
                    None => rows.push(Row {
                        date: day.period.clone(),
                        tool: agent.agent.clone(),
                        model: m.model_name,
                        input_tokens: m.input_tokens,
                        output_tokens: m.output_tokens,
                        cache_creation_tokens: m.cache_creation_tokens,
                        cache_read_tokens: m.cache_read_tokens,
                        cost_usd: m.cost,
                    }),
                }
            }
        }
    }
    Ok(rows)
}

pub fn collect(ccusage: &Path, timezone: &str) -> Result<Payload, String> {
    let since = since(timezone, Utc::now())?.format("%Y-%m-%d").to_string();
    let mut command = Command::new(ccusage);
    command
        .args(["daily", "--json", "--by-agent", "--since", &since, "--timezone", timezone])
        // Run from home so a ccusage config in the current folder is not picked up.
        .current_dir(super::config::home()?)
        .env("DO_NOT_TRACK", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let out = command.output().map_err(|e| format!("cannot run ccusage: {e}"))?;
    if !out.status.success() {
        let text = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ccusage failed: {}", text.trim().chars().take(200).collect::<String>()));
    }
    Ok(Payload { rows: parse_report(&out.stdout)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(name: &str, tokens: u64) -> String {
        format!(
            r#"{{"modelName":"{name}","inputTokens":{tokens},"outputTokens":2,"cacheCreationTokens":3,"cacheReadTokens":4,"cost":0.5,"extra":1}}"#
        )
    }

    #[test]
    fn keeps_claude_and_codex_and_merges_duplicates() {
        let json = format!(
            r#"{{"daily":[{{"period":"2026-01-02","agents":[
              {{"agent":"claude","modelBreakdowns":[{a},{b}]}},
              {{"agent":"opencode","modelBreakdowns":[{c}]}}]}}]}}"#,
            a = model("m", 10),
            b = model("m", 5),
            c = model("other", 100),
        );
        let rows = parse_report(json.as_bytes()).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].input_tokens, rows[0].output_tokens, rows[0].cost_usd), (15, 4, 1.0));
    }

    #[test]
    fn a_missing_field_is_an_error() {
        let json = br#"{"daily":[{"period":"2026-01-02","agents":[{"agent":"claude","modelBreakdowns":[{"modelName":"m"}]}]}]}"#;
        assert!(parse_report(json).unwrap_err().contains("unexpected ccusage output"));
    }

    #[test]
    fn window_follows_the_group_time_zone() {
        // 20:00 UTC on 31 Jan is already 1 Feb in Kuala Lumpur.
        let now = "2026-01-31T20:00:00Z".parse().unwrap();
        assert_eq!(since("Asia/Kuala_Lumpur", now).unwrap().to_string(), "2026-01-03");
        assert_eq!(since("UTC", now).unwrap().to_string(), "2026-01-02");
    }
}

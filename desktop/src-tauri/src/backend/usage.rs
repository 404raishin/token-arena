//! Reads local usage through the bundled ccusage. Mirrors cli/src/usage.js:
//! only the fields of `Row` ever leave this module.
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Command};

/// The server's limit. A longer history keeps its newest rows.
const MAX_ROWS: usize = 5000;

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

/// Some tools name a local model by its file path, which can hold a user name.
/// Only the file name is uploaded.
fn public_model(name: String) -> String {
    let b = name.as_bytes();
    let drive = (2..b.len()).any(|i| {
        b[i] == b'/' && b[i - 1] == b':' && b[i - 2].is_ascii_alphabetic() && (i == 2 || !b[i - 3].is_ascii_alphanumeric())
    });
    if !(drive || name.contains('\\') || name.starts_with(['/', '~']) || name.starts_with("file:")) {
        return name;
    }
    let last = name.split(['\\', '/']).filter(|s| !s.is_empty()).last();
    last.unwrap_or("local model").to_string()
}

pub fn parse_report(json: &[u8]) -> Result<Vec<Row>, String> {
    let report: Report =
        serde_json::from_slice(json).map_err(|e| format!("unexpected ccusage output: {e}"))?;
    let mut rows: Vec<Row> = Vec::new();
    for day in report.daily {
        for agent in day.agents {
            for mut m in agent.model_breakdowns {
                m.model_name = public_model(m.model_name);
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
    rows.sort_by(|a, b| b.date.cmp(&a.date));
    rows.truncate(MAX_ROWS);
    Ok(rows)
}

pub fn collect(ccusage: &Path, timezone: &str) -> Result<Payload, String> {
    let mut command = Command::new(ccusage);
    command
        // No --since: every tool's whole history, so the board can show all time.
        .args(["daily", "--json", "--by-agent", &format!("--timezone={timezone}")])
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
    fn keeps_every_tool_and_merges_duplicates() {
        let json = format!(
            r#"{{"daily":[{{"period":"2026-01-02","agents":[
              {{"agent":"claude","modelBreakdowns":[{a},{b}]}},
              {{"agent":"opencode","modelBreakdowns":[{c}]}}]}}]}}"#,
            a = model("m", 10),
            b = model("m", 5),
            c = model("other", 100),
        );
        let rows = parse_report(json.as_bytes()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].input_tokens, rows[0].output_tokens, rows[0].cost_usd), (15, 4, 1.0));
        assert_eq!(rows[1].tool, "opencode");
    }

    #[test]
    fn a_model_path_is_cut_to_its_file_name() {
        for (name, want) in [
            (r"C:\Users\someone\models\a.gguf", "a.gguf"),
            ("C:/Users/someone/a.gguf", "a.gguf"),
            ("local/C:/Users/someone/a.gguf", "a.gguf"),
            ("/home/someone/a.gguf", "a.gguf"),
            ("~/a.gguf", "a.gguf"),
            ("file:///home/someone/a.gguf", "a.gguf"),
            ("/", "local model"),
            ("vendor/model:4b", "vendor/model:4b"),
            ("claude-opus-5-6", "claude-opus-5-6"),
        ] {
            assert_eq!(public_model(name.to_string()), want);
        }
    }

    #[test]
    fn a_missing_field_is_an_error() {
        let json = br#"{"daily":[{"period":"2026-01-02","agents":[{"agent":"claude","modelBreakdowns":[{"modelName":"m"}]}]}]}"#;
        assert!(parse_report(json).unwrap_err().contains("unexpected ccusage output"));
    }
}

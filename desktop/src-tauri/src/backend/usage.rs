//! Reads local usage through the bundled ccusage. Mirrors cli/src/usage.js:
//! only the fields of `Row` ever leave this module.
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        mpsc::{channel, Receiver},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

/// A normal scan takes seconds. Without a limit a stuck one blocks every sync.
const TIME_LIMIT: Duration = Duration::from_secs(120);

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
    input_tokens: f64,
    output_tokens: f64,
    cache_creation_tokens: f64,
    cache_read_tokens: f64,
    cost: f64,
}

/// None for a negative or broken count, which the server would skip.
fn whole(n: f64) -> Option<u64> {
    (n >= 0.0 && n.fract() == 0.0 && n <= 1e13).then_some(n as u64)
}

/// Some tools name a local model by its file path, which can hold a user name.
/// Only the file name is uploaded.
fn public_model(name: String) -> String {
    // A / or ~ that follows no letter or digit: C:/, /home, "[pi] /home".
    // "openai/gpt-5" is no path.
    let b = name.as_bytes();
    let rooted = (0..b.len()).any(|i| matches!(b[i], b'/' | b'~') && (i == 0 || !b[i - 1].is_ascii_alphanumeric()));
    if !(rooted || name.contains('\\')) {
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
                let counts = [m.input_tokens, m.output_tokens, m.cache_creation_tokens, m.cache_read_tokens].map(whole);
                let [Some(input), Some(output), Some(cache_creation), Some(cache_read)] = counts else {
                    continue;
                };
                let seen = rows
                    .iter_mut()
                    .find(|r| r.date == day.period && r.tool == agent.agent && r.model == m.model_name);
                match seen {
                    Some(r) => {
                        r.input_tokens += input;
                        r.output_tokens += output;
                        r.cache_creation_tokens += cache_creation;
                        r.cache_read_tokens += cache_read;
                        r.cost_usd += m.cost;
                    }
                    None => rows.push(Row {
                        date: day.period.clone(),
                        tool: agent.agent.clone(),
                        model: m.model_name,
                        input_tokens: input,
                        output_tokens: output,
                        cache_creation_tokens: cache_creation,
                        cache_read_tokens: cache_read,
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

/// The ccusage processes of this app, so that none outlives it.
struct Running(Mutex<State>);

struct State {
    closing: bool,
    children: Vec<Arc<Mutex<Child>>>,
}

static RUNNING: Running = Running::new();

struct Output {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

/// Reads on its own thread: a program whose output nobody takes stops and waits.
fn drain(mut pipe: impl Read + Send + 'static) -> Receiver<Vec<u8>> {
    let (send, receive) = channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        let _ = send.send(bytes);
    });
    receive
}

impl Running {
    const fn new() -> Self {
        Running(Mutex::new(State { closing: false, children: Vec::new() }))
    }

    fn start(&self, command: &mut Command) -> Result<Arc<Mutex<Child>>, String> {
        // Held while starting, so `stop` cannot miss a new child.
        let mut state = self.0.lock().unwrap();
        if state.closing {
            return Err("the app is closing".to_string());
        }
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot run ccusage: {e}"))?;
        let child = Arc::new(Mutex::new(child));
        state.children.push(child.clone());
        Ok(child)
    }

    fn run(&self, command: &mut Command, limit: Duration) -> Result<Output, String> {
        let child = self.start(command)?;
        let (stdout, stderr) = {
            let mut child = child.lock().unwrap();
            (drain(child.stdout.take().expect("piped")), drain(child.stderr.take().expect("piped")))
        };
        let status = wait(&child, limit);
        {
            let mut state = self.0.lock().unwrap();
            state.children.retain(|c| !Arc::ptr_eq(c, &child));
            if state.closing {
                return Err("the app is closing".to_string());
            }
        }
        let status = status?;
        // The process is gone, so both arrive at once.
        let take = |pipe: Receiver<Vec<u8>>| {
            pipe.recv_timeout(Duration::from_secs(5)).map_err(|_| "cannot read ccusage's output".to_string())
        };
        Ok(Output { status, stdout: take(stdout)?, stderr: take(stderr)? })
    }

    fn stop(&self) {
        let mut state = self.0.lock().unwrap();
        state.closing = true;
        for child in &state.children {
            kill(&mut child.lock().unwrap());
        }
    }

    fn resume(&self) {
        self.0.lock().unwrap().closing = false;
    }
}

fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn wait(child: &Mutex<Child>, limit: Duration) -> Result<ExitStatus, String> {
    let started = Instant::now();
    loop {
        {
            let mut child = child.lock().unwrap();
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) if started.elapsed() < limit => {}
                Ok(None) => {
                    kill(&mut child);
                    return Err(format!("reading local usage took over {} seconds and was stopped", limit.as_secs()));
                }
                Err(e) => {
                    kill(&mut child);
                    return Err(format!("cannot wait for ccusage: {e}"));
                }
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// Ends every running ccusage and refuses new ones. For when the app exits.
pub fn stop() {
    RUNNING.stop();
}

/// The app did not exit after all.
pub fn resume() {
    RUNNING.resume();
}

pub fn collect(ccusage: &Path, timezone: &str) -> Result<Payload, String> {
    let mut command = Command::new(ccusage);
    command
        // No --since: every tool's whole history, so the board can show all time.
        .args(["daily", "--json", "--by-agent", &format!("--timezone={timezone}"), "--config"])
        .arg(super::config::empty_ccusage_config()?)
        .current_dir(super::config::home()?)
        .env("DO_NOT_TRACK", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let out = RUNNING.run(&mut command, TIME_LIMIT)?;
    let said = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(format!("ccusage failed: {}", super::clean(&said, 200)));
    }
    if !said.trim().is_empty() {
        super::log::line(&format!("ccusage: {said}"));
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
    fn an_odd_count_loses_one_row_and_a_missing_one_fails() {
        let report = |rows: &str| {
            parse_report(format!(r#"{{"daily":[{{"period":"2026-01-02","agents":[{{"agent":"claude","modelBreakdowns":[{rows}]}}]}}]}}"#).as_bytes())
        };
        let (good, odd) = (model("good", 5), model("odd", 7));
        for count in ["-1", "1.5"] {
            let odd = odd.replace(r#""inputTokens":7"#, &format!(r#""inputTokens":{count}"#));
            let rows = report(&format!("{odd},{good}")).unwrap();
            assert_eq!(rows.iter().map(|r| r.model.as_str()).collect::<Vec<_>>(), ["good"]);
        }
        assert_eq!(report(&odd.replace(":7", ":5.0")).unwrap()[0].input_tokens, 5);
        assert!(report(&odd.replace(r#""inputTokens":7,"#, "")).is_err());
    }

    #[test]
    fn a_model_path_is_cut_to_its_file_name() {
        for (name, want) in [
            (r"C:\Users\someone\models\a.gguf", "a.gguf"),
            ("C:/Users/someone/a.gguf", "a.gguf"),
            ("local/C:/Users/someone/a.gguf", "a.gguf"),
            ("/home/someone/a.gguf", "a.gguf"),
            ("~/a.gguf", "a.gguf"),
            ("[pi] /home/someone/a.gguf", "a.gguf"),
            ("local//home/someone/a.gguf", "a.gguf"),
            ("./project/a.gguf", "a.gguf"),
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

    #[test]
    fn too_many_rows_keep_the_newest_days() {
        // Oldest first, like ccusage: 60 days with 100 models each.
        let days: Vec<String> = (0..60)
            .map(|d| {
                let models: Vec<String> = (0..100).map(|m| model(&format!("m{m}"), 1)).collect();
                let date = format!("2026-{:02}-{:02}", d / 28 + 1, d % 28 + 1);
                format!(
                    r#"{{"period":"{date}","agents":[{{"agent":"claude","modelBreakdowns":[{}]}}]}}"#,
                    models.join(",")
                )
            })
            .collect();
        let rows = parse_report(format!(r#"{{"daily":[{}]}}"#, days.join(",")).as_bytes()).unwrap();
        assert_eq!(rows.len(), MAX_ROWS);
        assert_eq!(rows[0].date, "2026-03-04");
        // 50 of the 60 days fit.
        assert_eq!(rows.last().unwrap().date, "2026-01-11");
    }

    /// Not a check: the tests below start this binary again to play ccusage.
    #[test]
    fn fake_ccusage() {
        match std::env::var("FAKE_CCUSAGE").as_deref() {
            Ok("slow") => thread::sleep(Duration::from_secs(60)),
            Ok("large") => {
                // Far more than a pipe holds, on both.
                eprintln!("{}", "e".repeat(3_000_000));
                println!("{}", "o".repeat(3_000_000));
            }
            _ => {}
        }
    }

    fn fake(kind: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "backend::usage::tests::fake_ccusage", "--nocapture"]).env("FAKE_CCUSAGE", kind);
        command
    }

    #[test]
    fn a_large_report_does_not_block() {
        let out = Running::new().run(&mut fake("large"), Duration::from_secs(30)).unwrap();
        assert!(out.status.success());
        assert!(out.stdout.len() > 3_000_000 && out.stderr.len() > 3_000_000);
    }

    #[test]
    fn a_slow_ccusage_is_stopped() {
        let running = Running::new();
        let started = Instant::now();
        let error = running.run(&mut fake("slow"), Duration::from_secs(1)).err().unwrap();
        assert!(error.contains("took over 1 seconds"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(20));
        assert!(running.0.lock().unwrap().children.is_empty());
    }

    #[test]
    fn closing_the_app_ends_ccusage() {
        static APP: Running = Running::new();
        let sync = thread::spawn(|| APP.run(&mut fake("slow"), Duration::from_secs(50)).err());
        let child = loop {
            if let Some(child) = APP.0.lock().unwrap().children.first() {
                break child.clone();
            }
            thread::sleep(Duration::from_millis(10));
        };
        APP.stop();
        assert!(child.lock().unwrap().try_wait().unwrap().is_some(), "still running");
        assert_eq!(sync.join().unwrap().unwrap(), "the app is closing");
        assert!(APP.run(&mut fake("large"), Duration::from_secs(5)).is_err());
        APP.resume();
        assert!(APP.run(&mut fake("large"), Duration::from_secs(30)).is_ok());
    }
}

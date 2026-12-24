//! The update button: download the new installer, check its signature, run it.
//! The installer closes this program and starts the new version.
use crate::{backend, build_tray, logged, show, App};
use backend::log;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt as _};

/// The installer starts the new version with our own arguments and this one.
const UPDATED: &str = "--updated";

/// Without limits a dead connection leaves the button waiting for ever.
const CHECK_LIMIT: Duration = Duration::from_secs(30);
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(10 * 60);

/// Windows starts the app hidden. Someone who pressed the button expects to see
/// it again, even if it had been started that way.
pub fn starts_hidden(args: &[String]) -> bool {
    let has = |name: &str| args.iter().any(|a| a == name);
    has("--hidden") && !has(UPDATED)
}

/// Whole percent, 100 only once everything is here. None: the size is unknown.
fn percent(done: u64, size: Option<u64>) -> Option<u64> {
    let size = size.filter(|size| *size > 0)?;
    Some((done.saturating_mul(100) / size).min(if done >= size { 100 } else { 99 }))
}

/// Plain words for the window. The cause goes to the log.
fn plainly(error: Error) -> String {
    log::line(&format!("update: {error}"));
    match &error {
        Error::Reqwest(e) if e.is_timeout() => "GitHub did not answer in time. Try again later".to_string(),
        Error::Reqwest(_) => "cannot download from GitHub. Check your internet connection".to_string(),
        Error::Network(_) | Error::ReleaseNotFound => "GitHub does not have the update right now. Try again later".to_string(),
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "the download is not genuine or got damaged, so it was not installed".to_string(),
        _ => error.to_string(),
    }
}

/// Only returns if something went wrong: installing ends the program.
#[tauri::command]
pub async fn update(app: AppHandle) -> Result<(), String> {
    logged("update", run(&app).await)
}

async fn run(app: &AppHandle) -> Result<(), String> {
    let closing = app.clone();
    let mut update = app
        .updater_builder()
        .timeout(CHECK_LIMIT)
        .installer_arg(UPDATED)
        .on_before_exit(move || {
            // The program ends without `RunEvent::Exit`, and a running ccusage
            // would keep the installer from replacing it.
            backend::usage::stop();
            closing.cleanup_before_exit();
        })
        .build()
        .map_err(plainly)?
        .check()
        .await
        .map_err(plainly)?
        .ok_or("the new version is not ready yet, try again later")?;
    update.timeout = Some(DOWNLOAD_LIMIT);
    log::line(&format!("update: downloading version {}", update.version));
    let (mut done, mut told) = (0, None);
    let progress = |chunk: usize, size: Option<u64>| {
        done += chunk as u64;
        let now = percent(done, size);
        if told != Some(now) {
            told = Some(now);
            let _ = app.emit("update", now);
        }
    };
    let installer = update.download(progress, || {}).await.map_err(plainly)?;
    // Without a known size nothing above said that the download is over.
    let _ = app.emit("update", 100);
    install(app, &update, &installer)
}

fn install(app: &AppHandle, update: &Update, installer: &[u8]) -> Result<(), String> {
    // Lets a running sync finish and keeps the next one from starting.
    let state = app.state::<App>();
    let _running = state.running.lock().unwrap_or_else(|p| p.into_inner());
    log::line("update: starting the installer");
    let Err(error) = update.install(installer) else { return Ok(()) };
    // Windows refused to start it. Undo what `on_before_exit` closed.
    backend::usage::resume();
    let again = app.clone();
    let _ = app.run_on_main_thread(move || {
        if again.tray_by_id("main").is_none() {
            let _ = logged("rebuilding the tray icon", build_tray(&again).map_err(|e| e.to_string()));
        }
        show(&again);
    });
    Err(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_percentage_ends_at_100_and_not_before() {
        assert_eq!(percent(0, Some(1000)), Some(0));
        assert_eq!(percent(999, Some(1000)), Some(99));
        assert_eq!(percent(1000, Some(1000)), Some(100));
        assert_eq!(percent(2000, Some(1000)), Some(100));
        assert_eq!(percent(5, None), None);
        assert_eq!(percent(5, Some(0)), None);
    }

    #[test]
    fn an_updated_app_shows_itself() {
        let hidden = |args: &[&str]| starts_hidden(&args.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert!(!hidden(&["app.exe"]));
        assert!(hidden(&["app.exe", "--hidden"]));
        assert!(!hidden(&["app.exe", "--hidden", "--updated"]));
    }
}

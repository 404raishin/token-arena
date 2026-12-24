//! The update button: download the new installer, check its signature, run it.
//! The installer closes this program and starts the new version.
use crate::{backend, build_tray, logged, show, App};
use backend::log;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt as _};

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

/// Only returns if something went wrong: installing ends the program.
#[tauri::command]
pub async fn update(app: AppHandle) -> Result<(), String> {
    logged("update", run(&app).await)
}

async fn run(app: &AppHandle) -> Result<(), String> {
    let text = |e: tauri_plugin_updater::Error| e.to_string();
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
        .map_err(text)?
        .check()
        .await
        .map_err(text)?
        .ok_or("the new version is not ready yet, try again later")?;
    update.timeout = Some(DOWNLOAD_LIMIT);
    log::line(&format!("update: downloading version {}", update.version));
    let installer = update.download(|_, _| {}, || {}).await.map_err(text)?;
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
    fn an_updated_app_shows_itself() {
        let hidden = |args: &[&str]| starts_hidden(&args.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert!(!hidden(&["app.exe"]));
        assert!(hidden(&["app.exe", "--hidden"]));
        assert!(!hidden(&["app.exe", "--hidden", "--updated"]));
    }
}

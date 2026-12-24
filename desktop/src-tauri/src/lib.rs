//! Window, tray and timer around `backend`. The web view never receives the
//! token or the invite code.
pub mod backend;
mod mini;
mod notify;
mod update;

use backend::log;
use serde::Serialize;
use std::{
    fs,
    path::PathBuf,
    sync::{Mutex, TryLockError},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WindowEvent, Wry,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt as _;
use tauri_plugin_opener::OpenerExt as _;

const NAME: &str = "Token Arena";
const DOWNLOAD: &str = "https://github.com/404raishin/token-arena/releases/latest";

#[derive(Default, Clone)]
struct Status {
    syncing: bool,
    last_try: Option<SystemTime>,
    last_sync: Option<u64>,
    last_error: Option<String>,
    /// Failed syncs in a row.
    failures: u32,
    /// The server no longer knows this computer's token.
    signed_out: bool,
}

#[derive(Default)]
struct App {
    /// Held while a sync runs, so the timer and the button never overlap.
    running: Mutex<()>,
    status: Mutex<Status>,
    mini_move: Mutex<mini::PendingMove>,
    mini_item: Mutex<Option<CheckMenuItem<Wry>>>,
    overtake: Mutex<notify::Tracker>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    joined: bool,
    group_name: String,
    name: String,
    can_invite: bool,
    autostart: bool,
    mini: bool,
    notify: bool,
    syncing: bool,
    last_sync: Option<u64>,
    last_error: Option<String>,
    signed_out: bool,
    version: String,
    /// The host name only, for display.
    server: String,
}

fn view(app: &AppHandle) -> Result<View, String> {
    let config = backend::config::read()?;
    let status = app.state::<App>().status.lock().unwrap().clone();
    Ok(View {
        joined: config.is_some(),
        can_invite: config.as_ref().is_some_and(|c| c.invite_code.is_some()),
        group_name: config.as_ref().map(|c| c.group_name.clone()).unwrap_or_default(),
        server: config.as_ref().map(|c| backend::api::host(&c.server)).unwrap_or_default(),
        name: config.map(|c| c.name).unwrap_or_default(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        mini: mini::is_enabled(app),
        notify: mini::has_marker(app, "notify"),
        syncing: status.syncing,
        last_sync: status.last_sync,
        last_error: status.last_error,
        signed_out: status.signed_out,
        version: app.package_info().version.to_string(),
    })
}

/// Writes a failure to the local log on its way to the window.
fn logged<T>(what: &str, result: Result<T, String>) -> Result<T, String> {
    result.inspect_err(|e| log::line(&format!("{what} failed: {e}")))
}

/// The bundled ccusage sits next to our own executable.
fn ccusage() -> Result<PathBuf, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(me.with_file_name("ccusage.exe"))
}

/// Runs one sync on the calling thread. Returns at once if one is running.
fn sync(app: &AppHandle, by_hand: bool) {
    let state = app.state::<App>();
    let running = match state.running.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Err(TryLockError::WouldBlock) => return,
    };
    {
        let mut status = state.status.lock().unwrap();
        status.syncing = true;
        status.last_try = Some(SystemTime::now());
    }
    let _ = app.emit("sync", ());
    let result = logged("sync", ccusage().and_then(|path| backend::sync(&path, by_hand)));
    let uploaded = matches!(result, Ok(Some(_)));
    {
        let mut status = state.status.lock().unwrap();
        status.syncing = false;
        status.signed_out = result.as_ref().is_err_and(|e| backend::api::is_signed_out(e));
        match result {
            Ok(done) => {
                log::line(&match done {
                    Some(done) => format!("sync: {} rows stored, {} skipped", done.stored, done.skipped),
                    None => "sync: nothing new".to_string(),
                });
                status.failures = 0;
                status.last_error = None;
                status.last_sync = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|d| d.as_millis() as u64);
            }
            Err(e) => {
                status.failures = status.failures.saturating_add(1);
                status.last_error = Some(e);
            }
        }
    }
    drop(running);
    let _ = app.emit("sync", ());
    if uploaded {
        refresh_standing(app);
    }
}

/// Hovering over the tray icon shows it. None takes it away again.
fn show_standing(app: &AppHandle, text: Option<String>) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(text.as_deref().unwrap_or(NAME)));
    }
}

fn main_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

fn on_board(app: &AppHandle, board: &serde_json::Value) {
    show_standing(app, backend::standing_on(board));
    let _ = app.emit("board", board);
    notify::check(app, board);
}

/// Reads the board for the tray text and mini board after an upload. The main
/// window reads it by itself while it can be seen.
fn refresh_standing(app: &AppHandle) {
    if !main_visible(app) {
        // A failure is not worth a message: the next upload tries again.
        if let Ok(board) = backend::board() {
            on_board(app, &board);
        }
    }
}

/// A sync someone asked for. If it fails, the short waits start over.
fn sync_by_hand(app: &AppHandle) {
    app.state::<App>().status.lock().unwrap().failures = 0;
    sync(app, true);
}

fn sync_in_background(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || sync_by_hand(&app));
}

/// The wait before the next sync: 15 minutes, or 1, 2, 4 and 8 after a failure.
fn wait_after(failures: u32) -> Duration {
    let minutes = match failures {
        1..=4 => 1 << (failures - 1),
        _ => 15,
    };
    Duration::from_secs(minutes * 60)
}

/// Checks the wall clock in short steps, so a sync that fell due while the PC
/// slept runs soon after it wakes.
fn start_timer(app: AppHandle) {
    thread::spawn(move || loop {
        let (last, failures) = {
            let status = app.state::<App>().status.lock().unwrap().clone();
            (status.last_try, status.failures)
        };
        let due = last.map_or(true, |t| t.elapsed().map_or(true, |d| d >= wait_after(failures)));
        // An unreadable config also goes to `sync`, which reports it.
        if due && !matches!(backend::config::read(), Ok(None)) {
            sync(&app, false);
        }
        thread::sleep(Duration::from_secs(20));
    });
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("shown", ());
    }
}

/// Records the wish to start with Windows. An upgrade that uninstalls the old
/// version first deletes the startup entry, so the entry alone is not enough.
fn remember_autostart(app: &AppHandle, wanted: bool) {
    let Ok(dir) = app.path().app_config_dir() else { return };
    let marker = dir.join("autostart");
    let done = if wanted {
        fs::create_dir_all(&dir).and_then(|()| fs::write(&marker, ""))
    } else if marker.exists() {
        fs::remove_file(&marker)
    } else {
        Ok(())
    };
    let _ = logged("remembering autostart", done.map_err(|e| e.to_string()));
}

/// Task Manager keeps its on/off switch in a value of its own, which outlives
/// the startup entry. Off is stored with the time it was switched off.
fn switched_off(approval: &[u8]) -> bool {
    approval.len() >= 8 && approval[approval.len() - 8..].iter().any(|b| *b != 0)
}

/// Puts a startup entry back that an upgrade deleted. An entry that is still
/// there wins, and so does switching it off in Task Manager.
#[cfg(windows)]
fn restore_autostart(app: &AppHandle) {
    // A development build would register itself.
    if cfg!(debug_assertions) {
        return;
    }
    const NOT_FOUND: i32 = 0x8007_0002_u32 as i32;
    let windows = r"SOFTWARE\Microsoft\Windows\CurrentVersion";
    let value = |key: &str| {
        windows_registry::CURRENT_USER
            .open(format!(r"{windows}\{key}"))
            .and_then(|key| key.get_value(&app.package_info().name))
    };
    match value("Run") {
        Ok(_) => {
            if let Ok(enabled) = app.autolaunch().is_enabled() {
                remember_autostart(app, enabled);
            }
        }
        // Any other error says nothing about the entry.
        Err(e) if e.code().0 != NOT_FOUND => {}
        Err(_) if !app.path().app_config_dir().is_ok_and(|dir| dir.join("autostart").exists()) => {}
        Err(_) if value(r"Explorer\StartupApproved\Run").is_ok_and(|v| switched_off(&v)) => {
            remember_autostart(app, false);
        }
        Err(_) => {
            let _ = logged("restoring autostart", app.autolaunch().enable().map_err(|e| e.to_string()));
        }
    }
}

fn change_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    let result = if enabled { launcher.enable() } else { launcher.disable() };
    logged("changing autostart", result.map_err(|e| e.to_string()))?;
    remember_autostart(app, enabled);
    Ok(())
}

fn copy(app: &AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

// `async` keeps these off the window's thread: a scan takes a few seconds.
#[tauri::command(async)]
fn state(app: AppHandle) -> Result<View, String> {
    view(&app)
}

#[tauri::command(async)]
fn join(app: AppHandle, link: String, name: String, autostart: bool) -> Result<View, String> {
    logged("join", backend::join(&link, &name))?;
    notify::reset(&app);
    // Joining worked, so a refused startup entry is not an error.
    let _ = change_autostart(&app, autostart);
    if mini::is_enabled(&app) {
        let _ = logged("opening mini board", mini::open(&app));
    }
    sync_in_background(&app);
    view(&app)
}

/// Back to the join screen, once the server has refused this computer.
#[tauri::command(async)]
fn join_again(app: AppHandle) -> Result<(), String> {
    let state = app.state::<App>();
    if !state.status.lock().unwrap().signed_out {
        return Err("this computer is still in the group".to_string());
    }
    logged("leaving the group", backend::config::set_aside())?;
    *state.status.lock().unwrap() = Status::default();
    notify::reset(&app);
    mini::close(&app);
    show_standing(&app, None);
    Ok(())
}

#[tauri::command(async)]
fn sync_now(app: AppHandle) -> Result<View, String> {
    sync_by_hand(&app);
    view(&app)
}

#[tauri::command(async)]
fn board(app: AppHandle) -> Result<serde_json::Value, String> {
    let board = backend::board()?;
    on_board(&app, &board);
    Ok(board)
}

#[tauri::command(async)]
fn stats() -> Result<serde_json::Value, String> {
    logged("stats", backend::stats())
}

#[tauri::command(async)]
fn preview() -> Result<String, String> {
    backend::payload(&ccusage()?)
}

#[tauri::command(async)]
fn local_tools() -> Result<Vec<backend::LocalTool>, String> {
    logged("local tools", backend::local_tools(&ccusage()?))
}

#[tauri::command(async)]
fn copy_invite(app: AppHandle) -> Result<(), String> {
    copy(&app, backend::invite_link()?)
}

#[tauri::command(async)]
fn copy_invite_message(app: AppHandle) -> Result<(), String> {
    copy(&app, backend::invite_message()?)
}

#[tauri::command(async)]
fn copy_device_link(app: AppHandle) -> Result<(), String> {
    copy(&app, logged("making a device link", backend::device_link())?)
}

#[tauri::command(async)]
fn sign_out_others() -> Result<u64, String> {
    logged("signing out other computers", backend::sign_out_others())
}

#[tauri::command(async)]
fn devices() -> Result<serde_json::Value, String> {
    logged("devices", backend::devices())
}

#[tauri::command(async)]
fn sign_out_one(id: String) -> Result<(), String> {
    logged("signing out a computer", backend::sign_out_one(&id))
}

#[tauri::command(async)]
fn open_board(app: AppHandle) -> Result<(), String> {
    app.opener().open_url(backend::board_link()?, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn open_download(app: AppHandle) -> Result<(), String> {
    app.opener().open_url(DOWNLOAD, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn open_log(app: AppHandle) -> Result<(), String> {
    let path = log::path().filter(|path| path.exists()).ok_or("there is no log yet")?;
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    change_autostart(&app, enabled)
}

#[tauri::command(async)]
fn set_mini(app: AppHandle, enabled: bool) -> Result<(), String> {
    logged("changing mini board", mini::set(&app, enabled))
}

#[tauri::command(async)]
fn set_notify(app: AppHandle, enabled: bool) -> Result<(), String> {
    mini::write_marker(&app, "notify", enabled, Some(""))?;
    let _ = app.emit("state", ());
    Ok(())
}

#[tauri::command(async)]
fn open_main(app: AppHandle) {
    show(&app);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let mini_item = CheckMenuItem::with_id(app, "mini", "Mini board", true, mini::is_enabled(app), None::<&str>)?;
    let now = MenuItem::with_id(app, "sync", "Sync now", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &mini_item, &now, &quit])?;
    *app.state::<App>().mini_item.lock().unwrap() = Some(mini_item);
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip(NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "mini" => {
                let app = app.clone();
                let next = !mini::is_enabled(&app);
                thread::spawn(move || {
                    let _ = logged("toggling mini board", mini::set(&app, next));
                });
            }
            "sync" => sync_in_background(app),
            "quit" => {
                backend::usage::stop();
                app.exit(0)
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        // Must be first: a second launch only brings the first one forward,
        // unless Windows started it.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !update::starts_hidden(&args) {
                show(app);
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            state,
            join,
            join_again,
            sync_now,
            board,
            stats,
            preview,
            local_tools,
            copy_invite,
            copy_invite_message,
            copy_device_link,
            sign_out_others,
            devices,
            sign_out_one,
            open_board,
            open_download,
            open_log,
            set_autostart,
            set_mini,
            set_notify,
            open_main,
            update::update
        ])
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                log::init(dir.join("token-arena.log"));
            }
            log::line(&format!("started version {}", app.package_info().version));
            build_tray(app.handle())?;
            #[cfg(windows)]
            restore_autostart(app.handle());
            if mini::is_enabled(app.handle()) && matches!(backend::config::read(), Ok(Some(_))) {
                let _ = logged("opening mini board", mini::open(app.handle()));
            }
            if !update::starts_hidden(&std::env::args().collect::<Vec<_>>()) {
                show(app.handle());
            }
            start_timer(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::CloseRequested { .. } if window.label() == "mini" => {
                mini::on_close_requested(window.app_handle());
            }
            WindowEvent::Moved(pos) if window.label() == "mini" => {
                mini::on_moved(window.app_handle(), pos.x, pos.y);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while running Token Arena")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                mini::flush_move(app);
                backend::usage::stop();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_sync_is_tried_again_sooner() {
        let minutes: Vec<u64> = (0..7).map(|failures| wait_after(failures).as_secs() / 60).collect();
        assert_eq!(minutes, [15, 1, 2, 4, 8, 15, 15]);
        assert_eq!(wait_after(u32::MAX), wait_after(0));
    }

    #[test]
    fn reads_task_managers_switch() {
        assert!(!switched_off(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(switched_off(&[3, 0, 0, 0, 0x10, 0x9a, 0x3b, 0x52, 0xd4, 0x71, 0xdc, 1]));
        assert!(!switched_off(&[]));
    }
}

//! Window, tray and timer around `backend`. The web view never receives the
//! token or the invite code.
pub mod backend;

use serde::Serialize;
use std::{
    fs,
    path::PathBuf,
    sync::{Mutex, TryLockError},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt as _;
use tauri_plugin_opener::OpenerExt as _;

const SYNC_EVERY: Duration = Duration::from_secs(15 * 60);

#[derive(Default, Clone)]
struct Status {
    syncing: bool,
    last_sync: Option<u64>,
    last_error: Option<String>,
}

#[derive(Default)]
struct App {
    /// Held while a sync runs, so the timer and the button never overlap.
    running: Mutex<()>,
    status: Mutex<Status>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    joined: bool,
    group_name: String,
    name: String,
    can_invite: bool,
    autostart: bool,
    syncing: bool,
    last_sync: Option<u64>,
    last_error: Option<String>,
}

fn view(app: &AppHandle) -> Result<View, String> {
    let config = backend::config::read()?;
    let status = app.state::<App>().status.lock().unwrap().clone();
    Ok(View {
        joined: config.is_some(),
        can_invite: config.as_ref().is_some_and(|c| c.invite_code.is_some()),
        group_name: config.as_ref().map(|c| c.group_name.clone()).unwrap_or_default(),
        name: config.map(|c| c.name).unwrap_or_default(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        syncing: status.syncing,
        last_sync: status.last_sync,
        last_error: status.last_error,
    })
}

/// The bundled ccusage sits next to our own executable.
fn ccusage() -> Result<PathBuf, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(me.with_file_name("ccusage.exe"))
}

fn config() -> Result<backend::config::Config, String> {
    backend::config::read()?.ok_or_else(|| "not in a group yet".to_string())
}

/// Runs one sync on the calling thread. Returns at once if one is running.
fn sync(app: &AppHandle) {
    let state = app.state::<App>();
    let _running = match state.running.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Err(TryLockError::WouldBlock) => return,
    };
    state.status.lock().unwrap().syncing = true;
    let _ = app.emit("sync", ());
    let result = ccusage().and_then(|path| backend::sync(&path));
    {
        let mut status = state.status.lock().unwrap();
        status.syncing = false;
        match result {
            Ok(_) => {
                status.last_error = None;
                status.last_sync = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|d| d.as_millis() as u64);
            }
            Err(e) => status.last_error = Some(e),
        }
    }
    let _ = app.emit("sync", ());
}

fn sync_in_background(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || sync(&app));
}

/// Checks the wall clock in short steps, so a sync that fell due while the PC
/// slept runs soon after it wakes.
fn start_timer(app: AppHandle) {
    thread::spawn(move || {
        let mut last: Option<SystemTime> = None;
        loop {
            let due = last.map_or(true, |t| t.elapsed().map_or(true, |d| d >= SYNC_EVERY));
            if due && matches!(backend::config::read(), Ok(Some(_))) {
                last = Some(SystemTime::now());
                sync(&app);
            }
            thread::sleep(Duration::from_secs(20));
        }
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
    if wanted {
        let _ = fs::create_dir_all(&dir).and_then(|()| fs::write(&marker, ""));
    } else {
        let _ = fs::remove_file(&marker);
    }
}

/// Puts a startup entry back that an upgrade deleted. An entry that is still
/// there wins, so switching it off in Task Manager is respected.
#[cfg(windows)]
fn restore_autostart(app: &AppHandle) {
    // A development build would register itself.
    if cfg!(debug_assertions) {
        return;
    }
    let entry = windows_registry::CURRENT_USER
        .open(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run")
        .and_then(|key| key.get_string(&app.package_info().name));
    if entry.is_ok() {
        remember_autostart(app, app.autolaunch().is_enabled().unwrap_or(true));
    } else if app.path().app_config_dir().is_ok_and(|dir| dir.join("autostart").exists()) {
        let _ = app.autolaunch().enable();
    }
}

// `async` keeps these off the window's thread: a scan takes a few seconds.
#[tauri::command(async)]
fn state(app: AppHandle) -> Result<View, String> {
    view(&app)
}

#[tauri::command(async)]
fn join(app: AppHandle, link: String, name: String, autostart: bool) -> Result<View, String> {
    backend::join(&link, &name)?;
    // Joining worked, so a refused startup entry is not an error.
    if autostart && app.autolaunch().enable().is_ok() {
        remember_autostart(&app, true);
    }
    sync_in_background(&app);
    view(&app)
}

#[tauri::command(async)]
fn sync_now(app: AppHandle) -> Result<View, String> {
    sync(&app);
    view(&app)
}

#[tauri::command(async)]
fn board() -> Result<serde_json::Value, String> {
    let config = config()?;
    backend::api::board(&config.server, &config.group_id)
}

#[tauri::command(async)]
fn preview() -> Result<String, String> {
    backend::payload(&ccusage()?, &config()?.timezone)
}

#[tauri::command(async)]
fn copy_invite(app: AppHandle) -> Result<(), String> {
    let config = config()?;
    let code = config.invite_code.ok_or("only the group creator can invite")?;
    app.clipboard()
        .write_text(format!("{}/join#{code}", config.server))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn open_board(app: AppHandle) -> Result<(), String> {
    let config = config()?;
    let server = backend::api::server_url(&config.server)?;
    app.opener()
        .open_url(format!("{server}/board/{}", config.group_id), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    let result = if enabled { launcher.enable() } else { launcher.disable() };
    result.map_err(|e| e.to_string())?;
    remember_autostart(&app, enabled);
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let now = MenuItem::with_id(app, "sync", "Sync now", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &now, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("Token Arena")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "sync" => sync_in_background(app),
            "quit" => app.exit(0),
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
        // Must be first: a second launch only brings the first one forward.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            state,
            join,
            sync_now,
            board,
            preview,
            copy_invite,
            open_board,
            set_autostart
        ])
        .setup(|app| {
            build_tray(app.handle())?;
            #[cfg(windows)]
            restore_autostart(app.handle());
            if !std::env::args().any(|a| a == "--hidden") {
                show(app.handle());
            }
            start_timer(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Token Arena");
}

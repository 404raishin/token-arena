//! The small always-on-top board window. The marker file `mini` means "on". Its
//! position is kept in a file of its own, so switching it off does not lose it.
use crate::{backend, logged, App};
use std::{
    fs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

const WIDTH: f64 = 240.0;
const HEIGHT: f64 = 126.0;
const MARGIN: f64 = 16.0;
const SAVE_DELAY: Duration = Duration::from_millis(400);
const POSITION: &str = "mini-position";

#[derive(Default)]
pub struct PendingMove {
    pos: Option<(i32, i32)>,
    at: Option<Instant>,
    saving: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn marker_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    app.path().app_config_dir().map(|dir| dir.join(name)).map_err(|e| e.to_string())
}

pub fn has_marker(app: &AppHandle, name: &str) -> bool {
    marker_path(app, name).is_ok_and(|path| path.exists())
}

pub fn write_marker(app: &AppHandle, name: &str, enabled: bool, content: Option<&str>) -> Result<(), String> {
    let path = marker_path(app, name)?;
    let done = if enabled {
        if content.is_none() && path.exists() {
            Ok(())
        } else {
            fs::create_dir_all(path.parent().expect("marker path has a parent"))
                .and_then(|()| fs::write(&path, content.unwrap_or("")))
        }
    } else if path.exists() {
        fs::remove_file(&path)
    } else {
        Ok(())
    };
    logged(&format!("saving {name} setting"), done.map_err(|e| e.to_string()))
}

pub fn is_enabled(app: &AppHandle) -> bool {
    has_marker(app, "mini")
}

fn parse_position(text: &str) -> Option<(i32, i32)> {
    let mut parts = text.split_whitespace();
    let x = parts.next()?.parse::<i32>().ok()?;
    let y = parts.next()?.parse::<i32>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((x, y))
}

fn format_position(x: i32, y: i32) -> String {
    format!("{x} {y}")
}

fn read_position(app: &AppHandle) -> Option<(i32, i32)> {
    let path = marker_path(app, POSITION).ok()?;
    parse_position(&fs::read_to_string(path).ok()?)
}

fn save_position(app: &AppHandle, (x, y): (i32, i32)) {
    let _ = write_marker(app, POSITION, true, Some(&format_position(x, y)));
}

fn area_of(monitor: &tauri::Monitor) -> Area {
    let rect = monitor.work_area();
    Area {
        x: rect.position.x,
        y: rect.position.y,
        width: rect.size.width,
        height: rect.size.height,
    }
}

/// True if at least the top drag strip of the window lies on this work area.
fn fits_on(pos: (i32, i32), area: Area, scale: f64) -> bool {
    let min_w = (40.0 * scale).round() as i32;
    let min_h = (24.0 * scale).round() as i32;
    let right = area.x.saturating_add(area.width as i32);
    let bottom = area.y.saturating_add(area.height as i32);
    pos.0 >= area.x && pos.1 >= area.y && pos.0.saturating_add(min_w) <= right && pos.1.saturating_add(min_h) <= bottom
}

fn bottom_right(area: Area, size: (u32, u32), scale: f64) -> (i32, i32) {
    let margin = (MARGIN * scale).round() as i32;
    let x = area.x + area.width as i32 - size.0 as i32 - margin;
    let y = area.y + area.height as i32 - size.1 as i32 - margin;
    (x.max(area.x), y.max(area.y))
}

fn choose_position(
    saved: Option<(i32, i32)>,
    size: (u32, u32),
    monitors: &[(Area, f64)],
    primary: Option<(Area, f64)>,
) -> Option<(i32, i32)> {
    if let Some(pos) = saved {
        if monitors.iter().any(|&(area, scale)| fits_on(pos, area, scale)) {
            return Some(pos);
        }
    }
    primary.map(|(area, scale)| bottom_right(area, size, scale))
}

fn sync_tray_check(app: &AppHandle, checked: bool) {
    // Not held while calling: set_checked waits for the main thread, which may want it.
    let item = app.state::<App>().mini_item.lock().unwrap().clone();
    if let Some(item) = item {
        let _ = item.set_checked(checked);
    }
}

pub fn open(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("mini").is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("mini.html".into()))
        .title("Token Arena mini board")
        .inner_size(WIDTH, HEIGHT)
        .always_on_top(true)
        .decorations(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;

    let monitors: Vec<(Area, f64)> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| (area_of(m), m.scale_factor()))
        .collect();
    let primary = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (area_of(&m), m.scale_factor()));
    let size = window
        .outer_size()
        .map(|s| (s.width, s.height))
        .unwrap_or_else(|_| {
            let scale = primary.map_or(1.0, |(_, s)| s);
            ((WIDTH * scale).round() as u32, (HEIGHT * scale).round() as u32)
        });
    if let Some((x, y)) = choose_position(read_position(app), size, &monitors, primary) {
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
    let _ = window.show();
    Ok(())
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("mini") {
        let _ = window.destroy();
    }
}

pub fn set(app: &AppHandle, enabled: bool) -> Result<(), String> {
    if enabled {
        if backend::config::read()?.is_none() {
            sync_tray_check(app, false);
            return Err("not in a group yet".to_string());
        }
        write_marker(app, "mini", true, None)?;
        if let Err(e) = open(app) {
            let _ = write_marker(app, "mini", false, None);
            sync_tray_check(app, false);
            return Err(e);
        }
    } else {
        let _ = write_marker(app, "mini", false, None);
        close(app);
    }
    sync_tray_check(app, enabled);
    let _ = app.emit("state", ());
    Ok(())
}

/// Called when the user closes the mini window directly (for example Alt+F4).
pub fn on_close_requested(app: &AppHandle) {
    let _ = write_marker(app, "mini", false, None);
    sync_tray_check(app, false);
    let _ = app.emit("state", ());
}

/// Saves the window's position once dragging settles, without writing on every move event.
pub fn on_moved(app: &AppHandle, x: i32, y: i32) {
    // Where Windows puts minimized windows.
    if x <= -10_000 || y <= -10_000 {
        return;
    }
    let start_saver = {
        let state = app.state::<App>();
        let mut pending = state.mini_move.lock().unwrap();
        pending.pos = Some((x, y));
        pending.at = Some(Instant::now());
        if pending.saving {
            false
        } else {
            pending.saving = true;
            true
        }
    };
    if !start_saver {
        return;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(SAVE_DELAY);
        let ready = {
            let state = app.state::<App>();
            let mut pending = state.mini_move.lock().unwrap();
            let done = pending.at.is_none_or(|t| t.elapsed() >= SAVE_DELAY);
            if done {
                pending.saving = false;
                pending.at = None;
                Some(pending.pos.take())
            } else {
                None
            }
        };
        if let Some(pos) = ready {
            if let Some(pos) = pos {
                save_position(&app, pos);
            }
            break;
        }
    });
}

pub fn flush_move(app: &AppHandle) {
    let pos = app.state::<App>().mini_move.lock().unwrap().pos.take();
    if let Some(pos) = pos {
        save_position(app, pos);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_saved_positions() {
        assert_eq!(parse_position(&format_position(120, 340)), Some((120, 340)));
        assert_eq!(parse_position("-400 50"), Some((-400, 50)));
        for bad in ["", "120", "120 abc", "1 2 3"] {
            assert_eq!(parse_position(bad), None, "{bad}");
        }
    }

    #[test]
    fn places_mini_on_saved_monitor_or_primary_corner() {
        let primary = (Area { x: 0, y: 0, width: 1920, height: 1040 }, 1.0);
        let left = (Area { x: -1920, y: 0, width: 1920, height: 1080 }, 1.0);
        let size = (240, 126);

        assert_eq!(choose_position(Some((100, 200)), size, &[primary, left], Some(primary)), Some((100, 200)));
        assert_eq!(choose_position(Some((-300, 50)), size, &[primary, left], Some(primary)), Some((-300, 50)));
        // Saved on a monitor that is no longer connected: falls back to bottom-right of primary.
        assert_eq!(
            choose_position(Some((2500, 100)), size, &[primary], Some(primary)),
            Some((1920 - 240 - 16, 1040 - 126 - 16))
        );
        assert_eq!(
            choose_position(Some((-32000, -32000)), size, &[primary], Some(primary)),
            Some((1920 - 240 - 16, 1040 - 126 - 16))
        );
        assert_eq!(
            choose_position(None, size, &[primary], Some(primary)),
            Some((1920 - 240 - 16, 1040 - 126 - 16))
        );
    }
}

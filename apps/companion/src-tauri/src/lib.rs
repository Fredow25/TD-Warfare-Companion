//! Tauri shell around the capture engine. The web view gets snapshots and the lines that
//! were actually sent — never the device token, never a file path it can open itself.
//! Folder picking, autostart, the tray and updates all run here in Rust, so the web view
//! needs no plugin permissions at all.

use capture::api::{validate_base_url, HttpApi};
use capture::engine::{Config, Engine, SentLine, ShareMode, Snapshot};
use capture::token::KeyringStore;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, WebviewWindow, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

const SETUP_SIZE: (f64, f64) = (560.0, 700.0);
const MAIN_SIZE: (f64, f64) = (1000.0, 700.0);
const MAIN_MIN: (f64, f64) = (800.0, 560.0);
const AUTOSTART_ARG: &str = "--autostart";

/// Server base URL. Set TDW_SERVER_URL at build time (release) or run time (development).
fn server_url() -> Result<String, String> {
    let url = std::env::var("TDW_SERVER_URL").ok()
        .or_else(|| option_env!("TDW_SERVER_URL").map(String::from))
        .or_else(|| if cfg!(debug_assertions) { Some("http://127.0.0.1:8787".into()) } else { None })
        .ok_or("No TD Warfare server configured (TDW_SERVER_URL).")?;
    validate_base_url(&url).map(|u| u.to_string())
}

struct Tray { status: MenuItem<Wry>, stats: MenuItem<Wry>, pause: MenuItem<Wry>, report: MenuItem<Wry>, open: MenuItem<Wry>, quit: MenuItem<Wry> }

struct App {
    engine: Arc<Engine>,
    tray: Tray,
    update: Mutex<Option<tauri_plugin_updater::Update>>,
}

// All commands are async: Tauri runs them off the UI thread, so engine work never
// freezes the window.
fn engine(h: &AppHandle) -> Arc<Engine> { h.state::<App>().engine.clone() }
fn main_window(h: &AppHandle) -> Option<WebviewWindow> { h.get_webview_window("main") }

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "internal error".to_string())
}

fn show_main(h: &AppHandle) {
    if let Some(w) = main_window(h) { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); }
}

/// The newest live report that has a link.
fn report_url(e: &Engine) -> Option<String> {
    let snap = e.snapshot();
    let mut live: Vec<_> = snap.reports.into_iter().filter(|r| r.state == "live" && r.url.is_some()).collect();
    live.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    live.into_iter().next().and_then(|r| r.url)
}

fn open_url(h: &AppHandle, url: &str) -> Result<(), String> {
    validate_base_url(url)?;
    h.opener().open_url(url, None::<&str>).map_err(|_| "could not open the browser".to_string())
}

// ---------------------------------------------------------------- engine commands

#[tauri::command]
async fn snapshot(h: AppHandle) -> Result<Snapshot, String> { let e = engine(&h); blocking(move || e.snapshot()).await }

#[tauri::command]
async fn sent_since(h: AppHandle, seq: u64) -> Result<Vec<SentLine>, String> { let e = engine(&h); blocking(move || e.sent_since(seq)).await }

#[tauri::command]
async fn sign_in(h: AppHandle) -> Result<(), String> {
    let e = engine(&h);
    let h2 = h.clone();
    // Only ever hand the system browser an https or loopback URL from our server.
    blocking(move || e.sign_in(&|url| open_url(&h2, url))).await?
}

#[tauri::command]
async fn sign_out(h: AppHandle) -> Result<(), String> { let e = engine(&h); blocking(move || e.sign_out()).await }

#[tauri::command]
async fn set_paused(h: AppHandle, paused: bool) -> Result<(), String> { let e = engine(&h); blocking(move || e.set_paused(paused)).await }

#[tauri::command]
async fn set_character_enabled(h: AppHandle, character_id: i64, enabled: bool) -> Result<(), String> {
    let e = engine(&h); blocking(move || e.set_character_enabled(character_id, enabled)).await
}

#[tauri::command]
async fn answer(h: AppHandle, report_id: String, session_id: String, in_fight: bool) -> Result<(), String> {
    let e = engine(&h); blocking(move || e.answer(&report_id, &session_id, in_fight)).await
}

#[tauri::command]
async fn set_consent(h: AppHandle, report_id: String, granted: bool) -> Result<(), String> {
    let e = engine(&h); blocking(move || e.set_consent(&report_id, granted)).await
}

#[tauri::command]
async fn set_share_mode(h: AppHandle, ask: bool) -> Result<(), String> {
    let e = engine(&h); blocking(move || e.set_share_mode(if ask { ShareMode::Ask } else { ShareMode::Auto })).await
}

/// Native folder picker. Returns the chosen folder (already saved) or None if cancelled.
#[tauri::command]
async fn pick_folder(h: AppHandle, title: String) -> Result<Option<String>, String> {
    let e = engine(&h);
    let h2 = h.clone();
    blocking(move || {
        let start = e.folder();
        let mut d = h2.dialog().file().set_title(title.chars().take(80).collect::<String>());
        if start.is_dir() { d = d.set_directory(&start); }
        let Some(p) = d.blocking_pick_folder() else { return Ok(None) };
        let p = p.into_path().map_err(|_| "That folder can't be used.".to_string())?;
        e.set_folder(&p)?;
        Ok(Some(p.to_string_lossy().into_owned()))
    }).await?
}

#[tauri::command]
async fn open_report(h: AppHandle, report_id: String) -> Result<(), String> {
    let e = engine(&h);
    let snap = blocking(move || e.snapshot()).await?;
    let url = snap.reports.iter().find(|r| r.report_id == report_id).and_then(|r| r.url.clone()).ok_or("no link for this report")?;
    open_url(&h, &url)
}

// ---------------------------------------------------------------- app commands

#[derive(Serialize)]
struct AppInfo { setup_done: bool, tray_notice_seen: bool, autostart: bool, version: String, updates: bool }

fn updater_configured(h: &AppHandle) -> bool {
    let cfg = h.config().plugins.0.get("updater");
    let key = cfg.and_then(|c| c.get("pubkey")).and_then(|k| k.as_str()).unwrap_or("");
    let ends = cfg.and_then(|c| c.get("endpoints")).and_then(|e| e.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
    !cfg!(debug_assertions) && !key.is_empty() && !key.starts_with("REPLACE") && ends
}

#[tauri::command]
async fn app_info(h: AppHandle) -> Result<AppInfo, String> {
    let e = engine(&h);
    let autostart = h.autolaunch().is_enabled().unwrap_or(false);
    let updates = updater_configured(&h);
    let version = h.package_info().version.to_string();
    blocking(move || AppInfo {
        setup_done: e.ui_setting("setup_done").is_some(),
        tray_notice_seen: e.ui_setting("tray_notice_seen").is_some(),
        autostart, version, updates,
    }).await
}

#[tauri::command]
async fn set_autostart(h: AppHandle, enabled: bool) -> Result<(), String> {
    let r = if enabled { h.autolaunch().enable() } else { h.autolaunch().disable() };
    r.map_err(|_| "Windows did not accept the startup setting.".to_string())
}

fn apply_size(w: &WebviewWindow, setup: bool) {
    if setup {
        let _ = w.set_min_size(None::<LogicalSize<f64>>);
        let _ = w.set_size(LogicalSize::new(SETUP_SIZE.0, SETUP_SIZE.1));
        let _ = w.set_resizable(false);
    } else {
        let _ = w.set_resizable(true);
        let _ = w.set_size(LogicalSize::new(MAIN_SIZE.0, MAIN_SIZE.1));
        let _ = w.set_min_size(Some(LogicalSize::new(MAIN_MIN.0, MAIN_MIN.1)));
    }
    let _ = w.center();
}

#[tauri::command]
async fn finish_setup(h: AppHandle) -> Result<(), String> {
    let e = engine(&h);
    blocking(move || e.set_ui_setting("setup_done", "1")).await?;
    if let Some(w) = main_window(&h) { apply_size(&w, false); }
    Ok(())
}

/// Minimize/close from the title bar: the app keeps running in the tray.
#[tauri::command]
async fn hide_to_tray(h: AppHandle, acknowledged: bool) -> Result<(), String> {
    if acknowledged { let e = engine(&h); blocking(move || e.set_ui_setting("tray_notice_seen", "1")).await?; }
    if let Some(w) = main_window(&h) { let _ = w.hide(); }
    Ok(())
}

#[tauri::command]
fn quit_app(h: AppHandle) { engine(&h).stop(); h.exit(0); }

/// Texts for the tray menu. They come from the interface so every string lives in one file.
#[derive(Deserialize)]
struct TrayLabels { tooltip: String, status: String, stats: String, pause: String, report: String, report_enabled: bool, open: String, quit: String }

fn clean(s: &str) -> String { s.chars().filter(|c| !c.is_control()).take(120).collect() }
fn menu_text(s: &str) -> String { clean(s).replace('&', "&&") }   // '&' marks a mnemonic

#[tauri::command]
fn update_tray(h: AppHandle, labels: TrayLabels) -> Result<(), String> {
    let app = h.state::<App>();
    let t = &app.tray;
    let _ = t.status.set_text(menu_text(&labels.status));
    let _ = t.stats.set_text(menu_text(&labels.stats));
    let _ = t.pause.set_text(menu_text(&labels.pause));
    let _ = t.report.set_text(menu_text(&labels.report));
    let _ = t.report.set_enabled(labels.report_enabled);
    let _ = t.open.set_text(menu_text(&labels.open));
    let _ = t.quit.set_text(menu_text(&labels.quit));
    if let Some(tray) = h.tray_by_id("main") { let _ = tray.set_tooltip(Some(clean(&labels.tooltip))); }
    Ok(())
}

/// Ask the release feed for a newer version. Returns it, or None.
#[tauri::command]
async fn check_update(h: AppHandle) -> Result<Option<String>, String> {
    if !updater_configured(&h) { return Ok(None); }
    let up = h.updater().map_err(|_| "Update check failed.".to_string())?;
    let found = up.check().await.map_err(|_| "Update check failed.".to_string())?;
    let v = found.as_ref().map(|u| u.version.clone());
    *h.state::<App>().update.lock().unwrap() = found;
    Ok(v)
}

/// Download, verify the signature, install and restart.
#[tauri::command]
async fn install_update(h: AppHandle) -> Result<(), String> {
    let Some(u) = h.state::<App>().update.lock().unwrap().take() else { return Err("No update to install.".into()) };
    u.download_and_install(|_, _| {}, || {}).await.map_err(|_| "The update could not be installed.".to_string())?;
    engine(&h).stop();
    h.restart();
}

// ---------------------------------------------------------------- tray

fn build_tray(app: &tauri::App) -> tauri::Result<Tray> {
    let item = |id: &str, text: &str, enabled: bool| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let tray = Tray {
        status: item("status", "Starting…", false)?,
        stats: item("stats", "Dealt 0 · Taken 0", false)?,
        pause: item("pause", "Pause sharing", true)?,
        report: item("report", "Open battle report", false)?,
        open: item("open", "Open companion", true)?,
        quit: item("quit", "Quit", true)?,
    };
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&tray.status, &tray.stats, &sep1, &tray.pause, &tray.report, &tray.open, &sep2, &tray.quit])?;
    let mut b = TrayIconBuilder::with_id("main")
        .tooltip("TD WARFARE Companion")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|h, ev| match ev.id().as_ref() {
            "pause" => { let e = engine(h); std::thread::spawn(move || e.set_paused(!e.is_paused())); }
            "report" => { let h = h.clone(); std::thread::spawn(move || { if let Some(u) = report_url(&engine(&h)) { let _ = open_url(&h, &u); } }); }
            "open" => show_main(h),
            "quit" => { engine(h).stop(); h.exit(0); }
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { show_main(tray.app_handle()); }
        });
    if let Some(icon) = app.default_window_icon() { b = b.icon(icon.clone()); }
    b.build(app)?;
    Ok(tray)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().args([AUTOSTART_ARG]).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let gamelogs = capture::tail::default_gamelogs_dir().unwrap_or_else(|| PathBuf::from("Gamelogs"));
            let cfg = Config::new(data.join("queue.sqlite3"), gamelogs);
            let api = Arc::new(HttpApi::new(&server_url()?)?);
            let tokens = Arc::new(KeyringStore::new("TD Warfare Companion", "device-token"));
            let engine = Engine::new(cfg, api, tokens)?;
            engine.start();
            let tray = build_tray(app)?;
            let setup_done = engine.ui_setting("setup_done").is_some();
            app.manage(App { engine: engine.clone(), tray, update: Mutex::new(None) });

            if let Some(w) = app.get_webview_window("main") {
                apply_size(&w, !setup_done);
                // Started with Windows: stay in the tray. Otherwise show the window.
                let from_autostart = std::env::args().any(|a| a == AUTOSTART_ARG);
                if !setup_done || !from_autostart { let _ = w.show(); }
                // Closing the window keeps the app in the tray. The first time, the
                // interface explains it before hiding.
                let (w2, e2) = (w.clone(), engine.clone());
                w.on_window_event(move |ev| {
                    if let WindowEvent::CloseRequested { api, .. } = ev {
                        api.prevent_close();
                        if e2.ui_setting("tray_notice_seen").is_some() { let _ = w2.hide(); } else { let _ = w2.emit("close-requested", ()); }
                    }
                });
            }
            // Push a snapshot every second; the UI also pulls on demand.
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                let _ = handle.emit("snapshot", engine.snapshot());
                std::thread::sleep(Duration::from_secs(1));
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            snapshot, sent_since, sign_in, sign_out, set_paused, set_character_enabled, answer, set_consent, set_share_mode,
            pick_folder, open_report, app_info, set_autostart, finish_setup, hide_to_tray, quit_app, update_tray, check_update, install_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running the companion");
}

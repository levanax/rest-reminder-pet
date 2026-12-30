mod config;
mod daily_stats;
mod input_hook;
mod overlay;
mod session_lock;
mod timer;

use config::{load_config, normalize_reminder_scene, save_config, AppConfig};
use daily_stats::{DailyRestStats, SummaryPayload};
use input_hook::start_input_hook;
use overlay::{
    hide_desktop_pet, hide_snow, hide_summary, refresh_snow_layout, refresh_snow_layout_if_changed,
    set_desktop_pet_position, show_desktop_pet, show_settings, show_snow, show_summary,
    snap_desktop_pet, spawn_show_settings,
};
use session_lock::start_session_watch;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, State,
};
use tauri_plugin_autostart::MacosLauncher;
use timer::{HoldReason, Phase, PhaseTransition, TimerState, TimerStatus};

const TRAY_ID: &str = "main";

struct AppState {
    timer: Arc<Mutex<TimerState>>,
    stats: Mutex<DailyRestStats>,
    was_paused_before_reminder: Mutex<bool>,
    tray_pause: Mutex<Option<MenuItem<tauri::Wry>>>,
    tray_resume: Mutex<Option<MenuItem<tauri::Wry>>>,
    tray_icon_paused: Mutex<Option<bool>>,
    /// User enabled desktop pet, but memory guard forced it off until re-enabled.
    desktop_pet_forced_off: Mutex<bool>,
}

fn format_mmss(total_secs: u64) -> String {
    format!("{:02}:{:02}", total_secs / 60, total_secs % 60)
}

fn tray_tooltip(status: &TimerStatus) -> String {
    if status.held {
        return "Rest Reminder · 锁屏/睡眠中，计时已暂停".into();
    }
    match status.phase {
        Phase::Paused => format!(
            "Rest Reminder · 已暂停 · {} 后自动继续 · 剩余 {}",
            format_mmss(status.pause_auto_resume_remaining_secs),
            format_mmss(status.work_remaining_secs)
        ),
        Phase::Observing => format!(
            "Rest Reminder · 休息观察 · 还需 {} 秒",
            status.observation_remaining_secs
        ),
        Phase::Working => format!(
            "Rest Reminder · 计时中 · 剩余 {}",
            format_mmss(status.work_remaining_secs)
        ),
    }
}

fn tray_icon_for(status: &TimerStatus) -> tauri::image::Image<'static> {
    let bytes: &'static [u8] = if status.paused || status.held {
        include_bytes!("../icons/32x32-paused.png")
    } else {
        include_bytes!("../icons/32x32.png")
    };
    tauri::image::Image::from_bytes(bytes).expect("tray icon png")
}

fn current_status(state: &AppState) -> Result<TimerStatus, String> {
    let timer = state.timer.lock().map_err(|e| e.to_string())?;
    Ok(timer.status())
}

fn sync_tray(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Ok(status) = current_status(state.inner()) else {
        return;
    };
    let icon_paused = status.paused || status.held;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tray_tooltip(&status)));
        let should_swap_icon = state
            .tray_icon_paused
            .lock()
            .ok()
            .map(|slot| *slot != Some(icon_paused))
            .unwrap_or(true);
        if should_swap_icon {
            let _ = tray.set_icon(Some(tray_icon_for(&status)));
            if let Ok(mut slot) = state.tray_icon_paused.lock() {
                *slot = Some(icon_paused);
            }
        }
    }
    if let Ok(slot) = state.tray_pause.lock() {
        if let Some(item) = slot.as_ref() {
            let _ = item.set_enabled(status.phase == Phase::Working && !status.held);
        }
    }
    if let Ok(slot) = state.tray_resume.lock() {
        if let Some(item) = slot.as_ref() {
            let _ = item.set_enabled(status.paused);
        }
    }
    let _ = app.emit("timer-status", &status);
}

pub(crate) fn apply_session_hold(app: &AppHandle, reason: HoldReason, active: bool) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let changed = {
        let Ok(mut timer) = state.timer.lock() else {
            return;
        };
        timer.set_hold(reason, active)
    };
    if let Some(held) = changed {
        let _ = app.emit("session-hold", serde_json::json!({ "held": held }));
        sync_tray(app);
    }
}

fn do_pause(app: &AppHandle, state: &AppState) -> Result<(), String> {
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        timer.pause();
    }
    sync_tray(app);
    Ok(())
}

fn do_resume(app: &AppHandle, state: &AppState) -> Result<(), String> {
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        timer.resume();
    }
    sync_tray(app);
    Ok(())
}

fn resolve_reminder_scene(pref: &str) -> String {
    match normalize_reminder_scene(pref).as_str() {
        "snow" => "snow".into(),
        "rainGlass" => "rainGlass".into(),
        "rainStreak" => "rainStreak".into(),
        "blinds" => "blinds".into(),
        "waterFlow" => "waterFlow".into(),
        _ => {
            let n = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0);
            match n % 5 {
                0 => "snow".into(),
                1 => "rainGlass".into(),
                2 => "rainStreak".into(),
                3 => "blinds".into(),
                _ => "waterFlow".into(),
            }
        }
    }
}

fn begin_reminder(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let was_paused = {
        let timer = state.timer.lock().map_err(|e| e.to_string())?;
        timer.phase == Phase::Paused
    };
    *state
        .was_paused_before_reminder
        .lock()
        .map_err(|e| e.to_string())? = was_paused;

    // 允许在已提醒时再次调用（立即提醒）：先回到 Reminding 并重铺景致。
    // 景致成功前不进入 Observing，避免「状态已是观察中但全屏层失败」后永远不再提醒。
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        if timer.phase == Phase::Observing {
            return Ok(());
        }
        *state
            .was_paused_before_reminder
            .lock()
            .map_err(|e| e.to_string())? = timer.phase == Phase::Paused;
        timer.start_reminder();
    }

    let scene = resolve_reminder_scene(&load_config().reminder_scene);
    show_snow(app, &scene)?;
    sync_tray(app);
    Ok(())
}

fn spawn_begin_reminder(app: AppHandle) {
    thread::spawn(move || {
        if let Some(state) = app.try_state::<AppState>() {
            let _ = begin_reminder(&app, state.inner());
        }
    });
}

/// 结束提醒并销毁景致窗口（仅休息成功或托盘「知道了」）。
fn finish_exit(app: &AppHandle, state: &AppState) -> Result<(), String> {
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        if let Some(delay_secs) = timer.claim_incomplete() {
            let mut stats = state.stats.lock().map_err(|e| e.to_string())?;
            stats.record_incomplete(delay_secs);
        }
    }
    let was_paused = *state
        .was_paused_before_reminder
        .lock()
        .map_err(|e| e.to_string())?;
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        timer.dismiss_to_working(was_paused);
    }
    hide_snow(app)?;
    sync_tray(app);
    Ok(())
}

fn complete_rest_success(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let payload = {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        if let Some(secs) = timer.claim_success_delay() {
            let mut stats = state.stats.lock().map_err(|e| e.to_string())?;
            Some(stats.record_success(secs))
        } else {
            None
        }
    };
    finish_exit(app, state)?;
    if let Some(payload) = payload {
        present_summary(app, &payload)?;
    }
    Ok(())
}

fn complete_happy_exit(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let payload = {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        let delay_secs = timer.claim_success_delay();
        drop(timer);
        if let Some(secs) = delay_secs {
            let mut stats = state.stats.lock().map_err(|e| e.to_string())?;
            Some(stats.record_success(secs))
        } else {
            None
        }
    };
    let was_paused = *state
        .was_paused_before_reminder
        .lock()
        .map_err(|e| e.to_string())?;
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        // claim_success_delay already cleared reminder_active
        timer.dismiss_to_working(was_paused);
        let ev = timer.to_event(None);
        emit_pet(app, &ev);
    }
    hide_snow(app)?;
    if let Some(payload) = payload {
        present_summary(app, &payload)?;
    }
    Ok(())
}

fn present_summary(app: &AppHandle, payload: &SummaryPayload) -> Result<(), String> {
    show_summary(app, payload)
}

fn apply_desktop_pet_visibility(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let cfg = load_config();
    let forced = *state
        .desktop_pet_forced_off
        .lock()
        .map_err(|e| e.to_string())?;
    if cfg.desktop_pet_enabled && !forced {
        show_desktop_pet(app)
    } else {
        hide_desktop_pet(app)
    }
}

fn system_memory_percent() -> Option<f32> {
    #[cfg(windows)]
    {
        use windows::Win32::System::SystemInformation::{
            GlobalMemoryStatusEx, MEMORYSTATUSEX,
        };
        unsafe {
            let mut status = MEMORYSTATUSEX {
                dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                ..Default::default()
            };
            if GlobalMemoryStatusEx(&mut status).is_ok() {
                return Some(status.dwMemoryLoad as f32);
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn start_memory_guard(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(5));
        let cfg = load_config();
        if !cfg.desktop_pet_memory_guard || !cfg.desktop_pet_enabled {
            continue;
        }
        let Some(pct) = system_memory_percent() else {
            continue;
        };
        if pct < cfg.desktop_pet_memory_threshold as f32 {
            continue;
        }
        let Some(state) = app.try_state::<AppState>() else {
            continue;
        };
        {
            let Ok(mut forced) = state.desktop_pet_forced_off.lock() else {
                continue;
            };
            if *forced {
                continue;
            }
            *forced = true;
        }
        let _ = hide_desktop_pet(&app);
        let _ = app.emit(
            "desktop-pet-memory-closed",
            serde_json::json!({ "memoryPercent": pct }),
        );
        // Persist disabled so restart also respects forced-off until user re-enables
        let mut next = cfg;
        next.desktop_pet_enabled = false;
        let _ = save_config(&next);
        let _ = app.emit("config-changed", &next);
    });
}

#[tauri::command]
fn get_config(state: State<AppState>) -> Result<AppConfig, String> {
    let timer = state.timer.lock().map_err(|e| e.to_string())?;
    let mut cfg = load_config();
    cfg.work_minutes = timer.work_minutes;
    cfg.observation_seconds = timer.observation_seconds;
    Ok(cfg)
}

#[tauri::command]
fn save_app_config(app: AppHandle, state: State<AppState>, cfg: AppConfig) -> Result<(), String> {
    let mut cfg = cfg;
    cfg.work_minutes = cfg.work_minutes.clamp(1, 180);
    cfg.observation_seconds = cfg.observation_seconds.clamp(10, 120);
    cfg.display_max_px = cfg.display_max_px.clamp(48, 192);
    cfg.desktop_pet_memory_threshold = cfg.desktop_pet_memory_threshold.clamp(50, 99);
    let existing = load_config();
    cfg.snow_seconds = existing.snow_seconds.clamp(30, 600);
    cfg.display_max_px = existing.display_max_px.clamp(48, 192);
    if cfg.reminder_scene.is_empty() {
        cfg.reminder_scene = existing.reminder_scene;
    }
    cfg.reminder_scene = normalize_reminder_scene(&cfg.reminder_scene);
    if cfg.character_pack.is_empty() {
        cfg.character_pack = existing.character_pack;
    }
    if cfg
        .wanxiang
        .endpoint
        .as_ref()
        .map(|s| s.is_empty())
        .unwrap_or(true)
    {
        cfg.wanxiang.endpoint = existing.wanxiang.endpoint;
        if cfg.wanxiang.endpoint.is_none() {
            cfg.wanxiang.endpoint = config::WanxiangConfig::default().endpoint;
        }
    }
    save_config(&cfg)?;
    {
        let mut timer = state.timer.lock().map_err(|e| e.to_string())?;
        timer.apply_config(cfg.work_minutes, cfg.observation_seconds);
    }
    if cfg.desktop_pet_enabled {
        *state
            .desktop_pet_forced_off
            .lock()
            .map_err(|e| e.to_string())? = false;
    }
    let _ = sync_autostart(&app, cfg.autostart);
    apply_desktop_pet_visibility(&app, &state)?;
    let _ = app.emit("config-changed", &cfg);
    sync_tray(&app);
    Ok(())
}

#[tauri::command]
fn pause_timer(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    do_pause(&app, &state)
}

#[tauri::command]
fn resume_timer(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    do_resume(&app, &state)
}

#[tauri::command]
fn get_status(state: State<AppState>) -> Result<TimerStatus, String> {
    current_status(&state)
}

#[tauri::command]
fn dismiss_reminder(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    finish_exit(&app, &state)
}

#[tauri::command]
fn hide_summary_cmd(app: AppHandle) -> Result<(), String> {
    hide_summary(&app)
}

#[tauri::command]
async fn remind_now(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    begin_reminder(&app, &state)
}

#[tauri::command]
fn notify_action_done(
    _app: AppHandle,
    _state: State<AppState>,
    _action: String,
) -> Result<(), String> {
    // Character actions removed; kept for API compatibility
    Ok(())
}

#[tauri::command]
fn get_status(state: State<AppState>) -> Result<TimerStatus, String> {
    let timer = state.timer.lock().map_err(|e| e.to_string())?;
    Ok(timer.status())
}

#[tauri::command]
fn refresh_snow_layout_cmd(app: AppHandle) -> Result<(), String> {
    refresh_snow_layout(&app)
}

#[tauri::command]
fn get_daily_stats(state: State<AppState>) -> Result<DailyRestStats, String> {
    let mut stats = state.stats.lock().map_err(|e| e.to_string())?;
    stats.ensure_today();
    Ok(stats.clone())
}

#[tauri::command]
async fn open_main_ui(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let tab = tab.unwrap_or_else(|| "today".into());
    show_settings(&app, &tab)
}

#[tauri::command]
fn set_pet_position(app: AppHandle, x: i32, y: i32) -> Result<(), String> {
    set_desktop_pet_position(&app, x, y)
}

#[tauri::command]
fn snap_pet(app: AppHandle) -> Result<serde_json::Value, String> {
    snap_desktop_pet(&app)
}

#[tauri::command]
fn get_pet_screen_pos(app: AppHandle) -> Result<serde_json::Value, String> {
    let pet = app
        .get_webview_window("pet")
        .ok_or_else(|| "找不到 pet 窗口".to_string())?;
    let pos = pet.outer_position().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "x": pos.x, "y": pos.y }))
}

fn sync_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())?;
    } else {
        manager.disable().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show_settings_i = MenuItem::with_id(app, "settings", "打开主界面", true, None::<&str>)?;
    let pause_i = MenuItem::with_id(app, "pause", "暂停计时", true, None::<&str>)?;
    let resume_i = MenuItem::with_id(app, "resume", "继续计时", true, None::<&str>)?;
    let remind_i = MenuItem::with_id(app, "remind", "立即提醒", true, None::<&str>)?;
    let dismiss_i = MenuItem::with_id(app, "dismiss", "知道了", true, None::<&str>)?;
    let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show_settings_i,
            &pause_i,
            &resume_i,
            &remind_i,
            &dismiss_i,
            &quit_i,
        ],
    )?;

    if let Ok(mut slot) = app.state::<AppState>().tray_pause.lock() {
        *slot = Some(pause_i.clone());
    }
    if let Ok(mut slot) = app.state::<AppState>().tray_resume.lock() {
        *slot = Some(resume_i.clone());
    }

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Rest Reminder")
        .icon(tray_icon_for(&current_status(app.state::<AppState>().inner()).unwrap_or(TimerStatus {
            phase: Phase::Working,
            paused: false,
            held: false,
            work_elapsed_secs: 0,
            work_remaining_secs: 0,
            observation_remaining_secs: 0,
            pause_auto_resume_remaining_secs: 0,
        })))
        .on_menu_event(|app, event| {
            let state = app.state::<AppState>();
            match event.id.as_ref() {
                "settings" => {
                    spawn_show_settings(app.clone(), "settings".into());
                }
                "pause" => {
                    let _ = do_pause(app, state.inner());
                }
                "resume" => {
                    let _ = do_resume(app, state.inner());
                }
                "remind" => {
                    spawn_begin_reminder(app.clone());
                }
                "dismiss" => {
                    let _ = finish_exit(app, state.inner());
                }
                "quit" => {
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                spawn_show_settings(tray.app_handle().clone(), "today".into());
            }
        })
        .build(app)?;
    let _ = tray;
    sync_tray(app);
    Ok(())
}

fn start_tick_loop(app: AppHandle, state_timer: Arc<Mutex<TimerState>>) {
    thread::spawn(move || {
        let mut display_check_ticks: u8 = 0;
        loop {
            thread::sleep(Duration::from_millis(250));
            let transition = {
                let Ok(mut timer) = state_timer.lock() else {
                    continue;
                };
                timer.tick()
            };
            match transition {
                Some(PhaseTransition::EnterReminding) => {
                    if let Some(state) = app.try_state::<AppState>() {
                        if let Err(err) = begin_reminder(&app, state.inner()) {
                            eprintln!("begin_reminder failed: {err}");
                        }
                    }
                }
                Some(PhaseTransition::EnterRestSuccess) => {
                    if let Some(state) = app.try_state::<AppState>() {
                        let _ = complete_rest_success(&app, state.inner());
                    }
                }
                None => {}
            }

            display_check_ticks = display_check_ticks.wrapping_add(1);
            if display_check_ticks % 4 == 0 {
                let _ = refresh_snow_layout_if_changed(&app);
                sync_tray(&app);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cfg = load_config();
    let timer = Arc::new(Mutex::new(TimerState::new(
        cfg.work_minutes,
        cfg.observation_seconds,
    )));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 二次启动只唤醒已在运行的实例，避免再开一套托盘和计时。
            spawn_show_settings(app.clone(), "today".into());
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .manage(AppState {
            timer: Arc::clone(&timer),
            stats: Mutex::new(DailyRestStats::load()),
            was_paused_before_reminder: Mutex::new(false),
            tray_pause: Mutex::new(None),
            tray_resume: Mutex::new(None),
            tray_icon_paused: Mutex::new(None),
            desktop_pet_forced_off: Mutex::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_app_config,
            pause_timer,
            resume_timer,
            get_status,
            dismiss_reminder,
            hide_summary_cmd,
            remind_now,
            refresh_snow_layout_cmd,
            get_daily_stats,
            open_main_ui,
            set_pet_position,
            snap_pet,
            get_pet_screen_pos
        ])
        .setup(move |app| {
            setup_tray(app.handle())?;

            if let Some(snow) = app.get_webview_window("snow") {
                let _ = snow.set_ignore_cursor_events(true);
            }
            if let Some(summary) = app.get_webview_window("summary") {
                let summary_hide = summary.clone();
                summary.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = summary_hide.hide();
                    }
                });
            }
            // settings: allow destroy on close; recreated by show_settings

            let cfg = load_config();
            let _ = sync_autostart(app.handle(), cfg.autostart);

            start_input_hook(app.handle().clone(), Arc::clone(&timer));
            start_session_watch(app.handle().clone());
            start_tick_loop(app.handle().clone(), Arc::clone(&timer));
            start_memory_guard(app.handle().clone());

            if let Some(state) = app.try_state::<AppState>() {
                let _ = apply_desktop_pet_visibility(app.handle(), state.inner());
            }

            let boot_app = app.handle().clone();
            let demo = std::env::var("REST_REMINDER_DEMO")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
            if demo {
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(800));
                    spawn_begin_reminder(boot_app);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Rest Reminder Pet")
        .run(|_app, event| {
            // 关闭窗口会销毁 WebView；托盘常驻。托盘「退出」带 code，仍正常退出。
            if let RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}

pub mod assets;
pub mod catalog;
pub mod llm;
pub mod settings;
pub mod shortcuts;
pub mod window_math;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;

use settings::{
    load_settings_from_disk, resolve_persisted_position, resolve_settings_path,
    save_settings_to_disk, AppSettings, SettingsPayload,
};
use window_math::{
    clamp_position_to_work_area, compute_walk_step, is_point_in_rects, InteractiveRect,
    PhysicalBounds,
};

const BASE_WINDOW_WIDTH: f64 = 260.0;
const BASE_WINDOW_HEIGHT: f64 = 290.0;
const MIN_WINDOW_WIDTH: f64 = 220.0;
const MIN_WINDOW_HEIGHT: f64 = 330.0;

/// 全局退出标志：置位后立刻中止后台热区轮询并放行窗口关闭销毁
static APP_EXITING: AtomicBool = AtomicBool::new(false);
/// 全局设置窗口创建互斥标志：防止并发重复创建多个设置窗口
static SETTINGS_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);
/// 全局 AI 对话窗口创建互斥标志：防止并发重复创建多个对话窗口
static CHAT_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);

/// RAII 原子标志复位守卫，确保异常返回时也能释放创建锁
struct FlagResetGuard(&'static AtomicBool);

impl Drop for FlagResetGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 自主漫步单步返回结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkStepResult {
    pub moved: bool,
    pub hit_edge: bool,
    pub direction: i32,
}

#[derive(Default)]
struct PetWindowInner {
    rects: Vec<InteractiveRect>,
    passthrough_locked: bool,
    dragging: bool,
    menu_open: bool,
    settings: AppSettings,
}

/// 桌面宠物窗口共享状态
#[derive(Default)]
pub struct PetWindowState {
    inner: Mutex<PetWindowInner>,
}

impl PetWindowState {
    /// 获取当前内存配置的只读快照
    pub fn snapshot_settings(&self) -> AppSettings {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    }
}

/// 托盘勾选菜单项句柄，用于在前端与托盘之间同步状态
struct TrayMenuState {
    always_on_top_item: CheckMenuItem<tauri::Wry>,
    passthrough_item: CheckMenuItem<tauri::Wry>,
    lock_position_item: CheckMenuItem<tauri::Wry>,
    auto_walk_item: CheckMenuItem<tauri::Wry>,
    pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)>,
}

/// 校验并归一化设置窗口目标分区名，非法值一律返回 None
pub fn normalize_settings_section(section: Option<&str>) -> Option<&'static str> {
    match section?.trim() {
        "general" => Some("general"),
        "pets" => Some("pets"),
        "appearance" => Some("appearance"),
        "behavior" => Some("behavior"),
        "shortcuts" => Some("shortcuts"),
        "llm" => Some("llm"),
        "about" => Some("about"),
        _ => None,
    }
}

/// 切换宠物角色时，若当前仍为默认或空人设且未显式修改，则自动切换为新角色官方人设
pub fn resolve_system_prompt_on_pet_change(
    prev_pet_id: &str,
    prev_prompt: &str,
    next_pet_id: &str,
    incoming_prompt: &str,
) -> String {
    if prev_pet_id == next_pet_id {
        return if incoming_prompt.trim().is_empty() {
            catalog::default_system_prompt_for_pet(next_pet_id).to_string()
        } else {
            incoming_prompt.to_string()
        };
    }

    let prev_trimmed = prev_prompt.trim();
    let old_default = catalog::default_system_prompt_for_pet(prev_pet_id).trim();
    let incoming_trimmed = incoming_prompt.trim();
    let prev_was_default = prev_trimmed.is_empty() || prev_trimmed == old_default;
    let prompt_not_customized = incoming_trimmed.is_empty() || incoming_trimmed == prev_trimmed;

    if (prev_was_default && prompt_not_customized) || incoming_trimmed.is_empty() {
        catalog::default_system_prompt_for_pet(next_pet_id).to_string()
    } else {
        incoming_prompt.to_string()
    }
}

/// 仅在开机自启状态变更时同步系统注册表自启项
fn sync_autostart_if_needed(
    app: &AppHandle,
    prev_enabled: bool,
    next_enabled: bool,
) -> Result<(), String> {
    if prev_enabled == next_enabled {
        return Ok(());
    }
    let autolaunch = app.autolaunch();
    if next_enabled {
        autolaunch
            .enable()
            .map_err(|err| format!("启用开机自启失败: {err}"))?;
    } else {
        autolaunch
            .disable()
            .map_err(|err| format!("关闭开机自启失败: {err}"))?;
    }
    Ok(())
}

/// 将主窗口逻辑尺寸同步到当前缩放比例，并夹紧到工作区内
fn apply_main_window_scale(window: &WebviewWindow, scale: f64) {
    let width = (BASE_WINDOW_WIDTH * scale).round().max(MIN_WINDOW_WIDTH);
    let height = (BASE_WINDOW_HEIGHT * scale).round().max(MIN_WINDOW_HEIGHT);
    let _ = window.set_size(Size::Logical(LogicalSize::new(width, height)));
    let _ = clamp_window_position(window.clone());
}

/// 将最新配置应用到内存状态、系统托盘、主窗口并广播给所有界面
fn apply_settings_to_runtime(app: &AppHandle, settings: &AppSettings) {
    let prev_scale = {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let prev_scale = guard.settings.scale;
        guard.settings = settings.clone();
        guard.passthrough_locked = settings.passthrough_locked;
        prev_scale
    };

    if let Some(tray_state) = app.try_state::<TrayMenuState>() {
        let _ = tray_state
            .always_on_top_item
            .set_checked(settings.always_on_top);
        let _ = tray_state
            .passthrough_item
            .set_checked(settings.passthrough_locked);
        let _ = tray_state
            .lock_position_item
            .set_checked(settings.lock_position);
        let _ = tray_state
            .auto_walk_item
            .set_checked(settings.auto_walk_enabled);
        for (id, item) in &tray_state.pet_items {
            let _ = item.set_checked(id == &settings.pet_id);
        }
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        let tooltip = catalog::tray_tooltip_for_pet(&settings.pet_id);
        let _ = tray.set_tooltip(Some(tooltip));
    }

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(settings.always_on_top);
        if (prev_scale - settings.scale).abs() > f64::EPSILON {
            apply_main_window_scale(&window, settings.scale);
        }
    }

    let _ = app.emit("pet:settings-changed", settings);
}

/// 基于当前内存配置更新指定字段、持久化到磁盘并应用到运行期
pub(crate) fn update_settings_and_apply<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<AppSettings, String>
where
    F: FnOnce(&mut AppSettings),
{
    let mut next_settings = {
        let state = app.state::<PetWindowState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    };
    mutator(&mut next_settings);
    let sanitized = next_settings.sanitized();

    save_settings_to_disk(app, &sanitized)?;
    apply_settings_to_runtime(app, &sanitized);
    Ok(sanitized)
}

/// 记录主窗口当前物理位置到配置（在 remember_position 开启时调用）
fn persist_main_window_position(app: &AppHandle, window: &WebviewWindow) {
    let Ok(pos) = window.outer_position() else {
        return;
    };
    let next_settings = {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if !guard.settings.remember_position {
            return;
        }
        if guard.settings.last_x == Some(pos.x) && guard.settings.last_y == Some(pos.y) {
            return;
        }
        guard.settings.last_x = Some(pos.x);
        guard.settings.last_y = Some(pos.y);
        guard.settings.clone()
    };
    let _ = save_settings_to_disk(app, &next_settings);
}

/// 统一安全退出整个应用：停止后台轮询线程、销毁所有窗口并退出进程
fn exit_application(app: &AppHandle) {
    if APP_EXITING.swap(true, Ordering::SeqCst) {
        return;
    }
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
    for window in app.webview_windows().values() {
        let _ = window.destroy();
    }
    app.exit(0);
}

/// 恢复并聚焦已存在的设置窗口，并按需广播分区跳转事件
fn focus_existing_settings_window(
    app: &AppHandle,
    window: &WebviewWindow,
    section: Option<&'static str>,
) -> Result<(), String> {
    let _ = window.unminimize();
    window.show().map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())?;
    if let Some(sec) = section {
        let _ = app.emit("pet:settings-navigate", sec);
    }
    Ok(())
}

/// 创建或聚焦唯一的设置窗口（必须在非主线程调用，防止 Windows WebView2 死锁）
pub(crate) fn create_or_focus_settings_window(
    app: AppHandle,
    section: Option<&'static str>,
) -> Result<(), String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    if let Some(window) = app.get_webview_window("settings") {
        return focus_existing_settings_window(&app, &window, section);
    }

    if SETTINGS_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = FlagResetGuard(&SETTINGS_WINDOW_OPENING);

    // 二次检查，防止并发抢占瞬间已被创建
    if let Some(window) = app.get_webview_window("settings") {
        return focus_existing_settings_window(&app, &window, section);
    }

    let settings_url = match section {
        Some(sec) => format!("index.html?window=settings&section={sec}"),
        None => "index.html?window=settings".to_string(),
    };

    let mut builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(settings_url.into()))
        .title("Desktop Pet 设置")
        .inner_size(780.0, 560.0)
        .min_inner_size(660.0, 480.0)
        .resizable(true)
        .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    let window = builder.build().map_err(|err| err.to_string())?;

    // 点击设置窗口关闭按钮时仅隐藏而非销毁，既消除 WebView2 销毁卡死又能瞬时复用
    let win_for_close = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if !APP_EXITING.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = win_for_close.hide();
            }
        }
    });

    let _ = window.set_focus();
    Ok(())
}

/// 恢复并聚焦已存在的 AI 对话窗口
fn focus_existing_chat_window(window: &WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    window.show().map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())?;
    Ok(())
}

/// 创建或聚焦唯一的 AI 对话窗口（必须在非主线程调用，防止 Windows WebView2 死锁）
pub(crate) fn create_or_focus_chat_window(app: AppHandle) -> Result<(), String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    if let Some(window) = app.get_webview_window("chat") {
        return focus_existing_chat_window(&window);
    }

    if CHAT_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = FlagResetGuard(&CHAT_WINDOW_OPENING);

    // 二次检查，防止并发抢占瞬间已被创建
    if let Some(window) = app.get_webview_window("chat") {
        return focus_existing_chat_window(&window);
    }

    let mut builder =
        WebviewWindowBuilder::new(&app, "chat", WebviewUrl::App("index.html?window=chat".into()))
            .title("Desktop Pet · AI 对话")
            .inner_size(420.0, 580.0)
            .min_inner_size(340.0, 440.0)
            .resizable(true)
            .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    let window = builder.build().map_err(|err| err.to_string())?;

    // 点击关闭按钮时仅隐藏而非销毁，实现瞬时复用且避免 WebView2 销毁阻塞
    let win_for_close = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if !APP_EXITING.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = win_for_close.hide();
            }
        }
    });

    let _ = window.set_focus();
    Ok(())
}

/// 更新前端交互热区（宠物本体、气泡、右键菜单）
#[tauri::command]
fn update_interactive_rects(rects: Vec<InteractiveRect>, state: State<'_, PetWindowState>) {
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.rects = rects;
}

/// 设置拖拽状态，拖拽期间保持光标事件拦截以避免丢手势
#[tauri::command]
fn set_dragging_state(dragging: bool, state: State<'_, PetWindowState>) {
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.dragging = dragging;
}

/// 同步右键菜单打开状态：打开时聚焦主窗口，以便点击窗口外时触发系统失焦自动关闭
#[tauri::command]
fn set_context_menu_open(open: bool, app: AppHandle, state: State<'_, PetWindowState>) {
    {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_open = open;
    }

    if open {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_focus();
        }
    }
}

/// 设置锁定鼠标穿透并同步系统托盘与持久化配置
#[tauri::command]
fn set_passthrough_locked(
    locked: bool,
    app: AppHandle,
    _state: State<'_, PetWindowState>,
) -> Result<(), String> {
    update_settings_and_apply(&app, |s| s.passthrough_locked = locked)?;
    let _ = app.emit("pet:passthrough-changed", locked);
    Ok(())
}

/// 同步窗口置顶状态到窗口、系统托盘与持久化配置
#[tauri::command]
fn set_always_on_top_enabled(
    enabled: bool,
    app: AppHandle,
    _state: State<'_, PetWindowState>,
) -> Result<(), String> {
    update_settings_and_apply(&app, |s| s.always_on_top = enabled)?;
    let _ = app.emit("pet:always-on-top-changed", enabled);
    Ok(())
}

/// 设置是否锁定桌面位置并同步系统托盘与持久化配置
#[tauri::command]
fn set_lock_position(
    locked: bool,
    app: AppHandle,
    _state: State<'_, PetWindowState>,
) -> Result<(), String> {
    update_settings_and_apply(&app, |s| s.lock_position = locked)?;
    Ok(())
}

/// 设置是否开启桌面自主漫步并同步系统托盘与持久化配置
#[tauri::command]
fn set_auto_walk_enabled(
    enabled: bool,
    app: AppHandle,
    _state: State<'_, PetWindowState>,
) -> Result<(), String> {
    update_settings_and_apply(&app, |s| s.auto_walk_enabled = enabled)?;
    Ok(())
}

/// 切换并持久化当前宠物角色
#[tauri::command]
fn set_current_pet(
    pet_id: String,
    app: AppHandle,
    _state: State<'_, PetWindowState>,
) -> Result<AppSettings, String> {
    update_settings_and_apply(&app, |s| {
        let next_pet_id = catalog::resolve_pet_id(&pet_id).to_string();
        if s.pet_id != next_pet_id {
            s.llm.system_prompt = resolve_system_prompt_on_pet_change(
                &s.pet_id,
                &s.llm.system_prompt,
                &next_pet_id,
                &s.llm.system_prompt,
            );
        }
        s.pet_id = next_pet_id;
    })
}

/// 在 Windows 资源管理器中打开配置文件所在目录（若文件已存在则直接选中）
#[tauri::command]
fn open_config_dir(app: AppHandle) -> Result<(), String> {
    let path = resolve_settings_path(&app)?;
    if path.exists() {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|err| format!("打开配置目录失败: {err}"))?;
    } else {
        let dir = path
            .parent()
            .ok_or_else(|| "无法解析配置目录路径".to_string())?;
        fs::create_dir_all(dir).map_err(|err| format!("创建配置目录失败: {err}"))?;
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|err| format!("打开配置目录失败: {err}"))?;
    }
    Ok(())
}

/// 异步打开或聚焦唯一的设置窗口，支持直达指定分区（避免阻塞主线程消息泵）
#[tauri::command]
async fn open_settings_window(section: Option<String>, app: AppHandle) -> Result<(), String> {
    let normalized_section = normalize_settings_section(section.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        create_or_focus_settings_window(app, normalized_section)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// 隐藏设置窗口
#[tauri::command]
fn close_settings_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.hide();
    }
}

/// 异步打开或聚焦唯一的 AI 对话窗口
#[tauri::command]
async fn open_chat_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || create_or_focus_chat_window(app))
        .await
        .map_err(|err| err.to_string())?
}

/// 隐藏 AI 对话窗口
#[tauri::command]
fn close_chat_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("chat") {
        let _ = window.hide();
    }
}

/// 安全退出整个应用
#[tauri::command]
fn exit_app(app: AppHandle) {
    exit_application(&app);
}

/// 获取当前应用设置及元信息
#[tauri::command]
fn get_settings(app: AppHandle, state: State<'_, PetWindowState>) -> SettingsPayload {
    let settings = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    };
    let config_path = resolve_settings_path(&app)
        .map(|path| path.display().to_string())
        .unwrap_or_default();

    SettingsPayload {
        settings,
        app_version: app.package_info().version.to_string(),
        config_path,
    }
}

/// 保存设置到本地配置文件并实时生效
#[tauri::command]
fn save_settings(
    settings: AppSettings,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<AppSettings, String> {
    let (prev_pet_id, prev_system_prompt, prev_auto_start, prev_last_x, prev_last_y) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.pet_id.clone(),
            guard.settings.llm.system_prompt.clone(),
            guard.settings.auto_start,
            guard.settings.last_x,
            guard.settings.last_y,
        )
    };

    let incoming_prompt = settings.llm.system_prompt.clone();
    let mut sanitized = settings.sanitized();
    if prev_pet_id != sanitized.pet_id {
        sanitized.llm.system_prompt = resolve_system_prompt_on_pet_change(
            &prev_pet_id,
            &prev_system_prompt,
            &sanitized.pet_id,
            &incoming_prompt,
        );
    }

    let live_pos = app
        .get_webview_window("main")
        .and_then(|window| window.outer_position().ok())
        .map(|pos| (pos.x, pos.y));
    let (last_x, last_y) = resolve_persisted_position(
        sanitized.remember_position,
        (prev_last_x, prev_last_y),
        (sanitized.last_x, sanitized.last_y),
        live_pos,
    );
    sanitized.last_x = last_x;
    sanitized.last_y = last_y;

    sync_autostart_if_needed(&app, prev_auto_start, sanitized.auto_start)?;
    save_settings_to_disk(&app, &sanitized)?;
    apply_settings_to_runtime(&app, &sanitized);
    shortcuts::sync_shortcuts(&app, &sanitized.shortcuts);
    Ok(sanitized)
}

/// 恢复默认设置并实时同步
#[tauri::command]
fn reset_settings(app: AppHandle, state: State<'_, PetWindowState>) -> Result<AppSettings, String> {
    let prev_auto_start = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.auto_start
    };
    let defaults = AppSettings::default();
    sync_autostart_if_needed(&app, prev_auto_start, defaults.auto_start)?;
    save_settings_to_disk(&app, &defaults)?;
    apply_settings_to_runtime(&app, &defaults);
    shortcuts::sync_shortcuts(&app, &defaults.shortcuts);
    let _ = reset_pet_position(app.clone());
    Ok(defaults)
}

/// 将主窗口位置夹紧到当前显示器工作区内部
#[tauri::command]
fn clamp_window_position(window: WebviewWindow) -> Result<(), String> {
    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    let pos = window.outer_position().map_err(|err| err.to_string())?;
    let size = window.outer_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();

    let (clamped_x, clamped_y) = clamp_position_to_work_area(
        PhysicalBounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
    );

    if clamped_x != pos.x || clamped_y != pos.y {
        window
            .set_position(Position::Physical(PhysicalPosition::new(
                clamped_x, clamped_y,
            )))
            .map_err(|err| err.to_string())?;
    }

    Ok(())
}

/// 保存主宠物窗口当前坐标
#[tauri::command]
fn save_current_pet_position(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        persist_main_window_position(&app, &window);
    }
    Ok(())
}

/// 执行桌面自主漫步单步移动并处理工作区左右边界反弹
#[tauri::command]
fn step_pet_walk(
    direction: i32,
    step_logical_px: f64,
    app: AppHandle,
) -> Result<WalkStepResult, String> {
    let dir = if direction < 0 { -1 } else { 1 };
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    }

    let Some(window) = app.get_webview_window("main") else {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    };

    if !window.is_visible().unwrap_or(false) {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    }

    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    };

    let pos = window.outer_position().map_err(|err| err.to_string())?;
    let size = window.outer_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
    let step_px = (step_logical_px.clamp(0.5, 40.0) * safe_scale)
        .round()
        .clamp(1.0, 200.0) as i32;

    let (next_x, next_y, hit_edge) = compute_walk_step(
        PhysicalBounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
        dir,
        step_px,
    );

    let moved = next_x != pos.x || next_y != pos.y;
    if moved {
        window
            .set_position(Position::Physical(PhysicalPosition::new(next_x, next_y)))
            .map_err(|err| err.to_string())?;
    }

    Ok(WalkStepResult {
        moved,
        hit_edge,
        direction: if hit_edge { -dir } else { dir },
    })
}

/// 将主宠物窗口重置到当前显示器工作区右下角安全位置
#[tauri::command]
fn reset_pet_position(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };

    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    let size = window.outer_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let margin = i64::from((24.0 * if scale > 0.0 { scale } else { 1.0 }).round() as i32);

    let raw_x = i64::from(area.position.x) + i64::from(area.size.width)
        - i64::from(size.width)
        - margin;
    let raw_y = i64::from(area.position.y) + i64::from(area.size.height)
        - i64::from(size.height)
        - margin;

    let (target_x, target_y) = clamp_position_to_work_area(
        PhysicalBounds {
            x: i32::try_from(raw_x).unwrap_or(area.position.x),
            y: i32::try_from(raw_y).unwrap_or(area.position.y),
            width: size.width,
            height: size.height,
        },
        PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
    );

    window
        .set_position(Position::Physical(PhysicalPosition::new(
            target_x, target_y,
        )))
        .map_err(|err| err.to_string())?;

    persist_main_window_position(&app, &window);
    Ok(())
}

/// 切换主窗口显示或隐藏，并返回切换后的可见状态
pub(crate) fn toggle_main_window_visibility(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let next_visible = if window.is_visible().unwrap_or(true) {
        let _ = window.hide();
        false
    } else {
        let _ = window.show();
        let _ = window.set_focus();
        true
    };
    let _ = app.emit("pet:visibility-changed", next_visible);
    next_visible
}

/// 供设置窗口切换主宠物显示/隐藏
#[tauri::command]
fn toggle_pet_visibility(app: AppHandle) -> Result<bool, String> {
    Ok(toggle_main_window_visibility(&app))
}

/// 查询主宠物当前是否可见
#[tauri::command]
fn get_pet_visibility(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

/// 启动后台鼠标热区轮询，解决 Windows WebView2 开启穿透后无法收到 mouseenter 的问题
fn start_cursor_hit_test_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_ignored: Option<bool> = None;

        loop {
            std::thread::sleep(Duration::from_millis(60));

            if APP_EXITING.load(Ordering::SeqCst) {
                break;
            }
            if SETTINGS_WINDOW_OPENING.load(Ordering::SeqCst)
                || CHAT_WINDOW_OPENING.load(Ordering::SeqCst)
            {
                continue;
            }

            let Some(window) = app.get_webview_window("main") else {
                break;
            };

            if !window.is_visible().unwrap_or(false) {
                continue;
            }

            let (rects, passthrough_locked, dragging) = {
                let state = app.state::<PetWindowState>();
                let guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                (guard.rects.clone(), guard.passthrough_locked, guard.dragging)
            };

            let should_ignore = if dragging {
                false
            } else if passthrough_locked {
                true
            } else if rects.is_empty() {
                // 启动初期尚未收到前端上报热区时，先保持可交互
                false
            } else if let (Ok(cursor), Ok(win_pos), Ok(scale)) = (
                window.cursor_position(),
                window.inner_position(),
                window.scale_factor(),
            ) {
                let safe_scale = if scale > 0.0 { scale } else { 1.0 };
                let local_x = (cursor.x - f64::from(win_pos.x)) / safe_scale;
                let local_y = (cursor.y - f64::from(win_pos.y)) / safe_scale;
                !is_point_in_rects(local_x, local_y, &rects)
            } else {
                false
            };

            if last_ignored != Some(should_ignore)
                && window.set_ignore_cursor_events(should_ignore).is_ok()
            {
                last_ignored = Some(should_ignore);
            }
        }
    });
}

/// 托盘切换宠物角色并持久化
fn handle_tray_switch_pet(app_handle: &AppHandle, pet_id: &str) {
    let resolved_id = catalog::resolve_pet_id(pet_id);
    let _ = update_settings_and_apply(app_handle, |s| {
        if s.pet_id != resolved_id {
            s.llm.system_prompt = resolve_system_prompt_on_pet_change(
                &s.pet_id,
                &s.llm.system_prompt,
                resolved_id,
                &s.llm.system_prompt,
            );
        }
        s.pet_id = resolved_id.to_string();
    });
    let _ = app_handle.emit("pet:switch", resolved_id);
}

/// 初始化系统托盘与托盘右键菜单
fn setup_tray(app: &tauri::App, initial_settings: &AppSettings) -> tauri::Result<()> {
    let toggle_visibility =
        MenuItem::with_id(app, "toggle_visibility", "显示 / 隐藏宠物", true, None::<&str>)?;
    let always_on_top_item = CheckMenuItemBuilder::with_id("toggle_always_on_top", "窗口置顶")
        .checked(initial_settings.always_on_top)
        .build(app)?;
    let passthrough_item = CheckMenuItemBuilder::with_id("toggle_passthrough", "锁定鼠标穿透")
        .checked(initial_settings.passthrough_locked)
        .build(app)?;
    let lock_position_item = CheckMenuItemBuilder::with_id("toggle_lock_position", "锁定桌面位置")
        .checked(initial_settings.lock_position)
        .build(app)?;
    let auto_walk_item = CheckMenuItemBuilder::with_id("toggle_auto_walk", "桌面自主漫步")
        .checked(initial_settings.auto_walk_enabled)
        .build(app)?;

    let mut pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)> = Vec::new();
    let mut switch_pet_submenu_builder = SubmenuBuilder::new(app, "切换宠物");

    for (category, pets) in catalog::pets_grouped_by_category() {
        if pets.is_empty() {
            continue;
        }
        let mut category_submenu_builder = SubmenuBuilder::new(app, &category.name);
        for pet in pets {
            let item = CheckMenuItemBuilder::with_id(format!("switch_pet:{}", pet.id), &pet.name)
                .checked(initial_settings.pet_id == pet.id)
                .build(app)?;
            category_submenu_builder = category_submenu_builder.item(&item);
            pet_items.push((pet.id.clone(), item));
        }
        let category_submenu = category_submenu_builder.build()?;
        switch_pet_submenu_builder = switch_pet_submenu_builder.item(&category_submenu);
    }

    let switch_pet_separator = PredefinedMenuItem::separator(app)?;
    let open_pet_library =
        MenuItem::with_id(app, "open_pet_library", "打开角色库...", true, None::<&str>)?;
    let switch_pet_submenu = switch_pet_submenu_builder
        .item(&switch_pet_separator)
        .item(&open_pet_library)
        .build()?;

    let reset_position =
        MenuItem::with_id(app, "reset_position", "重置位置到右下角", true, None::<&str>)?;
    let open_chat = MenuItem::with_id(app, "open_chat", "AI 对话...", true, None::<&str>)?;
    let open_settings = MenuItem::with_id(app, "open_settings", "设置...", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let separator_top = PredefinedMenuItem::separator(app)?;
    let separator_bottom = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_visibility,
            &always_on_top_item,
            &passthrough_item,
            &lock_position_item,
            &auto_walk_item,
            &separator_top,
            &switch_pet_submenu,
            &reset_position,
            &open_chat,
            &open_settings,
            &separator_bottom,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        always_on_top_item: always_on_top_item.clone(),
        passthrough_item: passthrough_item.clone(),
        lock_position_item: lock_position_item.clone(),
        auto_walk_item: auto_walk_item.clone(),
        pet_items,
    });

    let initial_tooltip = catalog::tray_tooltip_for_pet(&initial_settings.pet_id);
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| {
            let id = event.id().as_ref();
            match id {
                "toggle_visibility" => {
                    toggle_main_window_visibility(app_handle);
                }
                "toggle_always_on_top" => {
                    let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                    let _ =
                        update_settings_and_apply(app_handle, |s| s.always_on_top = next_checked);
                    let _ = app_handle.emit("pet:always-on-top-changed", next_checked);
                }
                "toggle_passthrough" => {
                    let next_checked = passthrough_item.is_checked().unwrap_or(false);
                    let _ = update_settings_and_apply(app_handle, |s| {
                        s.passthrough_locked = next_checked;
                    });
                    let _ = app_handle.emit("pet:passthrough-changed", next_checked);
                }
                "toggle_lock_position" => {
                    let next_checked = lock_position_item.is_checked().unwrap_or(false);
                    let _ =
                        update_settings_and_apply(app_handle, |s| s.lock_position = next_checked);
                }
                "toggle_auto_walk" => {
                    let next_checked = auto_walk_item.is_checked().unwrap_or(true);
                    let _ = update_settings_and_apply(app_handle, |s| {
                        s.auto_walk_enabled = next_checked;
                    });
                }
                "open_pet_library" => {
                    // 在异步工作线程打开设置窗口并直达「角色库」，避免阻塞托盘事件回调
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, Some("pets"));
                    });
                }
                "reset_position" => {
                    let _ = reset_pet_position(app_handle.clone());
                }
                "open_chat" => {
                    // 在异步工作线程创建 AI 对话窗口，避免在托盘菜单事件回调内同步建窗造成死锁
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_chat_window(app_clone);
                    });
                }
                "open_settings" => {
                    // 在异步工作线程创建设置窗口，避免在托盘菜单事件回调内同步建窗造成死锁
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, None);
                    });
                }
                "quit" => {
                    exit_application(app_handle);
                }
                _ => {
                    if let Some(pet_id) = id.strip_prefix("switch_pet:") {
                        handle_tray_switch_pet(app_handle, pet_id);
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window_visibility(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder.build(app)?;
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(initial_tooltip));
    }
    Ok(())
}

/// Tauri 应用入口
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("petasset", |ctx, request| {
            assets::handle_petasset_protocol(ctx.app_handle(), request)
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    shortcuts::handle_shortcut_triggered(app, shortcut, event.state());
                })
                .build(),
        )
        .manage(PetWindowState::default())
        .manage(llm::LlmChatState::default())
        .manage(shortcuts::ShortcutRuntimeState::default())
        .setup(|app| {
            catalog::init_catalog_from_app(app.handle());

            let mut initial_settings = load_settings_from_disk(app.handle());
            if let Ok(autostart_enabled) = app.autolaunch().is_enabled() {
                initial_settings.auto_start = autostart_enabled;
            }

            {
                let state = app.state::<PetWindowState>();
                let mut guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.settings = initial_settings.clone();
                guard.passthrough_locked = initial_settings.passthrough_locked;
            }

            setup_tray(app, &initial_settings)?;
            shortcuts::sync_shortcuts(app.handle(), &initial_settings.shortcuts);

            if let Some(window) = app.get_webview_window("main") {
                let app_for_main_events = app.handle().clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::CloseRequested { .. } => {
                        if !APP_EXITING.load(Ordering::SeqCst) {
                            exit_application(&app_for_main_events);
                        }
                    }
                    tauri::WindowEvent::Focused(false) => {
                        let should_emit = {
                            let state = app_for_main_events.state::<PetWindowState>();
                            let mut guard = match state.inner.lock() {
                                Ok(guard) => guard,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            let was_open = guard.menu_open;
                            guard.menu_open = false;
                            was_open
                        };
                        if should_emit {
                            let _ = app_for_main_events.emit("pet:window-blurred", ());
                        }
                    }
                    _ => {}
                });

                let _ = window.set_always_on_top(initial_settings.always_on_top);
                apply_main_window_scale(&window, initial_settings.scale);

                let restored = if initial_settings.remember_position {
                    if let (Some(x), Some(y)) = (initial_settings.last_x, initial_settings.last_y) {
                        let _ =
                            window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
                        let _ = clamp_window_position(window.clone());
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };

                if !restored {
                    let _ = reset_pet_position(app.handle().clone());
                }

                if initial_settings.start_minimized {
                    let _ = window.hide();
                }
            }

            start_cursor_hit_test_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_interactive_rects,
            set_dragging_state,
            set_context_menu_open,
            set_passthrough_locked,
            set_always_on_top_enabled,
            set_lock_position,
            set_auto_walk_enabled,
            set_current_pet,
            open_config_dir,
            open_settings_window,
            close_settings_window,
            open_chat_window,
            close_chat_window,
            llm::send_llm_chat,
            llm::cancel_llm_chat,
            llm::test_llm_connection,
            shortcuts::get_shortcut_statuses,
            shortcuts::set_shortcuts_paused,
            exit_app,
            get_settings,
            save_settings,
            reset_settings,
            clamp_window_position,
            save_current_pet_position,
            step_pet_walk,
            reset_pet_position,
            toggle_pet_visibility,
            get_pet_visibility
        ])
        .run(tauri::generate_context!())
        .expect("运行 Desktop Pet 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::{normalize_settings_section, resolve_system_prompt_on_pet_change};
    use crate::catalog;

    #[test]
    fn normalize_settings_section_accepts_known_sections_and_rejects_invalid() {
        assert_eq!(normalize_settings_section(Some("general")), Some("general"));
        assert_eq!(normalize_settings_section(Some("pets")), Some("pets"));
        assert_eq!(
            normalize_settings_section(Some("appearance")),
            Some("appearance")
        );
        assert_eq!(
            normalize_settings_section(Some("behavior")),
            Some("behavior")
        );
        assert_eq!(
            normalize_settings_section(Some("shortcuts")),
            Some("shortcuts")
        );
        assert_eq!(normalize_settings_section(Some("llm")), Some("llm"));
        assert_eq!(normalize_settings_section(Some("about")), Some("about"));
        assert_eq!(normalize_settings_section(Some(" pets ")), Some("pets"));

        assert_eq!(normalize_settings_section(None), None);
        assert_eq!(normalize_settings_section(Some("")), None);
        assert_eq!(normalize_settings_section(Some("unknown")), None);
        assert_eq!(normalize_settings_section(Some("PETS")), None);
    }

    #[test]
    fn resolve_system_prompt_on_pet_change_preserves_custom_and_updates_default() {
        let hutao_default = catalog::default_system_prompt_for_pet("hutao");
        let odette_default = catalog::default_system_prompt_for_pet("odette");

        // 切换前为旧角色官方人设且未同时修改，自动更新为新角色官方人设
        assert_eq!(
            resolve_system_prompt_on_pet_change("hutao", hutao_default, "odette", hutao_default),
            odette_default
        );

        // 切换前为空白人设且未同时修改，自动更新为新角色官方人设
        assert_eq!(
            resolve_system_prompt_on_pet_change("hutao", "  ", "odette", ""),
            odette_default
        );

        // 切换时同时传入自定义人设，保留新自定义人设
        assert_eq!(
            resolve_system_prompt_on_pet_change("hutao", hutao_default, "odette", "自定义人设"),
            "自定义人设"
        );

        // 切换前已有自定义人设且未修改，保留原有自定义人设
        assert_eq!(
            resolve_system_prompt_on_pet_change("hutao", "专属设定", "odette", "专属设定"),
            "专属设定"
        );
    }
}

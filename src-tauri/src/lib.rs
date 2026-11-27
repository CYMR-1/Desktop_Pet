use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;

const BASE_WINDOW_WIDTH: f64 = 260.0;
const BASE_WINDOW_HEIGHT: f64 = 290.0;
const SETTINGS_FILE_NAME: &str = "settings.json";

/// 全局退出标志：置位后立刻中止后台热区轮询并放行窗口关闭销毁
static APP_EXITING: AtomicBool = AtomicBool::new(false);
/// 全局设置窗口创建互斥标志：防止并发重复创建多个设置窗口
static SETTINGS_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);

/// RAII 原子标志复位守卫，确保异常返回时也能释放创建锁
struct FlagResetGuard(&'static AtomicBool);

impl Drop for FlagResetGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 前端上报的可交互矩形区域（窗口内逻辑像素坐标）
#[derive(Debug, Clone, Deserialize)]
pub struct InteractiveRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// 物理像素矩形边界，用于多屏工作区安全夹紧计算
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 自主漫步单步返回结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkStepResult {
    pub moved: bool,
    pub hit_edge: bool,
    pub direction: i32,
}

/// 预留的大模型对话配置（仅保存在本机用户配置目录）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    pub system_prompt: String,
}

/// 桌面宠物持久化应用配置
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub schema_version: u32,
    pub pet_id: String,
    pub scale: f64,
    pub opacity: f64,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub show_speech_bubble: bool,
    pub idle_sleep_seconds: u32,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub remember_position: bool,
    pub last_x: Option<i32>,
    pub last_y: Option<i32>,
    pub lock_position: bool,
    pub flip_horizontal: bool,
    pub auto_walk_enabled: bool,
    pub walk_speed: String,
    pub bubble_duration_seconds: u32,
    pub enable_angry_reaction: bool,
    pub llm: LlmSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            pet_id: "hutao".to_string(),
            scale: 1.0,
            opacity: 1.0,
            always_on_top: true,
            passthrough_locked: false,
            show_speech_bubble: true,
            idle_sleep_seconds: 45,
            auto_start: false,
            start_minimized: false,
            remember_position: true,
            last_x: None,
            last_y: None,
            lock_position: false,
            flip_horizontal: false,
            auto_walk_enabled: true,
            walk_speed: "normal".to_string(),
            bubble_duration_seconds: 3,
            enable_angry_reaction: true,
            llm: LlmSettings::default(),
        }
    }
}

impl AppSettings {
    /// 对外部传入或磁盘读取的配置执行合法性归一化，防止越界参数破坏窗口行为
    pub fn sanitized(mut self) -> Self {
        if self.schema_version == 0 {
            self.schema_version = 1;
        }
        if self.pet_id != "hutao" && self.pet_id != "odette" {
            self.pet_id = "hutao".to_string();
        }
        if !self.scale.is_finite() {
            self.scale = 1.0;
        } else {
            self.scale = (self.scale.clamp(0.7, 1.3) * 100.0).round() / 100.0;
        }
        if !self.opacity.is_finite() {
            self.opacity = 1.0;
        } else {
            self.opacity = (self.opacity.clamp(0.4, 1.0) * 100.0).round() / 100.0;
        }
        self.idle_sleep_seconds = self.idle_sleep_seconds.min(600);
        if self.walk_speed != "slow" && self.walk_speed != "normal" && self.walk_speed != "fast" {
            self.walk_speed = "normal".to_string();
        }
        self.bubble_duration_seconds = self.bubble_duration_seconds.clamp(1, 10);
        self.llm.base_url = self.llm.base_url.trim().to_string();
        self.llm.model = self.llm.model.trim().to_string();
        self
    }
}

/// 返回给设置界面的配置载荷与元信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub settings: AppSettings,
    pub app_version: String,
    pub config_path: String,
}

#[derive(Default)]
struct PetWindowInner {
    rects: Vec<InteractiveRect>,
    passthrough_locked: bool,
    dragging: bool,
    settings: AppSettings,
}

/// 桌面宠物窗口共享状态
#[derive(Default)]
pub struct PetWindowState {
    inner: Mutex<PetWindowInner>,
}

/// 托盘勾选菜单项句柄，用于在前端与托盘之间同步状态
struct TrayMenuState {
    always_on_top_item: CheckMenuItem<tauri::Wry>,
    passthrough_item: CheckMenuItem<tauri::Wry>,
    lock_position_item: CheckMenuItem<tauri::Wry>,
    auto_walk_item: CheckMenuItem<tauri::Wry>,
    switch_hutao_item: CheckMenuItem<tauri::Wry>,
    switch_odette_item: CheckMenuItem<tauri::Wry>,
}

/// 判断给定窗口逻辑坐标是否落在任意交互热区内
pub fn is_point_in_rects(x: f64, y: f64, rects: &[InteractiveRect]) -> bool {
    rects.iter().any(|rect| {
        rect.width > 0.0
            && rect.height > 0.0
            && x >= rect.x
            && x <= rect.x + rect.width
            && y >= rect.y
            && y <= rect.y + rect.height
    })
}

/// 将窗口物理坐标约束在显示器工作区范围内，防止宠物移出屏幕
pub fn clamp_position_to_work_area(
    window_bounds: PhysicalBounds,
    work_area: PhysicalBounds,
) -> (i32, i32) {
    let min_x = i64::from(work_area.x);
    let min_y = i64::from(work_area.y);
    let max_x = min_x + i64::from(work_area.width) - i64::from(window_bounds.width);
    let max_y = min_y + i64::from(work_area.height) - i64::from(window_bounds.height);

    let clamped_x = if max_x < min_x {
        min_x
    } else {
        i64::from(window_bounds.x).clamp(min_x, max_x)
    };
    let clamped_y = if max_y < min_y {
        min_y
    } else {
        i64::from(window_bounds.y).clamp(min_y, max_y)
    };

    (
        i32::try_from(clamped_x).unwrap_or(work_area.x),
        i32::try_from(clamped_y).unwrap_or(work_area.y),
    )
}

/// 计算桌面自主漫步单步坐标及是否触及工作区左右边缘
pub fn compute_walk_step(
    window_bounds: PhysicalBounds,
    work_area: PhysicalBounds,
    direction: i32,
    step_px: i32,
) -> (i32, i32, bool) {
    let step = step_px.max(1);
    let dir = if direction < 0 { -1 } else { 1 };
    let min_x = i64::from(work_area.x);
    let max_x = min_x + i64::from(work_area.width) - i64::from(window_bounds.width);

    if max_x <= min_x {
        let (_, clamped_y) = clamp_position_to_work_area(window_bounds, work_area);
        return (work_area.x, clamped_y, true);
    }

    let desired_x = i64::from(window_bounds.x) + i64::from(dir * step);
    let hit_edge = (dir < 0 && desired_x <= min_x) || (dir > 0 && desired_x >= max_x);
    let clamped_x = desired_x.clamp(min_x, max_x);
    let (_, clamped_y) = clamp_position_to_work_area(window_bounds, work_area);

    (
        i32::try_from(clamped_x).unwrap_or(window_bounds.x),
        clamped_y,
        hit_edge,
    )
}

/// 计算保存配置时应持久化的窗口坐标，防止设置窗口旧快照覆盖最新桌面位置
pub fn resolve_persisted_position(
    remember_position: bool,
    prev_pos: (Option<i32>, Option<i32>),
    incoming_pos: (Option<i32>, Option<i32>),
    live_pos: Option<(i32, i32)>,
) -> (Option<i32>, Option<i32>) {
    if !remember_position {
        return (None, None);
    }
    if let (Some(x), Some(y)) = prev_pos {
        return (Some(x), Some(y));
    }
    if let Some((x, y)) = live_pos {
        return (Some(x), Some(y));
    }
    incoming_pos
}

/// 根据当前宠物角色返回系统托盘悬浮提示文本
fn tray_tooltip_for_pet(pet_id: &str) -> &'static str {
    match pet_id {
        "odette" => "Desktop Pet · 奥黛塔",
        _ => "Desktop Pet · 胡桃",
    }
}

/// 解析本机配置文件路径（位于系统用户配置目录，不进入工程目录）
fn resolve_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| err.to_string())?;
    Ok(config_dir.join(SETTINGS_FILE_NAME))
}

/// 从磁盘读取配置，不存在或损坏时安全回退默认配置
fn load_settings_from_disk(app: &AppHandle) -> AppSettings {
    let Ok(path) = resolve_settings_path(app) else {
        return AppSettings::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&raw)
        .map(AppSettings::sanitized)
        .unwrap_or_default()
}

/// 将配置持久化写入用户配置目录
fn save_settings_to_disk(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = resolve_settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let serialized = serde_json::to_string_pretty(settings).map_err(|err| err.to_string())?;
    fs::write(path, serialized).map_err(|err| err.to_string())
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
    let width = (BASE_WINDOW_WIDTH * scale).round().max(220.0);
    let height = (BASE_WINDOW_HEIGHT * scale).round().max(250.0);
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
        let _ = tray_state
            .switch_hutao_item
            .set_checked(settings.pet_id == "hutao");
        let _ = tray_state
            .switch_odette_item
            .set_checked(settings.pet_id == "odette");
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(tray_tooltip_for_pet(&settings.pet_id)));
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
fn update_settings_and_apply<F>(app: &AppHandle, mutator: F) -> Result<AppSettings, String>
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

/// 创建或聚焦唯一的设置窗口（必须在非主线程调用，防止 Windows WebView2 死锁）
fn create_or_focus_settings_window(app: AppHandle) -> Result<(), String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.unminimize();
        window.show().map_err(|err| err.to_string())?;
        window.set_focus().map_err(|err| err.to_string())?;
        return Ok(());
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
        let _ = window.unminimize();
        window.show().map_err(|err| err.to_string())?;
        window.set_focus().map_err(|err| err.to_string())?;
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(
        &app,
        "settings",
        WebviewUrl::App("index.html?window=settings".into()),
    )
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
    update_settings_and_apply(&app, |s| s.pet_id = pet_id)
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

/// 异步打开或聚焦唯一的设置窗口（避免阻塞主线程消息泵）
#[tauri::command]
async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || create_or_focus_settings_window(app))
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
    let (prev_auto_start, prev_last_x, prev_last_y) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.auto_start,
            guard.settings.last_x,
            guard.settings.last_y,
        )
    };

    let mut sanitized = settings.sanitized();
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
fn toggle_main_window_visibility(app: &AppHandle) -> bool {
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
            if SETTINGS_WINDOW_OPENING.load(Ordering::SeqCst) {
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
    let _ = update_settings_and_apply(app_handle, |s| s.pet_id = pet_id.to_string());
    let _ = app_handle.emit("pet:switch", pet_id);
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

    let switch_hutao_item = CheckMenuItemBuilder::with_id("switch_hutao", "胡桃")
        .checked(initial_settings.pet_id == "hutao")
        .build(app)?;
    let switch_odette_item = CheckMenuItemBuilder::with_id("switch_odette", "奥黛塔")
        .checked(initial_settings.pet_id == "odette")
        .build(app)?;
    let switch_pet_submenu = SubmenuBuilder::new(app, "切换宠物")
        .item(&switch_hutao_item)
        .item(&switch_odette_item)
        .build()?;

    let reset_position =
        MenuItem::with_id(app, "reset_position", "重置位置到右下角", true, None::<&str>)?;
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
        switch_hutao_item: switch_hutao_item.clone(),
        switch_odette_item: switch_odette_item.clone(),
    });

    let initial_tooltip = tray_tooltip_for_pet(&initial_settings.pet_id);
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "toggle_visibility" => {
                toggle_main_window_visibility(app_handle);
            }
            "toggle_always_on_top" => {
                let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                let _ = update_settings_and_apply(app_handle, |s| s.always_on_top = next_checked);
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
                let _ = update_settings_and_apply(app_handle, |s| s.lock_position = next_checked);
            }
            "toggle_auto_walk" => {
                let next_checked = auto_walk_item.is_checked().unwrap_or(true);
                let _ = update_settings_and_apply(app_handle, |s| {
                    s.auto_walk_enabled = next_checked;
                });
            }
            "switch_hutao" => {
                handle_tray_switch_pet(app_handle, "hutao");
            }
            "switch_odette" => {
                handle_tray_switch_pet(app_handle, "odette");
            }
            "reset_position" => {
                let _ = reset_pet_position(app_handle.clone());
            }
            "open_settings" => {
                // 在异步工作线程创建设置窗口，避免在托盘菜单事件回调内同步建窗造成死锁
                let app_clone = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = create_or_focus_settings_window(app_clone);
                });
            }
            "quit" => {
                exit_application(app_handle);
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
        .manage(PetWindowState::default())
        .setup(|app| {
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

            if let Some(window) = app.get_webview_window("main") {
                let app_for_main_close = app.handle().clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { .. } = event {
                        if !APP_EXITING.load(Ordering::SeqCst) {
                            exit_application(&app_for_main_close);
                        }
                    }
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
            set_passthrough_locked,
            set_always_on_top_enabled,
            set_lock_position,
            set_auto_walk_enabled,
            set_current_pet,
            open_config_dir,
            open_settings_window,
            close_settings_window,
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
    use super::{
        clamp_position_to_work_area, compute_walk_step, is_point_in_rects,
        resolve_persisted_position, tray_tooltip_for_pet, AppSettings, InteractiveRect,
        LlmSettings, PhysicalBounds,
    };

    #[test]
    fn point_inside_interactive_rect_is_detected() {
        let rects = vec![
            InteractiveRect {
                x: 40.0,
                y: 60.0,
                width: 120.0,
                height: 140.0,
            },
            InteractiveRect {
                x: 10.0,
                y: 10.0,
                width: 80.0,
                height: 30.0,
            },
        ];

        assert!(is_point_in_rects(100.0, 120.0, &rects));
        assert!(is_point_in_rects(40.0, 60.0, &rects));
        assert!(is_point_in_rects(90.0, 40.0, &rects));
        assert!(!is_point_in_rects(39.9, 120.0, &rects));
        assert!(!is_point_in_rects(170.0, 120.0, &rects));
    }

    #[test]
    fn zero_sized_rect_never_matches() {
        let rects = vec![InteractiveRect {
            x: 10.0,
            y: 10.0,
            width: 0.0,
            height: 50.0,
        }];
        assert!(!is_point_in_rects(10.0, 20.0, &rects));
    }

    #[test]
    fn clamp_keeps_window_inside_primary_and_negative_secondary_monitor() {
        let area = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: -2100,
                    y: -50,
                    width: 260,
                    height: 290,
                },
                area,
            ),
            (-1920, 0)
        );

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: 100,
                    y: 900,
                    width: 260,
                    height: 290,
                },
                area,
            ),
            (-260, 750)
        );
    }

    #[test]
    fn clamp_handles_window_larger_than_work_area() {
        let area = PhysicalBounds {
            x: 100,
            y: 50,
            width: 200,
            height: 200,
        };

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: 20,
                    y: 300,
                    width: 400,
                    height: 400,
                },
                area,
            ),
            (100, 50)
        );
    }

    #[test]
    fn walk_step_moves_and_bounces_at_work_area_edges() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1000,
            height: 800,
        };

        // 正常向右走 5px
        assert_eq!(
            compute_walk_step(
                PhysicalBounds {
                    x: 200,
                    y: 400,
                    width: 260,
                    height: 290,
                },
                area,
                1,
                5,
            ),
            (205, 400, false)
        );

        // 触及右边界 (1000 - 260 = 740)
        assert_eq!(
            compute_walk_step(
                PhysicalBounds {
                    x: 738,
                    y: 400,
                    width: 260,
                    height: 290,
                },
                area,
                1,
                5,
            ),
            (740, 400, true)
        );

        // 触及左边界 (0)
        assert_eq!(
            compute_walk_step(
                PhysicalBounds {
                    x: 2,
                    y: 400,
                    width: 260,
                    height: 290,
                },
                area,
                -1,
                5,
            ),
            (0, 400, true)
        );
    }

    #[test]
    fn settings_sanitized_clamps_out_of_range_values_and_falls_back_pet_id() {
        let raw = AppSettings {
            schema_version: 0,
            pet_id: "unknown".to_string(),
            scale: 2.5,
            opacity: 0.1,
            always_on_top: false,
            passthrough_locked: true,
            show_speech_bubble: false,
            idle_sleep_seconds: 9999,
            auto_start: true,
            start_minimized: true,
            remember_position: false,
            last_x: Some(100),
            last_y: Some(200),
            lock_position: true,
            flip_horizontal: true,
            auto_walk_enabled: false,
            walk_speed: "turbo".to_string(),
            bubble_duration_seconds: 99,
            enable_angry_reaction: false,
            llm: LlmSettings {
                enabled: true,
                base_url: "  https://api.example.com/v1  ".to_string(),
                model: "  gpt-4o-mini  ".to_string(),
                api_key: "sk-test".to_string(),
                system_prompt: "保持俏皮".to_string(),
            },
        };

        let sanitized = raw.sanitized();
        assert_eq!(sanitized.schema_version, 1);
        assert_eq!(sanitized.pet_id, "hutao");
        assert!((sanitized.scale - 1.3).abs() < f64::EPSILON);
        assert!((sanitized.opacity - 0.4).abs() < f64::EPSILON);
        assert_eq!(sanitized.idle_sleep_seconds, 600);
        assert_eq!(sanitized.walk_speed, "normal");
        assert_eq!(sanitized.bubble_duration_seconds, 10);
        assert_eq!(sanitized.llm.base_url, "https://api.example.com/v1");
        assert_eq!(sanitized.llm.model, "gpt-4o-mini");

        let nan_settings = AppSettings {
            scale: f64::NAN,
            opacity: f64::INFINITY,
            bubble_duration_seconds: 0,
            ..AppSettings::default()
        }
        .sanitized();
        assert!((nan_settings.scale - 1.0).abs() < f64::EPSILON);
        assert!((nan_settings.opacity - 1.0).abs() < f64::EPSILON);
        assert_eq!(nan_settings.bubble_duration_seconds, 1);
    }

    #[test]
    fn settings_json_roundtrip_preserves_fields() {
        let original = AppSettings {
            schema_version: 1,
            pet_id: "odette".to_string(),
            scale: 1.15,
            opacity: 0.85,
            always_on_top: false,
            passthrough_locked: false,
            show_speech_bubble: true,
            idle_sleep_seconds: 120,
            auto_start: true,
            start_minimized: false,
            remember_position: true,
            last_x: Some(1280),
            last_y: Some(640),
            lock_position: true,
            flip_horizontal: true,
            auto_walk_enabled: false,
            walk_speed: "fast".to_string(),
            bubble_duration_seconds: 5,
            enable_angry_reaction: false,
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.openai.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "secret".to_string(),
                system_prompt: "优雅作答".to_string(),
            },
        };

        let json = serde_json::to_string(&original).expect("序列化设置失败");
        let parsed: AppSettings = serde_json::from_str(&json).expect("反序列化设置失败");
        assert_eq!(parsed, original);
    }

    #[test]
    fn resolve_persisted_position_handles_all_branches() {
        // 关闭记住位置时，一律清空坐标
        assert_eq!(
            resolve_persisted_position(
                false,
                (Some(100), Some(200)),
                (Some(300), Some(400)),
                Some((500, 600)),
            ),
            (None, None)
        );

        // 开启记住位置且后端内存已有最新完整坐标时，优先保留 prev_pos
        assert_eq!(
            resolve_persisted_position(
                true,
                (Some(120), Some(240)),
                (Some(10), Some(20)),
                Some((500, 600)),
            ),
            (Some(120), Some(240))
        );

        // prev_pos 缺失或仅有一轴存在时，优先使用 live_pos
        assert_eq!(
            resolve_persisted_position(
                true,
                (None, None),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );
        assert_eq!(
            resolve_persisted_position(
                true,
                (Some(120), None),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );
        assert_eq!(
            resolve_persisted_position(
                true,
                (None, Some(240)),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );

        // 无 prev_pos 且无法获取 live_pos 时，回退到 incoming_pos
        assert_eq!(
            resolve_persisted_position(true, (None, None), (Some(640), Some(360)), None),
            (Some(640), Some(360))
        );
        assert_eq!(
            resolve_persisted_position(true, (None, None), (None, None), None),
            (None, None)
        );
    }

    #[test]
    fn tray_tooltip_matches_pet_id() {
        assert_eq!(tray_tooltip_for_pet("hutao"), "Desktop Pet · 胡桃");
        assert_eq!(tray_tooltip_for_pet("odette"), "Desktop Pet · 奥黛塔");
        assert_eq!(tray_tooltip_for_pet("unknown"), "Desktop Pet · 胡桃");
    }
}

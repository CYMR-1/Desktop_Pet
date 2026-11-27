use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const BASE_WINDOW_WIDTH: f64 = 260.0;
const BASE_WINDOW_HEIGHT: f64 = 290.0;
const SETTINGS_FILE_NAME: &str = "settings.json";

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

/// 将主窗口逻辑尺寸同步到当前缩放比例，并夹紧到工作区内
fn apply_main_window_scale(window: &WebviewWindow, scale: f64) {
    let width = (BASE_WINDOW_WIDTH * scale).round().max(220.0);
    let height = (BASE_WINDOW_HEIGHT * scale).round().max(250.0);
    let _ = window.set_size(Size::Logical(LogicalSize::new(width, height)));
    let _ = clamp_window_position(window.clone());
}

/// 将最新配置应用到内存状态、系统托盘、主窗口并广播给所有界面
fn apply_settings_to_runtime(app: &AppHandle, settings: &AppSettings) {
    {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings = settings.clone();
        guard.passthrough_locked = settings.passthrough_locked;
    }

    if let Some(tray_state) = app.try_state::<TrayMenuState>() {
        let _ = tray_state
            .always_on_top_item
            .set_checked(settings.always_on_top);
        let _ = tray_state
            .passthrough_item
            .set_checked(settings.passthrough_locked);
    }

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(settings.always_on_top);
        apply_main_window_scale(&window, settings.scale);
    }

    let _ = app.emit("pet:settings-changed", settings);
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
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    let next_settings = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.passthrough_locked = locked;
        guard.settings.passthrough_locked = locked;
        guard.settings.clone()
    };

    save_settings_to_disk(&app, &next_settings)?;
    apply_settings_to_runtime(&app, &next_settings);
    let _ = app.emit("pet:passthrough-changed", locked);
    Ok(())
}

/// 同步窗口置顶状态到窗口、系统托盘与持久化配置
#[tauri::command]
fn set_always_on_top_enabled(
    enabled: bool,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    let next_settings = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.always_on_top = enabled;
        guard.settings.clone()
    };

    save_settings_to_disk(&app, &next_settings)?;
    apply_settings_to_runtime(&app, &next_settings);
    let _ = app.emit("pet:always-on-top-changed", enabled);
    Ok(())
}

/// 切换并持久化当前宠物角色
#[tauri::command]
fn set_current_pet(
    pet_id: String,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<AppSettings, String> {
    let mut next_settings = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    };
    next_settings.pet_id = pet_id;
    let sanitized = next_settings.sanitized();

    save_settings_to_disk(&app, &sanitized)?;
    apply_settings_to_runtime(&app, &sanitized);
    Ok(sanitized)
}

/// 打开或聚焦独立设置窗口
#[tauri::command]
fn open_settings_window(app: AppHandle) -> Result<(), String> {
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
    .inner_size(760.0, 540.0)
    .min_inner_size(640.0, 460.0)
    .resizable(true)
    .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    builder.build().map_err(|err| err.to_string())?;
    Ok(())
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
    _state: State<'_, PetWindowState>,
) -> Result<AppSettings, String> {
    let sanitized = settings.sanitized();
    save_settings_to_disk(&app, &sanitized)?;
    apply_settings_to_runtime(&app, &sanitized);
    Ok(sanitized)
}

/// 恢复默认设置并实时同步
#[tauri::command]
fn reset_settings(app: AppHandle, _state: State<'_, PetWindowState>) -> Result<AppSettings, String> {
    let defaults = AppSettings::default();
    save_settings_to_disk(&app, &defaults)?;
    apply_settings_to_runtime(&app, &defaults);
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

/// 将宠物窗口重置到当前显示器工作区右下角安全位置
#[tauri::command]
fn reset_pet_position(window: WebviewWindow) -> Result<(), String> {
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
        .map_err(|err| err.to_string())
}

/// 切换主窗口显示或隐藏
fn toggle_main_window_visibility(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_visible().unwrap_or(true) {
        let _ = window.hide();
    } else {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 启动后台鼠标热区轮询，解决 Windows WebView2 开启穿透后无法收到 mouseenter 的问题
fn start_cursor_hit_test_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_ignored: Option<bool> = None;

        loop {
            std::thread::sleep(Duration::from_millis(50));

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
    let mut next_settings = {
        let state = app_handle.state::<PetWindowState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    };
    next_settings.pet_id = pet_id.to_string();
    let sanitized = next_settings.sanitized();
    let _ = save_settings_to_disk(app_handle, &sanitized);
    apply_settings_to_runtime(app_handle, &sanitized);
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

    let switch_hutao = MenuItem::with_id(app, "switch_hutao", "胡桃", true, None::<&str>)?;
    let switch_odette = MenuItem::with_id(app, "switch_odette", "奥黛塔", true, None::<&str>)?;
    let switch_pet_submenu = SubmenuBuilder::new(app, "切换宠物")
        .item(&switch_hutao)
        .item(&switch_odette)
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
    });

    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Desktop Pet")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "toggle_visibility" => {
                toggle_main_window_visibility(app_handle);
            }
            "toggle_always_on_top" => {
                let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                let next_settings = {
                    let state = app_handle.state::<PetWindowState>();
                    let mut guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.settings.always_on_top = next_checked;
                    guard.settings.clone()
                };
                let _ = save_settings_to_disk(app_handle, &next_settings);
                apply_settings_to_runtime(app_handle, &next_settings);
                let _ = app_handle.emit("pet:always-on-top-changed", next_checked);
            }
            "toggle_passthrough" => {
                let next_checked = passthrough_item.is_checked().unwrap_or(false);
                let next_settings = {
                    let state = app_handle.state::<PetWindowState>();
                    let mut guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.passthrough_locked = next_checked;
                    guard.settings.passthrough_locked = next_checked;
                    guard.settings.clone()
                };
                let _ = save_settings_to_disk(app_handle, &next_settings);
                apply_settings_to_runtime(app_handle, &next_settings);
                let _ = app_handle.emit("pet:passthrough-changed", next_checked);
            }
            "switch_hutao" => {
                handle_tray_switch_pet(app_handle, "hutao");
            }
            "switch_odette" => {
                handle_tray_switch_pet(app_handle, "odette");
            }
            "reset_position" => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = reset_pet_position(window);
                }
            }
            "open_settings" => {
                let _ = open_settings_window(app_handle.clone());
            }
            "quit" => {
                app_handle.exit(0);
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
    Ok(())
}

/// Tauri 应用入口
pub fn run() {
    tauri::Builder::default()
        .manage(PetWindowState::default())
        .setup(|app| {
            let initial_settings = load_settings_from_disk(app.handle());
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
                let _ = window.set_always_on_top(initial_settings.always_on_top);
                apply_main_window_scale(&window, initial_settings.scale);
                let _ = reset_pet_position(window);
            }

            start_cursor_hit_test_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_interactive_rects,
            set_dragging_state,
            set_passthrough_locked,
            set_always_on_top_enabled,
            set_current_pet,
            open_settings_window,
            get_settings,
            save_settings,
            reset_settings,
            clamp_window_position,
            reset_pet_position
        ])
        .run(tauri::generate_context!())
        .expect("运行 Desktop Pet 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::{
        clamp_position_to_work_area, is_point_in_rects, AppSettings, InteractiveRect,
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
        assert_eq!(sanitized.llm.base_url, "https://api.example.com/v1");
        assert_eq!(sanitized.llm.model, "gpt-4o-mini");

        let nan_settings = AppSettings {
            scale: f64::NAN,
            opacity: f64::INFINITY,
            ..AppSettings::default()
        }
        .sanitized();
        assert!((nan_settings.scale - 1.0).abs() < f64::EPSILON);
        assert!((nan_settings.opacity - 1.0).abs() < f64::EPSILON);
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
}

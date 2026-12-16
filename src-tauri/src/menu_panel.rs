//! 独立右键菜单弹窗：窗口生命周期、屏幕定位与跨窗口状态同步
//!
//! 将桌面端右键菜单从透明主窗口拆分到独立的无边框透明置顶弹窗（`label = "menu"`）：
//! - 主窗口在右键菜单开合全程 **零扩缩、零位移、零重排**，彻底消除右侧边缘展开时
//!   Win32 窗口左移与 WebView2 `100vw` 重排异步错帧导致的「宠物向左闪烁」；
//! - 同时避免主窗口缩扩期间过期视口布局上报污染夹紧，以及左键关闭菜单触发的坐标跳变。

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::catalog;
use crate::game_compat;
use crate::position::resolve_visual_mapping;
use crate::window_lifecycle::webview_additional_args;
use crate::window_math::{InteractiveRect, MenuPanelSide, PhysicalBounds};
use crate::{
    ensure_window_label, refresh_main_window_no_activate, FlagResetGuard, PetWindowState,
    APP_EXITING, MENU_PANEL_WIDTH, MENU_WINDOW_OPENING,
};

/// 独立菜单窗口四周预留的透明阴影净空（逻辑像素）
pub(crate) const MENU_WINDOW_SHADOW_PAD: f64 = 12.0;
/// 独立菜单窗口逻辑宽度（足够容纳切换角色子视图 192px 卡片与两侧 12px 阴影边距）
pub(crate) const MENU_WINDOW_LOGICAL_WIDTH: f64 =
    MENU_PANEL_WIDTH + MENU_WINDOW_SHADOW_PAD * 2.0;
/// 独立菜单窗口逻辑高度（覆盖含角色专属功能与倒计时入口在内的完整主菜单及上下阴影边距）
pub(crate) const MENU_WINDOW_LOGICAL_HEIGHT: f64 = 532.0;
/// 菜单卡片与角色可见轮廓之间的水平间距（逻辑像素）
pub(crate) const MENU_PET_GAP: f64 = 6.0;
/// 判断显示器某一侧是否够放菜单卡片时的安全边距（逻辑像素）
pub(crate) const MENU_EDGE_MARGIN: f64 = 8.0;

/// 菜单窗口角色主题色令牌
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuTheme {
    pub accent: String,
    pub accent_hover: String,
    pub accent_soft: String,
    pub accent_border: String,
}

/// 主窗口同步给菜单窗口的只读状态快照
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuSnapshot {
    pub current_pet_id: String,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub lock_position: bool,
    pub auto_walk_enabled: bool,
    pub llm_enabled: bool,
    pub supports_pixel_form: bool,
    pub pixel_form: String,
    pub pixel_form_phase: String,
    pub pixel_flying: bool,
    pub supports_frost_bell: bool,
    pub frost_ritual_active: bool,
    pub frost_focus_active: bool,
    pub frost_focus_minutes: u32,
    pub frost_focus_remaining_text: String,
    #[serde(default)]
    pub countdown_active: bool,
    #[serde(default)]
    pub countdown_remaining_text: String,
    #[serde(default)]
    pub countdown_note: String,
    pub theme: ContextMenuTheme,
}

/// 独立菜单窗口完整展示状态（供首次挂载水合与实时事件同步）
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuPopupState {
    pub open: bool,
    pub side: String,
    pub cursor_y: f64,
    pub request_seq: u64,
    pub snapshot: ContextMenuSnapshot,
}

/// 主窗口发起打开菜单的请求载荷
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenContextMenuRequest {
    pub pet_rect: Option<InteractiveRect>,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub request_seq: u64,
    pub snapshot: ContextMenuSnapshot,
}

/// 独立菜单窗口发回主窗口的封闭动作枚举
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ContextMenuAction {
    TogglePixelForm,
    TogglePixelFlight,
    RingFrostBell,
    ToggleFrostFocus,
    StartCountdown {
        minutes: u32,
    },
    CancelCountdown,
    OpenRemindersSettings,
    SwitchPet {
        #[serde(rename = "petId")]
        pet_id: String,
    },
    ToggleAlwaysOnTop,
    TogglePassthrough,
    ToggleLockPosition,
    ToggleAutoWalk,
    ResetPosition,
    OpenChat,
    OpenBubbleChat,
    OpenPetLibrary,
    OpenSettings,
    HidePet,
    ExitApp,
}

/// 菜单窗口几何参数（物理像素）
#[derive(Debug, Clone, Copy)]
pub(crate) struct MenuWindowGeometry {
    pub width_px: u32,
    pub height_px: u32,
    pub gap_px: i32,
    pub shadow_pad_px: i32,
    pub edge_margin_px: i32,
    pub panel_px: i32,
}

/// 独立菜单窗口屏幕定位结果
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ContextMenuWindowPlacement {
    pub bounds: PhysicalBounds,
    pub side: MenuPanelSide,
    pub local_cursor_y: f64,
}

fn parse_menu_panel_side(raw: &str) -> MenuPanelSide {
    match raw.trim() {
        "left" => MenuPanelSide::Left,
        "right" => MenuPanelSide::Right,
        _ => MenuPanelSide::None,
    }
}

/// 纯几何决策：根据角色可见轮廓、工作区与上一轮侧向计算独立菜单窗口的物理边界
///
/// - 默认优先角色右侧，其次左侧；若上一轮已展开在左侧且左侧空间仍充足，保持左侧粘性；
/// - `side == Right` 时卡片左缘紧贴 `pet_visual.right + gap`；
/// - `side == Left` 时卡片右缘紧贴 `pet_visual.left - gap`（主视图 176px 与切换角色 192px 均不遮挡角色）；
/// - 纵坐标夹紧在工作区内，并反推窗口内逻辑坐标 `local_cursor_y`。
pub(crate) fn compute_context_menu_window_bounds(
    pet_visual: PhysicalBounds,
    cursor_px: (i32, i32),
    work_area: PhysicalBounds,
    dpi_scale: f64,
    prev_side: MenuPanelSide,
    geometry: MenuWindowGeometry,
) -> ContextMenuWindowPlacement {
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let work_left = i64::from(work_area.x);
    let work_top = i64::from(work_area.y);
    let work_right = work_left + i64::from(work_area.width);
    let work_bottom = work_top + i64::from(work_area.height);

    let pet_left = i64::from(pet_visual.x);
    let pet_right = pet_left + i64::from(pet_visual.width);
    let gap = i64::from(geometry.gap_px.max(0));
    let shadow = i64::from(geometry.shadow_pad_px.max(0));
    let margin = i64::from(geometry.edge_margin_px.max(0));
    let required_panel = i64::from(geometry.panel_px.max(0));

    let room_right = work_right - (pet_right + gap) - margin;
    let room_left = (pet_left - gap) - work_left - margin;

    let side = if prev_side == MenuPanelSide::Left && room_left >= required_panel {
        MenuPanelSide::Left
    } else if room_right >= required_panel {
        MenuPanelSide::Right
    } else if room_left >= required_panel {
        MenuPanelSide::Left
    } else {
        MenuPanelSide::None
    };

    let menu_w = i64::from(geometry.width_px.max(1));
    let work_h = i64::from(work_area.height.max(1));
    let menu_h = i64::from(geometry.height_px.max(1)).min(work_h);
    let desired_x = match side {
        MenuPanelSide::Right => pet_right + gap - shadow,
        MenuPanelSide::Left => pet_left - gap - (menu_w - shadow),
        MenuPanelSide::None => i64::from(cursor_px.0) - shadow,
    };
    let max_x = work_right - menu_w;
    let clamped_x = if max_x < work_left {
        work_left
    } else {
        desired_x.clamp(work_left, max_x)
    };

    let desired_y = i64::from(cursor_px.1) - shadow;
    let max_y = work_bottom - menu_h;
    let clamped_y = if max_y < work_top {
        work_top
    } else {
        desired_y.clamp(work_top, max_y)
    };

    let final_x = i32::try_from(clamped_x).unwrap_or(work_area.x);
    let final_y = i32::try_from(clamped_y).unwrap_or(work_area.y);
    let local_cursor_y = (f64::from(cursor_px.1) - f64::from(final_y)) / safe_dpi;

    ContextMenuWindowPlacement {
        bounds: PhysicalBounds {
            x: final_x,
            y: final_y,
            width: geometry.width_px.max(1),
            height: u32::try_from(menu_h).unwrap_or(geometry.height_px.max(1)),
        },
        side,
        local_cursor_y,
    }
}

/// 在异步工作线程中创建（或等待并发创建完成后复用）唯一独立右键菜单窗口
fn create_menu_window_blocking(app: AppHandle) -> Result<WebviewWindow, String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Err("应用正在退出".to_string());
    }
    if let Some(window) = app.get_webview_window("menu") {
        return Ok(window);
    }

    if MENU_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        for _ in 0..200 {
            if let Some(window) = app.get_webview_window("menu") {
                return Ok(window);
            }
            if !MENU_WINDOW_OPENING.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if let Some(window) = app.get_webview_window("menu") {
            return Ok(window);
        }
        if MENU_WINDOW_OPENING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("右键菜单窗口正在初始化，请稍后重试".to_string());
        }
    }
    let _guard = FlagResetGuard(&MENU_WINDOW_OPENING);

    if let Some(window) = app.get_webview_window("menu") {
        return Ok(window);
    }

    let mut builder = WebviewWindowBuilder::new(
        &app,
        "menu",
        WebviewUrl::App("index.html?window=menu".into()),
    )
    .title("Desktop Pet 菜单")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .visible(false)
    .inner_size(MENU_WINDOW_LOGICAL_WIDTH, MENU_WINDOW_LOGICAL_HEIGHT);
    if let Some(args) = webview_additional_args() {
        builder = builder.additional_browser_args(&args);
    }

    let window = builder.build().map_err(|err| err.to_string())?;
    let app_for_events = app.clone();
    let win_for_events = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            if !APP_EXITING.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = win_for_events.hide();
                hide_context_menu_window(&app_for_events);
            }
        }
        tauri::WindowEvent::Focused(false) => {
            hide_context_menu_window(&app_for_events);
        }
        _ => {}
    });

    Ok(window)
}

async fn ensure_menu_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window("menu") {
        return Ok(window);
    }
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || create_menu_window_blocking(app_handle))
        .await
        .map_err(|err| err.to_string())?
}

/// 通知主窗口独立菜单已关闭的事件载荷（携带关闭时的请求序号以便前端过滤过时通知）
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ContextMenuClosedEvent {
    request_seq: Option<u64>,
}

/// 无条件隐藏独立右键菜单窗口、同步清空后端状态并通知主窗口收起
///
/// `force = true` 时（例如主窗口隐藏或游戏兼容模式强制隐藏）不携带具体 `requestSeq`，
/// 让主窗口无条件关闭本地菜单态；普通失焦 / 关闭请求则携带当时展示快照的 `request_seq`，
/// 避免连续右键重开新菜单时被上一轮失焦事件误关。
fn hide_context_menu_window_inner(app: &AppHandle, force: bool) {
    if let Some(menu_window) = app.get_webview_window("menu") {
        let _ = menu_window.hide();
    }

    let (was_open, closed_request_seq, closed_snapshot) = {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let was_open = guard.menu_open;
        let closed_request_seq = if force {
            None
        } else {
            guard
                .menu_state_snapshot
                .as_ref()
                .map(|snapshot| snapshot.request_seq)
        };
        guard.menu_open = false;
        guard.menu_panel_side = MenuPanelSide::None;
        guard.menu_panel_width = 0.0;
        guard.menu_generation = guard.menu_generation.saturating_add(1);
        let closed_snapshot = if let Some(snapshot) = guard.menu_state_snapshot.as_mut() {
            snapshot.open = false;
            Some(snapshot.clone())
        } else {
            None
        };
        (was_open, closed_request_seq, closed_snapshot)
    };

    refresh_main_window_no_activate(app);
    if let Some(snapshot) = closed_snapshot {
        let _ = app.emit_to("menu", "pet:menu-state", snapshot);
    }
    if was_open {
        let _ = app.emit_to(
            "main",
            "pet:menu-closed",
            ContextMenuClosedEvent {
                request_seq: closed_request_seq,
            },
        );
    }
}

/// 隐藏独立右键菜单窗口并携带对应会话序号通知主窗口
pub(crate) fn hide_context_menu_window(app: &AppHandle) {
    hide_context_menu_window_inner(app, false);
}

/// 强制隐藏独立右键菜单窗口（隐藏主窗口 / 游戏兼容切入等场景无条件收起）
pub(crate) fn force_hide_context_menu_window(app: &AppHandle) {
    hide_context_menu_window_inner(app, true);
}

/// 收起右键菜单面板（失焦 / 隐藏 / 游戏兼容等被动关闭路径共用）
///
/// 菜单已迁移至独立弹窗，主窗口无需缩放尺寸，始终返回 `false`。
pub(crate) fn collapse_menu_panel(app: &AppHandle, _window: &WebviewWindow) -> bool {
    force_hide_context_menu_window(app);
    false
}

/// 打开或原地刷新独立右键菜单弹窗（全程不改动主窗口位置与尺寸）
#[tauri::command]
pub(crate) async fn open_context_menu_window(
    request: OpenContextMenuRequest,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;

    let (open_gen, prev_side) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_generation = guard.menu_generation.saturating_add(1);
        let prev_side = if guard.menu_open {
            guard
                .menu_state_snapshot
                .as_ref()
                .filter(|s| s.open)
                .map(|s| parse_menu_panel_side(&s.side))
                .unwrap_or(MenuPanelSide::None)
        } else {
            MenuPanelSide::None
        };
        (guard.menu_generation, prev_side)
    };

    let menu_window = ensure_menu_window(&app).await?;
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法获取主窗口所在显示器工作区".to_string())?;
    let dpi_raw = window.scale_factor().unwrap_or_else(|_| monitor.scale_factor());
    let safe_dpi = if dpi_raw.is_finite() && dpi_raw > 0.0 {
        dpi_raw
    } else {
        1.0
    };

    let inner_pos = window.inner_position().map_err(|err| err.to_string())?;
    let outer_pos = window.outer_position().map_err(|err| err.to_string())?;
    let outer_size = window.outer_size().map_err(|err| err.to_string())?;
    let cursor_px = (
        (f64::from(inner_pos.x) + request.cursor_x * safe_dpi).round() as i32,
        (f64::from(inner_pos.y) + request.cursor_y * safe_dpi).round() as i32,
    );
    let pet_visual = match request.pet_rect {
        Some(rect)
            if rect.x.is_finite()
                && rect.y.is_finite()
                && rect.width.is_finite()
                && rect.height.is_finite()
                && rect.width > 0.0
                && rect.height > 0.0 =>
        {
            resolve_visual_mapping(&window, safe_dpi, rect)?.visual
        }
        _ => PhysicalBounds {
            x: outer_pos.x,
            y: outer_pos.y,
            width: outer_size.width.max(1),
            height: outer_size.height.max(1),
        },
    };

    let area = monitor.work_area();
    let work_area = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };
    let geometry = MenuWindowGeometry {
        width_px: (MENU_WINDOW_LOGICAL_WIDTH * safe_dpi).round().max(1.0) as u32,
        height_px: (MENU_WINDOW_LOGICAL_HEIGHT * safe_dpi).round().max(1.0) as u32,
        gap_px: (MENU_PET_GAP * safe_dpi).round().max(0.0) as i32,
        shadow_pad_px: (MENU_WINDOW_SHADOW_PAD * safe_dpi).round().max(0.0) as i32,
        edge_margin_px: (MENU_EDGE_MARGIN * safe_dpi).round().max(0.0) as i32,
        panel_px: (MENU_PANEL_WIDTH * safe_dpi).round().max(0.0) as i32,
    };
    let placement = compute_context_menu_window_bounds(
        pet_visual,
        cursor_px,
        work_area,
        safe_dpi,
        prev_side,
        geometry,
    );

    let popup_state = ContextMenuPopupState {
        open: true,
        side: placement.side.as_str().to_string(),
        cursor_y: placement.local_cursor_y,
        request_seq: request.request_seq,
        snapshot: request.snapshot,
    };

    {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        // 若首次建窗期间主窗口触发了失焦/隐藏/显式关闭，丢弃本次过时打开请求
        if guard.menu_generation != open_gen {
            return Ok(());
        }
        guard.menu_open = true;
        guard.menu_panel_side = MenuPanelSide::None;
        guard.menu_panel_width = 0.0;
        guard.menu_state_snapshot = Some(popup_state.clone());
    }

    refresh_main_window_no_activate(&app);
    let _ = app.emit_to("menu", "pet:menu-state", &popup_state);

    if !game_compat::set_window_bounds_atomic(
        &menu_window,
        placement.bounds.x,
        placement.bounds.y,
        placement.bounds.width as i32,
        placement.bounds.height as i32,
    ) {
        let _ = menu_window.set_size(Size::Physical(PhysicalSize::new(
            placement.bounds.width,
            placement.bounds.height,
        )));
        let _ = menu_window.set_position(Position::Physical(PhysicalPosition::new(
            placement.bounds.x,
            placement.bounds.y,
        )));
    }

    // 跨异构 DPI 显示器首次移动后系统可能按目标屏重算外框尺寸，核验并在偏差时补发一次原子定位
    let drifted = match (menu_window.outer_position(), menu_window.outer_size()) {
        (Ok(pos), Ok(size)) => {
            (pos.x - placement.bounds.x).abs() > 2
                || (pos.y - placement.bounds.y).abs() > 2
                || (i64::from(size.width) - i64::from(placement.bounds.width)).abs() > 2
                || (i64::from(size.height) - i64::from(placement.bounds.height)).abs() > 2
        }
        _ => false,
    };
    if drifted {
        let _ = game_compat::set_window_bounds_atomic(
            &menu_window,
            placement.bounds.x,
            placement.bounds.y,
            placement.bounds.width as i32,
            placement.bounds.height as i32,
        );
    }

    let _ = menu_window.set_always_on_top(true);
    let _ = menu_window.show();
    let _ = menu_window.set_focus();
    Ok(())
}

/// 菜单打开期间由主窗口同步最新设置/状态快照到独立菜单窗口
#[tauri::command]
pub(crate) fn update_context_menu_state(
    snapshot: ContextMenuSnapshot,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    let next_state = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if !guard.menu_open {
            return Ok(());
        }
        match guard.menu_state_snapshot.as_mut() {
            Some(current) => {
                current.snapshot = snapshot;
                current.open = true;
                Some(current.clone())
            }
            None => None,
        }
    };
    if let Some(payload) = next_state {
        let _ = app.emit_to("menu", "pet:menu-state", payload);
    }
    Ok(())
}

/// 显式关闭独立右键菜单窗口（允许 `main` 与 `menu` 窗口调用）
#[tauri::command]
pub(crate) fn close_context_menu_window(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["main", "menu"])?;
    hide_context_menu_window(&app);
    Ok(())
}

/// 独立菜单窗口首次挂载时拉取最新展示快照（防止早于事件订阅发出的初始状态丢失）
#[tauri::command]
pub(crate) fn get_context_menu_state(
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<Option<ContextMenuPopupState>, String> {
    ensure_window_label(&window, &["menu"])?;
    let guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    Ok(guard.menu_state_snapshot.clone())
}

/// 校验独立菜单发回主窗口的动作载荷合法性
fn validate_context_menu_action(action: &ContextMenuAction) -> Result<(), String> {
    match action {
        ContextMenuAction::SwitchPet { ref pet_id } if !catalog::is_valid_pet_id(pet_id) => {
            Err(format!("未知角色 \"{pet_id}\""))
        }
        ContextMenuAction::StartCountdown { minutes } if !(1..=180).contains(minutes) => {
            Err(format!("倒计时时长必须在 1 至 180 分钟之间（收到 {minutes}）"))
        }
        _ => Ok(()),
    }
}

/// 将独立菜单窗口的用户操作转发回主窗口执行
#[tauri::command]
pub(crate) fn dispatch_context_menu_action(
    action: ContextMenuAction,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["menu"])?;
    validate_context_menu_action(&action)?;
    let _ = app.emit_to("main", "pet:menu-action", action);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        compute_context_menu_window_bounds, MenuWindowGeometry, MENU_EDGE_MARGIN, MENU_PET_GAP,
        MENU_WINDOW_LOGICAL_HEIGHT, MENU_WINDOW_LOGICAL_WIDTH, MENU_WINDOW_SHADOW_PAD,
    };
    use crate::window_math::{MenuPanelSide, PhysicalBounds};
    use crate::MENU_PANEL_WIDTH;

    fn make_geometry(dpi: f64) -> MenuWindowGeometry {
        MenuWindowGeometry {
            width_px: (MENU_WINDOW_LOGICAL_WIDTH * dpi).round() as u32,
            height_px: (MENU_WINDOW_LOGICAL_HEIGHT * dpi).round() as u32,
            gap_px: (MENU_PET_GAP * dpi).round() as i32,
            shadow_pad_px: (MENU_WINDOW_SHADOW_PAD * dpi).round() as i32,
            edge_margin_px: (MENU_EDGE_MARGIN * dpi).round() as i32,
            panel_px: (MENU_PANEL_WIDTH * dpi).round() as i32,
        }
    }

    #[test]
    fn standalone_menu_opens_left_at_right_edge_and_clamps_bottom_across_dpis() {
        for dpi in [1.0_f64, 1.5, 2.0] {
            let work = PhysicalBounds {
                x: 0,
                y: 0,
                width: (1920.0 * dpi).round() as u32,
                height: (1040.0 * dpi).round() as u32,
            };
            let geom = make_geometry(dpi);
            // 角色贴右边缘（含透明留白探出屏幕右缘 14px，角色视觉右缘正好在 work_right）
            let pet_w = (140.0 * dpi).round() as u32;
            let pet_h = (180.0 * dpi).round() as u32;
            let pet_x = work.x + work.width as i32 - pet_w as i32 + (14.0 * dpi).round() as i32;
            let pet_y = work.y + work.height as i32 - pet_h as i32;
            let pet = PhysicalBounds {
                x: pet_x,
                y: pet_y,
                width: pet_w,
                height: pet_h,
            };
            let cursor = (pet_x + (40.0 * dpi).round() as i32, pet_y + (110.0 * dpi).round() as i32);

            let first = compute_context_menu_window_bounds(
                pet,
                cursor,
                work,
                dpi,
                MenuPanelSide::None,
                geom,
            );
            assert_eq!(first.side, MenuPanelSide::Left);
            // 卡片右边界 = bounds.x + bounds.width - shadow_pad_px，应严格等于 pet.x - gap_px
            let card_right = first.bounds.x + first.bounds.width as i32 - geom.shadow_pad_px;
            assert_eq!(card_right, pet.x - geom.gap_px);
            // 贴底时窗口底边不得超出工作区，并保持相对鼠标的局部纵坐标
            assert_eq!(first.bounds.y + first.bounds.height as i32, work.height as i32);
            let expected_local_y = f64::from(cursor.1 - first.bounds.y) / dpi;
            assert!((first.local_cursor_y - expected_local_y).abs() < 0.01);

            // 连续右键时保持 Left 粘性与完全一致的窗口定位
            let second = compute_context_menu_window_bounds(
                pet,
                cursor,
                work,
                dpi,
                MenuPanelSide::Left,
                geom,
            );
            assert_eq!(second, first);
        }
    }

    #[test]
    fn standalone_menu_supports_negative_secondary_monitor_and_sticky_left() {
        let secondary = PhysicalBounds {
            x: -1920,
            y: -200,
            width: 1920,
            height: 1040,
        };
        let geom = make_geometry(1.0);
        // 副屏右边界 x = 0：角色贴副屏右缘
        let pet_right_edge = PhysicalBounds {
            x: -150,
            y: 400,
            width: 140,
            height: 180,
        };
        let right_edge_place = compute_context_menu_window_bounds(
            pet_right_edge,
            (-80, 480),
            secondary,
            1.0,
            MenuPanelSide::None,
            geom,
        );
        assert_eq!(right_edge_place.side, MenuPanelSide::Left);
        assert_eq!(
            right_edge_place.bounds.x + right_edge_place.bounds.width as i32 - geom.shadow_pad_px,
            pet_right_edge.x - geom.gap_px
        );
        assert!(right_edge_place.bounds.x >= secondary.x);

        // 副屏居中：首次优先右侧，卡片左缘紧贴角色右缘 + gap
        let pet_center = PhysicalBounds {
            x: -1000,
            y: 300,
            width: 140,
            height: 180,
        };
        let center_place = compute_context_menu_window_bounds(
            pet_center,
            (-930, 360),
            secondary,
            1.0,
            MenuPanelSide::None,
            geom,
        );
        assert_eq!(center_place.side, MenuPanelSide::Right);
        assert_eq!(
            center_place.bounds.x + geom.shadow_pad_px,
            pet_center.x + pet_center.width as i32 + geom.gap_px
        );

        // 临界粘性：上一轮已展开在 Left 且左侧仍够放时，不轻易翻到右侧
        let sticky_left = compute_context_menu_window_bounds(
            pet_center,
            (-930, 360),
            secondary,
            1.0,
            MenuPanelSide::Left,
            geom,
        );
        assert_eq!(sticky_left.side, MenuPanelSide::Left);
    }

    #[test]
    fn standalone_menu_clamps_height_when_work_area_is_shorter_than_menu() {
        let short_work = PhysicalBounds {
            x: 100,
            y: 80,
            width: 1280,
            height: 400,
        };
        let geom = make_geometry(1.0);
        assert!(geom.height_px > short_work.height);

        let pet = PhysicalBounds {
            x: 1180,
            y: 220,
            width: 140,
            height: 180,
        };
        let placed = compute_context_menu_window_bounds(
            pet,
            (1220, 320),
            short_work,
            1.0,
            MenuPanelSide::None,
            geom,
        );
        assert_eq!(placed.bounds.height, short_work.height);
        assert_eq!(placed.bounds.y, short_work.y);
    }

    #[test]
    fn validate_context_menu_action_checks_countdown_range_and_pet_id() {
        use super::{validate_context_menu_action, ContextMenuAction};

        assert!(validate_context_menu_action(&ContextMenuAction::StartCountdown { minutes: 1 }).is_ok());
        assert!(validate_context_menu_action(&ContextMenuAction::StartCountdown { minutes: 180 }).is_ok());
        assert!(validate_context_menu_action(&ContextMenuAction::StartCountdown { minutes: 0 }).is_err());
        assert!(validate_context_menu_action(&ContextMenuAction::StartCountdown { minutes: 181 }).is_err());
        assert!(validate_context_menu_action(&ContextMenuAction::CancelCountdown).is_ok());
        assert!(validate_context_menu_action(&ContextMenuAction::OpenRemindersSettings).is_ok());
        assert!(
            validate_context_menu_action(&ContextMenuAction::SwitchPet {
                pet_id: "unknown-pet".to_string()
            })
            .is_err()
        );
    }
}

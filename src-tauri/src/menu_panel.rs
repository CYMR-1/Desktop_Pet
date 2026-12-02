//! 右键菜单净空与展开
//!
//! 菜单不能盖住角色：展开时仅在角色旁边的**水平方向**为窗口长出一块专属净空，
//! 收起时再还原；窗口高度与纵坐标全程保持不变（常态最小高度已覆盖完整主菜单），
//! 从根源避免 Win32 向上扩高与 WebView2 异步重排之间的上下闪烁。
//! 这里集中处理「往哪一侧长、长多少、什么时候收」，
//! 避免同一套净空计算散落在命令、事件回调与尺寸回收逻辑里。
//!
//! 两条硬性约束：
//! - 展开前必须先给前端「摆放预案」，让让位内边距与窗口尺寸变化在同一次布局中生效；
//! - 收起是**被动路径**（失焦 / 隐藏 / 切角都会走到），`menu_open` 必须无条件清掉，
//!   否则依赖它的防抢焦点与游戏上方保活会永久失效，只能重启恢复。

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::window_math::MenuPanelSide;
use crate::{
    apply_main_window_scale, compute_main_window_logical_size, ensure_window_label,
    refresh_main_window_no_activate, PetWindowState, MENU_PANEL_EDGE_MARGIN, MENU_PANEL_WIDTH,
};

/// 右键菜单展开布局（返回给前端）
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuLayout {
    /// 菜单面板所在侧：`left` / `right` / `none`（两侧都放不下时退回「菜单覆盖角色」的旧行为）
    pub side: String,
    /// 为菜单展开的横向净空（逻辑像素，`none` 时为 0）
    pub panel_width: f64,
}

impl ContextMenuLayout {
    /// 未展开时的空布局
    pub(crate) fn closed() -> Self {
        Self {
            side: MenuPanelSide::None.as_str().to_string(),
            panel_width: 0.0,
        }
    }
}

/// 右键菜单摆放预案（纯查询，不改变窗口）
///
/// 前端必须**先**拿到侧向与「未展开菜单时的窗口宽度」，把让位内边距提前写进 DOM，
/// 再触发展开；这样窗口尺寸变化与内边距会在同一次布局中生效，角色不会位移。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuPlacement {
    /// 菜单面板所在侧：`left` / `right` / `none`
    pub side: String,
    /// 为菜单展开的横向净空（逻辑像素，`none` 时为 0）
    pub panel_width: f64,
    /// 未展开菜单时的窗口逻辑宽度（前端据此固定角色区域宽度）
    pub nominal_width: f64,
}

/// 按当前显示器工作区的可用空间决定菜单面板展开侧（优先右侧，其次左侧）
///
/// 只在水平方向申请净空，不改动窗口高度与顶边坐标，避免开/关右键菜单时宠物上下闪烁。
pub(crate) fn resolve_menu_panel_layout(window: &WebviewWindow) -> (MenuPanelSide, f64) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return (MenuPanelSide::None, 0.0);
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return (MenuPanelSide::None, 0.0);
    };

    // 工作区与窗口位置均为物理像素，比较可用横向空间需按显示器 DPI 折算逻辑净空。
    let dpi_scale = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let panel_px = (MENU_PANEL_WIDTH * safe_dpi).round().max(0.0) as i64;
    let margin_px = (MENU_PANEL_EDGE_MARGIN * safe_dpi).round().max(0.0) as i64;

    let area = monitor.work_area();
    let work_left = i64::from(area.position.x);
    let work_right = work_left + i64::from(area.size.width);
    let window_left = i64::from(pos.x);
    let window_right = window_left + i64::from(size.width);
    let room_right = work_right - window_right - margin_px;
    let room_left = window_left - work_left - margin_px;

    let side = if room_right >= panel_px {
        MenuPanelSide::Right
    } else if room_left >= panel_px {
        MenuPanelSide::Left
    } else {
        MenuPanelSide::None
    };
    if side == MenuPanelSide::None {
        return (MenuPanelSide::None, 0.0);
    }

    (side, MENU_PANEL_WIDTH)
}

/// 收起右键菜单面板并把窗口尺寸还原（失焦 / 隐藏等被动关闭路径共用）
///
/// 返回是否实际执行了一次尺寸回收（调用方可据此避免重复 apply）。
pub(crate) fn collapse_menu_panel(app: &AppHandle, window: &WebviewWindow) -> bool {
    let state = app.state::<PetWindowState>();
    let (panel_side, panel_width, menu_open, scale, bubble_chat_open) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.menu_panel_side,
            guard.menu_panel_width,
            guard.menu_open,
            guard.settings.scale,
            guard.bubble_chat_open,
        )
    };

    if !menu_open && panel_width <= 0.0 {
        return false;
    }

    // 「菜单打开」标记必须无条件清掉：两侧都放不下时 `panel_width` 恒为 0，
    // 若在这里提前返回，`menu_open` 会永久为 true —— 依赖它的
    // `WS_EX_NOACTIVATE` 防抢焦点与游戏上方保活都会永久失效，只能重启恢复。
    {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_open = false;
        guard.menu_panel_width = 0.0;
    }

    if panel_side == MenuPanelSide::None || panel_width <= 0.0 {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_panel_side = MenuPanelSide::None;
        return false;
    }

    // 按旧面板侧把窗口收回常态尺寸（apply 内部固定对侧边缘，角色不会横向跳动）。
    // 收缩失败必须把面板状态写回，否则状态变成「已收起」而窗口仍停在展开尺寸，
    // 之后再调用也因 `panel_width <= 0` 提前返回，窗口就再也回不来了。
    let restored = apply_main_window_scale(window, scale, bubble_chat_open);

    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if restored {
        guard.menu_panel_side = MenuPanelSide::None;
    } else {
        guard.menu_panel_side = panel_side;
        guard.menu_panel_width = panel_width;
    }
    restored
}

/// 查询右键菜单摆放预案：菜单该放在角色哪一侧，以及未展开菜单时的窗口宽度
#[tauri::command]
pub(crate) fn get_context_menu_placement(
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<ContextMenuPlacement, String> {
    ensure_window_label(&window, &["main"])?;
    let (scale, bubble_chat_open) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.settings.scale, guard.bubble_chat_open)
    };

    let (side, panel_width) = resolve_menu_panel_layout(&window);
    let nominal_width = compute_main_window_logical_size(scale, bubble_chat_open, 0.0).0;

    Ok(ContextMenuPlacement {
        side: side.as_str().to_string(),
        panel_width,
        nominal_width,
    })
}

/// 同步右键菜单打开状态：打开时在角色旁边腾出菜单专属净空，并聚焦主窗口以便失焦自动关闭
#[tauri::command]
pub(crate) fn set_context_menu_open(
    open: bool,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<ContextMenuLayout, String> {
    ensure_window_label(&window, &["main"])?;

    let (scale, bubble_chat_open, prev_side, prev_width) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.scale,
            guard.bubble_chat_open,
            guard.menu_panel_side,
            guard.menu_panel_width,
        )
    };

    let layout = if open {
        let (side, panel_width) = resolve_menu_panel_layout(&window);
        if side != prev_side || (panel_width - prev_width).abs() > f64::EPSILON {
            {
                let mut guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.menu_panel_side = side;
                guard.menu_panel_width = panel_width;
            }
            apply_main_window_scale(&window, scale, bubble_chat_open);
        }
        {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.menu_open = true;
        }
        ContextMenuLayout {
            side: side.as_str().to_string(),
            panel_width,
        }
    } else {
        collapse_menu_panel(&app, &window);
        ContextMenuLayout::closed()
    };

    refresh_main_window_no_activate(&app);
    if open {
        let _ = window.set_focus();
    }
    Ok(layout)
}
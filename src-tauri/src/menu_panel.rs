//! 右键菜单净空与展开
//!
//! 菜单不能盖住角色：展开时需要在角色旁边为窗口长出一块专属净空，窗口变宽/变高，
//! 收起时再还原。这里集中处理「往哪一侧长、长多少、什么时候收」，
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
    refresh_main_window_no_activate, PetWindowState, MENU_PANEL_EDGE_MARGIN,
    MENU_PANEL_MIN_HEIGHT, MENU_PANEL_WIDTH,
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
/// 同时计算窗口需要补到的高度：菜单约 370 逻辑像素高，而常态窗口只有 330，
/// 因此需要在窗口上方（底边固定，向上生长）补出差额；补多少受「窗口上方到工作区顶部」
/// 的可用空间限制，放不下的部分由菜单自身滚动兜底，绝不把角色顶出屏幕。
pub(crate) fn resolve_menu_panel_layout(
    window: &WebviewWindow,
    pet_scale: f64,
) -> (MenuPanelSide, f64, f64) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return (MenuPanelSide::None, 0.0, 0.0);
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return (MenuPanelSide::None, 0.0, 0.0);
    };

    // 这里有两套完全无关的「缩放」，绝不能混用：
    // - `pet_scale`：角色视觉缩放（0.2–1.8），只影响窗口的逻辑尺寸；
    // - `dpi`：显示器缩放因子，负责物理像素 ↔ 逻辑像素换算。
    // 工作区与窗口位置都是物理像素，因此比较空间必须用 dpi 折算。
    let dpi_scale = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let safe_pet_scale = if pet_scale.is_finite() && pet_scale > 0.0 {
        pet_scale
    } else {
        1.0
    };
    let panel_px = (MENU_PANEL_WIDTH * safe_dpi).round().max(0.0) as i64;
    let margin_px = (MENU_PANEL_EDGE_MARGIN * safe_dpi).round().max(0.0) as i64;

    let area = monitor.work_area();
    let work_left = i64::from(area.position.x);
    let work_top = i64::from(area.position.y);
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
        return (MenuPanelSide::None, 0.0, 0.0);
    }

    // 高度：常态窗口高度与菜单下限的差额，最多补到「窗口上方可用空间」为止
    let normal_height = compute_main_window_logical_size(safe_pet_scale, false, 0.0, 0.0).1;
    let deficit = (MENU_PANEL_MIN_HEIGHT - normal_height).max(0.0);
    let room_above = (i64::from(pos.y) - work_top - margin_px).max(0) as f64 / safe_dpi;
    let min_height = normal_height + deficit.min(room_above);

    (side, MENU_PANEL_WIDTH, min_height)
}

/// 收起右键菜单面板并把窗口尺寸还原（失焦 / 隐藏等被动关闭路径共用）
///
/// 返回是否实际执行了一次尺寸回收（调用方可据此避免重复 apply）。
pub(crate) fn collapse_menu_panel(app: &AppHandle, window: &WebviewWindow) -> bool {
    let state = app.state::<PetWindowState>();
    let (panel_side, panel_width, panel_min_height, menu_open, scale, bubble_chat_open) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.menu_panel_side,
            guard.menu_panel_width,
            guard.menu_panel_min_height,
            guard.menu_open,
            guard.settings.scale,
            guard.bubble_chat_open,
        )
    };

    if !menu_open && panel_width <= 0.0 && panel_min_height <= 0.0 {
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
        guard.menu_panel_min_height = 0.0;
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
        guard.menu_panel_min_height = panel_min_height;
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

    let (side, panel_width, _min_height) = resolve_menu_panel_layout(&window, scale);
    let nominal_width = compute_main_window_logical_size(scale, bubble_chat_open, 0.0, 0.0).0;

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
        let (side, panel_width, panel_min_height) = resolve_menu_panel_layout(&window, scale);
        if side != prev_side || (panel_width - prev_width).abs() > f64::EPSILON {
            {
                let mut guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.menu_panel_side = side;
                guard.menu_panel_width = panel_width;
                guard.menu_panel_min_height = panel_min_height;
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
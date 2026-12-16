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
use crate::window_size::apply_main_window_scale_for_menu_transition;
use crate::{
    compute_main_window_logical_size, ensure_window_label, refresh_main_window_no_activate,
    PetWindowState, MENU_PANEL_EDGE_MARGIN, MENU_PANEL_WIDTH,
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

/// 纯几何决策：按未展开菜单时的名义窗口左右边界决定面板展开侧（优先右侧，其次左侧）
///
/// 若当前已处于展开态，先从当前窗口边界中扣除已展开的 `prev_panel_px`，
/// 防止重复打开或查询预案时因「窗口自身已经占用了右侧净空」而误判翻转到另一侧导致瞬移。
#[allow(clippy::too_many_arguments)]
fn choose_menu_panel_side(
    window_left: i64,
    window_right: i64,
    work_left: i64,
    work_right: i64,
    panel_px: i64,
    margin_px: i64,
    prev_side: MenuPanelSide,
    prev_panel_px: i64,
) -> MenuPanelSide {
    let safe_prev_px = prev_panel_px.max(0);
    let (nominal_left, nominal_right) = match prev_side {
        MenuPanelSide::Right => (window_left, (window_right - safe_prev_px).max(window_left)),
        MenuPanelSide::Left => ((window_left + safe_prev_px).min(window_right), window_right),
        MenuPanelSide::None => (window_left, window_right),
    };
    let room_right = work_right - nominal_right - margin_px;
    let room_left = nominal_left - work_left - margin_px;

    // 面板当前已展开在左侧且左侧净空仍充足时保持左侧粘性，
    // 防止连续右键期间因临界 1~2px 夹紧波动而翻侧横跳。
    if prev_side == MenuPanelSide::Left && safe_prev_px > 0 && room_left >= panel_px {
        return MenuPanelSide::Left;
    }

    if room_right >= panel_px {
        MenuPanelSide::Right
    } else if room_left >= panel_px {
        MenuPanelSide::Left
    } else {
        MenuPanelSide::None
    }
}

/// 计算打开菜单时的面板切换计划（同侧幂等复用，不重复触发缩扩）
#[derive(Debug, Clone, Copy, PartialEq)]
struct MenuOpenPlan {
    side: MenuPanelSide,
    panel_width: f64,
    needs_resize: bool,
}

fn plan_menu_open_transition(
    prev_side: MenuPanelSide,
    prev_width: f64,
    next_side: MenuPanelSide,
    next_width: f64,
) -> MenuOpenPlan {
    let normalized_next_width = if next_side == MenuPanelSide::None {
        0.0
    } else {
        next_width
    };
    let needs_resize =
        next_side != prev_side || (normalized_next_width - prev_width).abs() > f64::EPSILON;
    MenuOpenPlan {
        side: next_side,
        panel_width: normalized_next_width,
        needs_resize,
    }
}

/// 按当前显示器工作区的可用空间决定菜单面板展开侧（优先右侧，其次左侧）
///
/// 只在水平方向申请净空，不改动窗口高度与顶边坐标，避免开/关右键菜单时宠物上下闪烁。
pub(crate) fn resolve_menu_panel_layout(
    window: &WebviewWindow,
    prev_side: MenuPanelSide,
    prev_width: f64,
) -> (MenuPanelSide, f64) {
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
    let prev_panel_px = if prev_width > 0.0 {
        (prev_width * safe_dpi).round().max(0.0) as i64
    } else {
        0
    };
    let margin_px = (MENU_PANEL_EDGE_MARGIN * safe_dpi).round().max(0.0) as i64;

    let area = monitor.work_area();
    let work_left = i64::from(area.position.x);
    let work_right = work_left + i64::from(area.size.width);
    let window_left = i64::from(pos.x);
    let window_right = window_left + i64::from(size.width);

    let side = choose_menu_panel_side(
        window_left,
        window_right,
        work_left,
        work_right,
        panel_px,
        margin_px,
        prev_side,
        prev_panel_px,
    );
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
    let (panel_side, panel_width, scale, bubble_chat_open, collapse_gen) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if !guard.menu_open
            && guard.menu_panel_width <= 0.0
            && guard.menu_panel_side == MenuPanelSide::None
        {
            return false;
        }
        let prev_side = guard.menu_panel_side;
        let prev_width = guard.menu_panel_width;
        let scale = guard.settings.scale;
        let bubble_chat_open = guard.bubble_chat_open;

        // 「菜单打开」标记必须无条件清掉：两侧都放不下时 `panel_width` 恒为 0，
        // 若在这里提前返回，`menu_open` 会永久为 true —— 依赖它的
        // `WS_EX_NOACTIVATE` 防抢焦点与游戏上方保活都会永久失效，只能重启恢复。
        guard.menu_open = false;
        guard.menu_panel_width = 0.0;
        guard.menu_panel_side = MenuPanelSide::None;
        if prev_side == MenuPanelSide::None || prev_width <= 0.0 {
            return false;
        }
        guard.menu_generation = guard.menu_generation.saturating_add(1);
        (
            prev_side,
            prev_width,
            scale,
            bubble_chat_open,
            guard.menu_generation,
        )
    };

    // 按旧面板侧把窗口收回常态尺寸（转换位置计算会固定对侧边缘，角色不会横向跳动）。
    // 若收起期间有并发请求重新展开了新菜单（menu_generation 已变化或 menu_open 为 true），
    // 绝不能把新菜单的 menu_panel_side 回滚到旧侧向。
    let restored = apply_main_window_scale_for_menu_transition(
        window,
        scale,
        bubble_chat_open,
        (panel_side, panel_width),
        (MenuPanelSide::None, 0.0),
    );

    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if guard.menu_generation == collapse_gen && !guard.menu_open && !restored {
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

    let (side, panel_width) = resolve_menu_panel_layout(&window, prev_side, prev_width);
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

    let (scale, bubble_chat_open, prev_open, prev_side, prev_width) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.scale,
            guard.bubble_chat_open,
            guard.menu_open,
            guard.menu_panel_side,
            guard.menu_panel_width,
        )
    };

    let layout = if open {
        let (side, panel_width) = resolve_menu_panel_layout(&window, prev_side, prev_width);
        let plan = plan_menu_open_transition(prev_side, prev_width, side, panel_width);
        let open_gen = {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.menu_generation = guard.menu_generation.saturating_add(1);
            guard.menu_open = true;
            if plan.needs_resize {
                guard.menu_panel_side = plan.side;
                guard.menu_panel_width = plan.panel_width;
            }
            guard.menu_generation
        };
        if plan.needs_resize
            && !apply_main_window_scale_for_menu_transition(
                &window,
                scale,
                bubble_chat_open,
                (prev_side, prev_width),
                (plan.side, plan.panel_width),
            )
        {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            if guard.menu_generation == open_gen {
                guard.menu_open = prev_open;
                guard.menu_panel_side = prev_side;
                guard.menu_panel_width = prev_width;
            }
            return Err("调整右键菜单窗口尺寸失败".to_string());
        }
        ContextMenuLayout {
            side: plan.side.as_str().to_string(),
            panel_width: plan.panel_width,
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

#[cfg(test)]
mod tests {
    use super::{choose_menu_panel_side, plan_menu_open_transition, MenuOpenPlan};
    use crate::window_math::MenuPanelSide;

    #[test]
    fn choose_menu_panel_side_deducts_existing_panel_width_when_already_open() {
        // 工作区 [0, 1000]，未展开窗口 [700, 960] 占 260px，展开右侧 192px 后变成 [700, 1152]（或靠边 [540, 992]）
        // 靠边 [540, 992] 已展开右侧面板 192px：未展开名义窗口为 [540, 800]
        // 若不扣除 prev_panel_px=192，room_right = 1000 - 992 - 10 = -2 < 192 会翻转到左侧；
        // 扣除后 room_right = 1000 - 800 - 10 = 190 < 192 → 试改 [530, 982]（留白 18px）：
        // 扣除后 nominal_right = 790 -> room_right = 1000 - 790 - 10 = 200 >= 192，保持右侧不翻转！
        assert_eq!(
            choose_menu_panel_side(530, 982, 0, 1000, 192, 10, MenuPanelSide::Right, 192),
            MenuPanelSide::Right
        );

        // 左侧已展开态 [10, 462]（名义窗口 [202, 462]，右侧若空间不足则保持左侧）：
        // 假设工作区 [0, 600]，nominal_right=462 -> room_right=128<192，nominal_left=202 -> room_left=192>=192
        assert_eq!(
            choose_menu_panel_side(10, 462, 0, 600, 192, 10, MenuPanelSide::Left, 192),
            MenuPanelSide::Left
        );
    }

    #[test]
    fn right_edge_repeated_right_clicks_stay_sticky_left_across_dpi_and_overhang() {
        // 1920 工作区右侧停靠/贴边（包含透明留白探出 work_right 的情况），覆盖 1.0x/1.25x/1.5x/2.0x DPI
        for dpi in [1.0_f64, 1.25, 1.5, 2.0] {
            let work_right = (1920.0 * dpi).round() as i64;
            let nominal_w = (260.0 * dpi).round() as i64;
            let panel_px = (192.0 * dpi).round() as i64;
            let margin_px = (10.0 * dpi).round() as i64;
            let overhang = (14.0 * dpi).round() as i64;

            // 首次打开：名义窗口右侧探出 work_right 14px，右侧无空间，判定展开到 Left
            let nominal_right = work_right + overhang;
            let nominal_left = nominal_right - nominal_w;
            let first = choose_menu_panel_side(
                nominal_left,
                nominal_right,
                0,
                work_right,
                panel_px,
                margin_px,
                MenuPanelSide::None,
                0,
            );
            assert_eq!(first, MenuPanelSide::Left);

            // 展开 Left 后窗口左边界向左扩宽 panel_px：连续第二次、第三次右键必须稳定保持 Left
            let expanded_left = nominal_left - panel_px;
            let repeated = choose_menu_panel_side(
                expanded_left,
                nominal_right,
                0,
                work_right,
                panel_px,
                margin_px,
                MenuPanelSide::Left,
                panel_px,
            );
            assert_eq!(repeated, MenuPanelSide::Left);
        }

        // 临界边界粘性：已展开 Left 且左侧空间充足时，即使名义窗口被微调向内使得右侧恰好够放，
        // 仍保持 Left 不翻侧；仅当左侧空间确实不足时才允许切到 Right。
        assert_eq!(
            choose_menu_panel_side(500, 952, 0, 1160, 192, 10, MenuPanelSide::Left, 192),
            MenuPanelSide::Left
        );
        assert_eq!(
            choose_menu_panel_side(0, 452, 0, 1000, 192, 10, MenuPanelSide::Left, 192),
            MenuPanelSide::Right
        );
    }

    #[test]
    fn plan_menu_open_transition_skips_resize_when_side_and_width_unchanged() {
        // 右侧边缘连续右键重入：Left(192) -> Left(192) 不触发任何窗口缩扩
        assert_eq!(
            plan_menu_open_transition(MenuPanelSide::Left, 192.0, MenuPanelSide::Left, 192.0),
            MenuOpenPlan {
                side: MenuPanelSide::Left,
                panel_width: 192.0,
                needs_resize: false,
            }
        );

        // 首次展开、跨侧切换与退回 None 必须执行窗口尺寸同步
        assert!(
            plan_menu_open_transition(MenuPanelSide::None, 0.0, MenuPanelSide::Left, 192.0)
                .needs_resize
        );
        assert!(
            plan_menu_open_transition(MenuPanelSide::Left, 192.0, MenuPanelSide::Right, 192.0)
                .needs_resize
        );
        assert_eq!(
            plan_menu_open_transition(MenuPanelSide::Left, 192.0, MenuPanelSide::None, 192.0),
            MenuOpenPlan {
                side: MenuPanelSide::None,
                panel_width: 0.0,
                needs_resize: true,
            }
        );
    }
}
//! 主窗口尺寸与缩放
//!
//! 桌面宠物的窗口尺寸由三件事共同决定：角色缩放、气泡聊天是否展开、右键菜单是否需要净空。
//! 所有尺寸变化都必须「锚定对侧边缘」（角色不横向跳动）并且走原子设置（先算后设，
//! 避免先缩小再放大的闪烁）。
//!
//! 这里只放几何与窗口操作，不碰设置落盘；需要改配置的调用方走 `update_settings_and_apply`。

use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, WebviewWindow};

use crate::game_compat;
use crate::window_math::{compute_menu_panel_transition_position, MenuPanelSide};
use crate::{
    clamp_window_position_inner, pos_trace, PetWindowState, BASE_WINDOW_HEIGHT, BASE_WINDOW_WIDTH,
    BUBBLE_CHAT_EXTRA_HEIGHT, BUBBLE_CHAT_MIN_HEIGHT, BUBBLE_CHAT_MIN_WIDTH, MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
};
/// 计算主窗口在不同缩放、气泡聊天与右键菜单展开状态下的逻辑尺寸
///
/// 菜单面板只在水平方向为角色旁边腾出净空，**绝不改变窗口高度**：
/// 常态最小高度（`MIN_WINDOW_HEIGHT`）已足够容纳完整主菜单；若展开/收起菜单时改动高度，
/// Win32 向上移动窗口顶边与 WebView2 异步重排之间会出现 1~3 帧空窗，导致角色上下闪烁。
pub fn compute_main_window_logical_size(
    scale: f64,
    bubble_chat_open: bool,
    menu_panel_width: f64,
) -> (f64, f64) {
    let normal_w = (BASE_WINDOW_WIDTH * scale).round().max(MIN_WINDOW_WIDTH);
    let normal_h = (BASE_WINDOW_HEIGHT * scale).round().max(MIN_WINDOW_HEIGHT);
    let mut width = normal_w;
    let mut height = normal_h;
    if bubble_chat_open {
        width = width.max(BUBBLE_CHAT_MIN_WIDTH);
        // 气泡聊天高度基于基础缩放高度叠加，并维持既有最小高度下限（440px），
        // 避免常态最小高度提升到 404px 后把气泡窗口异常撑大。
        let bubble_h = ((BASE_WINDOW_HEIGHT * scale).round() + BUBBLE_CHAT_EXTRA_HEIGHT)
            .max(BUBBLE_CHAT_MIN_HEIGHT);
        height = height.max(bubble_h);
    }
    if menu_panel_width > 0.0 {
        // 菜单面板是角色旁边的专属净空：只加宽，不挤压原有角色区域，也不改动窗口高度
        width += menu_panel_width;
    }
    (width, height)
}

/// 将主窗口逻辑尺寸同步到当前缩放、气泡聊天与菜单面板状态
///
/// 角色在屏幕上的位置保持不变：展开 / 收起右键菜单面板时按面板所在侧固定对侧边缘，
/// 其余场景沿用既有的「底部中心锚点」行为。
///
/// 返回窗口尺寸是否**确实**已等于目标值：写入失败时调用方不应再清空轮廓或广播尺寸变化，
/// 否则前端会按错误的布局重排，留下「让位内边距与真实窗口尺寸不一致」的错位。
/// 判定尺寸调整后是否允许关闭鼠标穿透（全屏游戏穿透态下绝不能强设 `set_ignore_cursor_events(false)`）
fn should_disable_ignore_cursor_events(
    passthrough_locked: bool,
    game_fullscreen_active: bool,
    game_compat_behavior: &str,
) -> bool {
    let game_passthrough_active = game_fullscreen_active
        && (game_compat_behavior == "overlay" || game_compat_behavior == "passthrough");
    !passthrough_locked && !game_passthrough_active
}

/// 判断窗口尺寸或 DPI 重整后是否应回退整窗工作区夹紧
///
/// 仅当此前尚未上报过可见内容并集、当前不在用户拖拽中 **且** 本次并非菜单面板展开/收起转换时
/// 才执行整窗夹紧，防止连续开关右键菜单时因旧内容并集尚未重报而把贴边角色强行往屏幕内拽。
fn should_clamp_after_resize(
    had_content_bounds: bool,
    dragging: bool,
    is_menu_panel_transition: bool,
) -> bool {
    !had_content_bounds && !dragging && !is_menu_panel_transition
}

fn panel_width_to_physical(width: f64, safe_dpi: f64) -> u32 {
    if width > 0.0 && width.is_finite() {
        (width * safe_dpi).round().max(0.0) as u32
    } else {
        0
    }
}

pub(crate) fn apply_main_window_scale(
    window: &WebviewWindow,
    scale: f64,
    bubble_chat_open: bool,
) -> bool {
    let state = window.state::<PetWindowState>();
    let (menu_panel_side, menu_panel_width) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.menu_panel_side, guard.menu_panel_width)
    };
    let panel = (menu_panel_side, menu_panel_width);
    apply_main_window_scale_inner(window, scale, bubble_chat_open, panel, panel, false)
}

/// 为菜单面板展开、收起或跨侧切换同步主窗口尺寸，并按转换前后面板状态保持角色锚点不动
pub(crate) fn apply_main_window_scale_for_menu_transition(
    window: &WebviewWindow,
    scale: f64,
    bubble_chat_open: bool,
    prev_panel: (MenuPanelSide, f64),
    next_panel: (MenuPanelSide, f64),
) -> bool {
    apply_main_window_scale_inner(window, scale, bubble_chat_open, prev_panel, next_panel, true)
}

fn apply_main_window_scale_inner(
    window: &WebviewWindow,
    scale: f64,
    bubble_chat_open: bool,
    prev_panel: (MenuPanelSide, f64),
    next_panel: (MenuPanelSide, f64),
    is_menu_panel_transition: bool,
) -> bool {
    let (width, height) =
        compute_main_window_logical_size(scale, bubble_chat_open, next_panel.1);

    // 菜单净空路径（含收起与跨侧切换）优先走「位置 + 尺寸」一次性下发：
    // 分两笔写会留下一帧中间态，表现为角色在开/关菜单瞬间左右闪一下。
    let written = if prev_panel.0 != MenuPanelSide::None || next_panel.0 != MenuPanelSide::None {
        resize_window_atomically(window, width, height, prev_panel, next_panel)
            || resize_window_stepped(window, width, height, prev_panel, next_panel)
    } else {
        resize_window_stepped(window, width, height, prev_panel, next_panel)
    };

    if !written || !window_size_matches(window, width, height) {
        pos_trace(
            "resize-failed",
            &format!(
                "target={width}x{height} written={written} actual={:?}",
                window
                    .outer_size()
                    .map(|size| (size.width, size.height))
                    .ok()
            ),
        );
        return false;
    }

    // 尺寸变化后旧的轮廓 / 内容坐标已失效：先记录是否有内容并集再清空。
    // 若此前存在可见内容并集、正处于拖拽中或本次为菜单净空切换，则不做整窗夹紧
    // （避免打断跨屏拖拽或把贴边角色往屏幕内拽），交由前端按新布局重新上报后夹紧；
    // 否则回退整窗夹紧保证窗口不越界。
    let state = window.state::<PetWindowState>();
    let had_content_bounds = state.has_content_bounds();
    let passthrough_locked = state.invalidate_rects_on_resize();

    let (dragging, game_fullscreen_active, game_compat_behavior) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.dragging,
            guard.game_fullscreen_active,
            guard.settings.game_compat_behavior.clone(),
        )
    };
    if should_clamp_after_resize(had_content_bounds, dragging, is_menu_panel_transition) {
        let _ = clamp_window_position_inner(window);
    }

    if should_disable_ignore_cursor_events(
        passthrough_locked,
        game_fullscreen_active,
        &game_compat_behavior,
    ) && window.set_ignore_cursor_events(false).is_ok()
    {
        state.set_last_cursor_ignored(Some(false));
    }
    let _ = window.emit("pet:main-window-resized", ());
    true
}

/// 分步写入窗口尺寸与位置（先尺寸、后位置），任一步失败返回 `false`
///
/// 取不到当前几何信息时直接放弃本次改动：否则窗口会以左上角为锚变大，
/// 角色在屏幕上一次性偏移且没有纠正路径。
fn resize_window_stepped(
    window: &WebviewWindow,
    width: f64,
    height: f64,
    prev_panel: (MenuPanelSide, f64),
    next_panel: (MenuPanelSide, f64),
) -> bool {
    let (Ok(pos), Ok(old_size)) = (window.outer_position(), window.outer_size()) else {
        return false;
    };
    if window
        .set_size(Size::Logical(LogicalSize::new(width, height)))
        .is_err()
    {
        return false;
    }
    let Ok(new_size) = window.outer_size() else {
        return false;
    };
    let dpi_scale = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let prev_panel_px = (prev_panel.0, panel_width_to_physical(prev_panel.1, safe_dpi));
    let next_panel_px = (next_panel.0, panel_width_to_physical(next_panel.1, safe_dpi));
    let (next_x, next_y) = compute_menu_panel_transition_position(
        pos.x,
        pos.y,
        (old_size.width, old_size.height),
        (new_size.width, new_size.height),
        prev_panel_px,
        next_panel_px,
    );
    if next_x == pos.x && next_y == pos.y {
        return true;
    }
    window
        .set_position(Position::Physical(PhysicalPosition::new(next_x, next_y)))
        .is_ok()
}

/// 校验窗口当前外框尺寸是否与目标逻辑尺寸一致（允许 2px 取整误差）
fn window_size_matches(window: &WebviewWindow, logical_width: f64, logical_height: f64) -> bool {
    let Ok(size) = window.outer_size() else {
        return false;
    };
    let dpi = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi.is_finite() && dpi > 0.0 {
        dpi
    } else {
        1.0
    };
    let expected_w = (logical_width * safe_dpi).round();
    let expected_h = (logical_height * safe_dpi).round();
    (f64::from(size.width) - expected_w).abs() <= 2.0
        && (f64::from(size.height) - expected_h).abs() <= 2.0
}

/// 以单次 `SetWindowPos` 同时下发位置与尺寸（消除中间帧）
///
/// 逻辑尺寸需按当前显示器 DPI 折算成物理像素，并补上「外框 - 客户区」的差值：
/// `SetWindowPos` 作用于窗口外框，而目标尺寸是客户区尺寸，二者在有边框或阴影时并不相等。
/// 无法取得窗口几何信息时返回 `false`，调用方退回分步实现。
fn resize_window_atomically(
    window: &WebviewWindow,
    width: f64,
    height: f64,
    prev_panel: (MenuPanelSide, f64),
    next_panel: (MenuPanelSide, f64),
) -> bool {
    let (Ok(pos), Ok(outer_size), Ok(inner_size)) = (
        window.outer_position(),
        window.outer_size(),
        window.inner_size(),
    ) else {
        return false;
    };
    let dpi_scale = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let frame_w = i32::try_from(outer_size.width).unwrap_or(0)
        - i32::try_from(inner_size.width).unwrap_or(0);
    let frame_h = i32::try_from(outer_size.height).unwrap_or(0)
        - i32::try_from(inner_size.height).unwrap_or(0);
    let new_width = ((width * safe_dpi).round() as i32).max(1) + frame_w;
    let new_height = ((height * safe_dpi).round() as i32).max(1) + frame_h;
    let prev_panel_px = (prev_panel.0, panel_width_to_physical(prev_panel.1, safe_dpi));
    let next_panel_px = (next_panel.0, panel_width_to_physical(next_panel.1, safe_dpi));
    let (next_x, next_y) = compute_menu_panel_transition_position(
        pos.x,
        pos.y,
        (outer_size.width, outer_size.height),
        (new_width.max(1) as u32, new_height.max(1) as u32),
        prev_panel_px,
        next_panel_px,
    );

    if next_x == pos.x
        && next_y == pos.y
        && new_width == outer_size.width as i32
        && new_height == outer_size.height as i32
    {
        return true;
    }

    game_compat::set_window_bounds_atomic(window, next_x, next_y, new_width, new_height)
}

#[cfg(test)]
mod tests {
    use super::{should_clamp_after_resize, should_disable_ignore_cursor_events};

    #[test]
    fn game_fullscreen_passthrough_prevents_disabling_ignore_cursor_events() {
        assert!(!should_disable_ignore_cursor_events(false, true, "overlay"));
        assert!(!should_disable_ignore_cursor_events(false, true, "passthrough"));
        assert!(!should_disable_ignore_cursor_events(true, false, "overlay"));
        assert!(should_disable_ignore_cursor_events(false, true, "hide"));
        assert!(should_disable_ignore_cursor_events(false, false, "overlay"));
    }

    #[test]
    fn resize_clamp_skips_when_content_bounds_present_or_dragging() {
        assert!(should_clamp_after_resize(false, false, false));
        assert!(!should_clamp_after_resize(true, false, false));
        assert!(!should_clamp_after_resize(false, true, false));
        assert!(!should_clamp_after_resize(true, true, false));
        // 菜单面板展开/收起/跨侧转换期间绝不能退回整窗夹紧，防止把贴边宠物往屏幕内推
        assert!(!should_clamp_after_resize(false, false, true));
        assert!(!should_clamp_after_resize(true, false, true));
    }
}

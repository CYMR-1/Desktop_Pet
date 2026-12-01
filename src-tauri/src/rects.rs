//! 热区与轮廓上报命令
//!
//! 前端按可见帧的 alpha 轮廓算出交互热区、角色本体轮廓与「可见内容并集」，
//! 分三条命令上报给后端。三者用途不同，不能互相替代：
//!
//! - `rects`：决定透明区域是否穿透（命中才拦截点击）；
//! - `visual_bounds`：决定撞边与贴边落位（按角色本体，不含尾迹粒子）；
//! - `content_bounds`：决定窗口夹紧边界（角色 + 聊天界面 / 右键菜单的并集）。
//!
//! 每条上报都带「布局基准」，布局一变旧数据立即作废，避免用上一套尺寸算出的坐标继续夹紧。

use std::sync::Arc;

use tauri::{State, WebviewWindow};

use crate::window_math::InteractiveRect;
use crate::{ensure_window_label, LayoutKey, PetWindowState};
/// 更新前端交互热区（宠物本体、气泡、右键菜单）
#[tauri::command]
pub(crate) fn update_interactive_rects(
    rects: Vec<InteractiveRect>,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.rects = Arc::new(rects);
    Ok(())
}

/// 更新角色实际轮廓在窗口内的逻辑区域（用于碰撞与贴边判定，替代整块透明窗口）
///
/// 前端根据贴图 alpha 通道计算内容包围盒后上报；传入 `None` 表示回退到整窗内容尺寸
/// （例如视频渲染或遮罩计算失败时）。
#[tauri::command]
pub(crate) fn update_pet_visual_bounds(
    bounds: Option<InteractiveRect>,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    // 先取几何信息再进锁：窗口查询需要主线程派发，持锁等待会与主线程事件处理器交叉阻塞
    let layout_key = LayoutKey::from_window(&window);
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // 记录上报时的布局基准：窗口尺寸或 DPI 一旦变化，旧轮廓必须整体作废
    guard.visual_bounds_key = layout_key;
    guard.visual_bounds = match bounds {
        Some(rect)
            if rect.x.is_finite()
                && rect.y.is_finite()
                && rect.width.is_finite()
                && rect.height.is_finite()
                && rect.width > 0.0
                && rect.height > 0.0 =>
        {
            Some(rect)
        }
        _ => None,
    };
    Ok(())
}

/// 更新当前可见内容并集区域（角色 + 气泡聊天界面 / 右键菜单），用于窗口夹紧
///
/// 与角色轮廓分开上报：贴边允许窗口透明留白越界，但展开的聊天界面 / 菜单
/// 必须完整留在工作区内，否则会被屏幕边缘裁掉。普通台词浮层不计入并集，
/// 避免宠物贴边说话时被反复往屏幕内推。
#[tauri::command]
pub(crate) fn update_window_content_bounds(
    bounds: Option<InteractiveRect>,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    // 同上：先取几何信息再进锁
    let layout_key = LayoutKey::from_window(&window);
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // 内容并集必须带着「测量时的布局基准」一起存，避免用旧布局夹紧窗口
    guard.content_bounds_key = layout_key;
    guard.content_bounds = match bounds {
        Some(rect)
            if rect.x.is_finite()
                && rect.y.is_finite()
                && rect.width.is_finite()
                && rect.height.is_finite()
                && rect.width > 0.0
                && rect.height > 0.0 =>
        {
            Some(rect)
        }
        _ => None,
    };
    Ok(())
}

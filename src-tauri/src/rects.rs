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

/// 校验前端上报轮廓时的逻辑视口尺寸是否与后端当前客户区一致
///
/// 当主窗口刚发生缩扩而 WebView2 仍停留在旧视口重排前时，前端量到的 `imageBox` 与 `contentBounds`
/// 属于过期坐标系；若直接打上新 `LayoutKey` 会污染后续夹紧。误差容忍 `3.0` 逻辑像素以吸收 DPI 取整。
pub(crate) fn is_viewport_size_consistent(
    viewport: Option<(f64, f64)>,
    layout_key: Option<LayoutKey>,
) -> bool {
    let Some((vw, vh)) = viewport else {
        return true;
    };
    if !vw.is_finite() || !vh.is_finite() || vw <= 0.0 || vh <= 0.0 {
        return false;
    }
    let Some(key) = layout_key else {
        return false;
    };
    let safe_scale = if key.scale_factor.is_finite() && key.scale_factor > 0.0 {
        key.scale_factor
    } else {
        1.0
    };
    let expected_w = f64::from(key.width) / safe_scale;
    let expected_h = f64::from(key.height) / safe_scale;
    (vw - expected_w).abs() <= 3.0 && (vh - expected_h).abs() <= 3.0
}

/// 更新角色实际轮廓在窗口内的逻辑区域（用于碰撞与贴边判定，替代整块透明窗口）
///
/// 前端根据贴图 alpha 通道计算内容包围盒后上报；传入 `None` 表示回退到整窗内容尺寸
/// （例如视频渲染或遮罩计算失败时）。若携带的逻辑视口尺寸与当前窗口不一致则直接丢弃。
#[tauri::command]
pub(crate) fn update_pet_visual_bounds(
    bounds: Option<InteractiveRect>,
    viewport_width: Option<f64>,
    viewport_height: Option<f64>,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    // 先取几何信息再进锁：窗口查询需要主线程派发，持锁等待会与主线程事件处理器交叉阻塞
    let layout_key = LayoutKey::from_window(&window);
    if !is_viewport_size_consistent(viewport_width.zip(viewport_height), layout_key) {
        return Ok(());
    }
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

/// 更新当前可见内容并集区域（角色 + 气泡聊天界面），用于窗口夹紧
///
/// 与角色轮廓分开上报：贴边允许窗口透明留白越界，但展开的聊天界面
/// 必须完整留在工作区内，否则会被屏幕边缘裁掉。普通台词浮层不计入并集，
/// 避免宠物贴边说话时被反复往屏幕内推。若携带的视口尺寸与当前窗口不一致则拒绝写入并返回 `false`。
#[tauri::command]
pub(crate) fn update_window_content_bounds(
    bounds: Option<InteractiveRect>,
    viewport_width: Option<f64>,
    viewport_height: Option<f64>,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<bool, String> {
    ensure_window_label(&window, &["main"])?;
    // 同上：先取几何信息再进锁
    let layout_key = LayoutKey::from_window(&window);
    if !is_viewport_size_consistent(viewport_width.zip(viewport_height), layout_key) {
        return Ok(false);
    }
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
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::is_viewport_size_consistent;
    use crate::LayoutKey;

    #[test]
    fn viewport_size_check_rejects_stale_expanded_viewport_and_allows_dpi_rounding() {
        let key_260 = Some(LayoutKey {
            width: 390,
            height: 606,
            scale_factor: 1.5,
        });

        // 未传视口时保持向后兼容放行
        assert!(is_viewport_size_consistent(None, key_260));
        // 与当前客户区一致（260×404）及 2~3px DPI 取整误差内放行
        assert!(is_viewport_size_consistent(Some((260.0, 404.0)), key_260));
        assert!(is_viewport_size_consistent(Some((262.0, 402.0)), key_260));

        // 过期视口（例如窗口已缩回 260 宽而前端仍停留在 452 宽）必须拦截
        assert!(!is_viewport_size_consistent(Some((452.0, 404.0)), key_260));
        assert!(!is_viewport_size_consistent(Some((260.0, 404.0)), None));
        assert!(!is_viewport_size_consistent(Some((f64::NAN, 404.0)), key_260));
        assert!(!is_viewport_size_consistent(Some((0.0, 404.0)), key_260));
    }
}

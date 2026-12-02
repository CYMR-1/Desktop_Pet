//! 窗口位置换算与夹紧
//!
//! 这里处理「角色可视区域 → 窗口位置」的坐标换算与工作区夹紧。两个容易踩的点：
//!
//! 1. **两套坐标基准**：前端上报的是窗口内布局像素，Rust 侧操作的是屏幕物理像素，
//!    两者之间既有 DPI 折算，也有「轮廓包围盒 → 窗口外框」的偏移，必须走同一套映射；
//! 2. **夹紧只允许叠加越界位移**，不得重算绝对坐标；内容本来就在工作区内时修正量必须是零，
//!    否则会把角色一点点推走（表现为「宠物自己越飘越偏」）。
//!
//! 设置 `PET_POS_TRACE` 环境变量（指向日志文件）可打开坐标追踪。

use tauri::{Manager, PhysicalPosition, Position, WebviewWindow};

use crate::window_math::{
    is_correction_sane, should_apply_position_change, visual_correction_to_work_area,
    visual_rect_physical, InteractiveRect, PhysicalBounds,
};
use crate::{reset_pet_position_inner, LayoutKey, PetWindowState};
/// 用于排查「角色自行漂移」这类只在真机上复现的问题：每次窗口夹紧、漫步、落盘与
/// 恢复都会记录完整的坐标输入输出。未设置环境变量时只做一次读取，零副作用。
pub(crate) fn pos_trace(tag: &str, message: &str) {
    let Ok(path) = std::env::var("PET_POS_TRACE") else {
        return;
    };
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        use std::io::Write;
        let _ = writeln!(file, "[{tag}] {message}");
    }
}

/// 角色可视区域的物理映射：可视矩形 + 客户区/窗口坐标偏移
pub(crate) struct VisualMapping {
    pub(crate) visual: PhysicalBounds,
    inner_x: i32,
    inner_y: i32,
    offset_x: i32,
    offset_y: i32,
}

/// 根据窗口当前位置与前端上报的逻辑轮廓，计算物理可视矩形
pub(crate) fn resolve_visual_mapping(
    window: &WebviewWindow,
    scale: f64,
    bounds: InteractiveRect,
) -> Result<VisualMapping, String> {
    let outer_pos = window.outer_position().map_err(|err| err.to_string())?;
    let inner_pos = window.inner_position().map_err(|err| err.to_string())?;
    Ok(VisualMapping {
        visual: visual_rect_physical(inner_pos.x, inner_pos.y, scale, &bounds),
        inner_x: inner_pos.x,
        inner_y: inner_pos.y,
        offset_x: inner_pos.x - outer_pos.x,
        offset_y: inner_pos.y - outer_pos.y,
    })
}

/// 由目标可视矩形位置反推窗口外框位置
pub(crate) fn mapping_window_position(mapping: &VisualMapping, visual_x: i32, visual_y: i32) -> (i32, i32) {
    let inner_x = visual_x - (mapping.visual.x - mapping.inner_x);
    let inner_y = visual_y - (mapping.visual.y - mapping.inner_y);
    (inner_x - mapping.offset_x, inner_y - mapping.offset_y)
}

/// 根据内容并集 / 角色轮廓 / 客户区物理尺寸解析用于夹紧的屏幕物理矩形
///
/// 关键约束：`inner_size` 已经是显示器物理像素，回退到整窗夹紧时绝不能再乘一次 DPI，
/// 否则在 125%–200% 高 DPI 下参考矩形会被双重放大，误把靠近底边的宠物猛拽向上。
pub(crate) fn resolve_clamp_visual_bounds(
    outer_pos: (i32, i32),
    inner_pos: (i32, i32),
    inner_size: (u32, u32),
    safe_scale: f64,
    content_bounds: Option<InteractiveRect>,
    visual_bounds: Option<InteractiveRect>,
) -> (PhysicalBounds, InteractiveRect, &'static str) {
    let scale = if safe_scale.is_finite() && safe_scale > 0.0 {
        safe_scale
    } else {
        1.0
    };
    let (reference, reference_kind, visual) = match (content_bounds, visual_bounds) {
        (Some(bounds), _) => {
            let physical = logical_rect_to_physical_bounds(outer_pos, inner_pos, scale, &bounds);
            (bounds, "content", physical)
        }
        (None, Some(bounds)) => {
            let physical = logical_rect_to_physical_bounds(outer_pos, inner_pos, scale, &bounds);
            (bounds, "visual", physical)
        }
        (None, None) => {
            // `inner_size` 本身即物理像素：物理边界直接取实测值，日志逻辑尺寸按 DPI 反推
            let logical_fallback = InteractiveRect {
                x: 0.0,
                y: 0.0,
                width: f64::from(inner_size.0) / scale,
                height: f64::from(inner_size.1) / scale,
            };
            let physical_fallback = PhysicalBounds {
                x: inner_pos.0,
                y: inner_pos.1,
                width: inner_size.0.max(1),
                height: inner_size.1.max(1),
            };
            (logical_fallback, "window", physical_fallback)
        }
    };
    (visual, reference, reference_kind)
}

/// 把客户区内的逻辑矩形换算成屏幕坐标系下的物理边界（由同一次 inner/outer 读数推出）
fn logical_rect_to_physical_bounds(
    outer_pos: (i32, i32),
    inner_pos: (i32, i32),
    safe_scale: f64,
    reference: &InteractiveRect,
) -> PhysicalBounds {
    let offset_x = f64::from(inner_pos.0 - outer_pos.0) + reference.x * safe_scale;
    let offset_y = f64::from(inner_pos.1 - outer_pos.1) + reference.y * safe_scale;
    PhysicalBounds {
        x: (f64::from(outer_pos.0) + offset_x).round() as i32,
        y: (f64::from(outer_pos.1) + offset_y).round() as i32,
        width: (reference.width * safe_scale).round().max(1.0) as u32,
        height: (reference.height * safe_scale).round().max(1.0) as u32,
    }
}

/// 内部夹紧主窗口位置到当前显示器工作区内部
///
/// 设计约束（位置自移动防护）：
/// 1. 只计算「越界了多少」并按该位移量平移窗口，绝不重新推导绝对坐标，
///    避免任何坐标空间换算误差被写进窗口位置；
/// 2. 内容完全在工作区内时修正量为 0，函数严格无操作；
/// 3. 上报的轮廓若与当前客户区尺寸不匹配（窗口刚缩放 / 刚恢复），直接放弃本次夹紧；
/// 4. 修正量超过半个窗口时判定为脏数据（旧布局坐标），同样放弃，防止角色被瞬移。
pub(crate) fn clamp_window_position_inner(window: &WebviewWindow) -> Result<(), String> {
    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    // 位置、尺寸、缩放一次性读取，后续全部基于这份读数，避免多次读取之间窗口被改动
    let pos = window.outer_position().map_err(|err| err.to_string())?;
    let outer_size = window.outer_size().map_err(|err| err.to_string())?;
    let inner_size = window.inner_size().map_err(|err| err.to_string())?;
    let inner_pos = window.inner_position().map_err(|err| err.to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
    let area = monitor.work_area();
    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };

    let state = window.state::<PetWindowState>();
    let layout_key = LayoutKey {
        width: inner_size.width,
        height: inner_size.height,
        scale_factor: safe_scale,
    };
    let content_bounds = state.snapshot_content_bounds(layout_key);
    let visual_bounds = state.snapshot_visual_bounds(layout_key);

    // 夹紧基准：优先用可见内容并集，其次角色轮廓，最后才退到整个客户区（避免高 DPI 双重缩放）
    let (visual, reference, reference_kind) = resolve_clamp_visual_bounds(
        (pos.x, pos.y),
        (inner_pos.x, inner_pos.y),
        (inner_size.width, inner_size.height),
        safe_scale,
        content_bounds,
        visual_bounds,
    );

    let (correction_x, correction_y) = visual_correction_to_work_area(visual, area_bounds);
    let target = (pos.x + correction_x, pos.y + correction_y);

    // 只接受「小幅修正」：内容本来就在工作区内时修正量为 0，天然不移动
    let changed = should_apply_position_change((pos.x, pos.y), target);
    let sane = is_correction_sane((pos.x, pos.y), target, outer_size.width.max(outer_size.height));
    let applied = changed && sane;

    pos_trace(
        "clamp",
        &format!(
            "outer=({},{}) outer_size={}x{} inner_size={}x{} kind={} ref=({:.1},{:.1} {:.1}x{:.1}) visual=({},{} {}x{}) correction=({},{}) area=({},{} {}x{}) scale={} -> ({},{}) changed={} sane={} applied={}",
            pos.x,
            pos.y,
            outer_size.width,
            outer_size.height,
            inner_size.width,
            inner_size.height,
            reference_kind,
            reference.x,
            reference.y,
            reference.width,
            reference.height,
            visual.x,
            visual.y,
            visual.width,
            visual.height,
            correction_x,
            correction_y,
            area_bounds.x,
            area_bounds.y,
            area_bounds.width,
            area_bounds.height,
            safe_scale,
            target.0,
            target.1,
            changed,
            sane,
            applied
        ),
    );

    if !sane {
        // 脏数据不该被静默吞掉：留下明确线索，方便下次排查坐标来源
        pos_trace(
            "clamp-rejected",
            &format!(
                "correction=({correction_x},{correction_y}) exceeds window size {}x{}",
                outer_size.width, outer_size.height
            ),
        );

        // 拒绝移动的副作用是「角色可能已经完全跑到屏幕外」（例如拔掉副屏、改分辨率）。
        // 这种情况不再靠夹紧硬拽，而是走一次显式的归位，落到工作区右下角可见处。
        let left = i64::from(pos.x).max(i64::from(area_bounds.x));
        let top = i64::from(pos.y).max(i64::from(area_bounds.y));
        let right = (i64::from(pos.x) + i64::from(outer_size.width))
            .min(i64::from(area_bounds.x) + i64::from(area_bounds.width));
        let bottom = (i64::from(pos.y) + i64::from(outer_size.height))
            .min(i64::from(area_bounds.y) + i64::from(area_bounds.height));
        if right - left < 32 || bottom - top < 32 {
            pos_trace("clamp-reset", "window lost outside work area, resetting");
            return reset_pet_position_inner(&window.app_handle().clone());
        }
    }

    if applied {
        window
            .set_position(Position::Physical(PhysicalPosition::new(target.0, target.1)))
            .map_err(|err| err.to_string())?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::resolve_clamp_visual_bounds;
    use crate::window_math::{visual_correction_to_work_area, InteractiveRect, PhysicalBounds};

    #[test]
    fn window_fallback_does_not_double_scale_on_high_dpi() {
        // 逻辑 260×404 窗口在 1.5x 与 2.0x DPI 下的物理客户区尺寸
        for (dpi, inner_size) in [(1.0, (260u32, 404u32)), (1.5, (390, 606)), (2.0, (520, 808))] {
            // 窗口底部正好贴住 1440px 高工作区下边缘
            let area = PhysicalBounds {
                x: 0,
                y: 0,
                width: 2560,
                height: 1440,
            };
            let pos_y = area.height as i32 - inner_size.1 as i32;
            let (visual, logical_ref, kind) = resolve_clamp_visual_bounds(
                (1000, pos_y),
                (1000, pos_y),
                inner_size,
                dpi,
                None,
                None,
            );
            assert_eq!(kind, "window");
            // 物理尺寸必须等于真实客户区，不得再次乘以 DPI
            assert_eq!(
                visual,
                PhysicalBounds {
                    x: 1000,
                    y: pos_y,
                    width: inner_size.0,
                    height: inner_size.1,
                }
            );
            assert!((logical_ref.width - 260.0).abs() < 0.01);
            assert!((logical_ref.height - 404.0).abs() < 0.01);
            // 贴在底边工作区内时修正量必须严格为 0，绝不能把宠物往上拽
            assert_eq!(visual_correction_to_work_area(visual, area), (0, 0));
        }
    }

    #[test]
    fn content_and_visual_bounds_scale_from_logical_to_physical() {
        let content = InteractiveRect {
            x: 20.0,
            y: 100.0,
            width: 180.0,
            height: 200.0,
        };
        let (visual, _, kind) = resolve_clamp_visual_bounds(
            (500, 300),
            (500, 300),
            (390, 606),
            1.5,
            Some(content),
            None,
        );
        assert_eq!(kind, "content");
        assert_eq!(
            visual,
            PhysicalBounds {
                x: 530,
                y: 450,
                width: 270,
                height: 300,
            }
        );
    }
}

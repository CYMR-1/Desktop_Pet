use serde::Deserialize;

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

/// 无边框透明窗口在 Windows 上不可见的外框余量（物理像素）
///
/// `outer_size()` 返回的是含窗口边框的尺寸，但窗口无边框 + 透明时，
/// 这块余量不可见；若仍按 `outer_size` 夹紧，宠物贴图会被允许越过可见工作区边缘，
/// 而拖拽过程中系统又在窗口边界处反复改写坐标，最终表现为「贴边抖动」。
/// 这里统一把夹紧与漫步判边改用「可见内容尺寸」，避免两套坐标系互相拉扯。
pub const BORDERLESS_SHADOW_MARGIN: u32 = 8;

/// 将窗口外框尺寸换算为实际可见内容尺寸（不再向外扩展，仅作为夹紧基准）
pub fn visible_content_size(outer_width: u32, outer_height: u32) -> (u32, u32) {
    (
        outer_width.saturating_sub(BORDERLESS_SHADOW_MARGIN).max(1),
        outer_height.saturating_sub(BORDERLESS_SHADOW_MARGIN).max(1),
    )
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

/// 将前端上报的角色可视区域（窗口内逻辑像素）换算为窗口坐标下的物理像素矩形
///
/// 角色贴图四周存在透明留白，碰撞与贴边应以角色实际轮廓（可视区域）为基准，
/// 而不是整块透明窗口，因此需要按当前 DPI 缩放在物理坐标系中还原该矩形。
pub fn visual_rect_physical(
    window_x: i32,
    window_y: i32,
    scale: f64,
    bounds: &InteractiveRect,
) -> PhysicalBounds {
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
    let width = (bounds.width * safe_scale).max(1.0).round() as u32;
    let height = (bounds.height * safe_scale).max(1.0).round() as u32;
    PhysicalBounds {
        x: (f64::from(window_x) + bounds.x * safe_scale).round() as i32,
        y: (f64::from(window_y) + bounds.y * safe_scale).round() as i32,
        width,
        height,
    }
}

/// 以可视区域为基准夹紧窗口：可视区域贴住工作区边缘，窗口透明留白允许越界
///
/// 返回窗口左上角的物理坐标；`visual` 必须与 `window` 同一坐标系且尺寸一致。
pub fn clamp_window_by_visual(
    window: PhysicalBounds,
    visual: PhysicalBounds,
    work_area: PhysicalBounds,
) -> (i32, i32) {
    let (visual_x, visual_y) = clamp_position_to_work_area(visual, work_area);
    let offset_x = visual.x - window.x;
    let offset_y = visual.y - window.y;
    (visual_x - offset_x, visual_y - offset_y)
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

/// 窗口尺寸变化时保持底部中心点物理坐标不变，计算新的左上角物理位置
pub fn compute_anchored_resize_position(
    current_x: i32,
    current_y: i32,
    old_size: (u32, u32),
    new_size: (u32, u32),
) -> (i32, i32) {
    let delta_w = i64::from(new_size.0) - i64::from(old_size.0);
    let delta_h = i64::from(new_size.1) - i64::from(old_size.1);
    let next_x = i64::from(current_x) - delta_w / 2;
    let next_y = i64::from(current_y) - delta_h;
    (
        i32::try_from(next_x).unwrap_or(current_x),
        i32::try_from(next_y).unwrap_or(current_y),
    )
}

/// 贴边吸附阈值（物理像素）：当窗口离边缘已进入该范围时直接吸附到边界
pub const EDGE_SNAP_TOLERANCE_PX: i32 = 2;

/// 判断夹紧结果是否真的造成位置变化（用于抑制「已贴边仍反复写坐标」的抖动）
///
/// 只有当目标坐标与当前坐标的差值超过吸附容差时才认为需要移动。
/// 拖拽贴边时系统可能给出相距 1~2px 的抖动坐标，若不设容差，
/// 每帧都会触发一次 `set_position`，表现为贴边位置快速闪烁。
pub fn should_apply_position_change(current: (i32, i32), next: (i32, i32)) -> bool {
    (current.0 - next.0).abs() > EDGE_SNAP_TOLERANCE_PX
        || (current.1 - next.1).abs() > EDGE_SNAP_TOLERANCE_PX
}

#[cfg(test)]
mod tests {
    use super::{
        clamp_position_to_work_area, clamp_window_by_visual, compute_anchored_resize_position,
        compute_walk_step, is_point_in_rects, should_apply_position_change, visible_content_size,
        visual_rect_physical, InteractiveRect, PhysicalBounds, BORDERLESS_SHADOW_MARGIN,
        EDGE_SNAP_TOLERANCE_PX,
    };

    #[test]
    fn visible_content_size_never_extends_beyond_outer_size() {
        // 减掉不可见外框后仍为正数
        assert_eq!(visible_content_size(260, 330), (252, 322));
        // 极小窗口不会退化为 0，避免夹紧时除零或全屏吸附
        assert_eq!(visible_content_size(BORDERLESS_SHADOW_MARGIN, 1), (1, 1));
        let (w, h) = visible_content_size(1920, 1080);
        assert!(w < 1920 && h < 1080);
    }

    #[test]
    fn edge_snap_tolerance_suppresses_micro_position_jitter() {
        // 完全一致：不必再写位置
        assert!(!should_apply_position_change((740, 400), (740, 400)));
        // 1~2px 抖动：落在吸附容差内，抑制重复 set_position，消除贴边闪烁
        assert!(!should_apply_position_change((740, 400), (739, 400)));
        assert!(!should_apply_position_change((740, 400), (740, 402)));
        assert!(!should_apply_position_change((740, 400), (742, 398)));
        // 超过容差的真实位移仍要生效
        assert!(should_apply_position_change((740, 400), (735, 400)));
        assert!(should_apply_position_change((740, 400), (740, 410)));
        assert_eq!(EDGE_SNAP_TOLERANCE_PX, 2);
    }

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
    fn visual_rect_physical_scales_logical_bounds() {
        let bounds = InteractiveRect {
            x: 30.0,
            y: 40.0,
            width: 100.0,
            height: 120.0,
        };
        let physical = visual_rect_physical(100, 200, 1.5, &bounds);
        assert_eq!(physical.x, 145);
        assert_eq!(physical.y, 260);
        assert_eq!(physical.width, 150);
        assert_eq!(physical.height, 180);

        // 非法缩放因子回退为 1.0，避免除零/NaN
        let fallback = visual_rect_physical(0, 0, 0.0, &bounds);
        assert_eq!(fallback.x, 30);
        assert_eq!(fallback.y, 40);
        assert_eq!(fallback.width, 100);
        assert_eq!(fallback.height, 120);
    }

    #[test]
    fn clamp_window_by_visual_keeps_character_inside_work_area() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1000,
            height: 800,
        };
        // 窗口已越过右边界，但角色可视区域也超出：应回退到角色右缘贴住 1000
        let window = PhysicalBounds {
            x: 900,
            y: 100,
            width: 260,
            height: 330,
        };
        let visual = PhysicalBounds {
            x: 960,
            y: 150,
            width: 110,
            height: 200,
        };
        assert_eq!(clamp_window_by_visual(window, visual, area), (830, 100));

        // 角色未越界时保持原位
        let inside = PhysicalBounds {
            x: 500,
            y: 150,
            width: 110,
            height: 200,
        };
        assert_eq!(clamp_window_by_visual(window, inside, area), (900, 100));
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
    fn compute_anchored_resize_position_keeps_bottom_center_across_scales_and_monitors() {
        // 放大窗口：左移宽度差一半、上移高度差
        assert_eq!(
            compute_anchored_resize_position(1000, 700, (260, 330), (320, 440)),
            (970, 590)
        );

        // 缩小窗口：右移宽度差一半、下移高度差
        assert_eq!(
            compute_anchored_resize_position(970, 590, (320, 440), (260, 330)),
            (1000, 700)
        );

        // 副屏负坐标场景
        assert_eq!(
            compute_anchored_resize_position(-800, -120, (260, 330), (280, 440)),
            (-810, -230)
        );
    }
}

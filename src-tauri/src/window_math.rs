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

#[cfg(test)]
mod tests {
    use super::{
        clamp_position_to_work_area, compute_anchored_resize_position, compute_walk_step,
        is_point_in_rects, InteractiveRect, PhysicalBounds,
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

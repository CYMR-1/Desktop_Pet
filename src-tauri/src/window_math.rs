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

/// 右键菜单面板相对窗口的展开方向
///
/// 菜单不再覆盖角色本体，而是让窗口在角色旁边长出一块专属面板区域：
/// 面板侧固定窗口的对侧边缘，因此角色在屏幕上的位置保持不变。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MenuPanelSide {
    /// 面板展开在窗口左侧（窗口扩展时固定右边缘）
    Left,
    /// 面板展开在窗口右侧（窗口扩展时固定左边缘）
    Right,
    /// 两侧空间都不足，不展开面板（退回「菜单盖住角色」的旧行为）
    #[default]
    None,
}

impl MenuPanelSide {
    /// 对外序列化与前端通信使用的稳定标识
    pub fn as_str(self) -> &'static str {
        match self {
            MenuPanelSide::Left => "left",
            MenuPanelSide::Right => "right",
            MenuPanelSide::None => "none",
        }
    }
}

/// 计算菜单面板展开 / 收起后的窗口左上角物理位置
///
/// 契约：**角色在屏幕上的位置必须保持不变**。窗口底边固定（高度向上生长），
/// 横向按面板所在侧固定对侧边缘，于是新增/回收的空间全部落在角色外侧。
/// `MenuPanelSide::None` 时退化为既有的「底部中心锚点」行为。
pub fn compute_menu_resize_position(
    current_x: i32,
    current_y: i32,
    old_size: (u32, u32),
    new_size: (u32, u32),
    side: MenuPanelSide,
) -> (i32, i32) {
    let delta_w = i64::from(new_size.0) - i64::from(old_size.0);
    let delta_h = i64::from(new_size.1) - i64::from(old_size.1);
    let next_x = match side {
        // 面板在左侧：右边缘固定，窗口向左长
        MenuPanelSide::Left => i64::from(current_x) - delta_w,
        // 面板在右侧：左边缘固定，窗口向右长
        MenuPanelSide::Right => i64::from(current_x),
        // 兜底：与既有缩放行为一致，保持底部中心不动
        MenuPanelSide::None => i64::from(current_x) - delta_w / 2,
    };
    let next_y = i64::from(current_y) - delta_h;
    (
        i32::try_from(next_x).unwrap_or(current_x),
        i32::try_from(next_y).unwrap_or(current_y),
    )
}

/// 判断夹紧结果是否真的造成位置变化（用于抑制「已贴边仍反复写坐标」的抖动）
///
/// 只有当目标坐标与当前坐标的差值超过吸附容差时才认为需要移动。
/// 拖拽贴边时系统可能给出相距 1~2px 的抖动坐标，若不设容差，
/// 每帧都会触发一次 `set_position`，表现为贴边位置快速闪烁。
pub fn should_apply_position_change(current: (i32, i32), next: (i32, i32)) -> bool {
    (current.0 - next.0).abs() > EDGE_SNAP_TOLERANCE_PX
        || (current.1 - next.1).abs() > EDGE_SNAP_TOLERANCE_PX
}

/// 单次夹紧允许的最大修正量（物理像素）
///
/// 夹紧只能做「把越界内容拉回工作区」的小幅修正。一旦算出的目标位置与当前
/// 位置相差超过半个窗口，只可能是「上报的轮廓尺寸与当前窗口布局不匹配」
/// 这类脏数据（例如窗口刚缩放或刚恢复时收到旧坐标），此时必须放弃移动，
/// 否则角色会被一次性瞬移。返回 `false` 表示这次夹紧应被丢弃。
pub fn is_correction_sane(
    current: (i32, i32),
    next: (i32, i32),
    max_delta_px: u32,
) -> bool {
    let limit = i64::from(max_delta_px.max(1));
    (i64::from(current.0) - i64::from(next.0)).abs() <= limit
        && (i64::from(current.1) - i64::from(next.1)).abs() <= limit
}

/// 计算「把可视矩形夹回工作区」所需的窗口位置修正量
///
/// 只返回需要叠加到当前窗口坐标上的**位移量**（而不是绝对坐标）：
/// 可视矩形与窗口之间的偏移由调用方按同一次窗口读数算出，
/// 这样即便窗口位置在两次读取之间被系统改动，也不会把误差写进最终坐标。
/// 可视矩形完全在工作区内时返回 `(0, 0)`，即夹紧是严格的无操作。
pub fn visual_correction_to_work_area(visual: PhysicalBounds, work_area: PhysicalBounds) -> (i32, i32) {
    let (clamped_x, clamped_y) = clamp_position_to_work_area(visual, work_area);
    (clamped_x - visual.x, clamped_y - visual.y)
}

#[cfg(test)]
mod tests {
    use super::{
        clamp_position_to_work_area, compute_anchored_resize_position, compute_menu_resize_position,
        compute_walk_step, is_correction_sane, is_point_in_rects, should_apply_position_change,
        visual_correction_to_work_area, visual_rect_physical, InteractiveRect, MenuPanelSide,
        PhysicalBounds, EDGE_SNAP_TOLERANCE_PX,
    };

    #[test]
    fn menu_resize_position_keeps_character_anchored_on_both_sides() {
        let normal = (260u32, 330u32);
        let expanded = (468u32, 392u32); // 右侧接入 208 宽面板，并增高到菜单下限

        // 面板在右侧：左边缘固定（x 不变），底边固定（窗口向上长高）
        assert_eq!(
            compute_menu_resize_position(1000, 700, normal, expanded, MenuPanelSide::Right),
            (1000, 700 - 62)
        );
        // 收起时对称还原
        assert_eq!(
            compute_menu_resize_position(1000, 638, expanded, normal, MenuPanelSide::Right),
            (1000, 700)
        );

        // 面板在左侧：右边缘固定，窗口向左长出一个面板宽度
        assert_eq!(
            compute_menu_resize_position(1000, 700, normal, expanded, MenuPanelSide::Left),
            (1000 - 208, 700 - 62)
        );
        assert_eq!(
            compute_menu_resize_position(792, 638, expanded, normal, MenuPanelSide::Left),
            (1000, 700)
        );

        // 兜底：与既有底部中心锚点完全一致
        assert_eq!(
            compute_menu_resize_position(1000, 700, normal, expanded, MenuPanelSide::None),
            compute_anchored_resize_position(1000, 700, normal, expanded)
        );
        // 序列化标识保持稳定（前端按此放置菜单）
        assert_eq!(MenuPanelSide::Left.as_str(), "left");
        assert_eq!(MenuPanelSide::Right.as_str(), "right");
        assert_eq!(MenuPanelSide::None.as_str(), "none");
    }

    #[test]
    fn visual_correction_is_zero_when_content_inside() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 2560,
            height: 1529,
        };
        // 角色停在屏幕中部：任何一次夹紧都不得产生位移
        let visual = PhysicalBounds {
            x: 940,
            y: 930,
            width: 260,
            height: 290,
        };
        assert_eq!(visual_correction_to_work_area(visual, area), (0, 0));

        // 贴着下边缘（角色脚底正好在任务栏上沿）：同样不应移动
        let docked_bottom = PhysicalBounds {
            x: 940,
            y: 1529 - 290,
            width: 260,
            height: 290,
        };
        assert_eq!(visual_correction_to_work_area(docked_bottom, area), (0, 0));

        // 越界 12px 才产生 12px 的修正量
        let overflow = PhysicalBounds {
            x: 940,
            y: 1529 - 290 + 12,
            width: 260,
            height: 290,
        };
        assert_eq!(visual_correction_to_work_area(overflow, area), (0, -12));
    }

    #[test]
    fn visual_correction_is_idempotent_after_being_applied() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let mut visual = PhysicalBounds {
            x: 1840,
            y: 900,
            width: 240,
            height: 260,
        };
        let (dx, dy) = visual_correction_to_work_area(visual, area);
        assert!(dx < 0 || dy < 0);
        visual.x += dx;
        visual.y += dy;
        // 修正一次之后必须稳定：再夹紧不再产生位移，杜绝「每次夹一下慢慢漂走」
        assert_eq!(visual_correction_to_work_area(visual, area), (0, 0));
    }

    #[test]
    fn oversized_correction_is_rejected() {
        // 正常的贴边修正（几十像素）允许通过
        assert!(is_correction_sane((900, 700), (876, 690), 330));
        // 超过半个窗口的修正只可能来自脏数据，必须拒绝
        assert!(!is_correction_sane((900, 700), (0, 0), 330));
        assert!(!is_correction_sane((900, 700), (900, 0), 330));
        // 上限为 0 时按 1px 处理（至少允许 1px 级别的实用修正）
        assert!(is_correction_sane((10, 10), (11, 10), 0));
        // 2px 以上就会被拒绝
        assert!(!is_correction_sane((10, 10), (12, 10), 0));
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

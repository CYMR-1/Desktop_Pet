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

/// 停靠侧：角色贴向工作区的哪一条竖直边缘
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockSide {
    /// 贴工作区左边缘
    Left,
    /// 贴工作区右边缘
    Right,
}

/// 停靠落位结果：需要下发的窗口新位置 + 该侧边缘在当前轮廓下的「已贴住」判定
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DockSnapResult {
    /// 目标窗口左上角（物理像素，可直接用于 SetWindowPos / set_position）
    pub position: (i32, i32),
    /// 是否本来就已贴住（无需移动）
    pub already_snapped: bool,
    /// 目标侧是否真的落在工作区边缘（用于断言与日志）
    pub snapped: bool,
}

/// 按「角色可见轮廓」把窗口一次性贴到工作区左 / 右边缘
///
/// 与 [`compute_walk_step`] 的本质区别：漫步步进只允许每帧挪 1~若干个像素并顺带判断触边，
/// 它永远无法把「还差 12px」的窗口一次挪到边缘（提交 a411936 的停靠只等 220ms 再走 1px，
/// 因此实测角色根本没贴住）。停靠是**一次性落位**：按轮廓尺寸直接算出唯一正确的窗口坐标，
/// 不存在「走多少帧才到」的过程，也不会受步进上限影响。
///
/// 坐标契约（调用方必须遵守，否则贴边会偏）：
/// - `window_position`、`content_offset`、`content_size`、`work_area` **全部是物理像素**。
///   本函数不读取、也不关心缩放因子：调用方应先用当前显示器 DPI 把前端上报的逻辑轮廓
///   换算成物理像素（参见 [`visual_rect_physical`]），于是 100% / 150% / 200% 缩放下
///   同一套逻辑布局天然得到同一个视觉贴边结果。
/// - `content_offset` 是**可见轮廓左上角**相对**窗口左上角**（外框原点，即 `set_position` 的坐标系）
///   的偏移，而不是相对客户区；它允许为负（轮廓超出窗口左上角），此时目标坐标会相应反向外移，
///   绝不能用 `saturating_sub` 之类的夹紧把它掩盖成 0。
/// - `content_size` 必须是**当前停靠态**的 alpha 轮廓尺寸，而不是漫步态 / 其它状态的轮廓：
///   不同状态的贴图留白不同，用错轮廓会让角色看起来离边缘有一段缝隙。
/// - 副屏的 `work_area.x` / 右边界可以为负，全部计算在 i64 中完成，不回退到 0、不取绝对值。
///
/// 纵向不做「停靠」，只做越界保护：y 保持当前值，但必须落在
/// `[work_area.y - content_offset.1, work_area.bottom() - content_offset.1 - content_size.1]` 内，
/// 避免角色因为停靠而被顶出工作区上下边缘。
///
/// `snapped` 表示「算出来的位置真的让轮廓贴住了该侧边缘」：正常布局恒为 `true`；
/// 轮廓宽度为 0 或轮廓比工作区还宽时，函数仍然返回按公式算出的位置，但标记 `snapped=false`，
/// 调用方据此给出提示（例如记录日志并保持不动），而不是写一个贴不住的坐标。
#[allow(dead_code)] // 由 lib.rs 的 dock_pet_to_edge 命令调用（另一处改动中接入）
pub fn compute_dock_snap(
    window_position: (i32, i32),
    content_offset: (i32, i32),
    content_size: (u32, u32),
    work_area: PhysicalBounds,
    side: DockSide,
) -> DockSnapResult {
    // 全程用 i64 参与计算：负坐标副屏与极端 DPI 下的相加都不会溢出
    let area_x = i64::from(work_area.x);
    let area_y = i64::from(work_area.y);
    let area_w = i64::from(work_area.width);
    let area_h = i64::from(work_area.height);
    let offset_x = i64::from(content_offset.0);
    let offset_y = i64::from(content_offset.1);
    let content_w = i64::from(content_size.0);
    let content_h = i64::from(content_size.1);

    // 横向：轮廓左（右）边正好压在工作区边线上，反向解出窗口左上角。
    // 左：轮廓左边界 = 窗口 x + offset → 窗口 x = 工作区左边界 - offset
    // 右：轮廓右边界 = 窗口 x + offset + 轮廓宽 → 窗口 x = 工作区右边界 - offset - 轮廓宽
    let target_x = match side {
        DockSide::Left => area_x - offset_x,
        DockSide::Right => area_x + area_w - offset_x - content_w,
    };

    // 纵向：保持当前位置，只保证轮廓不越出工作区上下边。
    // 工作区比角色还矮时区间为空（min_y > max_y），此时取上界 min_y：
    // 宁可让角色的脚底被裁掉一点，也不能把角色头顶顶出工作区上方。
    let min_y = area_y - offset_y;
    let max_y = area_y + area_h - offset_y - content_h;
    let current_y = i64::from(window_position.1);
    let target_y = if max_y < min_y {
        min_y
    } else {
        current_y.clamp(min_y, max_y)
    };

    // 轮廓宽度为 0（尺寸还没测量出来）或轮廓比工作区更宽时，公式算出的位置贴不住边
    let snapped = area_w > 0 && content_w > 0 && content_w <= area_w;

    // 先按 i64 判定是否已经贴住，避免下面回退转换把「换算失败」误判成「已经到位」
    let already_snapped =
        i64::from(window_position.0) == target_x && i64::from(window_position.1) == target_y;

    DockSnapResult {
        position: (
            i32::try_from(target_x).unwrap_or(window_position.0),
            i32::try_from(target_y).unwrap_or(window_position.1),
        ),
        already_snapped,
        snapped,
    }
}

/// 检测角色可视轮廓是否接近工作区左右边缘
///
/// 全程使用 `i64` 运算以兼容负坐标副屏与大分辨率显示器；
/// 当左右两侧均落在阈值内时优先返回距离更近的一侧，距离相等时固定返回 `DockSide::Left`。
pub fn detect_near_edge(
    visual: PhysicalBounds,
    work_area: PhysicalBounds,
    threshold_px: i32,
) -> Option<DockSide> {
    if visual.width == 0 || work_area.width == 0 || threshold_px < 0 {
        return None;
    }
    let visual_w = i64::from(visual.width);
    let area_w = i64::from(work_area.width);
    if visual_w > area_w {
        return None;
    }

    let threshold = i64::from(threshold_px);
    let area_left = i64::from(work_area.x);
    let area_right = area_left + area_w;
    let visual_left = i64::from(visual.x);
    let visual_right = visual_left + visual_w;

    let left_dist = visual_left - area_left;
    let right_dist = area_right - visual_right;
    // 轮廓明显超出当前工作区（例如跨屏尚未切到对应显示器）时不做贴边判定
    if left_dist < -threshold || right_dist < -threshold {
        return None;
    }

    let left_clamped = left_dist.max(0);
    let right_clamped = right_dist.max(0);
    let near_left = left_clamped <= threshold;
    let near_right = right_clamped <= threshold;

    match (near_left, near_right) {
        (true, true) => {
            if left_clamped <= right_clamped {
                Some(DockSide::Left)
            } else {
                Some(DockSide::Right)
            }
        }
        (true, false) => Some(DockSide::Left),
        (false, true) => Some(DockSide::Right),
        (false, false) => None,
    }
}

/// 轮廓缺失时的保守步进：按**整窗外框**移动一步并夹紧到工作区
///
/// 与 [`compute_walk_step`] 的区别：这里不做轮廓级的撞边判定（调用方按 `hit_edge = false` 处理），
/// 只保证整窗不越出工作区。用途是「轮廓暂时缺失」（贴图刚切换、遮罩解码失败）时既不原地踏步，
/// 也不会把角色走出屏幕；等轮廓恢复后自动回到精确的轮廓撞边判定。
///
/// # 参数
/// - `window_position`：窗口外框左上角（物理像素）
/// - `window_size`：窗口外框尺寸（物理像素）
/// - `work_area`：目标显示器工作区（物理像素，可含负坐标副屏）
/// - `direction`：`< 0` 向左，`>= 0` 向右
/// - `step_px`：本次步长（物理像素，至少 1）
pub fn compute_walk_step_by_window(
    window_position: (i32, i32),
    window_size: (u32, u32),
    work_area: PhysicalBounds,
    direction: i32,
    step_px: i32,
) -> (i32, i32) {
    let dir = if direction < 0 { -1i64 } else { 1i64 };
    let step = i64::from(step_px.max(1));
    let area_x = i64::from(work_area.x);
    let area_y = i64::from(work_area.y);
    let area_w = i64::from(work_area.width);
    let area_h = i64::from(work_area.height);
    let window_w = i64::from(window_size.0);
    let window_h = i64::from(window_size.1);

    let raw_x = i64::from(window_position.0) + dir * step;
    let max_x = area_w - window_w;
    // 窗口比工作区更宽时无法两侧都装下：贴住工作区左侧，保证内容不会被整体推出屏幕
    let x = if max_x <= 0 {
        area_x
    } else {
        raw_x.clamp(area_x, area_x + max_x)
    };

    let raw_y = i64::from(window_position.1);
    let max_y = area_h - window_h;
    let y = if max_y <= 0 {
        area_y
    } else {
        raw_y.clamp(area_y, area_y + max_y)
    };

    (
        i32::try_from(x).unwrap_or(window_position.0),
        i32::try_from(y).unwrap_or(window_position.1),
    )
}

/// 二维步进结果（像素形态自主飞行的单次移动）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MoveStepResult {
    /// 步进后矩形左上角（物理像素）
    pub x: i32,
    pub y: i32,
    /// 横向是否被工作区边界挡住（请求位置越界即视为挡住）
    pub hit_x: bool,
    /// 纵向是否被工作区边界挡住
    pub hit_y: bool,
}

/// 按二维位移移动「角色轮廓」并逐轴夹紧到工作区内，返回新位置与逐轴触边标记
///
/// 与 `compute_walk_step` 的区别：
/// 1. 一次同时处理横纵两个方向（像素形态允许水平、垂直与斜向飞行）；
/// 2. **逐轴**报告是否被边界挡住，控制器据此在撞边后立即改选目标点，
///    而不是等下一次距离判定；
/// 3. 夹紧基准仍是角色轮廓矩形，而不是整块透明窗口。
pub fn compute_move_step(
    visual: PhysicalBounds,
    work_area: PhysicalBounds,
    dx: i32,
    dy: i32,
) -> MoveStepResult {
    let min_x = i64::from(work_area.x);
    let min_y = i64::from(work_area.y);
    let max_x = min_x + i64::from(work_area.width) - i64::from(visual.width);
    let max_y = min_y + i64::from(work_area.height) - i64::from(visual.height);

    let desired_x = i64::from(visual.x) + i64::from(dx);
    let desired_y = i64::from(visual.y) + i64::from(dy);

    // 轮廓比工作区更宽/更高时无法两侧都装下：贴住工作区起点，避免被整体推出屏幕
    let (x, hit_x) = if max_x <= min_x {
        (min_x, desired_x != min_x)
    } else {
        let clamped = desired_x.clamp(min_x, max_x);
        (clamped, clamped != desired_x)
    };
    let (y, hit_y) = if max_y <= min_y {
        (min_y, desired_y != min_y)
    } else {
        let clamped = desired_y.clamp(min_y, max_y);
        (clamped, clamped != desired_y)
    };

    MoveStepResult {
        x: i32::try_from(x).unwrap_or(visual.x),
        y: i32::try_from(y).unwrap_or(visual.y),
        hit_x,
        hit_y,
    }
}

/// 轮廓中心在工作区内的可用取值范围（物理像素）
///
/// 返回 `(min_x, min_y, max_x, max_y)`：轮廓中心落在该范围内时，整块轮廓都在工作区内。
/// 轮廓尺寸超过工作区时区间退化为工作区中心点，保证仍有唯一可用落点。
pub fn compute_content_center_range(
    content_size: (u32, u32),
    work_area: PhysicalBounds,
) -> (f64, f64, f64, f64) {
    let area_x = f64::from(work_area.x);
    let area_y = f64::from(work_area.y);
    let area_w = f64::from(work_area.width);
    let area_h = f64::from(work_area.height);
    let content_w = f64::from(content_size.0);
    let content_h = f64::from(content_size.1);

    let half_w = content_w / 2.0;
    let half_h = content_h / 2.0;
    let min_x = area_x + half_w;
    let min_y = area_y + half_h;
    let max_x = area_x + area_w - half_w;
    let max_y = area_y + area_h - half_h;

    (
        if min_x > max_x { area_x + area_w / 2.0 } else { min_x },
        if min_y > max_y { area_y + area_h / 2.0 } else { min_y },
        if min_x > max_x { area_x + area_w / 2.0 } else { max_x },
        if min_y > max_y { area_y + area_h / 2.0 } else { max_y },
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

/// 计算菜单面板在任意状态转换（展开、收起、同侧刷新或跨侧切换）后的窗口左上角物理位置
///
/// `prev_panel` 与 `next_panel` 分别为变更前、后的 `(面板所在侧, 面板物理宽度)`。
/// 契约：**角色内容区域在屏幕上的位置保持不变**。
/// - 两侧均为 `None`：退回底部中心锚点（与既有缩放一致）；
/// - 单侧展开 / 收起 / 同侧刷新：沿非 `None` 侧固定角色对侧边缘；
/// - 跨侧切换（`Left <-> Right`）：窗口总宽不变时仍按左侧净空宽度差与名义宽度变化平移 `x`，
///   防止跨侧切换时角色横向瞬移。
pub fn compute_menu_panel_transition_position(
    current_x: i32,
    current_y: i32,
    old_size: (u32, u32),
    new_size: (u32, u32),
    prev_panel: (MenuPanelSide, u32),
    next_panel: (MenuPanelSide, u32),
) -> (i32, i32) {
    let (prev_side, prev_width_px) = prev_panel;
    let (next_side, next_width_px) = next_panel;

    if prev_side == MenuPanelSide::None && next_side == MenuPanelSide::None {
        return compute_anchored_resize_position(current_x, current_y, old_size, new_size);
    }

    if prev_side == next_side
        || prev_side == MenuPanelSide::None
        || next_side == MenuPanelSide::None
    {
        let anchor_side = if next_side != MenuPanelSide::None {
            next_side
        } else {
            prev_side
        };
        return compute_menu_resize_position(
            current_x,
            current_y,
            old_size,
            new_size,
            anchor_side,
        );
    }

    let prev_w = i64::from(prev_width_px).min(i64::from(old_size.0));
    let next_w = i64::from(next_width_px).min(i64::from(new_size.0));
    let prev_left_pad = if prev_side == MenuPanelSide::Left {
        prev_w
    } else {
        0
    };
    let next_left_pad = if next_side == MenuPanelSide::Left {
        next_w
    } else {
        0
    };
    let prev_nominal_w = i64::from(old_size.0) - prev_w;
    let next_nominal_w = i64::from(new_size.0) - next_w;
    let delta_nominal_w = next_nominal_w - prev_nominal_w;
    let delta_h = i64::from(new_size.1) - i64::from(old_size.1);

    let next_x = i64::from(current_x) + prev_left_pad - next_left_pad - delta_nominal_w / 2;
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
        clamp_position_to_work_area, compute_anchored_resize_position, compute_content_center_range,
        compute_dock_snap, compute_menu_panel_transition_position, compute_menu_resize_position,
        compute_move_step, compute_walk_step, compute_walk_step_by_window, detect_near_edge,
        is_correction_sane, is_point_in_rects, should_apply_position_change,
        visual_correction_to_work_area, visual_rect_physical, DockSide, InteractiveRect,
        MenuPanelSide, PhysicalBounds, EDGE_SNAP_TOLERANCE_PX,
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
    fn menu_horizontal_only_resize_keeps_vertical_origin_unchanged() {
        // 常态窗口高度已覆盖右键主菜单（404px）：仅横向扩宽/收起时 y 必须严格不动
        let normal = (260u32, 404u32);
        let expanded = (452u32, 404u32);

        // 右侧展开与收起：左上角坐标完全不动
        assert_eq!(
            compute_menu_resize_position(1000, 620, normal, expanded, MenuPanelSide::Right),
            (1000, 620)
        );
        assert_eq!(
            compute_menu_resize_position(1000, 620, expanded, normal, MenuPanelSide::Right),
            (1000, 620)
        );

        // 左侧展开与收起：仅 x 平移面板宽度，y 始终不变
        assert_eq!(
            compute_menu_resize_position(1000, 620, normal, expanded, MenuPanelSide::Left),
            (1000 - 192, 620)
        );
        assert_eq!(
            compute_menu_resize_position(808, 620, expanded, normal, MenuPanelSide::Left),
            (1000, 620)
        );
    }

    #[test]
    fn menu_panel_transition_position_keeps_character_anchored_across_all_transitions() {
        let normal = (260u32, 404u32);
        let expanded = (452u32, 404u32);

        // None -> Left：右边缘固定，左边缘左移 192
        assert_eq!(
            compute_menu_panel_transition_position(
                1000,
                620,
                normal,
                expanded,
                (MenuPanelSide::None, 0),
                (MenuPanelSide::Left, 192)
            ),
            (808, 620)
        );

        // Left -> Left（连续右键同侧重入）：零位移
        assert_eq!(
            compute_menu_panel_transition_position(
                808,
                620,
                expanded,
                expanded,
                (MenuPanelSide::Left, 192),
                (MenuPanelSide::Left, 192)
            ),
            (808, 620)
        );

        // Left -> None（收起）：右边缘固定，左边缘右移回 1000
        assert_eq!(
            compute_menu_panel_transition_position(
                808,
                620,
                expanded,
                normal,
                (MenuPanelSide::Left, 192),
                (MenuPanelSide::None, 0)
            ),
            (1000, 620)
        );

        // Left <-> Right（跨侧切换，窗口总宽不变 delta_w == 0）：按净空迁移平移 ±192 锚定角色
        assert_eq!(
            compute_menu_panel_transition_position(
                808,
                620,
                expanded,
                expanded,
                (MenuPanelSide::Left, 192),
                (MenuPanelSide::Right, 192)
            ),
            (1000, 620)
        );
        assert_eq!(
            compute_menu_panel_transition_position(
                1000,
                620,
                expanded,
                expanded,
                (MenuPanelSide::Right, 192),
                (MenuPanelSide::Left, 192)
            ),
            (808, 620)
        );

        // None -> None：退回底部中心锚点
        assert_eq!(
            compute_menu_panel_transition_position(
                1000,
                700,
                (260, 330),
                (320, 440),
                (MenuPanelSide::None, 0),
                (MenuPanelSide::None, 0)
            ),
            compute_anchored_resize_position(1000, 700, (260, 330), (320, 440))
        );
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
    fn dock_snap_left_lands_exactly_on_work_area_left_edge_and_is_idempotent() {
        // 1920×1040 主屏工作区；窗口 x=100、轮廓 offset 12、轮廓宽 220
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        let first = compute_dock_snap((100, 500), (12, 0), (220, 330), area, DockSide::Left);
        // 目标 x = 工作区左边界 - offset = 0 - 12 = -12（窗口透明留白允许探出屏幕）
        assert_eq!(first.position, (-12, 500));
        assert!(!first.already_snapped);
        assert!(first.snapped);
        // 轮廓左边界 = -12 + 12 = 0，正好压在工作区左边线上
        assert_eq!(first.position.0 + 12, area.x);

        // 幂等：以目标位置再算一次，位置不变且报告「已经贴住」
        let second = compute_dock_snap(first.position, (12, 0), (220, 330), area, DockSide::Left);
        assert_eq!(second.position, first.position);
        assert!(second.already_snapped);
        assert!(second.snapped);
    }

    #[test]
    fn dock_snap_right_accounts_for_offset_and_content_width() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        // 目标 x = 工作区右边界 - offset - 轮廓宽 = 1920 - 12 - 220 = 1688
        let result = compute_dock_snap((1700, 500), (12, 0), (220, 330), area, DockSide::Right);
        assert_eq!(result.position, (1688, 500));
        assert!(!result.already_snapped);
        assert!(result.snapped);
        // 轮廓右边界 = 1688 + 12 + 220 = 1920，正好压在工作区右边线上
        assert_eq!(result.position.0 + 12 + 220, area.x + area.width as i32);

        // 同样具备幂等性
        let again = compute_dock_snap(result.position, (12, 0), (220, 330), area, DockSide::Right);
        assert_eq!(again.position, result.position);
        assert!(again.already_snapped);
    }

    #[test]
    fn dock_snap_regression_moves_far_more_than_one_walk_step() {
        // 回归 a411936：停靠只等 220ms 再按「漫步步进」走 1px，实测根本贴不住边缘。
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        // 左侧：轮廓左边界 = 0 + 12 = 12，离左边线还有 12px 余量
        let left = compute_dock_snap((0, 500), (12, 0), (220, 330), area, DockSide::Left);
        assert_eq!(left.position.0, -12);
        // 位移 = 0 → -12，共 12px
        assert!(left.position.0.abs() >= 12);

        // 右侧：轮廓右边界 = 1676 + 12 + 220 = 1908，离右边线还有 12px 余量
        let right = compute_dock_snap((1676, 500), (12, 0), (220, 330), area, DockSide::Right);
        assert_eq!(right.position.0, 1688);
        assert!((right.position.0 - 1676).abs() >= 12);

        // 对照：同样的 12px 余量交给漫步步进，它一步只挪 1px 且认为自己没触边，
        // 于是「每帧走 1px」的对齐方式永远差 11px 贴不住 —— 这正是 a411936 的根因。
        let (walk_left, _, walk_left_hit) = compute_walk_step(
            PhysicalBounds {
                x: 12,
                y: 500,
                width: 220,
                height: 330,
            },
            area,
            -1,
            1,
        );
        assert_eq!(walk_left, 11);
        assert!(!walk_left_hit);

        let (walk_right, _, walk_right_hit) = compute_walk_step(
            PhysicalBounds {
                x: 1688,
                y: 500,
                width: 220,
                height: 330,
            },
            area,
            1,
            1,
        );
        assert_eq!(walk_right, 1689);
        assert!(!walk_right_hit);
    }

    #[test]
    fn dock_snap_keeps_negative_coordinates_on_secondary_monitor() {
        // 副屏在主屏左侧：工作区 x=-1920、宽 1920，因此右边界 = 0
        let area = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };

        // 左侧：目标 x = -1920 - 12 = -1932，绝不能被夹到 0 或取绝对值
        let left = compute_dock_snap((-1500, 400), (12, 0), (220, 330), area, DockSide::Left);
        assert_eq!(left.position, (-1932, 400));
        assert!(left.snapped);
        assert_eq!(left.position.0 + 12, area.x);

        // 右侧：目标 x = (-1920 + 1920) - 12 - 220 = -232
        let right = compute_dock_snap((-1500, 400), (12, 0), (220, 330), area, DockSide::Right);
        assert_eq!(right.position, (-232, 400));
        assert!(right.snapped);
        // 轮廓右边界 = -232 + 12 + 220 = 0，即副屏右边界
        assert_eq!(right.position.0 + 12 + 220, area.x + area.width as i32);
    }

    #[test]
    fn dock_snap_edge_results_hold_at_150_percent_dpi() {
        // 同一套逻辑布局在 150% 缩放下：窗口 220×330 逻辑 → 330×495 物理，
        // 轮廓 146.67×220 逻辑 → 220×330 物理，留白 8 逻辑 → 12 物理。
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        let left = compute_dock_snap((150, 700), (12, 0), (220, 330), area, DockSide::Left);
        assert_eq!(left.position.0, -12);
        assert_eq!(left.position.0 + 12, area.x);
        assert!(left.snapped);

        let right = compute_dock_snap((1500, 700), (12, 0), (220, 330), area, DockSide::Right);
        // 1920 - 12 - 220 = 1688
        assert_eq!(right.position.0, 1688);
        assert_eq!(right.position.0 + 12 + 220, area.x + area.width as i32);
        assert!(right.snapped);

        // 200% 缩放同理：轮廓与留白一起放大一倍（440×660，留白 24），依然贴边
        let right_200 = compute_dock_snap((1200, 400), (24, 0), (440, 660), area, DockSide::Right);
        // 1920 - 24 - 440 = 1456
        assert_eq!(right_200.position.0, 1456);
        assert_eq!(
            right_200.position.0 + 24 + 440,
            area.x + area.width as i32,
            "缩放改变的是物理像素数量，贴边关系不变"
        );
    }

    #[test]
    fn dock_snap_never_pushes_content_out_vertically() {
        // 工作区高 1080，轮廓高 1200：上下夹紧区间为空，取上界，y 落在 0 而不是 -120
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let tall = compute_dock_snap((100, 500), (12, 0), (220, 1200), area, DockSide::Left);
        assert_eq!(tall.position.1, area.y);
        assert_eq!(tall.position.1, 0);
        // 纵向被改成 0 说明这一次确实需要移动
        assert!(!tall.already_snapped);

        // 正常高度但窗口已探出下边缘：y 夹到 1080 - 0 - 330 = 750
        let sunk = compute_dock_snap((100, 1000), (12, 0), (220, 330), area, DockSide::Right);
        assert_eq!(sunk.position.1, 750);
        assert_eq!(sunk.position.0, 1688);

        // offset 参与纵向夹紧：min_y = 0 - 30 = -30，max_y = 1080 - 30 - 330 = 720
        let offset_down = compute_dock_snap((100, 900), (12, 30), (220, 330), area, DockSide::Left);
        assert_eq!(offset_down.position.1, 720);
        // 轮廓下边界 = 720 + 30 + 330 = 1080，正好贴住工作区底边
        assert_eq!(offset_down.position.1 + 30 + 330, area.y + area.height as i32);

        // 轮廓位于窗口左上角之外（offset 为负）时同样按上界保护
        let negative_offset = compute_dock_snap((100, 0), (12, -40), (220, 330), area, DockSide::Left);
        assert_eq!(negative_offset.position.1, 40);
        // 轮廓上边界 = 40 + (-40) = 0
        assert_eq!(negative_offset.position.1 - 40, area.y);
    }

    #[test]
    fn dock_snap_reports_not_snapped_for_unusable_content_size() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        // 轮廓尺寸还是 0（尚未测量出来）：不 panic，照常返回公式结果，但标记贴不住
        let zero = compute_dock_snap((100, 500), (12, 0), (0, 0), area, DockSide::Left);
        assert_eq!(zero.position.0, -12);
        assert!(!zero.snapped);
        assert!(!zero.already_snapped);

        // 轮廓比工作区还宽：左右两侧都贴不住，但位置仍按公式给出，交给调用方决定是否移动
        let oversized_left = compute_dock_snap((100, 500), (12, 0), (2000, 330), area, DockSide::Left);
        assert_eq!(oversized_left.position.0, -12);
        assert!(!oversized_left.snapped);

        let oversized_right =
            compute_dock_snap((100, 500), (12, 0), (2000, 330), area, DockSide::Right);
        // 1920 - 12 - 2000 = -92
        assert_eq!(oversized_right.position.0, -92);
        assert!(!oversized_right.snapped);
    }

    #[test]
    fn dock_snap_handles_negative_content_offset_without_saturating() {
        // 轮廓超出窗口左上角（offset 为负）：目标坐标必须反向外移，不能用 saturating_sub 抹成 0
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        let left = compute_dock_snap((100, 500), (-8, -6), (220, 330), area, DockSide::Left);
        // 0 - (-8) = 8
        assert_eq!(left.position.0, 8);
        assert_eq!(left.position.0 - 8, area.x);
        assert!(left.snapped);

        let right = compute_dock_snap((100, 500), (-8, -6), (220, 330), area, DockSide::Right);
        // 1920 - (-8) - 220 = 1708
        assert_eq!(right.position.0, 1708);
        assert_eq!(right.position.0 - 8 + 220, area.x + area.width as i32);
        assert!(right.snapped);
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

    #[test]
    fn walk_step_by_window_moves_even_without_visual_bounds() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let size = (260u32, 330u32);

        // 回归「角色原地踏步」：工作区中间必须真的按步长位移
        let (right_x, right_y) = compute_walk_step_by_window((100, 200), size, area, 1, 12);
        assert_eq!((right_x, right_y), (112, 200));
        let (left_x, _) = compute_walk_step_by_window((100, 200), size, area, -1, 12);
        assert_eq!(left_x, 88);

        // 触到工作区边界时按整窗外框夹紧，不越界（hit_edge 由调用方固定为 false）
        assert_eq!(compute_walk_step_by_window((0, 200), size, area, -1, 12), (0, 200));
        assert_eq!(
            compute_walk_step_by_window((1660, 200), size, area, 1, 12),
            (1660, 200)
        );
    }

    #[test]
    fn walk_step_by_window_handles_negative_monitor_and_oversized_window() {
        // 负坐标副屏：不能回退成 0，也不能取绝对值
        let secondary = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let size = (260u32, 330u32);
        assert_eq!(
            compute_walk_step_by_window((-1930, 100), size, secondary, -1, 12),
            (-1920, 100)
        );
        assert_eq!(
            compute_walk_step_by_window((-1900, 100), size, secondary, -1, 12),
            (-1912, 100)
        );

        // 窗口比工作区更宽：贴住工作区左侧，不产生负的可用区间
        let narrow = PhysicalBounds {
            x: 0,
            y: 0,
            width: 200,
            height: 200,
        };
        assert_eq!(
            compute_walk_step_by_window((50, 10), (260, 330), narrow, 1, 12),
            (0, 0)
        );
    }

    #[test]
    fn move_step_moves_both_axes_and_clamps_per_axis() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let visual = PhysicalBounds {
            x: 400,
            y: 300,
            width: 140,
            height: 140,
        };

        // 斜向移动：两轴同时生效
        let diagonal = compute_move_step(visual, area, 12, -9);
        assert_eq!((diagonal.x, diagonal.y), (412, 291));
        assert!(!diagonal.hit_x && !diagonal.hit_y);

        // 只越界一轴：另一轴仍照常前进
        let right_edge = compute_move_step(
            PhysicalBounds {
                x: 1770,
                y: 300,
                width: 140,
                height: 140,
            },
            area,
            30,
            -5,
        );
        assert_eq!((right_edge.x, right_edge.y), (1780, 295));
        assert!(right_edge.hit_x);
        assert!(!right_edge.hit_y);

        // 四边都不能越界（工作区以内为 [0, 1920-140] × [0, 1040-140]）
        let top_left = compute_move_step(
            PhysicalBounds {
                x: 0,
                y: 0,
                width: 140,
                height: 140,
            },
            area,
            -20,
            -20,
        );
        assert_eq!((top_left.x, top_left.y), (0, 0));
        assert!(top_left.hit_x && top_left.hit_y);

        let bottom_right = compute_move_step(
            PhysicalBounds {
                x: 1780,
                y: 900,
                width: 140,
                height: 140,
            },
            area,
            20,
            20,
        );
        assert_eq!((bottom_right.x, bottom_right.y), (1780, 900));
        assert!(bottom_right.hit_x && bottom_right.hit_y);
    }

    #[test]
    fn move_step_keeps_secondary_monitor_negative_coordinates() {
        let secondary = PhysicalBounds {
            x: -1920,
            y: -200,
            width: 1920,
            height: 1040,
        };
        let visual = PhysicalBounds {
            x: -1900,
            y: -100,
            width: 140,
            height: 140,
        };
        let step = compute_move_step(visual, secondary, -30, 30);
        assert_eq!(step.x, -1920);
        assert_eq!(step.y, -70);
        assert!(step.hit_x);
        assert!(!step.hit_y);
    }

    #[test]
    fn move_step_handles_content_larger_than_work_area() {
        let tiny = PhysicalBounds {
            x: 0,
            y: 0,
            width: 120,
            height: 120,
        };
        let step = compute_move_step(
            PhysicalBounds {
                x: 40,
                y: 40,
                width: 200,
                height: 200,
            },
            tiny,
            10,
            10,
        );
        // 无法两侧装下时贴住工作区起点，并如实报告两轴都被挡住
        assert_eq!((step.x, step.y), (0, 0));
        assert!(step.hit_x && step.hit_y);
    }

    #[test]
    fn content_center_range_insets_work_area_by_half_content() {
        let area = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let (min_x, min_y, max_x, max_y) = compute_content_center_range((140, 200), area);
        assert_eq!((min_x, min_y), (-1850.0, 100.0));
        assert_eq!((max_x, max_y), (-70.0, 940.0));

        // 轮廓比工作区更大：退化为工作区中心，保证仍有一个确定的落点
        let (min_x, min_y, max_x, max_y) = compute_content_center_range((3000, 2000), area);
        assert_eq!(min_x, max_x);
        assert_eq!(min_y, max_y);
        assert_eq!(min_x, -960.0);
        assert_eq!(min_y, 520.0);
    }

    #[test]
    fn detect_near_edge_handles_thresholds_negative_monitor_and_ties() {
        let area = PhysicalBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };

        // 左边缘阈值内外
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 36,
                    y: 200,
                    width: 140,
                    height: 180,
                },
                area,
                36,
            ),
            Some(DockSide::Left)
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 37,
                    y: 200,
                    width: 140,
                    height: 180,
                },
                area,
                36,
            ),
            None
        );

        // 右边缘阈值内外
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 1744,
                    y: 200,
                    width: 140,
                    height: 180,
                },
                area,
                36,
            ),
            Some(DockSide::Right)
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 1743,
                    y: 200,
                    width: 140,
                    height: 180,
                },
                area,
                36,
            ),
            None
        );

        // 负坐标副屏左右边缘
        let secondary = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: -1900,
                    y: 120,
                    width: 140,
                    height: 180,
                },
                secondary,
                36,
            ),
            Some(DockSide::Left)
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: -160,
                    y: 120,
                    width: 140,
                    height: 180,
                },
                secondary,
                36,
            ),
            Some(DockSide::Right)
        );

        // 零尺寸、负阈值与轮廓宽于工作区
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 0,
                    y: 0,
                    width: 0,
                    height: 100,
                },
                area,
                36,
            ),
            None
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                },
                PhysicalBounds {
                    x: 0,
                    y: 0,
                    width: 0,
                    height: 100,
                },
                36,
            ),
            None
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                },
                area,
                -1,
            ),
            None
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 0,
                    y: 0,
                    width: 2000,
                    height: 100,
                },
                area,
                36,
            ),
            None
        );

        // 窄工作区下左右同时满足时选较近侧，距离刚好相等时选左侧
        let narrow = PhysicalBounds {
            x: 0,
            y: 0,
            width: 200,
            height: 200,
        };
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 30,
                    y: 20,
                    width: 140,
                    height: 140,
                },
                narrow,
                36,
            ),
            Some(DockSide::Left)
        );
        assert_eq!(
            detect_near_edge(
                PhysicalBounds {
                    x: 31,
                    y: 20,
                    width: 140,
                    height: 140,
                },
                narrow,
                36,
            ),
            Some(DockSide::Right)
        );
    }
}

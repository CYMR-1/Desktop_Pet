//! 窗口位置与运动命令
//!
//! 桌面宠物的位置写入是「唯一写者」约束最集中的地方：漫步单步、二维飞行步进、
//! 按轮廓贴边停靠、位置夹紧与落位重置都在这里。所有写入都必须经过工作区 + DPI
//! 夹紧，并且同一时刻只允许一个控制器（漫步或飞行）移动窗口。
//!
//! 这里只放**命令层**：几何计算仍在 `window_math`，位置记忆与轮廓缓存在 `lib.rs`
//! 的状态里，避免几何算法与窗口副作用混在一起。

use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager, PhysicalPosition, Position, WebviewWindow};

use crate::window_math::{
    clamp_position_to_work_area, compute_content_center_range, compute_dock_snap,
    compute_move_step, compute_walk_step, compute_walk_step_by_window, detect_near_edge,
    DockSide, InteractiveRect, PhysicalBounds,
};
use crate::{
    clamp_window_position_inner, ensure_window_label, mapping_window_position,
    persist_main_window_position, pos_trace, resolve_visual_mapping, LayoutKey, PetWindowState,
    WalkStepResult,
    APP_EXITING,
};
/// 选取安全的逻辑缩放因子：优先窗口自身缩放因子，无效时回退显示器缩放因子与 1.0
fn pick_safe_scale(window_scale: Option<f64>, monitor_scale: f64) -> f64 {
    if let Some(scale) = window_scale.filter(|s| s.is_finite() && *s > 0.0) {
        return scale;
    }
    if monitor_scale.is_finite() && monitor_scale > 0.0 {
        return monitor_scale;
    }
    1.0
}

/// 统一读取窗口真实 DPI 缩放因子（与热区上报 `LayoutKey::from_window` 保持同源）
fn resolve_window_scale_factor(window: &WebviewWindow, monitor: &tauri::Monitor) -> f64 {
    pick_safe_scale(window.scale_factor().ok(), monitor.scale_factor())
}

#[tauri::command]
pub(crate) fn clamp_window_position(window: WebviewWindow) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    clamp_window_position_inner(&window)
}

/// 保存主宠物窗口当前坐标
#[tauri::command]
pub(crate) fn save_current_pet_position(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    if let Some(main_win) = app.get_webview_window("main") {
        persist_main_window_position(&app, &main_win);
    }
    Ok(())
}

/// 执行桌面自主漫步单步移动并处理工作区左右边界反弹
#[tauri::command]
pub(crate) fn step_pet_walk(
    direction: i32,
    step_logical_px: f64,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<WalkStepResult, String> {
    ensure_window_label(&window, &["main"])?;
    let dir = if direction < 0 { -1 } else { 1 };
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    }

    let Some(main_win) = app.get_webview_window("main") else {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    };

    if !main_win.is_visible().unwrap_or(false) {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    }

    // 菜单 / 气泡聊天展开、或用户锁定桌面位置时，一律不得自动挪动窗口：
    // 这些状态下窗口尺寸与内容并集是临时布局，漫步会把展开的菜单/聊天界面推出工作区。
    {
        let pet_state = app.state::<PetWindowState>();
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.menu_open || guard.bubble_chat_open || guard.dragging || guard.settings.lock_position {
            return Ok(WalkStepResult {
                moved: false,
                hit_edge: false,
                direction: dir,
            });
        }
    }

    let monitor = match main_win.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => main_win.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(WalkStepResult {
            moved: false,
            hit_edge: false,
            direction: dir,
        });
    };

    // 全程只用一组几何读数，避免外框 / 客户区两个坐标系混用
    let pos = main_win.outer_position().map_err(|err| err.to_string())?;
    let outer_size = main_win.outer_size().map_err(|err| err.to_string())?;
    let inner_size = main_win.inner_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let safe_scale = resolve_window_scale_factor(&main_win, &monitor);
    let step_px = (step_logical_px.clamp(0.5, 40.0) * safe_scale)
        .round()
        .clamp(1.0, 200.0) as i32;

    // 以角色实际轮廓（而非透明窗口边缘）判定是否触边，贴边看得见才停
    let logical_bounds = app
        .state::<PetWindowState>()
        .snapshot_visual_bounds(LayoutKey {
            width: inner_size.width,
            height: inner_size.height,
            scale_factor: safe_scale,
        });
    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };

    let (next_x, next_y, hit_edge) = if let Some(ref bounds) = logical_bounds {
        let mapping = resolve_visual_mapping(&main_win, safe_scale, bounds.clone())?;
        let (visual_x, visual_y, hit) = compute_walk_step(mapping.visual, area_bounds, dir, step_px);
        let (window_x, window_y) = mapping_window_position(&mapping, visual_x, visual_y);
        (window_x, window_y, hit)
    } else {
        // 轮廓缺失（贴图刚切换 / 遮罩临时解码失败）：**继续移动**，但跳过轮廓级的撞边与停靠判定，
        // 只用整窗外框夹紧工作区。这样既不会原地踏步（此前直接暂停会让角色永远不动），
        // 也不会把角色走出屏幕；依赖轮廓的命中与边界动作仍然暂停（`hit_edge` 恒为 false）。
        pos_trace("walk", "缺少角色轮廓：跳过轮廓撞边判定，按整窗外框夹紧后继续步进");
        let (fallback_x, fallback_y) = compute_walk_step_by_window(
            (pos.x, pos.y),
            (outer_size.width, outer_size.height),
            area_bounds,
            dir,
            step_px,
        );
        (fallback_x, fallback_y, false)
    };

    let moved = next_x != pos.x || next_y != pos.y;
    pos_trace(
        "walk",
        &format!(
            "dir={} step={} outer=({},{}) size={}x{} bounds={:?} area=({},{} {}x{}) -> ({},{}) hit={}",
            dir,
            step_px,
            pos.x,
            pos.y,
            outer_size.width,
            outer_size.height,
            logical_bounds,
            area_bounds.x,
            area_bounds.y,
            area_bounds.width,
            area_bounds.height,
            next_x,
            next_y,
            hit_edge
        ),
    );
    if moved {
        main_win
            .set_position(Position::Physical(PhysicalPosition::new(next_x, next_y)))
            .map_err(|err| err.to_string())?;
    }

    Ok(WalkStepResult {
        moved,
        hit_edge,
        direction: if hit_edge { -dir } else { dir },
    })
}

/// 二维步进：像素形态自主飞行时按 (dx, dy) 移动真实窗口
///
/// 与 `step_pet_walk` 共用同一套几何基准：
/// 1. 位置、尺寸、DPI 与工作区都取自当前显示器，**只在物理像素空间**计算；
/// 2. 夹紧基准是前端上报的**角色轮廓**（alpha 本体包围盒），因此水平、垂直与斜向
///    飞行都不会把角色本体送进任务栏或飞出工作区；
/// 3. 逐轴返回是否撞边，前端据此在撞边后立刻改选目标点；
/// 4. 同时返回轮廓中心与「轮廓中心可用范围」，前端据此选取航点，不需要自己算工作区。
#[tauri::command]
pub(crate) fn step_pet_move(
    dx_logical: f64,
    dy_logical: f64,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<MoveStepOutcome, String> {
    ensure_window_label(&window, &["main"])?;
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(MoveStepOutcome::blocked());
    }

    let Some(main_win) = app.get_webview_window("main") else {
        return Ok(MoveStepOutcome::blocked());
    };

    if !main_win.is_visible().unwrap_or(false) {
        return Ok(MoveStepOutcome::blocked());
    }

    // 菜单 / 气泡聊天展开、拖拽进行中、或用户锁定桌面位置时一律不得自动挪动窗口：
    // 这些状态下窗口尺寸与内容并集是临时布局，飞行会把展开的界面推出工作区。
    {
        let pet_state = app.state::<PetWindowState>();
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.menu_open
            || guard.bubble_chat_open
            || guard.dragging
            || guard.settings.lock_position
        {
            return Ok(MoveStepOutcome::blocked());
        }
    }

    let monitor = match main_win.current_monitor().map_err(|err| err.to_string())? {
        Some(monitor) => Some(monitor),
        None => main_win.primary_monitor().map_err(|err| err.to_string())?,
    };
    let Some(monitor) = monitor else {
        return Ok(MoveStepOutcome::blocked());
    };

    // 全程只用一组几何读数，避免外框 / 客户区两个坐标系混用
    let pos = main_win.outer_position().map_err(|err| err.to_string())?;
    let outer_size = main_win.outer_size().map_err(|err| err.to_string())?;
    let inner_size = main_win.inner_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let safe_scale = resolve_window_scale_factor(&main_win, &monitor);

    // 单步位移限制在 ±40 逻辑像素内：控制器每帧只推进很小的量，异常值不应造成瞬移
    let step_x = (dx_logical.clamp(-40.0, 40.0) * safe_scale).round() as i32;
    let step_y = (dy_logical.clamp(-40.0, 40.0) * safe_scale).round() as i32;

    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };
    let logical_bounds = app
        .state::<PetWindowState>()
        .snapshot_visual_bounds(LayoutKey {
            width: inner_size.width,
            height: inner_size.height,
            scale_factor: safe_scale,
        });

    // 轮廓就绪时以角色本体为准；缺失（贴图刚切换 / 遮罩解码中）时退回整窗外框，
    // 保证飞行不会因为暂时没有轮廓而卡住不动，也不会飞出屏幕。
    let (visual, mapping) = match logical_bounds {
        Some(bounds) => {
            let mapping = resolve_visual_mapping(&main_win, safe_scale, bounds)?;
            (mapping.visual, Some(mapping))
        }
        None => (
            PhysicalBounds {
                x: pos.x,
                y: pos.y,
                width: outer_size.width,
                height: outer_size.height,
            },
            None,
        ),
    };

    let step = compute_move_step(visual, area_bounds, step_x, step_y);
    let (next_x, next_y) = match mapping.as_ref() {
        Some(mapping) => mapping_window_position(mapping, step.x, step.y),
        None => (pos.x + (step.x - visual.x), pos.y + (step.y - visual.y)),
    };
    let moved = next_x != pos.x || next_y != pos.y;

    pos_trace(
        "flight",
        &format!(
            "step=({},{}) outer=({},{}) size={}x{} visual=({},{} {}x{}) area=({},{} {}x{}) -> ({},{}) hit=({},{})",
            step_x,
            step_y,
            pos.x,
            pos.y,
            outer_size.width,
            outer_size.height,
            visual.x,
            visual.y,
            visual.width,
            visual.height,
            area_bounds.x,
            area_bounds.y,
            area_bounds.width,
            area_bounds.height,
            next_x,
            next_y,
            step.hit_x,
            step.hit_y
        ),
    );

    if moved {
        main_win
            .set_position(Position::Physical(PhysicalPosition::new(next_x, next_y)))
            .map_err(|err| err.to_string())?;
    }

    let (min_x, min_y, max_x, max_y) =
        compute_content_center_range((visual.width, visual.height), area_bounds);

    Ok(MoveStepOutcome {
        moved,
        hit_x: step.hit_x,
        hit_y: step.hit_y,
        blocked: false,
        center_x: (f64::from(step.x) + f64::from(visual.width) / 2.0) / safe_scale,
        center_y: (f64::from(step.y) + f64::from(visual.height) / 2.0) / safe_scale,
        min_x: min_x / safe_scale,
        min_y: min_y / safe_scale,
        max_x: max_x / safe_scale,
        max_y: max_y / safe_scale,
    })
}

/// 二维步进结果（`step_pet_move` 返回值）
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveStepOutcome {
    /// 是否真的移动了窗口
    moved: bool,
    /// 横向是否被工作区边界挡住
    hit_x: bool,
    /// 纵向是否被工作区边界挡住
    hit_y: bool,
    /// 是否被临时状态（菜单 / 气泡聊天 / 锁定位置 / 拖拽 / 隐藏）挡住而没有移动
    blocked: bool,
    /// 角色轮廓中心（逻辑像素，屏幕坐标）
    center_x: f64,
    center_y: f64,
    /// 轮廓中心可用的取值范围（逻辑像素，已按轮廓尺寸内缩工作区）
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

impl MoveStepOutcome {
    /// 被临时状态挡住时的返回值：前端据此暂停飞行并保留几何信息
    fn blocked() -> Self {
        Self {
            moved: false,
            hit_x: false,
            hit_y: false,
            blocked: true,
            center_x: 0.0,
            center_y: 0.0,
            min_x: 0.0,
            min_y: 0.0,
            max_x: 0.0,
            max_y: 0.0,
        }
    }
}

/// 停靠落位结果（`dock_pet_to_edge` 返回值）
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DockSnapOutcome {
    /// 是否真的移动了窗口
    moved: bool,
    /// 目标侧是否已贴住工作区边缘
    snapped: bool,
    /// 落位后的窗口外框左上角（物理像素）
    x: i32,
    y: i32,
}

/// 按当前（停靠态）角色轮廓一次性贴到工作区左/右边缘，并把对齐后的位置落盘
///
/// 旧实现是「切到停靠态后固定等 220 ms 再向边缘走 1 像素」，靠步进之后的夹紧兜底；
/// 但步进只移动 1 像素，对左右各有 12 像素余量的输入仍差 11 像素且 `hit_edge=false`，
/// 所以角色根本贴不住边缘。这里改为由前端上报**停靠贴图**的 alpha 轮廓，
/// 后端按该轮廓与目标工作区直接算出唯一落位，不再依赖步进与固定等待。
/// 校验角色轮廓矩形是否为有限正尺寸，防止 NaN/零尺寸污染 `visual_bounds`
fn is_valid_visual_bounds(bounds: &InteractiveRect) -> bool {
    bounds.x.is_finite()
        && bounds.y.is_finite()
        && bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0
}

#[tauri::command]
pub(crate) fn dock_pet_to_edge(
    side: String,
    bounds: InteractiveRect,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<DockSnapOutcome, String> {
    ensure_window_label(&window, &["main"])?;
    let dock_side = match side.trim() {
        "left" => DockSide::Left,
        "right" => DockSide::Right,
        other => return Err(format!("停靠方向无效：{other}")),
    };
    if !is_valid_visual_bounds(&bounds) {
        return Ok(DockSnapOutcome {
            moved: false,
            snapped: false,
            x: 0,
            y: 0,
        });
    }
    let Some(main_win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    if APP_EXITING.load(Ordering::SeqCst) || !main_win.is_visible().unwrap_or(false) {
        return Ok(DockSnapOutcome {
            moved: false,
            snapped: false,
            x: 0,
            y: 0,
        });
    }

    // 菜单 / 气泡聊天展开、拖拽中或锁定位置时不动窗口，也不得覆盖 visual_bounds
    {
        let pet_state = app.state::<PetWindowState>();
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.menu_open || guard.bubble_chat_open || guard.dragging || guard.settings.lock_position {
            return Ok(DockSnapOutcome {
                moved: false,
                snapped: false,
                x: 0,
                y: 0,
            });
        }
    }

    let monitor = match main_win.current_monitor().map_err(|err| err.to_string())? {
        Some(monitor) => monitor,
        None => match main_win.primary_monitor().map_err(|err| err.to_string())? {
            Some(monitor) => monitor,
            None => return Err("无法获取宠物所在显示器的工作区".to_string()),
        },
    };
    let safe_scale = resolve_window_scale_factor(&main_win, &monitor);
    let pos = main_win.outer_position().map_err(|err| err.to_string())?;
    let inner_size = main_win.inner_size().map_err(|err| err.to_string())?;

    // 停靠贴图的轮廓与漫步贴图不同：把这份轮廓同步为当前碰撞与内容并集基准，
    // 否则随后的撞边 / 夹紧仍会用旧的 idle/walk 轮廓，导致贴边角色被往屏幕内拉回。
    {
        let pet_state = app.state::<PetWindowState>();
        let mut guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let layout_key = LayoutKey {
            width: inner_size.width,
            height: inner_size.height,
            scale_factor: safe_scale,
        };
        guard.visual_bounds_key = Some(layout_key);
        guard.visual_bounds = Some(bounds.clone());
        if !guard.bubble_chat_open && !guard.menu_open {
            guard.content_bounds_key = Some(layout_key);
            guard.content_bounds = Some(bounds.clone());
        }
    }

    let mapping = resolve_visual_mapping(&main_win, safe_scale, bounds)?;
    let area = monitor.work_area();
    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };
    // 轮廓相对窗口外框的偏移与尺寸（物理像素），可直接交给纯几何函数
    let content_offset = (mapping.visual.x - pos.x, mapping.visual.y - pos.y);
    let content_size = (mapping.visual.width, mapping.visual.height);
    let snap = compute_dock_snap(
        (pos.x, pos.y),
        content_offset,
        content_size,
        area_bounds,
        dock_side,
    );
    pos_trace(
        "dock",
        &format!(
            "side={:?} outer=({},{}) offset={:?} size={:?} area=({},{} {}x{}) -> ({},{}) snapped={} already={}",
            dock_side,
            pos.x,
            pos.y,
            content_offset,
            content_size,
            area_bounds.x,
            area_bounds.y,
            area_bounds.width,
            area_bounds.height,
            snap.position.0,
            snap.position.1,
            snap.snapped,
            snap.already_snapped
        ),
    );

    // 轮廓不可用（尺寸为 0 或宽于工作区）时不动窗口，交由前端在下一帧重试
    if !snap.snapped {
        return Ok(DockSnapOutcome {
            moved: false,
            snapped: false,
            x: pos.x,
            y: pos.y,
        });
    }
    if snap.already_snapped || snap.position == (pos.x, pos.y) {
        return Ok(DockSnapOutcome {
            moved: false,
            snapped: true,
            x: pos.x,
            y: pos.y,
        });
    }

    main_win
        .set_position(Position::Physical(PhysicalPosition::new(
            snap.position.0,
            snap.position.1,
        )))
        .map_err(|err| err.to_string())?;
    // 写后回读：系统缩放 / 磁吸可能微调落点，回读结果更可信
    let (applied_x, applied_y) = main_win
        .outer_position()
        .map(|applied| (applied.x, applied.y))
        .unwrap_or(snap.position);
    // 对齐后的位置必须立刻落盘，否则下次启动会回到未贴边的旧坐标
    persist_main_window_position(&app, &main_win);
    Ok(DockSnapOutcome {
        moved: true,
        snapped: true,
        x: applied_x,
        y: applied_y,
    })
}

/// 查询角色当前是否接近工作区左/右边缘（用于拖拽落位、漫步结束与空闲靠边检测）
#[tauri::command]
pub(crate) fn get_pet_edge_proximity(
    threshold_logical_px: Option<f64>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<String>, String> {
    ensure_window_label(&window, &["main"])?;
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(None);
    }

    let Some(main_win) = app.get_webview_window("main") else {
        return Ok(None);
    };
    if !main_win.is_visible().unwrap_or(false) {
        return Ok(None);
    }

    {
        let pet_state = app.state::<PetWindowState>();
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.menu_open
            || guard.bubble_chat_open
            || guard.dragging
            || guard.settings.lock_position
        {
            return Ok(None);
        }
    }

    let monitor = match main_win.current_monitor().map_err(|err| err.to_string())? {
        Some(monitor) => Some(monitor),
        None => main_win.primary_monitor().map_err(|err| err.to_string())?,
    };
    let Some(monitor) = monitor else {
        return Ok(None);
    };

    let safe_scale = resolve_window_scale_factor(&main_win, &monitor);
    let raw_threshold = threshold_logical_px.unwrap_or(36.0);
    let safe_threshold_logical = if raw_threshold.is_finite() {
        raw_threshold
    } else {
        36.0
    }
    .clamp(0.0, 200.0);
    let threshold_px = (safe_threshold_logical * safe_scale).round() as i32;

    let pos = main_win.outer_position().map_err(|err| err.to_string())?;
    let outer_size = main_win.outer_size().map_err(|err| err.to_string())?;
    let inner_size = main_win.inner_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };

    let logical_bounds = app
        .state::<PetWindowState>()
        .snapshot_visual_bounds(LayoutKey {
            width: inner_size.width,
            height: inner_size.height,
            scale_factor: safe_scale,
        });
    let visual = match logical_bounds {
        Some(bounds) => resolve_visual_mapping(&main_win, safe_scale, bounds)?.visual,
        None => PhysicalBounds {
            x: pos.x,
            y: pos.y,
            width: outer_size.width,
            height: outer_size.height,
        },
    };

    Ok(detect_near_edge(visual, area_bounds, threshold_px).map(|side| match side {
        DockSide::Left => "left".to_string(),
        DockSide::Right => "right".to_string(),
    }))
}

pub(crate) fn reset_pet_position_inner(app: &AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };

    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    let area = monitor.work_area();
    let safe_scale = resolve_window_scale_factor(&window, &monitor);
    let margin = i64::from((24.0 * safe_scale).round() as i32);
    let area_bounds = PhysicalBounds {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };
    let inner_size = window.inner_size().map_err(|err| err.to_string())?;
    let visual_bounds = app.state::<PetWindowState>().snapshot_visual_bounds(LayoutKey {
        width: inner_size.width,
        height: inner_size.height,
        scale_factor: safe_scale,
    });

    // 有角色轮廓时按轮廓归位（右下角留 24 逻辑像素），否则回退整窗可见内容尺寸
    let (target_x, target_y) = if let Some(bounds) = visual_bounds {
        let mapping = resolve_visual_mapping(&window, safe_scale, bounds)?;
        let raw_x = i64::from(area.position.x) + i64::from(area.size.width)
            - i64::from(mapping.visual.width)
            - margin;
        let raw_y = i64::from(area.position.y) + i64::from(area.size.height)
            - i64::from(mapping.visual.height)
            - margin;
        let (visual_x, visual_y) = clamp_position_to_work_area(
            PhysicalBounds {
                x: i32::try_from(raw_x).unwrap_or(area.position.x),
                y: i32::try_from(raw_y).unwrap_or(area.position.y),
                width: mapping.visual.width,
                height: mapping.visual.height,
            },
            area_bounds,
        );
        mapping_window_position(&mapping, visual_x, visual_y)
    } else {
        // 轮廓尺寸与当前窗口不一致时退到客户区（客户区即真实可见边界，没有不可见留白）
        let raw_x = i64::from(area.position.x) + i64::from(area.size.width)
            - i64::from(inner_size.width)
            - margin;
        let raw_y = i64::from(area.position.y) + i64::from(area.size.height)
            - i64::from(inner_size.height)
            - margin;
        clamp_position_to_work_area(
            PhysicalBounds {
                x: i32::try_from(raw_x).unwrap_or(area.position.x),
                y: i32::try_from(raw_y).unwrap_or(area.position.y),
                width: inner_size.width,
                height: inner_size.height,
            },
            area_bounds,
        )
    };

    window
        .set_position(Position::Physical(PhysicalPosition::new(
            target_x, target_y,
        )))
        .map_err(|err| err.to_string())?;

    persist_main_window_position(app, &window);
    Ok(())
}

/// 将主宠物窗口重置到当前显示器工作区右下角安全位置
#[tauri::command]
pub(crate) fn reset_pet_position(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings"])?;
    reset_pet_position_inner(&app)
}

#[cfg(test)]
mod tests {
    use super::{is_valid_visual_bounds, pick_safe_scale};
    use crate::window_math::InteractiveRect;

    #[test]
    fn pick_safe_scale_prefers_window_scale_and_falls_back_safely() {
        assert!((pick_safe_scale(Some(1.5), 1.0) - 1.5).abs() < f64::EPSILON);
        assert!((pick_safe_scale(None, 1.25) - 1.25).abs() < f64::EPSILON);
        assert!((pick_safe_scale(Some(f64::NAN), 1.75) - 1.75).abs() < f64::EPSILON);
        assert!((pick_safe_scale(Some(-1.0), 0.0) - 1.0).abs() < f64::EPSILON);
        assert!((pick_safe_scale(None, f64::INFINITY) - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn valid_visual_bounds_rejects_non_finite_and_non_positive_dimensions() {
        assert!(is_valid_visual_bounds(&InteractiveRect {
            x: 10.0,
            y: 20.0,
            width: 100.0,
            height: 120.0,
        }));
        assert!(!is_valid_visual_bounds(&InteractiveRect {
            x: f64::NAN,
            y: 20.0,
            width: 100.0,
            height: 120.0,
        }));
        assert!(!is_valid_visual_bounds(&InteractiveRect {
            x: 10.0,
            y: 20.0,
            width: 0.0,
            height: 120.0,
        }));
        assert!(!is_valid_visual_bounds(&InteractiveRect {
            x: 10.0,
            y: 20.0,
            width: 100.0,
            height: -5.0,
        }));
        assert!(!is_valid_visual_bounds(&InteractiveRect {
            x: 10.0,
            y: 20.0,
            width: f64::INFINITY,
            height: 120.0,
        }));
    }
}


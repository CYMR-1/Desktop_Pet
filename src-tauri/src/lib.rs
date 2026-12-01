pub mod assets;
pub mod catalog;
pub mod chat_history;
pub mod game_compat;
pub mod llm;
pub mod pet_features;
pub mod screen_capture;
pub mod secret;
pub mod settings;
pub mod shortcuts;
pub mod window_math;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;

use settings::{
    load_settings_from_disk, resolve_settings_path, save_settings_to_disk, AppSettings,
    AppSettingsPatch, LlmSettingsUpdate, PetFeatureSettingsUpdate, PublicAppSettings,
    SettingsPayload,
};
use window_math::{
    clamp_position_to_work_area, compute_content_center_range, compute_dock_snap,
    compute_menu_resize_position, compute_move_step, compute_walk_step,
    compute_walk_step_by_window, is_correction_sane, is_point_in_rects,
    should_apply_position_change, visual_correction_to_work_area, visual_rect_physical, DockSide,
    InteractiveRect, MenuPanelSide, PhysicalBounds,
};

const BASE_WINDOW_WIDTH: f64 = 260.0;
const BASE_WINDOW_HEIGHT: f64 = 290.0;
const MIN_WINDOW_WIDTH: f64 = 220.0;
const MIN_WINDOW_HEIGHT: f64 = 330.0;
const BUBBLE_CHAT_MIN_WIDTH: f64 = 280.0;
const BUBBLE_CHAT_EXTRA_HEIGHT: f64 = 110.0;
/// 右键菜单展开时在角色旁边新增的横向净空（逻辑像素）：菜单本体 192 宽 + 两侧留白
const MENU_PANEL_WIDTH: f64 = 192.0;
/// 右键菜单展开时的最小窗口高度（逻辑像素）：让主菜单不需要滚动即可完整显示
const MENU_PANEL_MIN_HEIGHT: f64 = 392.0;
/// 判断某一侧是否「放得下面板」时预留的安全边距（逻辑像素）
const MENU_PANEL_EDGE_MARGIN: f64 = 10.0;

/// 全局退出标志：置位后立刻中止后台热区轮询并放行窗口关闭销毁
static APP_EXITING: AtomicBool = AtomicBool::new(false);
/// 全局设置窗口创建互斥标志：防止并发重复创建多个设置窗口
static SETTINGS_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);
/// 全局 AI 对话窗口创建互斥标志：防止并发重复创建多个对话窗口
static CHAT_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);

/// RAII 原子标志复位守卫，确保异常返回时也能释放创建锁
struct FlagResetGuard(&'static AtomicBool);

impl Drop for FlagResetGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 自主漫步单步返回结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkStepResult {
    pub moved: bool,
    pub hit_edge: bool,
    pub direction: i32,
}

/// 上报轮廓 / 内容坐标时的布局基准
///
/// 客户区物理尺寸 **或** 显示器缩放因子任一变化，窗口内逻辑坐标都会整体错位，
/// 因此两者必须一起参与「这批坐标是否仍然有效」的判定（只比尺寸会漏掉跨屏 DPI 变化）。
#[derive(Debug, Clone, Copy, PartialEq)]
struct LayoutKey {
    width: u32,
    height: u32,
    scale_factor: f64,
}

impl LayoutKey {
    /// 从窗口几何信息构造布局基准；取不到尺寸时返回 `None`
    fn from_window(window: &WebviewWindow) -> Option<Self> {
        let size = window.inner_size().ok()?;
        let scale = window.scale_factor().unwrap_or(1.0);
        Some(Self {
            width: size.width,
            height: size.height,
            scale_factor: if scale.is_finite() && scale > 0.0 {
                scale
            } else {
                1.0
            },
        })
    }
}

#[derive(Default)]
struct PetWindowInner {
    /// 以 `Arc` 持有，热区轮询线程每 tick 只做一次引用计数克隆，避免 60ms 频率下的堆分配
    rects: Arc<Vec<InteractiveRect>>,
    /// 角色实际轮廓在窗口内的逻辑区域（由前端按 alpha 包围盒上报），用于碰撞与贴边
    visual_bounds: Option<InteractiveRect>,
    /// 上报 `visual_bounds` 时的布局基准；布局变了旧轮廓立即失效
    visual_bounds_key: Option<LayoutKey>,
    /// 当前可见内容（角色 + 气泡聊天界面 / 右键菜单）的并集区域，用于窗口夹紧
    content_bounds: Option<InteractiveRect>,
    /// 上报 `content_bounds` 时的布局基准；布局变了旧并集立即失效
    content_bounds_key: Option<LayoutKey>,
    passthrough_locked: bool,
    dragging: bool,
    menu_open: bool,
    /// 右键菜单面板当前所在的侧向（未展开时为 `None`）
    menu_panel_side: MenuPanelSide,
    /// 为右键菜单额外展开的横向净空（逻辑像素，未展开时为 0）
    menu_panel_width: f64,
    /// 菜单展开时的窗口高度下限（逻辑像素，按屏幕上方可用空间上限收窄；未展开时为 0）
    menu_panel_min_height: f64,
    bubble_chat_open: bool,
    last_cursor_ignored: Option<bool>,
    game_fullscreen_active: bool,
    hidden_by_game_compat: bool,
    settings: AppSettings,
    revision: u64,
    llm_revision: u64,
    load_warning: Option<String>,
    /// 设置窗口创建 / 聚焦期间缓冲的目标分区（含按角色动态生成的 `feature:<id>`）
    pending_settings_section: Option<String>,
}

/// 桌面宠物窗口共享状态（含单一写锁与修订号追踪）
#[derive(Default)]
pub struct PetWindowState {
    write_lock: Mutex<()>,
    inner: Mutex<PetWindowInner>,
}

impl PetWindowState {
    /// 使用已初始化的磁盘配置与可选告警创建共享状态
    pub fn new(initial_settings: AppSettings, load_warning: Option<String>) -> Self {
        let passthrough_locked = initial_settings.passthrough_locked;
        Self {
            write_lock: Mutex::new(()),
            inner: Mutex::new(PetWindowInner {
                rects: Arc::new(Vec::new()),
                visual_bounds: None,
                visual_bounds_key: None,
                content_bounds: None,
                content_bounds_key: None,
                passthrough_locked,
                dragging: false,
                menu_open: false,
                menu_panel_side: MenuPanelSide::None,
                menu_panel_width: 0.0,
                menu_panel_min_height: 0.0,
                bubble_chat_open: false,
                last_cursor_ignored: None,
                game_fullscreen_active: false,
                hidden_by_game_compat: false,
                settings: initial_settings,
                revision: 0,
                llm_revision: 0,
                load_warning,
                pending_settings_section: None,
            }),
        }
    }

    /// 窗口尺寸变更后清空过期热区并重置穿透缓存，返回当前是否锁定鼠标穿透
    pub fn invalidate_rects_on_resize(&self) -> bool {
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.rects = Arc::new(Vec::new());
        // 尺寸变化后旧的可视区域坐标已失效，清空并由前端按新布局重新上报
        guard.visual_bounds = None;
        guard.visual_bounds_key = None;
        guard.content_bounds = None;
        guard.content_bounds_key = None;
        guard.last_cursor_ignored = None;
        guard.passthrough_locked
    }

    /// 更新最近一次生效的鼠标穿透状态缓存
    pub fn set_last_cursor_ignored(&self, ignored: Option<bool>) {
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.last_cursor_ignored = ignored;
    }

    /// 获取当前内存配置的只读快照
    pub fn snapshot_settings(&self) -> AppSettings {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    }

    /// 获取当前配置与 `revision` / `llm_revision`
    pub fn snapshot_with_revisions(&self) -> (AppSettings, u64, u64) {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.settings.clone(), guard.revision, guard.llm_revision)
    }

    /// 获取对外脱敏配置与加载告警
    pub fn snapshot_payload_meta(&self) -> (PublicAppSettings, Option<String>) {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.to_public(guard.revision),
            guard.load_warning.clone(),
        )
    }

    /// 获取角色实际轮廓在窗口内的逻辑区域（未上报时返回 None，回退到整窗内容尺寸）
    ///
    /// 只在「上报时的布局基准」（客户区尺寸 + 显示器缩放）与当前布局一致时才返回：
    /// 窗口缩放 / 气泡展开 / 跨屏 DPI 变化后旧坐标会整体错位，若仍拿它做夹紧就会把
    /// 角色拽到别处，因此基准不匹配时一律视为「未知」，等前端按新布局重新上报。
    fn snapshot_visual_bounds(&self, key: LayoutKey) -> Option<InteractiveRect> {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.visual_bounds_key != Some(key) {
            return None;
        }
        guard.visual_bounds.clone()
    }

    /// 获取当前可见内容并集区域（角色 + 气泡聊天界面 / 右键菜单），用于窗口夹紧
    fn snapshot_content_bounds(&self, key: LayoutKey) -> Option<InteractiveRect> {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.content_bounds_key != Some(key) {
            return None;
        }
        guard.content_bounds.clone()
    }

    /// 是否曾经上报过可见内容并集（不校验尺寸）：用于区分「首次布局」与「尺寸变化后待重新上报」
    pub fn has_content_bounds(&self) -> bool {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.content_bounds.is_some()
    }
}

/// 托盘勾选菜单项句柄，用于在前端与托盘之间同步状态
struct TrayMenuState {
    always_on_top_item: CheckMenuItem<tauri::Wry>,
    passthrough_item: CheckMenuItem<tauri::Wry>,
    lock_position_item: CheckMenuItem<tauri::Wry>,
    auto_walk_item: CheckMenuItem<tauri::Wry>,
    pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)>,
}

/// 校验当前调用窗口标签是否在允许列表中，防止跨窗口越权调用敏感命令
pub(crate) fn ensure_window_label(
    window: &WebviewWindow,
    allowed: &[&str],
) -> Result<(), String> {
    let label = window.label();
    if allowed.contains(&label) {
        Ok(())
    } else {
        Err(format!("窗口 \"{label}\" 无权调用此命令"))
    }
}

/// 校验并归一化设置窗口目标分区名，非法值一律返回 None
///
/// 除八个公共分区外，还接受按角色功能生成的 `feature:<id>` 分区：这里只要求
/// `<id>` 在功能注册表里存在，「当前角色是否真的拥有该功能」由
/// [`resolve_settings_section_for_pet`] 收窄。
pub fn normalize_settings_section(section: Option<&str>) -> Option<String> {
    let trimmed = section?.trim();
    match trimmed {
        "general" | "pets" | "appearance" | "window" | "behavior" | "shortcuts" | "llm"
        | "about" => return Some(trimmed.to_string()),
        _ => {}
    }

    let feature_id = trimmed.strip_prefix("feature:")?;
    crate::pet_features::find_feature(feature_id).map(|spec| spec.section.to_string())
}

/// 按当前角色收窄目标分区
///
/// 角色专属分区只有声明了该功能的角色可见。切到不具备该功能的角色后，
/// 直达链接、右键菜单跳转与待消费跳转会统一回落到默认分区，
/// 而不是把用户停在一个与他当前角色无关的空页面上。
pub fn resolve_settings_section_for_pet(section: Option<&str>, pet_id: &str) -> Option<String> {
    let normalized = normalize_settings_section(section)?;
    let Some(feature_id) = normalized.strip_prefix("feature:") else {
        return Some(normalized);
    };
    catalog::pet_declares_feature(pet_id, feature_id).then_some(normalized)
}

/// 根据当前游戏兼容模式与菜单/气泡输入状态刷新主窗口 `WS_EX_NOACTIVATE` 属性
fn refresh_main_window_no_activate(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let want_no_activate = {
        let state = app.state::<PetWindowState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.game_compat_mode && !guard.menu_open && !guard.bubble_chat_open
    };
    game_compat::set_window_no_activate(&window, want_no_activate);
}

/// 协调游戏兼容模式状态机：全屏进入/退出、自动隐藏或穿透降层及广播状态事件
fn reconcile_game_compat_state(
    app: &AppHandle,
    window: &WebviewWindow,
    fullscreen_detected: bool,
) {
    let is_visible = window.is_visible().unwrap_or(false);
    let state = app.state::<PetWindowState>();

    let (
        next_active,
        behavior,
        want_no_activate,
        do_blur_menu,
        do_shrink_bubble,
        scale,
        do_hide,
        do_show,
        do_set_always_on_top,
        do_force_passthrough,
        do_keep_above_foreground,
        emit_changed,
    ) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let compat_mode = guard.settings.game_compat_mode;
        let behavior = guard.settings.game_compat_behavior.clone();
        let always_on_top = guard.settings.always_on_top;
        let passthrough_locked = guard.settings.passthrough_locked;
        let scale = guard.settings.scale;
        let prev_active = guard.game_fullscreen_active;
        let prev_hidden = guard.hidden_by_game_compat;
        let next_active = compat_mode && fullscreen_detected;

        let mut do_blur_menu = false;
        let mut do_shrink_bubble = false;
        let mut do_hide = false;
        let mut do_show = false;
        let mut do_set_always_on_top: Option<bool> = None;
        let mut do_force_passthrough: Option<bool> = None;
        let mut do_keep_above_foreground = false;

        if next_active {
            if behavior == "hide" {
                if prev_active {
                    do_set_always_on_top = Some(always_on_top);
                }
                if guard.menu_open {
                    guard.menu_open = false;
                    do_blur_menu = true;
                }
                if guard.bubble_chat_open {
                    guard.bubble_chat_open = false;
                    do_shrink_bubble = true;
                }
                if is_visible {
                    guard.hidden_by_game_compat = true;
                    do_hide = true;
                }
            } else if behavior == "passthrough" {
                if prev_hidden {
                    guard.hidden_by_game_compat = false;
                    do_show = true;
                }
                do_set_always_on_top = Some(false);
                do_force_passthrough = Some(true);
            } else {
                // "overlay"：在无边框/窗口化游戏上方保持置顶显示、不抢焦点并全穿透防误点
                if prev_hidden {
                    guard.hidden_by_game_compat = false;
                    do_show = true;
                }
                do_set_always_on_top = Some(true);
                do_force_passthrough = Some(true);
                do_keep_above_foreground = !guard.menu_open && !guard.bubble_chat_open;
            }
        } else {
            if prev_hidden {
                guard.hidden_by_game_compat = false;
                do_show = true;
            }
            if prev_active {
                do_set_always_on_top = Some(always_on_top);
                guard.last_cursor_ignored = None;
                do_force_passthrough = Some(passthrough_locked);
            }
            if compat_mode
                && behavior == "overlay"
                && always_on_top
                && !guard.menu_open
                && !guard.bubble_chat_open
            {
                do_keep_above_foreground = true;
            }
        }

        let want_no_activate = compat_mode && !guard.menu_open && !guard.bubble_chat_open;
        let emit_changed = prev_active != next_active;
        guard.game_fullscreen_active = next_active;

        (
            next_active,
            behavior,
            want_no_activate,
            do_blur_menu,
            do_shrink_bubble,
            scale,
            do_hide,
            do_show,
            do_set_always_on_top,
            do_force_passthrough,
            do_keep_above_foreground,
            emit_changed,
        )
    };

    game_compat::set_window_no_activate(window, want_no_activate);

    // 菜单净空与气泡聊天可能同时处于展开态：先收起菜单面板（内部按旧面板侧把窗口收回），
    // 若它已经完整回收过尺寸，就不再重复 apply 一次气泡收缩（避免同一 tick 两次
    // invalidate + 两次 pet:main-window-resized 让前端连排两次重排）。
    let menu_collapsed = if do_blur_menu {
        let _ = app.emit("pet:window-blurred", ());
        collapse_menu_panel(app, window)
    } else {
        false
    };
    if do_shrink_bubble && !menu_collapsed {
        apply_main_window_scale(window, scale, false);
    }
    if let Some(aot) = do_set_always_on_top {
        let _ = window.set_always_on_top(aot);
    }
    if do_hide {
        let _ = window.hide();
    }
    if do_show {
        game_compat::set_window_no_activate(window, want_no_activate);
        let _ = window.show();
        let _ = clamp_window_position_inner(window);
    }
    if do_keep_above_foreground && (is_visible || do_show) {
        game_compat::ensure_window_above_foreground(window);
    }
    if let Some(ignored) = do_force_passthrough {
        if window.set_ignore_cursor_events(ignored).is_ok() {
            state.set_last_cursor_ignored(Some(ignored));
        }
    }
    if emit_changed {
        let _ = app.emit(
            "pet:game-compat-changed",
            game_compat::GameCompatChangedEvent {
                active: next_active,
                behavior,
            },
        );
    }
}

/// 切换 Windows 系统自启项（仅执行系统副作用，不落盘配置）
fn set_autostart_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch
            .enable()
            .map_err(|err| format!("启用开机自启失败: {err}"))
    } else {
        autolaunch
            .disable()
            .map_err(|err| format!("关闭开机自启失败: {err}"))
    }
}

/// 把「Windows 实际自启状态」转成可读文案（读取失败时如实说明未知）
fn describe_autostart_state(state: Option<bool>) -> &'static str {
    match state {
        Some(true) => "已启用",
        Some(false) => "已关闭",
        None => "未知（读取失败）",
    }
}

/// 先切换系统开机自启、再落盘配置；落盘失败时把系统自启补偿回原状态
///
/// 顺序问题：反过来的话「配置写失败 + 自启已切换」会让内存/磁盘停在旧值，
/// 而 Windows 自启已经变了，开关与实际状态永久不一致。
/// 抽成闭包参数便于用模拟的写入失败验证启用与禁用两个方向。
fn commit_autostart_then_save(
    prev_enabled: bool,
    next_enabled: bool,
    apply_autostart: &mut dyn FnMut(bool) -> Result<(), String>,
    save_settings: &mut dyn FnMut() -> Result<(), String>,
    read_actual: &dyn Fn() -> Option<bool>,
) -> Result<bool, String> {
    let autostart_changed = prev_enabled != next_enabled;
    if autostart_changed {
        // 自启本身失败时配置一律不落盘，保持三者一致
        apply_autostart(next_enabled)?;
    }

    if let Err(save_err) = save_settings() {
        if !autostart_changed {
            return Err(save_err);
        }
        return match apply_autostart(prev_enabled) {
            Ok(()) => Err(format!(
                "保存设置失败：{save_err}；已把开机自启恢复为原来的「{}」",
                describe_autostart_state(Some(prev_enabled))
            )),
            Err(revert_err) => Err(format!(
                "保存设置失败：{save_err}；开机自启已切换为「{}」，但恢复原状态失败（{revert_err}）。Windows 当前实际状态：{}，请重新设置该开关后重试",
                describe_autostart_state(Some(next_enabled)),
                describe_autostart_state(read_actual())
            )),
        };
    }

    Ok(autostart_changed)
}

/// 位置追踪日志：仅在设置 `PET_POS_TRACE` 环境变量（指向日志文件）时写盘
///
/// 用于排查「角色自行漂移」这类只在真机上复现的问题：每次窗口夹紧、漫步、落盘与
/// 恢复都会记录完整的坐标输入输出。未设置环境变量时只做一次读取，零副作用。
fn pos_trace(tag: &str, message: &str) {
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
struct VisualMapping {
    visual: PhysicalBounds,
    inner_x: i32,
    inner_y: i32,
    offset_x: i32,
    offset_y: i32,
}

/// 根据窗口当前位置与前端上报的逻辑轮廓，计算物理可视矩形
fn resolve_visual_mapping(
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
fn mapping_window_position(mapping: &VisualMapping, visual_x: i32, visual_y: i32) -> (i32, i32) {
    let inner_x = visual_x - (mapping.visual.x - mapping.inner_x);
    let inner_y = visual_y - (mapping.visual.y - mapping.inner_y);
    (inner_x - mapping.offset_x, inner_y - mapping.offset_y)
}

/// 内部夹紧主窗口位置到当前显示器工作区内部
///
/// 设计约束（位置自移动防护）：
/// 1. 只计算「越界了多少」并按该位移量平移窗口，绝不重新推导绝对坐标，
///    避免任何坐标空间换算误差被写进窗口位置；
/// 2. 内容完全在工作区内时修正量为 0，函数严格无操作；
/// 3. 上报的轮廓若与当前客户区尺寸不匹配（窗口刚缩放 / 刚恢复），直接放弃本次夹紧；
/// 4. 修正量超过半个窗口时判定为脏数据（旧布局坐标），同样放弃，防止角色被瞬移。
fn clamp_window_position_inner(window: &WebviewWindow) -> Result<(), String> {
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

    // 夹紧基准：优先用可见内容并集，其次角色轮廓，最后才退到整个客户区
    let (reference, reference_kind) = match (content_bounds, visual_bounds) {
        (Some(bounds), _) => (bounds, "content"),
        (None, Some(bounds)) => (bounds, "visual"),
        (None, None) => (
            InteractiveRect {
                x: 0.0,
                y: 0.0,
                width: f64::from(inner_size.width),
                height: f64::from(inner_size.height),
            },
            "window",
        ),
    };

    // 参考矩形在屏幕坐标系下的物理位置（由同一次 inner/outer 读数推出）
    let offset_x = f64::from(inner_pos.x - pos.x) + reference.x * safe_scale;
    let offset_y = f64::from(inner_pos.y - pos.y) + reference.y * safe_scale;
    let visual = PhysicalBounds {
        x: (f64::from(pos.x) + offset_x).round() as i32,
        y: (f64::from(pos.y) + offset_y).round() as i32,
        width: (reference.width * safe_scale).round().max(1.0) as u32,
        height: (reference.height * safe_scale).round().max(1.0) as u32,
    };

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

/// 计算主窗口在不同缩放、气泡聊天与右键菜单展开状态下的逻辑尺寸
pub fn compute_main_window_logical_size(
    scale: f64,
    bubble_chat_open: bool,
    menu_panel_width: f64,
    menu_min_height: f64,
) -> (f64, f64) {
    let normal_w = (BASE_WINDOW_WIDTH * scale).round().max(MIN_WINDOW_WIDTH);
    let normal_h = (BASE_WINDOW_HEIGHT * scale).round().max(MIN_WINDOW_HEIGHT);
    let mut width = normal_w;
    let mut height = normal_h;
    if bubble_chat_open {
        width = width.max(BUBBLE_CHAT_MIN_WIDTH);
        height += BUBBLE_CHAT_EXTRA_HEIGHT;
    }
    if menu_panel_width > 0.0 {
        // 菜单面板是角色旁边的专属净空：只加宽，不挤压原有角色区域；
        // 高度按「屏幕上方可用空间」补到菜单能完整显示为止（放不下时菜单退化为滚动）。
        width += menu_panel_width;
        if menu_min_height > 0.0 {
            height = height.max(menu_min_height);
        }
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
fn apply_main_window_scale(window: &WebviewWindow, scale: f64, bubble_chat_open: bool) -> bool {
    let state = window.state::<PetWindowState>();
    let (menu_panel_side, menu_panel_width, menu_min_height) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.menu_panel_side,
            guard.menu_panel_width,
            guard.menu_panel_min_height,
        )
    };

    let (width, height) =
        compute_main_window_logical_size(scale, bubble_chat_open, menu_panel_width, menu_min_height);

    // 菜单净空路径（含收起）优先走「位置 + 尺寸」一次性下发：
    // 分两笔写会留下一帧中间态，表现为角色在开/关菜单瞬间左右闪一下。
    let written = if menu_panel_side != MenuPanelSide::None {
        resize_window_atomically(window, width, height, menu_panel_side)
            || resize_window_stepped(window, width, height, menu_panel_side)
    } else {
        resize_window_stepped(window, width, height, menu_panel_side)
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

    // 尺寸变化后旧的轮廓 / 内容坐标已失效：先清空。
    // 若此前存在可见内容并集，则不做整窗夹紧（否则会把贴边角色往屏幕内拽），
    // 交由前端按新布局重新上报后夹紧；否则回退整窗夹紧保证窗口不越界。
    let state = window.state::<PetWindowState>();
    let had_content_bounds = state.has_content_bounds();
    let passthrough_locked = state.invalidate_rects_on_resize();
    if !had_content_bounds {
        let _ = clamp_window_position_inner(window);
    }

    if !passthrough_locked && window.set_ignore_cursor_events(false).is_ok() {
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
    side: MenuPanelSide,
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
    let (next_x, next_y) = compute_menu_resize_position(
        pos.x,
        pos.y,
        (old_size.width, old_size.height),
        (new_size.width, new_size.height),
        side,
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
    side: MenuPanelSide,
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
    let (next_x, next_y) = compute_menu_resize_position(
        pos.x,
        pos.y,
        (outer_size.width, outer_size.height),
        (new_width.max(1) as u32, new_height.max(1) as u32),
        side,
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

/// 在单一写入互斥锁保护下更新配置、原子落盘、同步托盘/快捷键并广播脱敏配置
fn mutate_and_commit_settings<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<PublicAppSettings, String>
where
    F: FnOnce(&AppSettings) -> Result<AppSettings, String>,
{
    let state = app.state::<PetWindowState>();
    let _write_guard = match state.write_lock.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    let prev_settings = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.clone()
    };

    let candidate = mutator(&prev_settings)?;
    let sanitized = candidate.sanitized();

    // 先做可回滚的系统副作用（开机自启），再原子落盘；落盘失败会把自启补偿回原状态，
    // 绝不能出现「前端提示保存失败，但 Windows 自启已经切换」的不一致。
    commit_autostart_then_save(
        prev_settings.auto_start,
        sanitized.auto_start,
        &mut |enabled| set_autostart_enabled(app, enabled),
        &mut || save_settings_to_disk(app, &sanitized),
        &|| app.autolaunch().is_enabled().ok(),
    )?;

    let llm_changed = sanitized.llm != prev_settings.llm;
    let shortcuts_changed = sanitized.shortcuts != prev_settings.shortcuts;
    let game_compat_changed = sanitized.game_compat_mode != prev_settings.game_compat_mode
        || sanitized.game_compat_behavior != prev_settings.game_compat_behavior;
    let prev_scale = prev_settings.scale;

    let (bubble_chat_open, game_fullscreen_active, public_settings) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.revision = guard.revision.saturating_add(1);
        if llm_changed {
            guard.llm_revision = guard.revision;
        }
        guard.settings = sanitized.clone();
        guard.passthrough_locked = sanitized.passthrough_locked;
        (
            guard.bubble_chat_open,
            guard.game_fullscreen_active,
            sanitized.to_public(guard.revision),
        )
    };

    if let Some(tray_state) = app.try_state::<TrayMenuState>() {
        let _ = tray_state
            .always_on_top_item
            .set_checked(sanitized.always_on_top);
        let _ = tray_state
            .passthrough_item
            .set_checked(sanitized.passthrough_locked);
        let _ = tray_state
            .lock_position_item
            .set_checked(sanitized.lock_position);
        let _ = tray_state
            .auto_walk_item
            .set_checked(sanitized.auto_walk_enabled);
        for (id, item) in &tray_state.pet_items {
            let _ = item.set_checked(id == &sanitized.pet_id);
        }
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        let tooltip = catalog::tray_tooltip_for_pet(&sanitized.pet_id);
        let _ = tray.set_tooltip(Some(tooltip));
    }

    if let Some(window) = app.get_webview_window("main") {
        let compat_passthrough_active = game_fullscreen_active
            && sanitized.game_compat_mode
            && sanitized.game_compat_behavior == "passthrough";
        let compat_overlay_active = game_fullscreen_active
            && sanitized.game_compat_mode
            && sanitized.game_compat_behavior == "overlay";
        if !compat_passthrough_active {
            let _ = window.set_always_on_top(compat_overlay_active || sanitized.always_on_top);
        }
        if (prev_scale - sanitized.scale).abs() > f64::EPSILON {
            apply_main_window_scale(&window, sanitized.scale, bubble_chat_open);
        }
        if game_compat_changed {
            let detected = if sanitized.game_compat_mode {
                game_compat::detect_fullscreen_game()
            } else {
                false
            };
            reconcile_game_compat_state(app, &window, detected);
        } else {
            refresh_main_window_no_activate(app);
        }
    }

    if shortcuts_changed {
        shortcuts::sync_shortcuts(app, &sanitized.shortcuts);
    }

    let _ = app.emit("pet:settings-changed", &public_settings);
    Ok(public_settings)
}

/// 基于当前内存配置更新指定字段、持久化到磁盘并应用到运行期
pub(crate) fn update_settings_and_apply<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<PublicAppSettings, String>
where
    F: FnOnce(&mut AppSettings),
{
    mutate_and_commit_settings(app, |prev| {
        let mut next = prev.clone();
        mutator(&mut next);
        Ok(next)
    })
}

/// 判断某物理坐标是否值得持久化 / 恢复
///
/// 两条硬性条件：
/// 1. 排除 Windows 最小化窗口的 (-32000, -32000) 占位坐标；
/// 2. 窗口必须与某个显示器工作区有至少 32×32 的可见交集，
///    避免把「已经跑到屏幕外」的坐标存下来、下次启动再被夹紧到左上角。
fn is_restorable_position(window: &WebviewWindow, x: i32, y: i32) -> bool {
    const MINIMIZED_PLACEHOLDER: i32 = -30_000;
    const MIN_VISIBLE_OVERLAP: i64 = 32;

    if x <= MINIMIZED_PLACEHOLDER || y <= MINIMIZED_PLACEHOLDER {
        return false;
    }

    let (window_w, window_h) = window
        .outer_size()
        .map(|size| (size.width.max(1), size.height.max(1)))
        .unwrap_or((1, 1));
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };

    monitors.iter().any(|monitor| {
        let area = monitor.work_area();
        let area_left = i64::from(area.position.x);
        let area_top = i64::from(area.position.y);
        let area_right = area_left + i64::from(area.size.width);
        let area_bottom = area_top + i64::from(area.size.height);

        let left = i64::from(x).max(area_left);
        let top = i64::from(y).max(area_top);
        let right = (i64::from(x) + i64::from(window_w)).min(area_right);
        let bottom = (i64::from(y) + i64::from(window_h)).min(area_bottom);

        right - left >= MIN_VISIBLE_OVERLAP && bottom - top >= MIN_VISIBLE_OVERLAP
    })
}

/// 记录主窗口当前物理位置到配置（在 remember_position 开启时调用，串行加锁防止覆盖并发保存）
///
/// 只记录「真实可见且落在工作区内」的坐标：窗口最小化时 Windows 会把窗口挪到
/// (-32000, -32000) 这类占位坐标，若照单全收，下次启动就会把宠物恢复到屏幕外、
/// 再被夹紧逻辑拽到左上角——这正是「重启后角色跑到左上角」的典型成因。
fn persist_main_window_position(app: &AppHandle, window: &WebviewWindow) {
    let Ok(pos) = window.outer_position() else {
        return;
    };
    if !is_restorable_position(window, pos.x, pos.y) {
        pos_trace(
            "persist-skipped",
            &format!("rejected pos=({},{})", pos.x, pos.y),
        );
        return;
    }

    let state = app.state::<PetWindowState>();
    // 用 try_lock 而不是 lock：设置保存路径（mutate_and_commit_settings）持有写锁期间
    // 可能间接走到这里（夹紧 → 归位 → 落盘），std 的 Mutex 不可重入，同线程二次加锁会永久卡死。
    // 坐标落盘本身是尽力而为，拿不到锁就跳过，下一次拖拽 / 漫步结束会再落一次。
    let _write_guard = match state.write_lock.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            pos_trace(
                "persist-skipped",
                "write lock busy (可能是设置保存路径持有的写锁)",
            );
            return;
        }
    };

    let candidate = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        // 气泡聊天与右键菜单展开期间窗口会临时延展，跳过坐标落盘以免污染常态位置
        if !guard.settings.remember_position
            || guard.bubble_chat_open
            || guard.menu_panel_width > 0.0
        {
            return;
        }
        if guard.settings.last_x == Some(pos.x) && guard.settings.last_y == Some(pos.y) {
            return;
        }
        let mut next = guard.settings.clone();
        next.last_x = Some(pos.x);
        next.last_y = Some(pos.y);
        next
    };

    if save_settings_to_disk(app, &candidate).is_ok() {
        let public = {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.revision = guard.revision.saturating_add(1);
            guard.settings = candidate.clone();
            candidate.to_public(guard.revision)
        };
        let _ = app.emit("pet:settings-changed", &public);
    }
}

/// 统一安全退出整个应用：停止后台轮询线程、销毁所有窗口并退出进程
fn exit_application(app: &AppHandle) {
    if APP_EXITING.swap(true, Ordering::SeqCst) {
        return;
    }
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
    for window in app.webview_windows().values() {
        let _ = window.destroy();
    }
    app.exit(0);
}

/// 恢复并聚焦已存在的设置窗口，并按需定向发送分区跳转事件
fn focus_existing_settings_window(
    app: &AppHandle,
    window: &WebviewWindow,
    section: Option<&str>,
) -> Result<(), String> {
    if let Some(sec) = section {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.pending_settings_section = Some(sec.to_string());
    }
    let _ = window.unminimize();
    window.show().map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())?;
    if let Some(sec) = section {
        let _ = app.emit_to("settings", "pet:settings-navigate", sec);
    }
    Ok(())
}

/// 创建或聚焦唯一的设置窗口（必须在非主线程调用，防止 Windows WebView2 死锁）
pub(crate) fn create_or_focus_settings_window(
    app: AppHandle,
    section: Option<String>,
) -> Result<(), String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    // 三条进入路径（首次创建 / 已存在窗口 / 创建中抢占）在这里统一收窄：
    // 角色专属分区只对声明了该功能的当前角色放行，避免直达链接把用户带到空页面。
    let section = match section {
        Some(requested) => {
            let pet_id = {
                let state = app.state::<PetWindowState>();
                let guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.settings.pet_id.clone()
            };
            resolve_settings_section_for_pet(Some(&requested), &pet_id)
        }
        None => None,
    };

    if let Some(window) = app.get_webview_window("settings") {
        return focus_existing_settings_window(&app, &window, section.as_deref());
    }

    if SETTINGS_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        if let Some(sec) = section {
            let state = app.state::<PetWindowState>();
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.pending_settings_section = Some(sec);
        }
        return Ok(());
    }
    let _guard = FlagResetGuard(&SETTINGS_WINDOW_OPENING);

    // 二次检查，防止并发抢占瞬间已被创建
    if let Some(window) = app.get_webview_window("settings") {
        return focus_existing_settings_window(&app, &window, section.as_deref());
    }

    {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.pending_settings_section = section.clone();
    }

    let settings_url = match section {
        Some(sec) => format!("index.html?window=settings&section={sec}"),
        None => "index.html?window=settings".to_string(),
    };

    let mut builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(settings_url.into()))
        .title("Desktop Pet 设置")
        .inner_size(780.0, 560.0)
        .min_inner_size(660.0, 480.0)
        .resizable(true)
        .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    let window = builder.build().map_err(|err| err.to_string())?;

    // 点击设置窗口关闭按钮时仅隐藏而非销毁，既消除 WebView2 销毁卡死又能瞬时复用
    let win_for_close = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if !APP_EXITING.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = win_for_close.hide();
            }
        }
    });

    let _ = window.set_focus();
    Ok(())
}

/// 恢复并聚焦已存在的 AI 对话窗口
fn focus_existing_chat_window(window: &WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    window.show().map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())?;
    Ok(())
}

/// 创建或聚焦唯一的 AI 对话窗口（必须在非主线程调用，防止 Windows WebView2 死锁）
pub(crate) fn create_or_focus_chat_window(app: AppHandle) -> Result<(), String> {
    if APP_EXITING.load(Ordering::SeqCst) {
        return Ok(());
    }

    if let Some(window) = app.get_webview_window("chat") {
        return focus_existing_chat_window(&window);
    }

    if CHAT_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = FlagResetGuard(&CHAT_WINDOW_OPENING);

    // 二次检查，防止并发抢占瞬间已被创建
    if let Some(window) = app.get_webview_window("chat") {
        return focus_existing_chat_window(&window);
    }

    let mut builder =
        WebviewWindowBuilder::new(&app, "chat", WebviewUrl::App("index.html?window=chat".into()))
            .title("Desktop Pet · AI 对话")
            .inner_size(420.0, 580.0)
            .min_inner_size(340.0, 440.0)
            .resizable(true)
            .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|err| err.to_string())?;
    }

    let window = builder.build().map_err(|err| err.to_string())?;

    // 点击关闭按钮时仅隐藏而非销毁，实现瞬时复用且避免 WebView2 销毁阻塞
    let win_for_close = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if !APP_EXITING.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = win_for_close.hide();
            }
        }
    });

    let _ = window.set_focus();
    Ok(())
}

/// 更新前端交互热区（宠物本体、气泡、右键菜单）
#[tauri::command]
fn update_interactive_rects(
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
fn update_pet_visual_bounds(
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
fn update_window_content_bounds(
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

/// 设置拖拽状态，拖拽期间保持光标事件拦截以避免丢手势
#[tauri::command]
fn set_dragging_state(
    dragging: bool,
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.dragging = dragging;
    Ok(())
}

/// 右键菜单展开布局（返回给前端：菜单放在哪一侧、可以占用多少净空）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuLayout {
    /// 菜单面板所在侧：`left` / `right` / `none`（两侧都放不下时退回「菜单覆盖角色」的旧行为）
    pub side: String,
    /// 为菜单展开的横向净空（逻辑像素，`none` 时为 0）
    pub panel_width: f64,
}

impl ContextMenuLayout {
    /// 未展开时的空布局
    fn closed() -> Self {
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
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuPlacement {
    /// 菜单面板所在侧：`left` / `right` / `none`
    pub side: String,
    /// 为菜单展开的横向净空（逻辑像素，`none` 时为 0）
    pub panel_width: f64,
    /// 未展开菜单时的窗口逻辑宽度（前端据此固定角色区域宽度）
    pub nominal_width: f64,
}

/// 按当前显示器工作区的可用空间决定菜单面板展开侧（优先右侧，其次左侧）
///
/// 同时计算窗口需要补到的高度：菜单约 370 逻辑像素高，而常态窗口只有 330，
/// 因此需要在窗口上方（底边固定，向上生长）补出差额；补多少受「窗口上方到工作区顶部」
/// 的可用空间限制，放不下的部分由菜单自身滚动兜底，绝不把角色顶出屏幕。
fn resolve_menu_panel_layout(window: &WebviewWindow, pet_scale: f64) -> (MenuPanelSide, f64, f64) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return (MenuPanelSide::None, 0.0, 0.0);
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return (MenuPanelSide::None, 0.0, 0.0);
    };

    // 这里有两套完全无关的「缩放」，绝不能混用：
    // - `pet_scale`：角色视觉缩放（0.2–1.8），只影响窗口的逻辑尺寸；
    // - `dpi`：显示器缩放因子，负责物理像素 ↔ 逻辑像素换算。
    // 工作区与窗口位置都是物理像素，因此比较空间必须用 dpi 折算。
    let dpi_scale = window.scale_factor().unwrap_or(1.0);
    let safe_dpi = if dpi_scale.is_finite() && dpi_scale > 0.0 {
        dpi_scale
    } else {
        1.0
    };
    let safe_pet_scale = if pet_scale.is_finite() && pet_scale > 0.0 {
        pet_scale
    } else {
        1.0
    };
    let panel_px = (MENU_PANEL_WIDTH * safe_dpi).round().max(0.0) as i64;
    let margin_px = (MENU_PANEL_EDGE_MARGIN * safe_dpi).round().max(0.0) as i64;

    let area = monitor.work_area();
    let work_left = i64::from(area.position.x);
    let work_top = i64::from(area.position.y);
    let work_right = work_left + i64::from(area.size.width);
    let window_left = i64::from(pos.x);
    let window_right = window_left + i64::from(size.width);
    let room_right = work_right - window_right - margin_px;
    let room_left = window_left - work_left - margin_px;

    let side = if room_right >= panel_px {
        MenuPanelSide::Right
    } else if room_left >= panel_px {
        MenuPanelSide::Left
    } else {
        MenuPanelSide::None
    };
    if side == MenuPanelSide::None {
        return (MenuPanelSide::None, 0.0, 0.0);
    }

    // 高度：常态窗口高度与菜单下限的差额，最多补到「窗口上方可用空间」为止
    let normal_height = compute_main_window_logical_size(safe_pet_scale, false, 0.0, 0.0).1;
    let deficit = (MENU_PANEL_MIN_HEIGHT - normal_height).max(0.0);
    let room_above = (i64::from(pos.y) - work_top - margin_px).max(0) as f64 / safe_dpi;
    let min_height = normal_height + deficit.min(room_above);

    (side, MENU_PANEL_WIDTH, min_height)
}

/// 收起右键菜单面板并把窗口尺寸还原（失焦 / 隐藏等被动关闭路径共用）
///
/// 返回是否实际执行了一次尺寸回收（调用方可据此避免重复 apply）。
fn collapse_menu_panel(app: &AppHandle, window: &WebviewWindow) -> bool {
    let state = app.state::<PetWindowState>();
    let (panel_side, panel_width, panel_min_height, menu_open, scale, bubble_chat_open) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.menu_panel_side,
            guard.menu_panel_width,
            guard.menu_panel_min_height,
            guard.menu_open,
            guard.settings.scale,
            guard.bubble_chat_open,
        )
    };

    if !menu_open && panel_width <= 0.0 && panel_min_height <= 0.0 {
        return false;
    }

    // 「菜单打开」标记必须无条件清掉：两侧都放不下时 `panel_width` 恒为 0，
    // 若在这里提前返回，`menu_open` 会永久为 true —— 依赖它的
    // `WS_EX_NOACTIVATE` 防抢焦点与游戏上方保活都会永久失效，只能重启恢复。
    {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_open = false;
        guard.menu_panel_width = 0.0;
        guard.menu_panel_min_height = 0.0;
    }

    if panel_side == MenuPanelSide::None || panel_width <= 0.0 {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.menu_panel_side = MenuPanelSide::None;
        return false;
    }

    // 按旧面板侧把窗口收回常态尺寸（apply 内部固定对侧边缘，角色不会横向跳动）。
    // 收缩失败必须把面板状态写回，否则状态变成「已收起」而窗口仍停在展开尺寸，
    // 之后再调用也因 `panel_width <= 0` 提前返回，窗口就再也回不来了。
    let restored = apply_main_window_scale(window, scale, bubble_chat_open);

    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if restored {
        guard.menu_panel_side = MenuPanelSide::None;
    } else {
        guard.menu_panel_side = panel_side;
        guard.menu_panel_width = panel_width;
        guard.menu_panel_min_height = panel_min_height;
    }
    restored
}

/// 查询右键菜单摆放预案：菜单该放在角色哪一侧，以及未展开菜单时的窗口宽度
#[tauri::command]
fn get_context_menu_placement(
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<ContextMenuPlacement, String> {
    ensure_window_label(&window, &["main"])?;
    let (scale, bubble_chat_open) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.settings.scale, guard.bubble_chat_open)
    };

    let (side, panel_width, _min_height) = resolve_menu_panel_layout(&window, scale);
    let nominal_width = compute_main_window_logical_size(scale, bubble_chat_open, 0.0, 0.0).0;

    Ok(ContextMenuPlacement {
        side: side.as_str().to_string(),
        panel_width,
        nominal_width,
    })
}

/// 同步右键菜单打开状态：打开时在角色旁边腾出菜单专属净空，并聚焦主窗口以便失焦自动关闭
#[tauri::command]
fn set_context_menu_open(
    open: bool,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<ContextMenuLayout, String> {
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

    let layout = if open {
        let (side, panel_width, panel_min_height) = resolve_menu_panel_layout(&window, scale);
        if side != prev_side || (panel_width - prev_width).abs() > f64::EPSILON {
            {
                let mut guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.menu_panel_side = side;
                guard.menu_panel_width = panel_width;
                guard.menu_panel_min_height = panel_min_height;
            }
            apply_main_window_scale(&window, scale, bubble_chat_open);
        }
        {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.menu_open = true;
        }
        ContextMenuLayout {
            side: side.as_str().to_string(),
            panel_width,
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

/// 切换主窗口气泡聊天展开状态，锚定底部中心点扩展或收起主窗口尺寸
#[tauri::command]
fn set_bubble_chat_open(
    open: bool,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    let (changed, scale, passthrough_locked) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let changed = guard.bubble_chat_open != open;
        guard.bubble_chat_open = open;
        (changed, guard.settings.scale, guard.passthrough_locked)
    };

    refresh_main_window_no_activate(&app);
    if changed {
        apply_main_window_scale(&window, scale, open);
    }
    if open {
        if !changed && !passthrough_locked && window.set_ignore_cursor_events(false).is_ok() {
            state.set_last_cursor_ignored(Some(false));
        }
        let _ = window.set_focus();
    }
    Ok(())
}

/// 设置锁定鼠标穿透并同步系统托盘与持久化配置
#[tauri::command]
fn set_passthrough_locked(
    locked: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    update_settings_and_apply(&app, |s| s.passthrough_locked = locked)?;
    let _ = app.emit("pet:passthrough-changed", locked);
    Ok(())
}

/// 同步窗口置顶状态到窗口、系统托盘与持久化配置
#[tauri::command]
fn set_always_on_top_enabled(
    enabled: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    update_settings_and_apply(&app, |s| s.always_on_top = enabled)?;
    let _ = app.emit("pet:always-on-top-changed", enabled);
    Ok(())
}

/// 设置是否锁定桌面位置并同步系统托盘与持久化配置
#[tauri::command]
fn set_lock_position(locked: bool, window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    update_settings_and_apply(&app, |s| s.lock_position = locked)?;
    Ok(())
}

/// 设置是否开启桌面自主漫步并同步系统托盘与持久化配置
#[tauri::command]
fn set_auto_walk_enabled(
    enabled: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    update_settings_and_apply(&app, |s| s.auto_walk_enabled = enabled)?;
    Ok(())
}

/// 切换并持久化当前宠物角色
#[tauri::command]
fn set_current_pet(
    pet_id: String,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["main", "settings"])?;
    update_settings_and_apply(&app, |s| {
        // 人设已按角色隔离保存，切角只需切换指针，不会把 A 的自定义人设带到 B 身上
        s.pet_id = catalog::resolve_pet_id(&pet_id).to_string();
    })
}

/// 在 Windows 资源管理器中打开配置文件所在目录（若文件已存在则直接选中，仅允许 `settings` 窗口）
#[tauri::command]
fn open_config_dir(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["settings"])?;
    let path = resolve_settings_path(&app)?;
    if path.exists() {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|err| format!("打开配置目录失败: {err}"))?;
    } else {
        let dir = path
            .parent()
            .ok_or_else(|| "无法解析配置目录路径".to_string())?;
        fs::create_dir_all(dir).map_err(|err| format!("创建配置目录失败: {err}"))?;
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|err| format!("打开配置目录失败: {err}"))?;
    }
    Ok(())
}

/// 异步打开或聚焦唯一的设置窗口，支持直达指定分区（避免阻塞主线程消息泵）
#[tauri::command]
async fn open_settings_window(
    section: Option<String>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    let normalized_section = normalize_settings_section(section.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        create_or_focus_settings_window(app, normalized_section)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// 消费设置窗口创建或跳转期间缓冲的目标分区（仅允许 `settings` 窗口）
#[tauri::command]
fn consume_pending_settings_section(
    window: WebviewWindow,
    state: State<'_, PetWindowState>,
) -> Result<Option<String>, String> {
    ensure_window_label(&window, &["settings"])?;
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    Ok(guard.pending_settings_section.take())
}

/// 隐藏设置窗口
#[tauri::command]
fn close_settings_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["settings"])?;
    if let Some(target) = app.get_webview_window("settings") {
        let _ = target.hide();
    }
    Ok(())
}

/// 异步打开或聚焦唯一的 AI 对话窗口
#[tauri::command]
async fn open_chat_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    tauri::async_runtime::spawn_blocking(move || create_or_focus_chat_window(app))
        .await
        .map_err(|err| err.to_string())?
}

/// 隐藏 AI 对话窗口
#[tauri::command]
fn close_chat_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["chat"])?;
    if let Some(target) = app.get_webview_window("chat") {
        let _ = target.hide();
    }
    Ok(())
}

/// 安全退出整个应用
#[tauri::command]
fn exit_app(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings"])?;
    exit_application(&app);
    Ok(())
}

/// 获取当前脱敏应用设置及元信息
#[tauri::command]
fn get_settings(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<SettingsPayload, String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    let (settings, load_warning) = state.snapshot_payload_meta();
    let config_path = resolve_settings_path(&app)
        .map(|path| path.display().to_string())
        .unwrap_or_default();

    Ok(SettingsPayload {
        settings,
        app_version: app.package_info().version.to_string(),
        config_path,
        load_warning,
    })
}

/// 增量更新非 LLM 应用设置并实时生效（仅允许 `settings` 与 `main` 窗口）
#[tauri::command]
fn patch_settings(
    patch: AppSettingsPatch,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings", "main"])?;
    mutate_and_commit_settings(&app, |prev| Ok(prev.clone().apply_patch(patch)))
}

/// 提交某个角色专属功能的设置补丁（仅允许 `settings` 窗口）
///
/// 归属由 `ownerPetId` 显式给出，并在写锁内校验「角色存在 + 角色声明了该功能 +
/// 字段与取值合法」。校验失败整单拒绝，不会留下半写的配置。
#[tauri::command]
fn patch_pet_feature_settings(
    update: PetFeatureSettingsUpdate,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings"])?;
    mutate_and_commit_settings(&app, |prev| {
        let mut next = prev.clone();
        next.apply_pet_feature_patch(&update.owner_pet_id, &update.feature_id, &update.patch)?;
        Ok(next)
    })
}

/// 独立保存大模型配置与当前角色人设（仅允许 `settings` 窗口）
#[tauri::command]
fn save_llm_settings(
    update: LlmSettingsUpdate,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings"])?;
    mutate_and_commit_settings(&app, |prev| {
        if update.enabled || !update.base_url.trim().is_empty() {
            llm::normalize_chat_completions_url(&update.base_url)?;
        }
        if update.enabled && update.model.trim().is_empty() {
            return Err("启用 AI 对话前请先填写模型名称（Model）".to_string());
        }

        let mut next = prev.clone();
        next.llm.enabled = update.enabled;
        next.llm.base_url = update.base_url;
        next.llm.model = update.model;
        if let Some(screen_view_enabled) = update.screen_view_enabled {
            next.llm.screen_view_enabled = screen_view_enabled;
        }

        if let Some(key_update) = update.api_key_update {
            let trimmed = key_update.trim();
            next.llm.api_key = if trimmed.is_empty() {
                String::new()
            } else {
                trimmed.to_string()
            };
        }

        // 人设按角色隔离：**编辑发起时**的 owner（expectedPetId）才是写入目标。
        // 若用户在此期间切了角色，补丁仍然落在原来那个角色名下，不会被写到新角色身上。
        if update.system_prompt_touched {
            let owner = update
                .expected_pet_id
                .as_deref()
                .unwrap_or(prev.pet_id.as_str())
                .trim()
                .to_string();
            if !catalog::is_valid_pet_id(&owner) {
                return Err(format!("未知角色 \"{owner}\"，已拒绝保存人设"));
            }
            next.set_system_prompt_for(&owner, &update.system_prompt);
        }

        Ok(next)
    })
}

/// 恢复默认设置并实时同步（仅允许 `settings` 窗口）
#[tauri::command]
fn reset_settings(window: WebviewWindow, app: AppHandle) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings"])?;
    let public = mutate_and_commit_settings(&app, |_| Ok(AppSettings::default()))?;
    let _ = reset_pet_position_inner(&app);
    Ok(public)
}

/// 将主窗口位置夹紧到当前显示器工作区内部
#[tauri::command]
fn clamp_window_position(window: WebviewWindow) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    clamp_window_position_inner(&window)
}

/// 保存主宠物窗口当前坐标
#[tauri::command]
fn save_current_pet_position(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    if let Some(main_win) = app.get_webview_window("main") {
        persist_main_window_position(&app, &main_win);
    }
    Ok(())
}

/// 执行桌面自主漫步单步移动并处理工作区左右边界反弹
#[tauri::command]
fn step_pet_walk(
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
        if guard.menu_open || guard.bubble_chat_open || guard.settings.lock_position {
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
    let scale = monitor.scale_factor();
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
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
fn step_pet_move(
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
    let scale = monitor.scale_factor();
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };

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
struct MoveStepOutcome {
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
struct DockSnapOutcome {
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
#[tauri::command]
fn dock_pet_to_edge(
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

    // 菜单 / 气泡聊天展开时窗口处于临时布局，此时的轮廓与工作区都不代表角色真实落点
    {
        let pet_state = app.state::<PetWindowState>();
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.menu_open || guard.bubble_chat_open || guard.settings.lock_position {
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
    let scale = monitor.scale_factor();
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
    let pos = main_win.outer_position().map_err(|err| err.to_string())?;
    let inner_size = main_win.inner_size().map_err(|err| err.to_string())?;

    // 停靠贴图的轮廓与漫步贴图不同：把这份轮廓存为当前碰撞基准，
    // 否则随后的撞边 / 夹紧仍会用漫步态轮廓。
    {
        let pet_state = app.state::<PetWindowState>();
        let mut guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.visual_bounds_key = Some(LayoutKey {
            width: inner_size.width,
            height: inner_size.height,
            scale_factor: safe_scale,
        });
        guard.visual_bounds = Some(bounds.clone());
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

fn reset_pet_position_inner(app: &AppHandle) -> Result<(), String> {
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
    let scale = monitor.scale_factor();
    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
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
fn reset_pet_position(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings"])?;
    reset_pet_position_inner(&app)
}

/// 切换主窗口显示或隐藏，并在显示时重新夹紧工作区位置，返回切换后的可见状态
pub(crate) fn toggle_main_window_visibility(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };

    let want_no_activate = {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.hidden_by_game_compat = false;
        guard.settings.game_compat_mode && !guard.menu_open && !guard.bubble_chat_open
    };

    let next_visible = if window.is_visible().unwrap_or(true) {
        let _ = window.hide();
        false
    } else {
        game_compat::set_window_no_activate(&window, want_no_activate);
        let _ = window.show();
        let _ = clamp_window_position_inner(&window);
        if !want_no_activate {
            let _ = window.set_focus();
        }
        true
    };
    let _ = app.emit("pet:visibility-changed", next_visible);
    next_visible
}

/// 供设置窗口或主窗口切换主宠物显示/隐藏
#[tauri::command]
fn toggle_pet_visibility(window: WebviewWindow, app: AppHandle) -> Result<bool, String> {
    ensure_window_label(&window, &["main", "settings"])?;
    Ok(toggle_main_window_visibility(&app))
}

/// 查询主宠物当前是否可见
#[tauri::command]
fn get_pet_visibility(window: WebviewWindow, app: AppHandle) -> Result<bool, String> {
    ensure_window_label(&window, &["main", "settings"])?;
    Ok(app
        .get_webview_window("main")
        .and_then(|win| win.is_visible().ok())
        .unwrap_or(false))
}

/// 查询鼠标左键当前是否仍处于按下状态
///
/// 原生窗口拖拽期间前端可能长时间收不到 `moved` 事件（用户在拖拽中停顿），
/// 仅靠「静默超时」判定拖拽结束会把落位夹紧与位置记忆提前触发，因此以真实按键状态兜底。
#[tauri::command]
fn is_primary_mouse_button_down(window: WebviewWindow) -> Result<bool, String> {
    ensure_window_label(&window, &["main"])?;
    Ok(primary_mouse_button_pressed())
}

/// 读取鼠标左键的物理按下状态（Windows 下查询异步按键状态最高位）
fn primary_mouse_button_pressed() -> bool {
    #[cfg(windows)]
    {
        // SAFETY: GetAsyncKeyState 只读取当前按键状态，无指针参数与生命周期约束
        let state = unsafe { win32_input::GetAsyncKeyState(win32_input::VK_LBUTTON) };
        (state as u16 & 0x8000) != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 读取 Windows 系统双击时限（毫秒）
///
/// 前端双击判定必须跟随系统设置：系统默认约 500ms 且允许用户调高，
/// 写死更短的窗口会把慢速双击误判成两次单击。非 Windows 或读取异常时回退 500ms。
#[tauri::command]
fn get_double_click_time(window: WebviewWindow) -> Result<u32, String> {
    ensure_window_label(&window, &["main"])?;
    Ok(system_double_click_ms())
}

/// 读取系统双击时限的原始值，异常值回退 500ms
fn system_double_click_ms() -> u32 {
    #[cfg(windows)]
    {
        // SAFETY: GetDoubleClickTime 无参数，只读取系统设置，不涉及指针与生命周期
        let value = unsafe { win32_input::GetDoubleClickTime() };
        if value > 0 {
            value
        } else {
            500
        }
    }
    #[cfg(not(windows))]
    {
        500
    }
}

#[cfg(windows)]
mod win32_input {
    /// 鼠标左键虚拟键码
    pub const VK_LBUTTON: i32 = 0x01;

    #[link(name = "user32")]
    extern "system" {
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
        /// 返回系统设置的双击时限（毫秒）
        pub fn GetDoubleClickTime() -> u32;
    }
}

/// 采集宠物所在显示器的当前画面并返回 base64 PNG（允许 `main` 与 `chat` 窗口，且必须在设置中开启「查看屏幕」）
#[tauri::command]
async fn capture_pet_screen(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<screen_capture::ScreenCaptureResult, String> {
    // 桌面气泡（main）与独立 AI 对话窗口（chat）都会发起「查看屏幕」，两者必须同时放行
    ensure_window_label(&window, &["main", "chat"])?;

    let screen_view_enabled = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.llm.screen_view_enabled
    };
    if !screen_view_enabled {
        return Err("尚未在设置中开启「允许宠物查看屏幕」".to_string());
    }

    let target = app.get_webview_window("main").unwrap_or(window);
    // GDI 采集 + PNG 编码为重量级同步操作，必须移出 IPC 主线程，避免整窗冻结
    tauri::async_runtime::spawn_blocking(move || {
        screen_capture::capture_screen(&target).map_err(|err| err.to_message())
    })
    .await
    .map_err(|err| err.to_string())?
}

/// 查询宠物当前所在显示器标识（不采集画面，仅供前端校验截图缓存是否仍属于当前屏幕）
///
/// 与 `capture_pet_screen` 一样只允许在已开启「查看屏幕」时调用：
/// 功能关闭后前端不得再以任何形式探测或复用屏幕画面。
#[tauri::command]
async fn get_pet_display_id(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<String, String> {
    ensure_window_label(&window, &["main", "chat"])?;

    let screen_view_enabled = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.settings.llm.screen_view_enabled
    };
    if !screen_view_enabled {
        return Err("尚未在设置中开启「允许宠物查看屏幕」".to_string());
    }

    let target = app.get_webview_window("main").unwrap_or(window);
    screen_capture::current_display_id(&target).map_err(|err| err.to_message())
}

/// 光标视线跟随事件载荷（`pet:cursor-look`，窗口内逻辑像素坐标）
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorLookPayload {
    x: f64,
    y: f64,
    active: bool,
}

/// 启动后台鼠标热区与游戏兼容轮询，解决 Windows WebView2 开启穿透后无法收到 mouseenter 的问题
fn start_cursor_hit_test_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut loop_tick: u32 = 0;
        // 视线跟随推送节流：记录上次推送的光标坐标与是否处于窗口附近
        let mut last_look: Option<(f64, f64)> = None;
        let mut last_look_active = false;
        // 窗口尺寸与缩放因子变化很少：按周期缓存，避免每次轮询都重复查询
        let mut cached_scale: f64 = 1.0;
        let mut cached_logical_size: Option<(f64, f64)> = None;

        loop {
            std::thread::sleep(Duration::from_millis(60));

            if APP_EXITING.load(Ordering::SeqCst) {
                break;
            }
            if SETTINGS_WINDOW_OPENING.load(Ordering::SeqCst)
                || CHAT_WINDOW_OPENING.load(Ordering::SeqCst)
            {
                continue;
            }

            let Some(window) = app.get_webview_window("main") else {
                break;
            };

            let state = app.state::<PetWindowState>();

            // 约每 900ms 检测一次全屏游戏兼容状态（含隐藏状态恢复，必须在 is_visible 检查前执行）
            if loop_tick.is_multiple_of(15) {
                let (compat_mode, game_fullscreen_active, hidden_by_game_compat) = {
                    let guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    (
                        guard.settings.game_compat_mode,
                        guard.game_fullscreen_active,
                        guard.hidden_by_game_compat,
                    )
                };
                if compat_mode || game_fullscreen_active || hidden_by_game_compat {
                    let detected = if compat_mode {
                        game_compat::detect_fullscreen_game()
                    } else {
                        false
                    };
                    reconcile_game_compat_state(&app, &window, detected);
                }
            } else if loop_tick.is_multiple_of(8) {
                // 约每 480ms 在 overlay 模式下动态保活置顶层，防止无边框/窗口化游戏切回时压过桌宠
                let keep_overlay_top = {
                    let guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.settings.game_compat_mode
                        && guard.settings.game_compat_behavior == "overlay"
                        && !guard.menu_open
                        && !guard.bubble_chat_open
                        && (guard.settings.always_on_top || guard.game_fullscreen_active)
                };
                if keep_overlay_top && window.is_visible().unwrap_or(false) {
                    game_compat::ensure_window_above_foreground(&window);
                }
            }
            loop_tick = loop_tick.wrapping_add(1);

            if !window.is_visible().unwrap_or(false) {
                continue;
            }

            let (rects, passthrough_locked, dragging, last_ignored, game_compat_passthrough) = {
                let guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                let compat_passthrough = guard.game_fullscreen_active
                    && guard.settings.game_compat_mode
                    && (guard.settings.game_compat_behavior == "passthrough"
                        || guard.settings.game_compat_behavior == "overlay");
                (
                    Arc::clone(&guard.rects),
                    guard.passthrough_locked,
                    guard.dragging,
                    guard.last_cursor_ignored,
                    compat_passthrough,
                )
            };

            // 光标位置每轮只取一次：既用于命中检测，也用于向前端推送视线跟随坐标。
            // 缩放因子与窗口逻辑尺寸每 5 个周期（约 300ms）刷新一次，其余周期复用缓存，
            // 兼顾气泡聊天展开 / 缩放切换后的准确性，又避免 16 次/秒的重复窗口查询。
            if cached_logical_size.is_none() || loop_tick.is_multiple_of(5) {
                if let (Ok(scale), Ok(size)) = (window.scale_factor(), window.inner_size()) {
                    cached_scale = if scale > 0.0 { scale } else { 1.0 };
                    cached_logical_size = Some((
                        f64::from(size.width) / cached_scale,
                        f64::from(size.height) / cached_scale,
                    ));
                }
            }

            let cursor_local: Option<(f64, f64, f64, f64)> =
                match (window.cursor_position(), window.inner_position(), cached_logical_size) {
                    (Ok(cursor), Ok(win_pos), Some((window_w, window_h))) => Some((
                        (cursor.x - f64::from(win_pos.x)) / cached_scale,
                        (cursor.y - f64::from(win_pos.y)) / cached_scale,
                        window_w,
                        window_h,
                    )),
                    _ => None,
                };

            // 视线跟随：仅当光标处于窗口附近时推送，离开范围时补发一次 active=false 让前端复位
            if let Some((local_x, local_y, window_w, window_h)) = cursor_local {
                let margin = 48.0;
                let active = local_x >= -margin
                    && local_y >= -margin
                    && local_x <= window_w + margin
                    && local_y <= window_h + margin;
                if active {
                    let moved = last_look
                        .map(|(prev_x, prev_y)| {
                            (prev_x - local_x).abs() >= 1.5 || (prev_y - local_y).abs() >= 1.5
                        })
                        .unwrap_or(true);
                    // 进入范围或位置有变化时才推送，避免光标在屏幕别处移动时产生无意义 IPC
                    if !last_look_active || moved {
                        last_look_active = true;
                        last_look = Some((local_x, local_y));
                        let _ = window.emit(
                            "pet:cursor-look",
                            CursorLookPayload {
                                x: local_x,
                                y: local_y,
                                active: true,
                            },
                        );
                    }
                } else if last_look_active {
                    last_look_active = false;
                    last_look = None;
                    let _ = window.emit(
                        "pet:cursor-look",
                        CursorLookPayload {
                            x: local_x,
                            y: local_y,
                            active: false,
                        },
                    );
                }
            }

            let should_ignore = if game_compat_passthrough {
                true
            } else if dragging {
                false
            } else if passthrough_locked {
                true
            } else if rects.is_empty() {
                // 启动初期或窗口尺寸刚变更尚未收到新热区时，保持可交互避免点击丢失
                false
            } else if let Some((local_x, local_y, _, _)) = cursor_local {
                // 前端热区以视口逻辑像素上报，这里与窗口位置同基准换算后判定命中
                !is_point_in_rects(local_x, local_y, rects.as_slice())
            } else {
                false
            };

            if last_ignored != Some(should_ignore)
                && window.set_ignore_cursor_events(should_ignore).is_ok()
            {
                state.set_last_cursor_ignored(Some(should_ignore));
            }
        }
    });
}

/// 托盘切换宠物角色并持久化
fn handle_tray_switch_pet(app_handle: &AppHandle, pet_id: &str) {
    let resolved_id = catalog::resolve_pet_id(pet_id);
    let _ = update_settings_and_apply(app_handle, |s| {
        // 人设按角色隔离后，切角不需要搬运提示词
        s.pet_id = resolved_id.to_string();
    });
    let _ = app_handle.emit("pet:switch", resolved_id);
}

/// 初始化系统托盘与托盘右键菜单
fn setup_tray(app: &tauri::App, initial_settings: &AppSettings) -> tauri::Result<()> {
    let toggle_visibility =
        MenuItem::with_id(app, "toggle_visibility", "显示 / 隐藏宠物", true, None::<&str>)?;
    let always_on_top_item = CheckMenuItemBuilder::with_id("toggle_always_on_top", "窗口置顶")
        .checked(initial_settings.always_on_top)
        .build(app)?;
    let passthrough_item = CheckMenuItemBuilder::with_id("toggle_passthrough", "锁定鼠标穿透")
        .checked(initial_settings.passthrough_locked)
        .build(app)?;
    let lock_position_item = CheckMenuItemBuilder::with_id("toggle_lock_position", "锁定桌面位置")
        .checked(initial_settings.lock_position)
        .build(app)?;
    let auto_walk_item = CheckMenuItemBuilder::with_id("toggle_auto_walk", "桌面自主漫步")
        .checked(initial_settings.auto_walk_enabled)
        .build(app)?;

    let mut pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)> = Vec::new();
    let mut switch_pet_submenu_builder = SubmenuBuilder::new(app, "切换宠物");

    for (category, pets) in catalog::pets_grouped_by_category() {
        if pets.is_empty() {
            continue;
        }
        let mut category_submenu_builder = SubmenuBuilder::new(app, &category.name);
        for pet in pets {
            let item = CheckMenuItemBuilder::with_id(format!("switch_pet:{}", pet.id), &pet.name)
                .checked(initial_settings.pet_id == pet.id)
                .build(app)?;
            category_submenu_builder = category_submenu_builder.item(&item);
            pet_items.push((pet.id.clone(), item));
        }
        let category_submenu = category_submenu_builder.build()?;
        switch_pet_submenu_builder = switch_pet_submenu_builder.item(&category_submenu);
    }

    let switch_pet_separator = PredefinedMenuItem::separator(app)?;
    let open_pet_library =
        MenuItem::with_id(app, "open_pet_library", "打开角色库...", true, None::<&str>)?;
    let switch_pet_submenu = switch_pet_submenu_builder
        .item(&switch_pet_separator)
        .item(&open_pet_library)
        .build()?;

    let reset_position =
        MenuItem::with_id(app, "reset_position", "重置位置到右下角", true, None::<&str>)?;
    let open_chat = MenuItem::with_id(app, "open_chat", "AI 对话...", true, None::<&str>)?;
    let open_settings = MenuItem::with_id(app, "open_settings", "设置...", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let separator_top = PredefinedMenuItem::separator(app)?;
    let separator_bottom = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_visibility,
            &always_on_top_item,
            &passthrough_item,
            &lock_position_item,
            &auto_walk_item,
            &separator_top,
            &switch_pet_submenu,
            &reset_position,
            &open_chat,
            &open_settings,
            &separator_bottom,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        always_on_top_item: always_on_top_item.clone(),
        passthrough_item: passthrough_item.clone(),
        lock_position_item: lock_position_item.clone(),
        auto_walk_item: auto_walk_item.clone(),
        pet_items,
    });

    let initial_tooltip = catalog::tray_tooltip_for_pet(&initial_settings.pet_id);
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| {
            let id = event.id().as_ref();
            match id {
                "toggle_visibility" => {
                    toggle_main_window_visibility(app_handle);
                }
                "toggle_always_on_top" => {
                    let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                    let _ =
                        update_settings_and_apply(app_handle, |s| s.always_on_top = next_checked);
                    let _ = app_handle.emit("pet:always-on-top-changed", next_checked);
                }
                "toggle_passthrough" => {
                    let next_checked = passthrough_item.is_checked().unwrap_or(false);
                    let _ = update_settings_and_apply(app_handle, |s| {
                        s.passthrough_locked = next_checked;
                    });
                    let _ = app_handle.emit("pet:passthrough-changed", next_checked);
                }
                "toggle_lock_position" => {
                    let next_checked = lock_position_item.is_checked().unwrap_or(false);
                    let _ =
                        update_settings_and_apply(app_handle, |s| s.lock_position = next_checked);
                }
                "toggle_auto_walk" => {
                    let next_checked = auto_walk_item.is_checked().unwrap_or(true);
                    let _ = update_settings_and_apply(app_handle, |s| {
                        s.auto_walk_enabled = next_checked;
                    });
                }
                "open_pet_library" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, Some("pets".to_string()));
                    });
                }
                "reset_position" => {
                    let _ = reset_pet_position_inner(app_handle);
                }
                "open_chat" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_chat_window(app_clone);
                    });
                }
                "open_settings" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, None);
                    });
                }
                "quit" => {
                    exit_application(app_handle);
                }
                _ => {
                    if let Some(pet_id) = id.strip_prefix("switch_pet:") {
                        handle_tray_switch_pet(app_handle, pet_id);
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window_visibility(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder.build(app)?;
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(initial_tooltip));
    }
    Ok(())
}

/// Tauri 应用入口
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("petasset", |ctx, request| {
            assets::handle_petasset_protocol(ctx.app_handle(), request)
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = clamp_window_position_inner(&window);
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    shortcuts::handle_shortcut_triggered(app, shortcut, event.state());
                })
                .build(),
        )
        .manage(llm::LlmChatState::default())
        .manage(shortcuts::ShortcutRuntimeState::default())
        .manage(chat_history::ChatHistoryState::default())
        .setup(|app| {
            // 优先初始化外置宠物目录，确保后续默认配置与人设读取使用外置目录数据
            catalog::init_catalog_from_app(app.handle());

            let (mut initial_settings, load_warning) = load_settings_from_disk(app.handle());
            if let Ok(autostart_enabled) = app.autolaunch().is_enabled() {
                initial_settings.auto_start = autostart_enabled;
            }

            app.manage(PetWindowState::new(initial_settings.clone(), load_warning));

            setup_tray(app, &initial_settings)?;
            shortcuts::sync_shortcuts(app.handle(), &initial_settings.shortcuts);

            if let Some(window) = app.get_webview_window("main") {
                let app_for_main_events = app.handle().clone();
                let window_for_events = window.clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::CloseRequested { .. } => {
                        if !APP_EXITING.load(Ordering::SeqCst) {
                            exit_application(&app_for_main_events);
                        }
                    }
                    tauri::WindowEvent::ScaleFactorChanged { .. } => {
                        // DPI 变化后，窗口内所有逻辑坐标（轮廓 / 内容并集）都失效：
                        // 先作废旧基准并按新 DPI 重新应用尺寸，位置夹紧交给前端重新上报后的
                        // 正常流程。这里既不能用旧坐标夹紧（会把贴边角色往屏幕里拽），
                        // 也不能立刻落盘（会把坐标换算误差写成用户位置）。
                        {
                            let state = app_for_main_events.state::<PetWindowState>();
                            state.invalidate_rects_on_resize();
                        }
                        let (scale, bubble_chat_open) = {
                            let state = app_for_main_events.state::<PetWindowState>();
                            let guard = match state.inner.lock() {
                                Ok(guard) => guard,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            (guard.settings.scale, guard.bubble_chat_open)
                        };
                        apply_main_window_scale(&window_for_events, scale, bubble_chat_open);
                    }
                    tauri::WindowEvent::Focused(false) => {
                        let was_open = {
                            let state = app_for_main_events.state::<PetWindowState>();
                            let guard = match state.inner.lock() {
                                Ok(guard) => guard,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            guard.menu_open
                        };
                        // 失焦即视为菜单关闭：一并把菜单面板让出的窗口尺寸回收，
                        // 否则窗口会一直停在放大状态（前端 effect 可能来不及执行）
                        collapse_menu_panel(&app_for_main_events, &window_for_events);
                        if was_open {
                            let _ = app_for_main_events.emit("pet:window-blurred", ());
                        }
                        refresh_main_window_no_activate(&app_for_main_events);
                    }
                    _ => {}
                });

                let _ = window.set_always_on_top(initial_settings.always_on_top);
                apply_main_window_scale(&window, initial_settings.scale, false);
                refresh_main_window_no_activate(app.handle());

                let restored = if initial_settings.remember_position {
                    if let (Some(x), Some(y)) = (initial_settings.last_x, initial_settings.last_y) {
                        // 仅恢复坐标，不在此处按整窗尺寸夹紧：
                        // 贴边位置允许透明留白越界，用整窗夹紧会把角色往屏幕内拽；
                        // 前端加载后会按角色轮廓 / 可见内容并集重新夹紧。
                        // 但坐标本身必须是「可见且落在某块屏幕内」的，否则宁可回退到默认位置，
                        // 避免把最小化占位坐标或屏幕外坐标恢复出来又被夹到左上角。
                        if is_restorable_position(&window, x, y) {
                            let _ = window
                                .set_position(Position::Physical(PhysicalPosition::new(x, y)));
                            true
                        } else {
                            pos_trace("restore-skipped", &format!("rejected pos=({x},{y})"));
                            false
                        }
                    } else {
                        false
                    }
                } else {
                    false
                };

                if !restored {
                    let _ = reset_pet_position_inner(app.handle());
                }

                if initial_settings.start_minimized {
                    let _ = window.hide();
                }
            }

            start_cursor_hit_test_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_interactive_rects,
            update_pet_visual_bounds,
            update_window_content_bounds,
            set_dragging_state,
            set_context_menu_open,
            get_context_menu_placement,
            set_bubble_chat_open,
            set_passthrough_locked,
            set_always_on_top_enabled,
            set_lock_position,
            set_auto_walk_enabled,
            set_current_pet,
            open_config_dir,
            open_settings_window,
            consume_pending_settings_section,
            close_settings_window,
            open_chat_window,
            close_chat_window,
            llm::send_llm_chat,
            llm::cancel_llm_chat,
            llm::test_llm_connection,
            chat_history::get_chat_history,
            chat_history::save_chat_history,
            chat_history::clear_chat_history,
            chat_history::append_chat_messages,
            shortcuts::get_shortcut_statuses,
            shortcuts::set_shortcuts_paused,
            exit_app,
            get_settings,
            patch_settings,
            patch_pet_feature_settings,
            save_llm_settings,
            reset_settings,
            clamp_window_position,
            save_current_pet_position,
            step_pet_walk,
            step_pet_move,
            dock_pet_to_edge,
            reset_pet_position,
            toggle_pet_visibility,
            get_pet_visibility,
            is_primary_mouse_button_down,
            get_double_click_time,
            capture_pet_screen,
            get_pet_display_id
        ])
        .run(tauri::generate_context!())
        .expect("运行 Desktop Pet 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::{
        compute_main_window_logical_size, normalize_settings_section,
        resolve_settings_section_for_pet, PetWindowState, MENU_PANEL_MIN_HEIGHT, MENU_PANEL_WIDTH,
    };
    use crate::catalog;
    use crate::settings::AppSettings;
    use crate::window_math::InteractiveRect;
    use std::sync::Arc;

    #[test]
    fn normalize_settings_section_accepts_known_sections_and_rejects_invalid() {
        assert_eq!(
            normalize_settings_section(Some("general")),
            Some("general".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("pets")),
            Some("pets".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("appearance")),
            Some("appearance".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("window")),
            Some("window".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("behavior")),
            Some("behavior".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("shortcuts")),
            Some("shortcuts".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("llm")),
            Some("llm".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some("about")),
            Some("about".to_string())
        );
        assert_eq!(
            normalize_settings_section(Some(" pets ")),
            Some("pets".to_string())
        );

        assert_eq!(normalize_settings_section(None), None);
        assert_eq!(normalize_settings_section(Some("")), None);
        assert_eq!(normalize_settings_section(Some("unknown")), None);
        assert_eq!(normalize_settings_section(Some("PETS")), None);
    }

    #[test]
    fn normalize_settings_section_accepts_registered_feature_sections() {
        // 已注册的功能分区放行，未注册的功能标识拒绝
        assert_eq!(
            normalize_settings_section(Some("feature:pixel-form")),
            Some("feature:pixel-form".to_string())
        );
        assert_eq!(normalize_settings_section(Some("feature:unknown")), None);
        assert_eq!(normalize_settings_section(Some("feature:")), None);
    }

    #[test]
    fn resolve_settings_section_for_pet_hides_feature_section_for_other_pets() {
        // 爱弥斯声明了像素形态：直达链接放行
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:pixel-form"), "aemeath"),
            Some("feature:pixel-form".to_string())
        );
        // 胡桃没有声明：同一链接被收窄掉，前端会回落到默认分区
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:pixel-form"), "hutao"),
            None
        );
        // 公共分区不受角色影响
        assert_eq!(
            resolve_settings_section_for_pet(Some("behavior"), "hutao"),
            Some("behavior".to_string())
        );
    }

    #[test]
    fn switching_pets_keeps_each_pet_custom_prompt_isolated() {
        let mut settings = AppSettings {
            pet_id: "hutao".to_string(),
            ..AppSettings::default()
        };
        settings.set_system_prompt_for("hutao", "胡桃专属人设");

        // 切到奥黛塔：拿到的必须是奥黛塔官方人设，不能带出胡桃的自定义内容
        settings.pet_id = "odette".to_string();
        assert_eq!(
            settings.system_prompt_for("odette"),
            catalog::default_system_prompt_for_pet("odette")
        );

        // 切回胡桃：自定义人设还在
        settings.pet_id = "hutao".to_string();
        assert_eq!(settings.system_prompt_for("hutao"), "胡桃专属人设");

        // 传空表示恢复官方人设
        settings.set_system_prompt_for("hutao", "   ");
        assert_eq!(
            settings.system_prompt_for("hutao"),
            catalog::default_system_prompt_for_pet("hutao")
        );
    }

    #[test]
    fn pet_window_state_initializes_with_warning_and_zero_revisions() {
        let state = PetWindowState::new(AppSettings::default(), Some("损坏备份".to_string()));
        let (public, warn) = state.snapshot_payload_meta();
        assert_eq!(public.revision, 0);
        assert_eq!(warn.as_deref(), Some("损坏备份"));
        let (_, rev, llm_rev) = state.snapshot_with_revisions();
        assert_eq!(rev, 0);
        assert_eq!(llm_rev, 0);
    }

    #[test]
    fn compute_main_window_logical_size_expands_only_for_bubble_chat_and_menu_panel() {
        assert_eq!(
            compute_main_window_logical_size(1.0, false, 0.0, 0.0),
            (260.0, 330.0)
        );
        assert_eq!(
            compute_main_window_logical_size(1.0, true, 0.0, 0.0),
            (280.0, 440.0)
        );
        assert_eq!(
            compute_main_window_logical_size(0.5, false, 0.0, 0.0),
            (220.0, 330.0)
        );
        assert_eq!(
            compute_main_window_logical_size(0.5, true, 0.0, 0.0),
            (280.0, 440.0)
        );
        assert_eq!(
            compute_main_window_logical_size(1.5, false, 0.0, 0.0),
            (390.0, 435.0)
        );
        assert_eq!(
            compute_main_window_logical_size(1.5, true, 0.0, 0.0),
            (390.0, 545.0)
        );

        // 菜单面板：只加宽角色旁边的净空，并把高度补到菜单能完整显示的下限
        assert_eq!(
            compute_main_window_logical_size(1.0, false, MENU_PANEL_WIDTH, MENU_PANEL_MIN_HEIGHT),
            (260.0 + MENU_PANEL_WIDTH, MENU_PANEL_MIN_HEIGHT)
        );
        // 高缩放时窗口本来就比菜单下限高：不额外增高
        assert_eq!(
            compute_main_window_logical_size(1.5, false, MENU_PANEL_WIDTH, MENU_PANEL_MIN_HEIGHT),
            (390.0 + MENU_PANEL_WIDTH, 435.0)
        );
        // 屏幕上方空间不足时按可用高度收窄（菜单退化为滚动，角色不被顶出屏幕）
        assert_eq!(
            compute_main_window_logical_size(1.0, false, MENU_PANEL_WIDTH, 350.0),
            (260.0 + MENU_PANEL_WIDTH, 350.0)
        );
    }

    #[test]
    fn invalidate_rects_on_resize_clears_stale_rects_and_resets_cursor_cache() {
        let state = PetWindowState::new(
            AppSettings {
                passthrough_locked: false,
                ..AppSettings::default()
            },
            None,
        );
        {
            let mut guard = state.inner.lock().unwrap();
            guard.rects = Arc::new(vec![InteractiveRect {
                x: 40.0,
                y: 120.0,
                width: 180.0,
                height: 200.0,
            }]);
            guard.last_cursor_ignored = Some(true);
        }

        let locked = state.invalidate_rects_on_resize();
        assert!(!locked);
        {
            let guard = state.inner.lock().unwrap();
            assert!(guard.rects.is_empty());
            assert_eq!(guard.last_cursor_ignored, None);
        }

        state.set_last_cursor_ignored(Some(false));
        assert_eq!(state.inner.lock().unwrap().last_cursor_ignored, Some(false));
    }

    #[test]
    fn autostart_save_failure_reverts_both_directions() {
        // 启用方向：自启先打开，落盘失败后必须再关回原状态
        let mut applied: Vec<bool> = Vec::new();
        let err = super::commit_autostart_then_save(
            false,
            true,
            &mut |enabled| {
                applied.push(enabled);
                Ok(())
            },
            &mut || Err("磁盘写入失败".to_string()),
            &|| Some(false),
        )
        .expect_err("落盘失败必须返回错误");
        assert_eq!(applied, vec![true, false]);
        assert!(err.contains("磁盘写入失败"));
        assert!(err.contains("已把开机自启恢复为原来的「已关闭」"));

        // 禁用方向：自启先关闭，落盘失败后必须再打开
        let mut applied: Vec<bool> = Vec::new();
        let err = super::commit_autostart_then_save(
            true,
            false,
            &mut |enabled| {
                applied.push(enabled);
                Ok(())
            },
            &mut || Err("磁盘已满".to_string()),
            &|| Some(true),
        )
        .expect_err("落盘失败必须返回错误");
        assert_eq!(applied, vec![false, true]);
        assert!(err.contains("已把开机自启恢复为原来的「已启用」"));
    }

    #[test]
    fn autostart_compensation_failure_reports_actual_windows_state() {
        let mut call = 0;
        let err = super::commit_autostart_then_save(
            false,
            true,
            &mut |_enabled| {
                call += 1;
                if call == 1 {
                    Ok(())
                } else {
                    Err("注册表拒绝访问".to_string())
                }
            },
            &mut || Err("磁盘写入失败".to_string()),
            &|| None,
        )
        .expect_err("补偿失败必须返回错误");
        // 补偿失败时如实报告实际状态未知，而不是谎称已恢复
        assert!(err.contains("恢复原状态失败"));
        assert!(err.contains("注册表拒绝访问"));
        assert!(err.contains("未知（读取失败）"));
    }

    #[test]
    fn autostart_unchanged_skips_system_and_save_failure_is_plain() {
        // 自启没有变化：不调用系统接口，落盘失败原样返回
        let mut applied: Vec<bool> = Vec::new();
        let err = super::commit_autostart_then_save(
            true,
            true,
            &mut |enabled| {
                applied.push(enabled);
                Ok(())
            },
            &mut || Err("磁盘写入失败".to_string()),
            &|| Some(true),
        )
        .expect_err("落盘失败必须返回错误");
        assert!(applied.is_empty(), "自启未变化时不应触碰系统设置");
        assert_eq!(err, "磁盘写入失败");

        // 正常路径：先应用自启、再落盘
        let mut applied: Vec<bool> = Vec::new();
        let changed = super::commit_autostart_then_save(
            false,
            true,
            &mut |enabled| {
                applied.push(enabled);
                Ok(())
            },
            &mut || Ok(()),
            &|| Some(true),
        )
        .expect("保存应成功");
        assert!(changed);
        assert_eq!(applied, vec![true]);

        // 应用自启失败时绝不落盘
        let mut saved = false;
        let err = super::commit_autostart_then_save(
            false,
            true,
            &mut |_enabled| Err("启用开机自启失败: 拒绝访问".to_string()),
            &mut || {
                saved = true;
                Ok(())
            },
            &|| Some(false),
        )
        .expect_err("自启失败必须返回错误");
        assert!(!saved, "系统自启失败时不得写入配置");
        assert!(err.contains("拒绝访问"));
    }
}

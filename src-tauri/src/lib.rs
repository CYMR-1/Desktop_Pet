pub mod about;
pub mod assets;
pub mod catalog;
pub mod chat_history;
pub mod companion;
pub mod env_context;
pub mod game_compat;
pub mod llm;
pub mod pet_features;
pub mod screen_capture;
pub mod screen_view;
pub mod secret;
pub mod settings;
pub mod shortcuts;
mod hit_test;
mod menu_panel;
mod motion;
mod settings_commit;
mod interaction_commands;
mod position;
mod rects;
mod settings_commands;
mod window_lifecycle;
mod window_size;
mod tray;
pub mod window_math;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use hit_test::start_cursor_hit_test_loop;
use menu_panel::collapse_menu_panel;
// 运动命令已迁到 motion 模块，托盘与本文件仍通过 crate 根复用落位重置
pub(crate) use motion::reset_pet_position_inner;
// 尺寸计算与缩放应用迁到 window_size，测试与 menu_panel 仍从 crate 根引用
pub(crate) use window_size::apply_main_window_scale;
pub use window_size::compute_main_window_logical_size;
// 设置提交通道迁到 settings_commit，命令层与托盘仍从 crate 根调用
pub(crate) use interaction_commands::toggle_main_window_visibility;
// 位置换算与夹紧迁到 position，运动命令与窗口尺寸仍从 crate 根引用
pub(crate) use position::{
    clamp_window_position_inner, mapping_window_position, pos_trace, resolve_visual_mapping,
};
pub(crate) use window_lifecycle::{
    create_or_focus_chat_window, create_or_focus_settings_window, exit_application,
};
pub(crate) use settings_commit::{
    is_restorable_position, mutate_and_commit_settings, persist_main_window_position,
    update_settings_and_apply,
};
use tray::setup_tray;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Position,
    WebviewWindow,
};
use tauri_plugin_autostart::ManagerExt;

use settings::{
    load_settings_from_disk, AppSettings, PublicAppSettings,
};
use window_math::{
    InteractiveRect, MenuPanelSide,
};

pub(crate) const BASE_WINDOW_WIDTH: f64 = 260.0;
pub(crate) const BASE_WINDOW_HEIGHT: f64 = 290.0;
pub(crate) const MIN_WINDOW_WIDTH: f64 = 220.0;
/// 主窗口逻辑最小高度（逻辑像素）：常态直接覆盖完整右键主菜单（约 384px + 上下 16px 边距 + 跨 DPI 余量），
/// 使展开/收起右键菜单时**完全不改变窗口高度与纵坐标**，根除 Win32 向上扩窗与 WebView2 异步重排之间的上下闪烁
pub(crate) const MIN_WINDOW_HEIGHT: f64 = 404.0;
pub(crate) const BUBBLE_CHAT_MIN_WIDTH: f64 = 280.0;
/// 气泡聊天展开时的最小窗口高度（逻辑像素）：低缩放下维持既有 440px，不因常态最小高度提升而异常撑大
pub(crate) const BUBBLE_CHAT_MIN_HEIGHT: f64 = 440.0;
pub(crate) const BUBBLE_CHAT_EXTRA_HEIGHT: f64 = 110.0;
/// 右键菜单展开时在角色旁边新增的横向净空（逻辑像素）：菜单本体 192 宽 + 两侧留白
pub(crate) const MENU_PANEL_WIDTH: f64 = 192.0;

/// 全局退出标志：置位后立刻中止后台热区轮询并放行窗口关闭销毁
pub(crate) static APP_EXITING: AtomicBool = AtomicBool::new(false);
/// 全局设置窗口创建互斥标志：防止并发重复创建多个设置窗口
pub(crate) static SETTINGS_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);
/// 全局 AI 对话窗口创建互斥标志：防止并发重复创建多个对话窗口
pub(crate) static CHAT_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);
/// 全局右键菜单窗口创建互斥标志：防止并发重复创建多个菜单窗口
pub(crate) static MENU_WINDOW_OPENING: AtomicBool = AtomicBool::new(false);

/// RAII 原子标志复位守卫，确保异常返回时也能释放创建锁
pub(crate) struct FlagResetGuard(pub(crate) &'static AtomicBool);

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
pub(crate) struct LayoutKey {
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
pub(crate) struct PetWindowInner {
    /// 以 `Arc` 持有，热区轮询线程每 tick 只做一次引用计数克隆，避免 60ms 频率下的堆分配
    pub(crate) rects: Arc<Vec<InteractiveRect>>,
    /// 角色实际轮廓在窗口内的逻辑区域（由前端按 alpha 包围盒上报），用于碰撞与贴边
    pub(crate) visual_bounds: Option<InteractiveRect>,
    /// 上报 `visual_bounds` 时的布局基准；布局变了旧轮廓立即失效
    pub(crate) visual_bounds_key: Option<LayoutKey>,
    /// 当前可见内容（角色 + 气泡聊天界面 / 右键菜单）的并集区域，用于窗口夹紧
    pub(crate) content_bounds: Option<InteractiveRect>,
    /// 上报 `content_bounds` 时的布局基准；布局变了旧并集立即失效
    pub(crate) content_bounds_key: Option<LayoutKey>,
    pub(crate) passthrough_locked: bool,
    pub(crate) dragging: bool,
    pub(crate) menu_open: bool,
    /// 右键菜单面板当前所在的侧向（未展开时为 `None`）
    pub(crate) menu_panel_side: MenuPanelSide,
    /// 为右键菜单额外展开的横向净空（逻辑像素，未展开时为 0）
    pub(crate) menu_panel_width: f64,
    /// 菜单面板状态机代次，用于拦截失焦收起回写并发新展开的菜单侧向
    pub(crate) menu_generation: u64,
    /// 独立右键菜单窗口最近一次展示状态快照（供首次创建挂载时水合）
    pub(crate) menu_state_snapshot: Option<menu_panel::ContextMenuPopupState>,
    pub(crate) bubble_chat_open: bool,
    pub(crate) last_cursor_ignored: Option<bool>,
    pub(crate) game_fullscreen_active: bool,
    pub(crate) hidden_by_game_compat: bool,
    pub(crate) settings: AppSettings,
    pub(crate) revision: u64,
    /// 仅由显式配置提交路径递增的顺序号，用于释放写锁后判定副作用是否已过期
    pub(crate) commit_seq: u64,
    pub(crate) llm_revision: u64,
    pub(crate) load_warning: Option<String>,
    /// 磁盘配置读取是否处于降级态（读取故障/非法 UTF-8/损坏备份失败），为 true 时禁止后台位置自动落盘覆写
    pub(crate) disk_read_degraded: bool,
    /// 设置窗口创建 / 聚焦期间缓冲的目标分区（含按角色动态生成的 `feature:<id>`）
    pub(crate) pending_settings_section: Option<String>,
}

/// 桌面宠物窗口共享状态（含单一写锁与修订号追踪）
#[derive(Default)]
pub struct PetWindowState {
    pub(crate) write_lock: Mutex<()>,
    pub(crate) inner: Mutex<PetWindowInner>,
}

impl PetWindowState {
    /// 使用已初始化的磁盘配置、可选告警及降级标志创建共享状态
    pub fn new(
        initial_settings: AppSettings,
        load_warning: Option<String>,
        disk_read_degraded: bool,
    ) -> Self {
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
                menu_generation: 0,
                menu_state_snapshot: None,
                bubble_chat_open: false,
                last_cursor_ignored: None,
                game_fullscreen_active: false,
                hidden_by_game_compat: false,
                settings: initial_settings,
                revision: 0,
                commit_seq: 0,
                llm_revision: 0,
                load_warning,
                disk_read_degraded,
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

    /// 获取提交顺序号、修订号与最新运行期状态快照（供释放写锁后做副作用过期判定）
    pub(crate) fn snapshot_commit_state(&self) -> (u64, u64, AppSettings, bool, bool) {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.commit_seq,
            guard.revision,
            guard.settings.clone(),
            guard.bubble_chat_open,
            guard.game_fullscreen_active,
        )
    }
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
        "general" | "pets" | "companion" | "appearance" | "window" | "behavior" | "reminders"
        | "shortcuts" | "llm" | "about" => return Some(trimmed.to_string()),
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

/// 计算主窗口是否应启用 `WS_EX_NOACTIVATE`（不抢占前台/菜单焦点）
///
/// 独立右键菜单窗口打开期间主窗口也必须保持 `WS_EX_NOACTIVATE`，
/// 避免在主窗口连续右键点击宠物时主窗口抢走菜单窗口焦点导致闪关。
pub(crate) fn compute_main_window_no_activate(
    game_compat_mode: bool,
    menu_open: bool,
    bubble_chat_open: bool,
) -> bool {
    (game_compat_mode && !bubble_chat_open) || menu_open
}

/// 根据当前游戏兼容模式与菜单/气泡输入状态刷新主窗口 `WS_EX_NOACTIVATE` 属性
pub(crate) fn refresh_main_window_no_activate(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let want_no_activate = {
        let state = app.state::<PetWindowState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        compute_main_window_no_activate(
            guard.settings.game_compat_mode,
            guard.menu_open,
            guard.bubble_chat_open,
        )
    };
    game_compat::set_window_no_activate(&window, want_no_activate);
}

/// 协调游戏兼容模式状态机：全屏进入/退出、自动隐藏或穿透降层及广播状态事件
pub(crate) fn reconcile_game_compat_state(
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

        let want_no_activate = compute_main_window_no_activate(
            compat_mode,
            guard.menu_open,
            guard.bubble_chat_open,
        );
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
    if do_shrink_bubble {
        // 无论是否由 collapse_menu_panel 一并收回尺寸，都必须通知主窗口同步关闭气泡 UI 与中断在途请求
        let _ = app.emit_to("main", "pet:bubble-chat-closed", ());
        if !menu_collapsed {
            apply_main_window_scale(window, scale, false);
        }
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
        if let Some(env_state) = app.try_state::<env_context::EnvContextState>() {
            env_state.notify_refresh();
        }
    }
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
        .manage(about::AppUpdateState::default())
        .manage(env_context::EnvContextState::default())
        .setup(|app| {
            // 优先初始化外置宠物目录，确保后续默认配置与人设读取使用外置目录数据
            catalog::init_catalog_from_app(app.handle());

            let initial_companion_profile = companion::load_companion_profile_from_disk(app.handle());
            app.manage(companion::CompanionState::new(initial_companion_profile));

            let loaded_settings = load_settings_from_disk(app.handle());
            let mut initial_settings = loaded_settings.settings;
            if let Ok(autostart_enabled) = app.autolaunch().is_enabled() {
                initial_settings.auto_start = autostart_enabled;
            }

            app.manage(PetWindowState::new(
                initial_settings.clone(),
                loaded_settings.warning,
                loaded_settings.disk_read_degraded,
            ));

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
                        // DPI 变化后先交由 apply_main_window_scale 判断 has_content_bounds 与 dragging，
                        // 不能在此提前清空 content_bounds（否则会误退回整窗夹紧、把贴边角色往屏幕里拽）；
                        // 仅在缩放写入失败时兜底作废旧坐标并通知前端重报。
                        let (scale, bubble_chat_open) = {
                            let state = app_for_main_events.state::<PetWindowState>();
                            let guard = match state.inner.lock() {
                                Ok(guard) => guard,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            (guard.settings.scale, guard.bubble_chat_open)
                        };
                        let resized =
                            apply_main_window_scale(&window_for_events, scale, bubble_chat_open);
                        if !resized {
                            let state = app_for_main_events.state::<PetWindowState>();
                            state.invalidate_rects_on_resize();
                            let _ = window_for_events.emit("pet:main-window-resized", ());
                        }
                    }
                    tauri::WindowEvent::Focused(false) => {
                        let (was_open, has_legacy_panel) = {
                            let state = app_for_main_events.state::<PetWindowState>();
                            let guard = match state.inner.lock() {
                                Ok(guard) => guard,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            (guard.menu_open, guard.menu_panel_width > 0.0)
                        };
                        // 独立右键菜单窗口打开后会主动聚焦：不能因 main 失焦而误关菜单，
                        // 仅当存在遗留内联扩窗面板时才回收主窗口尺寸；桌面失焦关闭由 menu 窗口自身处理。
                        if has_legacy_panel {
                            collapse_menu_panel(&app_for_main_events, &window_for_events);
                            if was_open {
                                let _ = app_for_main_events.emit("pet:window-blurred", ());
                            }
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
            env_context::start_env_context_loop(app.handle().clone());
            // 延时执行空闲清扫（清理残留 *.part 临时文件），并在开启「自动下载更新」时于后台静默检查更新
            about::schedule_background_update_on_startup(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            rects::update_interactive_rects,
            rects::update_pet_visual_bounds,
            rects::update_window_content_bounds,
            settings_commands::set_dragging_state,
            menu_panel::open_context_menu_window,
            menu_panel::update_context_menu_state,
            menu_panel::close_context_menu_window,
            menu_panel::get_context_menu_state,
            menu_panel::dispatch_context_menu_action,
            settings_commands::set_bubble_chat_open,
            settings_commands::set_passthrough_locked,
            settings_commands::set_always_on_top_enabled,
            settings_commands::set_lock_position,
            settings_commands::set_auto_walk_enabled,
            settings_commands::set_current_pet,
            window_lifecycle::open_config_dir,
            window_lifecycle::open_project_repository,
            about::open_about_link,
            about::get_app_update_state,
            about::check_app_update,
            about::download_app_update,
            about::launch_downloaded_update,
            window_lifecycle::open_settings_window,
            window_lifecycle::consume_pending_settings_section,
            window_lifecycle::close_settings_window,
            window_lifecycle::open_chat_window,
            window_lifecycle::close_chat_window,
            llm::send_llm_chat,
            llm::cancel_llm_chat,
            llm::test_llm_connection,
            chat_history::get_chat_history,
            chat_history::save_chat_history,
            chat_history::clear_chat_history,
            chat_history::append_chat_messages,
            chat_history::migrate_chat_history,
            companion::get_companion_profile,
            companion::record_companion_event,
            companion::reset_companion_profile,
            env_context::get_env_context_snapshot,
            shortcuts::get_shortcut_statuses,
            shortcuts::set_shortcuts_paused,
            window_lifecycle::exit_app,
            settings_commands::get_settings,
            settings_commands::patch_settings,
            settings_commands::patch_pet_feature_settings,
            settings_commands::save_llm_settings,
            settings_commands::reset_settings,
            motion::clamp_window_position,
            motion::save_current_pet_position,
            motion::step_pet_walk,
            motion::step_pet_move,
            motion::dock_pet_to_edge,
            motion::get_pet_edge_proximity,
            motion::reset_pet_position,
            interaction_commands::toggle_pet_visibility,
            interaction_commands::get_pet_visibility,
            interaction_commands::is_primary_mouse_button_down,
            interaction_commands::get_double_click_time,
            interaction_commands::capture_pet_screen,
            interaction_commands::get_pet_display_id,
            interaction_commands::get_pet_catalog_version
        ])
        .run(tauri::generate_context!())
        .expect("运行 Desktop Pet 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::{
        compute_main_window_logical_size, compute_main_window_no_activate,
        normalize_settings_section, resolve_settings_section_for_pet, PetWindowState,
        MENU_PANEL_WIDTH, MIN_WINDOW_HEIGHT,
    };
    use crate::catalog;
    use crate::settings::AppSettings;
    use crate::settings_commit::commit_autostart_then_save;
    use crate::window_math::{compute_menu_resize_position, InteractiveRect, MenuPanelSide};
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
            normalize_settings_section(Some("companion")),
            Some("companion".to_string())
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
            normalize_settings_section(Some("reminders")),
            Some("reminders".to_string())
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
        assert_eq!(
            normalize_settings_section(Some("feature:frost-bell")),
            Some("feature:frost-bell".to_string())
        );
        assert_eq!(normalize_settings_section(Some("feature:unknown")), None);
        assert_eq!(normalize_settings_section(Some("feature:")), None);
    }

    #[test]
    fn resolve_settings_section_for_pet_hides_feature_section_for_other_pets() {
        // 爱弥斯声明了像素形态，绯雪声明了铃音祈福：各自直达链接放行、彼此隔离
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:pixel-form"), "aemeath"),
            Some("feature:pixel-form".to_string())
        );
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:frost-bell"), "hiyuki"),
            Some("feature:frost-bell".to_string())
        );
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:frost-bell"), "aemeath"),
            None
        );
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:pixel-form"), "hiyuki"),
            None
        );
        // 胡桃没有声明：同一链接被收窄掉，前端会回落到默认分区
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:pixel-form"), "hutao"),
            None
        );
        assert_eq!(
            resolve_settings_section_for_pet(Some("feature:frost-bell"), "hutao"),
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
        let state = PetWindowState::new(AppSettings::default(), Some("损坏备份".to_string()), true);
        let (public, warn) = state.snapshot_payload_meta();
        assert_eq!(public.revision, 0);
        assert_eq!(warn.as_deref(), Some("损坏备份"));
        let (_, rev, llm_rev) = state.snapshot_with_revisions();
        assert_eq!(rev, 0);
        assert_eq!(llm_rev, 0);
        assert!(state.inner.lock().unwrap().disk_read_degraded);
    }

    #[test]
    fn compute_main_window_logical_size_expands_only_for_bubble_chat_and_menu_panel() {
        assert_eq!(
            compute_main_window_logical_size(1.0, false, 0.0),
            (260.0, MIN_WINDOW_HEIGHT)
        );
        assert_eq!(
            compute_main_window_logical_size(1.0, true, 0.0),
            (280.0, 440.0)
        );
        assert_eq!(
            compute_main_window_logical_size(0.5, false, 0.0),
            (220.0, MIN_WINDOW_HEIGHT)
        );
        assert_eq!(
            compute_main_window_logical_size(0.5, true, 0.0),
            (280.0, 440.0)
        );
        assert_eq!(
            compute_main_window_logical_size(1.5, false, 0.0),
            (390.0, 435.0)
        );
        assert_eq!(
            compute_main_window_logical_size(1.5, true, 0.0),
            (390.0, 545.0)
        );

        // 菜单面板：只加宽角色旁边的净空，窗口高度严格保持不变
        assert_eq!(
            compute_main_window_logical_size(1.0, false, MENU_PANEL_WIDTH),
            (260.0 + MENU_PANEL_WIDTH, MIN_WINDOW_HEIGHT)
        );
        assert_eq!(
            compute_main_window_logical_size(1.5, false, MENU_PANEL_WIDTH),
            (390.0 + MENU_PANEL_WIDTH, 435.0)
        );
    }

    #[test]
    fn context_menu_open_never_changes_window_height_across_all_scales() {
        // 覆盖 20%–180% 全缩放区间与气泡开/关状态：展开右键菜单绝不改变高度或纵坐标
        for scale in [0.2, 0.5, 0.8, 1.0, 1.2, 1.35, 1.4, 1.5, 1.8] {
            for bubble_open in [false, true] {
                let (w_closed, h_closed) = compute_main_window_logical_size(scale, bubble_open, 0.0);
                let (w_open, h_open) =
                    compute_main_window_logical_size(scale, bubble_open, MENU_PANEL_WIDTH);

                assert_eq!(w_open, w_closed + MENU_PANEL_WIDTH);
                assert_eq!(h_open, h_closed, "scale={scale}, bubble_open={bubble_open}");
                assert!(h_closed >= 404.0);

                // 物理尺寸换算后，无论在右侧还是左侧展开/收起，窗口顶边 y 都必须恒等
                let normal_px = ((w_closed * 1.5).round() as u32, (h_closed * 1.5).round() as u32);
                let expanded_px = ((w_open * 1.5).round() as u32, (h_open * 1.5).round() as u32);

                let (rx, ry) =
                    compute_menu_resize_position(1000, 600, normal_px, expanded_px, MenuPanelSide::Right);
                assert_eq!((rx, ry), (1000, 600));
                let (lx, ly) =
                    compute_menu_resize_position(1000, 600, normal_px, expanded_px, MenuPanelSide::Left);
                assert_eq!(ly, 600);
                assert_eq!(
                    compute_menu_resize_position(lx, ly, expanded_px, normal_px, MenuPanelSide::Left),
                    (1000, 600)
                );
            }
        }
    }

    #[test]
    fn invalidate_rects_on_resize_clears_stale_rects_and_resets_cursor_cache() {
        let state = PetWindowState::new(
            AppSettings {
                passthrough_locked: false,
                ..AppSettings::default()
            },
            None,
            false,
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
        let err = commit_autostart_then_save(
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
        let err = commit_autostart_then_save(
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
        let err = commit_autostart_then_save(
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
        let err = commit_autostart_then_save(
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
        let changed = commit_autostart_then_save(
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
        let err = commit_autostart_then_save(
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

    #[test]
    fn compute_main_window_no_activate_keeps_menu_focus_isolated() {
        // 菜单打开期间无论游戏兼容模式是否启用，主窗口都必须保持 WS_EX_NOACTIVATE，
        // 避免连续右键主窗口时抢走独立菜单弹窗焦点。
        assert!(compute_main_window_no_activate(false, true, false));
        assert!(compute_main_window_no_activate(true, true, false));
        assert!(compute_main_window_no_activate(true, true, true));

        // 菜单关闭后：气泡聊天打开时主窗口需要获取焦点输入，关闭时遵循游戏兼容模式
        assert!(!compute_main_window_no_activate(true, false, true));
        assert!(!compute_main_window_no_activate(false, false, false));
        assert!(compute_main_window_no_activate(true, false, false));
    }
}
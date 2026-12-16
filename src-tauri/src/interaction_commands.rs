//! 主窗口交互命令：可见性、鼠标按键与系统设置、屏幕采集
//!
//! 这些命令都只作用于主窗口，且都必须先通过窗口来源校验。屏幕采集额外要求
//! 用户在设置中显式开启「允许宠物查看屏幕」，并且只允许 `main` / `chat` 两个窗口调用。

use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::game_compat;
use crate::catalog;
use crate::screen_capture;
use crate::screen_view;
use crate::hit_test::win32_input;
use crate::{
    clamp_window_position_inner, ensure_window_label, PetWindowState,
};
/// 将主窗口位置夹紧到当前显示器工作区内部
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
        crate::compute_main_window_no_activate(
            guard.settings.game_compat_mode,
            guard.menu_open,
            guard.bubble_chat_open,
        )
    };

    let next_visible = if window.is_visible().unwrap_or(true) {
        crate::menu_panel::force_hide_context_menu_window(app);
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
pub(crate) fn toggle_pet_visibility(window: WebviewWindow, app: AppHandle) -> Result<bool, String> {
    ensure_window_label(&window, &["main", "settings"])?;
    Ok(toggle_main_window_visibility(&app))
}

/// 查询主宠物当前是否可见
#[tauri::command]
pub(crate) fn get_pet_visibility(window: WebviewWindow, app: AppHandle) -> Result<bool, String> {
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
pub(crate) fn is_primary_mouse_button_down(window: WebviewWindow) -> Result<bool, String> {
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
pub(crate) fn get_double_click_time(window: WebviewWindow) -> Result<u32, String> {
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

/// 校验「查看屏幕」的调用前置条件：功能开关 + 本轮消息确实是明确的查看请求
///
/// 判定不能只在前端做：只要 IPC 可达，绕过界面就能触发采集。这里要求调用方把
/// **本轮用户消息原文**一起传上来，由后端按同一套规则复核。
fn ensure_screen_view_allowed(state: &PetWindowState, request_text: &str) -> Result<(), String> {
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
    if !screen_view::is_screen_view_request(request_text) {
        return Err("当前这条消息不是在明确要求查看屏幕，已拒绝采集".to_string());
    }
    Ok(())
}

/// 返回后端当前生效的角色目录版本号
///
/// 前端用它与编译进包的目录版本比对：不一致说明安装目录里的
/// `resources/petCatalog.json` 被替换或混入了别的版本，此时两端对角色的认知会分叉，
/// 依赖目录的能力（角色专属功能、官方人设）应停用而不是继续猜测。
#[tauri::command]
pub(crate) fn get_pet_catalog_version(window: WebviewWindow) -> Result<u32, String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    Ok(catalog::catalog_version())
}

/// 采集宠物所在显示器的当前画面并返回 base64 PNG
///
/// 允许 `main` 与 `chat` 窗口调用；必须已在设置中开启「查看屏幕」，且本轮用户消息
/// 是明确的查看请求（`request_text`）。
#[tauri::command]
pub(crate) async fn capture_pet_screen(
    request_text: String,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<screen_capture::ScreenCaptureResult, String> {
    // 桌面气泡（main）与独立 AI 对话窗口（chat）都会发起「查看屏幕」，两者必须同时放行
    ensure_window_label(&window, &["main", "chat"])?;
    ensure_screen_view_allowed(&state, &request_text)?;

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
/// 与 `capture_pet_screen` 一样要求「开关开启 + 本轮明确请求」：
/// 功能关闭或本轮没要求时，前端不得再以任何形式探测或复用屏幕画面。
#[tauri::command]
pub(crate) async fn get_pet_display_id(
    request_text: String,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PetWindowState>,
) -> Result<String, String> {
    ensure_window_label(&window, &["main", "chat"])?;
    ensure_screen_view_allowed(&state, &request_text)?;

    let target = app.get_webview_window("main").unwrap_or(window);
    screen_capture::current_display_id(&target).map_err(|err| err.to_message())
}

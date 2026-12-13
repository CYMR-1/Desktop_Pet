//! 设置窗口与对话窗口的生命周期
//!
//! 三条硬性约束（都是踩过坑之后固化下来的）：
//!
//! 1. **必须在异步线程创建**：Windows 下同步创建 WebView2 会造成死锁，两个 `open_*` 命令
//!    因此是 `async` 并把真正的建窗交给 `spawn_blocking`。
//! 2. **同一时刻只能有一个窗口**：用原子互斥标志抢占，并发调用时只会有一个线程建窗，
//!    其余线程把目标分区写进 `pending_settings_section` 后直接返回。
//! 3. **关闭即隐藏**：关闭按钮只做 `hide()`，既避开 WebView2 销毁卡死，也让下次打开瞬时复用。
//!
//! 分区跳转还多做一步收窄：角色专属分区只对声明了该功能的当前角色放行，
//! 三条进入路径（首次创建 / 已存在窗口 / 创建中抢占）都走同一个判断。

/// 端到端验证用的 WebView2 附加参数（默认不启用，不影响正常使用）
///
/// WebView2 有一条硬性约束：同一进程内所有 WebView 必须使用**完全相同**的
/// additional browser arguments，否则后续窗口创建会直接失败。因此这里统一从
/// 环境变量读取，供所有窗口共用；未设置时返回 None，行为与生产环境一致。
pub(crate) fn webview_additional_args() -> Option<String> {
    std::env::var("DESKTOP_PET_WEBVIEW_ARGS")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}
use std::fs;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::settings::resolve_settings_path;
use crate::{
    ensure_window_label, normalize_settings_section, resolve_settings_section_for_pet, FlagResetGuard,
    PetWindowState, APP_EXITING, CHAT_WINDOW_OPENING, SETTINGS_WINDOW_OPENING,
};
/// 统一安全退出整个应用：停止后台轮询线程、销毁所有窗口并退出进程
pub(crate) fn exit_application(app: &AppHandle) {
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

/// 仅在存在明确目标分区时更新 `pending_settings_section`，避免空跳转覆写并发请求刚写入的值
fn apply_pending_settings_section(pending: &mut Option<String>, incoming: Option<&str>) {
    if let Some(sec) = incoming {
        *pending = Some(sec.to_string());
    }
}

/// 恢复并聚焦已存在的设置窗口，并按需定向发送分区跳转事件
fn focus_existing_settings_window(
    app: &AppHandle,
    window: &WebviewWindow,
    section: Option<&str>,
) -> Result<(), String> {
    if section.is_some() {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        apply_pending_settings_section(&mut guard.pending_settings_section, section);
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

    // 在抢占建窗锁前先写入有明确目标的 section，避免后到的新跳转被先抢到锁但无目标的旧请求覆写
    if section.is_some() {
        let state = app.state::<PetWindowState>();
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        apply_pending_settings_section(&mut guard.pending_settings_section, section.as_deref());
    }

    if SETTINGS_WINDOW_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = FlagResetGuard(&SETTINGS_WINDOW_OPENING);

    // 二次检查，防止并发抢占瞬间已被创建
    if let Some(window) = app.get_webview_window("settings") {
        return focus_existing_settings_window(&app, &window, section.as_deref());
    }

    // 建窗前仅读取并保留并发请求可能刚写入的最新 pending_settings_section，不再覆写为旧值
    let effective_section = {
        let state = app.state::<PetWindowState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.pending_settings_section.clone()
    };

    let settings_url = match effective_section {
        Some(sec) => format!("index.html?window=settings&section={sec}"),
        None => "index.html?window=settings".to_string(),
    };

    let mut builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(settings_url.into()))
        .title("Desktop Pet 设置")
        .decorations(false)
        .inner_size(960.0, 620.0)
        .min_inner_size(920.0, 540.0)
        .resizable(true)
        .center();
    if let Some(args) = webview_additional_args() {
        builder = builder.additional_browser_args(&args);
    }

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


/// 固定的项目远程仓库地址（禁止接收外部任意 URL，杜绝命令行或协议注入）
pub const PROJECT_REPOSITORY_URL: &str = "https://github.com/CYMR-1/Desktop_Pet";

/// 在系统默认浏览器中安全打开项目远程仓库（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) fn open_project_repository(window: WebviewWindow) -> Result<(), String> {
    ensure_window_label(&window, &["settings"])?;
    std::process::Command::new("explorer")
        .arg(PROJECT_REPOSITORY_URL)
        .spawn()
        .map_err(|err| format!("打开项目仓库失败: {err}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn open_config_dir(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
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
pub(crate) async fn open_settings_window(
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
pub(crate) fn consume_pending_settings_section(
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
pub(crate) fn close_settings_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["settings"])?;
    if let Some(target) = app.get_webview_window("settings") {
        let _ = target.hide();
    }
    Ok(())
}

/// 异步打开或聚焦唯一的 AI 对话窗口
#[tauri::command]
pub(crate) async fn open_chat_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    tauri::async_runtime::spawn_blocking(move || create_or_focus_chat_window(app))
        .await
        .map_err(|err| err.to_string())?
}

/// 隐藏 AI 对话窗口
#[tauri::command]
pub(crate) fn close_chat_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["chat"])?;
    if let Some(target) = app.get_webview_window("chat") {
        let _ = target.hide();
    }
    Ok(())
}

/// 安全退出整个应用
#[tauri::command]
pub(crate) fn exit_app(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main", "settings"])?;
    exit_application(&app);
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
    if let Some(args) = webview_additional_args() {
        builder = builder.additional_browser_args(&args);
    }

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

#[cfg(test)]
mod tests {
    use super::apply_pending_settings_section;

    #[test]
    fn pending_settings_section_is_not_overwritten_by_none() {
        let mut pending = Some("llm".to_string());
        // 无目标分区请求不得覆写并发请求写入的目标分区
        apply_pending_settings_section(&mut pending, None);
        assert_eq!(pending.as_deref(), Some("llm"));

        // 有明确新分区时正常更新为最新请求
        apply_pending_settings_section(&mut pending, Some("shortcuts"));
        assert_eq!(pending.as_deref(), Some("shortcuts"));
    }
}

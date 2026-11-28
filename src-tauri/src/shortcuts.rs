use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::settings::ShortcutSettings;
use crate::{
    create_or_focus_chat_window, create_or_focus_settings_window, ensure_window_label,
    toggle_main_window_visibility, update_settings_and_apply, PetWindowState,
};

/// 快捷键注册状态条目
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatusItem {
    pub action: String,
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
}

/// 全局快捷键运行期状态（带同步串行锁与当前 OS 注册差异追踪）
#[derive(Default)]
pub struct ShortcutRuntimeState {
    sync_lock: Mutex<()>,
    inner: Mutex<ShortcutRuntimeInner>,
}

#[derive(Default)]
struct ShortcutRuntimeInner {
    paused: bool,
    statuses: Vec<ShortcutStatusItem>,
    action_by_id: HashMap<u32, &'static str>,
    registered_by_action: HashMap<&'static str, (Shortcut, String)>,
}

#[derive(Debug)]
struct PlannedShortcut {
    action: &'static str,
    shortcut: Option<Shortcut>,
    status: ShortcutStatusItem,
}

#[derive(Debug)]
struct ShortcutDiffPlan {
    to_unregister: Vec<(&'static str, Shortcut)>,
    to_register: Vec<(&'static str, Shortcut)>,
    kept_actions: HashSet<&'static str>,
    statuses: Vec<ShortcutStatusItem>,
}

fn collect_shortcut_entries(settings: &ShortcutSettings) -> [(&'static str, String); 6] {
    [
        (
            "toggleVisibility",
            settings.bindings.toggle_visibility.trim().to_string(),
        ),
        (
            "togglePassthrough",
            settings.bindings.toggle_passthrough.trim().to_string(),
        ),
        (
            "toggleAlwaysOnTop",
            settings.bindings.toggle_always_on_top.trim().to_string(),
        ),
        (
            "toggleAutoWalk",
            settings.bindings.toggle_auto_walk.trim().to_string(),
        ),
        ("openChat", settings.bindings.open_chat.trim().to_string()),
        (
            "openSettings",
            settings.bindings.open_settings.trim().to_string(),
        ),
    ]
}

/// 预先评估各快捷键条目的解析结果、空串跳过与重复冲突检测
fn plan_shortcut_registrations(settings: &ShortcutSettings, paused: bool) -> Vec<PlannedShortcut> {
    let entries = collect_shortcut_entries(settings);
    if paused || !settings.enabled {
        return entries
            .into_iter()
            .map(|(action, accelerator)| PlannedShortcut {
                action,
                status: ShortcutStatusItem {
                    action: action.to_string(),
                    accelerator,
                    registered: false,
                    error: None,
                },
                shortcut: None,
            })
            .collect();
    }

    let mut seen_ids: HashSet<u32> = HashSet::new();
    let mut planned = Vec::with_capacity(entries.len());

    for (action, accelerator) in entries {
        if accelerator.is_empty() {
            planned.push(PlannedShortcut {
                action,
                status: ShortcutStatusItem {
                    action: action.to_string(),
                    accelerator: String::new(),
                    registered: false,
                    error: None,
                },
                shortcut: None,
            });
            continue;
        }

        match accelerator.parse::<Shortcut>() {
            Ok(shortcut) => {
                let id = shortcut.id();
                if !seen_ids.insert(id) {
                    planned.push(PlannedShortcut {
                        action,
                        status: ShortcutStatusItem {
                            action: action.to_string(),
                            accelerator,
                            registered: false,
                            error: Some("快捷键与其他操作冲突".to_string()),
                        },
                        shortcut: None,
                    });
                } else {
                    planned.push(PlannedShortcut {
                        action,
                        status: ShortcutStatusItem {
                            action: action.to_string(),
                            accelerator,
                            registered: false,
                            error: None,
                        },
                        shortcut: Some(shortcut),
                    });
                }
            }
            Err(_) => {
                planned.push(PlannedShortcut {
                    action,
                    status: ShortcutStatusItem {
                        action: action.to_string(),
                        accelerator,
                        registered: false,
                        error: Some("快捷键格式无效".to_string()),
                    },
                    shortcut: None,
                });
            }
        }
    }

    planned
}

/// 基于当前已注册映射计算差异注销与差异注册计划，未变化热键完全不受影响
fn compute_shortcut_diff(
    prev_registered: &HashMap<&'static str, (Shortcut, String)>,
    settings: &ShortcutSettings,
    paused: bool,
) -> ShortcutDiffPlan {
    let planned = plan_shortcut_registrations(settings, paused);
    let mut target_by_action: HashMap<&'static str, Shortcut> = HashMap::new();
    for item in &planned {
        if let Some(shortcut) = item.shortcut {
            target_by_action.insert(item.action, shortcut);
        }
    }

    let mut kept_actions = HashSet::new();
    let mut to_unregister = Vec::new();
    for (&action, (old_shortcut, _)) in prev_registered {
        match target_by_action.get(action) {
            Some(new_shortcut) if new_shortcut.id() == old_shortcut.id() => {
                kept_actions.insert(action);
            }
            _ => {
                to_unregister.push((action, *old_shortcut));
            }
        }
    }

    let mut to_register = Vec::new();
    let mut statuses = Vec::with_capacity(planned.len());
    for item in planned {
        let mut status = item.status;
        if let Some(shortcut) = item.shortcut {
            if kept_actions.contains(item.action) {
                status.registered = true;
                status.error = None;
            } else {
                to_register.push((item.action, shortcut));
            }
        }
        statuses.push(status);
    }

    ShortcutDiffPlan {
        to_unregister,
        to_register,
        kept_actions,
        statuses,
    }
}

/// 差异同步全局快捷键注册状态（串行加锁，未变热键不注销也不重注册），并返回最新状态列表
pub fn sync_shortcuts(app: &AppHandle, settings: &ShortcutSettings) -> Vec<ShortcutStatusItem> {
    let state = app.state::<ShortcutRuntimeState>();
    let _sync_guard = match state.sync_lock.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    let (paused, prev_registered) = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.paused, guard.registered_by_action.clone())
    };

    let diff = compute_shortcut_diff(&prev_registered, settings, paused);
    let global_shortcut = app.global_shortcut();

    let mut next_registered: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
    for action in &diff.kept_actions {
        if let Some(entry) = prev_registered.get(action) {
            next_registered.insert(*action, entry.clone());
        }
    }

    // 先注销变更、冲突或待停用的热键，释放系统占用的热键 ID
    let mut unregister_errors: HashMap<&'static str, String> = HashMap::new();
    for (action, old_shortcut) in diff.to_unregister {
        if let Err(err) = global_shortcut.unregister(old_shortcut) {
            unregister_errors.insert(action, format!("注销旧快捷键失败: {err}"));
        }
    }

    let mut register_results: HashMap<&'static str, Result<Shortcut, String>> = HashMap::new();
    for (action, shortcut) in diff.to_register {
        match global_shortcut.register(shortcut) {
            Ok(()) => {
                register_results.insert(action, Ok(shortcut));
            }
            Err(err) => {
                register_results.insert(
                    action,
                    Err(format!("快捷键注册失败（可能已被其他程序占用）: {err}")),
                );
            }
        }
    }

    let mut statuses = diff.statuses;
    for status in &mut statuses {
        let action_key = status.action.as_str();
        if let Some(res) = register_results.get(action_key) {
            match res {
                Ok(shortcut) => {
                    status.registered = true;
                    status.error = None;
                    if let Some((&static_action, _)) =
                        register_results.iter().find(|(k, _)| **k == action_key)
                    {
                        next_registered.insert(
                            static_action,
                            (*shortcut, status.accelerator.clone()),
                        );
                    }
                }
                Err(err_msg) => {
                    status.registered = false;
                    status.error = Some(err_msg.clone());
                }
            }
        } else if !status.registered && status.error.is_none() {
            if let Some(unreg_err) = unregister_errors.get(action_key) {
                status.error = Some(unreg_err.clone());
            }
        }
    }

    let mut action_by_id = HashMap::new();
    for (&action, (shortcut, _)) in &next_registered {
        action_by_id.insert(shortcut.id(), action);
    }

    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.statuses = statuses.clone();
    guard.action_by_id = action_by_id;
    guard.registered_by_action = next_registered;

    statuses
}

/// 处理全局快捷键按下事件（仅响应 Pressed）
pub fn handle_shortcut_triggered(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }

    let action = {
        let runtime_state = app.state::<ShortcutRuntimeState>();
        let guard = match runtime_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.paused {
            return;
        }
        guard.action_by_id.get(&shortcut.id()).copied()
    };

    let Some(action) = action else {
        return;
    };

    match action {
        "toggleVisibility" => {
            toggle_main_window_visibility(app);
        }
        "togglePassthrough" => {
            let next_locked = {
                let pet_state = app.state::<PetWindowState>();
                !pet_state.snapshot_settings().passthrough_locked
            };
            if update_settings_and_apply(app, |s| s.passthrough_locked = next_locked).is_ok() {
                let _ = app.emit("pet:passthrough-changed", next_locked);
            }
        }
        "toggleAlwaysOnTop" => {
            let next_enabled = {
                let pet_state = app.state::<PetWindowState>();
                !pet_state.snapshot_settings().always_on_top
            };
            if update_settings_and_apply(app, |s| s.always_on_top = next_enabled).is_ok() {
                let _ = app.emit("pet:always-on-top-changed", next_enabled);
            }
        }
        "toggleAutoWalk" => {
            let next_enabled = {
                let pet_state = app.state::<PetWindowState>();
                !pet_state.snapshot_settings().auto_walk_enabled
            };
            let _ = update_settings_and_apply(app, |s| s.auto_walk_enabled = next_enabled);
        }
        "openChat" => {
            let app_clone = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = create_or_focus_chat_window(app_clone);
            });
        }
        "openSettings" => {
            let app_clone = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = create_or_focus_settings_window(app_clone, None);
            });
        }
        _ => {}
    }
}

/// 获取当前全部全局快捷键的注册状态（仅允许 `settings` 窗口调用）
#[tauri::command]
pub fn get_shortcut_statuses(
    window: WebviewWindow,
    state: State<'_, ShortcutRuntimeState>,
) -> Result<Vec<ShortcutStatusItem>, String> {
    ensure_window_label(&window, &["settings"])?;
    let guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    Ok(guard.statuses.clone())
}

/// 暂停或恢复全局快捷键（仅允许 `settings` 窗口调用），并返回最新注册状态列表
#[tauri::command]
pub fn set_shortcuts_paused(
    paused: bool,
    window: WebviewWindow,
    app: AppHandle,
    pet_state: State<'_, PetWindowState>,
    shortcut_state: State<'_, ShortcutRuntimeState>,
) -> Result<Vec<ShortcutStatusItem>, String> {
    ensure_window_label(&window, &["settings"])?;
    {
        let mut guard = match shortcut_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.paused = paused;
    }
    let shortcuts = pet_state.snapshot_settings().shortcuts;
    Ok(sync_shortcuts(&app, &shortcuts))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use tauri_plugin_global_shortcut::Shortcut;

    use super::{compute_shortcut_diff, plan_shortcut_registrations};
    use crate::settings::{ShortcutBindings, ShortcutSettings};

    #[test]
    fn plan_shortcut_registrations_detects_duplicates_and_skips_empty_strings() {
        let settings = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "Alt+Shift+H".to_string(),
                toggle_passthrough: "Shift+Alt+H".to_string(),
                toggle_always_on_top: "".to_string(),
                toggle_auto_walk: "   ".to_string(),
                open_chat: "Alt+Shift+C".to_string(),
                open_settings: "Alt+Shift+S".to_string(),
            },
        };

        let planned = plan_shortcut_registrations(&settings, false);
        assert_eq!(planned.len(), 6);

        assert!(planned[0].shortcut.is_some());
        assert_eq!(planned[0].status.error, None);

        // 与第 0 项按键等价，应检测出冲突
        assert!(planned[1].shortcut.is_none());
        assert_eq!(
            planned[1].status.error.as_deref(),
            Some("快捷键与其他操作冲突")
        );

        // 空字符串应被跳过，不报错且不注册
        assert!(planned[2].shortcut.is_none());
        assert_eq!(planned[2].status.error, None);
        assert!(!planned[2].status.registered);

        assert!(planned[3].shortcut.is_none());
        assert_eq!(planned[3].status.error, None);
        assert!(!planned[3].status.registered);

        assert!(planned[4].shortcut.is_some());
        assert!(planned[5].shortcut.is_some());
    }

    #[test]
    fn compute_shortcut_diff_only_updates_changed_bindings_and_unregisters_when_paused() {
        let mut prev: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
        prev.insert(
            "toggleVisibility",
            ("Alt+Shift+H".parse().unwrap(), "Alt+Shift+H".to_string()),
        );
        prev.insert(
            "openChat",
            ("Alt+Shift+C".parse().unwrap(), "Alt+Shift+C".to_string()),
        );
        prev.insert(
            "openSettings",
            ("Alt+Shift+S".parse().unwrap(), "Alt+Shift+S".to_string()),
        );

        let next = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "Alt+Shift+H".to_string(), // 未变化
                toggle_passthrough: "".to_string(),
                toggle_always_on_top: "".to_string(),
                toggle_auto_walk: "".to_string(),
                open_chat: "Ctrl+Shift+C".to_string(), // 变更
                open_settings: "".to_string(),         // 清空
            },
        };

        let diff = compute_shortcut_diff(&prev, &next, false);
        assert!(diff.kept_actions.contains("toggleVisibility"));
        assert_eq!(diff.kept_actions.len(), 1);
        assert_eq!(diff.to_unregister.len(), 2);
        assert_eq!(diff.to_register.len(), 1);
        assert_eq!(diff.to_register[0].0, "openChat");

        // 暂停时应仅注销全部已注册项，不重新注册
        let paused_diff = compute_shortcut_diff(&prev, &next, true);
        assert!(paused_diff.kept_actions.is_empty());
        assert_eq!(paused_diff.to_unregister.len(), 3);
        assert!(paused_diff.to_register.is_empty());
        assert!(paused_diff.statuses.iter().all(|s| !s.registered && s.error.is_none()));
    }
}

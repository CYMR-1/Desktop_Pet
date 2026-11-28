use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::settings::ShortcutSettings;
use crate::{
    create_or_focus_chat_window, create_or_focus_settings_window, toggle_main_window_visibility,
    update_settings_and_apply, PetWindowState,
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

/// 全局快捷键运行期状态
#[derive(Default)]
pub struct ShortcutRuntimeState {
    inner: Mutex<ShortcutRuntimeInner>,
}

#[derive(Default)]
struct ShortcutRuntimeInner {
    paused: bool,
    statuses: Vec<ShortcutStatusItem>,
    action_by_id: HashMap<u32, &'static str>,
}

#[derive(Debug)]
struct PlannedShortcut {
    action: &'static str,
    shortcut: Option<Shortcut>,
    status: ShortcutStatusItem,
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
fn plan_shortcut_registrations(
    settings: &ShortcutSettings,
    paused: bool,
) -> Vec<PlannedShortcut> {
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

/// 根据最新配置同步全局快捷键注册状态，注册失败不 panic 不阻断主流程
pub fn sync_shortcuts(app: &AppHandle, settings: &ShortcutSettings) {
    let paused = {
        let state = app.state::<ShortcutRuntimeState>();
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.paused
    };

    let global_shortcut = app.global_shortcut();
    let _ = global_shortcut.unregister_all();

    let planned = plan_shortcut_registrations(settings, paused);
    let mut statuses = Vec::with_capacity(planned.len());
    let mut action_by_id = HashMap::new();

    for item in planned {
        let mut status = item.status;
        if let Some(shortcut) = item.shortcut {
            match global_shortcut.register(shortcut) {
                Ok(()) => {
                    action_by_id.insert(shortcut.id(), item.action);
                    status.registered = true;
                    status.error = None;
                }
                Err(err) => {
                    status.registered = false;
                    status.error = Some(format!("快捷键注册失败（可能已被占用）: {err}"));
                }
            }
        }
        statuses.push(status);
    }

    let state = app.state::<ShortcutRuntimeState>();
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.statuses = statuses;
    guard.action_by_id = action_by_id;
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

/// 获取当前全部全局快捷键的注册状态
#[tauri::command]
pub fn get_shortcut_statuses(state: State<'_, ShortcutRuntimeState>) -> Vec<ShortcutStatusItem> {
    let guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.statuses.clone()
}

/// 暂停或恢复全局快捷键（用于录制快捷键期间防止误触发）
#[tauri::command]
pub fn set_shortcuts_paused(
    paused: bool,
    app: AppHandle,
    pet_state: State<'_, PetWindowState>,
    shortcut_state: State<'_, ShortcutRuntimeState>,
) -> Result<(), String> {
    {
        let mut guard = match shortcut_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.paused = paused;
    }
    let shortcuts = pet_state.snapshot_settings().shortcuts;
    sync_shortcuts(&app, &shortcuts);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::plan_shortcut_registrations;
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
    fn plan_shortcut_registrations_marks_all_unregistered_when_paused_or_disabled() {
        let settings = ShortcutSettings::default();
        for planned in [
            plan_shortcut_registrations(&settings, true),
            plan_shortcut_registrations(
                &ShortcutSettings {
                    enabled: false,
                    ..settings
                },
                false,
            ),
        ] {
            for item in planned {
                assert!(item.shortcut.is_none());
                assert!(!item.status.registered);
                assert_eq!(item.status.error, None);
            }
        }
    }
}

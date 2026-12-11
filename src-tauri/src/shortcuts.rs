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

/// 单条全局快捷键配置项及其可选的角色专属功能归属
struct ShortcutEntry {
    action: &'static str,
    accelerator: String,
    feature_id: Option<&'static str>,
}

fn collect_shortcut_entries(settings: &ShortcutSettings) -> [ShortcutEntry; 10] {
    [
        ShortcutEntry {
            action: "toggleVisibility",
            accelerator: settings.bindings.toggle_visibility.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "togglePassthrough",
            accelerator: settings.bindings.toggle_passthrough.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "toggleAlwaysOnTop",
            accelerator: settings.bindings.toggle_always_on_top.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "toggleAutoWalk",
            accelerator: settings.bindings.toggle_auto_walk.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "openChat",
            accelerator: settings.bindings.open_chat.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "openSettings",
            accelerator: settings.bindings.open_settings.trim().to_string(),
            feature_id: None,
        },
        ShortcutEntry {
            action: "togglePixelForm",
            accelerator: settings.bindings.toggle_pixel_form.trim().to_string(),
            feature_id: Some("pixel-form"),
        },
        ShortcutEntry {
            action: "togglePixelFlight",
            accelerator: settings.bindings.toggle_pixel_flight.trim().to_string(),
            feature_id: Some("pixel-form"),
        },
        ShortcutEntry {
            action: "ringFrostBell",
            accelerator: settings.bindings.ring_frost_bell.trim().to_string(),
            feature_id: Some("frost-bell"),
        },
        ShortcutEntry {
            action: "toggleFrostFocus",
            accelerator: settings.bindings.toggle_frost_focus.trim().to_string(),
            feature_id: Some("frost-bell"),
        },
    ]
}

/// 预先评估各快捷键条目的解析结果、角色专属功能过滤、空串跳过与重复冲突检测
fn plan_shortcut_registrations(
    settings: &ShortcutSettings,
    paused: bool,
    active_pet_id: &str,
) -> Vec<PlannedShortcut> {
    let entries = collect_shortcut_entries(settings);
    if paused || !settings.enabled {
        return entries
            .into_iter()
            .map(|entry| PlannedShortcut {
                action: entry.action,
                status: ShortcutStatusItem {
                    action: entry.action.to_string(),
                    accelerator: entry.accelerator,
                    registered: false,
                    error: None,
                },
                shortcut: None,
            })
            .collect();
    }

    let mut seen_ids: HashSet<u32> = HashSet::new();
    let mut planned = Vec::with_capacity(entries.len());

    for entry in entries {
        // 当前角色未声明该专属功能时，跳过 OS 注册与冲突检测，但保留配置本身
        if entry
            .feature_id
            .is_some_and(|fid| !crate::catalog::pet_declares_feature(active_pet_id, fid))
        {
            planned.push(PlannedShortcut {
                action: entry.action,
                status: ShortcutStatusItem {
                    action: entry.action.to_string(),
                    accelerator: entry.accelerator,
                    registered: false,
                    error: None,
                },
                shortcut: None,
            });
            continue;
        }

        if entry.accelerator.is_empty() {
            planned.push(PlannedShortcut {
                action: entry.action,
                status: ShortcutStatusItem {
                    action: entry.action.to_string(),
                    accelerator: String::new(),
                    registered: false,
                    error: None,
                },
                shortcut: None,
            });
            continue;
        }

        match entry.accelerator.parse::<Shortcut>() {
            Ok(shortcut) => {
                let id = shortcut.id();
                if !seen_ids.insert(id) {
                    planned.push(PlannedShortcut {
                        action: entry.action,
                        status: ShortcutStatusItem {
                            action: entry.action.to_string(),
                            accelerator: entry.accelerator,
                            registered: false,
                            error: Some("快捷键与其他操作冲突".to_string()),
                        },
                        shortcut: None,
                    });
                } else {
                    planned.push(PlannedShortcut {
                        action: entry.action,
                        status: ShortcutStatusItem {
                            action: entry.action.to_string(),
                            accelerator: entry.accelerator,
                            registered: false,
                            error: None,
                        },
                        shortcut: Some(shortcut),
                    });
                }
            }
            Err(_) => {
                planned.push(PlannedShortcut {
                    action: entry.action,
                    status: ShortcutStatusItem {
                        action: entry.action.to_string(),
                        accelerator: entry.accelerator,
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
    active_pet_id: &str,
) -> ShortcutDiffPlan {
    let planned = plan_shortcut_registrations(settings, paused, active_pet_id);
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

/// 汇总热键注销/注册结果：注销失败的旧热键必须保留在 `next_registered` 中以便后续重试
fn reconcile_sync_results(
    diff: ShortcutDiffPlan,
    prev_registered: &HashMap<&'static str, (Shortcut, String)>,
    unregister_errors: &HashMap<&'static str, String>,
    register_results: &HashMap<&'static str, Result<Shortcut, String>>,
) -> (
    Vec<ShortcutStatusItem>,
    HashMap<&'static str, (Shortcut, String)>,
) {
    let mut next_registered: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
    for action in &diff.kept_actions {
        if let Some(entry) = prev_registered.get(action) {
            next_registered.insert(*action, entry.clone());
        }
    }

    let mut statuses = diff.statuses;
    for status in &mut statuses {
        let action_key = status.action.as_str();
        if let Some((&static_action, res)) = register_results
            .iter()
            .find(|(k, _)| **k == action_key)
        {
            match res {
                Ok(shortcut) => {
                    status.registered = true;
                    status.error = None;
                    next_registered
                        .insert(static_action, (*shortcut, status.accelerator.clone()));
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

    // 注销失败的热键仍占着 OS 热键表：保留到 next_registered 中，后续 sync/diff 才能再次尝试注销
    for &action in unregister_errors.keys() {
        if !next_registered.contains_key(action) {
            if let Some(prev_entry) = prev_registered.get(action) {
                next_registered.insert(action, prev_entry.clone());
            }
        }
    }

    (statuses, next_registered)
}

/// 差异同步全局快捷键的内部实现：在持有 `sync_lock` 后按需更新暂停态并读取最新配置
fn sync_shortcuts_inner(
    app: &AppHandle,
    explicit_settings: Option<&ShortcutSettings>,
    paused_override: Option<bool>,
) -> Vec<ShortcutStatusItem> {
    let state = app.state::<ShortcutRuntimeState>();
    let _sync_guard = match state.sync_lock.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    let (paused, prev_registered) = {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(next_paused) = paused_override {
            guard.paused = next_paused;
        }
        (guard.paused, guard.registered_by_action.clone())
    };

    let snapshot = app.state::<PetWindowState>().snapshot_settings();
    let active_pet_id = snapshot.pet_id;
    let settings = explicit_settings.unwrap_or(&snapshot.shortcuts);

    let diff = compute_shortcut_diff(&prev_registered, settings, paused, &active_pet_id);
    let global_shortcut = app.global_shortcut();

    // 先注销变更、冲突或待停用的热键，释放系统占用的热键 ID
    let mut unregister_errors: HashMap<&'static str, String> = HashMap::new();
    for (action, old_shortcut) in &diff.to_unregister {
        if let Err(err) = global_shortcut.unregister(*old_shortcut) {
            unregister_errors.insert(*action, format!("注销旧快捷键失败: {err}"));
        }
    }

    let mut register_results: HashMap<&'static str, Result<Shortcut, String>> = HashMap::new();
    for (action, shortcut) in &diff.to_register {
        match global_shortcut.register(*shortcut) {
            Ok(()) => {
                register_results.insert(*action, Ok(*shortcut));
            }
            Err(err) => {
                register_results.insert(
                    *action,
                    Err(format!("快捷键注册失败（可能已被其他程序占用）: {err}")),
                );
            }
        }
    }

    let (statuses, next_registered) =
        reconcile_sync_results(diff, &prev_registered, &unregister_errors, &register_results);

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

/// 差异同步全局快捷键注册状态（串行加锁，未变热键不注销也不重注册），并返回最新状态列表
pub fn sync_shortcuts(app: &AppHandle, settings: &ShortcutSettings) -> Vec<ShortcutStatusItem> {
    sync_shortcuts_inner(app, Some(settings), None)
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
            // 在写锁闭包内部取反，避免「先读快照再写入」的 TOCTOU 竞态
            if let Ok(updated) = update_settings_and_apply(app, |s| {
                s.passthrough_locked = !s.passthrough_locked;
            }) {
                let _ = app.emit("pet:passthrough-changed", updated.passthrough_locked);
            }
        }
        "toggleAlwaysOnTop" => {
            if let Ok(updated) = update_settings_and_apply(app, |s| {
                s.always_on_top = !s.always_on_top;
            }) {
                let _ = app.emit("pet:always-on-top-changed", updated.always_on_top);
            }
        }
        "toggleAutoWalk" => {
            let _ = update_settings_and_apply(app, |s| {
                s.auto_walk_enabled = !s.auto_walk_enabled;
            });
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
        "togglePixelForm" => {
            let pet_id = app.state::<PetWindowState>().snapshot_settings().pet_id;
            if crate::catalog::pet_declares_feature(&pet_id, "pixel-form") {
                let _ = app.emit("pet:pixel-form-command", "toggleForm");
            }
        }
        "togglePixelFlight" => {
            let pet_id = app.state::<PetWindowState>().snapshot_settings().pet_id;
            if crate::catalog::pet_declares_feature(&pet_id, "pixel-form") {
                let _ = app.emit("pet:pixel-form-command", "toggleFlight");
            }
        }
        "ringFrostBell" => {
            let pet_id = app.state::<PetWindowState>().snapshot_settings().pet_id;
            if crate::catalog::pet_declares_feature(&pet_id, "frost-bell") {
                let _ = app.emit("pet:frost-bell-command", "ringBell");
            }
        }
        "toggleFrostFocus" => {
            let pet_id = app.state::<PetWindowState>().snapshot_settings().pet_id;
            if crate::catalog::pet_declares_feature(&pet_id, "frost-bell") {
                let _ = app.emit("pet:frost-bell-command", "toggleFocus");
            }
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

/// 暂停或恢复全局快捷键（仅允许 `settings` 窗口调用），并在 `sync_lock` 内读取最新配置后同步
#[tauri::command]
pub fn set_shortcuts_paused(
    paused: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<ShortcutStatusItem>, String> {
    ensure_window_label(&window, &["settings"])?;
    Ok(sync_shortcuts_inner(&app, None, Some(paused)))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use tauri_plugin_global_shortcut::Shortcut;

    use super::{compute_shortcut_diff, plan_shortcut_registrations, reconcile_sync_results};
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
                toggle_pixel_form: "Alt+Shift+M".to_string(),
                toggle_pixel_flight: "Alt+Shift+F".to_string(),
                ring_frost_bell: "Alt+Shift+B".to_string(),
                toggle_frost_focus: "Alt+Shift+G".to_string(),
            },
        };

        let planned = plan_shortcut_registrations(&settings, false, "aemeath");
        assert_eq!(planned.len(), 10);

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
        assert!(planned[6].shortcut.is_some());
        assert!(planned[7].shortcut.is_some());
        // 爱弥斯未声明 frost-bell：跳过第 8、9 项
        assert!(planned[8].shortcut.is_none());
        assert!(planned[9].shortcut.is_none());
    }

    #[test]
    fn plan_shortcut_registrations_gates_pixel_form_shortcuts_by_active_pet() {
        let settings = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "Alt+Shift+H".to_string(),
                toggle_passthrough: "Alt+Shift+P".to_string(),
                toggle_always_on_top: "Alt+Shift+T".to_string(),
                toggle_auto_walk: "Alt+Shift+W".to_string(),
                open_chat: "Alt+Shift+C".to_string(),
                open_settings: "Alt+Shift+S".to_string(),
                // 故意与 toggleVisibility 冲突，验证非专属角色不参与冲突检测
                toggle_pixel_form: "Alt+Shift+H".to_string(),
                toggle_pixel_flight: "Alt+Shift+F".to_string(),
                ring_frost_bell: "Alt+Shift+B".to_string(),
                toggle_frost_focus: "Alt+Shift+G".to_string(),
            },
        };

        // 爱弥斯声明了 pixel-form：规划 10 项并检测出 togglePixelForm 冲突
        let aemeath_planned = plan_shortcut_registrations(&settings, false, "aemeath");
        assert_eq!(aemeath_planned.len(), 10);
        assert_eq!(aemeath_planned[6].action, "togglePixelForm");
        assert!(aemeath_planned[6].shortcut.is_none());
        assert_eq!(
            aemeath_planned[6].status.error.as_deref(),
            Some("快捷键与其他操作冲突")
        );
        assert_eq!(aemeath_planned[7].action, "togglePixelFlight");
        assert!(aemeath_planned[7].shortcut.is_some());
        assert_eq!(aemeath_planned[7].status.error, None);

        // 胡桃未声明任何专属功能：跳过 4 项专属快捷键且不报冲突，保留配置字符串
        let hutao_planned = plan_shortcut_registrations(&settings, false, "hutao");
        assert_eq!(hutao_planned.len(), 10);
        assert!(hutao_planned[0].shortcut.is_some());
        for idx in [6, 7, 8, 9] {
            assert!(hutao_planned[idx].shortcut.is_none());
            assert!(!hutao_planned[idx].status.registered);
            assert_eq!(hutao_planned[idx].status.error, None);
        }
        assert_eq!(hutao_planned[6].status.accelerator, "Alt+Shift+H");
        assert_eq!(hutao_planned[7].status.accelerator, "Alt+Shift+F");

        // 绯雪声明了 frost-bell：规划启用第 8、9 项，跳过第 6、7 项（不触发冲突）
        let hiyuki_planned = plan_shortcut_registrations(&settings, false, "hiyuki");
        assert_eq!(hiyuki_planned.len(), 10);
        assert!(hiyuki_planned[6].shortcut.is_none());
        assert_eq!(hiyuki_planned[6].status.error, None);
        assert!(hiyuki_planned[7].shortcut.is_none());
        assert_eq!(hiyuki_planned[8].action, "ringFrostBell");
        assert!(hiyuki_planned[8].shortcut.is_some());
        assert_eq!(hiyuki_planned[9].action, "toggleFrostFocus");
        assert!(hiyuki_planned[9].shortcut.is_some());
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
                toggle_pixel_form: "".to_string(),
                toggle_pixel_flight: "".to_string(),
                ring_frost_bell: "".to_string(),
                toggle_frost_focus: "".to_string(),
            },
        };

        let diff = compute_shortcut_diff(&prev, &next, false, "aemeath");
        assert!(diff.kept_actions.contains("toggleVisibility"));
        assert_eq!(diff.kept_actions.len(), 1);
        assert_eq!(diff.to_unregister.len(), 2);
        assert_eq!(diff.to_register.len(), 1);
        assert_eq!(diff.to_register[0].0, "openChat");

        // 暂停时应仅注销全部已注册项，不重新注册
        let paused_diff = compute_shortcut_diff(&prev, &next, true, "aemeath");
        assert!(paused_diff.kept_actions.is_empty());
        assert_eq!(paused_diff.to_unregister.len(), 3);
        assert!(paused_diff.to_register.is_empty());
        assert!(paused_diff
            .statuses
            .iter()
            .all(|s| !s.registered && s.error.is_none()));
    }

    #[test]
    fn compute_shortcut_diff_unregisters_pixel_form_shortcuts_when_switching_to_non_pixel_pet() {
        let mut prev: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
        prev.insert(
            "toggleVisibility",
            ("Alt+Shift+H".parse().unwrap(), "Alt+Shift+H".to_string()),
        );
        prev.insert(
            "togglePixelForm",
            ("Alt+Shift+M".parse().unwrap(), "Alt+Shift+M".to_string()),
        );
        prev.insert(
            "togglePixelFlight",
            ("Alt+Shift+F".parse().unwrap(), "Alt+Shift+F".to_string()),
        );

        let settings = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "Alt+Shift+H".to_string(),
                toggle_passthrough: "".to_string(),
                toggle_always_on_top: "".to_string(),
                toggle_auto_walk: "".to_string(),
                open_chat: "".to_string(),
                open_settings: "".to_string(),
                toggle_pixel_form: "Alt+Shift+M".to_string(),
                toggle_pixel_flight: "Alt+Shift+F".to_string(),
                ring_frost_bell: "".to_string(),
                toggle_frost_focus: "".to_string(),
            },
        };

        // 从爱弥斯切到胡桃时，通用快捷键保留，两条像素专属快捷键被纳入注销清单
        let diff = compute_shortcut_diff(&prev, &settings, false, "hutao");
        assert!(diff.kept_actions.contains("toggleVisibility"));
        assert_eq!(diff.kept_actions.len(), 1);
        assert_eq!(diff.to_unregister.len(), 2);
        let unreg_actions: Vec<&str> = diff.to_unregister.iter().map(|(a, _)| *a).collect();
        assert!(unreg_actions.contains(&"togglePixelForm"));
        assert!(unreg_actions.contains(&"togglePixelFlight"));
        assert!(diff.to_register.is_empty());
    }

    #[test]
    fn compute_shortcut_diff_unregisters_frost_bell_shortcuts_when_switching_away_from_hiyuki() {
        let mut prev: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
        prev.insert(
            "toggleVisibility",
            ("Alt+Shift+H".parse().unwrap(), "Alt+Shift+H".to_string()),
        );
        prev.insert(
            "ringFrostBell",
            ("Alt+Shift+B".parse().unwrap(), "Alt+Shift+B".to_string()),
        );
        prev.insert(
            "toggleFrostFocus",
            ("Alt+Shift+G".parse().unwrap(), "Alt+Shift+G".to_string()),
        );

        let settings = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "Alt+Shift+H".to_string(),
                toggle_passthrough: "".to_string(),
                toggle_always_on_top: "".to_string(),
                toggle_auto_walk: "".to_string(),
                open_chat: "".to_string(),
                open_settings: "".to_string(),
                toggle_pixel_form: "".to_string(),
                toggle_pixel_flight: "".to_string(),
                ring_frost_bell: "Alt+Shift+B".to_string(),
                toggle_frost_focus: "Alt+Shift+G".to_string(),
            },
        };

        let diff = compute_shortcut_diff(&prev, &settings, false, "hutao");
        assert!(diff.kept_actions.contains("toggleVisibility"));
        assert_eq!(diff.kept_actions.len(), 1);
        assert_eq!(diff.to_unregister.len(), 2);
        let unreg_actions: Vec<&str> = diff.to_unregister.iter().map(|(a, _)| *a).collect();
        assert!(unreg_actions.contains(&"ringFrostBell"));
        assert!(unreg_actions.contains(&"toggleFrostFocus"));
        assert!(diff.to_register.is_empty());
    }

    #[test]
    fn unregister_failure_keeps_shortcut_in_next_registered_for_retry() {
        let mut prev: HashMap<&'static str, (Shortcut, String)> = HashMap::new();
        let old_shortcut: Shortcut = "Alt+Shift+C".parse().unwrap();
        prev.insert("openChat", (old_shortcut, "Alt+Shift+C".to_string()));

        let next = ShortcutSettings {
            enabled: true,
            bindings: ShortcutBindings {
                toggle_visibility: "".to_string(),
                toggle_passthrough: "".to_string(),
                toggle_always_on_top: "".to_string(),
                toggle_auto_walk: "".to_string(),
                open_chat: "".to_string(),
                open_settings: "".to_string(),
                toggle_pixel_form: "".to_string(),
                toggle_pixel_flight: "".to_string(),
                ring_frost_bell: "".to_string(),
                toggle_frost_focus: "".to_string(),
            },
        };

        let diff = compute_shortcut_diff(&prev, &next, false, "hutao");
        let mut unregister_errors = HashMap::new();
        unregister_errors.insert("openChat", "注销旧快捷键失败: OS busy".to_string());

        let (statuses, next_registered) =
            reconcile_sync_results(diff, &prev, &unregister_errors, &HashMap::new());
        assert!(
            next_registered.contains_key("openChat"),
            "注销失败的热键必须保留在 next_registered 以便下次重试"
        );
        let open_chat_status = statuses.iter().find(|s| s.action == "openChat").unwrap();
        assert!(!open_chat_status.registered);
        assert!(open_chat_status
            .error
            .as_deref()
            .unwrap_or("")
            .contains("注销旧快捷键失败"));
    }
}

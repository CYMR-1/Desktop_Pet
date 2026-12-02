//! 设置读写命令
//!
//! 前端只通过这些命令改配置：普通字段走增量补丁，角色专属功能走带 owner 的补丁，
//! 大模型配置单独一条（含密钥与按角色隔离的人设）。
//!
//! 所有写入都转发给 `settings_commit::mutate_and_commit_settings`，因此写锁、原子落盘、
//! 系统副作用补偿与广播只有一份实现；本模块只负责参数校验与窗口来源校验。

use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::settings::{
    resolve_settings_path, AppSettings, AppSettingsPatch, LlmSettingsUpdate,
    PetFeatureSettingsUpdate, PublicAppSettings, SettingsPayload,
};
use crate::{
    apply_main_window_scale, catalog, ensure_window_label, llm, mutate_and_commit_settings,
    refresh_main_window_no_activate, reset_pet_position_inner, update_settings_and_apply,
    PetWindowState,
};
#[tauri::command]
pub(crate) fn set_dragging_state(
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


/// 切换主窗口气泡聊天展开状态，锚定底部中心点扩展或收起主窗口尺寸
#[tauri::command]
pub(crate) fn set_bubble_chat_open(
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
pub(crate) fn set_passthrough_locked(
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
pub(crate) fn set_always_on_top_enabled(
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
pub(crate) fn set_lock_position(locked: bool, window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_window_label(&window, &["main"])?;
    update_settings_and_apply(&app, |s| s.lock_position = locked)?;
    Ok(())
}

/// 设置是否开启桌面自主漫步并同步系统托盘与持久化配置
#[tauri::command]
pub(crate) fn set_auto_walk_enabled(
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
pub(crate) fn set_current_pet(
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

/// 获取当前脱敏应用设置及元信息
#[tauri::command]
pub(crate) fn get_settings(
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
pub(crate) fn patch_settings(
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
pub(crate) fn patch_pet_feature_settings(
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

/// 校验并应用大模型配置与角色人设更新（纯函数，便于单测复用）
pub(crate) fn apply_llm_settings_update(
    prev: &AppSettings,
    update: LlmSettingsUpdate,
) -> Result<AppSettings, String> {
    let normalized_next = if update.enabled || !update.base_url.trim().is_empty() {
        Some(llm::normalize_chat_completions_url(&update.base_url)?)
    } else {
        None
    };
    if update.enabled && update.model.trim().is_empty() {
        return Err("启用 AI 对话前请先填写模型名称（Model）".to_string());
    }

    // 未显式更新 API Key 且旧密钥非空时，禁止将旧密钥静默带到不同源的新接口地址
    if update.api_key_update.is_none()
        && !prev.llm.api_key.trim().is_empty()
        && !update.base_url.trim().is_empty()
    {
        let next_url = normalized_next
            .as_deref()
            .and_then(|value| url::Url::parse(value).ok());
        let prev_url = url::Url::parse(prev.llm.base_url.trim()).ok();
        let same_origin = matches!(
            (next_url.as_ref(), prev_url.as_ref()),
            (Some(a), Some(b)) if llm::is_same_origin(a, b)
        );
        if !same_origin {
            return Err("更换接口地址后请重新填写 API Key（或先清空旧密钥）".to_string());
        }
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
        // 用户显式填写或清空新密钥时，清除因 DPAPI 解密失败而保底保留的旧密文
        next.llm.preserved_encrypted_api_key = None;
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
}

/// 独立保存大模型配置与当前角色人设（仅允许 `settings` 窗口）
#[tauri::command]
pub(crate) fn save_llm_settings(
    update: LlmSettingsUpdate,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings"])?;
    mutate_and_commit_settings(&app, |prev| apply_llm_settings_update(prev, update))
}

/// 恢复默认设置并实时同步（仅允许 `settings` 窗口）
#[tauri::command]
pub(crate) fn reset_settings(window: WebviewWindow, app: AppHandle) -> Result<PublicAppSettings, String> {
    ensure_window_label(&window, &["settings"])?;
    let public = mutate_and_commit_settings(&app, |_| Ok(AppSettings::default()))?;
    let _ = reset_pet_position_inner(&app);
    Ok(public)
}

#[cfg(test)]
mod tests {
    use super::apply_llm_settings_update;
    use crate::settings::{AppSettings, LlmSettings, LlmSettingsUpdate};

    fn base_settings_with_key() -> AppSettings {
        AppSettings {
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-saved-secret".to_string(),
                ..LlmSettings::default()
            },
            ..AppSettings::default()
        }
    }

    #[test]
    fn save_llm_settings_blocks_cross_origin_reuse_and_allows_same_origin_or_explicit_key() {
        let prev = base_settings_with_key();

        // 1. 跨源改 host 且未传 api_key_update → 必须拒绝
        let cross_err = apply_llm_settings_update(
            &prev,
            LlmSettingsUpdate {
                enabled: true,
                base_url: "https://other.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key_update: None,
                system_prompt: String::new(),
                system_prompt_touched: false,
                screen_view_enabled: None,
                expected_pet_id: None,
            },
        )
        .expect_err("跨源修改 baseUrl 未重填密钥必须报错");
        assert!(cross_err.contains("更换接口地址后请重新填写 API Key"));

        // 2. 同源换端口且未传 api_key_update → 同样拒绝
        let port_err = apply_llm_settings_update(
            &prev,
            LlmSettingsUpdate {
                enabled: true,
                base_url: "https://api.example.com:8443/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key_update: None,
                system_prompt: String::new(),
                system_prompt_touched: false,
                screen_view_enabled: None,
                expected_pet_id: None,
            },
        )
        .expect_err("换端口未重填密钥必须报错");
        assert!(port_err.contains("更换接口地址后请重新填写 API Key"));

        // 3. 同源改路径且未传 api_key_update → 允许并保留旧密钥
        let same_origin_ok = apply_llm_settings_update(
            &prev,
            LlmSettingsUpdate {
                enabled: true,
                base_url: "https://api.example.com/v2".to_string(),
                model: "gpt-4o-mini".to_string(),
                api_key_update: None,
                system_prompt: String::new(),
                system_prompt_touched: false,
                screen_view_enabled: None,
                expected_pet_id: None,
            },
        )
        .expect("同源修改路径应允许保留旧密钥");
        assert_eq!(same_origin_ok.llm.api_key, "sk-saved-secret");

        // 4. 跨源但显式清空或更新密钥，同时清理保底保留的不可解密密文
        let mut with_preserved = AppSettings {
            llm: LlmSettings {
                api_key: String::new(),
                preserved_encrypted_api_key: Some("dpapi:v1:Zm9yZWlnbg==".to_string()),
                ..prev.llm.clone()
            },
            ..prev.clone()
        };
        let cleared = apply_llm_settings_update(
            &with_preserved,
            LlmSettingsUpdate {
                enabled: true,
                base_url: "https://other.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key_update: Some("   ".to_string()),
                system_prompt: String::new(),
                system_prompt_touched: false,
                screen_view_enabled: None,
                expected_pet_id: None,
            },
        )
        .expect("显式清空密钥应允许");
        assert_eq!(cleared.llm.api_key, "");
        assert_eq!(cleared.llm.preserved_encrypted_api_key, None);

        with_preserved.llm.api_key = "sk-saved-secret".to_string();
        let replaced = apply_llm_settings_update(
            &with_preserved,
            LlmSettingsUpdate {
                enabled: true,
                base_url: "https://other.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key_update: Some("sk-brand-new".to_string()),
                system_prompt: String::new(),
                system_prompt_touched: false,
                screen_view_enabled: None,
                expected_pet_id: None,
            },
        )
        .expect("显式提供新密钥应允许");
        assert_eq!(replaced.llm.api_key, "sk-brand-new");
        assert_eq!(replaced.llm.preserved_encrypted_api_key, None);
    }
}

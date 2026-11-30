use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::catalog;

/// 本地持久化配置文件名
pub const SETTINGS_FILE_NAME: &str = "settings.json";
/// 配置文件损坏时的备份文件名
pub const CORRUPT_SETTINGS_FILE_NAME: &str = "settings.json.corrupt";

static TEMP_SAVE_SEQ: AtomicU64 = AtomicU64::new(1);

/// 全局快捷键动作绑定映射
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ShortcutBindings {
    pub toggle_visibility: String,
    pub toggle_passthrough: String,
    pub toggle_always_on_top: String,
    pub toggle_auto_walk: String,
    pub open_chat: String,
    pub open_settings: String,
}

impl Default for ShortcutBindings {
    fn default() -> Self {
        Self {
            toggle_visibility: "Alt+Shift+H".to_string(),
            toggle_passthrough: "Alt+Shift+P".to_string(),
            toggle_always_on_top: "Alt+Shift+T".to_string(),
            toggle_auto_walk: "Alt+Shift+W".to_string(),
            open_chat: "Alt+Shift+C".to_string(),
            open_settings: "Alt+Shift+S".to_string(),
        }
    }
}

/// 全局快捷键配置
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ShortcutSettings {
    pub enabled: bool,
    pub bindings: ShortcutBindings,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            bindings: ShortcutBindings::default(),
        }
    }
}

/// 本地持久化大模型配置（仅保存在本机用户配置目录，禁止直接对外序列化广播）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    /// 落盘时经 DPAPI 加密（`secret` 模块），内存中始终为明文
    #[serde(
        serialize_with = "crate::secret::serialize_api_key",
        deserialize_with = "crate::secret::deserialize_api_key"
    )]
    pub api_key: String,
    pub system_prompt: String,
    /// 是否允许宠物在对话中按用户指令查看当前屏幕（默认关闭，需用户显式开启）
    pub screen_view_enabled: bool,
}

/// 对外返回的脱敏大模型配置（绝不含明文 `apiKey`）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicLlmSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
    pub system_prompt: String,
    pub screen_view_enabled: bool,
}

/// 桌面宠物持久化应用配置（仅后端与磁盘持有）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub schema_version: u32,
    pub pet_id: String,
    pub scale: f64,
    pub opacity: f64,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub show_speech_bubble: bool,
    pub idle_sleep_seconds: u32,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub remember_position: bool,
    pub last_x: Option<i32>,
    pub last_y: Option<i32>,
    pub lock_position: bool,
    pub flip_horizontal: bool,
    pub auto_walk_enabled: bool,
    pub walk_speed: String,
    pub bubble_duration_seconds: u32,
    pub enable_angry_reaction: bool,
    /// 撞到工作区边缘后的行为："bounce"（反弹）或 "dock"（贴边停靠）
    pub edge_behavior: String,
    /// 空闲多少秒后主动搭话（0 表示关闭，默认关闭以免打扰）
    pub proactive_chat_seconds: u32,
    pub game_compat_mode: bool,
    pub game_compat_behavior: String,
    pub shortcuts: ShortcutSettings,
    pub llm: LlmSettings,
}

/// 对外返回与事件广播的脱敏应用配置
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublicAppSettings {
    pub schema_version: u32,
    pub revision: u64,
    pub pet_id: String,
    pub scale: f64,
    pub opacity: f64,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub show_speech_bubble: bool,
    pub idle_sleep_seconds: u32,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub remember_position: bool,
    pub last_x: Option<i32>,
    pub last_y: Option<i32>,
    pub lock_position: bool,
    pub flip_horizontal: bool,
    pub auto_walk_enabled: bool,
    pub walk_speed: String,
    pub bubble_duration_seconds: u32,
    pub enable_angry_reaction: bool,
    /// 撞到工作区边缘后的行为："bounce"（反弹）或 "dock"（贴边停靠）
    pub edge_behavior: String,
    /// 空闲多少秒后主动搭话（0 表示关闭，默认关闭以免打扰）
    pub proactive_chat_seconds: u32,
    pub game_compat_mode: bool,
    pub game_compat_behavior: String,
    pub shortcuts: ShortcutSettings,
    pub llm: PublicLlmSettings,
}

/// 增量更新非 LLM 设置的补丁结构
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsPatch {
    pub pet_id: Option<String>,
    pub scale: Option<f64>,
    pub opacity: Option<f64>,
    pub always_on_top: Option<bool>,
    pub passthrough_locked: Option<bool>,
    pub show_speech_bubble: Option<bool>,
    pub idle_sleep_seconds: Option<u32>,
    pub auto_start: Option<bool>,
    pub start_minimized: Option<bool>,
    pub remember_position: Option<bool>,
    pub lock_position: Option<bool>,
    pub flip_horizontal: Option<bool>,
    pub auto_walk_enabled: Option<bool>,
    pub walk_speed: Option<String>,
    pub bubble_duration_seconds: Option<u32>,
    pub enable_angry_reaction: Option<bool>,
    pub edge_behavior: Option<String>,
    pub proactive_chat_seconds: Option<u32>,
    pub game_compat_mode: Option<bool>,
    pub game_compat_behavior: Option<String>,
    pub shortcuts: Option<ShortcutSettings>,
}

/// 独立保存大模型配置与角色人设的更新载荷
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmSettingsUpdate {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub api_key_update: Option<String>,
    pub system_prompt: String,
    #[serde(default)]
    pub system_prompt_touched: bool,
    /// 是否允许宠物查看屏幕；缺省表示沿用当前配置
    #[serde(default)]
    pub screen_view_enabled: Option<bool>,
    #[serde(default)]
    pub expected_pet_id: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 2,
            pet_id: catalog::default_pet_id().to_string(),
            scale: 1.0,
            opacity: 1.0,
            always_on_top: true,
            passthrough_locked: false,
            show_speech_bubble: true,
            idle_sleep_seconds: 45,
            auto_start: false,
            start_minimized: false,
            remember_position: true,
            last_x: None,
            last_y: None,
            lock_position: false,
            flip_horizontal: false,
            auto_walk_enabled: true,
            walk_speed: "normal".to_string(),
            bubble_duration_seconds: 3,
            enable_angry_reaction: true,
            edge_behavior: "bounce".to_string(),
            proactive_chat_seconds: 0,
            game_compat_mode: true,
            game_compat_behavior: "overlay".to_string(),
            shortcuts: ShortcutSettings::default(),
            llm: LlmSettings::default(),
        }
        .sanitized()
    }
}

impl AppSettings {
    /// 对外部传入或磁盘读取的配置执行合法性归一化，防止越界参数破坏窗口行为
    pub fn sanitized(mut self) -> Self {
        // v0.8 起主动搭话默认关闭：旧版本（schemaVersion < 2）里持久化的 600 秒是历史默认值，
        // 迁移时统一关闭，避免升级后被动接受周期提醒；用户显式改过的其它值保持不变。
        if self.schema_version < 2 {
            if self.proactive_chat_seconds == 600 {
                self.proactive_chat_seconds = 0;
            }
            self.schema_version = 2;
        }
        self.pet_id = catalog::resolve_pet_id(&self.pet_id).to_string();
        if !self.scale.is_finite() {
            self.scale = 1.0;
        } else {
            self.scale = (self.scale.clamp(0.2, 1.8) * 100.0).round() / 100.0;
        }
        if !self.opacity.is_finite() {
            self.opacity = 1.0;
        } else {
            self.opacity = (self.opacity.clamp(0.4, 1.0) * 100.0).round() / 100.0;
        }
        self.idle_sleep_seconds = self.idle_sleep_seconds.min(600);
        if self.walk_speed != "slow" && self.walk_speed != "normal" && self.walk_speed != "fast" {
            self.walk_speed = "normal".to_string();
        }
        self.bubble_duration_seconds = self.bubble_duration_seconds.clamp(1, 10);
        // 撞边行为只接受反弹与贴边停靠，脏值回退为反弹
        if self.edge_behavior != "bounce" && self.edge_behavior != "dock" {
            self.edge_behavior = "bounce".to_string();
        }
        self.proactive_chat_seconds = self.proactive_chat_seconds.min(3600);
        if self.game_compat_behavior != "overlay"
            && self.game_compat_behavior != "passthrough"
            && self.game_compat_behavior != "hide"
        {
            self.game_compat_behavior = "overlay".to_string();
        }

        self.shortcuts.bindings.toggle_visibility =
            self.shortcuts.bindings.toggle_visibility.trim().to_string();
        self.shortcuts.bindings.toggle_passthrough = self
            .shortcuts
            .bindings
            .toggle_passthrough
            .trim()
            .to_string();
        self.shortcuts.bindings.toggle_always_on_top = self
            .shortcuts
            .bindings
            .toggle_always_on_top
            .trim()
            .to_string();
        self.shortcuts.bindings.toggle_auto_walk =
            self.shortcuts.bindings.toggle_auto_walk.trim().to_string();
        self.shortcuts.bindings.open_chat = self.shortcuts.bindings.open_chat.trim().to_string();
        self.shortcuts.bindings.open_settings =
            self.shortcuts.bindings.open_settings.trim().to_string();

        self.llm.base_url = self.llm.base_url.trim().to_string();
        self.llm.model = self.llm.model.trim().to_string();
        self.llm.api_key = self.llm.api_key.trim().to_string();
        if self.llm.system_prompt.trim().is_empty() {
            self.llm.system_prompt =
                catalog::default_system_prompt_for_pet(&self.pet_id).to_string();
        }
        self
    }

    /// 转换为脱敏的对外配置结构，绝不暴露明文 API Key
    pub fn to_public(&self, revision: u64) -> PublicAppSettings {
        PublicAppSettings {
            schema_version: self.schema_version,
            revision,
            pet_id: self.pet_id.clone(),
            scale: self.scale,
            opacity: self.opacity,
            always_on_top: self.always_on_top,
            passthrough_locked: self.passthrough_locked,
            show_speech_bubble: self.show_speech_bubble,
            idle_sleep_seconds: self.idle_sleep_seconds,
            auto_start: self.auto_start,
            start_minimized: self.start_minimized,
            remember_position: self.remember_position,
            last_x: self.last_x,
            last_y: self.last_y,
            lock_position: self.lock_position,
            flip_horizontal: self.flip_horizontal,
            auto_walk_enabled: self.auto_walk_enabled,
            walk_speed: self.walk_speed.clone(),
            bubble_duration_seconds: self.bubble_duration_seconds,
            enable_angry_reaction: self.enable_angry_reaction,
            edge_behavior: self.edge_behavior.clone(),
            proactive_chat_seconds: self.proactive_chat_seconds,
            game_compat_mode: self.game_compat_mode,
            game_compat_behavior: self.game_compat_behavior.clone(),
            shortcuts: self.shortcuts.clone(),
            llm: PublicLlmSettings {
                enabled: self.llm.enabled,
                base_url: self.llm.base_url.clone(),
                model: self.llm.model.clone(),
                has_api_key: !self.llm.api_key.trim().is_empty(),
                system_prompt: self.llm.system_prompt.clone(),
                screen_view_enabled: self.llm.screen_view_enabled,
            },
        }
    }

    /// 按需应用增量补丁，绝不覆盖未在补丁中出现的字段或 LLM 敏感配置
    pub fn apply_patch(mut self, patch: AppSettingsPatch) -> Self {
        let prev_pet_id = self.pet_id.clone();
        if let Some(pet_id) = patch.pet_id {
            let next_pet_id = catalog::resolve_pet_id(&pet_id).to_string();
            if prev_pet_id != next_pet_id {
                let old_default = catalog::default_system_prompt_for_pet(&prev_pet_id).trim();
                let cur_prompt = self.llm.system_prompt.trim();
                if cur_prompt.is_empty() || cur_prompt == old_default {
                    self.llm.system_prompt =
                        catalog::default_system_prompt_for_pet(&next_pet_id).to_string();
                }
            }
            self.pet_id = next_pet_id;
        }
        if let Some(scale) = patch.scale {
            self.scale = scale;
        }
        if let Some(opacity) = patch.opacity {
            self.opacity = opacity;
        }
        if let Some(always_on_top) = patch.always_on_top {
            self.always_on_top = always_on_top;
        }
        if let Some(passthrough_locked) = patch.passthrough_locked {
            self.passthrough_locked = passthrough_locked;
        }
        if let Some(show_speech_bubble) = patch.show_speech_bubble {
            self.show_speech_bubble = show_speech_bubble;
        }
        if let Some(idle_sleep_seconds) = patch.idle_sleep_seconds {
            self.idle_sleep_seconds = idle_sleep_seconds;
        }
        if let Some(auto_start) = patch.auto_start {
            self.auto_start = auto_start;
        }
        if let Some(start_minimized) = patch.start_minimized {
            self.start_minimized = start_minimized;
        }
        if let Some(remember_position) = patch.remember_position {
            self.remember_position = remember_position;
            if !remember_position {
                self.last_x = None;
                self.last_y = None;
            }
        }
        if let Some(lock_position) = patch.lock_position {
            self.lock_position = lock_position;
        }
        if let Some(flip_horizontal) = patch.flip_horizontal {
            self.flip_horizontal = flip_horizontal;
        }
        if let Some(auto_walk_enabled) = patch.auto_walk_enabled {
            self.auto_walk_enabled = auto_walk_enabled;
        }
        if let Some(walk_speed) = patch.walk_speed {
            self.walk_speed = walk_speed;
        }
        if let Some(bubble_duration_seconds) = patch.bubble_duration_seconds {
            self.bubble_duration_seconds = bubble_duration_seconds;
        }
        if let Some(enable_angry_reaction) = patch.enable_angry_reaction {
            self.enable_angry_reaction = enable_angry_reaction;
        }
        if let Some(edge_behavior) = patch.edge_behavior {
            self.edge_behavior = edge_behavior;
        }
        if let Some(proactive_chat_seconds) = patch.proactive_chat_seconds {
            self.proactive_chat_seconds = proactive_chat_seconds;
        }
        if let Some(game_compat_mode) = patch.game_compat_mode {
            self.game_compat_mode = game_compat_mode;
        }
        if let Some(game_compat_behavior) = patch.game_compat_behavior {
            self.game_compat_behavior = game_compat_behavior;
        }
        if let Some(shortcuts) = patch.shortcuts {
            self.shortcuts = shortcuts;
        }
        self.sanitized()
    }
}

/// 返回给设置界面的配置载荷与元信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub settings: PublicAppSettings,
    pub app_version: String,
    pub config_path: String,
    pub load_warning: Option<String>,
}

/// 计算保存配置时应持久化的窗口坐标，防止设置窗口旧快照覆盖最新桌面位置
pub fn resolve_persisted_position(
    remember_position: bool,
    prev_pos: (Option<i32>, Option<i32>),
    incoming_pos: (Option<i32>, Option<i32>),
    live_pos: Option<(i32, i32)>,
) -> (Option<i32>, Option<i32>) {
    if !remember_position {
        return (None, None);
    }
    if let (Some(x), Some(y)) = prev_pos {
        return (Some(x), Some(y));
    }
    if let Some((x, y)) = live_pos {
        return (Some(x), Some(y));
    }
    incoming_pos
}

/// 解析本机配置文件路径（位于系统用户配置目录，不进入工程目录）
pub fn resolve_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| err.to_string())?;
    Ok(config_dir.join(SETTINGS_FILE_NAME))
}

/// 从指定路径加载配置；若文件损坏则保留备份为 `settings.json.corrupt` 并返回警告文本
pub fn load_settings_from_disk_path(path: &Path) -> (AppSettings, Option<String>) {
    if !path.exists() {
        return (AppSettings::default(), None);
    }

    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) => {
            return (
                AppSettings::default(),
                Some(format!("读取配置文件失败，已临时使用默认配置：{err}")),
            );
        }
    };

    match serde_json::from_str::<AppSettings>(&raw) {
        Ok(parsed) => {
            let decrypt_warning = crate::secret::take_decrypt_failure_flag().then(|| {
                "检测到本机保存的 API Key 无法解密（通常是因为配置文件来自其它 Windows 用户或其它电脑），请在「AI 对话」设置中重新填写密钥".to_string()
            });
            let settings = parsed.sanitized();
            // 历史明文配置读取成功后尽量就地升级为密文；升级失败（如 DPAPI 不可用）不影响本次读取
            if !settings.llm.api_key.is_empty() && crate::secret::contains_plaintext_secret(&raw) {
                let _ = save_settings_to_disk_path(path, &settings);
            }
            (settings, decrypt_warning)
        }
        Err(err) => {
            let corrupt_path = path.with_file_name(CORRUPT_SETTINGS_FILE_NAME);
            // 备份前先剥离密钥字段：损坏的原文里可能残留明文 API Key，不应长期留在磁盘上
            let redacted = crate::secret::redact_secret_fields(&raw);
            // 只有脱敏内容真正写成功，才允许报告「已备份」并处理原文件；
            // 写出失败时保留原文件并明确报错，绝不把原文件移走却又声称已生成脱敏备份
            match fs::write(&corrupt_path, redacted) {
                Ok(()) => match fs::remove_file(path) {
                    Ok(()) => (
                        AppSettings::default(),
                        Some(format!(
                            "检测到配置文件格式损坏（{err}），已备份脱敏后的原文件至 {CORRUPT_SETTINGS_FILE_NAME} 并恢复默认配置"
                        )),
                    ),
                    Err(remove_err) => (
                        AppSettings::default(),
                        Some(format!(
                            "检测到配置文件格式损坏（{err}），已备份脱敏后的原文件至 {CORRUPT_SETTINGS_FILE_NAME}，但未能移除原配置文件（{remove_err}），请手动删除原文件以免损坏配置反复触发告警"
                        )),
                    ),
                },
                Err(write_err) => (
                    AppSettings::default(),
                    Some(format!(
                        "检测到配置文件格式损坏（{err}），但脱敏备份写入 {CORRUPT_SETTINGS_FILE_NAME} 失败（{write_err}），已保留原配置文件未做改动，请检查磁盘空间或文件占用后重启应用"
                    )),
                ),
            }
        }
    }
}

/// 从磁盘读取配置，不存在或损坏时安全回退默认配置并附带告警信息
pub fn load_settings_from_disk(app: &AppHandle) -> (AppSettings, Option<String>) {
    let Ok(path) = resolve_settings_path(app) else {
        return (
            AppSettings::default(),
            Some("无法解析本机配置目录，已临时使用默认配置".to_string()),
        );
    };
    load_settings_from_disk_path(&path)
}

/// 将配置通过同目录唯一临时文件 + `sync_all` + `rename` 原子写入指定路径
pub fn save_settings_to_disk_path(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析配置文件父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;

    let serialized = serde_json::to_string_pretty(settings).map_err(|err| err.to_string())?;
    let seq = TEMP_SAVE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!("{SETTINGS_FILE_NAME}.tmp.{}.{seq}", std::process::id());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        file.write_all(serialized.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    Ok(())
}

/// 将配置原子持久化写入用户配置目录
pub fn save_settings_to_disk(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = resolve_settings_path(app)?;
    save_settings_to_disk_path(&path, settings)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        load_settings_from_disk_path, resolve_persisted_position, save_settings_to_disk_path,
        AppSettings, AppSettingsPatch, CORRUPT_SETTINGS_FILE_NAME, LlmSettings, ShortcutBindings,
        ShortcutSettings,
    };
    use crate::catalog;

    #[test]
    fn settings_sanitized_clamps_out_of_range_values_and_falls_back_pet_id() {
        let raw = AppSettings {
            schema_version: 0,
            pet_id: "unknown".to_string(),
            scale: 2.5,
            opacity: 0.1,
            always_on_top: false,
            passthrough_locked: true,
            show_speech_bubble: false,
            idle_sleep_seconds: 9999,
            auto_start: true,
            start_minimized: true,
            remember_position: false,
            last_x: Some(100),
            last_y: Some(200),
            lock_position: true,
            flip_horizontal: true,
            auto_walk_enabled: false,
            walk_speed: "turbo".to_string(),
            bubble_duration_seconds: 99,
            enable_angry_reaction: false,
            edge_behavior: "invalid".to_string(),
            proactive_chat_seconds: 9999,
            game_compat_mode: true,
            game_compat_behavior: "invalid_mode".to_string(),
            shortcuts: ShortcutSettings {
                enabled: false,
                bindings: ShortcutBindings {
                    toggle_visibility: "  Alt+Shift+H  ".to_string(),
                    toggle_passthrough: " Alt+Shift+P ".to_string(),
                    toggle_always_on_top: "  ".to_string(),
                    toggle_auto_walk: " Alt+Shift+W ".to_string(),
                    open_chat: " Alt+Shift+C ".to_string(),
                    open_settings: " Alt+Shift+S ".to_string(),
                },
            },
            llm: LlmSettings {
                enabled: true,
                base_url: "  https://api.example.com/v1  ".to_string(),
                model: "  gpt-4o-mini  ".to_string(),
                api_key: "  sk-test  ".to_string(),
                system_prompt: "保持俏皮".to_string(),
                screen_view_enabled: true,
            },
        };

        let sanitized = raw.sanitized();
        assert_eq!(sanitized.schema_version, 2);
        assert_eq!(sanitized.pet_id, catalog::default_pet_id());
        assert!((sanitized.scale - 1.8).abs() < f64::EPSILON);
        assert!((sanitized.opacity - 0.4).abs() < f64::EPSILON);
        assert_eq!(sanitized.idle_sleep_seconds, 600);
        assert_eq!(sanitized.walk_speed, "normal");
        assert_eq!(sanitized.bubble_duration_seconds, 10);
        assert_eq!(sanitized.edge_behavior, "bounce");
        assert_eq!(sanitized.proactive_chat_seconds, 3600);
        assert!(sanitized.game_compat_mode);
        assert_eq!(sanitized.game_compat_behavior, "overlay");
        assert_eq!(sanitized.shortcuts.bindings.toggle_visibility, "Alt+Shift+H");
        assert_eq!(sanitized.shortcuts.bindings.toggle_passthrough, "Alt+Shift+P");
        assert_eq!(sanitized.shortcuts.bindings.toggle_always_on_top, "");
        assert_eq!(sanitized.llm.base_url, "https://api.example.com/v1");
        assert_eq!(sanitized.llm.model, "gpt-4o-mini");
        assert_eq!(sanitized.llm.api_key, "sk-test");
    }

    #[test]
    fn settings_migrates_legacy_proactive_default_to_disabled() {
        let legacy = AppSettings {
            schema_version: 1,
            proactive_chat_seconds: 600,
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(legacy.schema_version, 2);
        assert_eq!(legacy.proactive_chat_seconds, 0);

        // 用户显式改过的非默认间隔应被保留
        let explicit = AppSettings {
            schema_version: 1,
            proactive_chat_seconds: 1800,
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(explicit.proactive_chat_seconds, 1800);
    }

    #[test]
    fn settings_missing_system_prompt_fills_prompt_for_non_default_pet() {
        let json = r#"{
            "petId": "odette",
            "llm": {
                "enabled": true,
                "baseUrl": "https://api.example.com/v1",
                "model": "gpt-4o"
            }
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(json)
            .expect("反序列化旧配置失败")
            .sanitized();
        assert_eq!(parsed.pet_id, "odette");
        assert_eq!(
            parsed.llm.system_prompt,
            catalog::default_system_prompt_for_pet("odette")
        );
    }

    #[test]
    fn to_public_never_exposes_api_key_and_tracks_has_api_key() {
        let settings = AppSettings {
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-super-secret".to_string(),
                system_prompt: "测试人设".to_string(),
                screen_view_enabled: false,
            },
            ..AppSettings::default()
        };

        let public = settings.to_public(7);
        assert_eq!(public.revision, 7);
        assert!(public.llm.has_api_key);
        assert!(!public.llm.screen_view_enabled);
        let serialized = serde_json::to_string(&public).expect("序列化公开配置失败");
        assert!(!serialized.contains("sk-super-secret"));
        assert!(!serialized.contains("apiKey"));

        let empty_key = AppSettings {
            llm: LlmSettings {
                api_key: "   ".to_string(),
                ..LlmSettings::default()
            },
            ..AppSettings::default()
        }
        .sanitized()
        .to_public(1);
        assert!(!empty_key.llm.has_api_key);
    }

    #[test]
    fn apply_patch_updates_targeted_fields_without_overwriting_others() {
        let base = AppSettings {
            pet_id: "hutao".to_string(),
            scale: 1.2,
            opacity: 0.9,
            last_x: Some(320),
            last_y: Some(480),
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-keep-me".to_string(),
                system_prompt: catalog::default_system_prompt_for_pet("hutao").to_string(),
                screen_view_enabled: true,
            },
            ..AppSettings::default()
        };

        assert!(AppSettings::default().game_compat_mode);
        assert_eq!(AppSettings::default().proactive_chat_seconds, 0);

        let patched = base.apply_patch(AppSettingsPatch {
            scale: Some(1.5),
            pet_id: Some("odette".to_string()),
            game_compat_mode: Some(false),
            game_compat_behavior: Some("passthrough".to_string()),
            ..AppSettingsPatch::default()
        });

        assert!((patched.scale - 1.5).abs() < f64::EPSILON);
        assert!((patched.opacity - 0.9).abs() < f64::EPSILON);
        assert!(!patched.game_compat_mode);
        assert_eq!(patched.game_compat_behavior, "passthrough");
        assert_eq!(patched.last_x, Some(320));
        assert_eq!(patched.last_y, Some(480));
        assert_eq!(patched.llm.api_key, "sk-keep-me");
        assert_eq!(patched.llm.model, "gpt-4o");
        assert!(patched.llm.screen_view_enabled);
        assert_eq!(
            patched.llm.system_prompt,
            catalog::default_system_prompt_for_pet("odette")
        );
    }

    #[test]
    fn atomic_save_and_corrupt_backup_work_reliably() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "desktop-pet-settings-test-{}-{}",
                std::process::id(),
                stamp
            ));
        let settings_path = temp_dir.join("settings.json");

        let original = AppSettings {
            pet_id: "odette".to_string(),
            scale: 1.25,
            ..AppSettings::default()
        };
        save_settings_to_disk_path(&settings_path, &original).expect("原子落盘失败");
        assert!(settings_path.is_file());

        let (loaded, warning) = load_settings_from_disk_path(&settings_path);
        assert!(warning.is_none());
        assert_eq!(loaded, original);

        // 写入损坏 JSON，验证保留备份并返回告警
        fs::write(&settings_path, "{ not valid json !!!").expect("写入损坏配置失败");
        let (fallback, warn_msg) = load_settings_from_disk_path(&settings_path);
        assert!(warn_msg.is_some());
        assert_eq!(fallback, AppSettings::default());
        assert!(temp_dir.join(CORRUPT_SETTINGS_FILE_NAME).is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn saved_settings_encrypt_api_key_and_roundtrip_without_data_loss() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "desktop-pet-secret-test-{}-{}",
                std::process::id(),
                stamp
            ));
        let path = temp_dir.join("settings.json");

        let settings = AppSettings {
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-plaintext-probe".to_string(),
                system_prompt: "测试人设".to_string(),
                screen_view_enabled: false,
            },
            ..AppSettings::default()
        };

        save_settings_to_disk_path(&path, &settings).expect("保存带密钥的配置失败");
        let raw = fs::read_to_string(&path).expect("读取落盘配置失败");

        // DPAPI 可用时磁盘上不得出现明文密钥（不可用时保存会直接报错，不再回退明文）
        let dpapi_available = crate::secret::encrypt_secret("probe").is_ok();
        if dpapi_available {
            assert!(!raw.contains("sk-plaintext-probe"));
        }

        let (loaded, warning) = load_settings_from_disk_path(&path);
        assert!(warning.is_none());
        assert_eq!(loaded.llm.api_key, "sk-plaintext-probe");
        assert_eq!(loaded.llm.model, "gpt-4o");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    /// 生成独立的测试目录，避免读写真实用户配置目录
    fn temp_workspace(tag: &str) -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("desktop-pet-{tag}-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    #[test]
    fn save_refuses_plaintext_when_encryption_fails_and_keeps_old_config() {
        let temp_dir = temp_workspace("encrypt-failure");
        let path = temp_dir.join("settings.json");

        let original = AppSettings {
            pet_id: "odette".to_string(),
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.example.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-test-kept".to_string(),
                system_prompt: "测试人设".to_string(),
                screen_view_enabled: false,
            },
            ..AppSettings::default()
        };
        save_settings_to_disk_path(&path, &original).expect("写入基线配置失败");
        let before = fs::read_to_string(&path).expect("读取基线配置失败");

        let next = AppSettings {
            llm: LlmSettings {
                api_key: "sk-test-should-never-persist".to_string(),
                ..original.llm.clone()
            },
            ..AppSettings::default()
        };

        // 注入 DPAPI 加密失败：保存必须整体失败，磁盘上的旧配置保持原样
        crate::secret::set_protect_failure_for_test(true);
        let result = save_settings_to_disk_path(&path, &next);
        crate::secret::set_protect_failure_for_test(false);

        let error = result.expect_err("加密失败时保存必须返回错误");
        assert!(error.contains("加密失败"), "错误文案需说明加密失败：{error}");
        let after = fs::read_to_string(&path).expect("读取落盘配置失败");
        assert_eq!(after, before, "加密失败时旧配置必须原样保留");
        assert!(
            !after.contains("sk-test-should-never-persist"),
            "明文密钥绝不能落盘：{after}"
        );

        // 旧配置仍可正常读回，保证失败不影响已有数据
        let (loaded, warning) = load_settings_from_disk_path(&path);
        assert!(warning.is_none());
        assert_eq!(loaded.llm.api_key, "sk-test-kept");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn corrupt_backup_write_failure_keeps_original_and_reports_error() {
        let temp_dir = temp_workspace("corrupt-backup-failure");
        let path = temp_dir.join("settings.json");
        let corrupt_path = temp_dir.join(CORRUPT_SETTINGS_FILE_NAME);
        // 截断的损坏配置：密钥值缺少结束引号
        let broken = r#"{"llm":{"apiKey":"sk-test-broken"#;
        fs::write(&path, broken).expect("写入损坏配置失败");
        // 在备份路径放置一个同名目录，使脱敏备份写入必然失败
        fs::create_dir_all(&corrupt_path).expect("创建同名目录失败");

        let (fallback, warning) = load_settings_from_disk_path(&path);
        assert_eq!(fallback, AppSettings::default());
        let message = warning.expect("脱敏备份写出失败必须给出可见错误");
        assert!(message.contains("失败"), "错误文案需说明备份写入失败：{message}");
        assert!(!message.contains("已备份"), "写失败时不得声称已备份：{message}");
        assert!(path.is_file(), "写失败时必须保留原配置文件");
        assert_eq!(
            fs::read_to_string(&path).expect("读取原文件失败"),
            broken,
            "写失败时不得改写原配置文件"
        );

        // 备份写出成功后才允许报告已备份并移除原文件
        fs::remove_dir_all(&corrupt_path).expect("删除同名目录失败");
        let (fallback_ok, warning_ok) = load_settings_from_disk_path(&path);
        assert_eq!(fallback_ok, AppSettings::default());
        let ok_message = warning_ok.expect("必须返回告警");
        assert!(ok_message.contains("已备份"), "成功备份后应报告已备份：{ok_message}");
        assert!(!path.is_file(), "成功备份后应移除原文件");
        let backup = fs::read_to_string(&corrupt_path).expect("读取脱敏备份失败");
        assert!(!backup.contains("sk-test-broken"), "脱敏备份中不得残留密钥：{backup}");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn legacy_plaintext_api_key_is_read_and_upgraded_to_ciphertext() {
        let temp_dir = temp_workspace("legacy-upgrade");
        let path = temp_dir.join("settings.json");
        let legacy = r#"{
            "petId": "odette",
            "llm": {
                "enabled": true,
                "baseUrl": "https://api.example.com/v1",
                "model": "gpt-4o",
                "apiKey": "sk-test-legacy-plaintext"
            }
        }"#;
        fs::write(&path, legacy).expect("写入历史明文配置失败");

        let (loaded, warning) = load_settings_from_disk_path(&path);
        assert!(warning.is_none());
        // 历史明文密钥必须仍能读出，保证老用户升级后不丢配置
        assert_eq!(loaded.llm.api_key, "sk-test-legacy-plaintext");
        assert_eq!(loaded.pet_id, "odette");

        // DPAPI 可用时，读取成功后应尽量就地升级为密文
        if crate::secret::encrypt_secret("probe").is_ok() {
            let upgraded = fs::read_to_string(&path).expect("读取升级后的配置失败");
            assert!(
                !upgraded.contains("sk-test-legacy-plaintext"),
                "读取后应升级为密文：{upgraded}"
            );
            let (reloaded, _) = load_settings_from_disk_path(&path);
            assert_eq!(reloaded.llm.api_key, "sk-test-legacy-plaintext");
        }

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn resolve_persisted_position_handles_all_branches() {
        assert_eq!(
            resolve_persisted_position(
                false,
                (Some(100), Some(200)),
                (Some(300), Some(400)),
                Some((500, 600)),
            ),
            (None, None)
        );
        assert_eq!(
            resolve_persisted_position(
                true,
                (Some(120), Some(240)),
                (Some(10), Some(20)),
                Some((500, 600)),
            ),
            (Some(120), Some(240))
        );
        assert_eq!(
            resolve_persisted_position(
                true,
                (None, None),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );
        assert_eq!(
            resolve_persisted_position(true, (None, None), (Some(640), Some(360)), None),
            (Some(640), Some(360))
        );
    }
}

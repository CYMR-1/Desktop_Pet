use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

use crate::catalog;
use crate::pet_features;

/// 本地持久化配置文件名
pub const SETTINGS_FILE_NAME: &str = "settings.json";
/// 配置文件损坏时的备份文件名
pub const CORRUPT_SETTINGS_FILE_NAME: &str = "settings.json.corrupt";

/// 当前配置结构版本号
///
/// - v2：主动搭话默认值由 600 秒改为关闭
/// - v3：全局 `llm.systemPrompt` 迁移为按角色隔离的 `petSystemPrompts`，
///   并新增按角色隔离的 `petFeatures` 设置域
pub const CURRENT_SCHEMA_VERSION: u32 = 3;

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
    /// 像素形态角色专属：切换像素形态
    pub toggle_pixel_form: String,
    /// 像素形态角色专属：切换像素飞行模式
    pub toggle_pixel_flight: String,
    /// 绯雪专属：摇动岁主之铃求取祈福护符
    pub ring_frost_bell: String,
    /// 绯雪专属：开关凝霜守望专注计时
    pub toggle_frost_focus: String,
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
            toggle_pixel_form: "Alt+Shift+M".to_string(),
            toggle_pixel_flight: "Alt+Shift+F".to_string(),
            ring_frost_bell: "Alt+Shift+B".to_string(),
            toggle_frost_focus: "Alt+Shift+G".to_string(),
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

/// 轻量互动音效配置（纯 Web Audio 合成，默认关闭）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SoundSettings {
    /// 全局音效总开关（默认关闭）
    pub enabled: bool,
    /// 总音量百分比（0–100，同时作为绯雪神铃清音的音量上限）
    pub volume: u8,
    /// 点击、摸头、飞停等互动动作轻音开关
    pub interaction_sounds: bool,
    /// 日常提醒、倒计时与里程碑解锁提示音开关
    pub reminder_sounds: bool,
}

impl Default for SoundSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            volume: 45,
            interaction_sounds: true,
            reminder_sounds: true,
        }
    }
}

/// 音效配置增量补丁
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SoundSettingsPatch {
    pub enabled: Option<bool>,
    pub volume: Option<u8>,
    pub interaction_sounds: Option<bool>,
    pub reminder_sounds: Option<bool>,
}

/// 日常陪伴提醒与倒计时配置（内置循环提醒全部默认关闭）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ReminderSettings {
    pub water_enabled: bool,
    pub water_interval_minutes: u32,
    pub eye_rest_enabled: bool,
    pub eye_rest_interval_minutes: u32,
    pub hourly_chime_enabled: bool,
    pub quiet_hours_enabled: bool,
    pub quiet_start_hour: u8,
    pub quiet_end_hour: u8,
    pub default_countdown_minutes: u32,
    pub default_countdown_note: String,
}

impl Default for ReminderSettings {
    fn default() -> Self {
        Self {
            water_enabled: false,
            water_interval_minutes: 60,
            eye_rest_enabled: false,
            eye_rest_interval_minutes: 45,
            hourly_chime_enabled: false,
            quiet_hours_enabled: true,
            quiet_start_hour: 23,
            quiet_end_hour: 8,
            default_countdown_minutes: 15,
            default_countdown_note: String::new(),
        }
    }
}

/// 提醒配置增量补丁
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReminderSettingsPatch {
    pub water_enabled: Option<bool>,
    pub water_interval_minutes: Option<u32>,
    pub eye_rest_enabled: Option<bool>,
    pub eye_rest_interval_minutes: Option<u32>,
    pub hourly_chime_enabled: Option<bool>,
    pub quiet_hours_enabled: Option<bool>,
    pub quiet_start_hour: Option<u8>,
    pub quiet_end_hour: Option<u8>,
    pub default_countdown_minutes: Option<u32>,
    pub default_countdown_note: Option<String>,
}

/// 陪伴档案交互配置
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CompanionSettings {
    /// 是否将当前角色的相伴天数与亲密阶段注入 AI 对话系统提示词
    pub ai_bond_context_enabled: bool,
}

/// 陪伴档案配置增量补丁
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CompanionSettingsPatch {
    pub ai_bond_context_enabled: Option<bool>,
}

/// 系统环境联动配置（第二阶段：SMTC 放歌律动 + 前景应用情境感知，均默认关闭）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ContextSettings {
    /// 是否启用本机放歌律动（SMTC）
    pub music_rhythm_enabled: bool,
    /// 放歌律动开启时，是否在开播或切歌时触发轻量角色点评气泡
    pub music_comment_enabled: bool,
    /// 是否启用前景应用情境感知（仅读取进程基名，不读窗口标题/不落盘/不发给 AI）
    pub foreground_awareness_enabled: bool,
    /// 同类前景场景持续多少分钟后触发一次轻关怀（5–60 分钟，默认 15 分钟）
    pub foreground_threshold_minutes: u32,
}

impl Default for ContextSettings {
    fn default() -> Self {
        Self {
            music_rhythm_enabled: false,
            music_comment_enabled: true,
            foreground_awareness_enabled: false,
            foreground_threshold_minutes: 15,
        }
    }
}

/// 系统环境联动配置增量补丁
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ContextSettingsPatch {
    pub music_rhythm_enabled: Option<bool>,
    pub music_comment_enabled: Option<bool>,
    pub foreground_awareness_enabled: Option<bool>,
    pub foreground_threshold_minutes: Option<u32>,
}

/// 本地持久化大模型配置（仅保存在本机用户配置目录，禁止直接对外序列化广播）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LlmSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    /// 落盘时经 DPAPI 加密（`secret` 模块），内存中始终为明文
    pub api_key: String,
    /// DPAPI 解密失败时保留的原始密文，避免后续非密钥保存将磁盘密文静默抹掉
    pub(crate) preserved_encrypted_api_key: Option<String>,
    /// 旧版全局人设提示词（仅用于 v2 → v3 迁移读取）
    ///
    /// v3 起人设改为按角色隔离保存在 [`AppSettings::pet_system_prompts`]，
    /// 本字段在迁移后会被清空，不再参与运行期解析，请勿直接使用。
    pub system_prompt: String,
    /// 是否允许宠物在对话中按用户指令查看当前屏幕（默认关闭，需用户显式开启）
    pub screen_view_enabled: bool,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LlmSettingsWire {
    enabled: bool,
    base_url: String,
    model: String,
    api_key: String,
    system_prompt: String,
    screen_view_enabled: bool,
}

impl Serialize for LlmSettings {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let stored_api_key = crate::secret::encode_api_key_with_preservation(
            &self.api_key,
            self.preserved_encrypted_api_key.as_deref(),
        )
        .map_err(serde::ser::Error::custom)?;
        LlmSettingsWire {
            enabled: self.enabled,
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            api_key: stored_api_key,
            system_prompt: self.system_prompt.clone(),
            screen_view_enabled: self.screen_view_enabled,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for LlmSettings {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let wire = LlmSettingsWire::deserialize(deserializer)?;
        let (api_key, preserved_encrypted_api_key) =
            crate::secret::decode_api_key_with_preservation(&wire.api_key);
        Ok(Self {
            enabled: wire.enabled,
            base_url: wire.base_url,
            model: wire.model,
            api_key,
            preserved_encrypted_api_key,
            system_prompt: wire.system_prompt,
            screen_view_enabled: wire.screen_view_enabled,
        })
    }
}

/// 缺少 `schemaVersion` 字段的旧配置文件反序列化时默认归零，确保进入迁移链
fn deserialized_missing_schema_version() -> u32 {
    0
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
    #[serde(default = "deserialized_missing_schema_version")]
    pub schema_version: u32,
    pub pet_id: String,
    /// 设置工作台外观主题：`"system"`（跟随系统）、`"dark"`（深色）或 `"light"`（浅色）
    pub settings_theme: String,
    pub scale: f64,
    pub opacity: f64,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub show_speech_bubble: bool,
    pub idle_sleep_seconds: u32,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub remember_position: bool,
    pub auto_download_updates: bool,
    pub last_x: Option<i32>,
    pub last_y: Option<i32>,
    pub lock_position: bool,
    pub flip_horizontal: bool,
    pub auto_walk_enabled: bool,
    pub walk_speed: String,
    pub bubble_duration_seconds: u32,
    pub enable_angry_reaction: bool,
    /// 撞到工作区边缘后的行为："bounce"（反弹）、"dock"（贴边停靠）或 "random"（随机）
    pub edge_behavior: String,
    /// 空闲多少秒后主动搭话（0 表示关闭，默认关闭以免打扰）
    pub proactive_chat_seconds: u32,
    pub game_compat_mode: bool,
    pub game_compat_behavior: String,
    pub shortcuts: ShortcutSettings,
    pub sound: SoundSettings,
    pub reminders: ReminderSettings,
    pub companion: CompanionSettings,
    pub context: ContextSettings,
    pub llm: LlmSettings,
    /// 角色专属功能设置域：`petId → featureId → 字段表`
    ///
    /// 用通用 JSON 表保存而不是强类型结构，是为了让**本版本不认识**的角色、功能或字段
    /// 在降级安装 / 未来版本回写时原样保留。写入侧仍然严格校验，见
    /// [`AppSettings::apply_pet_feature_patch`]。
    pub pet_features: BTreeMap<String, BTreeMap<String, Map<String, Value>>>,
    /// 按角色隔离的系统人设提示词：`petId → 提示词`
    ///
    /// 缺省表示该角色使用目录里的官方人设。与 `pet_features` 分开存放，
    /// 因为人设是对话功能的基础能力，而不是某个「专属功能」的开关。
    pub pet_system_prompts: BTreeMap<String, String>,
    /// 本版本不认识的持久化字段，读写时原样保留
    ///
    /// 有了它，更高版本写入的新字段不会在我们保存时被静默抹掉；
    /// 降级安装也只丢功能、不丢配置。
    #[serde(flatten)]
    pub unknown_fields: BTreeMap<String, Value>,
}

/// 对外返回与事件广播的脱敏应用配置
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublicAppSettings {
    pub schema_version: u32,
    pub revision: u64,
    pub pet_id: String,
    pub settings_theme: String,
    pub scale: f64,
    pub opacity: f64,
    pub always_on_top: bool,
    pub passthrough_locked: bool,
    pub show_speech_bubble: bool,
    pub idle_sleep_seconds: u32,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub remember_position: bool,
    pub auto_download_updates: bool,
    pub last_x: Option<i32>,
    pub last_y: Option<i32>,
    pub lock_position: bool,
    pub flip_horizontal: bool,
    pub auto_walk_enabled: bool,
    pub walk_speed: String,
    pub bubble_duration_seconds: u32,
    pub enable_angry_reaction: bool,
    /// 撞到工作区边缘后的行为："bounce"（反弹）、"dock"（贴边停靠）或 "random"（随机）
    pub edge_behavior: String,
    /// 空闲多少秒后主动搭话（0 表示关闭，默认关闭以免打扰）
    pub proactive_chat_seconds: u32,
    pub game_compat_mode: bool,
    pub game_compat_behavior: String,
    pub shortcuts: ShortcutSettings,
    pub sound: SoundSettings,
    pub reminders: ReminderSettings,
    pub companion: CompanionSettings,
    pub context: ContextSettings,
    pub llm: PublicLlmSettings,
    /// 当前角色专属功能的生效设置（已按默认值补齐，**只含当前角色**）
    ///
    /// 只投影当前角色，避免把 A 角色的私有设置交给 B 角色的表单；
    /// 切角后前端会自动拿到新角色的切片。
    pub pet_features: BTreeMap<String, Map<String, Value>>,
    /// 当前角色声明且已注册的专属功能标识清单
    ///
    /// 前端据此决定是否渲染对应设置分区；与目录声明保持一致，防止
    /// 「目录写了但实现没有」或「实现有了但目录没写」的错配。
    pub available_features: Vec<String>,
}

/// 增量更新非 LLM 设置的补丁结构
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsPatch {
    pub pet_id: Option<String>,
    pub settings_theme: Option<String>,
    pub scale: Option<f64>,
    pub opacity: Option<f64>,
    pub always_on_top: Option<bool>,
    pub passthrough_locked: Option<bool>,
    pub show_speech_bubble: Option<bool>,
    pub idle_sleep_seconds: Option<u32>,
    pub auto_start: Option<bool>,
    pub start_minimized: Option<bool>,
    pub remember_position: Option<bool>,
    pub auto_download_updates: Option<bool>,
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
    pub sound: Option<SoundSettingsPatch>,
    pub reminders: Option<ReminderSettingsPatch>,
    pub companion: Option<CompanionSettingsPatch>,
    pub context: Option<ContextSettingsPatch>,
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

/// 角色专属功能设置的提交载荷
///
/// `ownerPetId` 由前端在**编辑发起时**捕获，而不是提交时才读「当前角色」：
/// 这样「编辑 A → 从托盘切到 B → 补丁才到达」也不会写错归属。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetFeatureSettingsUpdate {
    pub owner_pet_id: String,
    pub feature_id: String,
    #[serde(default)]
    pub patch: Map<String, Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            pet_id: catalog::default_pet_id().to_string(),
            settings_theme: "system".to_string(),
            scale: 1.0,
            opacity: 1.0,
            always_on_top: true,
            passthrough_locked: false,
            show_speech_bubble: true,
            idle_sleep_seconds: 45,
            auto_start: false,
            start_minimized: false,
            remember_position: true,
            auto_download_updates: false,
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
            sound: SoundSettings::default(),
            reminders: ReminderSettings::default(),
            companion: CompanionSettings::default(),
            context: ContextSettings::default(),
            llm: LlmSettings::default(),
            pet_features: BTreeMap::new(),
            pet_system_prompts: BTreeMap::new(),
            unknown_fields: BTreeMap::new(),
        }
        .sanitized()
    }
}

impl AppSettings {
    /// 对外部传入或磁盘读取的配置执行合法性归一化，防止越界参数破坏窗口行为
    pub fn sanitized(mut self) -> Self {
        // 先规范化角色 ID，后续迁移与按角色隔离的配置都要以它为归属依据
        self.pet_id = catalog::resolve_pet_id(&self.pet_id).to_string();
        self.migrate();

        // 设置工作台主题仅接受 system / dark / light，其余脏值统一回退为跟随系统
        if self.settings_theme != "system"
            && self.settings_theme != "dark"
            && self.settings_theme != "light"
        {
            self.settings_theme = "system".to_string();
        }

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
        // 边缘行为只接受反弹、贴边停靠与随机，脏值回退为反弹
        if self.edge_behavior != "bounce"
            && self.edge_behavior != "dock"
            && self.edge_behavior != "random"
        {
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
        self.shortcuts.bindings.toggle_pixel_form =
            self.shortcuts.bindings.toggle_pixel_form.trim().to_string();
        self.shortcuts.bindings.toggle_pixel_flight = self
            .shortcuts
            .bindings
            .toggle_pixel_flight
            .trim()
            .to_string();
        self.shortcuts.bindings.ring_frost_bell =
            self.shortcuts.bindings.ring_frost_bell.trim().to_string();
        self.shortcuts.bindings.toggle_frost_focus = self
            .shortcuts
            .bindings
            .toggle_frost_focus
            .trim()
            .to_string();

        self.sound.volume = self.sound.volume.min(100);
        self.reminders.water_interval_minutes =
            self.reminders.water_interval_minutes.clamp(15, 240);
        self.reminders.eye_rest_interval_minutes =
            self.reminders.eye_rest_interval_minutes.clamp(15, 180);
        self.reminders.quiet_start_hour = self.reminders.quiet_start_hour.min(23);
        self.reminders.quiet_end_hour = self.reminders.quiet_end_hour.min(23);
        self.reminders.default_countdown_minutes =
            self.reminders.default_countdown_minutes.clamp(1, 180);
        self.reminders.default_countdown_note = self
            .reminders
            .default_countdown_note
            .trim()
            .chars()
            .take(40)
            .collect();
        self.context.foreground_threshold_minutes =
            self.context.foreground_threshold_minutes.clamp(5, 60);

        self.llm.base_url = self.llm.base_url.trim().to_string();
        self.llm.model = self.llm.model.trim().to_string();
        self.llm.api_key = self.llm.api_key.trim().to_string();
        if !self.llm.api_key.is_empty() {
            self.llm.preserved_encrypted_api_key = None;
        }
        self.normalize_pet_scoped_settings();
        self
    }

    /// 按版本顺序执行配置结构迁移（幂等：只在版本号落后时执行）
    fn migrate(&mut self) {
        // v0.8 起主动搭话默认关闭：旧版本（schemaVersion < 2）里持久化的 600 秒是历史默认值，
        // 迁移时统一关闭，避免升级后被动接受周期提醒；用户显式改过的其它值保持不变。
        if self.schema_version < 2 {
            if self.proactive_chat_seconds == 600 {
                self.proactive_chat_seconds = 0;
            }
            self.schema_version = 2;
        }

        // v3 起人设按角色隔离：旧版只有一份全局 `llm.systemPrompt`。
        // 若当前角色尚未配置专属人设，且旧人设与当前角色官方默认不同，则迁到该角色名下；
        // 已有角色人设时不覆盖，与官方默认一致或为空时继续回落到目录官方人设。
        if self.schema_version < 3 {
            let legacy = self.llm.system_prompt.trim().to_string();
            if !legacy.is_empty() {
                let has_existing_pet_prompt = self
                    .pet_system_prompts
                    .get(&self.pet_id)
                    .is_some_and(|existing| !existing.trim().is_empty());
                let official = catalog::default_system_prompt_for_pet(&self.pet_id)
                    .trim()
                    .to_string();
                if !has_existing_pet_prompt && legacy != official {
                    self.pet_system_prompts.insert(self.pet_id.clone(), legacy);
                }
            }
            self.llm.system_prompt.clear();
            self.schema_version = 3;
        }
    }

    /// 规范化按角色隔离的设置域
    ///
    /// 与写入校验的策略不同：磁盘内容可能来自更高版本，这里只夹紧**已知**字段，
    /// 未知功能、未知字段与已下线角色的设置一律原样保留，避免降级安装丢配置。
    fn normalize_pet_scoped_settings(&mut self) {
        let raw_features = std::mem::take(&mut self.pet_features);
        self.pet_features = raw_features
            .into_iter()
            .filter_map(|(pet_id, features)| {
                let pet_id = pet_id.trim().to_string();
                if pet_id.is_empty() {
                    return None;
                }
                let cleaned: BTreeMap<String, Map<String, Value>> = features
                    .into_iter()
                    .filter_map(|(feature_id, values)| {
                        let feature_id = feature_id.trim().to_string();
                        if feature_id.is_empty() {
                            return None;
                        }
                        // 已知功能按注册表夹紧，未知功能原样保留
                        let normalized = match pet_features::find_feature(&feature_id) {
                            Some(spec) => pet_features::sanitize_values(spec, &values),
                            None => values,
                        };
                        (!normalized.is_empty()).then_some((feature_id, normalized))
                    })
                    .collect();
                (!cleaned.is_empty()).then_some((pet_id, cleaned))
            })
            .collect();

        let raw_prompts = std::mem::take(&mut self.pet_system_prompts);
        self.pet_system_prompts = raw_prompts
            .into_iter()
            .filter_map(|(pet_id, prompt)| {
                let pet_id = pet_id.trim().to_string();
                let prompt = prompt.trim().to_string();
                (!pet_id.is_empty() && !prompt.is_empty()).then_some((pet_id, prompt))
            })
            .collect();
    }

    /// 解析某角色当前生效的系统人设
    ///
    /// 顺序：该角色的自定义人设 → 目录里的官方人设。人设按角色隔离后，
    /// 切换角色不会再出现「A 的自定义人设被带到 B 身上」。
    pub fn system_prompt_for(&self, pet_id: &str) -> String {
        if let Some(prompt) = self.pet_system_prompts.get(pet_id) {
            let trimmed = prompt.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        catalog::default_system_prompt_for_pet(pet_id).to_string()
    }

    /// 写入某角色的自定义人设；传空或与官方人设一致时恢复为「使用官方人设」
    pub fn set_system_prompt_for(&mut self, pet_id: &str, prompt: &str) {
        let resolved = catalog::resolve_pet_id(pet_id).to_string();
        let trimmed = prompt.trim();
        let official = catalog::default_system_prompt_for_pet(&resolved);
        if trimmed.is_empty() || trimmed == official.trim() {
            self.pet_system_prompts.remove(&resolved);
        } else {
            self.pet_system_prompts
                .insert(resolved, trimmed.to_string());
        }
    }

    /// 重新计算某角色专属功能的生效设置（按注册表默认值补齐）
    pub fn pet_features_for(&self, pet_id: &str) -> BTreeMap<String, Map<String, Value>> {
        let feature_ids = catalog::pet_feature_ids(pet_id);
        match self.pet_features.get(pet_id) {
            Some(stored) => pet_features::resolved_for_pet(&feature_ids, stored),
            None => pet_features::resolved_for_pet(&feature_ids, &BTreeMap::new()),
        }
    }

    /// 提交某角色专属功能设置的增量补丁
    ///
    /// 归属校验是硬门槛：调用方必须明确给出 `owner_pet_id`，且该角色必须在目录里
    /// 声明了这个功能。任何一步失败都**不写任何字段**，从根上避免
    /// 「编辑 A 之后切到 B，补丁落到 B 名下」这类错配。
    pub fn apply_pet_feature_patch(
        &mut self,
        owner_pet_id: &str,
        feature_id: &str,
        patch: &Map<String, Value>,
    ) -> Result<(), String> {
        let owner = owner_pet_id.trim();
        if !catalog::is_valid_pet_id(owner) {
            return Err(format!("未知角色 \"{owner}\"，已拒绝写入专属设置"));
        }
        let feature = pet_features::find_feature(feature_id.trim())
            .ok_or_else(|| format!("未知功能 \"{feature_id}\"，已拒绝写入专属设置"))?;
        if !catalog::pet_declares_feature(owner, feature.id) {
            return Err(format!(
                "角色 \"{owner}\" 未声明功能 \"{}\"，已拒绝写入专属设置",
                feature.id
            ));
        }
        pet_features::validate_patch(feature, patch)?;

        let entry = self
            .pet_features
            .entry(owner.to_string())
            .or_default()
            .entry(feature.id.to_string())
            .or_default();
        let current = entry.clone();
        *entry = pet_features::merge_patch(feature, &current, patch);
        Ok(())
    }

    /// 转换为脱敏的对外配置结构，绝不暴露明文 API Key
    pub fn to_public(&self, revision: u64) -> PublicAppSettings {
        PublicAppSettings {
            schema_version: self.schema_version,
            revision,
            pet_id: self.pet_id.clone(),
            settings_theme: self.settings_theme.clone(),
            scale: self.scale,
            opacity: self.opacity,
            always_on_top: self.always_on_top,
            passthrough_locked: self.passthrough_locked,
            show_speech_bubble: self.show_speech_bubble,
            idle_sleep_seconds: self.idle_sleep_seconds,
            auto_start: self.auto_start,
            start_minimized: self.start_minimized,
            remember_position: self.remember_position,
            auto_download_updates: self.auto_download_updates,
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
            sound: self.sound.clone(),
            reminders: self.reminders.clone(),
            companion: self.companion.clone(),
            context: self.context.clone(),
            llm: PublicLlmSettings {
                enabled: self.llm.enabled,
                base_url: self.llm.base_url.clone(),
                model: self.llm.model.clone(),
                has_api_key: !self.llm.api_key.trim().is_empty(),
                // 对外一律给「当前角色生效」的人设，前端无需知道它是自定义还是官方默认
                system_prompt: self.system_prompt_for(&self.pet_id),
                screen_view_enabled: self.llm.screen_view_enabled,
            },
            // 只投影当前角色的专属设置，避免把 A 角色的配置交给 B 角色的表单
            pet_features: self.pet_features_for(&self.pet_id),
            available_features: catalog::pet_feature_ids(&self.pet_id)
                .into_iter()
                .map(str::to_string)
                .collect(),
        }
    }

    /// 按需应用增量补丁，绝不覆盖未在补丁中出现的字段或 LLM 敏感配置
    pub fn apply_patch(mut self, patch: AppSettingsPatch) -> Self {
        // 注意：人设已按角色隔离保存在 `pet_system_prompts`，切角时无需搬运，
        // 这里只切换「当前角色」指针。
        if let Some(pet_id) = patch.pet_id {
            self.pet_id = catalog::resolve_pet_id(&pet_id).to_string();
        }
        if let Some(settings_theme) = patch.settings_theme {
            self.settings_theme = settings_theme;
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
        if let Some(auto_download_updates) = patch.auto_download_updates {
            self.auto_download_updates = auto_download_updates;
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
        if let Some(sound) = patch.sound {
            if let Some(enabled) = sound.enabled {
                self.sound.enabled = enabled;
            }
            if let Some(volume) = sound.volume {
                self.sound.volume = volume;
            }
            if let Some(interaction_sounds) = sound.interaction_sounds {
                self.sound.interaction_sounds = interaction_sounds;
            }
            if let Some(reminder_sounds) = sound.reminder_sounds {
                self.sound.reminder_sounds = reminder_sounds;
            }
        }
        if let Some(reminders) = patch.reminders {
            if let Some(water_enabled) = reminders.water_enabled {
                self.reminders.water_enabled = water_enabled;
            }
            if let Some(water_interval_minutes) = reminders.water_interval_minutes {
                self.reminders.water_interval_minutes = water_interval_minutes;
            }
            if let Some(eye_rest_enabled) = reminders.eye_rest_enabled {
                self.reminders.eye_rest_enabled = eye_rest_enabled;
            }
            if let Some(eye_rest_interval_minutes) = reminders.eye_rest_interval_minutes {
                self.reminders.eye_rest_interval_minutes = eye_rest_interval_minutes;
            }
            if let Some(hourly_chime_enabled) = reminders.hourly_chime_enabled {
                self.reminders.hourly_chime_enabled = hourly_chime_enabled;
            }
            if let Some(quiet_hours_enabled) = reminders.quiet_hours_enabled {
                self.reminders.quiet_hours_enabled = quiet_hours_enabled;
            }
            if let Some(quiet_start_hour) = reminders.quiet_start_hour {
                self.reminders.quiet_start_hour = quiet_start_hour;
            }
            if let Some(quiet_end_hour) = reminders.quiet_end_hour {
                self.reminders.quiet_end_hour = quiet_end_hour;
            }
            if let Some(default_countdown_minutes) = reminders.default_countdown_minutes {
                self.reminders.default_countdown_minutes = default_countdown_minutes;
            }
            if let Some(default_countdown_note) = reminders.default_countdown_note {
                self.reminders.default_countdown_note = default_countdown_note;
            }
        }
        if let Some(companion) = patch.companion {
            if let Some(ai_bond_context_enabled) = companion.ai_bond_context_enabled {
                self.companion.ai_bond_context_enabled = ai_bond_context_enabled;
            }
        }
        if let Some(context) = patch.context {
            if let Some(music_rhythm_enabled) = context.music_rhythm_enabled {
                self.context.music_rhythm_enabled = music_rhythm_enabled;
            }
            if let Some(music_comment_enabled) = context.music_comment_enabled {
                self.context.music_comment_enabled = music_comment_enabled;
            }
            if let Some(foreground_awareness_enabled) = context.foreground_awareness_enabled {
                self.context.foreground_awareness_enabled = foreground_awareness_enabled;
            }
            if let Some(foreground_threshold_minutes) = context.foreground_threshold_minutes {
                self.context.foreground_threshold_minutes = foreground_threshold_minutes;
            }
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

/// 配置文件加载结果：除归一化设置与告警文案外，显式标出是否处于磁盘读取降级态
#[derive(Debug, Clone)]
pub struct LoadedSettings {
    pub settings: AppSettings,
    pub warning: Option<String>,
    pub disk_read_degraded: bool,
}

/// 从指定路径加载配置并返回降级态标识（供调用方保护原始磁盘文件不被后台自动落盘覆盖）
pub fn load_settings_from_disk_path_with_status(path: &Path) -> LoadedSettings {
    let raw_bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return LoadedSettings {
                settings: AppSettings::default(),
                warning: None,
                disk_read_degraded: false,
            };
        }
        Err(err) => {
            return LoadedSettings {
                settings: AppSettings::default(),
                warning: Some(format!("读取配置文件失败，已临时使用默认配置：{err}")),
                disk_read_degraded: true,
            };
        }
    };

    let raw = match String::from_utf8(raw_bytes) {
        Ok(content) => content,
        Err(err) => {
            return LoadedSettings {
                settings: AppSettings::default(),
                warning: Some(format!(
                    "读取配置文件失败（文件编码不是有效 UTF-8），已临时使用默认配置：{err}"
                )),
                disk_read_degraded: true,
            };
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
            LoadedSettings {
                settings,
                warning: decrypt_warning,
                disk_read_degraded: false,
            }
        }
        Err(err) => {
            let corrupt_path = path.with_file_name(CORRUPT_SETTINGS_FILE_NAME);
            // 备份前先剥离密钥字段：损坏的原文里可能残留明文 API Key，不应长期留在磁盘上
            let redacted = crate::secret::redact_secret_fields(&raw);
            // 只有脱敏内容真正写成功，才允许报告「已备份」并处理原文件；
            // 写出失败时保留原文件并明确报错，绝不把原文件移走却又声称已生成脱敏备份
            match fs::write(&corrupt_path, redacted) {
                Ok(()) => match fs::remove_file(path) {
                    Ok(()) => LoadedSettings {
                        settings: AppSettings::default(),
                        warning: Some(format!(
                            "检测到配置文件格式损坏（{err}），已备份脱敏后的原文件至 {CORRUPT_SETTINGS_FILE_NAME} 并恢复默认配置"
                        )),
                        disk_read_degraded: false,
                    },
                    Err(remove_err) => LoadedSettings {
                        settings: AppSettings::default(),
                        warning: Some(format!(
                            "检测到配置文件格式损坏（{err}），已备份脱敏后的原文件至 {CORRUPT_SETTINGS_FILE_NAME}，但未能移除原配置文件（{remove_err}），请手动删除原文件以免损坏配置反复触发告警"
                        )),
                        disk_read_degraded: true,
                    },
                },
                Err(write_err) => LoadedSettings {
                    settings: AppSettings::default(),
                    warning: Some(format!(
                        "检测到配置文件格式损坏（{err}），但脱敏备份写入 {CORRUPT_SETTINGS_FILE_NAME} 失败（{write_err}），已保留原配置文件未做改动，请检查磁盘空间或文件占用后重启应用"
                    )),
                    disk_read_degraded: true,
                },
            }
        }
    }
}

/// 从指定路径加载配置；若文件损坏则保留备份为 `settings.json.corrupt` 并返回警告文本
pub fn load_settings_from_disk_path(path: &Path) -> (AppSettings, Option<String>) {
    let loaded = load_settings_from_disk_path_with_status(path);
    (loaded.settings, loaded.warning)
}

/// 从磁盘读取配置，不存在或损坏时安全回退默认配置并附带告警信息与降级标识
pub fn load_settings_from_disk(app: &AppHandle) -> LoadedSettings {
    let Ok(path) = resolve_settings_path(app) else {
        return LoadedSettings {
            settings: AppSettings::default(),
            warning: Some("无法解析本机配置目录，已临时使用默认配置".to_string()),
            disk_read_degraded: true,
        };
    };
    load_settings_from_disk_path_with_status(&path)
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
        load_settings_from_disk_path, load_settings_from_disk_path_with_status,
        resolve_persisted_position, save_settings_to_disk_path, AppSettings, AppSettingsPatch,
        CompanionSettings, CompanionSettingsPatch, ContextSettings, ContextSettingsPatch,
        LlmSettings, ReminderSettings, ReminderSettingsPatch, ShortcutBindings, ShortcutSettings,
        SoundSettings, SoundSettingsPatch, CORRUPT_SETTINGS_FILE_NAME, CURRENT_SCHEMA_VERSION,
    };
    use crate::catalog;

    #[test]
    fn settings_sanitized_clamps_out_of_range_values_and_falls_back_pet_id() {
        let raw = AppSettings {
            schema_version: 0,
            pet_id: "unknown".to_string(),
            settings_theme: "neon".to_string(),
            scale: 2.5,
            opacity: 0.1,
            always_on_top: false,
            passthrough_locked: true,
            show_speech_bubble: false,
            idle_sleep_seconds: 9999,
            auto_start: true,
            start_minimized: true,
            remember_position: false,
            auto_download_updates: false,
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
                    toggle_pixel_form: " Alt+Shift+M ".to_string(),
                    toggle_pixel_flight: " Alt+Shift+F ".to_string(),
                    ring_frost_bell: " Alt+Shift+B ".to_string(),
                    toggle_frost_focus: " Alt+Shift+G ".to_string(),
                },
            },
            sound: SoundSettings {
                enabled: true,
                volume: 200,
                interaction_sounds: false,
                reminder_sounds: true,
            },
            reminders: ReminderSettings {
                water_enabled: true,
                water_interval_minutes: 999,
                eye_rest_enabled: true,
                eye_rest_interval_minutes: 3,
                hourly_chime_enabled: true,
                quiet_hours_enabled: true,
                quiet_start_hour: 99,
                quiet_end_hour: 55,
                default_countdown_minutes: 999,
                default_countdown_note: format!(
                    "  {}  ",
                    "一二三四五六七八九十甲乙丙丁".repeat(4)
                ),
            },
            companion: CompanionSettings {
                ai_bond_context_enabled: true,
            },
            context: ContextSettings {
                music_rhythm_enabled: true,
                music_comment_enabled: false,
                foreground_awareness_enabled: true,
                foreground_threshold_minutes: 999,
            },
            llm: LlmSettings {
                enabled: true,
                base_url: "  https://api.example.com/v1  ".to_string(),
                model: "  gpt-4o-mini  ".to_string(),
                api_key: "  sk-test  ".to_string(),
                system_prompt: "保持俏皮".to_string(),
                screen_view_enabled: true,
                ..LlmSettings::default()
            },
            pet_features: Default::default(),
            pet_system_prompts: Default::default(),
            unknown_fields: Default::default(),
        };

        let sanitized = raw.sanitized();
        assert_eq!(sanitized.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(sanitized.pet_id, catalog::default_pet_id());
        assert_eq!(sanitized.settings_theme, "system");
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
        assert_eq!(sanitized.shortcuts.bindings.toggle_pixel_form, "Alt+Shift+M");
        assert_eq!(
            sanitized.shortcuts.bindings.toggle_pixel_flight,
            "Alt+Shift+F"
        );
        assert_eq!(sanitized.shortcuts.bindings.ring_frost_bell, "Alt+Shift+B");
        assert_eq!(sanitized.shortcuts.bindings.toggle_frost_focus, "Alt+Shift+G");
        assert!(sanitized.sound.enabled);
        assert_eq!(sanitized.sound.volume, 100);
        assert!(!sanitized.sound.interaction_sounds);
        assert!(sanitized.sound.reminder_sounds);
        assert_eq!(sanitized.reminders.water_interval_minutes, 240);
        assert_eq!(sanitized.reminders.eye_rest_interval_minutes, 15);
        assert_eq!(sanitized.reminders.quiet_start_hour, 23);
        assert_eq!(sanitized.reminders.quiet_end_hour, 23);
        assert_eq!(sanitized.reminders.default_countdown_minutes, 180);
        assert_eq!(sanitized.reminders.default_countdown_note.chars().count(), 40);
        assert!(sanitized.companion.ai_bond_context_enabled);
        assert!(sanitized.context.music_rhythm_enabled);
        assert!(!sanitized.context.music_comment_enabled);
        assert!(sanitized.context.foreground_awareness_enabled);
        assert_eq!(sanitized.context.foreground_threshold_minutes, 60);
        assert_eq!(sanitized.llm.base_url, "https://api.example.com/v1");
        assert_eq!(sanitized.llm.model, "gpt-4o-mini");
        assert_eq!(sanitized.llm.api_key, "sk-test");
        // v3 迁移：自定义人设迁到该角色名下，旧全局字段被清空
        assert_eq!(sanitized.llm.system_prompt, "");
        assert_eq!(sanitized.system_prompt_for(catalog::default_pet_id()), "保持俏皮");

        // "random" 与 "dock" 属于合法边缘行为，应原样保留
        let random_edge = AppSettings {
            edge_behavior: "random".to_string(),
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(random_edge.edge_behavior, "random");

        let dock_edge = AppSettings {
            edge_behavior: "dock".to_string(),
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(dock_edge.edge_behavior, "dock");
    }

    #[test]
    fn settings_migrates_legacy_proactive_default_to_disabled() {
        let legacy = AppSettings {
            schema_version: 1,
            proactive_chat_seconds: 600,
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(legacy.schema_version, CURRENT_SCHEMA_VERSION);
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
    fn settings_missing_system_prompt_falls_back_to_pet_official_prompt() {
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
            parsed.system_prompt_for("odette"),
            catalog::default_system_prompt_for_pet("odette")
        );
        // 没有自定义人设时不应该往磁盘写任何按角色的人设条目
        assert!(parsed.pet_system_prompts.is_empty());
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
                ..LlmSettings::default()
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
                ..LlmSettings::default()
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
        // 人设按角色隔离后，切换角色只切换指针：生效人设自动变成目标角色的官方人设，
        // 旧全局字段不再参与解析，也不会被搬来搬去
        assert_eq!(patched.pet_id, "odette");
        assert_eq!(
            patched.system_prompt_for("odette"),
            catalog::default_system_prompt_for_pet("odette")
        );
    }

    #[test]
    fn pet_feature_patch_writes_only_to_the_declared_owner() {
        let mut settings = AppSettings {
            pet_id: "aemeath".to_string(),
            ..AppSettings::default()
        };

        let mut patch = serde_json::Map::new();
        patch.insert("autoFly".to_string(), serde_json::json!(false));
        settings
            .apply_pet_feature_patch("aemeath", "pixel-form", &patch)
            .expect("爱弥斯声明了像素形态，应允许写入");

        // 只有爱弥斯那份被改动
        assert_eq!(
            settings.pet_features_for("aemeath")
                .get("pixel-form")
                .and_then(|values| values.get("autoFly")),
            Some(&serde_json::json!(false))
        );
        // 未声明该功能的角色读到的仍是默认值，且磁盘上不会出现它的条目
        assert_eq!(
            settings.pet_features_for("hutao").get("pixel-form"),
            None
        );
        assert!(!settings.pet_features.contains_key("hutao"));
    }

    #[test]
    fn pet_feature_patch_rejects_unknown_owner_feature_and_field() {
        let mut settings = AppSettings::default();
        let mut patch = serde_json::Map::new();
        patch.insert("autoFly".to_string(), serde_json::json!(false));

        // 未知角色：不允许用「回退到默认角色」的方式猜归属
        assert!(settings
            .apply_pet_feature_patch("not-a-pet", "pixel-form", &patch)
            .is_err());
        // 未注册功能
        assert!(settings
            .apply_pet_feature_patch("aemeath", "unknown-feature", &patch)
            .is_err());
        // 角色未声明该功能
        assert!(settings
            .apply_pet_feature_patch("hutao", "pixel-form", &patch)
            .is_err());

        // 未声明的字段
        let mut bad = serde_json::Map::new();
        bad.insert("hackThePlanet".to_string(), serde_json::json!(true));
        assert!(settings
            .apply_pet_feature_patch("aemeath", "pixel-form", &bad)
            .is_err());

        // 全部被拒绝后，磁盘上不该留下任何功能设置
        assert!(settings.pet_features.is_empty());
    }

    #[test]
    fn public_settings_only_expose_current_pet_feature_slice() {
        let mut settings = AppSettings {
            pet_id: "aemeath".to_string(),
            ..AppSettings::default()
        };
        let mut patch = serde_json::Map::new();
        patch.insert("autoTransform".to_string(), serde_json::json!(false));
        settings
            .apply_pet_feature_patch("aemeath", "pixel-form", &patch)
            .unwrap();

        let public = settings.to_public(1);
        assert_eq!(public.available_features, vec!["pixel-form".to_string()]);
        assert_eq!(
            public.pet_features.get("pixel-form").and_then(|v| v.get("autoTransform")),
            Some(&serde_json::json!(false))
        );

        // 切到没有该功能的角色：投影里既没有设置切片，也没有可用功能
        settings.pet_id = "hutao".to_string();
        let public = settings.to_public(2);
        assert!(public.available_features.is_empty());
        assert!(!public.pet_features.contains_key("pixel-form"));
    }

    #[test]
    fn unknown_persisted_fields_survive_a_load_and_save_roundtrip() {
        // 模拟更高版本写入的配置：顶层陌生字段必须原样保留，不能被静默丢弃
        let json = r#"{
            "schemaVersion": 3,
            "petId": "aemeath",
            "futureTopLevel": { "keep": [1, 2, 3] },
            "llm": { "enabled": false, "baseUrl": "", "model": "" }
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(json).expect("反序列化失败");
        assert!(parsed.unknown_fields.contains_key("futureTopLevel"));

        let re_serialized = serde_json::to_string(&parsed.sanitized()).expect("序列化失败");
        let value: serde_json::Value = serde_json::from_str(&re_serialized).unwrap();
        assert_eq!(
            value.get("futureTopLevel"),
            Some(&serde_json::json!({ "keep": [1, 2, 3] }))
        );
    }

    #[test]
    fn legacy_global_prompt_migrates_into_the_owning_pet_only() {
        let json = r#"{
            "schemaVersion": 2,
            "petId": "hutao",
            "llm": {
                "enabled": false,
                "baseUrl": "",
                "model": "",
                "systemPrompt": "胡桃的专属设定"
            }
        }"#;
        let migrated = serde_json::from_str::<AppSettings>(json)
            .expect("反序列化失败")
            .sanitized();

        assert_eq!(migrated.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(migrated.system_prompt_for("hutao"), "胡桃的专属设定");
        // 其它角色不会继承这份自定义人设
        assert_eq!(
            migrated.system_prompt_for("odette"),
            catalog::default_system_prompt_for_pet("odette")
        );
    }

    #[test]
    fn pet_feature_settings_roundtrip_through_disk_keeps_each_pet_isolated() {
        // 这是一条跨边界的端到端用例：旧版磁盘配置 → 结构迁移 → 写入角色专属设置
        // → 原子落盘 → 重新读盘。任何一环把归属写错，都会在这里暴露。
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "desktop-pet-pet-feature-test-{}-{}",
                std::process::id(),
                stamp
            ));
        let settings_path = temp_dir.join("settings.json");
        fs::create_dir_all(&temp_dir).expect("创建测试目录失败");

        // 1. 磁盘上放一份 v2 的旧配置：自定义人设仍躺在全局 llm.systemPrompt 里
        let legacy_json = r#"{
            "schemaVersion": 2,
            "petId": "hutao",
            "scale": 1.1,
            "llm": {
                "enabled": true,
                "baseUrl": "https://api.example.com/v1",
                "model": "gpt-4o",
                "systemPrompt": "胡桃的专属设定"
            }
        }"#;
        fs::write(&settings_path, legacy_json).expect("写入旧配置失败");

        // 2. 读盘：完成 v2 → v3 迁移，并确保自定义人设归到胡桃名下
        let (mut loaded, warning) = load_settings_from_disk_path(&settings_path);
        assert!(warning.is_none(), "旧配置读取不应产生告警");
        assert_eq!(loaded.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(loaded.system_prompt_for("hutao"), "胡桃的专属设定");

        // 3. 给爱弥斯写角色专属设置；胡桃未声明该功能，必须被拒绝
        let mut patch = serde_json::Map::new();
        patch.insert("autoFly".to_string(), serde_json::json!(false));
        loaded
            .apply_pet_feature_patch("aemeath", "pixel-form", &patch)
            .expect("爱弥斯应能写入自己的专属设置");
        assert!(
            loaded
                .apply_pet_feature_patch("hutao", "pixel-form", &patch)
                .is_err(),
            "未声明功能的角色不得写入"
        );

        // 4. 落盘后重新读取
        save_settings_to_disk_path(&settings_path, &loaded).expect("原子落盘失败");
        let (reloaded, warning) = load_settings_from_disk_path(&settings_path);
        assert!(warning.is_none());

        assert_eq!(
            reloaded
                .pet_features_for("aemeath")
                .get("pixel-form")
                .and_then(|values| values.get("autoFly")),
            Some(&serde_json::json!(false)),
            "爱弥斯的设置必须原样保留"
        );
        assert!(
            !reloaded.pet_features_for("hutao").contains_key("pixel-form"),
            "胡桃不应因为别人的写入而拿到该功能的设置"
        );
        assert!(
            !reloaded.pet_features.contains_key("hutao"),
            "磁盘上不应出现未声明该功能的角色条目"
        );
        assert_eq!(reloaded.system_prompt_for("hutao"), "胡桃的专属设定");
        assert_eq!(
            reloaded.system_prompt_for("aemeath"),
            catalog::default_system_prompt_for_pet("aemeath"),
            "爱弥斯不应继承胡桃的自定义人设"
        );

        // 5. 磁盘结构本身要符合「按角色 → 按功能」的两级层次
        let raw = fs::read_to_string(&settings_path).expect("读取落盘配置失败");
        let value: serde_json::Value = serde_json::from_str(&raw).expect("落盘内容不是合法 JSON");
        assert_eq!(value["schemaVersion"], serde_json::json!(3));
        assert_eq!(
            value["petFeatures"]["aemeath"]["pixel-form"]["autoFly"],
            serde_json::json!(false)
        );
        // 迁移后旧全局字段被清空，人设改由 petSystemPrompts 承载
        assert_eq!(value["llm"]["systemPrompt"], serde_json::json!(""));
        assert_eq!(
            value["petSystemPrompts"]["hutao"],
            serde_json::json!("胡桃的专属设定")
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn legacy_settings_fixtures_migrate_missing_version_v1_v2_and_keep_existing_pet_prompt() {
        let temp_dir = temp_workspace("legacy-migration-fixtures");

        // 1. 缺 schemaVersion 字段的早期配置：必须按 v0 进入完整迁移链，并保留原 llm.systemPrompt
        let missing_version_path = temp_dir.join("missing-version.json");
        fs::write(
            &missing_version_path,
            r#"{
                "petId": "hutao",
                "proactiveChatSeconds": 600,
                "llm": {
                    "enabled": true,
                    "baseUrl": "https://api.example.com/v1",
                    "model": "gpt-4o",
                    "systemPrompt": "缺版本号旧配置人设"
                }
            }"#,
        )
        .expect("写入缺版本夹具失败");
        let missing = load_settings_from_disk_path_with_status(&missing_version_path);
        assert!(!missing.disk_read_degraded);
        assert_eq!(missing.settings.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(missing.settings.proactive_chat_seconds, 0);
        assert_eq!(
            missing.settings.system_prompt_for("hutao"),
            "缺版本号旧配置人设"
        );
        assert_eq!(missing.settings.llm.system_prompt, "");

        // 2. schemaVersion = 1：主动搭话默认值 600 归零 + 旧人设迁入当前角色
        let v1_path = temp_dir.join("v1.json");
        fs::write(
            &v1_path,
            r#"{
                "schemaVersion": 1,
                "petId": "odette",
                "proactiveChatSeconds": 600,
                "llm": {
                    "systemPrompt": "v1 自定义人设"
                }
            }"#,
        )
        .expect("写入 v1 夹具失败");
        let v1 = load_settings_from_disk_path_with_status(&v1_path);
        assert_eq!(v1.settings.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(v1.settings.proactive_chat_seconds, 0);
        assert_eq!(v1.settings.system_prompt_for("odette"), "v1 自定义人设");
        assert_eq!(v1.settings.llm.system_prompt, "");

        // 3. schemaVersion = 2：不再覆盖主动搭话设置，仅迁移旧全局人设
        let v2_path = temp_dir.join("v2.json");
        fs::write(
            &v2_path,
            r#"{
                "schemaVersion": 2,
                "petId": "hutao",
                "proactiveChatSeconds": 600,
                "llm": {
                    "systemPrompt": "v2 自定义人设"
                }
            }"#,
        )
        .expect("写入 v2 夹具失败");
        let v2 = load_settings_from_disk_path_with_status(&v2_path);
        assert_eq!(v2.settings.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(v2.settings.proactive_chat_seconds, 600);
        assert_eq!(v2.settings.system_prompt_for("hutao"), "v2 自定义人设");
        assert_eq!(v2.settings.llm.system_prompt, "");

        // 4. 已有角色专属人设时，迁移不得被旧全局 llm.systemPrompt 覆盖
        let existing_prompt_path = temp_dir.join("existing-pet-prompt.json");
        fs::write(
            &existing_prompt_path,
            r#"{
                "schemaVersion": 2,
                "petId": "hutao",
                "llm": {
                    "systemPrompt": "旧全局人设不应覆盖"
                },
                "petSystemPrompts": {
                    "hutao": "已有角色专属人设"
                }
            }"#,
        )
        .expect("写入已有角色人设夹具失败");
        let existing = load_settings_from_disk_path_with_status(&existing_prompt_path);
        assert_eq!(existing.settings.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(
            existing.settings.system_prompt_for("hutao"),
            "已有角色专属人设"
        );
        assert_eq!(existing.settings.llm.system_prompt, "");
        assert!(existing.settings.unknown_fields.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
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
                ..LlmSettings::default()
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
                ..LlmSettings::default()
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

    #[test]
    fn undecryptable_api_key_is_preserved_when_unrelated_settings_save() {
        let temp_dir = temp_workspace("preserve-cipher");
        let path = temp_dir.join("settings.json");
        let foreign_cipher = "dpapi:v1:bm90LWEtdmFsaWQtY2lwaGVy";
        fs::write(
            &path,
            format!(
                r#"{{
                    "schemaVersion": 3,
                    "petId": "hutao",
                    "llm": {{
                        "enabled": true,
                        "baseUrl": "https://api.example.com/v1",
                        "model": "gpt-4o",
                        "apiKey": "{foreign_cipher}"
                    }}
                }}"#
            ),
        )
        .expect("写入无法解密密文配置失败");

        let loaded = load_settings_from_disk_path_with_status(&path);
        assert!(loaded.warning.is_some());
        assert!(!loaded.disk_read_degraded);
        assert_eq!(loaded.settings.llm.api_key, "");
        assert_eq!(
            loaded.settings.llm.preserved_encrypted_api_key.as_deref(),
            Some(foreign_cipher)
        );
        assert!(!loaded.settings.to_public(1).llm.has_api_key);

        // 模拟后台位置保存（只改坐标，未更新密钥）：磁盘上的原密文不得被抹掉
        let mut moved = loaded.settings.clone();
        moved.last_x = Some(300);
        moved.last_y = Some(400);
        save_settings_to_disk_path(&path, &moved).expect("保存位置更新失败");

        let after_pos_save = fs::read_to_string(&path).expect("读取落盘配置失败");
        assert!(
            after_pos_save.contains(foreign_cipher),
            "普通保存不得抹掉原密文：{after_pos_save}"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn disk_read_degraded_flag_distinguishes_not_found_and_failures() {
        let temp_dir = temp_workspace("degraded-flag");

        // 1. NotFound 不置位降级标志
        let missing_path = temp_dir.join("missing.json");
        let missing = load_settings_from_disk_path_with_status(&missing_path);
        assert!(missing.warning.is_none());
        assert!(!missing.disk_read_degraded);

        // 2. 非法 UTF-8 置位降级标志，且保留原文件
        let invalid_utf8_path = temp_dir.join("invalid-utf8.json");
        fs::write(&invalid_utf8_path, [0xffu8, 0xfe, 0x00, 0x80]).expect("写入非法 UTF-8 失败");
        let utf8_res = load_settings_from_disk_path_with_status(&invalid_utf8_path);
        assert!(utf8_res.warning.is_some());
        assert!(utf8_res.disk_read_degraded);
        assert!(invalid_utf8_path.is_file());

        // 3. 读取故障（目录占位）置位降级标志
        let dir_as_file = temp_dir.join("dir-settings.json");
        fs::create_dir(&dir_as_file).expect("创建占位目录失败");
        let io_res = load_settings_from_disk_path_with_status(&dir_as_file);
        assert!(io_res.warning.is_some());
        assert!(io_res.disk_read_degraded);

        // 4. 损坏 JSON：备份失败置位 true，备份成功且移除原文件后不置位
        let corrupt_dir = temp_dir.join("corrupt-case");
        fs::create_dir_all(&corrupt_dir).expect("创建子目录失败");
        let corrupt_settings = corrupt_dir.join("settings.json");
        let corrupt_backup = corrupt_dir.join(CORRUPT_SETTINGS_FILE_NAME);
        fs::write(&corrupt_settings, "{ broken").expect("写入损坏 JSON 失败");
        fs::create_dir(&corrupt_backup).expect("创建同名备份目录失败");

        let backup_fail = load_settings_from_disk_path_with_status(&corrupt_settings);
        assert!(backup_fail.disk_read_degraded);

        fs::remove_dir(&corrupt_backup).expect("移除占位目录失败");
        let backup_ok = load_settings_from_disk_path_with_status(&corrupt_settings);
        assert!(!backup_ok.disk_read_degraded);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn frost_bell_feature_patch_and_legacy_shortcut_defaults_work() {
        let legacy_json = r#"{
            "petId": "hiyuki",
            "shortcuts": {
                "enabled": true,
                "bindings": {
                    "toggleVisibility": "Alt+Shift+H"
                }
            }
        }"#;
        let mut parsed = serde_json::from_str::<AppSettings>(legacy_json)
            .expect("反序列化旧版快捷键配置失败")
            .sanitized();
        assert_eq!(parsed.shortcuts.bindings.ring_frost_bell, "Alt+Shift+B");
        assert_eq!(parsed.shortcuts.bindings.toggle_frost_focus, "Alt+Shift+G");

        let mut patch = serde_json::Map::new();
        patch.insert("focusMinutes".to_string(), serde_json::json!(40));
        patch.insert("blessingCategory".to_string(), serde_json::json!("study"));

        assert!(parsed
            .apply_pet_feature_patch("hiyuki", "frost-bell", &patch)
            .is_ok());
        assert!(parsed
            .apply_pet_feature_patch("aemeath", "frost-bell", &patch)
            .is_err());
        assert!(parsed
            .apply_pet_feature_patch("hutao", "frost-bell", &patch)
            .is_err());

        let mut pixel_patch = serde_json::Map::new();
        pixel_patch.insert("autoFly".to_string(), serde_json::json!(false));
        assert!(parsed
            .apply_pet_feature_patch("hiyuki", "pixel-form", &pixel_patch)
            .is_err());

        let hiyuki_features = parsed.pet_features_for("hiyuki");
        let frost_bell = hiyuki_features.get("frost-bell").expect("应包含 frost-bell 切片");
        assert_eq!(frost_bell.get("focusMinutes"), Some(&serde_json::json!(40.0)));
        assert_eq!(frost_bell.get("blessingCategory"), Some(&serde_json::json!("study")));
    }

    #[test]
    fn auto_download_updates_defaults_false_patches_and_deserializes_legacy_json() {
        let defaults = AppSettings::default();
        assert!(!defaults.auto_download_updates);
        assert!(!defaults.to_public(1).auto_download_updates);

        let enabled = defaults.apply_patch(AppSettingsPatch {
            auto_download_updates: Some(true),
            ..AppSettingsPatch::default()
        });
        assert!(enabled.auto_download_updates);
        assert!(enabled.to_public(2).auto_download_updates);

        // 未包含该字段的增量补丁不应意外重置已有状态
        let untouched = enabled.clone().apply_patch(AppSettingsPatch {
            scale: Some(1.1),
            ..AppSettingsPatch::default()
        });
        assert!(untouched.auto_download_updates);

        let disabled = untouched.apply_patch(AppSettingsPatch {
            auto_download_updates: Some(false),
            ..AppSettingsPatch::default()
        });
        assert!(!disabled.auto_download_updates);

        // 缺少 autoDownloadUpdates 或仍携带旧 autoCheckUpdates 的旧版 JSON 必须安全回退为 false
        let legacy_json = r#"{
            "schemaVersion": 3,
            "petId": "hutao",
            "autoCheckUpdates": true
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(legacy_json)
            .expect("反序列化缺少 autoDownloadUpdates 的旧配置失败")
            .sanitized();
        assert!(!parsed.auto_download_updates);
    }

    #[test]
    fn settings_theme_defaults_system_patches_and_deserializes_legacy_json() {
        let defaults = AppSettings::default();
        assert_eq!(defaults.settings_theme, "system");
        assert_eq!(defaults.to_public(1).settings_theme, "system");

        let dark = defaults.apply_patch(AppSettingsPatch {
            settings_theme: Some("dark".to_string()),
            ..AppSettingsPatch::default()
        });
        assert_eq!(dark.settings_theme, "dark");
        assert_eq!(dark.to_public(2).settings_theme, "dark");

        // 未携带 settingsTheme 的增量补丁不得重置现有主题
        let untouched = dark.clone().apply_patch(AppSettingsPatch {
            scale: Some(1.1),
            ..AppSettingsPatch::default()
        });
        assert_eq!(untouched.settings_theme, "dark");

        let light = untouched.apply_patch(AppSettingsPatch {
            settings_theme: Some("light".to_string()),
            ..AppSettingsPatch::default()
        });
        assert_eq!(light.settings_theme, "light");
        assert_eq!(light.to_public(3).settings_theme, "light");

        // 非法主题值统一归一化为跟随系统
        for invalid in ["", "sepia", "DARK", " light "] {
            let fallback = light.clone().apply_patch(AppSettingsPatch {
                settings_theme: Some(invalid.to_string()),
                ..AppSettingsPatch::default()
            });
            assert_eq!(fallback.settings_theme, "system");
            assert_eq!(fallback.to_public(4).settings_theme, "system");
        }

        // 缺少 settingsTheme 字段的旧版 JSON 必须安全回退为 "system"
        let legacy_json = r#"{
            "schemaVersion": 3,
            "petId": "hutao"
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(legacy_json)
            .expect("反序列化缺少 settingsTheme 的旧配置失败")
            .sanitized();
        assert_eq!(parsed.settings_theme, "system");
    }

    #[test]
    fn sound_reminders_and_companion_settings_default_and_patch_incrementally() {
        let legacy_json = r#"{
            "schemaVersion": 3,
            "petId": "hutao"
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(legacy_json)
            .expect("旧配置缺少 sound/reminders/companion 字段时必须兼容")
            .sanitized();
        assert!(!parsed.sound.enabled);
        assert_eq!(parsed.sound.volume, 45);
        assert!(parsed.sound.interaction_sounds);
        assert!(parsed.sound.reminder_sounds);
        assert!(!parsed.reminders.water_enabled);
        assert_eq!(parsed.reminders.water_interval_minutes, 60);
        assert!(!parsed.reminders.eye_rest_enabled);
        assert_eq!(parsed.reminders.eye_rest_interval_minutes, 45);
        assert!(!parsed.reminders.hourly_chime_enabled);
        assert!(parsed.reminders.quiet_hours_enabled);
        assert_eq!(parsed.reminders.quiet_start_hour, 23);
        assert_eq!(parsed.reminders.quiet_end_hour, 8);
        assert_eq!(parsed.reminders.default_countdown_minutes, 15);
        assert_eq!(parsed.reminders.default_countdown_note, "");
        assert!(!parsed.companion.ai_bond_context_enabled);

        // 局部增量补丁不得把同组其余字段冲回默认值
        let patched_sound = parsed.apply_patch(AppSettingsPatch {
            sound: Some(SoundSettingsPatch {
                enabled: Some(true),
                ..SoundSettingsPatch::default()
            }),
            reminders: Some(ReminderSettingsPatch {
                water_enabled: Some(true),
                default_countdown_note: Some("  起身喝水  ".to_string()),
                ..ReminderSettingsPatch::default()
            }),
            companion: Some(CompanionSettingsPatch {
                ai_bond_context_enabled: Some(true),
            }),
            ..AppSettingsPatch::default()
        });
        assert!(patched_sound.sound.enabled);
        assert_eq!(patched_sound.sound.volume, 45);
        assert!(patched_sound.sound.interaction_sounds);
        assert!(patched_sound.reminders.water_enabled);
        assert_eq!(patched_sound.reminders.water_interval_minutes, 60);
        assert_eq!(patched_sound.reminders.default_countdown_note, "起身喝水");
        assert!(patched_sound.companion.ai_bond_context_enabled);

        let patched_volume_only = patched_sound.apply_patch(AppSettingsPatch {
            sound: Some(SoundSettingsPatch {
                volume: Some(80),
                ..SoundSettingsPatch::default()
            }),
            ..AppSettingsPatch::default()
        });
        assert!(patched_volume_only.sound.enabled);
        assert_eq!(patched_volume_only.sound.volume, 80);
    }

    #[test]
    fn context_settings_default_clamp_and_patch_incrementally() {
        let legacy_json = r#"{
            "schemaVersion": 3,
            "petId": "hutao"
        }"#;
        let parsed = serde_json::from_str::<AppSettings>(legacy_json)
            .expect("旧配置缺少 context 字段时必须兼容")
            .sanitized();
        assert!(!parsed.context.music_rhythm_enabled);
        assert!(parsed.context.music_comment_enabled);
        assert!(!parsed.context.foreground_awareness_enabled);
        assert_eq!(parsed.context.foreground_threshold_minutes, 15);
        assert_eq!(parsed.to_public(1).context, parsed.context);

        let patched = parsed.apply_patch(AppSettingsPatch {
            context: Some(ContextSettingsPatch {
                music_rhythm_enabled: Some(true),
                foreground_threshold_minutes: Some(999),
                ..ContextSettingsPatch::default()
            }),
            ..AppSettingsPatch::default()
        });
        assert!(patched.context.music_rhythm_enabled);
        assert!(patched.context.music_comment_enabled);
        assert!(!patched.context.foreground_awareness_enabled);
        assert_eq!(patched.context.foreground_threshold_minutes, 60);

        let min_clamped = patched.apply_patch(AppSettingsPatch {
            context: Some(ContextSettingsPatch {
                foreground_threshold_minutes: Some(1),
                ..ContextSettingsPatch::default()
            }),
            ..AppSettingsPatch::default()
        });
        assert!(min_clamped.context.music_rhythm_enabled);
        assert_eq!(min_clamped.context.foreground_threshold_minutes, 5);
    }
}

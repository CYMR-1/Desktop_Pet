use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::catalog;

/// 本地持久化配置文件名
pub const SETTINGS_FILE_NAME: &str = "settings.json";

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

/// 大模型对话配置（仅保存在本机用户配置目录）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    pub system_prompt: String,
}

impl Default for LlmSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: String::new(),
            model: String::new(),
            api_key: String::new(),
            system_prompt: catalog::default_system_prompt_for_pet(catalog::default_pet_id())
                .to_string(),
        }
    }
}

/// 桌面宠物持久化应用配置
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
    pub shortcuts: ShortcutSettings,
    pub llm: LlmSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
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
            shortcuts: ShortcutSettings::default(),
            llm: LlmSettings {
                system_prompt: catalog::default_system_prompt_for_pet(catalog::default_pet_id())
                    .to_string(),
                ..LlmSettings::default()
            },
        }
    }
}

impl AppSettings {
    /// 对外部传入或磁盘读取的配置执行合法性归一化，防止越界参数破坏窗口行为
    pub fn sanitized(mut self) -> Self {
        if self.schema_version == 0 {
            self.schema_version = 1;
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
        if self.llm.system_prompt.trim().is_empty() {
            self.llm.system_prompt =
                catalog::default_system_prompt_for_pet(&self.pet_id).to_string();
        }
        self
    }
}

/// 返回给设置界面的配置载荷与元信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub settings: AppSettings,
    pub app_version: String,
    pub config_path: String,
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

/// 从磁盘读取配置，不存在或损坏时安全回退默认配置
pub fn load_settings_from_disk(app: &AppHandle) -> AppSettings {
    let Ok(path) = resolve_settings_path(app) else {
        return AppSettings::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&raw)
        .map(AppSettings::sanitized)
        .unwrap_or_default()
}

/// 将配置持久化写入用户配置目录
pub fn save_settings_to_disk(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = resolve_settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let serialized = serde_json::to_string_pretty(settings).map_err(|err| err.to_string())?;
    fs::write(path, serialized).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        resolve_persisted_position, AppSettings, LlmSettings, ShortcutBindings, ShortcutSettings,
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
                api_key: "sk-test".to_string(),
                system_prompt: "保持俏皮".to_string(),
            },
        };

        let sanitized = raw.sanitized();
        assert_eq!(sanitized.schema_version, 1);
        assert_eq!(sanitized.pet_id, catalog::default_pet_id());
        assert!((sanitized.scale - 1.8).abs() < f64::EPSILON);
        assert!((sanitized.opacity - 0.4).abs() < f64::EPSILON);
        assert_eq!(sanitized.idle_sleep_seconds, 600);
        assert_eq!(sanitized.walk_speed, "normal");
        assert_eq!(sanitized.bubble_duration_seconds, 10);
        assert_eq!(sanitized.shortcuts.bindings.toggle_visibility, "Alt+Shift+H");
        assert_eq!(sanitized.shortcuts.bindings.toggle_passthrough, "Alt+Shift+P");
        assert_eq!(sanitized.shortcuts.bindings.toggle_always_on_top, "");
        assert_eq!(sanitized.llm.base_url, "https://api.example.com/v1");
        assert_eq!(sanitized.llm.model, "gpt-4o-mini");

        let min_scale_settings = AppSettings {
            scale: 0.05,
            ..AppSettings::default()
        }
        .sanitized();
        assert!((min_scale_settings.scale - 0.2).abs() < f64::EPSILON);

        let nan_settings = AppSettings {
            scale: f64::NAN,
            opacity: f64::INFINITY,
            bubble_duration_seconds: 0,
            ..AppSettings::default()
        }
        .sanitized();
        assert!((nan_settings.scale - 1.0).abs() < f64::EPSILON);
        assert!((nan_settings.opacity - 1.0).abs() < f64::EPSILON);
        assert_eq!(nan_settings.bubble_duration_seconds, 1);
    }

    #[test]
    fn settings_default_and_sanitized_fill_official_system_prompt_when_empty() {
        let defaults = AppSettings::default();
        assert_eq!(
            defaults.llm.system_prompt,
            catalog::default_system_prompt_for_pet(catalog::default_pet_id())
        );
        assert!(defaults.shortcuts.enabled);
        assert_eq!(defaults.shortcuts.bindings.toggle_visibility, "Alt+Shift+H");
        assert_eq!(defaults.shortcuts.bindings.toggle_passthrough, "Alt+Shift+P");
        assert_eq!(defaults.shortcuts.bindings.toggle_always_on_top, "Alt+Shift+T");
        assert_eq!(defaults.shortcuts.bindings.toggle_auto_walk, "Alt+Shift+W");
        assert_eq!(defaults.shortcuts.bindings.open_chat, "Alt+Shift+C");
        assert_eq!(defaults.shortcuts.bindings.open_settings, "Alt+Shift+S");

        let blank_prompt = AppSettings {
            pet_id: "odette".to_string(),
            llm: LlmSettings {
                system_prompt: "   \n  ".to_string(),
                ..LlmSettings::default()
            },
            ..AppSettings::default()
        }
        .sanitized();
        assert_eq!(
            blank_prompt.llm.system_prompt,
            catalog::default_system_prompt_for_pet("odette")
        );
    }

    #[test]
    fn settings_json_roundtrip_preserves_fields() {
        let original = AppSettings {
            schema_version: 1,
            pet_id: "odette".to_string(),
            scale: 1.15,
            opacity: 0.85,
            always_on_top: false,
            passthrough_locked: false,
            show_speech_bubble: true,
            idle_sleep_seconds: 120,
            auto_start: true,
            start_minimized: false,
            remember_position: true,
            last_x: Some(1280),
            last_y: Some(640),
            lock_position: true,
            flip_horizontal: true,
            auto_walk_enabled: false,
            walk_speed: "fast".to_string(),
            bubble_duration_seconds: 5,
            enable_angry_reaction: false,
            shortcuts: ShortcutSettings {
                enabled: true,
                bindings: ShortcutBindings {
                    toggle_visibility: "Ctrl+Alt+H".to_string(),
                    toggle_passthrough: "Ctrl+Alt+P".to_string(),
                    toggle_always_on_top: "".to_string(),
                    toggle_auto_walk: "F9".to_string(),
                    open_chat: "Ctrl+Shift+C".to_string(),
                    open_settings: "Ctrl+Shift+S".to_string(),
                },
            },
            llm: LlmSettings {
                enabled: true,
                base_url: "https://api.openai.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "secret".to_string(),
                system_prompt: "优雅作答".to_string(),
            },
        };

        let json = serde_json::to_string(&original).expect("序列化设置失败");
        let parsed: AppSettings = serde_json::from_str(&json).expect("反序列化设置失败");
        assert_eq!(parsed, original);
    }

    #[test]
    fn resolve_persisted_position_handles_all_branches() {
        // 关闭记住位置时，一律清空坐标
        assert_eq!(
            resolve_persisted_position(
                false,
                (Some(100), Some(200)),
                (Some(300), Some(400)),
                Some((500, 600)),
            ),
            (None, None)
        );

        // 开启记住位置且后端内存已有最新完整坐标时，优先保留 prev_pos
        assert_eq!(
            resolve_persisted_position(
                true,
                (Some(120), Some(240)),
                (Some(10), Some(20)),
                Some((500, 600)),
            ),
            (Some(120), Some(240))
        );

        // prev_pos 缺失或仅有一轴存在时，优先使用 live_pos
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
            resolve_persisted_position(
                true,
                (Some(120), None),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );
        assert_eq!(
            resolve_persisted_position(
                true,
                (None, Some(240)),
                (Some(10), Some(20)),
                Some((800, 520)),
            ),
            (Some(800), Some(520))
        );

        // 无 prev_pos 且无法获取 live_pos 时，回退到 incoming_pos
        assert_eq!(
            resolve_persisted_position(true, (None, None), (Some(640), Some(360)), None),
            (Some(640), Some(360))
        );
        assert_eq!(
            resolve_persisted_position(true, (None, None), (None, None), None),
            (None, None)
        );
    }
}

//! 角色专属功能的静态注册表
//!
//! 角色「有哪些功能」由 `petCatalog.json` 里每个角色的 `features` 声明（单一数据源）；
//! 功能「包含哪些设置字段、各自允许什么取值」由本模块的静态注册表描述。
//!
//! 两者都在编译期固定，职责刻意分开：
//!
//! - 目录负责「归属」：哪个角色声明了这个功能，就只有它能读写对应的设置域；
//! - 本模块负责「形状」：字段名、类型与取值范围，写入时据此严格校验。
//!
//! 这样新增角色只需要改目录 + 资源包，新增字段只改这里，不会出现
//! 「A 角色的开关被写到 B 角色名下」这种归属错配。

use std::collections::BTreeMap;

use serde_json::{Map, Value};

/// 单个功能设置字段的取值约束
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FieldKind {
    /// 布尔开关
    Bool,
    /// 数值：写入时按 `min`–`max` 夹紧
    Number { min: f64, max: f64 },
    /// 文本：按字符数（非字节）截断
    Text { max_chars: usize },
    /// 枚举：只接受明确列出的取值
    Enum(&'static [&'static str]),
}

impl FieldKind {
    /// 把外部传入的值规范化为本字段的合法取值；类型不符时返回 `None`
    ///
    /// 注意这里是「规范化」而不是「强转」：字符串 `"true"` 不会被当成布尔真，
    /// 前端传错类型应当被拒绝，而不是被悄悄解释成某个合法值。
    pub fn normalize(self, value: &Value) -> Option<Value> {
        match self {
            FieldKind::Bool => value.as_bool().map(Value::Bool),
            FieldKind::Number { min, max } => {
                let raw = value.as_f64()?;
                if !raw.is_finite() {
                    return None;
                }
                Some(serde_json::json!(raw.clamp(min, max)))
            }
            FieldKind::Text { max_chars } => {
                let text = value.as_str()?;
                let trimmed = text.trim();
                if trimmed.chars().count() > max_chars {
                    return Some(Value::String(trimmed.chars().take(max_chars).collect()));
                }
                Some(Value::String(trimmed.to_string()))
            }
            FieldKind::Enum(allowed) => {
                let text = value.as_str()?;
                allowed
                    .contains(&text)
                    .then(|| Value::String(text.to_string()))
            }
        }
    }
}

/// 单个设置字段的声明
#[derive(Debug, Clone, Copy)]
pub struct FeatureFieldSpec {
    /// 持久化字段名（camelCase，与前端一致）
    pub key: &'static str,
    pub kind: FieldKind,
}

/// 一个角色专属功能的完整声明
#[derive(Debug, Clone, Copy)]
pub struct PetFeatureSpec {
    /// 功能唯一标识，必须与目录 `features` 里的字符串完全一致
    pub id: &'static str,
    /// 设置窗口里的分区标识（`feature:<id>`）
    pub section: &'static str,
    /// 字段默认值；用于前端首次渲染与「恢复默认」
    pub defaults: fn() -> Map<String, Value>,
    /// 允许的字段清单；不在此列的字段一律拒绝写入
    pub fields: &'static [FeatureFieldSpec],
}

impl PetFeatureSpec {
    /// 查找某个字段的声明
    pub fn field(&self, key: &str) -> Option<&'static FeatureFieldSpec> {
        self.fields.iter().find(|field| field.key == key)
    }
}

/// 像素形态功能的默认设置
fn pixel_form_defaults() -> Map<String, Value> {
    let mut defaults = Map::new();
    // 默认保持既有行为：自动变身与自动起飞都开启，升级后观感不变
    defaults.insert("autoTransform".to_string(), Value::Bool(true));
    defaults.insert("autoFly".to_string(), Value::Bool(true));
    defaults
}

/// 绯雪专属「铃音祈福 · 未来之什一」功能的默认设置
fn frost_bell_defaults() -> Map<String, Value> {
    let mut defaults = Map::new();
    defaults.insert("bellSoundEnabled".to_string(), Value::Bool(true));
    defaults.insert("frostAuraEnabled".to_string(), Value::Bool(true));
    defaults.insert(
        "blessingCategory".to_string(),
        Value::String("all".to_string()),
    );
    defaults.insert("focusMinutes".to_string(), serde_json::json!(25.0));
    defaults.insert("quietDuringFocus".to_string(), Value::Bool(true));
    defaults
}

/// 全部已注册的角色专属功能
///
/// 新增功能只需在这里追加一项，并在目标角色的目录条目里登记同名 `features` 值。
pub const PET_FEATURE_SPECS: &[PetFeatureSpec] = &[
    PetFeatureSpec {
        id: "pixel-form",
        section: "feature:pixel-form",
        defaults: pixel_form_defaults,
        fields: &[
            FeatureFieldSpec {
                key: "autoTransform",
                kind: FieldKind::Bool,
            },
            FeatureFieldSpec {
                key: "autoFly",
                kind: FieldKind::Bool,
            },
        ],
    },
    PetFeatureSpec {
        id: "frost-bell",
        section: "feature:frost-bell",
        defaults: frost_bell_defaults,
        fields: &[
            FeatureFieldSpec {
                key: "bellSoundEnabled",
                kind: FieldKind::Bool,
            },
            FeatureFieldSpec {
                key: "frostAuraEnabled",
                kind: FieldKind::Bool,
            },
            FeatureFieldSpec {
                key: "blessingCategory",
                kind: FieldKind::Enum(&["all", "study", "work", "inspiration", "rest"]),
            },
            FeatureFieldSpec {
                key: "focusMinutes",
                kind: FieldKind::Number {
                    min: 5.0,
                    max: 90.0,
                },
            },
            FeatureFieldSpec {
                key: "quietDuringFocus",
                kind: FieldKind::Bool,
            },
        ],
    },
];

/// 按标识查找功能声明
pub fn find_feature(feature_id: &str) -> Option<&'static PetFeatureSpec> {
    PET_FEATURE_SPECS
        .iter()
        .find(|feature| feature.id == feature_id)
}

/// 枚举全部已注册功能的标识
pub fn feature_ids() -> Vec<&'static str> {
    PET_FEATURE_SPECS.iter().map(|feature| feature.id).collect()
}

/// 严格校验一次功能设置补丁：未知字段与非法取值都会被拒绝
///
/// 只有通过本函数校验的补丁才允许进入持久化流程，避免把脏值写进角色设置域。
pub fn validate_patch(
    feature: &PetFeatureSpec,
    patch: &Map<String, Value>,
) -> Result<(), String> {
    if patch.is_empty() {
        return Err("功能设置补丁不能为空".to_string());
    }
    for (key, value) in patch {
        let Some(field) = feature.field(key) else {
            return Err(format!(
                "功能 \"{}\" 不支持设置项 \"{}\"",
                feature.id, key
            ));
        };
        if field.kind.normalize(value).is_none() {
            return Err(format!(
                "功能 \"{}\" 的设置项 \"{}\" 取值非法",
                feature.id, key
            ));
        }
    }
    Ok(())
}

/// 把磁盘上读到的功能设置规范化为合法形态
///
/// 与 [`validate_patch`] 的策略不同：这里对**已知字段**夹紧、对**未知字段原样保留**。
/// 磁盘内容可能来自更高版本的安装包，静默丢弃会让用户降级后丢失配置。
pub fn sanitize_values(feature: &PetFeatureSpec, values: &Map<String, Value>) -> Map<String, Value> {
    let mut cleaned = Map::new();
    for (key, value) in values {
        match feature.field(key) {
            Some(field) => {
                if let Some(normalized) = field.kind.normalize(value) {
                    cleaned.insert(key.clone(), normalized);
                }
            }
            None => {
                cleaned.insert(key.clone(), value.clone());
            }
        }
    }
    cleaned
}

/// 合并一次补丁：已知字段覆盖写入，未知字段（若磁盘上已有）保持不动
pub fn merge_patch(
    feature: &PetFeatureSpec,
    current: &Map<String, Value>,
    patch: &Map<String, Value>,
) -> Map<String, Value> {
    let mut merged = current.clone();
    for (key, value) in patch {
        if let Some(field) = feature.field(key) {
            if let Some(normalized) = field.kind.normalize(value) {
                merged.insert(key.clone(), normalized);
            }
        }
    }
    sanitize_values(feature, &merged)
}

/// 返回某功能的默认设置表
pub fn default_values(feature: &PetFeatureSpec) -> Map<String, Value> {
    (feature.defaults)()
}

/// 把「已注册功能」的默认值作为基线，叠加磁盘上已有的取值
///
/// 前端据此拿到「永远完整」的设置对象，不必自己维护一份默认值副本。
pub fn resolved_values(feature: &PetFeatureSpec, stored: Option<&Map<String, Value>>) -> Map<String, Value> {
    let mut resolved = default_values(feature);
    if let Some(values) = stored {
        for (key, value) in sanitize_values(feature, values) {
            resolved.insert(key, value);
        }
    }
    resolved
}

/// 汇总某角色可用功能与其生效设置的键值对（供对外投影使用）
pub fn resolved_for_pet(
    feature_ids: &[&'static str],
    stored: &BTreeMap<String, Map<String, Value>>,
) -> BTreeMap<String, Map<String, Value>> {
    let mut resolved = BTreeMap::new();
    for feature_id in feature_ids {
        let Some(feature) = find_feature(feature_id) else {
            continue;
        };
        let values = resolved_values(feature, stored.get(*feature_id));
        resolved.insert((*feature_id).to_string(), values);
    }
    // 磁盘上存在但当前版本不认识的功能原样带上，避免前端把「存在但陌生」误判为「不存在」
    for (feature_id, values) in stored {
        if !resolved.contains_key(feature_id) {
            resolved.insert(feature_id.clone(), values.clone());
        }
    }
    resolved
}

#[cfg(test)]
mod tests {
    use super::{
        default_values, feature_ids, find_feature, merge_patch, resolved_for_pet, resolved_values,
        sanitize_values, validate_patch, FieldKind,
    };
    use serde_json::{json, Map, Value};
    use std::collections::BTreeMap;

    fn map_of(pairs: &[(&str, Value)]) -> Map<String, Value> {
        let mut map = Map::new();
        for (key, value) in pairs {
            map.insert((*key).to_string(), value.clone());
        }
        map
    }

    #[test]
    fn pixel_form_is_registered_with_expected_section_and_defaults() {
        let feature = find_feature("pixel-form").expect("应注册像素形态功能");
        assert_eq!(feature.section, "feature:pixel-form");
        let defaults = default_values(feature);
        assert_eq!(defaults.get("autoTransform"), Some(&Value::Bool(true)));
        assert_eq!(defaults.get("autoFly"), Some(&Value::Bool(true)));
        assert!(feature_ids().contains(&"pixel-form"));
        assert!(find_feature("unknown-feature").is_none());
    }

    #[test]
    fn validate_patch_rejects_unknown_fields_and_bad_types() {
        let feature = find_feature("pixel-form").unwrap();

        assert!(validate_patch(feature, &map_of(&[("autoFly", json!(false))])).is_ok());

        // 未声明的字段一律拒绝，避免脏键写进角色设置域
        let unknown = validate_patch(feature, &map_of(&[("hackThePlanet", json!(true))]));
        assert!(unknown.is_err());

        // 类型不符必须拒绝，不能把字符串当成布尔真
        let bad_type = validate_patch(feature, &map_of(&[("autoFly", json!("true"))]));
        assert!(bad_type.is_err());

        // 空补丁没有意义，直接拒绝
        assert!(validate_patch(feature, &Map::new()).is_err());
    }

    #[test]
    fn sanitize_values_clamps_known_fields_and_preserves_unknown_ones() {
        let feature = find_feature("pixel-form").unwrap();
        let raw = map_of(&[
            ("autoFly", json!("not-a-bool")),
            ("autoTransform", json!(false)),
            ("futureField", json!({"nested": 1})),
        ]);

        let cleaned = sanitize_values(feature, &raw);
        // 非法取值被丢弃（回落默认），合法值保留
        assert_eq!(cleaned.get("autoFly"), None);
        assert_eq!(cleaned.get("autoTransform"), Some(&Value::Bool(false)));
        // 未知字段原样保留，供降级安装回写
        assert_eq!(cleaned.get("futureField"), Some(&json!({"nested": 1})));
    }

    #[test]
    fn merge_patch_keeps_unknown_keys_and_never_accepts_unknown_patch_keys() {
        let feature = find_feature("pixel-form").unwrap();
        let current = map_of(&[("autoFly", json!(true)), ("legacyKey", json!("keep-me"))]);

        let merged = merge_patch(feature, &current, &map_of(&[("autoFly", json!(false))]));
        assert_eq!(merged.get("autoFly"), Some(&Value::Bool(false)));
        assert_eq!(merged.get("legacyKey"), Some(&json!("keep-me")));

        // 补丁里带着未声明的键时，静默忽略而不是写进去
        let merged = merge_patch(feature, &current, &map_of(&[("legacyKey", json!("overwritten"))]));
        assert_eq!(merged.get("legacyKey"), Some(&json!("keep-me")));
    }

    #[test]
    fn resolved_values_fills_defaults_and_overrides_with_stored_values() {
        let feature = find_feature("pixel-form").unwrap();

        let resolved = resolved_values(feature, None);
        assert_eq!(resolved.get("autoFly"), Some(&Value::Bool(true)));

        let stored = map_of(&[("autoFly", json!(false))]);
        let resolved = resolved_values(feature, Some(&stored));
        assert_eq!(resolved.get("autoFly"), Some(&Value::Bool(false)));
        // 未存储的字段用默认值补齐，前端不必自己维护默认值副本
        assert_eq!(resolved.get("autoTransform"), Some(&Value::Bool(true)));
    }

    #[test]
    fn resolved_for_pet_only_exposes_declared_features_but_keeps_unknown_ones() {
        let mut stored: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
        stored.insert("pixel-form".to_string(), map_of(&[("autoFly", json!(false))]));
        stored.insert("future-feature".to_string(), map_of(&[("x", json!(1))]));

        let resolved = resolved_for_pet(&["pixel-form"], &stored);
        assert_eq!(
            resolved
                .get("pixel-form")
                .and_then(|values| values.get("autoFly")),
            Some(&Value::Bool(false))
        );
        // 更高版本写入的陌生功能原样带出，不会被吞掉
        assert!(resolved.contains_key("future-feature"));
    }

    #[test]
    fn number_and_enum_kinds_normalize_correctly() {
        assert_eq!(
            FieldKind::Number { min: 1.0, max: 10.0 }.normalize(&json!(42.0)),
            Some(json!(10.0))
        );
        assert_eq!(
            FieldKind::Number { min: 1.0, max: 10.0 }.normalize(&json!(0.0)),
            Some(json!(1.0))
        );
        assert_eq!(FieldKind::Number { min: 1.0, max: 10.0 }.normalize(&json!("3")), None);
        assert_eq!(
            FieldKind::Enum(&["a", "b"]).normalize(&json!("b")),
            Some(json!("b"))
        );
        assert_eq!(FieldKind::Enum(&["a", "b"]).normalize(&json!("c")), None);
        assert_eq!(
            FieldKind::Text { max_chars: 3 }.normalize(&json!("  abcdef  ")),
            Some(json!("abc"))
        );
    }

    #[test]
    fn frost_bell_is_registered_with_expected_defaults_and_validation() {
        let feature = find_feature("frost-bell").expect("应注册铃音祈福功能");
        assert_eq!(feature.section, "feature:frost-bell");
        assert!(feature_ids().contains(&"frost-bell"));

        let defaults = default_values(feature);
        assert_eq!(defaults.get("bellSoundEnabled"), Some(&Value::Bool(true)));
        assert_eq!(defaults.get("frostAuraEnabled"), Some(&Value::Bool(true)));
        assert_eq!(defaults.get("blessingCategory"), Some(&json!("all")));
        assert_eq!(defaults.get("focusMinutes"), Some(&json!(25.0)));
        assert_eq!(defaults.get("quietDuringFocus"), Some(&Value::Bool(true)));

        assert!(validate_patch(
            feature,
            &map_of(&[
                ("blessingCategory", json!("study")),
                ("focusMinutes", json!(45)),
                ("bellSoundEnabled", json!(false)),
            ])
        )
        .is_ok());

        // 非法枚举与非数值应被拒绝
        assert!(validate_patch(feature, &map_of(&[("blessingCategory", json!("invalid"))])).is_err());
        assert!(validate_patch(feature, &map_of(&[("focusMinutes", json!("25"))])).is_err());
        assert!(validate_patch(feature, &map_of(&[("unknownKey", json!(true))])).is_err());

        // 数值写入与读盘均应按 5–90 分钟夹紧
        let clamped_low = merge_patch(feature, &defaults, &map_of(&[("focusMinutes", json!(1))]));
        assert_eq!(clamped_low.get("focusMinutes"), Some(&json!(5.0)));
        let clamped_high = merge_patch(feature, &defaults, &map_of(&[("focusMinutes", json!(180))]));
        assert_eq!(clamped_high.get("focusMinutes"), Some(&json!(90.0)));
    }
}
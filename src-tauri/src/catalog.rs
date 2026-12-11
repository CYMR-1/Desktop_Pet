use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use serde::Deserialize;
use tauri::{AppHandle, Manager};

/// 宠物角色主题色板定义（与前端 `petCatalog.json` 保持同步）
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PetThemeCatalog {
    pub accent: String,
    pub accent_hover: String,
    pub accent_soft: String,
    pub accent_border: String,
}

/// 宠物作品分类条目定义
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetCategoryEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub order: u32,
}

/// 宠物目录角色条目定义
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetCatalogEntry {
    pub id: String,
    pub name: String,
    pub category_id: String,
    pub tagline: String,
    pub walk_natural_facing: String,
    pub renderer: String,
    #[serde(default)]
    pub theme: PetThemeCatalog,
    #[serde(default)]
    pub default_system_prompt: String,
    /// 该角色声明的专属功能标识（与 `pet_features::PET_FEATURE_SPECS` 对齐）
    ///
    /// 声明了哪个功能，这个角色就独占对应的设置域；未声明的角色既读不到
    /// 也写不进那段配置，设置页里也不会出现对应分区。
    #[serde(default)]
    pub features: Vec<String>,
}

/// 前后端共享的宠物目录清单
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetCatalog {
    pub catalog_version: u32,
    pub default_pet_id: String,
    pub categories: Vec<PetCategoryEntry>,
    pub pets: Vec<PetCatalogEntry>,
}

static PET_CATALOG: OnceLock<PetCatalog> = OnceLock::new();

/// 解析宠物目录 JSON 字符串，校验基本结构并返回目录对象
pub fn parse_catalog_str(raw: &str) -> Result<PetCatalog, String> {
    let parsed =
        serde_json::from_str::<PetCatalog>(raw).map_err(|err| format!("解析宠物目录失败: {err}"))?;
    if parsed.pets.is_empty() {
        return Err("宠物目录不能为空".to_string());
    }
    Ok(parsed)
}

fn load_builtin_catalog() -> PetCatalog {
    let raw = include_str!("../../src/core/petCatalog.json");
    parse_catalog_str(raw).expect("解析内置宠物目录 src/core/petCatalog.json 失败")
}

/// 优先从外置 `resources/petCatalog.json`（开发模式回退 `src/core/petCatalog.json`）初始化宠物目录，损坏或缺失时安全回退内置目录
pub fn init_catalog_from_app(app: &AppHandle) {
    let _ = PET_CATALOG.get_or_init(|| {
        if let Ok(resource_dir) = app.path().resource_dir() {
            let bundled = resource_dir.join("resources").join("petCatalog.json");
            if let Ok(raw) = fs::read_to_string(&bundled) {
                if let Ok(parsed) = parse_catalog_str(&raw) {
                    return parsed;
                }
            }
        }

        if cfg!(debug_assertions) {
            let dev_catalog = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("src")
                .join("core")
                .join("petCatalog.json");
            if let Ok(raw) = fs::read_to_string(&dev_catalog) {
                if let Ok(parsed) = parse_catalog_str(&raw) {
                    return parsed;
                }
            }
        }

        load_builtin_catalog()
    });
}

/// 获取编译期兜底或运行期外置加载并缓存的宠物目录清单
pub fn pet_catalog() -> &'static PetCatalog {
    PET_CATALOG.get_or_init(load_builtin_catalog)
}

/// 返回目录中配置的默认宠物 ID
pub fn default_pet_id() -> &'static str {
    let catalog = pet_catalog();
    if let Some(pet) = catalog
        .pets
        .iter()
        .find(|entry| entry.id == catalog.default_pet_id)
    {
        return pet.id.as_str();
    }
    catalog
        .pets
        .first()
        .map(|entry| entry.id.as_str())
        .unwrap_or(catalog.default_pet_id.as_str())
}

/// 返回当前生效目录的版本号
///
/// 前端把同一份目录编译进包里，运行期后端可能读到被替换过的外置目录。
/// 两端版本不一致时说明「界面认识的目录」和「后端实际用的目录」不是同一份，
/// 前端据此禁用依赖目录的功能并给出提示，而不是各说各话。
pub fn catalog_version() -> u32 {
    pet_catalog().catalog_version
}

/// 判断给定宠物 ID 是否存在于目录中
pub fn is_valid_pet_id(pet_id: &str) -> bool {
    pet_catalog().pets.iter().any(|pet| pet.id == pet_id)
}

/// 校验并返回合法的宠物 ID；若无效则安全回退到默认角色 ID
pub fn resolve_pet_id(pet_id: &str) -> &'static str {
    find_pet(pet_id)
        .map(|pet| pet.id.as_str())
        .unwrap_or_else(default_pet_id)
}

/// 根据 ID 查找宠物目录条目
pub fn find_pet(pet_id: &str) -> Option<&'static PetCatalogEntry> {
    pet_catalog().pets.iter().find(|pet| pet.id == pet_id)
}

/// 判断某角色是否在目录里声明了指定专属功能
///
/// 这是角色设置域的**唯一归属依据**：不认「当前选中角色」，只认目录声明，
/// 因此写入 A 角色的设置绝不会因为切角而被记到 B 角色的名下。
pub fn pet_declares_feature(pet_id: &str, feature_id: &str) -> bool {
    find_pet(pet_id)
        .map(|pet| pet.features.iter().any(|id| id == feature_id))
        .unwrap_or(false)
}

/// 返回某角色声明且当前版本已注册的专属功能标识
///
/// 目录里写了但没在 `pet_features` 注册的功能会被过滤掉：功能实现不存在时
/// 不应把设置分区暴露给用户。
pub fn pet_feature_ids(pet_id: &str) -> Vec<&'static str> {
    find_pet(pet_id)
        .map(|pet| {
            pet.features
                .iter()
                .filter_map(|id| crate::pet_features::find_feature(id).map(|spec| spec.id))
                .collect()
        })
        .unwrap_or_default()
}

/// 返回指定角色的官方默认人设；无效角色或未配置时回退默认角色官方人设
pub fn default_system_prompt_for_pet(pet_id: &str) -> &'static str {
    let resolved_id = resolve_pet_id(pet_id);
    if let Some(pet) = find_pet(resolved_id) {
        if !pet.default_system_prompt.trim().is_empty() {
            return pet.default_system_prompt.as_str();
        }
    }
    find_pet(default_pet_id())
        .map(|pet| pet.default_system_prompt.as_str())
        .unwrap_or("")
}

/// 根据当前宠物角色生成系统托盘悬浮提示文本
pub fn tray_tooltip_for_pet(pet_id: &str) -> String {
    let resolved_id = resolve_pet_id(pet_id);
    if let Some(pet) = find_pet(resolved_id) {
        format!("Desktop Pet · {}", pet.name)
    } else {
        "Desktop Pet".to_string()
    }
}

/// 按分类 order 升序返回分组后的分类及对应角色列表（仅保留有序结构）
pub fn pets_grouped_by_category() -> Vec<(&'static PetCategoryEntry, Vec<&'static PetCatalogEntry>)>
{
    let catalog = pet_catalog();
    let mut categories: Vec<&'static PetCategoryEntry> = catalog.categories.iter().collect();
    categories.sort_by_key(|cat| cat.order);

    categories
        .into_iter()
        .map(|category| {
            let pets: Vec<&'static PetCatalogEntry> = catalog
                .pets
                .iter()
                .filter(|pet| pet.category_id == category.id)
                .collect();
            (category, pets)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        default_pet_id, default_system_prompt_for_pet, find_pet, is_valid_pet_id,
        parse_catalog_str, pet_catalog, pet_declares_feature, pet_feature_ids,
        pets_grouped_by_category, resolve_pet_id, tray_tooltip_for_pet,
    };

    #[test]
    fn catalog_loads_successfully_with_default_and_builtin_pets() {
        let catalog = pet_catalog();
        assert!(catalog.catalog_version >= 1);
        assert_eq!(default_pet_id(), "aemeath");
        assert!(is_valid_pet_id("hutao"));
        assert!(is_valid_pet_id("odette"));
        assert!(is_valid_pet_id("aemeath"));
        assert!(!is_valid_pet_id("unknown"));

        let hutao = find_pet("hutao").expect("目录中应包含胡桃");
        assert_eq!(hutao.name, "胡桃");
        assert_eq!(hutao.category_id, "genshin");
        assert!(!hutao.theme.accent.is_empty());

        let aemeath = find_pet("aemeath").expect("目录中应包含爱弥斯");
        assert_eq!(aemeath.name, "爱弥斯");
        assert_eq!(aemeath.category_id, "wuwa");
        assert!(!aemeath.theme.accent.is_empty());

        assert!(is_valid_pet_id("hiyuki"));
        let hiyuki = find_pet("hiyuki").expect("目录中应包含绯雪");
        assert_eq!(hiyuki.name, "绯雪");
        assert_eq!(hiyuki.category_id, "wuwa");
        assert!(!hiyuki.theme.accent.is_empty());
        assert_eq!(hiyuki.features, vec!["frost-bell"]);
    }

    #[test]
    fn every_feature_declared_in_catalog_is_registered() {
        // 目录里写了但没注册的功能会被 `pet_feature_ids` 静默过滤掉，表现为
        // 「角色看起来没这个功能」。这里把它变成测试期硬失败，新增角色拼错 ID 会立刻暴露。
        for pet in pet_catalog().pets.iter() {
            for feature_id in &pet.features {
                assert!(
                    crate::pet_features::find_feature(feature_id).is_some(),
                    "角色 \"{}\" 声明的功能 \"{}\" 未在 pet_features 注册",
                    pet.id,
                    feature_id
                );
            }
        }
    }

    #[test]
    fn pet_declares_feature_only_for_declared_pets() {
        // 爱弥斯声明了像素形态，绯雪声明了铃音祈福，胡桃与奥黛塔无专属功能
        assert!(pet_declares_feature("aemeath", "pixel-form"));
        assert!(!pet_declares_feature("hutao", "pixel-form"));
        assert!(!pet_declares_feature("odette", "pixel-form"));
        assert!(!pet_declares_feature("hiyuki", "pixel-form"));

        assert!(pet_declares_feature("hiyuki", "frost-bell"));
        assert!(!pet_declares_feature("aemeath", "frost-bell"));
        assert!(!pet_declares_feature("hutao", "frost-bell"));
        assert!(!pet_declares_feature("odette", "frost-bell"));

        // 未知角色一律不认，避免写入时回退到默认角色导致归属错配
        assert!(!pet_declares_feature("unknown", "pixel-form"));
        assert!(!pet_declares_feature("unknown", "frost-bell"));
        assert!(!pet_declares_feature("aemeath", "unknown-feature"));

        assert_eq!(pet_feature_ids("aemeath"), vec!["pixel-form"]);
        assert_eq!(pet_feature_ids("hiyuki"), vec!["frost-bell"]);
        assert!(pet_feature_ids("hutao").is_empty());
    }

    #[test]
    fn resolve_pet_id_falls_back_to_default_for_invalid_ids() {
        assert_eq!(resolve_pet_id("hutao"), "hutao");
        assert_eq!(resolve_pet_id("odette"), "odette");
        assert_eq!(resolve_pet_id("aemeath"), "aemeath");
        assert_eq!(resolve_pet_id("hiyuki"), "hiyuki");
        assert_eq!(resolve_pet_id("unknown"), default_pet_id());
        assert_eq!(resolve_pet_id(""), default_pet_id());
    }

    #[test]
    fn tray_tooltip_matches_catalog_pet_names() {
        assert_eq!(tray_tooltip_for_pet("hutao"), "Desktop Pet · 胡桃");
        assert_eq!(tray_tooltip_for_pet("odette"), "Desktop Pet · 奥黛塔");
        assert_eq!(tray_tooltip_for_pet("aemeath"), "Desktop Pet · 爱弥斯");
        assert_eq!(tray_tooltip_for_pet("hiyuki"), "Desktop Pet · 绯雪");
        assert_eq!(tray_tooltip_for_pet("unknown"), "Desktop Pet · 爱弥斯");
    }

    #[test]
    fn pets_grouped_by_category_is_sorted_by_order_and_contains_pets() {
        let groups = pets_grouped_by_category();
        assert!(!groups.is_empty());

        // 验证分类严格按 order 升序排列
        for pair in groups.windows(2) {
            assert!(pair[0].0.order <= pair[1].0.order);
        }

        // 验证「原神」分类下包含内置角色
        let genshin_group = groups
            .iter()
            .find(|(cat, _)| cat.id == "genshin")
            .expect("目录中应包含 genshin 分类");
        let pet_ids: Vec<&str> = genshin_group.1.iter().map(|p| p.id.as_str()).collect();
        assert!(pet_ids.contains(&"hutao"));
        assert!(pet_ids.contains(&"odette"));

        // 验证「鸣潮」分类下包含爱弥斯与绯雪
        let wuwa_group = groups
            .iter()
            .find(|(cat, _)| cat.id == "wuwa")
            .expect("目录中应包含 wuwa 分类");
        assert_eq!(wuwa_group.0.name, "鸣潮");
        let wuwa_pet_ids: Vec<&str> = wuwa_group.1.iter().map(|p| p.id.as_str()).collect();
        assert!(wuwa_pet_ids.contains(&"aemeath"));
        assert!(wuwa_pet_ids.contains(&"hiyuki"));
    }

    #[test]
    fn default_system_prompt_reads_builtin_pets_and_falls_back_to_default() {
        let default_prompt = default_system_prompt_for_pet(default_pet_id());
        assert!(!default_prompt.trim().is_empty());

        let hutao_prompt = default_system_prompt_for_pet("hutao");
        let odette_prompt = default_system_prompt_for_pet("odette");
        let aemeath_prompt = default_system_prompt_for_pet("aemeath");
        let hiyuki_prompt = default_system_prompt_for_pet("hiyuki");
        assert!(!hutao_prompt.trim().is_empty());
        assert!(!odette_prompt.trim().is_empty());
        assert!(!aemeath_prompt.trim().is_empty());
        assert!(!hiyuki_prompt.trim().is_empty());
        assert!(aemeath_prompt.contains("爱弥斯"));
        assert!(hiyuki_prompt.contains("绯雪"));
        assert_ne!(hutao_prompt, odette_prompt);
        assert_ne!(aemeath_prompt, hutao_prompt);
        assert_ne!(hiyuki_prompt, aemeath_prompt);

        assert_eq!(default_system_prompt_for_pet("unknown"), default_prompt);
        assert_eq!(default_system_prompt_for_pet(""), default_prompt);
    }

    #[test]
    fn parse_catalog_str_allows_external_override_for_name_and_prompt() {
        let external_json = r#"{
            "catalogVersion": 1,
            "defaultPetId": "hutao",
            "categories": [
                { "id": "genshin", "name": "原神", "description": "自定义", "order": 1 }
            ],
            "pets": [
                {
                    "id": "hutao",
                    "name": "胡桃·外置版",
                    "categoryId": "genshin",
                    "tagline": "外置覆盖测试",
                    "walkNaturalFacing": "right",
                    "renderer": "image",
                    "defaultSystemPrompt": "这是外置覆盖后的官方人设"
                }
            ]
        }"#;

        let parsed = parse_catalog_str(external_json).expect("应成功解析外置目录");
        assert_eq!(parsed.pets[0].name, "胡桃·外置版");
        assert_eq!(
            parsed.pets[0].default_system_prompt,
            "这是外置覆盖后的官方人设"
        );
        assert!(parse_catalog_str(r#"{"catalogVersion":1,"defaultPetId":"hutao","categories":[],"pets":[]}"#).is_err());
    }
}

import { useSyncExternalStore } from "react";
import {
  SETTINGS_NAV_ITEMS,
  STUDIO_NAV_GROUPS,
  STUDIO_NAV_ITEMS,
  type SettingsNavItem,
  type StudioNavItem,
} from "./features";
import type {
  AppSettings,
  PetProfile,
  SettingsSection,
  StudioNavGroupId,
  StudioSectionId,
} from "./types";

/**
 * 角色专属功能的前端注册表
 *
 * 与 Rust 侧 `src-tauri/src/pet_features.rs` 一一对应，职责分担如下：
 *
 * - `petCatalog.json` 的 `features` 决定**哪个角色拥有**某个功能（单一数据源）；
 * - 本文件决定**这个功能在设置界面长什么样**（分区文案、设置项说明、默认值）；
 * - Rust 侧决定**这个功能允许写什么**（字段名、类型、取值范围）。
 *
 * 三者任意一处缺失，功能都不会出现在设置页：目录没声明 → 角色不拥有；
 * 这里没登记 → 没有界面；Rust 没注册 → 写入会被拒绝。
 */

/** 功能设置项公共字段 */
export interface PetFeatureSettingItemBase {
  /** 持久化字段名，必须与 Rust `FeatureFieldSpec.key` 完全一致 */
  key: string;
  label: string;
  description: string;
}

/** 布尔开关设置项（兼容历史无 kind 字段定义） */
export interface PetFeatureBoolSettingItem extends PetFeatureSettingItemBase {
  kind?: "bool";
  defaultValue?: boolean;
}

/** 数值滑块/输入设置项（对齐 Rust `FieldKind::Number`） */
export interface PetFeatureNumberSettingItem extends PetFeatureSettingItemBase {
  kind: "number";
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defaultValue?: number;
}

/** 文本输入设置项（对齐 Rust `FieldKind::Text`） */
export interface PetFeatureTextSettingItem extends PetFeatureSettingItemBase {
  kind: "text";
  maxChars?: number;
  placeholder?: string;
  defaultValue?: string;
}

/** 枚举选项元数据 */
export interface PetFeatureEnumOption {
  value: string;
  label: string;
}

/** 枚举选择设置项（对齐 Rust `FieldKind::Enum`） */
export interface PetFeatureEnumSettingItem extends PetFeatureSettingItemBase {
  kind: "enum";
  options: PetFeatureEnumOption[];
  defaultValue?: string;
}

/** 单个设置项在界面上的联合描述（与后端 `FieldKind` 同构） */
export type PetFeatureSettingItem =
  | PetFeatureBoolSettingItem
  | PetFeatureNumberSettingItem
  | PetFeatureTextSettingItem
  | PetFeatureEnumSettingItem;

/** 过滤当前角色可用专属功能的附加约束选项 */
export interface PetFeatureFilterOptions {
  /** 后端在 `PublicAppSettings.availableFeatures` 中下发的可用功能标识列表 */
  availableFeatures?: readonly string[] | null;
  /** 是否强制要求命中后端 `availableFeatures`（桌面真机已同步快照时开启，浏览器预览为 false） */
  enforceBackendFeatures?: boolean;
}

/** 新版 Studio 路由解析结果 */
export interface SettingsRouteResolution {
  section: StudioSectionId;
  /** 可选：需要聚焦定位的子分组（如旧 `"window"` → `"appearance"` + `focusGroup: "window"`） */
  focusGroup?: string;
}

/** 按分组聚合后的 Studio 导航区段 */
export interface StudioNavGroupSection {
  id: StudioNavGroupId;
  label: string;
  items: StudioNavItem[];
}

/** 一个角色专属功能在设置界面中的完整描述 */
export interface PetFeatureDescriptor {
  /** 功能标识，必须与目录 `features` 里的字符串完全一致 */
  id: string;
  /** 设置窗口一级分区标识（`feature:<id>`） */
  section: SettingsSection;
  label: string;
  subtitle: string;
  /** 该功能的设置项清单（顺序即渲染顺序） */
  items: PetFeatureSettingItem[];
  /**
   * 运行时是否真正具备该能力
   *
   * 目录声明只代表「这个角色有这个功能」，素材缺失时（例如像素形态少了飞行素材）
   * 仍然不该暴露设置项，否则用户会调一个永远不会生效的开关。
   */
  isRuntimeReady: (profile: PetProfile) => boolean;
}

/** 全部已注册的角色专属功能 */
export const PET_FEATURE_DESCRIPTORS: PetFeatureDescriptor[] = [
  {
    id: "pixel-form",
    section: "feature:pixel-form",
    label: "像素形态",
    subtitle: "控制像素形态切换与自主飞行（仅支持该形态的角色可见）",
    items: [
      {
        key: "autoTransform",
        label: "自动切换像素形态",
        description:
          "待机后自动切换为像素形态并恢复；也可通过右键菜单、鼠标中键或 Alt+左键手动切换",
      },
      {
        key: "autoFly",
        label: "像素形态自动起飞",
        description:
          "像素形态待机一段时间后自动起飞漫游；也可通过右键菜单或下方按钮控制",
      },
    ],
    isRuntimeReady: (profile) => profile.supportsPixelForm,
  },
  {
    id: "frost-bell",
    section: "feature:frost-bell",
    label: "铃音祈福",
    subtitle: "摇动岁主遗物「铃」求取祈福护符，并开启凝霜守望专注与茶歇提醒（绯雪专属）",
    items: [
      {
        key: "bellSoundEnabled",
        label: "摇铃清音提示",
        description: "求符摇铃及凝霜守望开始/结束时奏响清脆神铃余韵",
        defaultValue: true,
      },
      {
        key: "frostAuraEnabled",
        label: "凝霜绯樱光效",
        description: "摇铃祈福与凝霜守望期间在绯雪身畔飘落霜晶与绯樱花瓣",
        defaultValue: true,
      },
      {
        key: "blessingCategory",
        kind: "enum",
        label: "祈福护符侧重",
        description: "决定「未来之什一」摇铃求符时优先抽取的祈福方向",
        defaultValue: "all",
        options: [
          { value: "all", label: "综合顺遂" },
          { value: "study", label: "考学精进" },
          { value: "work", label: "事务安稳" },
          { value: "inspiration", label: "灵光乍现" },
          { value: "rest", label: "玉露安神" },
        ],
      },
      {
        key: "focusMinutes",
        kind: "number",
        label: "凝霜守望时长",
        description: "单轮「凝霜守望」专注/玉露茶歇计时长度，到时摇铃送出祈福护符",
        min: 5,
        max: 90,
        step: 5,
        unit: "分钟",
        defaultValue: 25,
      },
      {
        key: "quietDuringFocus",
        label: "守望期间静心勿扰",
        description: "开启凝霜守望倒计时期间暂停自主漫步、自动打盹与主动搭话，保持安静陪伴",
        defaultValue: true,
      },
    ],
    isRuntimeReady: (profile) => Boolean(profile.assets.bell),
  },
];

/**
 * 各功能的默认设置值
 *
 * 后端 `to_public` 已经按注册表补齐默认值，这里只是浏览器预览与「后端尚未返回」
 * 场景的兜底，两边取值必须保持一致。
 */
export const PET_FEATURE_DEFAULT_VALUES: Record<string, Record<string, unknown>> = {
  "pixel-form": {
    autoTransform: true,
    autoFly: true,
  },
  "frost-bell": {
    bellSoundEnabled: true,
    frostAuraEnabled: true,
    blessingCategory: "all",
    focusMinutes: 25,
    quietDuringFocus: true,
  },
};

/**
 * 角色目录一致性
 *
 * 前端把目录编译进包，后端运行期可能读到被替换过的外置目录。两端版本不一致时，
 * 「界面认识的角色」与「后端校验的角色」不是同一份，角色专属功能会出现
 * 「界面能点、后端拒绝写入」的错配。此时统一停用这些功能并给出可诊断提示。
 */
let catalogConsistent = true;
const catalogConsistencyListeners = new Set<() => void>();

/** 由启动校验写入目录一致性结果，并通知所有响应式订阅方 */
export function setCatalogConsistent(consistent: boolean): void {
  if (catalogConsistent === consistent) {
    return;
  }
  catalogConsistent = consistent;
  for (const listener of catalogConsistencyListeners) {
    listener();
  }
}

/** 当前目录是否与后端生效目录一致 */
export function isCatalogConsistent(): boolean {
  return catalogConsistent;
}

/** 订阅角色目录一致性状态变更（供主窗口与设置窗口各自同步） */
export function subscribeCatalogConsistency(listener: () => void): () => void {
  catalogConsistencyListeners.add(listener);
  return () => {
    catalogConsistencyListeners.delete(listener);
  };
}

/** 响应式读取角色目录一致性状态 */
export function useCatalogConsistent(): boolean {
  return useSyncExternalStore(
    subscribeCatalogConsistency,
    isCatalogConsistent,
    isCatalogConsistent
  );
}

/** 判断分区标识是否为角色专属功能分区 */
export function isPetFeatureSection(
  section: SettingsSection | string
): section is SettingsSection {
  return typeof section === "string" && section.startsWith("feature:");
}

/** 从功能分区标识中取出功能 ID */
export function getFeatureIdFromSection(section: SettingsSection | string): string | null {
  return isPetFeatureSection(section) ? section.slice("feature:".length) : null;
}

/** 按功能 ID 查找界面描述 */
export function findPetFeatureDescriptor(featureId: string): PetFeatureDescriptor | null {
  return PET_FEATURE_DESCRIPTORS.find((descriptor) => descriptor.id === featureId) ?? null;
}

/**
 * 校验给定字符串是否为合法设置分区标识
 *
 * 这里同时覆盖公共分区与已登记的功能分区，是设置窗口三条进入路径
 * （URL 初始化 / 已有窗口跳转事件 / 待消费跳转）唯一的合法性判断入口。
 */
export function isValidSettingsSection(
  value: string | null | undefined
): value is SettingsSection {
  if (typeof value !== "string") {
    return false;
  }
  if (SETTINGS_NAV_ITEMS.some((item) => item.id === value)) {
    return true;
  }
  const featureId = getFeatureIdFromSection(value);
  return featureId !== null && findPetFeatureDescriptor(featureId) !== null;
}

/**
 * 当前角色真正可用的专属功能
 *
 * 四重过滤：目录一致性闸门 + 目录声明 + 前端已登记 + 运行时素材齐备；
 * 当启用后端约束时，还会与 `settings.availableFeatures` 取交集。
 */
export function getPetFeatureDescriptors(
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): PetFeatureDescriptor[] {
  // 目录版本不一致时一律不暴露专属功能：这时前端与后端对「谁拥有哪个功能」的认知可能不同
  if (!catalogConsistent) {
    return [];
  }
  const declared = new Set(profile.featureIds ?? []);
  const backendAllowed =
    options?.enforceBackendFeatures && Array.isArray(options.availableFeatures)
      ? new Set(options.availableFeatures)
      : null;

  return PET_FEATURE_DESCRIPTORS.filter(
    (descriptor) =>
      declared.has(descriptor.id) &&
      descriptor.isRuntimeReady(profile) &&
      (backendAllowed === null || backendAllowed.has(descriptor.id))
  );
}

/**
 * 当前角色可见的设置分区导航（旧版 8 分区兼容清单，供旧壳过渡使用）
 *
 * 公共分区顺序保持不变，专属分区插在「关于与维护」之前：
 * 前面的都是天天要调的，功能分区属于角色差异化设置，放最后但仍在离开设置页之前。
 */
export function getVisibleSettingsNavItems(
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): SettingsNavItem[] {
  const featureItems: SettingsNavItem[] = getPetFeatureDescriptors(profile, options).map(
    (descriptor) => ({
      id: descriptor.section,
      label: descriptor.label,
      subtitle: descriptor.subtitle,
    })
  );

  const aboutIndex = SETTINGS_NAV_ITEMS.findIndex((item) => item.id === "about");
  if (aboutIndex < 0) {
    return [...SETTINGS_NAV_ITEMS, ...featureItems];
  }

  return [
    ...SETTINGS_NAV_ITEMS.slice(0, aboutIndex),
    ...featureItems,
    ...SETTINGS_NAV_ITEMS.slice(aboutIndex),
  ];
}

/**
 * 新版 Studio 设置窗口当前角色可见的导航项（9 个工作区 + 动态专属功能紧跟陪伴档案后）
 */
export function getVisibleStudioNavItems(
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): StudioNavItem[] {
  const featureItems: StudioNavItem[] = getPetFeatureDescriptors(profile, options).map(
    (descriptor) => ({
      id: descriptor.section as StudioSectionId,
      group: "character",
      label: descriptor.label,
      subtitle: descriptor.subtitle,
    })
  );

  const companionIndex = STUDIO_NAV_ITEMS.findIndex((item) => item.id === "companion");
  const insertAfterIndex =
    companionIndex >= 0
      ? companionIndex
      : STUDIO_NAV_ITEMS.findIndex((item) => item.id === "pets");
  if (insertAfterIndex < 0) {
    return [...featureItems, ...STUDIO_NAV_ITEMS];
  }

  return [
    ...STUDIO_NAV_ITEMS.slice(0, insertAfterIndex + 1),
    ...featureItems,
    ...STUDIO_NAV_ITEMS.slice(insertAfterIndex + 1),
  ];
}

/** 按分组返回新版 Studio 侧边栏导航区段 */
export function getVisibleStudioNavGroups(
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): StudioNavGroupSection[] {
  const visibleItems = getVisibleStudioNavItems(profile, options);
  return STUDIO_NAV_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    items: visibleItems.filter((item) => item.group === group.id),
  })).filter((group) => group.items.length > 0);
}

/**
 * 判断某个分区在当前角色下是否可见
 *
 * 公共分区对所有角色可见；专属分区只有拥有该功能的角色可见。
 */
export function isSettingsSectionVisible(
  section: SettingsSection,
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): boolean {
  if (!isPetFeatureSection(section)) {
    return SETTINGS_NAV_ITEMS.some((item) => item.id === section);
  }
  const featureId = getFeatureIdFromSection(section);
  if (!featureId) {
    return false;
  }
  return getPetFeatureDescriptors(profile, options).some(
    (descriptor) => descriptor.id === featureId
  );
}

/**
 * 将原始路由分区（含旧版 `"window"`、直达深链与 `feature:<id>`）
 * 零破坏地映射到新版 Studio 分区与可选子分组焦点
 */
export function resolveSettingsRoute(
  rawSection: string | null | undefined,
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): SettingsRouteResolution {
  const trimmed = typeof rawSection === "string" ? rawSection.trim() : "";
  if (!trimmed || !isValidSettingsSection(trimmed)) {
    return { section: "general" };
  }
  if (trimmed === "window") {
    return { section: "appearance", focusGroup: "window" };
  }
  if (trimmed === "about") {
    return { section: "about" };
  }
  if (isPetFeatureSection(trimmed)) {
    return isSettingsSectionVisible(trimmed, profile, options)
      ? { section: trimmed as StudioSectionId }
      : { section: "behavior" };
  }
  return { section: trimmed as StudioSectionId };
}

/** 将目标分区解析为当前角色可见的 Studio 工作区标识 */
export function resolveStudioSettingsSection(
  rawSection: string | null | undefined,
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): StudioSectionId {
  return resolveSettingsRoute(rawSection, profile, options).section;
}

/**
 * 把目标分区收窄到当前角色可见的范围（兼容旧版 8 分区导航）
 *
 * 切换角色后原来停在专属分区、或从直达链接带进来的分区可能已经不属于当前角色，
 * 统一回落到「行为与互动」——那是这些功能最相关的公共分区，而不是一个空页面。
 */
export function resolveVisibleSettingsSection(
  section: SettingsSection,
  profile: PetProfile,
  options?: PetFeatureFilterOptions
): SettingsSection {
  if (isSettingsSectionVisible(section, profile, options)) {
    return section;
  }
  return isPetFeatureSection(section) ? "behavior" : "general";
}

/** 运行时判定某角色是否具备并可使用指定专属功能（受目录一致性闸门与后端清单约束） */
export function isPetFeatureRuntimeReady(
  profile: PetProfile,
  featureId: string,
  options?: PetFeatureFilterOptions
): boolean {
  return getPetFeatureDescriptors(profile, options).some(
    (descriptor) => descriptor.id === featureId
  );
}

/** 读取某功能的生效设置（后端已补齐默认值，这里再做一次兜底） */
export function getPetFeatureValues(
  settings: Pick<AppSettings, "petFeatures">,
  featureId: string
): Record<string, unknown> {
  return {
    ...(PET_FEATURE_DEFAULT_VALUES[featureId] ?? {}),
    ...(settings.petFeatures?.[featureId] ?? {}),
  };
}

/** 读取某功能里的布尔开关；目录版本不一致时统一停用返回 false，缺失或类型不符时使用兜底值 */
export function getPetFeatureBoolean(
  settings: Pick<AppSettings, "petFeatures">,
  featureId: string,
  key: string,
  fallback = true
): boolean {
  if (!catalogConsistent) {
    return false;
  }
  const raw = getPetFeatureValues(settings, featureId)[key];
  return typeof raw === "boolean" ? raw : fallback;
}

/** 读取某功能里的有限数值设置；目录版本不一致或类型不符时返回兜底值 */
export function getPetFeatureNumber(
  settings: Pick<AppSettings, "petFeatures">,
  featureId: string,
  key: string,
  fallback: number
): number {
  if (!catalogConsistent) {
    return fallback;
  }
  const raw = getPetFeatureValues(settings, featureId)[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

/** 读取某功能里的字符串设置（如枚举项）；目录版本不一致或类型不符时返回兜底值 */
export function getPetFeatureString(
  settings: Pick<AppSettings, "petFeatures">,
  featureId: string,
  key: string,
  fallback: string
): string {
  if (!catalogConsistent) {
    return fallback;
  }
  const raw = getPetFeatureValues(settings, featureId)[key];
  return typeof raw === "string" && raw.length > 0 ? raw : fallback;
}
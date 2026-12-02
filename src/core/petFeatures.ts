import { useSyncExternalStore } from "react";
import { SETTINGS_NAV_ITEMS, type SettingsNavItem } from "./features";
import type { AppSettings, PetProfile, SettingsSection } from "./types";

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

/** 单个设置项在界面上的文案 */
export interface PetFeatureSettingItem {
  /** 持久化字段名，必须与 Rust `FeatureFieldSpec.key` 完全一致 */
  key: string;
  label: string;
  description: string;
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
    subtitle: "控制当前角色的形态切换与自主飞行，仅对具备该形态的角色显示",
    items: [
      {
        key: "autoTransform",
        label: "自动切换像素形态",
        description:
          "宠物待机安静一段时间后自动化为像素形态，过一会儿再自行恢复人形。关闭后仍可通过右键菜单、下方手动按钮，或对宠物按鼠标中键 / Alt+左键手动切换",
      },
      {
        key: "autoFly",
        label: "像素形态自动起飞",
        description:
          "处于像素形态时，待机一段时间后自动起飞漫游并随机穿梭。关闭后仍可通过右键菜单或下方手动按钮控制起飞与降落",
      },
    ],
    isRuntimeReady: (profile) => profile.supportsPixelForm,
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
 * 三重过滤：目录声明 + 前端已登记 + 运行时素材齐备。
 */
export function getPetFeatureDescriptors(profile: PetProfile): PetFeatureDescriptor[] {
  // 目录版本不一致时一律不暴露专属功能：这时前端与后端对「谁拥有哪个功能」的认知可能不同
  if (!catalogConsistent) {
    return [];
  }
  const declared = new Set(profile.featureIds ?? []);
  return PET_FEATURE_DESCRIPTORS.filter(
    (descriptor) =>
      declared.has(descriptor.id) && descriptor.isRuntimeReady(profile)
  );
}

/**
 * 当前角色可见的设置分区导航
 *
 * 公共分区顺序保持不变，专属分区插在「关于与维护」之前：
 * 前面的都是天天要调的，功能分区属于角色差异化设置，放最后但仍在离开设置页之前。
 */
export function getVisibleSettingsNavItems(profile: PetProfile): SettingsNavItem[] {
  const featureItems: SettingsNavItem[] = getPetFeatureDescriptors(profile).map(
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
 * 判断某个分区在当前角色下是否可见
 *
 * 公共分区对所有角色可见；专属分区只有拥有该功能的角色可见。
 */
export function isSettingsSectionVisible(
  section: SettingsSection,
  profile: PetProfile
): boolean {
  if (!isPetFeatureSection(section)) {
    return SETTINGS_NAV_ITEMS.some((item) => item.id === section);
  }
  const featureId = getFeatureIdFromSection(section);
  if (!featureId) {
    return false;
  }
  return getPetFeatureDescriptors(profile).some((descriptor) => descriptor.id === featureId);
}

/**
 * 把目标分区收窄到当前角色可见的范围
 *
 * 切换角色后原来停在专属分区、或从直达链接带进来的分区可能已经不属于当前角色，
 * 统一回落到「行为与互动」——那是这些功能最相关的公共分区，而不是一个空页面。
 */
export function resolveVisibleSettingsSection(
  section: SettingsSection,
  profile: PetProfile
): SettingsSection {
  if (isSettingsSectionVisible(section, profile)) {
    return section;
  }
  return isPetFeatureSection(section) ? "behavior" : "general";
}

/** 运行时判定某角色是否具备并可使用指定专属功能（受目录一致性闸门约束） */
export function isPetFeatureRuntimeReady(
  profile: PetProfile,
  featureId: string
): boolean {
  return getPetFeatureDescriptors(profile).some(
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
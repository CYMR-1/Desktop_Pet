import { describe, expect, it, vi } from "vitest";

import {
  PET_FEATURE_DESCRIPTORS,
  type PetFeatureSettingItem,
  findPetFeatureDescriptor,
  getFeatureIdFromSection,
  getPetFeatureBoolean,
  getPetFeatureDescriptors,
  getPetFeatureNumber,
  getPetFeatureString,
  getPetFeatureValues,
  getVisibleSettingsNavItems,
  getVisibleStudioNavGroups,
  getVisibleStudioNavItems,
  isCatalogConsistent,
  isPetFeatureRuntimeReady,
  isPetFeatureSection,
  isSettingsSectionVisible,
  isValidSettingsSection,
  resolveSettingsRoute,
  resolveStudioSettingsSection,
  resolveVisibleSettingsSection,
  setCatalogConsistent,
  subscribeCatalogConsistency,
} from "./petFeatures";
import { getPetProfile } from "./petRegistry";
import { SETTINGS_NAV_ITEMS, STUDIO_NAV_GROUPS, STUDIO_NAV_ITEMS } from "./features";
import type { PetProfile } from "./types";

/** 构造一个「目录声明了像素形态、但素材不齐」的角色，用于校验运行时就绪判定 */
function withRuntimeReady(profile: PetProfile, ready: boolean): PetProfile {
  return { ...profile, supportsPixelForm: ready };
}

describe("角色专属设置分区", () => {
  it("只有声明了功能的角色能看到对应分区", () => {
    const aemeath = getPetProfile("aemeath");
    const hiyuki = getPetProfile("hiyuki");
    const hutao = getPetProfile("hutao");
    const odette = getPetProfile("odette");

    const aemeathFeatures = getPetFeatureDescriptors(aemeath).map((item) => item.id);
    const hiyukiFeatures = getPetFeatureDescriptors(hiyuki).map((item) => item.id);
    const hutaoFeatures = getPetFeatureDescriptors(hutao).map((item) => item.id);
    const odetteFeatures = getPetFeatureDescriptors(odette).map((item) => item.id);

    expect(aemeathFeatures).toEqual(["pixel-form"]);
    expect(hiyukiFeatures).toEqual(["frost-bell"]);
    // 胡桃和奥黛塔的目录条目没有声明专属功能，设置页里彻底看不到
    expect(hutaoFeatures).toEqual([]);
    expect(odetteFeatures).toEqual([]);
  });

  it("导航项按角色动态生成，专属分区插在「关于与维护」之前", () => {
    const aemeath = getPetProfile("aemeath");
    const hutao = getPetProfile("hutao");

    const aemeathNav = getVisibleSettingsNavItems(aemeath).map((item) => item.id);
    const hutaoNav = getVisibleSettingsNavItems(hutao).map((item) => item.id);

    // 公共分区一个都不能少，顺序不变
    expect(hutaoNav).toEqual(SETTINGS_NAV_ITEMS.map((item) => item.id));
    expect(aemeathNav.length).toBe(hutaoNav.length + 1);
    expect(aemeathNav).toContain("feature:pixel-form");
    expect(aemeathNav.indexOf("feature:pixel-form")).toBe(aemeathNav.indexOf("about") - 1);
  });

  it("切换角色后停留在专属分区会回落到「行为与互动」", () => {
    const aemeath = getPetProfile("aemeath");
    const hutao = getPetProfile("hutao");

    expect(isSettingsSectionVisible("feature:pixel-form", aemeath)).toBe(true);
    expect(isSettingsSectionVisible("feature:pixel-form", hutao)).toBe(false);

    // 爱弥斯身上保持不动
    expect(resolveVisibleSettingsSection("feature:pixel-form", aemeath)).toBe(
      "feature:pixel-form"
    );
    // 切到胡桃后回落到最相关的公共分区，而不是留一个空页面
    expect(resolveVisibleSettingsSection("feature:pixel-form", hutao)).toBe("behavior");

    // 公共分区对所有角色都有效
    expect(resolveVisibleSettingsSection("general", hutao)).toBe("general");
  });

  it("目录声明了但素材不齐时仍然不暴露分区", () => {
    const aemeath = getPetProfile("aemeath");
    const notReady = withRuntimeReady(aemeath, false);

    expect(getPetFeatureDescriptors(notReady)).toHaveLength(0);
    expect(isSettingsSectionVisible("feature:pixel-form", notReady)).toBe(false);

    const hiyuki = getPetProfile("hiyuki");
    const hiyukiMissingBell: PetProfile = {
      ...hiyuki,
      assets: { ...hiyuki.assets, bell: undefined },
    };
    expect(getPetFeatureDescriptors(hiyukiMissingBell)).toHaveLength(0);
    expect(isSettingsSectionVisible("feature:frost-bell", hiyukiMissingBell)).toBe(false);
  });

  it("分区标识解析与合法性校验覆盖功能分区", () => {
    expect(isPetFeatureSection("feature:pixel-form")).toBe(true);
    expect(isPetFeatureSection("feature:frost-bell")).toBe(true);
    expect(isPetFeatureSection("general")).toBe(false);
    expect(getFeatureIdFromSection("feature:pixel-form")).toBe("pixel-form");
    expect(getFeatureIdFromSection("feature:frost-bell")).toBe("frost-bell");
    expect(getFeatureIdFromSection("general")).toBeNull();

    expect(isValidSettingsSection("general")).toBe(true);
    expect(isValidSettingsSection("companion")).toBe(true);
    expect(isValidSettingsSection("reminders")).toBe(true);
    expect(isValidSettingsSection("feature:pixel-form")).toBe(true);
    expect(isValidSettingsSection("feature:frost-bell")).toBe(true);
    // 未登记的功能分区不算合法，避免直达链接把用户带进不存在的页面
    expect(isValidSettingsSection("feature:unknown-feature")).toBe(false);
    expect(isValidSettingsSection("feature:")).toBe(false);
    expect(isValidSettingsSection("unknown")).toBe(false);
    expect(isValidSettingsSection(null)).toBe(false);
  });

  it("功能描述与 Rust 侧注册表的标识保持一致", () => {
    // 这里固定住标识与分区名，Rust 的 PetFeatureSpec.section 必须完全一致，
    // 否则「前端能点、后端拒绝写入」这种错配不会被任何单侧测试发现
    const pixelDescriptor = findPetFeatureDescriptor("pixel-form");
    expect(pixelDescriptor).not.toBeNull();
    expect(pixelDescriptor?.section).toBe("feature:pixel-form");
    expect(pixelDescriptor?.items.map((item) => item.key)).toEqual(["autoTransform", "autoFly"]);

    const bellDescriptor = findPetFeatureDescriptor("frost-bell");
    expect(bellDescriptor).not.toBeNull();
    expect(bellDescriptor?.section).toBe("feature:frost-bell");
    expect(bellDescriptor?.items.map((item) => item.key)).toEqual([
      "bellSoundEnabled",
      "frostAuraEnabled",
      "blessingCategory",
      "focusMinutes",
      "quietDuringFocus",
    ]);
    expect(PET_FEATURE_DESCRIPTORS).toHaveLength(2);
  });

  it("像素形态设置文案不与左键双击呼出聊天气泡冲突", () => {
    const descriptor = findPetFeatureDescriptor("pixel-form");
    const autoTransformItem = descriptor?.items.find((item) => item.key === "autoTransform");
    expect(autoTransformItem?.description).not.toContain("双击");
    expect(autoTransformItem?.description).toContain("右键菜单");
    expect(autoTransformItem?.description).toContain("中键");
    expect(autoTransformItem?.description).toContain("Alt+左键");
  });
});

describe("角色专属设置取值", () => {
  it("读取时用注册表默认值补齐缺失字段", () => {
    const settings = { petFeatures: {} };
    expect(getPetFeatureValues(settings, "pixel-form")).toEqual({
      autoTransform: true,
      autoFly: true,
    });

    const overridden = { petFeatures: { "pixel-form": { autoFly: false } } };
    expect(getPetFeatureValues(overridden, "pixel-form")).toEqual({
      autoTransform: true,
      autoFly: false,
    });
  });

  it("布尔开关遇到脏值时回落到兜底值而不是强行转换", () => {
    // 后端投影永远只给布尔值，但本地 localStorage 预览可能被手工改坏
    const dirty = { petFeatures: { "pixel-form": { autoFly: "false" } } };
    expect(getPetFeatureBoolean(dirty, "pixel-form", "autoFly", true)).toBe(true);

    const clean = { petFeatures: { "pixel-form": { autoFly: false } } };
    expect(getPetFeatureBoolean(clean, "pixel-form", "autoFly", true)).toBe(false);

    // 未登记的功能直接给兜底值
    expect(getPetFeatureBoolean({ petFeatures: {} }, "unknown", "autoFly", true)).toBe(true);
  });

  it("数值与字符串设置读取支持默认值与目录一致性门禁", () => {
    expect(
      getPetFeatureNumber({ petFeatures: {} }, "frost-bell", "focusMinutes", 25)
    ).toBe(25);
    expect(
      getPetFeatureNumber(
        { petFeatures: { "frost-bell": { focusMinutes: 45 } } },
        "frost-bell",
        "focusMinutes",
        25
      )
    ).toBe(45);
    expect(
      getPetFeatureNumber(
        { petFeatures: { "frost-bell": { focusMinutes: "bad" } } },
        "frost-bell",
        "focusMinutes",
        25
      )
    ).toBe(25);

    expect(
      getPetFeatureString(
        { petFeatures: { "frost-bell": { blessingCategory: "study" } } },
        "frost-bell",
        "blessingCategory",
        "all"
      )
    ).toBe("study");

    setCatalogConsistent(false);
    try {
      expect(
        getPetFeatureNumber(
          { petFeatures: { "frost-bell": { focusMinutes: 45 } } },
          "frost-bell",
          "focusMinutes",
          25
        )
      ).toBe(25);
      expect(
        getPetFeatureString(
          { petFeatures: { "frost-bell": { blessingCategory: "study" } } },
          "frost-bell",
          "blessingCategory",
          "all"
        )
      ).toBe("all");
    } finally {
      setCatalogConsistent(true);
    }
  });
});

describe("角色目录一致性闸门", () => {
  it("目录版本不一致时停用角色专属功能，并在恢复一致后重新可用", () => {
    const aemeath = getPetProfile("aemeath");
    expect(isCatalogConsistent()).toBe(true);
    expect(getPetFeatureDescriptors(aemeath)).toHaveLength(1);

    // 后端外置目录与编译进包的版本不一致：宁可停用，也不让界面与后端各说各话
    const listener = vi.fn();
    const unlisten = subscribeCatalogConsistency(listener);
    setCatalogConsistent(false);
    try {
      expect(listener).toHaveBeenCalledTimes(1);
      expect(isCatalogConsistent()).toBe(false);
      expect(getPetFeatureDescriptors(aemeath)).toHaveLength(0);
      expect(isPetFeatureRuntimeReady(aemeath, "pixel-form")).toBe(false);
      expect(
        getPetFeatureBoolean(
          { petFeatures: { "pixel-form": { autoTransform: true } } },
          "pixel-form",
          "autoTransform",
          true
        )
      ).toBe(false);
      expect(isSettingsSectionVisible("feature:pixel-form", aemeath)).toBe(false);
      const navIds = getVisibleSettingsNavItems(aemeath).map((item) => item.id);
      expect(navIds).not.toContain("feature:pixel-form");
    } finally {
      setCatalogConsistent(true);
      unlisten();
    }

    expect(listener).toHaveBeenCalledTimes(2);
    expect(isPetFeatureRuntimeReady(aemeath, "pixel-form")).toBe(true);
    expect(getPetFeatureDescriptors(aemeath)).toHaveLength(1);
  });

  it("启用后端 availableFeatures 约束时，后端未包含的功能不暴露", () => {
    const aemeath = getPetProfile("aemeath");
    expect(
      getPetFeatureDescriptors(aemeath, {
        availableFeatures: [],
        enforceBackendFeatures: true,
      })
    ).toHaveLength(0);
    expect(
      getPetFeatureDescriptors(aemeath, {
        availableFeatures: ["pixel-form"],
        enforceBackendFeatures: true,
      }).map((item) => item.id)
    ).toEqual(["pixel-form"]);
  });
});

describe("新版 Studio 信息架构与零破坏路由映射", () => {
  it("Studio 导航包含 9 个工作区与 3 个分组，专属功能紧跟陪伴档案之后", () => {
    const aemeath = getPetProfile("aemeath");
    const hutao = getPetProfile("hutao");

    expect(STUDIO_NAV_GROUPS.map((g) => g.id)).toEqual(["character", "workspace", "system"]);
    expect(STUDIO_NAV_ITEMS.map((item) => item.id)).toEqual([
      "pets",
      "companion",
      "appearance",
      "behavior",
      "reminders",
      "llm",
      "shortcuts",
      "general",
      "about",
    ]);

    const hutaoItems = getVisibleStudioNavItems(hutao).map((item) => item.id);
    expect(hutaoItems).toEqual([
      "pets",
      "companion",
      "appearance",
      "behavior",
      "reminders",
      "llm",
      "shortcuts",
      "general",
      "about",
    ]);

    const aemeathItems = getVisibleStudioNavItems(aemeath).map((item) => item.id);
    expect(aemeathItems).toEqual([
      "pets",
      "companion",
      "feature:pixel-form",
      "appearance",
      "behavior",
      "reminders",
      "llm",
      "shortcuts",
      "general",
      "about",
    ]);

    const aemeathGroups = getVisibleStudioNavGroups(aemeath);
    expect(aemeathGroups[0]?.id).toBe("character");
    expect(aemeathGroups[0]?.items.map((i) => i.id)).toEqual([
      "pets",
      "companion",
      "feature:pixel-form",
    ]);
    expect(aemeathGroups[1]?.items.map((i) => i.id)).toEqual([
      "appearance",
      "behavior",
      "reminders",
      "llm",
      "shortcuts",
    ]);
    expect(aemeathGroups[2]?.items.map((i) => i.id)).toEqual(["general", "about"]);
  });

  it("resolveSettingsRoute 正确映射旧版 window 路由、about 直达路由、专属分区回落与非法输入", () => {
    const aemeath = getPetProfile("aemeath");
    const hiyuki = getPetProfile("hiyuki");
    const hutao = getPetProfile("hutao");

    expect(resolveSettingsRoute("window", hutao)).toEqual({
      section: "appearance",
      focusGroup: "window",
    });
    expect(resolveSettingsRoute("about", hutao)).toEqual({
      section: "about",
    });
    expect(resolveStudioSettingsSection("about", hutao)).toBe("about");
    expect(resolveSettingsRoute("feature:pixel-form", aemeath)).toEqual({
      section: "feature:pixel-form",
    });
    expect(resolveSettingsRoute("feature:pixel-form", hutao)).toEqual({
      section: "behavior",
    });
    expect(resolveSettingsRoute("feature:frost-bell", hiyuki)).toEqual({
      section: "feature:frost-bell",
    });
    expect(resolveSettingsRoute("feature:frost-bell", aemeath)).toEqual({
      section: "behavior",
    });
    expect(resolveStudioSettingsSection("unknown", aemeath)).toBe("general");
    expect(resolveStudioSettingsSection(null, aemeath)).toBe("general");
    expect(resolveStudioSettingsSection("feature:unknown", aemeath)).toBe("general");
  });

  it("PetFeatureSettingItem 联合类型覆盖 bool/number/text/enum 四种控件契约", () => {
    const items: PetFeatureSettingItem[] = [
      { key: "enabled", label: "开关", description: "布尔", defaultValue: true },
      { key: "speed", label: "速度", description: "数值", kind: "number", min: 1, max: 10, step: 1, unit: "x" },
      { key: "note", label: "备注", description: "文本", kind: "text", maxChars: 64, placeholder: "输入" },
      {
        key: "mode",
        label: "模式",
        description: "枚举",
        kind: "enum",
        options: [{ value: "auto", label: "自动" }],
      },
    ];
    expect(items).toHaveLength(4);
  });
});
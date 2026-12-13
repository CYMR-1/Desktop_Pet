import { describe, expect, it } from "vitest";
import {
  PET_CATEGORIES,
  PET_LIST,
  getCategoryInitialLetter,
  getDockEdgeAnchor,
  getDockPhaseDurationMs,
  getDockSegmentAsset,
  getFormTransitionAsset,
  getPetProfile,
  getPetRenderAsset,
  getPixelDisplayReference,
  hasDockSegment,
  pickProactiveLine,
  resolveProactivePeriod,
  resolveRenderAsset,
  shouldFlipForDock,
  sortCategoriesByInitial,
} from "./petRegistry";
import type { PetCategory, PetDockPhase, PetState } from "./types";

/** 状态机当前使用的全部「每个角色都必须具备」的行为状态（新增状态时需同步此清单） */
const ALL_PET_STATES: PetState[] = [
  "idle",
  "walk",
  "drag",
  "happy",
  "sleep",
  "angry",
  "yawn",
  "stretch",
  "look",
  "pat",
  "dock",
];

/**
 * 角色专属彩蛋状态：这类状态**不是每个角色都有**，因此不要求全员具备，
 * 但一旦登记了贴图就必须同时登记台词，避免出现「只接了一半」的状态。
 */
const EXCLUSIVE_STATES: PetState[] = ["cool", "surprised", "snowman", "bell"];

describe("角色状态素材与台词覆盖", () => {
  it("每个角色的全部基础状态都显式登记了贴图与台词，不依赖静默回退", () => {
    const missing: string[] = [];

    for (const pet of PET_LIST) {
      for (const state of ALL_PET_STATES) {
        if (!pet.assets[state]) {
          missing.push(`${pet.id}.assets.${state}`);
        }
        const lines = pet.lines[state];
        if (!lines || lines.length === 0) {
          missing.push(`${pet.id}.lines.${state}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it("角色专属彩蛋状态只要登记了贴图，就必须同时登记台词", () => {
    const incomplete: string[] = [];

    for (const pet of PET_LIST) {
      for (const state of EXCLUSIVE_STATES) {
        const hasAsset = Boolean(pet.assets[state]);
        const lines = pet.lines[state];
        const hasLines = Boolean(lines && lines.length > 0);
        if (hasAsset !== hasLines) {
          incomplete.push(`${pet.id}.${state}`);
        }
      }
    }

    expect(incomplete).toEqual([]);
  });
});

describe("shouldFlipForDock", () => {
  it("按停靠侧与素材绘制边决定镜像，而非漫步方向", () => {
    // 素材贴着画布左边缘绘制：停左缘不镜像、停右缘镜像
    expect(shouldFlipForDock("left", "left", false)).toBe(false);
    expect(shouldFlipForDock("left", "left", true)).toBe(false);
    expect(shouldFlipForDock("right", "left", false)).toBe(true);
    expect(shouldFlipForDock("right", "left", true)).toBe(true);

    // 素材贴着画布右边缘绘制时同理反之
    expect(shouldFlipForDock("right", "right", false)).toBe(false);
    expect(shouldFlipForDock("left", "right", false)).toBe(true);
  });

  it("未声明绘制边或未记录停靠侧时沿用兜底判定", () => {
    expect(shouldFlipForDock("left", undefined, true)).toBe(true);
    expect(shouldFlipForDock("right", undefined, false)).toBe(false);
    expect(shouldFlipForDock(null, "left", true)).toBe(true);
  });
});

describe("贴边停靠分段素材", () => {
  const ALL_DOCK_PHASES: PetDockPhase[] = ["appear", "stay", "blink", "vanish"];
  const aemeath = getPetProfile("aemeath");
  const hutao = getPetProfile("hutao");

  it("爱弥斯四段停靠各自取用对应贴图，渲染时不影响其它状态", () => {
    expect(getDockSegmentAsset(aemeath, "appear").src).toContain("dock-appear.webp");
    expect(getDockSegmentAsset(aemeath, "stay").src).toContain("dock-stay.webp");
    expect(getDockSegmentAsset(aemeath, "blink").src).toContain("dock-blink.webp");
    expect(getDockSegmentAsset(aemeath, "vanish").src).toContain("dock-vanish.webp");

    // 非停靠状态一律走状态贴图，停靠阶段只是停靠态内部的子阶段
    for (const state of ["idle", "walk", "happy"] as PetState[]) {
      expect(getPetRenderAsset(aemeath, state, "vanish").src).toBe(aemeath.assets[state]?.src);
    }
    expect(getPetRenderAsset(aemeath, "dock", "blink").src).toContain("dock-blink.webp");
  });

  it("只登记一张停靠贴图的角色保持旧行为：各阶段都回退到 dock 素材且不参与分段时序", () => {
    for (const phase of ALL_DOCK_PHASES) {
      expect(getDockSegmentAsset(hutao, phase)).toBe(hutao.assets.dock);
      expect(hasDockSegment(hutao, phase)).toBe(false);
    }
    expect(getDockPhaseDurationMs(hutao, "vanish")).toBeGreaterThan(0);
  });

  it("单次片段时长取素材声明值，常驻段不参与计时", () => {
    expect(getDockPhaseDurationMs(aemeath, "appear")).toBe(1_980);
    expect(getDockPhaseDurationMs(aemeath, "blink")).toBe(561);
    expect(getDockPhaseDurationMs(aemeath, "vanish")).toBe(1_980);
    expect(getDockPhaseDurationMs(aemeath, "stay")).toBe(0);
  });

  it("停靠镜像方向取常驻段声明（四段共用同一张画布）", () => {
    expect(getDockEdgeAnchor(aemeath)).toBe("left");
    // 胡桃只登记了 assets.dock，未声明绘制边时沿用漫步方向兜底判定
    expect(getDockEdgeAnchor(hutao)).toBeUndefined();
  });
});

/** 像素形态的四个必备素材（过渡两段 + 待机 + 飞行） */
describe("像素形态素材", () => {
  const aemeath = getPetProfile("aemeath");
  const hutao = getPetProfile("hutao");

  it("爱弥斯登记了完整的像素形态素材，并声明显示标定", () => {
    expect(aemeath.supportsPixelForm).toBe(true);
    expect(aemeath.formAssets.toPixel?.singleShot).toBe(true);
    expect(aemeath.formAssets.toHuman?.singleShot).toBe(true);
    expect(aemeath.assets.pixelIdle?.src).toContain("pixel-idle.webp");
    expect(aemeath.assets.pixelFly?.src).toContain("pixel-fly.webm");

    const idleDisplay = aemeath.assets.pixelIdle?.display;
    const flyDisplay = aemeath.assets.pixelFly?.display;
    expect(idleDisplay?.canvas).toEqual([768, 880]);
    expect(flyDisplay?.canvas).toEqual([1024, 1024]);
    // 颈部锚点与本体高度都必须是合法比例
    for (const display of [idleDisplay, flyDisplay]) {
      expect(display).toBeDefined();
      expect(display!.bodyHeight).toBeGreaterThan(0);
      expect(display!.bodyHeight).toBeLessThanOrEqual(1);
      expect(display!.neck[0]).toBeGreaterThan(0);
      expect(display!.neck[0]).toBeLessThan(1);
      expect(display!.neck[1]).toBeGreaterThan(0);
      expect(display!.neck[1]).toBeLessThan(1);
    }
  });

  it("飞行素材声明了朝右朝向与本体包围盒（用于排除尾迹粒子）", () => {
    const fly = aemeath.assets.pixelFly;
    expect(fly?.facing).toBe("right");
    const bodyBox = fly?.bodyBox;
    expect(bodyBox).toHaveLength(4);
    expect(bodyBox![0]).toBeGreaterThan(0);
    expect(bodyBox![1]).toBeGreaterThan(0);
    expect(bodyBox![2]).toBeLessThanOrEqual(1);
    expect(bodyBox![3]).toBeLessThanOrEqual(1);
    // 本体盒必须明显小于整块画布，否则尾迹粒子仍会参与碰撞
    expect(bodyBox![2] - bodyBox![0]).toBeLessThan(1);
    expect(bodyBox![3] - bodyBox![1]).toBeLessThan(1);
  });

  it("未登记像素形态素材的角色不受影响", () => {
    expect(hutao.supportsPixelForm).toBe(false);
    expect(hutao.formAssets.toPixel).toBeUndefined();
    expect(hutao.assets.pixelIdle).toBeUndefined();
    expect(getFormTransitionAsset(hutao, "toPixel")).toBeNull();
  });

  it("渲染素材优先取形态过渡片段，其次才按状态 / 停靠阶段取", () => {
    expect(resolveRenderAsset(aemeath, "idle", "stay", "toPixel").src).toContain(
      "form-to-pixel.webm"
    );
    expect(resolveRenderAsset(aemeath, "pixelIdle", "stay", "toHuman").src).toContain(
      "form-to-human.webm"
    );
    expect(resolveRenderAsset(aemeath, "pixelIdle", "stay", "none").src).toContain(
      "pixel-idle.webp"
    );
    expect(resolveRenderAsset(aemeath, "dock", "blink", "none").src).toContain("dock-blink.webp");
    // 不支持像素形态的角色即使被要求渲染过渡，也回退到状态贴图
    expect(resolveRenderAsset(hutao, "idle", "stay", "toPixel").src).toBe(hutao.assets.idle.src);
  });

  it("像素形态下拖拽等非像素专属动作保持像素待机素材，不回退成人形", () => {
    const pixelDragAsset = resolveRenderAsset(aemeath, "drag", "stay", "none", "pixel");
    expect(pixelDragAsset.src).toContain("pixel-idle.webp");
    expect(pixelDragAsset.src).not.toContain("drag.webp");
    expect(pixelDragAsset.display).toBe(aemeath.assets.pixelIdle?.display);

    // 人形与默认参数仍按状态解析到人形拖拽素材
    expect(resolveRenderAsset(aemeath, "drag", "stay", "none", "human").src).toContain("drag.webp");
    expect(resolveRenderAsset(aemeath, "drag", "stay", "none").src).toContain("drag.webp");

    // 像素飞行与形态过渡不受保底逻辑覆盖
    expect(resolveRenderAsset(aemeath, "pixelFly", "stay", "none", "pixel").src).toContain(
      "pixel-fly.webm"
    );
    expect(resolveRenderAsset(aemeath, "pixelIdle", "stay", "toHuman", "pixel").src).toContain(
      "form-to-human.webm"
    );

    // 不支持像素形态的角色在误传 pixel 形态时安全回退到默认待机素材
    expect(resolveRenderAsset(hutao, "drag", "stay", "none", "pixel").src).toBe(
      hutao.assets.idle.src
    );
  });

  it("显示标定的参考素材是像素待机", () => {
    expect(getPixelDisplayReference(aemeath)).toBe(aemeath.assets.pixelIdle?.display);
    expect(getPixelDisplayReference(hutao)).toBeNull();
  });
});

describe("绯雪基础档案与资源配置", () => {
  const hiyuki = getPetProfile("hiyuki");

  it("归属鸣潮分类且具备完整 11 项基础状态、铃音祈福专属动作与时段主动台词", () => {
    expect(hiyuki.id).toBe("hiyuki");
    expect(hiyuki.name).toBe("绯雪");
    expect(hiyuki.categoryId).toBe("wuwa");
    expect(hiyuki.featureIds).toEqual(["frost-bell"]);
    expect(hiyuki.supportsPixelForm).toBe(false);

    for (const state of ALL_PET_STATES) {
      const expectedFile = state === "dock" ? "dock-stay.webp" : `${state}.webp`;
      expect(hiyuki.assets[state]?.src).toContain(`pets/hiyuki/${expectedFile}`);
      expect(hiyuki.lines[state]?.length ?? 0).toBeGreaterThan(0);
    }

    expect(hiyuki.assets.bell?.src).toContain("pets/hiyuki/bell.webp");
    expect(hiyuki.lines.bell?.length ?? 0).toBeGreaterThan(0);

    expect(hiyuki.proactiveLines.morning).toHaveLength(3);
    expect(hiyuki.proactiveLines.day).toHaveLength(3);
    expect(hiyuki.proactiveLines.night).toHaveLength(3);
  });

  it("四段贴边停靠各自取用对应贴图、时长与左缘锚定", () => {
    expect(getDockSegmentAsset(hiyuki, "appear").src).toContain("pets/hiyuki/dock-appear.webp");
    expect(getDockSegmentAsset(hiyuki, "stay").src).toContain("pets/hiyuki/dock-stay.webp");
    expect(getDockSegmentAsset(hiyuki, "blink").src).toContain("pets/hiyuki/dock-blink.webp");
    expect(getDockSegmentAsset(hiyuki, "vanish").src).toContain("pets/hiyuki/dock-vanish.webp");

    for (const phase of ["appear", "stay", "blink", "vanish"] as PetDockPhase[]) {
      expect(hasDockSegment(hiyuki, phase)).toBe(true);
    }

    expect(getDockPhaseDurationMs(hiyuki, "appear")).toBe(1_008);
    expect(getDockPhaseDurationMs(hiyuki, "stay")).toBe(0);
    expect(getDockPhaseDurationMs(hiyuki, "blink")).toBe(450);
    expect(getDockPhaseDurationMs(hiyuki, "vanish")).toBe(1_008);
    expect(getDockEdgeAnchor(hiyuki)).toBe("left");
    expect(getPetRenderAsset(hiyuki, "dock", "appear").src).toContain(
      "pets/hiyuki/dock-appear.webp"
    );
    expect(getPetRenderAsset(hiyuki, "dock", "blink").src).toContain("pets/hiyuki/dock-blink.webp");
  });
});

describe("resolveProactivePeriod", () => {
  it("按小时划分清晨问候 / 白天提醒 / 深夜劝睡", () => {
    expect(resolveProactivePeriod(5)).toBe("morning");
    expect(resolveProactivePeriod(10)).toBe("morning");
    expect(resolveProactivePeriod(11)).toBe("day");
    expect(resolveProactivePeriod(22)).toBe("day");
    expect(resolveProactivePeriod(23)).toBe("night");
    expect(resolveProactivePeriod(0)).toBe("night");
    expect(resolveProactivePeriod(4)).toBe("night");
  });
});

describe("pickProactiveLine", () => {
  const profile = getPetProfile("hutao");

  it("返回当前时间段的台词", () => {
    const result = pickProactiveLine(profile, new Date(2026, 10, 30, 9, 0, 0));
    expect(result.period).toBe("morning");
    expect(profile.proactiveLines.morning).toContain(result.text);
  });

  it("尽量避开上一轮已经说过的台词", () => {
    const previous = profile.proactiveLines.day[0];
    for (let index = 0; index < 20; index += 1) {
      const result = pickProactiveLine(
        profile,
        new Date(2026, 10, 30, 15, 0, 0),
        previous
      );
      expect(result.text).not.toBe(previous);
    }
  });
});

describe("getCategoryInitialLetter 与 sortCategoriesByInitial", () => {
  it("准确提取中英文与数字分类名称的首字母", () => {
    expect(getCategoryInitialLetter("崩坏：星穹铁道")).toBe("B");
    expect(getCategoryInitialLetter("绝区零")).toBe("J");
    expect(getCategoryInitialLetter("鸣潮")).toBe("M");
    expect(getCategoryInitialLetter("其他")).toBe("Q");
    expect(getCategoryInitialLetter("原神")).toBe("Y");
    expect(getCategoryInitialLetter("阿米娅")).toBe("A");
    expect(getCategoryInitialLetter("Arcaea")).toBe("A");
    expect(getCategoryInitialLetter("Blue Archive")).toBe("B");
    expect(getCategoryInitialLetter("007")).toBe("0");
    expect(getCategoryInitialLetter("  ")).toBe("");
  });

  it("按首字母正序/倒序排列内置分类且不修改原数组", () => {
    const beforeIds = PET_CATEGORIES.map((category) => category.id);
    const ascNames = sortCategoriesByInitial(PET_CATEGORIES, "asc").map(
      (category) => category.name
    );
    const descNames = sortCategoriesByInitial(PET_CATEGORIES, "desc").map(
      (category) => category.name
    );

    expect(ascNames).toEqual(["崩坏：星穹铁道", "绝区零", "鸣潮", "原神", "其他"]);
    expect(descNames).toEqual(["原神", "鸣潮", "绝区零", "崩坏：星穹铁道", "其他"]);
    expect(PET_CATEGORIES.map((category) => category.id)).toEqual(beforeIds);
  });

  it("支持中英文混合分类按首字母正序与倒序排列且「其他」始终置尾", () => {
    const mixed: PetCategory[] = [
      ...PET_CATEGORIES,
      { id: "ba", name: "Blue Archive", description: "", order: 10 },
      { id: "arc", name: "Arcaea", description: "", order: 11 },
      { id: "zz", name: "Zenless", description: "", order: 12 },
      { id: "ami", name: "阿米娅系列", description: "", order: 13 },
    ];

    const ascNames = sortCategoriesByInitial(mixed, "asc").map((category) => category.name);
    const descNames = sortCategoriesByInitial(mixed, "desc").map((category) => category.name);

    expect(ascNames).toEqual([
      "阿米娅系列",
      "Arcaea",
      "崩坏：星穹铁道",
      "Blue Archive",
      "绝区零",
      "鸣潮",
      "原神",
      "Zenless",
      "其他",
    ]);
    expect(descNames).toEqual([
      "Zenless",
      "原神",
      "鸣潮",
      "绝区零",
      "Blue Archive",
      "崩坏：星穹铁道",
      "Arcaea",
      "阿米娅系列",
      "其他",
    ]);
  });
});

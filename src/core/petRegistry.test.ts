import { describe, expect, it } from "vitest";
import {
  PET_LIST,
  getPetProfile,
  pickProactiveLine,
  resolveProactivePeriod,
  shouldFlipForDock,
} from "./petRegistry";
import type { PetState } from "./types";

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
const EXCLUSIVE_STATES: PetState[] = ["cool", "surprised", "snowman"];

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
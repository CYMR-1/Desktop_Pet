import { describe, expect, it } from "vitest";
import {
  calculateBondPoints,
  createEmptyPetCompanionStats,
  detectCompanionUpgrade,
  evaluateCompanionMilestones,
  getAllBonusLinesWithLockState,
  getCompanionBondProgress,
  getLocalDateKey,
  getUnlockedBonusLines,
} from "./companion";

describe("companion 陪伴档案亲密等级、里程碑与角色彩蛋台词", () => {
  it("亲密点数与 5 档等级阈值同源且进度百分比合法", () => {
    const empty = createEmptyPetCompanionStats();
    const lv1 = getCompanionBondProgress(empty);
    expect(lv1.level).toBe(1);
    expect(lv1.title).toBe("初识");
    expect(lv1.points).toBe(0);
    expect(lv1.nextLevelPoints).toBe(50);
    expect(lv1.progressPercent).toBe(0);
    expect(lv1.isMaxLevel).toBe(false);

    const sample = {
      ...empty,
      activeDates: ["2026-12-15", "2026-12-16"],
      interactionCount: 10,
      patCount: 5,
      chatTurns: 4,
      focusCompletedCount: 2,
      totalCompanionMinutes: 35,
    };
    // 2*15 + 10*2 + 5*4 + 4*6 + 2*10 + 3 = 117
    expect(calculateBondPoints(sample)).toBe(117);
    const lv2 = getCompanionBondProgress(sample);
    expect(lv2.level).toBe(2);
    expect(lv2.title).toBe("同行");
    expect(lv2.nextLevelPoints).toBe(180);

    const maxStats = { ...empty, activeDates: ["2026-12-16"], interactionCount: 500 };
    const lv5 = getCompanionBondProgress(maxStats);
    expect(lv5.level).toBe(5);
    expect(lv5.title).toBe("挚友");
    expect(lv5.isMaxLevel).toBe(true);
    expect(lv5.progressPercent).toBe(100);
  });

  it("成长里程碑正确评估 8 枚徽章解锁条件", () => {
    const stats = {
      ...createEmptyPetCompanionStats(),
      activeDates: ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"],
      patCount: 15,
      chatTurns: 20,
      focusCompletedCount: 10,
      totalCompanionMinutes: 120,
    };
    const milestones = evaluateCompanionMilestones(stats);
    expect(milestones).toHaveLength(8);
    expect(milestones.find((m) => m.id === "seven-days")?.unlocked).toBe(true);
    expect(milestones.find((m) => m.id === "thirty-days")?.unlocked).toBe(false);
    expect(milestones.find((m) => m.id === "pat-lover")?.unlocked).toBe(true);
    expect(milestones.find((m) => m.id === "chatty-pal")?.unlocked).toBe(true);
    expect(milestones.find((m) => m.id === "focus-keeper")?.unlocked).toBe(true);
    expect(milestones.find((m) => m.id === "hour-companion")?.unlocked).toBe(true);
  });

  it("四位内置角色均配置完整 Lv.2–Lv.5 解锁台词且支持按池过滤", () => {
    for (const petId of ["hutao", "odette", "aemeath", "hiyuki"] as const) {
      expect(getUnlockedBonusLines(petId, 1)).toEqual([]);
      expect(getUnlockedBonusLines(petId, 2)).toHaveLength(2);
      expect(getUnlockedBonusLines(petId, 3)).toHaveLength(4);
      expect(getUnlockedBonusLines(petId, 4)).toHaveLength(6);
      expect(getUnlockedBonusLines(petId, 5)).toHaveLength(8);
      expect(getUnlockedBonusLines(petId, 5, "pat")).toHaveLength(2);
      expect(getAllBonusLinesWithLockState(petId, 3).filter((e) => e.unlocked)).toHaveLength(4);
    }
  });

  it("detectCompanionUpgrade 精准识别升级与新里程碑并过滤基线首日提示", () => {
    const empty = createEmptyPetCompanionStats();
    const touched = { ...empty, activeDates: ["2026-12-16"] };
    // first-meet 不弹打扰提示
    expect(detectCompanionUpgrade("胡桃", empty, touched)).toBeNull();

    const beforeLv2 = { ...touched, interactionCount: 17 }; // 15 + 34 = 49 (Lv.1)
    const afterLv2 = { ...touched, interactionCount: 18 }; // 15 + 36 = 51 (Lv.2)
    const upgrade = detectCompanionUpgrade("胡桃", beforeLv2, afterLv2);
    expect(upgrade?.leveledUp).toBe(true);
    expect(upgrade?.nextLevel).toBe(2);
    expect(upgrade?.nextTitle).toBe("同行");
    expect(upgrade?.celebrationLine).toContain("Lv.2 同行");

    const beforePat = { ...touched, patCount: 14 };
    const afterPat = { ...touched, patCount: 15 };
    const milestoneNotice = detectCompanionUpgrade("绯雪", beforePat, afterPat);
    expect(milestoneNotice?.leveledUp).toBe(false);
    expect(milestoneNotice?.newlyUnlockedMilestones.map((m) => m.id)).toEqual(["pat-lover"]);
  });

  it("getLocalDateKey 输出 YYYY-MM-DD 本地日历格式", () => {
    const sample = new Date(2026, 11, 5, 22, 30, 0);
    expect(getLocalDateKey(sample)).toBe("2026-12-05");
  });
});

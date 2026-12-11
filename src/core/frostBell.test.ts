import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FROST_BELL_TALISMANS,
  formatCountdownClock,
  formatLocalDateKey,
  formatTalismanBubbleText,
  loadDailyTalismanRecord,
  normalizeFrostBellCategory,
  pickFrostBellTalisman,
  saveDailyTalismanRecord,
} from "./frostBell";

describe("frostBell 绯雪铃音祈福纯函数", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("护符签文库覆盖 4 大类别共 20 签且编号唯一", () => {
    expect(FROST_BELL_TALISMANS).toHaveLength(20);
    const ids = new Set(FROST_BELL_TALISMANS.map((item) => item.id));
    expect(ids.size).toBe(20);

    for (const category of ["study", "work", "inspiration", "rest"] as const) {
      const items = FROST_BELL_TALISMANS.filter((item) => item.category === category);
      expect(items).toHaveLength(5);
    }
  });

  it("pickFrostBellTalisman 按侧重过滤并避开上一张签文", () => {
    const studyOnly = pickFrostBellTalisman("study", "study-01", () => 0);
    expect(studyOnly.category).toBe("study");
    expect(studyOnly.id).not.toBe("study-01");

    const restOnly = pickFrostBellTalisman("rest", null, () => 0.99);
    expect(restOnly.category).toBe("rest");
  });

  it("类别归一化、倒计时与日期格式化稳定处理边界值", () => {
    expect(normalizeFrostBellCategory("work")).toBe("work");
    expect(normalizeFrostBellCategory("unknown")).toBe("all");
    expect(normalizeFrostBellCategory(null)).toBe("all");

    expect(formatCountdownClock(0)).toBe("00:00");
    expect(formatCountdownClock(1505)).toBe("25:05");
    expect(formatCountdownClock(-5)).toBe("00:00");
    expect(formatCountdownClock(Number.NaN)).toBe("00:00");

    expect(formatLocalDateKey(new Date(2026, 11, 3))).toBe("2026-12-03");
    const sample = FROST_BELL_TALISMANS[0];
    expect(formatTalismanBubbleText(sample, false)).toContain(sample.title);
    expect(formatTalismanBubbleText(sample, true)).toContain("凝霜守望已完成");
  });

  it("每日护符缓存按角色隔离并在跨日后自动失效", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
      },
    });

    const day1 = new Date(2026, 11, 11, 10, 0, 0);
    const day2 = new Date(2026, 11, 12, 9, 0, 0);
    const talisman = FROST_BELL_TALISMANS[0];

    const record = {
      dateKey: formatLocalDateKey(day1),
      talisman,
      drawnAt: day1.getTime(),
      drawCount: 2,
    };

    saveDailyTalismanRecord("hiyuki", record);
    expect(loadDailyTalismanRecord("hiyuki", day1)).toEqual(record);
    expect(loadDailyTalismanRecord("aemeath", day1)).toBeNull();
    // 跨日后旧日期记录应自动视作过期
    expect(loadDailyTalismanRecord("hiyuki", day2)).toBeNull();
  });
});

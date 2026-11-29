import { describe, expect, it } from "vitest";
import { getPetProfile, pickProactiveLine, resolveProactivePeriod } from "./petRegistry";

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
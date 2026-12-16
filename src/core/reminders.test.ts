import { describe, expect, it } from "vitest";
import {
  computeNextHourlyChimeDelayMs,
  formatCountdownCapsule,
  getReminderBubbleLine,
  getReminderTitle,
  isWithinQuietHours,
  shouldDeferReminder,
} from "./reminders";

describe("reminders 提醒与倒计时纯逻辑", () => {
  it("isWithinQuietHours 正确处理跨午夜区间与同日起止", () => {
    // 跨午夜 23:00 → 08:00
    expect(isWithinQuietHours(23, true, 23, 8)).toBe(true);
    expect(isWithinQuietHours(0, true, 23, 8)).toBe(true);
    expect(isWithinQuietHours(7, true, 23, 8)).toBe(true);
    expect(isWithinQuietHours(8, true, 23, 8)).toBe(false);
    expect(isWithinQuietHours(15, true, 23, 8)).toBe(false);

    // 日间区间 12:00 → 14:00
    expect(isWithinQuietHours(12, true, 12, 14)).toBe(true);
    expect(isWithinQuietHours(13, true, 12, 14)).toBe(true);
    expect(isWithinQuietHours(14, true, 12, 14)).toBe(false);

    // 关闭或起止相等
    expect(isWithinQuietHours(23, false, 23, 8)).toBe(false);
    expect(isWithinQuietHours(23, true, 23, 23)).toBe(false);
  });

  it("shouldDeferReminder 在全屏游戏、气泡聊天、静心勿扰、拖拽或隐藏时返回 true", () => {
    const clear = {
      gameCompatActive: false,
      bubbleChatOpen: false,
      frostQuietActive: false,
      dragging: false,
      hidden: false,
    };
    expect(shouldDeferReminder(clear)).toBe(false);
    expect(shouldDeferReminder({ ...clear, gameCompatActive: true })).toBe(true);
    expect(shouldDeferReminder({ ...clear, bubbleChatOpen: true })).toBe(true);
    expect(shouldDeferReminder({ ...clear, frostQuietActive: true })).toBe(true);
    expect(shouldDeferReminder({ ...clear, dragging: true })).toBe(true);
    expect(shouldDeferReminder({ ...clear, hidden: true })).toBe(true);
  });

  it("formatCountdownCapsule 与 computeNextHourlyChimeDelayMs 格式与计算准确", () => {
    expect(formatCountdownCapsule(0)).toBe("00:00");
    expect(formatCountdownCapsule(65)).toBe("01:05");
    expect(formatCountdownCapsule(1500)).toBe("25:00");
    expect(formatCountdownCapsule(3661)).toBe("1:01:01");

    const sample = new Date(2026, 11, 16, 14, 45, 30, 0).getTime();
    expect(computeNextHourlyChimeDelayMs(sample)).toBe((14 * 60 + 30) * 1000);
  });

  it("四位角色均拥有专属提醒口吻与自定义备注拼接", () => {
    expect(getReminderTitle("countdown", "去热汤")).toBe("倒计时 · 去热汤");
    expect(getReminderTitle("countdown", "   ")).toBe("桌面倒计时");

    for (const petId of ["hutao", "odette", "aemeath", "hiyuki"] as const) {
      expect(getReminderBubbleLine(petId, "water")).toBeTruthy();
      expect(getReminderBubbleLine(petId, "eyeRest")).toBeTruthy();
      expect(getReminderBubbleLine(petId, "hourly", { hour: 10 })).toContain("10:00");
      expect(
        getReminderBubbleLine(petId, "countdown", { note: "开会" })
      ).toContain("开会");
    }
  });
});

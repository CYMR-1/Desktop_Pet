import { describe, expect, it } from "vitest";
import {
  MIN_PROACTIVE_MESSAGE_DURATION_MS,
  proactiveMessageDurationMs,
  shouldSpeakProactively,
  type ProactiveSpeechContext,
} from "./proactive";

const BASE_CONTEXT: ProactiveSpeechContext = {
  now: 100_000,
  lastInteractionAt: 0,
  intervalSeconds: 60,
  hidden: false,
  dragging: false,
  menuOpen: false,
  chatOpen: false,
};

describe("shouldSpeakProactively", () => {
  it("达到空闲阈值且无打扰场景时触发", () => {
    expect(shouldSpeakProactively(BASE_CONTEXT)).toBe(true);
  });

  it("未达到空闲阈值不触发", () => {
    expect(
      shouldSpeakProactively({ ...BASE_CONTEXT, lastInteractionAt: 60_000 })
    ).toBe(false);
  });

  it("关闭（0 秒）不触发", () => {
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, intervalSeconds: 0 })).toBe(false);
  });

  it("NaN 阈值或时间戳不会导致每轮都触发", () => {
    expect(
      shouldSpeakProactively({ ...BASE_CONTEXT, intervalSeconds: Number.NaN })
    ).toBe(false);
    expect(
      shouldSpeakProactively({ ...BASE_CONTEXT, lastInteractionAt: Number.NaN })
    ).toBe(false);
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, now: Number.NaN })).toBe(false);
  });

  it("窗口隐藏、拖拽、菜单或气泡聊天期间不打扰", () => {
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, hidden: true })).toBe(false);
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, dragging: true })).toBe(false);
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, menuOpen: true })).toBe(false);
    expect(shouldSpeakProactively({ ...BASE_CONTEXT, chatOpen: true })).toBe(false);
  });
});

describe("proactiveMessageDurationMs", () => {
  it("至少保留 5 秒，非法输入同样回退", () => {
    expect(proactiveMessageDurationMs(2)).toBe(MIN_PROACTIVE_MESSAGE_DURATION_MS);
    expect(proactiveMessageDurationMs(Number.NaN)).toBe(MIN_PROACTIVE_MESSAGE_DURATION_MS);
  });

  it("更长的气泡时长被沿用", () => {
    expect(proactiveMessageDurationMs(8)).toBe(8000);
  });
});
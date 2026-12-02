import { describe, expect, it, vi } from "vitest";

import type { ChatMessage, ChatRequestMessage, ScreenCaptureResult } from "./types";

// 「查看屏幕」的默认依赖会走 Tauri invoke，单测必须替换掉，只验证采集/复用决策本身
vi.mock("./windowController", () => ({
  capturePetScreen: vi.fn(async () => {
    throw new Error("单测不应调用真实截屏");
  }),
  getPetDisplayId: vi.fn(async () => null),
}));

import { SCREEN_VIEW_REVOKED_NOTICE, attachScreenFrameForLatestUserMessage } from "./screenViewRelay";
import { type ScreenFrameCache, SCREEN_CAPTURE_REUSE_MS } from "./screenView";

/** 构造一条用户消息 */
function userMessage(content: string, id = "u-1"): ChatMessage {
  return { id, role: "user", content, createdAt: 1_700_000_000_000 };
}

/** 构造一次合成采集结果 */
function captureResult(displayId: string, marker: string): ScreenCaptureResult {
  return {
    displayId,
    displayName: displayId,
    imageBase64: `b64-${marker}`,
    width: 1920,
    height: 1080,
    capturedAt: Date.now(),
  };
}

/** 构造缓存画面 */
function cacheFor(
  displayId: string,
  marker: string,
  capturedAt = Date.now(),
  petId?: string
): ScreenFrameCache {
  return {
    ...(petId !== undefined ? { petId } : {}),
    displayId,
    imageBase64: `b64-${marker}`,
    width: 1920,
    height: 1080,
    capturedAt,
  };
}

/** 组装一次调用的公共参数 */
function buildOptions(params: {
  petId?: string;
  text: string;
  cache?: ScreenFrameCache | null;
  capture: () => Promise<ScreenCaptureResult>;
  queryDisplayId?: () => Promise<string | null>;
  enabled?: boolean;
  isScreenViewEnabled?: () => boolean;
}) {
  const history = [userMessage(params.text)];
  const requestMessages: ChatRequestMessage[] = [
    { role: "user", content: params.text },
  ];
  const setFrameCache = vi.fn();
  return {
    history,
    requestMessages,
    setFrameCache,
    options: {
      ...(params.petId !== undefined ? { petId: params.petId } : {}),
      history,
      requestMessages,
      screenViewEnabled: params.enabled ?? true,
      frameCache: params.cache ?? null,
      setFrameCache,
      isScreenViewEnabled: params.isScreenViewEnabled,
      deps: {
        capture: params.capture,
        queryDisplayId: params.queryDisplayId,
      },
    },
  };
}

describe("attachScreenFrameForLatestUserMessage 采集与复用", () => {
  it("同一显示器内的新鲜缓存直接复用，不再调用截屏", async () => {
    const capture = vi.fn(async () => captureResult("A", "new"));
    const queryDisplayId = vi.fn(async () => "A");
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "cached"),
      capture,
      queryDisplayId,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.usedCache).toBe(true);
    expect(capture).not.toHaveBeenCalled();
    expect(built.setFrameCache).not.toHaveBeenCalled();
    // 注入的必须是缓存画面本身，而不是重新采集的内容
    expect(built.requestMessages[0].images?.[0].dataBase64).toBe("b64-cached");
  });

  it("宠物换屏后必须重新采集，不得注入另一块屏幕的缓存", async () => {
    const capture = vi.fn(async () => captureResult("B", "screen-b"));
    const queryDisplayId = vi.fn(async () => "B");
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "screen-a"),
      capture,
      queryDisplayId,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(queryDisplayId).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(outcome.usedCache).toBe(false);
    expect(built.requestMessages[0].images?.[0].dataBase64).toBe("b64-screen-b");
    expect(built.setFrameCache).toHaveBeenCalledWith(
      expect.objectContaining({ displayId: "B" })
    );
  });

  it("无法确认当前显示器时不得盲用缓存", async () => {
    const capture = vi.fn(async () => captureResult("A", "fresh"));
    const queryDisplayId = vi.fn(async () => null);
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "cached"),
      capture,
      queryDisplayId,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.usedCache).toBe(false);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(built.requestMessages[0].images?.[0].dataBase64).toBe("b64-fresh");
  });

  it("超过复用时限的缓存必须重新采集", async () => {
    const capture = vi.fn(async () => captureResult("A", "fresh"));
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "cached", Date.now() - SCREEN_CAPTURE_REUSE_MS - 1),
      capture,
      queryDisplayId: vi.fn(async () => "A"),
    });

    await attachScreenFrameForLatestUserMessage(built.options);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("时钟回拨导致缓存年龄小于 0 时判过期并重新采集", async () => {
    const capture = vi.fn(async () => captureResult("A", "re-captured"));
    const queryDisplayId = vi.fn(async () => "A");
    const built = buildOptions({
      petId: "aemeath",
      text: "帮我看看我的屏幕",
      // 模拟系统时间回调：缓存时间戳落在当前时间之后
      cache: cacheFor("A", "future-cached", Date.now() + 60_000, "aemeath"),
      capture,
      queryDisplayId,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.usedCache).toBe(false);
    expect(queryDisplayId).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(built.requestMessages[0].images?.[0].dataBase64).toBe("b64-re-captured");
  });

  it("切角后不得复用上一个角色的缓存画面（petId + displayId 双重隔离）", async () => {
    const capture = vi.fn(async () => captureResult("A", "hutao-fresh"));
    const queryDisplayId = vi.fn(async () => "A");
    const built = buildOptions({
      petId: "hutao",
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "aemeath-cached", Date.now(), "aemeath"),
      capture,
      queryDisplayId,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.usedCache).toBe(false);
    expect(queryDisplayId).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(built.requestMessages[0].images?.[0].dataBase64).toBe("b64-hutao-fresh");
    expect(built.setFrameCache).toHaveBeenCalledWith(
      expect.objectContaining({ petId: "hutao", displayId: "A" })
    );
  });

  it("queryDisplayId 异步返回期间关闭开关时，进入 capture 前直接作废不截屏", async () => {
    let enabled = true;
    const capture = vi.fn(async () => captureResult("A", "should-not-capture"));
    const built = buildOptions({
      petId: "aemeath",
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "cached", Date.now(), "aemeath"),
      capture,
      queryDisplayId: async () => {
        // 换屏触发需要重采，且同时关闭查看屏幕开关
        enabled = false;
        return "B";
      },
      isScreenViewEnabled: () => enabled,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.revoked).toBe(true);
    expect(capture).not.toHaveBeenCalled();
    expect(built.setFrameCache).toHaveBeenCalledWith(null);
  });
});

describe("attachScreenFrameForLatestUserMessage 授权与竞态", () => {
  it("否定指令与分析粘贴内容不得触发采集，也不得注入附件", async () => {
    for (const text of ["不要查看我的屏幕", "帮我分析下面粘贴的代码"]) {
      const capture = vi.fn(async () => captureResult("A", "secret"));
      const built = buildOptions({
        text,
        capture,
        queryDisplayId: vi.fn(async () => "A"),
      });

      const outcome = await attachScreenFrameForLatestUserMessage(built.options);

      expect(outcome.requested).toBe(false);
      expect(outcome.injectedIndex).toBe(-1);
      // 验收点：既没有采集调用，也没有请求附件
      expect(capture).not.toHaveBeenCalled();
      expect(built.requestMessages[0].images).toBeUndefined();
      expect(built.setFrameCache).not.toHaveBeenCalled();
    }
  });

  it("功能关闭时任何消息都不触发采集", async () => {
    const capture = vi.fn(async () => captureResult("A", "secret"));
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      enabled: false,
      capture,
      queryDisplayId: vi.fn(async () => "A"),
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.requested).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(built.requestMessages[0].images).toBeUndefined();
  });

  it("采集期间关闭功能时本轮画面作废，不注入也不写缓存", async () => {
    let enabled = true;
    const capture = vi.fn(async () => {
      // 模拟截屏进行中用户在设置里关掉了该能力
      enabled = false;
      return captureResult("A", "captured-before-disable");
    });
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      capture,
      queryDisplayId: vi.fn(async () => "A"),
      isScreenViewEnabled: () => enabled,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.revoked).toBe(true);
    expect(outcome.error).toBe(SCREEN_VIEW_REVOKED_NOTICE);
    expect(outcome.injectedIndex).toBe(-1);
    expect(built.requestMessages[0].images).toBeUndefined();
    expect(built.setFrameCache).toHaveBeenCalledWith(null);
  });

  it("复用缓存之后才关闭功能同样作废画面", async () => {
    let enabled = true;
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      cache: cacheFor("A", "cached"),
      capture: vi.fn(async () => captureResult("A", "unused")),
      queryDisplayId: async () => {
        // 显示器查询期间用户关闭了功能
        enabled = false;
        return "A";
      },
      isScreenViewEnabled: () => enabled,
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.revoked).toBe(true);
    expect(built.requestMessages[0].images).toBeUndefined();
    expect(built.setFrameCache).toHaveBeenCalledWith(null);
  });

  it("待注入的消息与识别的用户消息不一致时不注入画面", async () => {
    const capture = vi.fn(async () => captureResult("A", "secret"));
    const history = [userMessage("帮我看看我的屏幕")];
    const requestMessages: ChatRequestMessage[] = [
      { role: "user", content: "另一条历史消息" },
      { role: "assistant", content: "好的" },
    ];

    const outcome = await attachScreenFrameForLatestUserMessage({
      history,
      requestMessages,
      screenViewEnabled: true,
      frameCache: null,
      setFrameCache: vi.fn(),
      deps: { capture, queryDisplayId: vi.fn(async () => "A") },
    });

    expect(outcome.injectedIndex).toBe(-1);
    expect(capture).not.toHaveBeenCalled();
    expect(requestMessages.every((message) => message.images === undefined)).toBe(true);
  });

  it("采集失败只回传可读原因，不注入附件", async () => {
    const built = buildOptions({
      text: "帮我看看我的屏幕",
      capture: async () => {
        throw new Error("截取屏幕画面失败：位块传输失败");
      },
      queryDisplayId: vi.fn(async () => "A"),
    });

    const outcome = await attachScreenFrameForLatestUserMessage(built.options);

    expect(outcome.error).toContain("截取屏幕画面失败");
    expect(outcome.injectedIndex).toBe(-1);
    expect(built.requestMessages[0].images).toBeUndefined();
  });
});
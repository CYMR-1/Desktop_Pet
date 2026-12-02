import { describe, expect, it } from "vitest";

import {
  EMPTY_BUBBLE_MIRROR,
  reduceBubbleMirror,
  type BubbleMirrorEvent,
  type BubbleMirrorState,
} from "./bubbleMirror";

/** 构造一条镜像事件 */
function event(partial: Partial<BubbleMirrorEvent> & { requestId: string }): BubbleMirrorEvent {
  return { delta: "", done: false, error: null, ...partial };
}

/** 按顺序应用一串事件 */
function applyAll(
  events: BubbleMirrorEvent[],
  initial: BubbleMirrorState = EMPTY_BUBBLE_MIRROR
): BubbleMirrorState {
  return events.reduce((state, item) => reduceBubbleMirror(state, item), initial);
}

describe("reduceBubbleMirror 流式镜像收尾", () => {
  it("正常流：增量累加并在 done 时结束流式态", () => {
    const state = applyAll([
      event({ requestId: "r1", delta: "你" }),
      event({ requestId: "r1", delta: "好" }),
      event({ requestId: "r1", delta: "呀", done: true }),
    ]);
    expect(state.text).toBe("你好呀");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toBeNull();
  });

  it("先收到增量再断流：必须结束流式态并保留已收到文本", () => {
    const state = applyAll([
      event({ requestId: "r1", delta: "半截" }),
      event({ requestId: "r1", done: true, error: "读取流式响应失败: connection reset" }),
    ]);
    expect(state.text).toBe("半截");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toContain("读取流式响应失败");
  });

  it("解析失败与总超时同样能结束状态", () => {
    for (const message of ["模型流式输出异常：invalid json", "本次对话请求总耗时超过 180 秒，已自动中断"]) {
      const state = applyAll([
        event({ requestId: "r2", delta: "部分内容" }),
        event({ requestId: "r2", done: true, error: message }),
      ]);
      expect(state.streaming).toBe(false);
      expect(state.active).toBe(false);
      expect(state.error).toBe(message);
    }
  });

  it("用户取消：无错误、仅 done，也要解除镜像态", () => {
    const state = applyAll([
      event({ requestId: "r3", delta: "说到一半" }),
      event({ requestId: "r3", done: true }),
    ]);
    expect(state.text).toBe("说到一半");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
  });

  it("新一轮请求清空上一轮内容与错误", () => {
    const state = applyAll([
      event({ requestId: "r4", delta: "旧内容" }),
      event({ requestId: "r4", done: true, error: "旧错误" }),
      event({ requestId: "r5", delta: "新内容" }),
    ]);
    expect(state.requestId).toBe("r5");
    expect(state.text).toBe("新内容");
    expect(state.error).toBeNull();
    expect(state.streaming).toBe(true);
    expect(state.active).toBe(true);
  });

  it("本窗口自己有气泡请求时忽略镜像，不污染本地状态", () => {
    const local = { ...EMPTY_BUBBLE_MIRROR, requestId: "local", text: "本地内容", streaming: true };
    const next = reduceBubbleMirror(local, event({ requestId: "remote", delta: "别处" }), true);
    expect(next).toBe(local);
  });

  it("空增量但未结束时不改动展示状态", () => {
    const state = applyAll([
      event({ requestId: "r6", delta: "内容" }),
      event({ requestId: "r6" }),
    ]);
    expect(state.text).toBe("内容");
    expect(state.streaming).toBe(true);
    expect(state.active).toBe(true);
  });

  it("乱序 done：新流进行中收到旧流迟到的 done（含带 error），不得清空新流回复", () => {
    const state = applyAll([
      event({ requestId: "old-req", delta: "旧流半截" }),
      event({ requestId: "new-req", delta: "新流第一段" }),
      event({ requestId: "old-req", done: true }),
      event({ requestId: "old-req", done: true, error: "旧流超时中断" }),
    ]);
    expect(state.requestId).toBe("new-req");
    expect(state.text).toBe("新流第一段");
    expect(state.streaming).toBe(true);
    expect(state.active).toBe(true);
    expect(state.error).toBeNull();
  });

  it("新流已完成后才到达的旧流纯 done，不得抹掉新流已完成的文本", () => {
    const state = applyAll([
      event({ requestId: "old-req", delta: "旧内容" }),
      event({ requestId: "new-req", delta: "新回复", done: true }),
      event({ requestId: "old-req", done: true }),
    ]);
    expect(state.requestId).toBe("new-req");
    expect(state.text).toBe("新回复");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
  });
});
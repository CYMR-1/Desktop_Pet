import { describe, expect, it } from "vitest";

import {
  EMPTY_BUBBLE_MIRROR,
  clearBubbleMirror,
  reduceBubbleMirror,
  resolveBubbleHistorySyncAction,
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

  it("第二轮在首字前直接报错时必须切换到新请求并展示错误", () => {
    const state = applyAll([
      event({ requestId: "r1", delta: "第一轮回复", done: true }),
      event({ requestId: "r2", delta: "", done: true, error: "接口鉴权失败（HTTP 401）" }),
    ]);
    expect(state.requestId).toBe("r2");
    expect(state.text).toBe("");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toBe("接口鉴权失败（HTTP 401）");
  });

  it("连续多轮首字前报错及后续恢复正常流时，错误正确切换与清零", () => {
    const state = applyAll([
      event({ requestId: "r1", delta: "上一轮完成", done: true }),
      event({ requestId: "r2", delta: "", done: true, error: "接口超时" }),
      event({ requestId: "r3", delta: "", done: true, error: "余额不足" }),
      event({ requestId: "r4", delta: "恢复正常", done: true }),
    ]);
    expect(state.requestId).toBe("r4");
    expect(state.text).toBe("恢复正常");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toBeNull();
  });

  it("已被取代的旧流在新流完成后才迟到发送带 error 的 done，仍必须拦截不得覆盖新回复", () => {
    const state = applyAll([
      event({ requestId: "old-req", delta: "旧流文本" }),
      event({ requestId: "new-req", delta: "新流完整回复", done: true }),
      event({ requestId: "old-req", delta: "", done: true, error: "旧流超时中断" }),
    ]);
    expect(state.requestId).toBe("new-req");
    expect(state.text).toBe("新流完整回复");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toBeNull();
  });

  it("上一轮完成后，新请求在首字前无错取消（纯 done）不得抹掉上一轮回复", () => {
    const state = applyAll([
      event({ requestId: "r1", delta: "上一轮完整回复", done: true }),
      event({ requestId: "r2", delta: "", done: true, error: null }),
    ]);
    expect(state.requestId).toBe("r1");
    expect(state.text).toBe("上一轮完整回复");
    expect(state.streaming).toBe(false);
    expect(state.active).toBe(false);
    expect(state.error).toBeNull();
  });

  it("clearBubbleMirror 后拦截被清空请求的迟到尾包，同时放行后续全新请求", () => {
    const mid = applyAll([event({ requestId: "cleared-req", delta: "被清空前内容" })]);
    const cleared = clearBubbleMirror(mid);
    expect(cleared.requestId).toBeNull();
    expect(cleared.text).toBe("");
    expect(cleared.streaming).toBe(false);
    expect(cleared.active).toBe(false);

    // 被清空请求的迟到增量与错误尾包均应被拦截
    const afterLateDelta = reduceBubbleMirror(
      cleared,
      event({ requestId: "cleared-req", delta: "迟到增量" })
    );
    expect(afterLateDelta).toBe(cleared);
    const afterLateErr = reduceBubbleMirror(
      cleared,
      event({ requestId: "cleared-req", done: true, error: "迟到错误" })
    );
    expect(afterLateErr).toBe(cleared);

    // 全新请求的增量与首字前报错均正常响应
    const freshErr = reduceBubbleMirror(
      cleared,
      event({ requestId: "fresh-err", done: true, error: "新请求报错" })
    );
    expect(freshErr.requestId).toBe("fresh-err");
    expect(freshErr.error).toBe("新请求报错");

    const freshStream = reduceBubbleMirror(
      freshErr,
      event({ requestId: "fresh-ok", delta: "新会话回复", done: true })
    );
    expect(freshStream.requestId).toBe("fresh-ok");
    expect(freshStream.text).toBe("新会话回复");
    expect(freshStream.error).toBeNull();
  });
});

describe("resolveBubbleHistorySyncAction 历史同步裁决", () => {
  const baseInput = {
    eventPetId: "aemeath",
    currentPetId: "aemeath",
    eventRevision: 5,
    prevRevision: 4,
    eventClearGen: 1,
    prevClearGen: 1,
    hasActiveLocalRequestForPet: false,
    mirrorStreamActive: false,
  };

  it("拦截清空代次回退与同代次修订号回退的乱序事件", () => {
    expect(
      resolveBubbleHistorySyncAction({ ...baseInput, eventClearGen: 0, prevClearGen: 1 })
    ).toBe("ignore_stale");
    expect(
      resolveBubbleHistorySyncAction({ ...baseInput, eventRevision: 3, prevRevision: 4 })
    ).toBe("ignore_stale");
  });

  it("非当前角色仅更新同步游标，不刷新气泡展示", () => {
    expect(
      resolveBubbleHistorySyncAction({ ...baseInput, eventPetId: "feixue" })
    ).toBe("cursor_only");
  });

  it("同代次下本地请求或镜像正在进行时跳过覆盖，空闲时直接应用", () => {
    expect(
      resolveBubbleHistorySyncAction({ ...baseInput, hasActiveLocalRequestForPet: true })
    ).toBe("skip_busy");
    expect(
      resolveBubbleHistorySyncAction({ ...baseInput, mirrorStreamActive: true })
    ).toBe("skip_busy");
    expect(resolveBubbleHistorySyncAction(baseInput)).toBe("apply");
  });

  it("清空代次递增时，即使本地请求或镜像正在进行也必须返回 clear_and_apply", () => {
    expect(
      resolveBubbleHistorySyncAction({
        ...baseInput,
        eventClearGen: 2,
        prevClearGen: 1,
        hasActiveLocalRequestForPet: true,
        mirrorStreamActive: true,
      })
    ).toBe("clear_and_apply");
  });
});
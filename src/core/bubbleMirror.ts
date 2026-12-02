/**
 * 桌面气泡的「独立对话窗口流式镜像」状态机
 *
 * 独立对话窗口发起对话时，后端会把同一轮增量镜像到主窗口（`pet:chat-bubble-stream`），
 * 让桌面气泡与对话窗口显示同一份内容。镜像必须能按请求 ID 结束：
 * 流正常结束、断流、解析失败、总超时与用户取消都要把气泡从「正在生成」复位。
 * 这里把状态转移抽成纯函数，便于对各类中途失败做回归测试。
 */

/** 一次镜像事件（与后端 `ChatBubbleStreamEvent` 对齐） */
export interface BubbleMirrorEvent {
  requestId: string;
  delta: string;
  done: boolean;
  error: string | null;
}

/** 气泡镜像状态 */
export interface BubbleMirrorState {
  /** 当前正在镜像的请求 ID（未镜像时为 null） */
  requestId: string | null;
  /** 已累积的实时文本 */
  text: string;
  /** 气泡是否仍应显示「正在生成」 */
  streaming: boolean;
  /** 是否处于镜像进行中（期间历史落盘广播不得覆盖实时文本） */
  active: boolean;
  /** 本轮错误提示（成功结束时为 null） */
  error: string | null;
}

/** 初始（空闲）镜像状态 */
export const EMPTY_BUBBLE_MIRROR: BubbleMirrorState = {
  requestId: null,
  text: "",
  streaming: false,
  active: false,
  error: null,
};

/**
 * 应用一次镜像事件
 *
 * @param state      当前状态
 * @param event      本次事件
 * @param suppressed 本窗口自己正有气泡请求在跑：此时以本地为准，忽略镜像
 */
export function reduceBubbleMirror(
  state: BubbleMirrorState,
  event: BubbleMirrorEvent,
  suppressed = false
): BubbleMirrorState {
  if (suppressed) {
    return state;
  }

  // 旧流迟到的结束/报错包（无新增 delta 但带 done）若与当前状态所属请求不同，直接忽略，
  // 防止旧流把新流正在生成或刚刚完成的回复清空。
  if (
    event.done &&
    !event.delta &&
    state.requestId !== null &&
    state.requestId !== event.requestId
  ) {
    return state;
  }

  // 新一轮请求（requestId 变化）从空白开始，避免上一轮内容残留
  const base: BubbleMirrorState =
    state.requestId === event.requestId
      ? state
      : { ...EMPTY_BUBBLE_MIRROR, requestId: event.requestId };

  // 失败（断流、解析失败、总超时、取消）：保留已收到的文本，但必须立即结束流式态
  if (event.error) {
    return {
      ...base,
      streaming: false,
      active: false,
      error: event.error,
    };
  }

  if (event.delta) {
    const text = base.text + event.delta;
    return {
      ...base,
      text,
      // done 与 delta 同时到达时直接收尾，不再让气泡停留在生成态
      streaming: !event.done,
      active: !event.done,
      error: null,
    };
  }

  if (event.done) {
    // 结束时不丢弃已累积文本，只解除流式态并结束镜像
    return {
      ...base,
      streaming: false,
      active: false,
    };
  }

  // 空增量且未结束：仅记录请求 ID，不改动展示
  return base;
}
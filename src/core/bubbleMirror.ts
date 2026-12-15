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
  /** 已被更新请求取代或随「清空对话」作废的历史请求 ID 有限队列，用于拦截乱序迟到的旧流尾包 */
  closedRequestIds?: readonly string[];
}

/** 初始（空闲）镜像状态 */
export const EMPTY_BUBBLE_MIRROR: BubbleMirrorState = {
  requestId: null,
  text: "",
  streaming: false,
  active: false,
  error: null,
  closedRequestIds: [],
};

const MAX_CLOSED_MIRROR_REQUEST_IDS = 32;

/** 将已退出的请求 ID 去重追加到有限队列尾部 */
function appendClosedRequestId(
  existing: readonly string[] | undefined,
  requestId: string | null
): readonly string[] {
  const base = existing ?? [];
  if (!requestId) {
    return base;
  }
  const deduped = base.filter((id) => id !== requestId);
  const next = [...deduped, requestId];
  return next.length > MAX_CLOSED_MIRROR_REQUEST_IDS
    ? next.slice(next.length - MAX_CLOSED_MIRROR_REQUEST_IDS)
    : next;
}

/** 清空当前镜像内容，并将作废的请求 ID 记入关闭队列，防止后续迟到尾包重写清空后的气泡 */
export function clearBubbleMirror(state: BubbleMirrorState): BubbleMirrorState {
  return {
    ...EMPTY_BUBBLE_MIRROR,
    closedRequestIds: appendClosedRequestId(state.closedRequestIds, state.requestId),
  };
}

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

  // 已被新请求取代或随「清空对话」作废的请求：迟到的 delta / done / error 一律忽略
  if (
    state.requestId !== event.requestId &&
    state.closedRequestIds?.includes(event.requestId)
  ) {
    return state;
  }

  // 已有激活流进行中，或无报错的纯 done（如另一请求首字前取消）到达时，不得抹掉当前回复；
  // 若上一轮已收尾（!state.active）且未见过的新请求在首字前直接报错，则放行进入新请求以展示错误。
  if (
    event.done &&
    !event.delta &&
    state.requestId !== null &&
    state.requestId !== event.requestId &&
    (state.active || !event.error)
  ) {
    return state;
  }

  // 新一轮请求（requestId 变化）从空白开始，并将上一轮 ID 记入关闭队列防乱序迟到
  const base: BubbleMirrorState =
    state.requestId === event.requestId
      ? state
      : {
          ...EMPTY_BUBBLE_MIRROR,
          requestId: event.requestId,
          closedRequestIds: appendClosedRequestId(state.closedRequestIds, state.requestId),
        };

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

/** 历史落盘广播抵达主窗口气泡时的同步裁决输入 */
export interface BubbleHistorySyncInput {
  eventPetId: string;
  currentPetId: string;
  eventRevision: number;
  prevRevision: number;
  eventClearGen: number;
  prevClearGen: number;
  hasActiveLocalRequestForPet: boolean;
  mirrorStreamActive: boolean;
}

/** 历史落盘广播同步动作 */
export type BubbleHistorySyncAction =
  | "ignore_stale"
  | "cursor_only"
  | "skip_busy"
  | "apply"
  | "clear_and_apply";

/**
 * 裁决跨窗口历史落盘事件在桌面气泡侧的处理策略
 *
 * - 代次回退或同代次修订号回退：丢弃乱序广播（`ignore_stale`）；
 * - 非当前角色：仅更新游标不刷新气泡展示（`cursor_only`）；
 * - 清空代次递增（另一窗口执行了「清空对话」）：无论当前是否正在生成或镜像，都优先取消并清空展示（`clear_and_apply`）；
 * - 同代次下本地请求或镜像仍在进行：暂不覆盖实时文本（`skip_busy`）。
 */
export function resolveBubbleHistorySyncAction(
  input: BubbleHistorySyncInput
): BubbleHistorySyncAction {
  if (input.eventClearGen < input.prevClearGen) {
    return "ignore_stale";
  }
  if (
    input.eventClearGen === input.prevClearGen &&
    input.eventRevision > 0 &&
    input.eventRevision < input.prevRevision
  ) {
    return "ignore_stale";
  }
  if (input.eventPetId !== input.currentPetId) {
    return "cursor_only";
  }
  if (input.eventClearGen > input.prevClearGen) {
    return "clear_and_apply";
  }
  if (input.hasActiveLocalRequestForPet || input.mirrorStreamActive) {
    return "skip_busy";
  }
  return "apply";
}
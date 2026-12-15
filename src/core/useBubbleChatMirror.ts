import { useEffect, useRef, type RefObject } from "react";

import { extractLatestTurnPreview } from "./overlayLayout";
import {
  clearBubbleMirror,
  reduceBubbleMirror,
  resolveBubbleHistorySyncAction,
  type BubbleMirrorState,
} from "./bubbleMirror";
import type { PetId } from "./types";
import { subscribeChatHistory } from "./chatHistory";
import { subscribeChatBubbleStream } from "./windowController";

/** 主窗口当前正在处理的一条气泡会话请求 */
export interface ActiveBubbleChatRequest {
  requestId: string;
  petId: PetId;
  cancelled: boolean;
  streamError: string | null;
}

/** 历史落盘后同步到气泡的文本 */
export interface BubbleHistoryPreview {
  lastUserText: string;
  replyText: string;
}

/** 流式镜像状态变化后同步到气泡的展示态 */
export interface BubbleMirrorView {
  text: string;
  streaming: boolean;
  error: string | null;
}

/**
 * 跨窗口气泡镜像
 *
 * 桌面气泡与独立对话窗口共用同一份按角色隔离的历史，因此这里订阅两类事件：
 *
 * 1. `pet:chat-history-changed`——任一侧落盘后的完整记录，**以修订号为准**丢弃乱序广播；
 * 2. `pet:chat-bubble-stream`——对话窗口的实时增量，交给 `reduceBubbleMirror` 收敛。
 *
 * 两条铁律（都是踩过坑之后固化的）：
 * - 本窗口自己有未完成的气泡请求时，一律以本地为准，不让镜像增量互相污染；
 * - 对话窗口的镜像正在进行时，历史落盘事件可能先于最后一段增量到达，此时必须保留
 *   实时文本、交给镜像的 `done` 收尾，否则内容会先回退再跳回来。
 */
export interface BubbleChatMirrorOptions {
  /** 当前角色 ID：不匹配的事件直接忽略 */
  currentPetIdRef: RefObject<PetId>;
  /** 收到会话事件说明用户正在对话，需刷新空闲计时 */
  lastInteractionAtRef: RefObject<number>;
  activeBubbleReqRef: RefObject<ActiveBubbleChatRequest | null>;
  /** 按角色记录的已应用历史修订号，用于丢弃乱序广播 */
  bubbleHistoryRevisionRef: RefObject<Map<string, number>>;
  /** 按角色记录的已应用清空代次，用于拦截清空前的过期广播与追加 */
  bubbleClearGenerationRef?: RefObject<Map<string, number>>;
  bubbleMirrorRef: RefObject<BubbleMirrorState>;
  /** 对话窗口的实时镜像是否正在进行 */
  mirrorStreamActiveRef: RefObject<boolean>;
  bubbleStreamingTextRef: RefObject<string>;
  cancelBubbleDeltaFlush: () => void;
  /** 历史落盘后把预览文本写回气泡并复位流式态 */
  onApplyHistory: (preview: BubbleHistoryPreview) => void;
  /** 另一窗口递增清空代次时，立即中断当前角色正在进行的本窗口气泡请求 */
  onClearActiveRequest?: () => void;
  /** 镜像状态变化后同步气泡展示态 */
  onApplyMirror: (view: BubbleMirrorView) => void;
}

export function useBubbleChatMirror({
  currentPetIdRef,
  lastInteractionAtRef,
  activeBubbleReqRef,
  bubbleHistoryRevisionRef,
  bubbleClearGenerationRef,
  bubbleMirrorRef,
  mirrorStreamActiveRef,
  bubbleStreamingTextRef,
  cancelBubbleDeltaFlush,
  onApplyHistory,
  onClearActiveRequest,
  onApplyMirror,
}: BubbleChatMirrorOptions): void {
  // 回调放进 ref：订阅只建立一次，避免每次渲染都重订阅（与原实现的生命周期保持一致）
  const applyHistoryRef = useRef(onApplyHistory);
  applyHistoryRef.current = onApplyHistory;
  const clearActiveRequestRef = useRef(onClearActiveRequest);
  clearActiveRequestRef.current = onClearActiveRequest;
  const applyMirrorRef = useRef(onApplyMirror);
  applyMirrorRef.current = onApplyMirror;

  useEffect(() => {
    let disposed = false;
    let unlistenHistory: () => void = () => {};
    let unlistenStream: () => void = () => {};

    // 订阅跨窗口 AI 会话历史同步事件（与独立对话窗口保持实时一致）
    void subscribeChatHistory((event) => {
      // 任何一侧的会话落盘都说明用户正在和宠物对话，刷新空闲计时
      if (!disposed) {
        lastInteractionAtRef.current = Date.now();
      }
      if (disposed) {
        return;
      }

      const prevRevision = bubbleHistoryRevisionRef.current.get(event.petId) ?? 0;
      const prevClearGen = bubbleClearGenerationRef?.current?.get(event.petId) ?? 0;
      const eventClearGen = event.clearGeneration ?? prevClearGen;
      const hasActiveLocalRequestForPet =
        activeBubbleReqRef.current !== null &&
        activeBubbleReqRef.current.petId === currentPetIdRef.current;

      const action = resolveBubbleHistorySyncAction({
        eventPetId: event.petId,
        currentPetId: currentPetIdRef.current,
        eventRevision: event.revision,
        prevRevision,
        eventClearGen,
        prevClearGen,
        hasActiveLocalRequestForPet,
        mirrorStreamActive: mirrorStreamActiveRef.current,
      });

      if (action === "ignore_stale") {
        return;
      }
      if (event.clearGeneration !== undefined) {
        bubbleClearGenerationRef?.current?.set(
          event.petId,
          Math.max(prevClearGen, event.clearGeneration)
        );
      }
      if (event.revision > 0) {
        bubbleHistoryRevisionRef.current.set(
          event.petId,
          Math.max(prevRevision, event.revision)
        );
      }

      if (action === "cursor_only" || action === "skip_busy") {
        return;
      }

      if (action === "clear_and_apply") {
        // 另一窗口触发「清空对话」：先中断当前角色正在进行的本窗口请求并作废镜像流，再清空展示
        if (hasActiveLocalRequestForPet) {
          clearActiveRequestRef.current?.();
        }
        bubbleMirrorRef.current = clearBubbleMirror(bubbleMirrorRef.current);
        mirrorStreamActiveRef.current = false;
      }

      const preview = extractLatestTurnPreview(event.messages);
      applyHistoryRef.current(preview);
      cancelBubbleDeltaFlush();
      bubbleStreamingTextRef.current = preview.replyText;
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenHistory = unlisten;
      }
    });

    // 订阅独立对话窗口的实时流式镜像：让桌面气泡与对话窗口同步显示同一轮内容
    void subscribeChatBubbleStream((event) => {
      if (disposed || event.petId !== currentPetIdRef.current) {
        return;
      }
      // 状态转移统一交给 reduceBubbleMirror：断流 / 解析失败 / 总超时 / 用户取消
      // 都会按请求 ID 把气泡从「正在生成」复位，不会再卡住。
      const next = reduceBubbleMirror(
        bubbleMirrorRef.current,
        {
          requestId: event.requestId,
          delta: event.delta,
          done: event.done,
          error: event.error,
        },
        activeBubbleReqRef.current !== null
      );
      if (next === bubbleMirrorRef.current) {
        return;
      }
      bubbleMirrorRef.current = next;
      // 镜像进行中：期间的历史落盘广播可能先于最后一段增量到达，需保留实时文本
      mirrorStreamActiveRef.current = next.active;
      bubbleStreamingTextRef.current = next.text;
      applyMirrorRef.current({ text: next.text, streaming: next.streaming, error: next.error });
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenStream = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenHistory();
      unlistenStream();
    };
  }, [
    activeBubbleReqRef,
    bubbleClearGenerationRef,
    bubbleHistoryRevisionRef,
    bubbleMirrorRef,
    bubbleStreamingTextRef,
    cancelBubbleDeltaFlush,
    currentPetIdRef,
    lastInteractionAtRef,
    mirrorStreamActiveRef,
  ]);
}

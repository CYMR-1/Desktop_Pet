import { useEffect, useRef, type RefObject } from "react";

import { extractLatestTurnPreview } from "./overlayLayout";
import { reduceBubbleMirror, type BubbleMirrorState } from "./bubbleMirror";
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
  onApplyMirror,
}: BubbleChatMirrorOptions): void {
  // 回调放进 ref：订阅只建立一次，避免每次渲染都重订阅（与原实现的生命周期保持一致）
  const applyHistoryRef = useRef(onApplyHistory);
  applyHistoryRef.current = onApplyHistory;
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

      // 清空代次回退，或同代次下修订号回退：属于乱序/过期广播，直接丢弃
      if (eventClearGen < prevClearGen) {
        return;
      }
      if (eventClearGen === prevClearGen && event.revision > 0 && event.revision < prevRevision) {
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

      if (event.petId !== currentPetIdRef.current) {
        return;
      }
      // 仅当本窗口自己还有未完成的同角色流式请求时才跳过；否则一律以历史为准。
      // 对话窗口的会话属于「外部更新」，若此时仍残留气泡流式态（如请求被中断后未复位），
      // 必须解除流式态，否则气泡会一直停留在「正在思考」而看不到任何回复。
      if (
        activeBubbleReqRef.current !== null &&
        activeBubbleReqRef.current.petId === currentPetIdRef.current
      ) {
        return;
      }
      // 对话窗口的实时镜像正在进行时，历史落盘事件可能先于最后一段增量到达，
      // 此时保留实时文本，交由镜像的 done 事件收尾，避免内容回退。
      if (mirrorStreamActiveRef.current) {
        return;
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

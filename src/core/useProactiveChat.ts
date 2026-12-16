import { useEffect, useRef, type RefObject } from "react";

import { getPetProfile } from "./petRegistry";
import { PROACTIVE_CHECK_INTERVAL_MS, proactiveMessageDurationMs, shouldSpeakProactively } from "./proactive";
import { pickProactiveLine } from "./petRegistry";
import type { PetId } from "./types";

/**
 * 空闲主动搭话
 *
 * 只有在「确实空闲」时才弹一句轻台词：拖拽、右键菜单展开、气泡聊天打开、
 * 窗口隐藏都会跳过；阈值非法或为 0 时整体关闭，不留空转的 interval。
 *
 * 空闲计时的起点由调用方持有（`lastInteractionAtRef`），因为窗口重新显示、
 * 键盘/滚轮操作等事件也会刷新它；本 hook 只负责判定与发声，并把发声当作一次
 * 交互来重置计时，避免同一段空闲被反复提醒。
 */
export interface ProactiveChatOptions {
  /** 空闲阈值（秒），<=0 或非法值视为关闭 */
  proactiveChatSeconds: number;
  /** 台词气泡停留时长（秒） */
  bubbleDurationSeconds: number;
  /** 最近一次真实交互时间戳（毫秒），hook 会写入新值 */
  lastInteractionAtRef: RefObject<number>;
  /** 当前角色 ID */
  currentPetIdRef: RefObject<PetId>;
  isDraggingRef: RefObject<boolean>;
  menuOpenRef: RefObject<boolean>;
  bubbleChatOpenRef: RefObject<boolean>;
  /** 只说一句情境台词，不改变行为状态 */
  sayAmbientLine: (text: string, durationMs?: number) => void;
  /** 已解锁的角色陪伴彩蛋台词（经 ref 实时读取） */
  extraProactiveLines?: string[];
  /** 可选上下文情境台词提供器（如前景应用持续停留关怀；返回非空文本时替代本次闲置台词） */
  resolveContextualLine?: (petId: PetId) => string | null;
}

export function useProactiveChat({
  proactiveChatSeconds,
  bubbleDurationSeconds,
  lastInteractionAtRef,
  currentPetIdRef,
  isDraggingRef,
  menuOpenRef,
  bubbleChatOpenRef,
  sayAmbientLine,
  extraProactiveLines,
  resolveContextualLine,
}: ProactiveChatOptions): void {
  /** 上一条主动搭话台词，避免短时间重复 */
  const lastProactiveLineRef = useRef<string | null>(null);
  const extraProactiveLinesRef = useRef<string[] | undefined>(extraProactiveLines);
  extraProactiveLinesRef.current = extraProactiveLines;
  const resolveContextualLineRef = useRef<typeof resolveContextualLine>(resolveContextualLine);
  resolveContextualLineRef.current = resolveContextualLine;

  // 记录用户最近一次真实操作，作为「空闲定时主动搭话」的计时起点
  useEffect(() => {
    const markInteraction = () => {
      lastInteractionAtRef.current = Date.now();
    };
    window.addEventListener("pointerdown", markInteraction, true);
    window.addEventListener("keydown", markInteraction, true);
    window.addEventListener("wheel", markInteraction, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", markInteraction, true);
      window.removeEventListener("keydown", markInteraction, true);
      window.removeEventListener("wheel", markInteraction);
    };
  }, [lastInteractionAtRef]);

  // 窗口隐藏期间不计入空闲时长：重新显示时把隐藏时长补回计时起点，避免一回来就冒泡
  useEffect(() => {
    let hiddenAt: number | null = null;
    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null) {
        lastInteractionAtRef.current += Date.now() - hiddenAt;
        hiddenAt = null;
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [lastInteractionAtRef]);

  // 空闲定时主动搭话：只弹轻柔台词；拖拽 / 菜单 / 气泡聊天 / 窗口隐藏时跳过
  useEffect(() => {
    if (!Number.isFinite(proactiveChatSeconds) || proactiveChatSeconds <= 0) {
      return;
    }

    const tick = () => {
      if (
        !shouldSpeakProactively({
          now: Date.now(),
          lastInteractionAt: lastInteractionAtRef.current,
          intervalSeconds: proactiveChatSeconds,
          hidden: document.hidden,
          dragging: isDraggingRef.current,
          menuOpen: menuOpenRef.current,
          chatOpen: bubbleChatOpenRef.current,
        })
      ) {
        return;
      }
      const contextualLine = resolveContextualLineRef.current?.(currentPetIdRef.current) ?? null;
      if (contextualLine) {
        lastProactiveLineRef.current = contextualLine;
        sayAmbientLine(contextualLine, proactiveMessageDurationMs(bubbleDurationSeconds));
        lastInteractionAtRef.current = Date.now();
        return;
      }
      const { text } = pickProactiveLine(
        getPetProfile(currentPetIdRef.current),
        new Date(),
        lastProactiveLineRef.current,
        extraProactiveLinesRef.current
      );
      lastProactiveLineRef.current = text;
      sayAmbientLine(text, proactiveMessageDurationMs(bubbleDurationSeconds));
      // 重置计时起点，避免同一段空闲时间被反复提醒
      lastInteractionAtRef.current = Date.now();
    };

    const timer = window.setInterval(tick, PROACTIVE_CHECK_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [
    bubbleChatOpenRef,
    bubbleDurationSeconds,
    currentPetIdRef,
    isDraggingRef,
    lastInteractionAtRef,
    menuOpenRef,
    proactiveChatSeconds,
    sayAmbientLine,
  ]);
}
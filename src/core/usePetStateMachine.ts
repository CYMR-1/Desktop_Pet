import { useCallback, useEffect, useRef, useState } from "react";
import { PET_REGISTRY, pickPetLine } from "./petRegistry";
import type { PetId, PetState } from "./types";

const DEFAULT_IDLE_SLEEP_SECONDS = 45;
const CLICK_BURST_WINDOW_MS = 3_000;
const CLICK_BURST_THRESHOLD = 4;

export interface PetStateMachineOptions {
  initialPetId?: PetId;
  showSpeechBubble?: boolean;
  idleSleepSeconds?: number;
}

/** 宠物行为状态机 Hook（完全独立于 UI 与渲染实现） */
export function usePetStateMachine(options: PetStateMachineOptions = {}) {
  const {
    initialPetId = "hutao",
    showSpeechBubble = true,
    idleSleepSeconds = DEFAULT_IDLE_SLEEP_SECONDS,
  } = options;

  const [petId, setPetId] = useState<PetId>(initialPetId);
  const [state, setState] = useState<PetState>("idle");
  const [bubbleText, setBubbleText] = useState<string | null>(null);

  const clickTimestampsRef = useRef<number[]>([]);
  const stateResetTimerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const sleepTimerRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const petIdRef = useRef<PetId>(initialPetId);
  const showBubbleEnabledRef = useRef<boolean>(showSpeechBubble);
  const idleSleepSecondsRef = useRef<number>(idleSleepSeconds);

  petIdRef.current = petId;
  showBubbleEnabledRef.current = showSpeechBubble;
  idleSleepSecondsRef.current = idleSleepSeconds;

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const showBubble = useCallback((text: string, durationMs = 2600) => {
    clearTimer(bubbleTimerRef);
    if (!showBubbleEnabledRef.current) {
      setBubbleText(null);
      return;
    }
    setBubbleText(text);
    bubbleTimerRef.current = window.setTimeout(() => {
      setBubbleText(null);
      bubbleTimerRef.current = null;
    }, durationMs);
  }, []);

  const scheduleSleep = useCallback(() => {
    clearTimer(sleepTimerRef);
    const delaySeconds = idleSleepSecondsRef.current;
    if (delaySeconds <= 0) {
      return;
    }
    sleepTimerRef.current = window.setTimeout(() => {
      if (isDraggingRef.current) {
        return;
      }
      const profile = PET_REGISTRY[petIdRef.current];
      setState("sleep");
      showBubble(pickPetLine(profile, "sleep"), 3000);
    }, delaySeconds * 1000);
  }, [showBubble]);

  // 配置变更时即时响应：关闭气泡立即清除，调整打盹时间重新调度
  useEffect(() => {
    if (!showSpeechBubble) {
      clearTimer(bubbleTimerRef);
      setBubbleText(null);
    }
  }, [showSpeechBubble]);

  useEffect(() => {
    if (idleSleepSeconds <= 0) {
      clearTimer(sleepTimerRef);
      setState((prev) => (prev === "sleep" ? "idle" : prev));
      return;
    }
    scheduleSleep();
  }, [idleSleepSeconds, scheduleSleep]);

  useEffect(() => {
    scheduleSleep();
    return () => {
      clearTimer(stateResetTimerRef);
      clearTimer(bubbleTimerRef);
      clearTimer(sleepTimerRef);
    };
  }, [scheduleSleep]);

  /** 触发一次点击互动：普通点击开心，短时间内连续狂点进入生气状态 */
  const triggerClickInteraction = useCallback(() => {
    const now = Date.now();
    const recent = clickTimestampsRef.current.filter(
      (timestamp) => now - timestamp <= CLICK_BURST_WINDOW_MS
    );
    recent.push(now);
    clickTimestampsRef.current = recent;

    const nextState: PetState = recent.length >= CLICK_BURST_THRESHOLD ? "angry" : "happy";
    const profile = PET_REGISTRY[petIdRef.current];

    clearTimer(stateResetTimerRef);
    setState(nextState);
    showBubble(pickPetLine(profile, nextState), 2400);

    stateResetTimerRef.current = window.setTimeout(() => {
      if (!isDraggingRef.current) {
        setState("idle");
      }
      stateResetTimerRef.current = null;
    }, 2200);

    scheduleSleep();
  }, [scheduleSleep, showBubble]);

  /** 进入拖拽状态 */
  const beginDrag = useCallback(() => {
    isDraggingRef.current = true;
    clearTimer(stateResetTimerRef);
    clearTimer(sleepTimerRef);

    const profile = PET_REGISTRY[petIdRef.current];
    setState("drag");
    showBubble(pickPetLine(profile, "drag"), 2000);
  }, [showBubble]);

  /** 结束拖拽并回到待机状态 */
  const endDrag = useCallback(() => {
    if (!isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = false;
    setState("idle");
    scheduleSleep();
  }, [scheduleSleep]);

  /** 切换当前展示的宠物角色（silent=true 时不重复播报欢迎台词） */
  const switchPet = useCallback(
    (nextPetId: PetId, silent = false) => {
      if (petIdRef.current === nextPetId && silent) {
        return;
      }
      clickTimestampsRef.current = [];
      clearTimer(stateResetTimerRef);
      petIdRef.current = nextPetId;
      setPetId(nextPetId);

      if (silent) {
        setState("idle");
        scheduleSleep();
        return;
      }

      setState("happy");
      const profile = PET_REGISTRY[nextPetId];
      showBubble(pickPetLine(profile, "happy"), 2600);

      stateResetTimerRef.current = window.setTimeout(() => {
        if (!isDraggingRef.current) {
          setState("idle");
        }
        stateResetTimerRef.current = null;
      }, 1800);

      scheduleSleep();
    },
    [scheduleSleep, showBubble]
  );

  /** 从睡眠等状态唤醒并重置闲置计时 */
  const wakeUp = useCallback(() => {
    setState((prev) => (prev === "sleep" ? "idle" : prev));
    scheduleSleep();
  }, [scheduleSleep]);

  return {
    petId,
    profile: PET_REGISTRY[petId],
    state,
    bubbleText: showSpeechBubble ? bubbleText : null,
    triggerClickInteraction,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
  };
}

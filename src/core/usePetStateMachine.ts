import { useCallback, useEffect, useRef, useState } from "react";
import { PET_REGISTRY, pickPetLine } from "./petRegistry";
import type { PetId, PetState } from "./types";

const IDLE_SLEEP_DELAY_MS = 45_000;
const CLICK_BURST_WINDOW_MS = 3_000;
const CLICK_BURST_THRESHOLD = 4;

/** 宠物行为状态机 Hook（完全独立于 UI 与渲染实现） */
export function usePetStateMachine(initialPetId: PetId = "hutao") {
  const [petId, setPetId] = useState<PetId>(initialPetId);
  const [state, setState] = useState<PetState>("idle");
  const [bubbleText, setBubbleText] = useState<string | null>(null);

  const clickTimestampsRef = useRef<number[]>([]);
  const stateResetTimerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const sleepTimerRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const petIdRef = useRef<PetId>(initialPetId);

  petIdRef.current = petId;

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const showBubble = useCallback((text: string, durationMs = 2600) => {
    clearTimer(bubbleTimerRef);
    setBubbleText(text);
    bubbleTimerRef.current = window.setTimeout(() => {
      setBubbleText(null);
      bubbleTimerRef.current = null;
    }, durationMs);
  }, []);

  const scheduleSleep = useCallback(() => {
    clearTimer(sleepTimerRef);
    sleepTimerRef.current = window.setTimeout(() => {
      if (isDraggingRef.current) {
        return;
      }
      const profile = PET_REGISTRY[petIdRef.current];
      setState("sleep");
      showBubble(pickPetLine(profile, "sleep"), 3000);
    }, IDLE_SLEEP_DELAY_MS);
  }, [showBubble]);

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

  /** 切换当前展示的宠物角色 */
  const switchPet = useCallback(
    (nextPetId: PetId) => {
      clickTimestampsRef.current = [];
      clearTimer(stateResetTimerRef);
      petIdRef.current = nextPetId;
      setPetId(nextPetId);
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

  return {
    petId,
    profile: PET_REGISTRY[petId],
    state,
    bubbleText,
    triggerClickInteraction,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp: scheduleSleep,
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_PET_ID, getPetProfile, pickPetLine, resolvePetId } from "./petRegistry";
import type { PetId, PetState } from "./types";

const DEFAULT_IDLE_SLEEP_SECONDS = 45;
const DEFAULT_BUBBLE_DURATION_SECONDS = 3;
const CLICK_BURST_WINDOW_MS = 3_000;
const CLICK_BURST_THRESHOLD = 4;

export interface PetStateMachineOptions {
  initialPetId?: PetId;
  showSpeechBubble?: boolean;
  bubbleDurationSeconds?: number;
  idleSleepSeconds?: number;
  enableAngryReaction?: boolean;
}

/** 宠物行为状态机 Hook（完全独立于 UI 与渲染实现） */
export function usePetStateMachine(options: PetStateMachineOptions = {}) {
  const {
    initialPetId = DEFAULT_PET_ID,
    showSpeechBubble = true,
    bubbleDurationSeconds = DEFAULT_BUBBLE_DURATION_SECONDS,
    idleSleepSeconds = DEFAULT_IDLE_SLEEP_SECONDS,
    enableAngryReaction = true,
  } = options;

  const resolvedInitialPetId = resolvePetId(initialPetId);
  const [petId, setPetId] = useState<PetId>(resolvedInitialPetId);
  const [state, setState] = useState<PetState>("idle");
  const [bubbleText, setBubbleText] = useState<string | null>(null);

  const clickTimestampsRef = useRef<number[]>([]);
  const stateResetTimerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const sleepTimerRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const petIdRef = useRef<PetId>(resolvedInitialPetId);
  /** 当前行为状态的实时镜像，供定时器回调读取最新值（避免闭包过期） */
  const stateRef = useRef<PetState>(state);
  const showBubbleEnabledRef = useRef<boolean>(showSpeechBubble);
  const bubbleDurationMsRef = useRef<number>(bubbleDurationSeconds * 1000);
  const idleSleepSecondsRef = useRef<number>(idleSleepSeconds);
  const enableAngryRef = useRef<boolean>(enableAngryReaction);

  petIdRef.current = petId;
  stateRef.current = state;
  showBubbleEnabledRef.current = showSpeechBubble;
  bubbleDurationMsRef.current = Math.max(1000, bubbleDurationSeconds * 1000);
  idleSleepSecondsRef.current = idleSleepSeconds;
  enableAngryRef.current = enableAngryReaction;

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const showBubble = useCallback((text: string, durationMs?: number) => {
    clearTimer(bubbleTimerRef);
    if (!showBubbleEnabledRef.current) {
      setBubbleText(null);
      return;
    }
    const targetMs = durationMs ?? bubbleDurationMsRef.current;
    setBubbleText(text);
    bubbleTimerRef.current = window.setTimeout(() => {
      setBubbleText(null);
      bubbleTimerRef.current = null;
    }, targetMs);
  }, []);

  /** 立即收起当前互动气泡并清理自动隐藏定时器 */
  const dismissBubble = useCallback(() => {
    clearTimer(bubbleTimerRef);
    setBubbleText(null);
  }, []);

  const scheduleSleep = useCallback(() => {
    clearTimer(sleepTimerRef);
    const delaySeconds = idleSleepSecondsRef.current;
    if (delaySeconds <= 0) {
      return;
    }
    sleepTimerRef.current = window.setTimeout(() => {
      sleepTimerRef.current = null;
      if (isDraggingRef.current) {
        return;
      }
      // 自主漫步期间的闲置计时到期不应直接切换为睡眠：漫步本身不代表用户操作，
      // 但若正处在 walk 状态，先重新排期，等漫步结束回到 idle 后再自然入睡。
      if (stateRef.current === "walk") {
        scheduleSleep();
        return;
      }
      // 进入睡眠前清理残留的临时表情复位定时器，避免后续被切回待机
      clearTimer(stateResetTimerRef);
      const profile = getPetProfile(petIdRef.current);
      setState("sleep");
      showBubble(pickPetLine(profile, "sleep"));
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

  /** 触发一次点击互动：普通点击开心，短时间内连续狂点（开启时）进入生气状态 */
  const triggerClickInteraction = useCallback(() => {
    const now = Date.now();
    const recent = clickTimestampsRef.current.filter(
      (timestamp) => now - timestamp <= CLICK_BURST_WINDOW_MS
    );
    recent.push(now);
    clickTimestampsRef.current = recent;

    const nextState: PetState =
      enableAngryRef.current && recent.length >= CLICK_BURST_THRESHOLD ? "angry" : "happy";
    const profile = getPetProfile(petIdRef.current);

    clearTimer(stateResetTimerRef);
    setState(nextState);
    showBubble(pickPetLine(profile, nextState));

    stateResetTimerRef.current = window.setTimeout(() => {
      if (!isDraggingRef.current) {
        setState((prev) => (prev === nextState ? "idle" : prev));
      }
      stateResetTimerRef.current = null;
    }, 2200);

    scheduleSleep();
  }, [scheduleSleep, showBubble]);

  /** 进入或退出自主漫步状态（自主漫步不重置打盹计时器，避免宠物无法自动入睡） */
  const setWalking = useCallback(
    (walking: boolean, speak = false) => {
      if (isDraggingRef.current) {
        return;
      }
      if (walking) {
        clearTimer(stateResetTimerRef);
        setState("walk");
        if (speak) {
          const profile = getPetProfile(petIdRef.current);
          showBubble(pickPetLine(profile, "walk"));
        }
      } else {
        setState((prev) => (prev === "walk" ? "idle" : prev));
      }
    },
    [showBubble]
  );

  /** 进入拖拽状态 */
  const beginDrag = useCallback(() => {
    isDraggingRef.current = true;
    clearTimer(stateResetTimerRef);
    clearTimer(sleepTimerRef);

    const profile = getPetProfile(petIdRef.current);
    setState("drag");
    showBubble(pickPetLine(profile, "drag"));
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
      const resolvedNextPetId = resolvePetId(nextPetId);
      if (petIdRef.current === resolvedNextPetId && silent) {
        return;
      }
      clickTimestampsRef.current = [];
      clearTimer(stateResetTimerRef);
      petIdRef.current = resolvedNextPetId;
      setPetId(resolvedNextPetId);

      if (silent) {
        setState("idle");
        scheduleSleep();
        return;
      }

      setState("happy");
      const profile = getPetProfile(resolvedNextPetId);
      showBubble(pickPetLine(profile, "happy"));

      stateResetTimerRef.current = window.setTimeout(() => {
        if (!isDraggingRef.current) {
          setState((prev) => (prev === "happy" ? "idle" : prev));
        }
        stateResetTimerRef.current = null;
      }, 1800);

      scheduleSleep();
    },
    [scheduleSleep, showBubble]
  );

  /** 从睡眠/漫步等状态唤醒并重置闲置计时 */
  const wakeUp = useCallback(() => {
    setState((prev) => (prev === "sleep" || prev === "walk" ? "idle" : prev));
    scheduleSleep();
  }, [scheduleSleep]);

  /** 让宠物主动说出指定台词并短暂切入对应表情状态 */
  const sayLine = useCallback(
    (text: string, mood: PetState = "happy") => {
      const normalized = text.trim();
      if (!normalized) {
        return;
      }
      clearTimer(stateResetTimerRef);
      if (!isDraggingRef.current) {
        setState(mood);
        if (mood !== "idle" && mood !== "sleep") {
          stateResetTimerRef.current = window.setTimeout(() => {
            if (!isDraggingRef.current) {
              setState((prev) => (prev === mood ? "idle" : prev));
            }
            stateResetTimerRef.current = null;
          }, 2400);
        }
      }
      showBubble(normalized);
      scheduleSleep();
    },
    [scheduleSleep, showBubble]
  );

  return {
    petId,
    profile: getPetProfile(petId),
    state,
    bubbleText: showSpeechBubble ? bubbleText : null,
    triggerClickInteraction,
    dismissBubble,
    setWalking,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
    sayLine,
  };
}

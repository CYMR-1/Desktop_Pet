import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_PET_ID,
  getDockPhaseDurationMs,
  getPetAsset,
  getPetProfile,
  hasDockSegment,
  pickPetLine,
  resolvePetId,
} from "./petRegistry";
import type { PetDockPhase, PetId, PetState } from "./types";

const DEFAULT_IDLE_SLEEP_SECONDS = 45;
const DEFAULT_BUBBLE_DURATION_SECONDS = 3;
const CLICK_BURST_WINDOW_MS = 3_000;
const CLICK_BURST_THRESHOLD = 4;
/** 待机微动作的随机间隔（毫秒）：既不让宠物呆板，也避免动作过于频繁 */
const MICRO_ACTION_MIN_DELAY_MS = 7_000;
const MICRO_ACTION_MAX_DELAY_MS = 16_000;
/** 单次微动作持续时间（毫秒） */
const MICRO_ACTION_MIN_DURATION_MS = 1_600;
const MICRO_ACTION_MAX_DURATION_MS = 2_400;
/** 微动作伴随低声台词的概率（其余保持安静，避免打扰） */
const MICRO_ACTION_LINE_CHANCE = 0.3;
/** 长按摸头的保持时长（毫秒） */
const HEAD_PAT_DURATION_MS = 2_600;
/** 贴边停靠台词的冷却时间：避免每次撞边都说话 */
const DOCK_LINE_COOLDOWN_MS = 180_000;
/** 贴边常驻期间两次眨眼之间的随机间隔（毫秒） */
const DOCK_BLINK_MIN_DELAY_MS = 4_000;
const DOCK_BLINK_MAX_DELAY_MS = 9_000;
/**
 * 单次停靠片段（出现 / 眨眼 / 消失）结束后的兜底余量（毫秒）
 *
 * 片段是「只播一次并停在末帧」的动态 WebP，末帧与常驻姿态一致，
 * 因此计时略晚一点也不会看出跳帧；留余量是为了让最后一帧真正绘制出来。
 */
const DOCK_PHASE_TAIL_MS = 160;

/** 所有角色共享的待机微动作（每个角色都登记了对应贴图） */
const SHARED_MICRO_ACTION_STATES: PetState[] = ["yawn", "stretch", "look"];
/**
 * 角色专属彩蛋状态：只有该角色自己声明了对应贴图时才会被抽中，
 * 因此这里可以安全地列出所有已知的彩蛋状态（不是每个角色都有）。
 */
const EXCLUSIVE_MICRO_ACTION_STATES: PetState[] = ["cool", "surprised", "snowman"];

/** 按当前角色实际拥有的贴图筛选可用微动作候选池 */
function resolveMicroActionPool(petId: PetId): PetState[] {
  const profile = getPetProfile(petId);
  return [...SHARED_MICRO_ACTION_STATES, ...EXCLUSIVE_MICRO_ACTION_STATES].filter(
    (microState) => Boolean(profile.assets[microState])
  );
}

export interface PetStateMachineOptions {
  initialPetId?: PetId;
  showSpeechBubble?: boolean;
  bubbleDurationSeconds?: number;
  idleSleepSeconds?: number;
  enableAngryReaction?: boolean;
  /** 是否在待机时随机穿插打哈欠 / 伸懒腰 / 张望等微动作 */
  enableMicroActions?: boolean;
  /**
   * 贴边「消失」片段播放完毕、宠物已回到待机的回调
   *
   * 调用方（App）用它在宠物缩回屏幕边缘后再接着起步漫步，
   * 避免出现「还没缩回去就已经开始走」的割裂画面。
   */
  onDockExitComplete?: () => void;
}

/** 宠物行为状态机 Hook（完全独立于 UI 与渲染实现） */
export function usePetStateMachine(options: PetStateMachineOptions = {}) {
  const {
    initialPetId = DEFAULT_PET_ID,
    showSpeechBubble = true,
    bubbleDurationSeconds = DEFAULT_BUBBLE_DURATION_SECONDS,
    idleSleepSeconds = DEFAULT_IDLE_SLEEP_SECONDS,
    enableAngryReaction = true,
    enableMicroActions = true,
    onDockExitComplete,
  } = options;

  const resolvedInitialPetId = resolvePetId(initialPetId);
  const [petId, setPetId] = useState<PetId>(resolvedInitialPetId);
  const [state, setState] = useState<PetState>("idle");
  /** 贴边停靠的播放阶段（仅在 state === "dock" 时有效） */
  const [dockPhase, setDockPhase] = useState<PetDockPhase>("stay");
  const [bubbleText, setBubbleText] = useState<string | null>(null);

  const clickTimestampsRef = useRef<number[]>([]);
  const stateResetTimerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const sleepTimerRef = useRef<number | null>(null);
  const microActionTimerRef = useRef<number | null>(null);
  /** 上一次说出「贴边停靠」台词的时间，用于冷却 */
  const lastDockLineAtRef = useRef<number>(0);
  /** 当前停靠阶段的实时镜像，供定时器回调判断阶段是否已被打断 */
  const dockPhaseRef = useRef<PetDockPhase>("stay");
  /** 当前停靠阶段（出现 / 眨眼 / 消失）的结束定时器 */
  const dockPhaseTimerRef = useRef<number | null>(null);
  /** 常驻期间下一次眨眼的排期定时器 */
  const dockBlinkTimerRef = useRef<number | null>(null);
  /** 「消失」播完后回待机的回调，实时引用避免闭包过期 */
  const onDockExitCompleteRef = useRef<(() => void) | undefined>(onDockExitComplete);
  const isDraggingRef = useRef(false);
  const petIdRef = useRef<PetId>(resolvedInitialPetId);
  /** 当前行为状态的实时镜像，供定时器回调读取最新值（避免闭包过期） */
  const stateRef = useRef<PetState>(state);
  /** 当前台词气泡的实时镜像，供微动作判断是否已有气泡在展示 */
  const bubbleTextRef = useRef<string | null>(bubbleText);
  const showBubbleEnabledRef = useRef<boolean>(showSpeechBubble);
  const bubbleDurationMsRef = useRef<number>(bubbleDurationSeconds * 1000);
  const idleSleepSecondsRef = useRef<number>(idleSleepSeconds);
  const enableAngryRef = useRef<boolean>(enableAngryReaction);
  const enableMicroActionsRef = useRef<boolean>(enableMicroActions);

  petIdRef.current = petId;
  stateRef.current = state;
  dockPhaseRef.current = dockPhase;
  onDockExitCompleteRef.current = onDockExitComplete;
  bubbleTextRef.current = bubbleText;
  showBubbleEnabledRef.current = showSpeechBubble;
  bubbleDurationMsRef.current = Math.max(1000, bubbleDurationSeconds * 1000);
  idleSleepSecondsRef.current = idleSleepSeconds;
  enableAngryRef.current = enableAngryReaction;
  enableMicroActionsRef.current = enableMicroActions;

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
      clearTimer(microActionTimerRef);
      const profile = getPetProfile(petIdRef.current);
      setState("sleep");
      showBubble(pickPetLine(profile, "sleep"));
    }, delaySeconds * 1000);
  }, [showBubble]);

  /**
   * 排期一次待机微动作（打哈欠 / 伸懒腰 / 张望，以及角色专属的得意 / 惊讶 / 堆雪人）
   * 微动作由宠物自发触发，不重置无操作打盹计时器，避免「越动越不困」
   */
  const scheduleMicroAction = useCallback(() => {
    clearTimer(microActionTimerRef);
    if (!enableMicroActionsRef.current) {
      return;
    }
    const pool = resolveMicroActionPool(petIdRef.current);
    if (pool.length === 0) {
      return;
    }
    const delay =
      MICRO_ACTION_MIN_DELAY_MS +
      Math.floor(Math.random() * (MICRO_ACTION_MAX_DELAY_MS - MICRO_ACTION_MIN_DELAY_MS));
    microActionTimerRef.current = window.setTimeout(() => {
      microActionTimerRef.current = null;
      if (isDraggingRef.current || stateRef.current !== "idle") {
        return;
      }
      const currentPool = resolveMicroActionPool(petIdRef.current);
      if (currentPool.length === 0) {
        return;
      }
      const mood = currentPool[Math.floor(Math.random() * currentPool.length)] ?? "look";
      const profile = getPetProfile(petIdRef.current);
      clearTimer(stateResetTimerRef);
      setState(mood);
      // 偶尔配一句低声台词；已有气泡在展示时不抢话，保持安静
      if (!bubbleTextRef.current && Math.random() < MICRO_ACTION_LINE_CHANCE) {
        showBubble(pickPetLine(profile, mood));
      }
      const duration = getPetAsset(profile, mood).durationMs ?? (
        MICRO_ACTION_MIN_DURATION_MS +
        Math.floor(
          Math.random() * (MICRO_ACTION_MAX_DURATION_MS - MICRO_ACTION_MIN_DURATION_MS)
        )
      );
      stateResetTimerRef.current = window.setTimeout(() => {
        if (!isDraggingRef.current) {
          setState((prev) => (prev === mood ? "idle" : prev));
        }
        stateResetTimerRef.current = null;
      }, duration);
    }, delay);
  }, [showBubble]);

  // 仅在待机态排期微动作：进入其它状态（漫步 / 拖拽 / 睡眠 / 互动）立即停表
  useEffect(() => {
    if (state !== "idle") {
      clearTimer(microActionTimerRef);
      return;
    }
    scheduleMicroAction();
    return () => {
      clearTimer(microActionTimerRef);
    };
  }, [state, scheduleMicroAction, enableMicroActions]);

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
      clearTimer(microActionTimerRef);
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

  /** 长按摸头：短暂进入摸头状态并播放角色专属台词（素材占位复用现有表情） */
  const triggerHeadPat = useCallback(() => {
    if (isDraggingRef.current) {
      return;
    }
    const profile = getPetProfile(petIdRef.current);
    clearTimer(stateResetTimerRef);
    clearTimer(microActionTimerRef);
    setState("pat");
    showBubble(pickPetLine(profile, "pat"));

    stateResetTimerRef.current = window.setTimeout(() => {
      if (!isDraggingRef.current) {
        setState((prev) => (prev === "pat" ? "idle" : prev));
      }
      stateResetTimerRef.current = null;
    }, HEAD_PAT_DURATION_MS);

    scheduleSleep();
  }, [scheduleSleep, showBubble]);

  /** 切换停靠阶段：同步写入实时镜像，供定时器回调判断阶段是否已被打断 */
  const applyDockPhase = useCallback((phase: PetDockPhase) => {
    dockPhaseRef.current = phase;
    setDockPhase(phase);
  }, []);

  /** 清理停靠阶段时序（离开停靠、被其它状态打断时调用） */
  const clearDockTimers = useCallback(() => {
    clearTimer(dockPhaseTimerRef);
    clearTimer(dockBlinkTimerRef);
  }, []);

  /**
   * 常驻期间随机穿插眨眼
   *
   * 只在「停靠 + 常驻」时排期：离开停靠、切到出现 / 消失、或进入其它状态后
   * 回调会自行作废，不需要每次状态变化都额外清理。
   */
  const scheduleDockBlink = useCallback(() => {
    clearTimer(dockBlinkTimerRef);
    if (!hasDockSegment(getPetProfile(petIdRef.current), "blink")) {
      return;
    }
    const delay =
      DOCK_BLINK_MIN_DELAY_MS +
      Math.floor(Math.random() * (DOCK_BLINK_MAX_DELAY_MS - DOCK_BLINK_MIN_DELAY_MS));
    dockBlinkTimerRef.current = window.setTimeout(() => {
      dockBlinkTimerRef.current = null;
      if (stateRef.current !== "dock" || dockPhaseRef.current !== "stay") {
        return;
      }
      const profile = getPetProfile(petIdRef.current);
      applyDockPhase("blink");
      clearTimer(dockPhaseTimerRef);
      dockPhaseTimerRef.current = window.setTimeout(() => {
        dockPhaseTimerRef.current = null;
        if (stateRef.current !== "dock" || dockPhaseRef.current !== "blink") {
          return;
        }
        applyDockPhase("stay");
        scheduleDockBlink();
      }, getDockPhaseDurationMs(profile, "blink") + DOCK_PHASE_TAIL_MS);
    }, delay);
  }, [applyDockPhase]);

  /**
   * 贴边停靠：漫步撞到工作区边缘后停在边缘进入 `dock` 状态
   *
   * 停靠台词有 3 分钟冷却，避免每次撞边都说话；停靠**不重置**打盹计时，
   * 宠物在边缘待着时仍会按正常空闲时长入睡（打盹计时由用户交互重置，
   * 因此这里不能再调 `scheduleSleep`，否则每次撞边都会把倒计时清零）。
   *
   * 停靠动作拆成「出现 → 常驻（随机眨眼）→ 消失」：进入时先播出现段，
   * 播完转常驻并开始排期眨眼；只登记了一张停靠贴图的角色直接进常驻。
   */
  const dockAtEdge = useCallback(() => {
    if (isDraggingRef.current) {
      return;
    }
    const profile = getPetProfile(petIdRef.current);
    clearTimer(stateResetTimerRef);
    clearTimer(microActionTimerRef);
    clearDockTimers();
    setState("dock");

    if (hasDockSegment(profile, "appear")) {
      applyDockPhase("appear");
      dockPhaseTimerRef.current = window.setTimeout(() => {
        dockPhaseTimerRef.current = null;
        if (stateRef.current !== "dock" || dockPhaseRef.current !== "appear") {
          return;
        }
        applyDockPhase("stay");
        scheduleDockBlink();
      }, getDockPhaseDurationMs(profile, "appear") + DOCK_PHASE_TAIL_MS);
    } else {
      applyDockPhase("stay");
      scheduleDockBlink();
    }

    const now = Date.now();
    if (now - lastDockLineAtRef.current >= DOCK_LINE_COOLDOWN_MS) {
      lastDockLineAtRef.current = now;
      showBubble(pickPetLine(profile, "dock"));
    }
  }, [applyDockPhase, clearDockTimers, scheduleDockBlink, showBubble]);

  /** 立即退出贴边停靠回到待机（点击 / 拖拽 / 打开菜单等交互场景，不播消失） */
  const clearDock = useCallback(() => {
    clearDockTimers();
    applyDockPhase("stay");
    setState((prev) => (prev === "dock" ? "idle" : prev));
  }, [applyDockPhase, clearDockTimers]);

  /**
   * 播放「消失」片段后再离开停靠（回到待机）
   *
   * 返回值表示是否接管了这次离开：
   * - `true`：正在播放消失，播完由 `onDockExitComplete` 通知调用方继续后续动作；
   * - `false`：当前不在停靠状态，或角色没有消失素材，调用方应立即自行切换状态。
   */
  const beginDockExit = useCallback((): boolean => {
    if (stateRef.current !== "dock") {
      return false;
    }
    const profile = getPetProfile(petIdRef.current);
    clearDockTimers();
    if (!hasDockSegment(profile, "vanish")) {
      applyDockPhase("stay");
      setState("idle");
      return false;
    }
    applyDockPhase("vanish");
    dockPhaseTimerRef.current = window.setTimeout(() => {
      dockPhaseTimerRef.current = null;
      if (stateRef.current !== "dock") {
        return;
      }
      applyDockPhase("stay");
      setState("idle");
      onDockExitCompleteRef.current?.();
    }, getDockPhaseDurationMs(profile, "vanish") + DOCK_PHASE_TAIL_MS);
    return true;
  }, [applyDockPhase, clearDockTimers]);

  // 任何原因离开停靠（拖拽 / 入睡 / 互动 / 切换角色 / 立即退出）都要作废停靠时序，
  // 否则残留的眨眼或消失定时器会把已经离开停靠的宠物又拉回停靠阶段。
  useEffect(() => {
    if (state === "dock") {
      return;
    }
    clearDockTimers();
    if (dockPhaseRef.current !== "stay") {
      applyDockPhase("stay");
    }
  }, [state, applyDockPhase, clearDockTimers]);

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
    clearTimer(microActionTimerRef);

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

  /** 从睡眠/漫步/停靠等状态唤醒并重置闲置计时（用户交互触发的即时退出，不播消失） */
  const wakeUp = useCallback(() => {
    clearDockTimers();
    applyDockPhase("stay");
    setState((prev) =>
      prev === "sleep" || prev === "walk" || prev === "dock" ? "idle" : prev
    );
    scheduleSleep();
  }, [applyDockPhase, clearDockTimers, scheduleSleep]);

  /** 让宠物主动说出指定台词并短暂切入对应表情状态 */
  const sayLine = useCallback(
    (text: string, mood: PetState = "happy") => {
      const normalized = text.trim();
      if (!normalized) {
        return;
      }
      clearTimer(stateResetTimerRef);
      if (!isDraggingRef.current) {
        // 睡眠态只能由打盹计时器进入、由用户交互唤醒：若允许按 sleep 台词切换，
        // 这里不会挂复位定时器，宠物会永久卡在睡眠贴图上。
        setState(mood === "sleep" ? "idle" : mood);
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

  /**
   * 主动搭话：只弹台词气泡，不改变当前表情状态、不重置打盹计时
   * 打盹中被提醒时会先轻轻醒来，避免「睡着说久坐提醒」的割裂观感；
   * 醒来后按正常打盹时长重新计时，宠物会自然再次入睡。
   */
  const sayAmbientLine = useCallback(
    (text: string, durationMs?: number) => {
      const normalized = text.trim();
      if (!normalized || isDraggingRef.current) {
        return;
      }
      if (stateRef.current === "sleep") {
        setState("idle");
        scheduleSleep();
      }
      showBubble(normalized, durationMs);
    },
    [scheduleSleep, showBubble]
  );

  return {
    petId,
    profile: getPetProfile(petId),
    state,
    /** 贴边停靠当前所处阶段（出现 / 常驻 / 眨眼 / 消失） */
    dockPhase,
    bubbleText: showSpeechBubble ? bubbleText : null,
    triggerClickInteraction,
    triggerHeadPat,
    dockAtEdge,
    clearDock,
    beginDockExit,
    dismissBubble,
    setWalking,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
    sayLine,
    sayAmbientLine,
  };
}

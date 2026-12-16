import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_PET_ID,
  getDockPhaseDurationMs,
  getFormTransitionAsset,
  getPetAsset,
  getPetProfile,
  hasDockSegment,
  pickPetLine,
  resolvePetId,
} from "./petRegistry";
import type { PetDockPhase, PetForm, PetFormPhase, PetId, PetState } from "./types";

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
 * 片段是「只播一次并停在末帧」的动态 WebP，留余量让最后一帧真正绘制出来。
 */
const DOCK_PHASE_TAIL_MS = 160;
/** 形态过渡片段的兜底余量：`ended` 事件没按时到达时，最多再等这么久就按成功推进 */
const FORM_TRANSITION_TAIL_MS = 800;
/** 单次微动作给视频加载留出余量，解码异常时仍能回到待机。 */
const MICRO_ACTION_VIDEO_TAIL_MS = 1_000;
/** 人形待机随机多久后自己变成像素形态（毫秒） */
const PIXEL_SWITCH_MIN_DELAY_MS = 45_000;
const PIXEL_SWITCH_MAX_DELAY_MS = 110_000;
/** 像素待机随机多久后自行起飞（毫秒） */
const PIXEL_TAKEOFF_MIN_DELAY_MS = 8_000;
const PIXEL_TAKEOFF_MAX_DELAY_MS = 20_000;
/** 一次像素形态会话持续多久后自动恢复人形（毫秒）：期间可以起飞、落地多次 */
const PIXEL_SESSION_MIN_MS = 70_000;
const PIXEL_SESSION_MAX_MS = 150_000;

/** 所有角色共享的待机微动作（每个角色都登记了对应贴图） */
const SHARED_MICRO_ACTION_STATES: PetState[] = ["yawn", "stretch", "look"];
/**
 * 角色专属彩蛋状态：只有该角色自己声明了对应贴图时才会被抽中，
 * 因此这里可以安全地列出所有已知的彩蛋状态（不是每个角色都有）。
 */
const EXCLUSIVE_MICRO_ACTION_STATES: PetState[] = ["cool", "surprised", "snowman"];
/** 铃音祈福专属摇铃仪式的默认持续时长（毫秒） */
const BELL_RITUAL_DEFAULT_DURATION_MS = 3_600;
/** 铃音祈福气泡的最短驻留时长（毫秒），避免长签文来不及读完就消失 */
const BELL_RITUAL_MIN_BUBBLE_MS = 6_000;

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
  /**
   * 请求切换形态（人形 ↔ 像素）时的回调
   *
   * 状态机只判断「该不该切」，真正动手前必须先让 App 停掉所有会移动窗口的控制器
   * （漫步 / 贴边 / 飞行），再由 App 调回 `beginFormTransition` 开始单次播放过渡片段。
   */
  onFormSwitchRequest?: (target: PetForm) => void;
  /** 是否允许宠物随机自主切换形态（人形待机时会自己变成像素形态，反之亦然） */
  enableFormAutonomy?: boolean;
  /**
   * 角色专属设置：是否允许「自动切换像素形态」
   *
   * 与 `enableFormAutonomy` 分工不同：后者是运行期时机约束（菜单 / 气泡聊天 / 游戏兼容
   * 期间不抢跑），本项是用户偏好，关掉后只能通过右键菜单、设置页或快捷手势手动切换。
   */
  autoTransformEnabled?: boolean;
  /** 角色专属设置：是否允许「像素形态自动起飞」 */
  autoFlyEnabled?: boolean;
  /** 按状态补充的已解锁彩蛋台词池（通过 ref 读取，不重置状态机定时器） */
  extraLines?: Partial<Record<PetState, string[]>>;
  /** 互动结果回调（用于同步播放轻量音效及累计陪伴统计） */
  onInteractionOutcome?: (kind: "click" | "angry" | "pat" | "fly" | "dock") => void;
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
    onFormSwitchRequest,
    enableFormAutonomy = false,
    autoTransformEnabled = true,
    autoFlyEnabled = true,
    extraLines,
    onInteractionOutcome,
  } = options;

  const resolvedInitialPetId = resolvePetId(initialPetId);
  const [petId, setPetId] = useState<PetId>(resolvedInitialPetId);
  const [state, setState] = useState<PetState>("idle");
  /** 当前形态（人形 / 像素形态）：与具体动作状态分开建模 */
  const [form, setForm] = useState<PetForm>("human");
  /** 形态切换过渡阶段（非 none 时渲染层播放过渡片段） */
  const [formPhase, setFormPhase] = useState<PetFormPhase>("none");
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
  /** 请求切换形态的回调，实时引用避免闭包过期 */
  const onFormSwitchRequestRef = useRef<((target: PetForm) => void) | undefined>(
    onFormSwitchRequest
  );
  /** 形态与过渡阶段的实时镜像，供定时器与视频回调读取最新值 */
  const formRef = useRef<PetForm>("human");
  const formPhaseRef = useRef<PetFormPhase>("none");
  /**
   * 过渡片段令牌：每次开始切换 / 换角色 / 中断都会自增，
   * 旧的视频回调带着旧令牌回来时直接丢弃，绝不会把状态改回去。
   */
  const formTokenRef = useRef<number>(0);
  /** 过渡片段的兜底定时器（`ended` 事件没有按时到达时推进） */
  const formTimerRef = useRef<number | null>(null);
  /** 过渡目标形态：`ended` 与兜底定时器共用 */
  const formTargetRef = useRef<PetForm>("pixel");
  /** 某个角色的过渡片段加载失败后，本次运行不再反复尝试像素形态 */
  const pixelFormUnavailableRef = useRef<Set<PetId>>(new Set());
  /** 即将发起的形态切换是否属于手动触发（用于区分自动会话回切逻辑） */
  const pendingFormManualRef = useRef<boolean>(true);
  /** 当前正在过渡的形态切换是否属于手动触发 */
  const formManualRef = useRef<boolean>(true);
  /** 当前像素形态是否由用户手动切入（手动切入时不自动到点强行切回人形） */
  const pixelEnteredManuallyRef = useRef<boolean>(false);
  /** 人形 → 像素形态的截止时间（毫秒时间戳）：漫步穿插不会重置倒计时 */
  const pixelSwitchDeadlineRef = useRef<number | null>(null);
  /** 像素待机 → 起飞的截止时间（毫秒时间戳） */
  const takeoffDeadlineRef = useRef<number | null>(null);
  /** 一次像素形态会话的截止定时器（到点无论是否在飞都恢复人形） */
  const pixelSessionTimerRef = useRef<number | null>(null);
  /** 拖拽或交互阻塞期间像素会话刚好到点时挂起恢复请求，待解除阻塞后再切回人形 */
  const pendingPixelReturnRef = useRef(false);
  /** 打盹倒计时的绝对截止时间戳（毫秒），漫步/重新排期时沿用它防止重等整周期 */
  const sleepDeadlineRef = useRef<number | null>(null);
  const enableFormAutonomyRef = useRef<boolean>(enableFormAutonomy);
  const autoTransformEnabledRef = useRef<boolean>(autoTransformEnabled);
  const extraLinesRef = useRef<Partial<Record<PetState, string[]>> | undefined>(extraLines);
  const onInteractionOutcomeRef = useRef(onInteractionOutcome);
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
  onFormSwitchRequestRef.current = onFormSwitchRequest;
  formRef.current = form;
  formPhaseRef.current = formPhase;
  bubbleTextRef.current = bubbleText;
  showBubbleEnabledRef.current = showSpeechBubble;
  bubbleDurationMsRef.current = Math.max(1000, bubbleDurationSeconds * 1000);
  idleSleepSecondsRef.current = idleSleepSeconds;
  enableAngryRef.current = enableAngryReaction;
  enableMicroActionsRef.current = enableMicroActions;
  enableFormAutonomyRef.current = enableFormAutonomy;
  autoTransformEnabledRef.current = autoTransformEnabled;
  extraLinesRef.current = extraLines;
  onInteractionOutcomeRef.current = onInteractionOutcome;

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

  const scheduleSleep = useCallback(
    (preserveDeadline = false, minRetryMs = 0) => {
      clearTimer(sleepTimerRef);
      const delaySeconds = idleSleepSecondsRef.current;
      if (delaySeconds <= 0) {
        sleepDeadlineRef.current = null;
        return;
      }
      if (!preserveDeadline || sleepDeadlineRef.current === null) {
        sleepDeadlineRef.current = Date.now() + delaySeconds * 1000;
      }
      const delayMs = Math.max(minRetryMs, sleepDeadlineRef.current - Date.now());
      sleepTimerRef.current = window.setTimeout(() => {
        sleepTimerRef.current = null;
        if (isDraggingRef.current) {
          return;
        }
        // 自主漫步期间的闲置计时到期不应直接切换为睡眠：保留绝对截止时间并在短间隔后复检，
        // 漫步结束后即可自然入睡，不再重置并重等一整个打盹周期。
        if (stateRef.current === "walk") {
          scheduleSleep(true, 1000);
          return;
        }
        // 像素形态没有打盹素材，也不该在飞行时突然「睡着」：保留截止时间等待回到人形
        if (formRef.current === "pixel" || formPhaseRef.current !== "none") {
          scheduleSleep(true, 1000);
          return;
        }
        // 进入睡眠前清理残留的临时表情复位定时器，避免后续被切回待机
        sleepDeadlineRef.current = null;
        clearTimer(stateResetTimerRef);
        clearTimer(microActionTimerRef);
        const profile = getPetProfile(petIdRef.current);
        setState("sleep");
        showBubble(pickPetLine(profile, "sleep"));
      }, delayMs);
    },
    [showBubble]
  );

  /**
   * 排期一次待机微动作（打哈欠 / 伸懒腰 / 张望，以及角色专属的得意 / 惊讶 / 堆雪人）
   * 微动作由宠物自发触发，不重置无操作打盹计时器，避免「越动越不困」
   */
  const scheduleMicroAction = useCallback(() => {
    clearTimer(microActionTimerRef);
    if (!enableMicroActionsRef.current) {
      return;
    }
    // 微动作素材都是人形的，像素形态或形态过渡期间不排期
    if (formRef.current !== "human" || formPhaseRef.current !== "none") {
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
        showBubble(pickPetLine(profile, mood, extraLinesRef.current?.idle));
      }
      const asset = getPetAsset(profile, mood);
      const duration = asset.durationMs ?? (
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
      }, duration + (asset.singleShot ? MICRO_ACTION_VIDEO_TAIL_MS : 0));
    }, delay);
  }, [showBubble]);

  const finishMicroAction = useCallback((ownerPetId: PetId, mood: PetState) => {
    if (
      petIdRef.current !== ownerPetId ||
      stateRef.current !== mood ||
      formPhaseRef.current !== "none" ||
      isDraggingRef.current ||
      !getPetAsset(getPetProfile(ownerPetId), mood).singleShot
    ) {
      return;
    }
    clearTimer(stateResetTimerRef);
    setState((prev) => (prev === mood ? "idle" : prev));
  }, []);

  // 仅在待机态排期微动作：进入其它状态（漫步 / 拖拽 / 睡眠 / 互动 / 形态过渡）立即停表
  useEffect(() => {
    if (state !== "idle" || form !== "human" || formPhase !== "none") {
      clearTimer(microActionTimerRef);
      return;
    }
    scheduleMicroAction();
    return () => {
      clearTimer(microActionTimerRef);
    };
  }, [state, form, formPhase, scheduleMicroAction, enableMicroActions]);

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
      sleepDeadlineRef.current = null;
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
      clearTimer(dockPhaseTimerRef);
      clearTimer(dockBlinkTimerRef);
      clearTimer(formTimerRef);
      clearTimer(pixelSessionTimerRef);
      sleepDeadlineRef.current = null;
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

    const profile = getPetProfile(petIdRef.current);
    clearTimer(stateResetTimerRef);

    // 像素形态没有人形表情素材：点一下只说句话，不切换成 happy / angry 表情，
    // 否则会突然冒出人形贴图，破坏两种形态的分离。
    if (formRef.current === "pixel" || formPhaseRef.current !== "none") {
      showBubble(pickPetLine(profile, "pixelIdle", extraLinesRef.current?.idle));
      onInteractionOutcomeRef.current?.("click");
      return;
    }

    const nextState: PetState =
      enableAngryRef.current && recent.length >= CLICK_BURST_THRESHOLD ? "angry" : "happy";
    setState(nextState);
    showBubble(
      pickPetLine(
        profile,
        nextState,
        nextState === "happy" ? extraLinesRef.current?.happy ?? extraLinesRef.current?.idle : undefined
      )
    );
    onInteractionOutcomeRef.current?.(nextState === "angry" ? "angry" : "click");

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

    if (formRef.current === "pixel" || formPhaseRef.current !== "none") {
      showBubble(pickPetLine(profile, "pat", extraLinesRef.current?.pat));
      onInteractionOutcomeRef.current?.("pat");
      return;
    }

    setState("pat");
    showBubble(pickPetLine(profile, "pat", extraLinesRef.current?.pat));
    onInteractionOutcomeRef.current?.("pat");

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

  /** 当前形态下的「待机」状态：像素形态用 `pixelIdle`，人形用 `idle` */
  const idleState = useCallback(
    (): PetState => (formRef.current === "pixel" ? "pixelIdle" : "idle"),
    []
  );

  /** 清理所有形态相关定时器（过渡兜底 / 截止排期 / 会话截止） */
  const clearFormTimers = useCallback(() => {
    clearTimer(formTimerRef);
    clearTimer(pixelSessionTimerRef);
    pendingPixelReturnRef.current = false;
    pixelSwitchDeadlineRef.current = null;
    takeoffDeadlineRef.current = null;
  }, []);

  /**
   * 立刻中止形态过渡并回到人形
   *
   * 令牌自增让旧片段迟到的 `ended` / `error` 回调失效——拖拽、换角色、用户点击
   * 打断过渡时都必须走这里，否则旧视频回调会把状态改回过渡目标。
   */
  const abortFormTransition = useCallback(() => {
    formTokenRef.current += 1;
    clearTimer(formTimerRef);
    pendingPixelReturnRef.current = false;
    pendingFormManualRef.current = true;
    formManualRef.current = true;
    pixelEnteredManuallyRef.current = false;
    formPhaseRef.current = "none";
    setFormPhase("none");
    formRef.current = "human";
    setForm("human");
  }, []);

  /**
   * 过渡片段结束（`ended` 事件 / 兜底超时 / 加载失败）后落定形态
   *
   * 成功则进入目标形态的待机；失败一律退回人形并标记该角色本次运行不再尝试像素形态，
   * 避免反复播放一段加载不出来的视频。
   */
  const finishFormTransition = useCallback(
    (token: number, ok: boolean) => {
      if (token !== formTokenRef.current || formPhaseRef.current === "none") {
        // 旧片段的回调或已经落定：直接丢弃，保证幂等
        return;
      }
      // 落定即递增令牌，防止 ended + error + 兜底定时器重复触发
      formTokenRef.current += 1;
      clearTimer(formTimerRef);
      pendingPixelReturnRef.current = false;
      const target: PetForm = ok ? formTargetRef.current : "human";
      if (!ok) {
        pixelFormUnavailableRef.current.add(petIdRef.current);
      }
      formPhaseRef.current = "none";
      setFormPhase("none");
      formRef.current = target;
      setForm(target);
      setState(target === "pixel" ? "pixelIdle" : "idle");

      clearTimer(pixelSessionTimerRef);
      if (target === "pixel") {
        const enteredManually = formManualRef.current;
        pixelEnteredManuallyRef.current = enteredManually;
        const profile = getPetProfile(petIdRef.current);
        showBubble(pickPetLine(profile, "pixelIdle"));
        // 仅当由自主行为切入像素形态且允许自动变身时才排期自动恢复人形；
        // 手动切换或关闭自动变身时，不再到点强行切回，保持用户当前选择的形态。
        if (!enteredManually && autoTransformEnabledRef.current) {
          const sessionMs =
            PIXEL_SESSION_MIN_MS +
            Math.floor(Math.random() * (PIXEL_SESSION_MAX_MS - PIXEL_SESSION_MIN_MS));
          pixelSessionTimerRef.current = window.setTimeout(() => {
            pixelSessionTimerRef.current = null;
            if (
              formRef.current !== "pixel" ||
              formPhaseRef.current !== "none" ||
              pixelEnteredManuallyRef.current ||
              !autoTransformEnabledRef.current
            ) {
              return;
            }
            // 正在拖拽或有菜单 / 气泡聊天 / 游戏兼容等交互阻塞时挂起，待解除后再切换
            if (isDraggingRef.current || !enableFormAutonomyRef.current) {
              pendingPixelReturnRef.current = true;
              return;
            }
            setState((prev) => (prev === "pixelFly" ? "pixelIdle" : prev));
            onFormSwitchRequestRef.current?.("human");
          }, sessionMs);
        }
      } else {
        pixelEnteredManuallyRef.current = false;
      }
      scheduleSleep();
    },
    [scheduleSleep, showBubble]
  );

  /**
   * 开始一次形态过渡（由 App 在所有移动控制器停掉之后调用）
   *
   * 过渡期间把状态置为待机、清空所有动作定时器，保证窗口不会被漫步 / 飞行继续推动。
   */
  const beginFormTransition = useCallback(
    (target: PetForm): boolean => {
      const profile = getPetProfile(petIdRef.current);
      if (!profile.supportsPixelForm) {
        return false;
      }
      if (formRef.current === target || formPhaseRef.current !== "none") {
        return false;
      }
      if (target === "pixel" && pixelFormUnavailableRef.current.has(petIdRef.current)) {
        return false;
      }
      const phase: PetFormPhase = target === "pixel" ? "toPixel" : "toHuman";
      const segment = getFormTransitionAsset(profile, phase);
      if (!segment) {
        return false;
      }

      const isManual = pendingFormManualRef.current;
      pendingFormManualRef.current = true;
      clearFormTimers();
      clearTimer(stateResetTimerRef);
      clearTimer(microActionTimerRef);
      clearTimer(sleepTimerRef);
      clearDockTimers();

      formTokenRef.current += 1;
      const token = formTokenRef.current;
      formManualRef.current = isManual;
      formTargetRef.current = target;
      formPhaseRef.current = phase;
      setFormPhase(phase);
      setState(idleState());
      setDockPhase("stay");
      dockPhaseRef.current = "stay";

      // 兜底：`ended` 没来（视频解码卡住等）也要能推进，不让宠物卡在过渡里
      formTimerRef.current = window.setTimeout(() => {
        finishFormTransition(token, true);
      }, Math.max(600, segment.durationMs ?? 2_400) + FORM_TRANSITION_TAIL_MS);
      return true;
    },
    [clearDockTimers, clearFormTimers, finishFormTransition, idleState]
  );

  /**
   * 请求切换形态
   *
   * 状态机只判断「该不该切」；真正动手前必须由 App 停掉漫步 / 贴边 / 飞行，
   * 因此这里只发请求，等 App 调 `beginFormTransition` 才真正开始播放。
   */
  const requestFormSwitch = useCallback((target: PetForm, manual = true): boolean => {
    const profile = getPetProfile(petIdRef.current);
    if (!profile.supportsPixelForm) {
      return false;
    }
    if (formRef.current === target || formPhaseRef.current !== "none") {
      return false;
    }
    if (target === "pixel" && pixelFormUnavailableRef.current.has(petIdRef.current)) {
      return false;
    }
    pendingFormManualRef.current = manual;
    onFormSwitchRequestRef.current?.(target);
    return true;
  }, []);

  /** 开始飞行（仅像素形态、且当前在像素待机时有效） */
  const startFlying = useCallback((): boolean => {
    if (formRef.current !== "pixel" || formPhaseRef.current !== "none") {
      return false;
    }
    if (stateRef.current !== "pixelIdle" || isDraggingRef.current) {
      return false;
    }
    takeoffDeadlineRef.current = null;
    clearTimer(stateResetTimerRef);
    setState("pixelFly");
    onInteractionOutcomeRef.current?.("fly");
    return true;
  }, []);

  /** 停止飞行，回到像素待机 */
  const stopFlying = useCallback(() => {
    takeoffDeadlineRef.current = null;
    setState((prev) => (prev === "pixelFly" ? "pixelIdle" : prev));
  }, []);

  /**
   * 随机自主行为：人形待机久了变成像素形态，像素待机久了起飞
   *
   * 用「截止时间 + 轮询」而不是一次性定时器：人形待机被打断（自主漫步、用户交互、
   * 打盹）时倒计时**不重置**，等下次真正待机且已到点才切换；否则每次漫步都会清掉
   * 计时器，宠物永远等不到安静 45 秒，形态根本切不过去。
   * 恢复人形由像素形态会话的截止定时器负责。
   */
  useEffect(() => {
    if (!enableFormAutonomy) {
      return;
    }
    const randomDelay = (min: number, max: number) =>
      min + Math.floor(Math.random() * (max - min));

    const tick = () => {
      const profile = getPetProfile(petIdRef.current);
      if (!profile.supportsPixelForm || pixelFormUnavailableRef.current.has(petIdRef.current)) {
        return;
      }
      if (formPhaseRef.current !== "none" || isDraggingRef.current) {
        return;
      }
      const now = Date.now();

      if (formRef.current === "human") {
        takeoffDeadlineRef.current = null;
        // 用户关闭了「自动切换像素形态」：不再排期，只能通过右键菜单、设置页或快捷手势手动切换
        if (!autoTransformEnabled) {
          pixelSwitchDeadlineRef.current = null;
          return;
        }
        if (pixelSwitchDeadlineRef.current === null) {
          pixelSwitchDeadlineRef.current =
            now + randomDelay(PIXEL_SWITCH_MIN_DELAY_MS, PIXEL_SWITCH_MAX_DELAY_MS);
          return;
        }
        // 只有真正安静时（待机或打盹）才切：漫步 / 拖拽期间继续等，但倒计时不再重置。
        // 打盹也算：否则「打盹时间 < 切换倒计时」的配置下人形永远等不到安静 45 秒，
        // 形态根本切不过去（宠物会先睡着）。
        const quiet = stateRef.current === "idle" || stateRef.current === "sleep";
        if (now >= pixelSwitchDeadlineRef.current && quiet) {
          pixelSwitchDeadlineRef.current = null;
          requestFormSwitch("pixel", false);
        }
        return;
      }

      pixelSwitchDeadlineRef.current = null;
      if (stateRef.current !== "pixelIdle") {
        takeoffDeadlineRef.current = null;
        return;
      }
      // 用户关闭了「自动起飞」：停在像素待机，不再排期
      if (!autoFlyEnabled) {
        takeoffDeadlineRef.current = null;
        return;
      }
      if (takeoffDeadlineRef.current === null) {
        takeoffDeadlineRef.current =
          now + randomDelay(PIXEL_TAKEOFF_MIN_DELAY_MS, PIXEL_TAKEOFF_MAX_DELAY_MS);
        return;
      }
      if (now >= takeoffDeadlineRef.current) {
        takeoffDeadlineRef.current = null;
        startFlying();
      }
    };

    const timer = window.setInterval(tick, 2_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [
      enableFormAutonomy,
      autoTransformEnabled,
      autoFlyEnabled,
      petId,
      requestFormSwitch,
      startFlying,
    ]);

  // 关闭自动变身时作废像素会话恢复定时器；交互阻塞解除后补发挂起的自动回切
  useEffect(() => {
    if (!autoTransformEnabled) {
      clearTimer(pixelSessionTimerRef);
      pendingPixelReturnRef.current = false;
      return;
    }
    if (
      enableFormAutonomy &&
      pendingPixelReturnRef.current &&
      !pixelEnteredManuallyRef.current &&
      formRef.current === "pixel" &&
      formPhaseRef.current === "none" &&
      !isDraggingRef.current
    ) {
      pendingPixelReturnRef.current = false;
      setState((prev) => (prev === "pixelFly" ? "pixelIdle" : prev));
      onFormSwitchRequestRef.current?.("human");
    }
  }, [enableFormAutonomy, autoTransformEnabled]);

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
    // 贴边停靠是人形漫步的行为：像素形态与形态过渡期间不允许进入
    if (formRef.current !== "human" || formPhaseRef.current !== "none") {
      return;
    }
    const profile = getPetProfile(petIdRef.current);
    clearTimer(stateResetTimerRef);
    clearTimer(microActionTimerRef);
    clearDockTimers();
    stateRef.current = "dock";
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
      showBubble(pickPetLine(profile, "dock", extraLinesRef.current?.idle));
    }
    onInteractionOutcomeRef.current?.("dock");
  }, [applyDockPhase, clearDockTimers, scheduleDockBlink, showBubble]);

  /** 立即退出贴边停靠回到待机（点击 / 拖拽 / 打开菜单等交互场景，不播消失） */
  const clearDock = useCallback(() => {
    clearDockTimers();
    applyDockPhase("stay");
    setState((prev) => (prev === "dock" ? idleState() : prev));
  }, [applyDockPhase, clearDockTimers, idleState]);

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
      setState(idleState());
      return false;
    }
    applyDockPhase("vanish");
    dockPhaseTimerRef.current = window.setTimeout(() => {
      dockPhaseTimerRef.current = null;
      if (stateRef.current !== "dock") {
        return;
      }
      applyDockPhase("stay");
      setState(idleState());
      onDockExitCompleteRef.current?.();
    }, getDockPhaseDurationMs(profile, "vanish") + DOCK_PHASE_TAIL_MS);
    return true;
  }, [applyDockPhase, clearDockTimers, idleState]);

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
        // 漫步是人形行为：像素形态与形态过渡期间一律拒绝，避免两种形态的控制器打架
        if (formRef.current !== "human" || formPhaseRef.current !== "none") {
          return;
        }
        clearTimer(stateResetTimerRef);
        stateRef.current = "walk";
        setState("walk");
        if (speak) {
          const profile = getPetProfile(petIdRef.current);
          showBubble(pickPetLine(profile, "walk"));
        }
      } else {
        const wasWalking = stateRef.current === "walk";
        if (wasWalking) {
          stateRef.current = idleState();
        }
        setState((prev) => (prev === "walk" ? idleState() : prev));
        if (wasWalking && sleepDeadlineRef.current !== null) {
          scheduleSleep(true);
        }
      }
    },
    [idleState, scheduleSleep, showBubble]
  );

  /** 进入拖拽状态（拖拽打断形态过渡：立刻回到人形，旧视频回调随之失效） */
  const beginDrag = useCallback(() => {
    if (formPhaseRef.current !== "none") {
      abortFormTransition();
    }
    isDraggingRef.current = true;
    clearTimer(stateResetTimerRef);
    clearTimer(sleepTimerRef);
    clearTimer(microActionTimerRef);
    pixelSwitchDeadlineRef.current = null;
    takeoffDeadlineRef.current = null;

    const profile = getPetProfile(petIdRef.current);
    setState("drag");
    showBubble(pickPetLine(profile, "drag"));
  }, [abortFormTransition, showBubble]);

  /** 结束拖拽并回到待机状态 */
  const endDrag = useCallback(() => {
    if (!isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = false;
    setState(idleState());
    if (pendingPixelReturnRef.current) {
      pendingPixelReturnRef.current = false;
      if (
        formRef.current === "pixel" &&
        formPhaseRef.current === "none" &&
        !pixelEnteredManuallyRef.current &&
        autoTransformEnabledRef.current &&
        enableFormAutonomyRef.current
      ) {
        onFormSwitchRequestRef.current?.("human");
      }
    }
    scheduleSleep();
  }, [idleState, scheduleSleep]);

  /** 切换当前展示的宠物角色（silent=true 时不重复播报欢迎台词） */
  const switchPet = useCallback(
    (nextPetId: PetId, silent = false) => {
      const resolvedNextPetId = resolvePetId(nextPetId);
      if (petIdRef.current === resolvedNextPetId && silent) {
        return;
      }
      clickTimestampsRef.current = [];
      clearTimer(stateResetTimerRef);
      // 换角色必须彻底重置形态：令牌自增让旧过渡片段的回调失效，
      // 否则上一个角色的视频播完会把新角色拉成像素形态。
      abortFormTransition();
      clearFormTimers();
      clearDockTimers();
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
    [abortFormTransition, clearDockTimers, clearFormTimers, scheduleSleep, showBubble]
  );

  /** 从睡眠/漫步/停靠等状态唤醒并重置闲置计时（用户交互触发的即时退出，不播消失） */
  const wakeUp = useCallback(() => {
    clearDockTimers();
    applyDockPhase("stay");
    setState((prev) =>
      prev === "sleep" || prev === "walk" || prev === "dock" ? idleState() : prev
    );
    scheduleSleep();
  }, [applyDockPhase, clearDockTimers, idleState, scheduleSleep]);

  /** 让宠物主动说出指定台词并短暂切入对应表情状态 */
  const sayLine = useCallback(
    (text: string, mood: PetState = "happy") => {
      const normalized = text.trim();
      if (!normalized) {
        return;
      }
      clearTimer(stateResetTimerRef);
      if (!isDraggingRef.current) {
        // 像素形态没有对应表情素材：只说话，不切人形表情；像素飞行时保持飞行状态不强行降落
        const pixelMood = formRef.current === "pixel" || formPhaseRef.current !== "none";
        // 睡眠态只能由打盹计时器进入、由用户交互唤醒：若允许按 sleep 台词切换，
        // 这里不会挂复位定时器，宠物会永久卡在睡眠贴图上。
        const appliedMood: PetState = pixelMood
          ? formRef.current === "pixel" &&
            formPhaseRef.current === "none" &&
            stateRef.current === "pixelFly"
            ? "pixelFly"
            : idleState()
          : mood === "sleep"
            ? "idle"
            : mood;
        setState(appliedMood);
        if (!pixelMood && mood !== "idle" && mood !== "sleep") {
          const asset = getPetAsset(getPetProfile(petIdRef.current), mood);
          const duration = asset.singleShot
            ? (asset.durationMs ?? 2_400) + MICRO_ACTION_VIDEO_TAIL_MS
            : 2_400;
          stateResetTimerRef.current = window.setTimeout(() => {
            if (!isDraggingRef.current) {
              setState((prev) => (prev === mood ? "idle" : prev));
            }
            stateResetTimerRef.current = null;
          }, duration);
        }
      }
      showBubble(normalized);
      scheduleSleep();
    },
    [idleState, scheduleSleep, showBubble]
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
        setState(idleState());
        scheduleSleep();
      }
      showBubble(normalized, durationMs);
    },
    [idleState, scheduleSleep, showBubble]
  );

  /**
   * 绯雪专属「铃音祈福」仪式动作：切入摇铃姿态（缺少素材时回退 happy）并播报签文气泡
   */
  const triggerBellRitual = useCallback(
    (lineText: string, durationMs = BELL_RITUAL_DEFAULT_DURATION_MS) => {
      if (isDraggingRef.current) {
        return;
      }
      clearDockTimers();
      applyDockPhase("stay");
      clearTimer(stateResetTimerRef);
      clearTimer(microActionTimerRef);

      const profile = getPetProfile(petIdRef.current);
      const ritualState: PetState = profile.assets.bell ? "bell" : "happy";
      stateRef.current = ritualState;
      setState(ritualState);

      const normalized = lineText.trim() || pickPetLine(profile, "bell");
      const targetBubbleMs = Math.max(bubbleDurationMsRef.current, BELL_RITUAL_MIN_BUBBLE_MS);
      showBubble(normalized, targetBubbleMs);

      const holdMs = Math.max(1_200, durationMs);
      stateResetTimerRef.current = window.setTimeout(() => {
        if (!isDraggingRef.current) {
          setState((prev) => (prev === ritualState ? idleState() : prev));
        }
        stateResetTimerRef.current = null;
      }, holdMs);

      scheduleSleep();
    },
    [applyDockPhase, clearDockTimers, idleState, scheduleSleep, showBubble]
  );

  return {
    petId,
    profile: getPetProfile(petId),
    state,
    /** 当前形态（人形 / 像素形态） */
    form,
    /** 形态过渡阶段（非 none 时渲染层播放过渡片段） */
    formPhase,
    /**
     * 当前过渡片段的令牌：渲染层把它带回 `finishFormTransition`，
     * 旧片段迟到的 `ended` / `error` 会因令牌不匹配被丢弃。
     */
    formToken: formTokenRef.current,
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
    triggerBellRitual,
    finishMicroAction,
    /** 形态：请求切换 / 开始过渡 / 过渡结束 / 中断 / 起飞 / 降落 */
    requestFormSwitch,
    beginFormTransition,
    finishFormTransition,
    abortFormTransition,
    startFlying,
    stopFlying,
  };
}

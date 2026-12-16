import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PetContextMenu } from "./components/PetContextMenu";
import { PetSprite } from "./components/PetSprite";
import { SpeechBubble } from "./components/SpeechBubble";
import {
  MAX_CONTEXT_MESSAGES,
  appendChatMessages,
  createMessageId,
  loadChatHistory,
  normalizeChatErrorText,
} from "./core/chatHistory";
import {
  getDockEdgeAnchor,
  getDockSegmentAsset,
  getPetProfile,
  resolveRenderAsset,
  shouldFlipForDock,
  shouldFlipForWalk,
} from "./core/petRegistry";
import {
  getPetFeatureBoolean,
  getPetFeatureNumber,
  getPetFeatureString,
  isPetFeatureRuntimeReady,
  useCatalogConsistent,
} from "./core/petFeatures";
import { formatCountdownClock } from "./core/frostBell";
import { useFrostBell } from "./core/useFrostBell";
import {
  createEmptyPetCompanionStats,
  detectCompanionUpgrade,
  getCompanionBondProgress,
  getLocalDateKey,
  getUnlockedBonusLines,
} from "./core/companion";
import { playPetSound } from "./core/petAudio";
import { formatCountdownCapsule } from "./core/reminders";
import { useEnvContext } from "./core/useEnvContext";
import { useReminders } from "./core/useReminders";
import { useCursorLook } from "./core/useCursorLook";
import { useProactiveChat } from "./core/useProactiveChat";
import { useBubbleChatMirror, type ActiveBubbleChatRequest } from "./core/useBubbleChatMirror";
import {
  extractLatestTurnPreview,
  layoutBoxToInteractiveRect,
  measureLayoutBox,
  resolveAssetVisualBounds,
  unionRects,
} from "./core/overlayLayout";
import { planFlightStep, type FlightBounds, type FlightVector } from "./core/flightController";
import {
  shouldApplyRemoteMenuClosed,
  shouldDismissMenuOnPointerDown,
  type MenuAnchorRect,
} from "./core/menuLayout";
import {
  EMPTY_BUBBLE_MIRROR,
  type BubbleMirrorState,
} from "./core/bubbleMirror";
import {
  buildPetMaskRects,
  isPointInPetMask,
  loadPetAlphaMask,
  maskContentRect,
  watchPetImageAlphaMask,
  watchPetVideoAlphaMask,
  type PetAlphaMask,
  type PetMaskRect,
} from "./core/petHitMask";
import {
  INITIAL_PET_CLICK_SEQUENCE,
  isDoubleClickConfirmed,
  isPixelFormToggleGesture,
  resolvePetClick,
  type PetClickSequence,
} from "./core/petGesture";
import { type ScreenFrameCache } from "./core/screenView";
import { attachScreenFrameForLatestUserMessage } from "./core/screenViewRelay";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ChatMessage,
  type ChatRequestMessage,
  type CompanionProfile,
  type CompanionProfileSnapshot,
  type ContextMenuAction,
  type ContextMenuLayout,
  type ContextMenuSnapshot,
  type ContextSettings,
  type InteractiveRect,
  type MoveStepOutcome,
  type PetAssetConfig,
  type PetForm,
  type PetId,
  type ReminderSettings,
  type SoundSettings,
  type WalkSpeed,
} from "./core/types";
import {
  EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX,
  IDLE_EDGE_CHECK_MAX_MS,
  IDLE_EDGE_CHECK_MIN_MS,
  isEdgeDockCooldownElapsed,
  resolveDockInwardDirection,
  shouldTriggerEdgeDock,
  type EdgeDockTrigger,
} from "./core/edgeDocking";
import { usePetStateMachine } from "./core/usePetStateMachine";
import {
  cancelLlmChat,
  clampWindowPosition,
  closeContextMenuWindow,
  emitPixelFormRuntimeState,
  exitApp,
  getCompanionProfile,
  getPetVisibility,
  getSettings,
  getPetEdgeProximity,
  getSystemDoubleClickMs,
  isPrimaryMouseButtonDown,
  isTauriRuntime,
  openChatWindow,
  openContextMenuWindow,
  openSettingsWindow,
  recordCompanionEvent,
  resetPetPosition,
  saveCurrentPetPosition,
  sendLlmChat,
  setAlwaysOnTopEnabled,
  setAutoWalkEnabled as setAutoWalkEnabledRemote,
  setBubbleChatOpen as setBubbleChatOpenRemote,
  setCurrentPet,
  setDraggingState,
  setLockPosition as setLockPositionRemote,
  setPassthroughLocked,
  startWindowDragging,
  stepPetMove,
  stepPetWalk,
  dockPetToEdge,
  subscribeBubbleChatClosed,
  subscribeChatDelta,
  subscribeChatReplyBubble,
  subscribeCompanionProfileChanged,
  subscribeContextMenuAction,
  subscribeContextMenuClosed,
  subscribeGameCompatChanged,
  subscribeMainWindowResized,
  subscribePetVisibilityChanged,
  subscribePixelFormCommand,
  subscribePixelFormStateRequest,
  subscribeSettingsChanged,
  subscribeTrayEvents,
  subscribeWindowBlurred,
  subscribeWindowMoved,
  togglePetVisibility,
  updateContextMenuState,
  updateInteractiveRects,
  updatePetVisualBounds,
  updateWindowContentBounds,
  verifyCatalogConsistency,
} from "./core/windowController";

import {
  CHAT_OPEN_GUARD_MS,
  DEFAULT_DOUBLE_CLICK_MS,
  DOCK_ALIGN_MAX_ATTEMPTS,
  DOUBLE_CLICK_SETTLE_MS,
  DRAG_SETTLE_DEBOUNCE_MS,
  DRAG_THRESHOLD_PX,
  FLIGHT_SESSION_MAX_MS,
  FLIGHT_SESSION_MIN_MS,
  FLIGHT_TICK_MS,
  LONG_PRESS_DURATION_MS,
  MAX_DOUBLE_CLICK_MS,
  MIN_DOUBLE_CLICK_MS,
  WALK_POSITION_PERSIST_INTERVAL_MS,
  WALK_STEP_CONFIG,
} from "./core/petTiming";


/**
 * 主宠物窗口（组合根）
 *
 * 这里保留的是必须彼此直接协作的部分：舞台布局、手势与拖拽、漫步 / 停靠 / 飞行编排、
 * 气泡聊天输入与请求编排、右键菜单状态。纯逻辑与独立关注点已按职责抽出，改动优先落到对应模块：
 *
 * - core/overlayLayout.ts       布局盒与上报矩形换算（热区 / 轮廓 / 内容并集共用一套口径）
 * - core/petTiming.ts           时序与手势参数（拖拽、双击、长按、漫步档位、飞行节拍）
 * - core/useCursorLook.ts       视线跟随（rAF 合并 + 桌面轮询 / 预览降级）
 * - core/useProactiveChat.ts    空闲主动搭话（计时、打扰场景跳过、台词去重）
 * - core/useBubbleChatMirror.ts 跨窗口气泡镜像（历史落盘 + 实时增量 → 同一展示态）
 * - core/usePetStateMachine.ts  行为状态机（状态、微动作、形态过渡令牌）
 * - core/flightController.ts    飞行航路与加减速纯函数
 * - core/petHitMask.ts          按当前帧 alpha 采样命中轮廓与热区
 *
 * 未抽出的两块（热区上报 syncInteractiveRects、启动订阅 effect）依赖 20+ 个互相咬合的 ref 与
 * setter，抽取会退化成 god props，风险高于收益；若将来要动，建议先引入显式状态容器
 * （context / store）再拆，而不是继续加参数。
 */
/** 后端主动收起菜单通知到达主窗口后，同一轮左键落点点击防穿透保护窗（毫秒） */
const MENU_REMOTE_DISMISS_CLICK_GUARD_MS = 120;

export function App() {
  const [scale, setScale] = useState<number>(DEFAULT_APP_SETTINGS.scale);
  const [opacity, setOpacity] = useState<number>(DEFAULT_APP_SETTINGS.opacity);
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(DEFAULT_APP_SETTINGS.alwaysOnTop);
  const [passthroughLocked, setPassthroughLockedState] = useState<boolean>(
    DEFAULT_APP_SETTINGS.passthroughLocked
  );
  const [showSpeechBubble, setShowSpeechBubble] = useState<boolean>(
    DEFAULT_APP_SETTINGS.showSpeechBubble
  );
  const [bubbleDurationSeconds, setBubbleDurationSeconds] = useState<number>(
    DEFAULT_APP_SETTINGS.bubbleDurationSeconds
  );
  const [idleSleepSeconds, setIdleSleepSeconds] = useState<number>(
    DEFAULT_APP_SETTINGS.idleSleepSeconds
  );
  const [enableAngryReaction, setEnableAngryReaction] = useState<boolean>(
    DEFAULT_APP_SETTINGS.enableAngryReaction
  );
  const [edgeBehavior, setEdgeBehavior] = useState(DEFAULT_APP_SETTINGS.edgeBehavior);
  /** 贴边停靠时靠住的一侧（仅影响倚靠动画方向） */
  const [dockEdge, setDockEdge] = useState<"left" | "right" | null>(null);
  const [proactiveChatSeconds, setProactiveChatSeconds] = useState<number>(
    DEFAULT_APP_SETTINGS.proactiveChatSeconds
  );
  const [rememberPosition, setRememberPosition] = useState<boolean>(
    DEFAULT_APP_SETTINGS.rememberPosition
  );
  const [lockPosition, setLockPosition] = useState<boolean>(DEFAULT_APP_SETTINGS.lockPosition);
  const [flipHorizontal, setFlipHorizontal] = useState<boolean>(
    DEFAULT_APP_SETTINGS.flipHorizontal
  );
  const [autoWalkEnabled, setAutoWalkEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoWalkEnabled
  );
  const [walkSpeed, setWalkSpeed] = useState<WalkSpeed>(DEFAULT_APP_SETTINGS.walkSpeed);
  const [llmEnabled, setLlmEnabled] = useState<boolean>(DEFAULT_APP_SETTINGS.llm.enabled);
  const [llmConfigured, setLlmConfigured] = useState<boolean>(false);
  const [screenViewEnabled, setScreenViewEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.llm.screenViewEnabled
  );
  const [soundSettings, setSoundSettings] = useState<SoundSettings>(
    DEFAULT_APP_SETTINGS.sound
  );
  const [reminderSettings, setReminderSettings] = useState<ReminderSettings>(
    DEFAULT_APP_SETTINGS.reminders
  );
  const [contextSettings, setContextSettings] = useState<ContextSettings>(
    DEFAULT_APP_SETTINGS.context
  );
  const [petVisible, setPetVisible] = useState<boolean>(true);
  const [companionProfile, setCompanionProfile] = useState<CompanionProfile>({
    schemaVersion: 1,
    pets: {},
  });
  const [trackedCompanionPetId, setTrackedCompanionPetId] = useState<PetId>(
    DEFAULT_APP_SETTINGS.petId
  );
  const [gameCompatActive, setGameCompatActive] = useState<boolean>(false);
  /**
   * 当前角色专属功能的设置切片
   *
   * 后端只投影当前角色的数据，所以这里不需要按 petId 再分一层；
   * 切角后广播会带上新角色的切片，直接覆盖即可。
   */
  const [petFeatures, setPetFeatures] = useState<Record<string, Record<string, unknown>>>(
    DEFAULT_APP_SETTINGS.petFeatures
  );
  const [bubbleChatOpen, setBubbleChatOpen] = useState<boolean>(false);
  const [bubbleInput, setBubbleInput] = useState<string>("");
  const [bubbleLastUserText, setBubbleLastUserText] = useState<string>("");
  const [bubbleReplyText, setBubbleReplyText] = useState<string>("");
  const [bubbleStreaming, setBubbleStreaming] = useState<boolean>(false);
  const [bubbleErrorText, setBubbleErrorText] = useState<string | null>(null);
  /** 启动期目录版本不一致 / 配置读盘告警，独立于普通台词气泡，防止切角后被覆盖 */
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  /** 气泡内非致命轻提示（如看屏降级纯文本、回复截断或历史落盘失败），与阻断错误/重试分离 */
  const [bubbleNoticeText, setBubbleNoticeText] = useState<string | null>(null);
  const [walkDirection, setWalkDirection] = useState<-1 | 1 | null>(null);
  const [menuState, setMenuState] = useState<{
    open: boolean;
    x: number;
    y: number;
    requestSeq: number;
  }>({
    open: false,
    x: 0,
    y: 0,
    requestSeq: 0,
  });
  /**
   * 右键菜单展开布局（后端按屏幕空间决定菜单放在角色哪一侧）
   *
   * 为 null 表示尚未拿到布局：此时不渲染菜单，避免菜单先盖住角色再跳位。
   */
  const [menuLayout, setMenuLayout] = useState<ContextMenuLayout | null>(null);

  /**
   * 右键菜单的「期望打开状态」
   *
   * 打开/关闭都要发起异步 IPC，快速连点右键时会出现「旧会话的异步回调晚于新会话返回」：
   * 异步回调只允许按这个**最新意图**收尾，防止过时打开请求把刚关闭的弹窗重新显示。
   */
  const menuOpenDesiredRef = useRef(false);
  /** 右键菜单异步开合会话序号，用于丢弃旧会话迟到的缩放回调 */
  const menuSessionRef = useRef<number>(0);
  /** 与 React 状态同步递进的右键菜单请求序号，用于过滤迟到的后端关闭通知 */
  const menuRequestSeqRef = useRef<number>(0);
  /** 最近一次被后端主动关闭（如独立菜单失焦）收起时的时间戳，防止同一次左键点击穿透成拖拽/点击互动 */
  const menuClosedByRemoteAtRef = useRef<number>(0);
  /**
   * 正在进行中的「气泡聊天展开/收起」后端同步 Promise
   *
   * 气泡聊天展开时直接右键宠物会同时触发收起气泡与展开菜单；菜单侧先等待气泡收起完成
   * 再读取角色轮廓并打开独立菜单弹窗，避免读到气泡展开态（280×440）的旧坐标。
   */
  const pendingBubbleSyncRef = useRef<Promise<void> | null>(null);
  /** 独立菜单弹窗动作回调实时镜像，避免重复注册跨窗口事件监听 */
  const menuActionHandlerRef = useRef<(action: ContextMenuAction) => void>(() => {});

  /** 离开贴边后要接着起步的漫步参数（「消失」片段播放期间暂存） */
  const pendingDockWalkRef = useRef<{ direction: -1 | 1; speak: boolean } | null>(null);
  /** 立即起步一次漫步的入口，由漫步调度 effect 注入 */
  const startWalkNowRef = useRef<(direction: -1 | 1, speak: boolean) => void>(() => {});
  /** 停靠落位用的常驻轮廓加载中标记，避免同一贴图重复发起采样 */
  const dockStayMaskLoadingRef = useRef<string | null>(null);
  /** 开始形态过渡的入口，由状态机注入（供「请求切换形态」回调使用） */
  const beginFormTransitionRef = useRef<(target: PetForm) => boolean>(() => false);
  /** 立即退出贴边的入口，由状态机注入到形态切换流程里 */
  const clearDockRef = useRef<() => void>(() => {});

  /** 停靠贴边对齐的逐帧重试句柄（停靠贴图轮廓未就绪时按帧重试，不用固定延时） */
  const dockAlignRafRef = useRef<number | null>(null);
  /** 停靠落位会话令牌：用于作废已退出停靠或被新请求取代的异步重试 */
  const dockSessionTokenRef = useRef<number>(0);
  const cancelDockAlign = useCallback(() => {
    dockSessionTokenRef.current += 1;
    if (dockAlignRafRef.current !== null) {
      window.cancelAnimationFrame(dockAlignRafRef.current);
      dockAlignRafRef.current = null;
    }
  }, []);

  /** 「消失」播完、宠物已缩回边缘：如果这次离场是为了继续漫步，就立即起步 */
  const handleDockExitComplete = useCallback(() => {
    const pending = pendingDockWalkRef.current;
    pendingDockWalkRef.current = null;
    if (!pending || isDraggingRef.current) {
      return;
    }
    startWalkNowRef.current(pending.direction, pending.speak);
  }, []);

  /**
   * 状态机请求切换形态：先用「停掉所有会移动窗口的控制器」，再单次播放过渡片段
   *
   * 漫步与贴边由这里停掉；飞行由状态机在过渡开始时把状态置回待机而自然停下
   * （App 的飞行 effect 依赖 state，会立刻清理挂起的步进）。
   */
  const handleFormSwitchRequest = useCallback(
    (target: PetForm) => {
      cancelAllWalkRef.current();
      cancelDockAlign();
      if (stateRef.current === "dock") {
        lastDockExitAtRef.current = Date.now();
      }
      setDockEdge(null);
      clearDockRef.current();
      beginFormTransitionRef.current(target);
    },
    [cancelDockAlign]
  );

  const [frostQuietActive, setFrostQuietActive] = useState<boolean>(false);

  /** 轻量音效、可见性、陪伴档案统计与气泡播报实时镜像（供回调函数安全读取） */
  const soundSettingsRef = useRef<SoundSettings>(soundSettings);
  const petVisibleRef = useRef<boolean>(petVisible);
  const companionInitializedRef = useRef<boolean>(false);
  const lastCompanionRevisionRef = useRef<number>(-1);
  const prevStatsByPetRef = useRef<Record<string, ReturnType<typeof createEmptyPetCompanionStats>>>({});
  const touchedDatesRef = useRef<Set<string>>(new Set());
  const pendingInteractionRef = useRef<{ petId: PetId; count: number } | null>(null);
  const interactionFlushTimerRef = useRef<number | null>(null);
  const sayAmbientLineRef = useRef<(text: string, durationMs?: number) => void>(() => {});
  const applyCompanionSnapshotRef = useRef<
    (snapshot: CompanionProfileSnapshot, allowCelebration: boolean) => void
  >(() => {});
  const queueInteractionStatRef = useRef<(targetPetId: PetId) => void>(() => {});
  const recordCompanionImmediateRef = useRef<
    (targetPetId: PetId, event: "headPat" | "focusCompleted") => void
  >(() => {});

  const trackedCompanionStats =
    companionProfile.pets[trackedCompanionPetId] ?? createEmptyPetCompanionStats();
  const trackedBondLevel = getCompanionBondProgress(trackedCompanionStats).level;
  const companionExtraLines = {
    idle: getUnlockedBonusLines(trackedCompanionPetId, trackedBondLevel, "idle"),
    pat: getUnlockedBonusLines(trackedCompanionPetId, trackedBondLevel, "pat"),
  };
  const companionExtraProactiveLines = getUnlockedBonusLines(
    trackedCompanionPetId,
    trackedBondLevel,
    "proactive"
  );

  const handleStateMachineInteraction = useCallback(
    (kind: "click" | "angry" | "pat" | "fly" | "dock") => {
      playPetSound(kind, soundSettingsRef.current, {
        mutedByGameCompat: gameCompatActiveRef.current,
      });
      if (kind === "click" || kind === "angry") {
        queueInteractionStatRef.current(currentPetIdRef.current);
      } else if (kind === "pat") {
        recordCompanionImmediateRef.current(currentPetIdRef.current, "headPat");
      }
    },
    []
  );

  const {
    petId,
    profile,
    state,
    form,
    formPhase,
    formToken,
    dockPhase,
    bubbleText,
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
    requestFormSwitch,
    beginFormTransition,
    finishFormTransition,
    startFlying,
    stopFlying,
  } = usePetStateMachine({
    initialPetId: DEFAULT_APP_SETTINGS.petId,
    showSpeechBubble,
    bubbleDurationSeconds,
    idleSleepSeconds: frostQuietActive ? 0 : idleSleepSeconds,
    enableAngryReaction,
    // 气泡聊天展开或右键菜单打开时暂停待机微动作，避免交互过程中宠物在背景里变形
    enableMicroActions: !bubbleChatOpen && !menuState.open,
    onDockExitComplete: handleDockExitComplete,
    onFormSwitchRequest: handleFormSwitchRequest,
    // 随机自主切换形态：菜单 / 气泡聊天 / 游戏兼容期间不抢跑
    enableFormAutonomy: !menuState.open && !bubbleChatOpen && !gameCompatActive,
    // 角色专属设置：仅爱弥斯拥有「像素形态」分区，里面可分别关闭自动变身与自动起飞。
    // 没有这个功能的角色读到的永远是注册表默认值（开启），行为与改动前一致。
    autoTransformEnabled: getPetFeatureBoolean(
      { petFeatures },
      "pixel-form",
      "autoTransform"
    ),
    autoFlyEnabled: getPetFeatureBoolean({ petFeatures }, "pixel-form", "autoFly"),
    extraLines: companionExtraLines,
    onInteractionOutcome: handleStateMachineInteraction,
  });
  beginFormTransitionRef.current = beginFormTransition;
  clearDockRef.current = clearDock;
  sayAmbientLineRef.current = sayAmbientLine;

  const petRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  /** 气泡聊天展开期间的整窗收起层，需一并上报为交互热区，否则透明区域点击仍会穿透 */
  const dismissLayerRef = useRef<HTMLDivElement | null>(null);

  const currentPetIdRef = useRef<PetId>(petId);
  const latestRevisionRef = useRef<number>(0);
  const rememberPositionRef = useRef<boolean>(rememberPosition);
  const bubbleChatOpenRef = useRef<boolean>(bubbleChatOpen);
  const bubbleDraftByPetRef = useRef<Record<PetId, string>>({});
  const bubbleStreamingTextRef = useRef<string>("");
  const bubbleDeltaRafRef = useRef<number | null>(null);
  const activeBubbleReqRef = useRef<ActiveBubbleChatRequest | null>(null);
  const bubbleSendingLockRef = useRef<boolean>(false);
  const bubbleReplyReceivedRef = useRef<boolean>(false);
  const screenViewEnabledRef = useRef<boolean>(DEFAULT_APP_SETTINGS.llm.screenViewEnabled);
  const screenFrameCacheRef = useRef<ScreenFrameCache | null>(null);
  /** 按角色记录的已应用后端会话修订号：同代次下小于它的广播（乱序到达）必须丢弃 */
  const bubbleHistoryRevisionRef = useRef<Map<string, number>>(new Map());
  /** 按角色记录的已应用清空代次：用于拦截清空前发起的迟到追加 */
  const bubbleClearGenerationRef = useRef<Map<string, number>>(new Map());
  /** 气泡预览历史加载单调代次：丢弃落后于切角/清空/实时同步的慢回包 */
  const bubbleHistoryLoadSeqRef = useRef<number>(0);
  /** 气泡发送/重试令牌：在 appendChatMessages 之前递增，关闭/切角/扩窗时立即失效 */
  const bubbleSendTokenRef = useRef<number>(0);
  /** 独立对话窗口的流式镜像是否正在进行（期间不允许历史同步覆盖实时文本） */
  const mirrorStreamActiveRef = useRef(false);
  /** 气泡镜像状态机（请求 ID / 文本 / 流式态 / 错误） */
  const bubbleMirrorRef = useRef<BubbleMirrorState>(EMPTY_BUBBLE_MIRROR);
  /** 热区上报的帧合并句柄，避免同一帧重复 invoke */
  const rectSyncRafRef = useRef<number | null>(null);
  /** 上次漫步落点落盘时间戳（节流用） */
  const lastWalkPersistAtRef = useRef<number>(0);
  const isDraggingRef = useRef(false);
  /** 飞行控制器持有的运动状态：暂停（菜单 / 聊天）后恢复时继续沿用，不重新选点 */
  const flightVelocityRef = useRef<FlightVector>({ x: 0, y: 0 });
  const flightTargetRef = useRef<FlightVector | null>(null);
  const flightCenterRef = useRef<FlightVector | null>(null);
  const flightBoundsRef = useRef<FlightBounds | null>(null);
  /** 本次飞行会话的截止时间（毫秒时间戳，null 表示未在飞） */
  const flightSessionEndRef = useRef<number | null>(null);
  /** 飞行朝向的实时镜像（true = 朝左，需要水平镜像飞行素材） */
  const flightFacingRef = useRef(false);
  const [flightFacingLeft, setFlightFacingLeft] = useState(false);
  /** 拖拽落位夹紧进行中：期间忽略系统 moved 事件，避免与边界夹紧互相改写坐标造成贴边闪烁 */
  const settlingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  /** 拖拽落位判定重排回调（供按键状态查询完成后重新计时，避免与 scheduleDragSettle 形成循环依赖） */
  const dragSettleRescheduleRef = useRef<() => void>(() => {});
  const walkDirectionRef = useRef<-1 | 1>(-1);
  const lastEdgeBounceDirectionRef = useRef<-1 | 1 | null>(null);
  const stopActiveWalkRef = useRef<() => void>(() => {});
  const cancelAllWalkRef = useRef<() => void>(() => {});
  const clearActiveWalkTimersRef = useRef<() => void>(() => {});
  const ensureWalkScheduledRef = useRef<() => void>(() => {});
  const stateRef = useRef(state);
  const prevDockStateRef = useRef(state);
  const prevFormForDockRef = useRef<PetForm>(form);
  const lastDockExitAtRef = useRef<number>(0);
  const dragDockCheckTimerRef = useRef<number | null>(null);
  const formReturnDockTimerRef = useRef<number | null>(null);
  const edgeDockCheckTokenRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const gameCompatActiveRef = useRef<boolean>(gameCompatActive);
  const triggerEdgeDockCheckRef = useRef<(trigger: EdgeDockTrigger) => Promise<void>>(
    async () => {}
  );
  /** 上一次用户操作时间戳，用于「空闲定时主动搭话」 */
  const lastInteractionAtRef = useRef<number>(Date.now());
  /** 右键菜单开合镜像，供定时器回调读取最新值 */
  const menuOpenRef = useRef<boolean>(menuState.open);
  /** 最新的窗口内光标坐标（用于拖拽结束/醒来后立即恢复视线） */
  /** 系统双击时限（启动时读取，失败回退 500ms） */
  const doubleClickMsRef = useRef<number>(DEFAULT_DOUBLE_CLICK_MS);
  /** 点击手势滚动状态（单击 / 双击 / 狂点判定） */
  const clickSequenceRef = useRef<PetClickSequence>(INITIAL_PET_CLICK_SEQUENCE);
  /** 双击结算定时器（宽限期内出现更多点击或进入交互态则取消打开气泡聊天） */
  const doubleClickSettleTimerRef = useRef<number | null>(null);
  /** 气泡聊天最近一次打开时间，用于短暂点击保护 */
  const bubbleChatOpenedAtRef = useRef<number>(0);
  /** 穿透锁定镜像，供双击结算回调读取最新值 */
  const passthroughLockedRef = useRef<boolean>(passthroughLocked);
  /** 撞边行为镜像，供漫步定时器回调读取最新值 */
  const edgeBehaviorRef = useRef(edgeBehavior);
  /** 当前贴图的 alpha 命中遮罩（未就绪时回退整块矩形） */
  const petAlphaMaskRef = useRef<PetAlphaMask | null>(null);
  /** 遮罩对应的贴图地址：与当前贴图不一致说明遮罩还没跟上（状态刚切换），不得使用 */
  const petAlphaMaskSrcRef = useRef<string | null>(null);
  /** 按资源地址缓存遮罩，避免同一贴图在状态切换时重复解码 */
  const petMaskCacheRef = useRef<Map<string, PetAlphaMask | null>>(new Map());
  /** 上一次上报给后端的角色可视区域，用于去重 */
  const lastVisualBoundsRef = useRef<PetMaskRect | null>(null);
  /** 上一次上报给后端的可见内容并集，用于去重 */
  const lastContentBoundsRef = useRef<InteractiveRect | null>(null);
  /** 当前贴图是否镜像显示（遮罩坐标需要同步翻转） */
  const petFlippedRef = useRef(false);
  /** 像素形态与位置锁定实时镜像，供快捷手势与跨窗口事件读取最新值 */
  const formRef = useRef(form);
  const formPhaseRef = useRef(formPhase);
  const lockPositionRef = useRef(lockPosition);
  const supportsPixelFormRef = useRef(profile.supportsPixelForm);
  const manualPixelFormHandlerRef = useRef<() => void>(() => {});
  const manualPixelFlightHandlerRef = useRef<() => void>(() => {});
  const supportsFrostBellRef = useRef(false);
  const frostBellRingRef = useRef<() => void>(() => {});

  const catalogConsistent = useCatalogConsistent();
  const supportsPixelFormRuntime =
    catalogConsistent && isPetFeatureRuntimeReady(profile, "pixel-form");
  const supportsFrostBellRuntime =
    catalogConsistent && isPetFeatureRuntimeReady(profile, "frost-bell");
  const frostBellSoundEnabled = getPetFeatureBoolean(
    { petFeatures },
    "frost-bell",
    "bellSoundEnabled",
    true
  );
  const frostAuraEnabled = getPetFeatureBoolean(
    { petFeatures },
    "frost-bell",
    "frostAuraEnabled",
    true
  );
  const frostBlessingCategory = getPetFeatureString(
    { petFeatures },
    "frost-bell",
    "blessingCategory",
    "all"
  );
  const frostFocusMinutes = Math.round(
    getPetFeatureNumber({ petFeatures }, "frost-bell", "focusMinutes", 25)
  );
  const frostQuietDuringFocus = getPetFeatureBoolean(
    { petFeatures },
    "frost-bell",
    "quietDuringFocus",
    true
  );

  currentPetIdRef.current = petId;
  rememberPositionRef.current = rememberPosition;
  bubbleChatOpenRef.current = bubbleChatOpen;
  screenViewEnabledRef.current = screenViewEnabled;
  stateRef.current = state;
  menuOpenRef.current = menuState.open;
  formRef.current = form;
  formPhaseRef.current = formPhase;
  lockPositionRef.current = lockPosition;
  supportsPixelFormRef.current = supportsPixelFormRuntime;
  supportsFrostBellRef.current = supportsFrostBellRuntime;
  passthroughLockedRef.current = passthroughLocked;
  edgeBehaviorRef.current = edgeBehavior;
  gameCompatActiveRef.current = gameCompatActive;
  soundSettingsRef.current = soundSettings;
  petVisibleRef.current = petVisible;

  const applyCompanionSnapshot = useCallback(
    (snapshot: CompanionProfileSnapshot, allowCelebration: boolean) => {
      if (snapshot.revision <= lastCompanionRevisionRef.current) {
        return;
      }
      lastCompanionRevisionRef.current = snapshot.revision;
      const activePet = currentPetIdRef.current;
      const nextStats = snapshot.profile.pets[activePet];
      const prevStats = prevStatsByPetRef.current[activePet] ?? null;
      if (allowCelebration && companionInitializedRef.current && nextStats) {
        const petName = getPetProfile(activePet).name;
        const upgrade = detectCompanionUpgrade(petName, prevStats, nextStats);
        if (upgrade) {
          playPetSound("milestone", soundSettingsRef.current, {
            mutedByGameCompat: gameCompatActiveRef.current,
          });
          sayAmbientLineRef.current(upgrade.celebrationLine, 4_500);
        }
      }
      prevStatsByPetRef.current = { ...snapshot.profile.pets };
      companionInitializedRef.current = true;
      setCompanionProfile(snapshot.profile);
    },
    []
  );
  applyCompanionSnapshotRef.current = applyCompanionSnapshot;

  const flushPendingInteractions = useCallback(() => {
    if (interactionFlushTimerRef.current !== null) {
      window.clearTimeout(interactionFlushTimerRef.current);
      interactionFlushTimerRef.current = null;
    }
    const pending = pendingInteractionRef.current;
    pendingInteractionRef.current = null;
    if (!pending || pending.count <= 0) {
      return;
    }
    void recordCompanionEvent({
      petId: pending.petId,
      event: "interaction",
      amount: pending.count,
    })
      .then((snapshot) => {
        if (!unmountedRef.current) {
          applyCompanionSnapshotRef.current(snapshot, true);
        }
      })
      .catch(() => {
        // 统计落盘失败不阻断桌面互动
      });
  }, []);

  queueInteractionStatRef.current = (targetPetId: PetId) => {
    const existing = pendingInteractionRef.current;
    if (existing && existing.petId !== targetPetId) {
      flushPendingInteractions();
    }
    const currentCount =
      pendingInteractionRef.current?.petId === targetPetId
        ? pendingInteractionRef.current.count
        : 0;
    pendingInteractionRef.current = {
      petId: targetPetId,
      count: Math.min(50, currentCount + 1),
    };
    if (interactionFlushTimerRef.current !== null) {
      window.clearTimeout(interactionFlushTimerRef.current);
    }
    interactionFlushTimerRef.current = window.setTimeout(() => {
      flushPendingInteractions();
    }, 1_200);
  };

  recordCompanionImmediateRef.current = (
    targetPetId: PetId,
    event: "headPat" | "focusCompleted"
  ) => {
    void recordCompanionEvent({ petId: targetPetId, event })
      .then((snapshot) => {
        if (!unmountedRef.current) {
          applyCompanionSnapshotRef.current(snapshot, true);
        }
      })
      .catch(() => {
        // 统计落盘失败不打断核心体验
      });
  };

  const handleRecordFocusCompleted = useCallback(() => {
    recordCompanionImmediateRef.current(currentPetIdRef.current, "focusCompleted");
  }, []);

  const ensureCompanionTouchToday = useCallback((targetPetId: PetId) => {
    const dateKey = getLocalDateKey();
    const cacheKey = `${targetPetId}:${dateKey}`;
    if (touchedDatesRef.current.has(cacheKey)) {
      return;
    }
    touchedDatesRef.current.add(cacheKey);
    void recordCompanionEvent({
      petId: targetPetId,
      event: "touchToday",
      dateKey,
    })
      .then((snapshot) => {
        if (!unmountedRef.current) {
          applyCompanionSnapshotRef.current(snapshot, true);
        }
      })
      .catch(() => {
        touchedDatesRef.current.delete(cacheKey);
      });
  }, []);

  // 启动时读取系统双击时限：双击判定必须跟随系统设置，写死窗口会误伤慢速双击
  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    void getSystemDoubleClickMs()
      .then((value) => {
        if (!Number.isFinite(value)) {
          return;
        }
        doubleClickMsRef.current = Math.min(
          MAX_DOUBLE_CLICK_MS,
          Math.max(MIN_DOUBLE_CLICK_MS, value)
        );
      })
      .catch(() => {
        // 读取失败沿用 500ms 兜底，不影响点击手感
      });
  }, []);

  useCursorLook({ petRef, petState: state });

  // 目录单源校验：后端外置目录与编译进包的目录版本不一致时，停用依赖目录的能力
  // （角色专属功能、官方人设），避免「界面能点、后端拒绝」的错配。
  useEffect(() => {
    let cancelled = false;
    void verifyCatalogConsistency().then(({ consistent, remoteVersion, localVersion }) => {
      if (cancelled || consistent || remoteVersion === null) {
        return;
      }
      setStartupWarning(
        `本机角色目录版本 v${remoteVersion} 与应用内置版本 v${localVersion} 不一致，` +
          "角色专属功能已停用；请重新安装应用或同步 resources/petCatalog.json"
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 从托盘隐藏后重新显示时刷新空闲计时：避免一显示就立刻冒泡
  useEffect(() => {
    let cancelled = false;
    let unlisten: () => void = () => {};
    if (isTauriRuntime()) {
      void getPetVisibility()
        .then((visible) => {
          if (!cancelled) {
            setPetVisible(visible);
          }
        })
        .catch(() => {});
    }
    void subscribePetVisibilityChanged((visible) => {
      setPetVisible(visible);
      if (visible) {
        lastInteractionAtRef.current = Date.now();
        return;
      }
      // 窗口被隐藏时立即降落：后端虽然会拒绝再挪窗口，但状态机不该停在「飞行中」，
      // 否则重新显示后会从一个旧目标点继续冲过去。
      stopFlying();
      flightSessionEndRef.current = null;
    }).then((stop) => {
      // 订阅是异步建立的：若在 resolve 前就卸载了，必须立刻解绑，否则监听器泄漏
      if (cancelled) {
        stop();
        return;
      }
      unlisten = stop;
    });
    return () => {
      cancelled = true;
      unlisten();
    };
    // stopFlying 是稳定回调，不会引起重复订阅
  }, [stopFlying]);
  const envContext = useEnvContext({
    petId,
    state,
    formPhase,
    contextSettings,
    proactiveChatSeconds: frostQuietActive ? 0 : proactiveChatSeconds,
    bubbleDurationSeconds,
    gameCompatActive,
    petHidden: !petVisible,
    frostQuietActive,
    dragging: state === "drag",
    menuOpen: menuState.open,
    bubbleChatOpen,
    sayAmbientLine,
  });

  useProactiveChat({
    proactiveChatSeconds: frostQuietActive ? 0 : proactiveChatSeconds,
    bubbleDurationSeconds,
    lastInteractionAtRef,
    currentPetIdRef,
    isDraggingRef,
    menuOpenRef,
    bubbleChatOpenRef,
    sayAmbientLine,
    extraProactiveLines: companionExtraProactiveLines,
    resolveContextualLine: envContext.consumeForegroundCareLine,
  });

  const handleFrostBellStopWalk = useCallback(() => {
    stopActiveWalkRef.current();
  }, []);

  const handleFrostBellCancelDock = useCallback(() => {
    cancelDockAlign();
    setDockEdge(null);
    clearDockRef.current();
  }, [cancelDockAlign]);

  const frostBell = useFrostBell({
    petId,
    enabled: supportsFrostBellRuntime,
    bellSoundEnabled: frostBellSoundEnabled,
    soundVolumePercent: soundSettings.volume,
    soundMuted: gameCompatActive,
    onFocusCompleted: handleRecordFocusCompleted,
    blessingCategory: frostBlessingCategory,
    focusMinutes: frostFocusMinutes,
    quietDuringFocus: frostQuietDuringFocus,
    isDraggingRef,
    stopActiveWalk: handleFrostBellStopWalk,
    cancelDock: handleFrostBellCancelDock,
    wakeUp,
    sayLine,
    triggerBellRitual,
  });

  frostBellRingRef.current = frostBell.ringBell;

  useEffect(() => {
    setFrostQuietActive(frostBell.quietModeActive);
  }, [frostBell.quietModeActive]);

  const reminders = useReminders({
    petId,
    reminderSettings,
    soundSettings,
    gameCompatActive,
    bubbleChatOpen,
    frostQuietActive,
    dragging: state === "drag",
    petHidden: !petVisible,
    onCountdownCompleted: handleRecordFocusCompleted,
    sayAmbientLine,
  });

  // 角色切换时同步当前追踪的陪伴档案 ID、刷新在途点击并在新角色下登记今日相伴
  useEffect(() => {
    setTrackedCompanionPetId(petId);
    flushPendingInteractions();
    if (companionInitializedRef.current) {
      ensureCompanionTouchToday(petId);
    }
  }, [ensureCompanionTouchToday, flushPendingInteractions, petId]);

  // 陪伴档案初始化、跨窗口事件订阅与每分钟在线时长统计
  useEffect(() => {
    let disposed = false;
    let unlistenCompanion: () => void = () => {};

    void getCompanionProfile()
      .then((snapshot) => {
        if (disposed) {
          return;
        }
        applyCompanionSnapshot(snapshot, false);
        ensureCompanionTouchToday(currentPetIdRef.current);
      })
      .catch(() => {
        if (!disposed) {
          ensureCompanionTouchToday(currentPetIdRef.current);
        }
      });

    void subscribeCompanionProfileChanged((snapshot) => {
      if (!disposed) {
        applyCompanionSnapshot(snapshot, true);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlistenCompanion = stop;
      }
    });

    const minuteTimer = window.setInterval(() => {
      if (
        disposed ||
        !petVisibleRef.current ||
        document.hidden ||
        gameCompatActiveRef.current
      ) {
        return;
      }
      void recordCompanionEvent({
        petId: currentPetIdRef.current,
        event: "companionMinutes",
        amount: 1,
      })
        .then((snapshot) => {
          if (!disposed) {
            applyCompanionSnapshot(snapshot, true);
          }
        })
        .catch(() => {
          // 时长上报失败跳过本次，下分钟继续累计
        });
    }, 60_000);

    return () => {
      disposed = true;
      unlistenCompanion();
      window.clearInterval(minuteTimer);
      flushPendingInteractions();
    };
  }, [applyCompanionSnapshot, ensureCompanionTouchToday, flushPendingInteractions]);

  /** 同步给独立菜单弹窗的状态快照 */
  const frostFocusRemainingText = formatCountdownClock(frostBell.focusRemainingSeconds);
  const countdownRemainingText = reminders.countdown.active
    ? formatCountdownCapsule(reminders.countdown.remainingSeconds)
    : "";
  const menuSnapshot: ContextMenuSnapshot = {
    currentPetId: petId,
    alwaysOnTop,
    passthroughLocked,
    lockPosition,
    autoWalkEnabled,
    llmEnabled,
    supportsPixelForm: supportsPixelFormRuntime,
    pixelForm: form,
    pixelFormPhase: formPhase,
    pixelFlying: state === "pixelFly",
    supportsFrostBell: supportsFrostBellRuntime,
    frostRitualActive: frostBell.ritualActive,
    frostFocusActive: frostBell.focusActive,
    frostFocusMinutes,
    frostFocusRemainingText,
    countdownActive: reminders.countdown.active,
    countdownRemainingText,
    countdownNote: reminders.countdown.note,
    theme: {
      accent: profile.theme.accent,
      accentHover: profile.theme.accentHover,
      accentSoft: profile.theme.accentSoft,
      accentBorder: profile.theme.accentBorder,
    },
  };
  const menuSnapshotRef = useRef<ContextMenuSnapshot>(menuSnapshot);
  menuSnapshotRef.current = menuSnapshot;

  // 菜单打开期间将状态变化实时同步到独立菜单窗口（不改变菜单位置与焦点）
  useEffect(() => {
    if (!isTauriRuntime() || !menuState.open) {
      return;
    }
    void updateContextMenuState(menuSnapshot).catch(() => {
      // 同步失败不影响当前已打开的菜单操作
    });
  }, [
    menuState.open,
    petId,
    alwaysOnTop,
    passthroughLocked,
    lockPosition,
    autoWalkEnabled,
    llmEnabled,
    supportsPixelFormRuntime,
    form,
    formPhase,
    state,
    supportsFrostBellRuntime,
    frostBell.ritualActive,
    frostBell.focusActive,
    frostFocusMinutes,
    frostFocusRemainingText,
    reminders.countdown.active,
    countdownRemainingText,
    reminders.countdown.note,
    profile.theme.accent,
    profile.theme.accentHover,
    profile.theme.accentSoft,
    profile.theme.accentBorder,
  ]);

  const cancelBubbleDeltaFlush = useCallback(() => {
    if (bubbleDeltaRafRef.current !== null) {
      window.cancelAnimationFrame(bubbleDeltaRafRef.current);
      bubbleDeltaRafRef.current = null;
    }
  }, []);

  const scheduleBubbleDeltaFlush = useCallback(() => {
    if (bubbleDeltaRafRef.current !== null) {
      return;
    }
    bubbleDeltaRafRef.current = window.requestAnimationFrame(() => {
      bubbleDeltaRafRef.current = null;
      setBubbleReplyText(bubbleStreamingTextRef.current);
    });
  }, []);

  const updateBubbleHistorySyncCursor = useCallback(
    (targetPetId: PetId, revision?: number, clearGeneration?: number) => {
      if (clearGeneration !== undefined) {
        const prevGen = bubbleClearGenerationRef.current.get(targetPetId) ?? 0;
        if (clearGeneration > prevGen) {
          bubbleClearGenerationRef.current.set(targetPetId, clearGeneration);
        }
      }
      if (revision !== undefined && revision > 0) {
        const prevRev = bubbleHistoryRevisionRef.current.get(targetPetId) ?? 0;
        if (revision > prevRev) {
          bubbleHistoryRevisionRef.current.set(targetPetId, revision);
        }
      }
    },
    []
  );

  const cancelActiveBubbleRequest = useCallback(() => {
    bubbleSendTokenRef.current += 1;
    const active = activeBubbleReqRef.current;
    if (active) {
      // 仅置取消标志并通知后端中断，不提前清空 activeBubbleReqRef 与 bubbleStreamingTextRef，
      // 以便 catch 分支完成半截回复的保存与回显。
      active.cancelled = true;
      void cancelLlmChat(active.requestId);
    }
    cancelBubbleDeltaFlush();
    // 截屏缓存（单张全屏 PNG 数 MB）随本轮对话结束一起释放，不长期驻留
    screenFrameCacheRef.current = null;
  }, [cancelBubbleDeltaFlush]);

  /** 气泡「停止生成」按钮：优先中断本窗口请求，镜像独立对话窗口流式输出时则中断远端请求 */
  const handleStopBubbleStreaming = useCallback(() => {
    if (activeBubbleReqRef.current) {
      cancelActiveBubbleRequest();
      return;
    }
    const mirroredRequestId = mirrorStreamActiveRef.current
      ? bubbleMirrorRef.current.requestId
      : null;
    if (mirroredRequestId) {
      void cancelLlmChat(mirroredRequestId).catch(() => {
        // 远端请求可能已在同毫秒内收尾，忽略取消失败即可
      });
    }
  }, [cancelActiveBubbleRequest]);

  const syncBubblePreviewFromHistory = useCallback(async (targetPetId: PetId) => {
    const loadSeq = (bubbleHistoryLoadSeqRef.current += 1);
    const startRevision = bubbleHistoryRevisionRef.current.get(targetPetId) ?? 0;
    const startClearGen = bubbleClearGenerationRef.current.get(targetPetId) ?? 0;
    // 读盘失败不能让气泡静默空着，也不能抛出未处理拒绝：只提示、不阻断输入
    try {
      const history = await loadChatHistory(targetPetId);
      if (
        currentPetIdRef.current !== targetPetId ||
        bubbleHistoryLoadSeqRef.current !== loadSeq ||
        activeBubbleReqRef.current !== null ||
        mirrorStreamActiveRef.current ||
        (bubbleHistoryRevisionRef.current.get(targetPetId) ?? 0) > startRevision ||
        (bubbleClearGenerationRef.current.get(targetPetId) ?? 0) > startClearGen
      ) {
        return;
      }
      const preview = extractLatestTurnPreview(history);
      setBubbleLastUserText(preview.lastUserText);
      setBubbleReplyText(preview.replyText);
    } catch (error: unknown) {
      if (
        currentPetIdRef.current === targetPetId &&
        bubbleHistoryLoadSeqRef.current === loadSeq &&
        activeBubbleReqRef.current === null &&
        !mirrorStreamActiveRef.current
      ) {
        setBubbleErrorText(
          `读取本地聊天记录失败：${normalizeChatErrorText(error)}`
        );
      }
    }
  }, []);

  const closeMenu = useCallback(() => {
    menuSessionRef.current += 1;
    menuOpenDesiredRef.current = false;
    setMenuState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  /** 将后端加载或广播的配置同步到主宠物窗口状态（丢弃旧修订号广播） */
  const applySettings = useCallback(
    (nextSettings: AppSettings, silentPetSwitch: boolean) => {
      if (nextSettings.revision < latestRevisionRef.current) {
        return;
      }
      latestRevisionRef.current = nextSettings.revision;
      setScale(nextSettings.scale);
      setOpacity(nextSettings.opacity);
      setAlwaysOnTop(nextSettings.alwaysOnTop);
      setPassthroughLockedState(nextSettings.passthroughLocked);
      setShowSpeechBubble(nextSettings.showSpeechBubble);
      setBubbleDurationSeconds(nextSettings.bubbleDurationSeconds);
      setIdleSleepSeconds(nextSettings.idleSleepSeconds);
      setEnableAngryReaction(nextSettings.enableAngryReaction);
      setEdgeBehavior(nextSettings.edgeBehavior);
      setProactiveChatSeconds(nextSettings.proactiveChatSeconds);
      setRememberPosition(nextSettings.rememberPosition);
      setLockPosition(nextSettings.lockPosition);
      setFlipHorizontal(nextSettings.flipHorizontal);
      setAutoWalkEnabled(nextSettings.autoWalkEnabled);
      setWalkSpeed(nextSettings.walkSpeed);
      setSoundSettings(nextSettings.sound ?? DEFAULT_APP_SETTINGS.sound);
      setReminderSettings(nextSettings.reminders ?? DEFAULT_APP_SETTINGS.reminders);
      setContextSettings(nextSettings.context ?? DEFAULT_APP_SETTINGS.context);
      setLlmEnabled(nextSettings.llm.enabled);
      setScreenViewEnabled(nextSettings.llm.screenViewEnabled);
      // 角色专属功能设置：只保留当前角色自己的切片
      setPetFeatures(nextSettings.petFeatures ?? {});
      // 「查看屏幕」一旦关闭，立即作废缓存画面：后续追问不得再复用旧截图
      screenViewEnabledRef.current = nextSettings.llm.screenViewEnabled;
      if (!nextSettings.llm.screenViewEnabled) {
        screenFrameCacheRef.current = null;
      }
      setLlmConfigured(
        Boolean(
          nextSettings.llm.enabled &&
            nextSettings.llm.baseUrl.trim() &&
            nextSettings.llm.model.trim()
        )
      );

      if (nextSettings.passthroughLocked) {
        closeMenu();
        if (bubbleChatOpenRef.current) {
          cancelActiveBubbleRequest();
          setBubbleChatOpen(false);
        }
      }

      if (currentPetIdRef.current !== nextSettings.petId) {
        currentPetIdRef.current = nextSettings.petId;
        switchPet(nextSettings.petId, silentPetSwitch);
      }
    },
    [cancelActiveBubbleRequest, closeMenu, switchPet]
  );

  /** 完成拖拽落位并触发显示器工作区边界保护及位置记忆 */
  const finishDrag = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (dragDockCheckTimerRef.current !== null) {
      window.clearTimeout(dragDockCheckTimerRef.current);
      dragDockCheckTimerRef.current = null;
    }
    if (!isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = false;
    endDrag();
    void setDraggingState(false);
    // 落位夹紧期间禁止 onMoved 再触发新一轮 settle，否则贴边时会与系统拖拽反复互相改写坐标
    settlingRef.current = true;
    void clampWindowPosition()
      .catch(() => {
        // 夹紧失败不影响后续状态恢复，仅跳过位置记忆
      })
      .finally(() => {
        // 夹紧完成后再留一帧缓冲，确保系统拖拽产生的最后一批 moved 事件已被吞掉
        window.setTimeout(() => {
          settlingRef.current = false;
        }, DRAG_SETTLE_DEBOUNCE_MS);
        const persistPromise = rememberPositionRef.current
          ? (() => {
              lastWalkPersistAtRef.current = Date.now();
              return saveCurrentPetPosition().catch(() => {
                // 位置记忆失败不影响落位，下次拖拽或漫步会再次尝试
              });
            })()
          : Promise.resolve();
        void persistPromise.finally(() => {
          if (unmountedRef.current || isDraggingRef.current) {
            return;
          }
          if (dragDockCheckTimerRef.current !== null) {
            window.clearTimeout(dragDockCheckTimerRef.current);
          }
          // 夹紧并落盘完成约 180ms 后检测是否停在屏幕左右边缘附近
          dragDockCheckTimerRef.current = window.setTimeout(() => {
            dragDockCheckTimerRef.current = null;
            void triggerEdgeDockCheckRef.current("dragDrop");
          }, DRAG_SETTLE_DEBOUNCE_MS);
        });
      });
  }, [endDrag]);

  const scheduleDragSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      // 原生拖拽中用户可能长时间停顿（超过静默阈值），此时再查询真实按键状态：
      // 左键仍按下说明拖拽尚未结束，继续等待 moved 事件，避免提前夹紧与记忆中间落点。
      void isPrimaryMouseButtonDown().then((pressed) => {
        if (!isDraggingRef.current) {
          return;
        }
        if (pressed) {
          dragSettleRescheduleRef.current();
          return;
        }
        finishDrag();
      });
    }, DRAG_SETTLE_DEBOUNCE_MS);
  }, [finishDrag]);

  dragSettleRescheduleRef.current = scheduleDragSettle;

  /** 当前贴图地址的实时镜像，供 rAF 回调判断遮罩是否已经跟上当前贴图 */
  const petAssetSrcRef = useRef<string>("");
  /** 当前渲染素材配置的实时镜像（rAF 里要读 bodyBox / display 做本体级轮廓换算） */
  const petRenderAssetRef = useRef<PetAssetConfig | null>(null);

  /** 遮罩是否与当前贴图匹配（状态刚切换、遮罩尚未解码完时不能使用） */
  const currentAlphaMask = useCallback((): PetAlphaMask | null => {
    if (petAlphaMaskSrcRef.current === null) {
      return null;
    }
    return petAlphaMaskSrcRef.current === petAssetSrcRef.current
      ? petAlphaMaskRef.current
      : null;
  }, []);

  /**
   * 屏幕坐标是否落在角色实际轮廓内
   *
   * 统一使用 `measureLayoutBox`（与后端热区口径一致，不受 CSS transform / 视线微动影响）；
   * 遮罩尚未就绪时不静默吞掉点击，待首帧遮罩采样完成后再按像素轮廓精细裁决。
   */
  const isPointOnPet = useCallback(
    (x: number, y: number): boolean => {
      const mask = currentAlphaMask();
      const visual = petRef.current?.querySelector<HTMLElement>("img, video") ?? null;
      const box = measureLayoutBox(visual);
      if (!mask || !box) {
        return true;
      }
      return isPointInPetMask(mask, box, x, y, petFlippedRef.current);
    },
    [currentAlphaMask]
  );

  /** 读取角色当前可见轮廓（窗口内逻辑像素），供独立菜单弹窗定位与对齐共用 */
  const resolvePetVisualRect = useCallback((): InteractiveRect | null => {
    const media = petRef.current?.querySelector<HTMLElement>("img, video") ?? null;
    const imageBox = measureLayoutBox(media);
    const mask = currentAlphaMask();
    if (imageBox && mask) {
      const content = maskContentRect(mask, imageBox, petFlippedRef.current);
      if (content.width > 0 && content.height > 0) {
        return {
          x: content.x,
          y: content.y,
          width: content.width,
          height: content.height,
        };
      }
    }
    const fallback = measureLayoutBox(petRef.current);
    return fallback
      ? {
          x: fallback.left,
          y: fallback.top,
          width: fallback.width,
          height: fallback.height,
        }
      : null;
  }, [currentAlphaMask]);

  /** 读取角色当前水平可见范围（浏览器预览降级模式下的内联菜单定位使用） */
  const resolvePetAnchorRect = useCallback((): MenuAnchorRect | null => {
    const rect = resolvePetVisualRect();
    return rect ? { left: rect.x, width: rect.width } : null;
  }, [resolvePetVisualRect]);

  /** 收集所有可见交互元件坐标并上报 Rust 后端控制穿透 */
  const syncInteractiveRects = useCallback(() => {
    // 同一帧内多次触发只上报一次：流式输出时气泡高度会逐 chunk 变化，
    // 若每次变化都直接 invoke 会产生大量冗余 IPC 并拖慢渲染。
    if (rectSyncRafRef.current !== null) {
      return;
    }
    rectSyncRafRef.current = window.requestAnimationFrame(() => {
      rectSyncRafRef.current = null;

      // 宠物本体按贴图 alpha 轮廓上报热区：透明留白不再拦截鼠标
      // 注意：一律使用布局盒（measureLayoutBox），不能用 getBoundingClientRect，
      // 否则状态动画与视线位移会让几何数据每帧抖动，进而反复触发窗口夹紧。
      const visual = petRef.current?.querySelector<HTMLElement>("img, video") ?? null;
      const imageBox = measureLayoutBox(visual);
      const mask = currentAlphaMask();
      // 轮廓缺失（贴图刚切换 / 遮罩临时解码失败）时**暂停**依赖轮廓的动作：
      // 既不上报贴图矩形热区（否则透明留白也能点），也不上报碰撞边界
      // （否则撞边判定用贴图矩形，会停在看不见的留白上）。
      const maskRects: PetMaskRect[] =
        mask && imageBox
          ? buildPetMaskRects(mask, imageBox, petFlippedRef.current)
          : [];
      const petRects: InteractiveRect[] = maskRects;

      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const bubbleRect = layoutBoxToInteractiveRect(measureLayoutBox(bubbleRef.current));
      const menuRect = !isTauriRuntime()
        ? layoutBoxToInteractiveRect(measureLayoutBox(menuRef.current))
        : null;
      // 收起层覆盖整窗：仅在气泡聊天展开时存在，用于承接「点空白处关闭」的点击
      const dismissRect = layoutBoxToInteractiveRect(measureLayoutBox(dismissLayerRef.current));

      const rects = [
        ...petRects,
        bubbleRect,
        menuRect,
        dismissRect,
      ].filter((rect): rect is InteractiveRect => rect !== null);

      void updateInteractiveRects(rects).catch(() => {
        // 热区上报失败仅影响穿透判定，下一帧会再次上报，无需打扰用户
      });

      // 角色轮廓（而不是整块透明窗口）作为碰撞与贴边的基准。
      // 轮廓缺失时上报 null 主动作废后端缓存，明确告知「本轮没有可用轮廓」，
      // 后端据此暂停撞边与停靠等依赖轮廓的动作，而不是退回整窗或贴图矩形。
      // 声明了 `bodyBox` 的素材（像素飞行）改按角色本体计算：飞行素材四周散落的
      // 星光粒子会把 alpha 包络撑大一圈，用包络夹紧会让角色停在离屏幕边缘很远的
      // 地方，所以碰撞与落位统一按本体盒，命中热区仍按真实 alpha 轮廓。
      const visualBounds =
        mask && imageBox
          ? resolveAssetVisualBounds(petRenderAssetRef.current, mask, imageBox, petFlippedRef.current)
          : null;
      const previousBounds = lastVisualBoundsRef.current;
      const boundsChanged =
        visualBounds === null
          ? previousBounds !== null
          : previousBounds === null ||
            Math.abs(previousBounds.x - visualBounds.x) >= 1 ||
            Math.abs(previousBounds.y - visualBounds.y) >= 1 ||
            Math.abs(previousBounds.width - visualBounds.width) >= 1 ||
            Math.abs(previousBounds.height - visualBounds.height) > 0.5;

      if (boundsChanged) {
        lastVisualBoundsRef.current = visualBounds;
        void updatePetVisualBounds(visualBounds, viewport).catch(() => {
          // 轮廓上报失败时后端回退整窗尺寸，下一帧会重试
        });
      }

      // 可见内容并集（角色 + 气泡聊天界面 / 预览菜单）用于窗口夹紧：
      // 贴边允许透明留白越界，但展开的聊天界面必须完整留在工作区内。
      // 普通台词气泡是临时浮层，不计入并集，避免宠物在边缘说话时被反复往屏幕内推。
      const contentBounds = unionRects(
        [
          visualBounds,
          bubbleChatOpenRef.current ? bubbleRect : null,
          menuRect,
        ].filter((rect): rect is InteractiveRect => rect !== null)
      );
      const previousContent = lastContentBoundsRef.current;
      const contentChanged =
        contentBounds === null
          ? previousContent !== null
          : previousContent === null ||
            Math.abs(previousContent.x - contentBounds.x) >= 1 ||
            Math.abs(previousContent.y - contentBounds.y) >= 1 ||
            Math.abs(previousContent.width - contentBounds.width) >= 1 ||
            Math.abs(previousContent.height - contentBounds.height) > 0.5;

      if (contentChanged) {
        lastContentBoundsRef.current = contentBounds;
        void updateWindowContentBounds(contentBounds, viewport)
          .then((accepted) => {
            if (!accepted) {
              // 前端视口尚未与后端同步时被拒绝：作废本地缓存以便重排后重新上报，绝不拿过期坐标夹紧
              lastContentBoundsRef.current = null;
              return;
            }
            // 内容并集有效落库后才按并集区域夹紧；
            // 拖拽、漫步、像素飞行与贴边停靠由各自流程负责，且遮罩暂空（contentBounds === null）时不触发整窗夹紧
            if (
              contentBounds !== null &&
              !isDraggingRef.current &&
              stateRef.current !== "walk" &&
              stateRef.current !== "pixelFly" &&
              stateRef.current !== "dock"
            ) {
              void clampWindowPosition().catch(() => {
                // 夹紧失败不影响后续交互
              });
            }
          })
          .catch(() => {
            // 上报失败时后端回退整窗尺寸，下一帧会重试
          });
      }
    });
  }, []);

  /**
   * 点击气泡外部（窗口内任意非气泡区域，含宠物本体与透明空白处）时关闭气泡聊天。
   * 使用捕获阶段监听，确保在宠物按下 / 右键菜单等业务处理之前判定并收起气泡，
   * 避免气泡收起引发的窗口收缩与拖拽起手互相干扰。
   */
  useEffect(() => {
    if (!bubbleChatOpen || !isTauriRuntime()) {
      return;
    }

    const handlePointerDownCapture = (event: PointerEvent) => {
      const bubbleNode = bubbleRef.current;
      if (bubbleNode && bubbleNode.contains(event.target as Node)) {
        return;
      }
      // 刚打开气泡聊天后的极短保护窗内忽略外部点击，防止双击连点导致闪开闪关
      if (Date.now() - bubbleChatOpenedAtRef.current < CHAT_OPEN_GUARD_MS) {
        return;
      }
      cancelActiveBubbleRequest();
      setBubbleChatOpen(false);
      // 本轮已收到的回复在关闭后仍按原有胶囊样式继续展示，不重复弹出
      bubbleReplyReceivedRef.current = false;
    };

    window.addEventListener("pointerdown", handlePointerDownCapture, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDownCapture, true);
    };
  }, [bubbleChatOpen, cancelActiveBubbleRequest]);

  useEffect(() => {
    syncInteractiveRects();
    // 结构性变化（气泡/菜单出现与消失、角色与状态切换）后立即重算热区；
    // 文本增量引起的尺寸变化由下方的 ResizeObserver 负责，避免流式期间反复重建观察器。
  }, [
    syncInteractiveRects,
    bubbleText,
    reminders.activeReminder,
    startupWarning,
    bubbleNoticeText,
    bubbleChatOpen,
    menuState.open,
    menuState.x,
    menuState.y,
    petId,
    state,
    form,
    formPhase,
    dockPhase,
    dockEdge,
    flightFacingLeft,
    scale,
    walkDirection,
    flipHorizontal,
  ]);

  // 当前状态对应的贴图地址（用于跟踪 alpha 遮罩来源）
  // 停靠状态要按当前停靠阶段取素材：出现 / 常驻 / 眨眼 / 消失是四张不同贴图，
  // 轮廓采样与命中热区必须跟着阶段一起切换；形态过渡期间优先播放过渡片段。
  const petRenderAsset = resolveRenderAsset(profile, state, dockPhase, formPhase, form);
  const petAssetSrc = petRenderAsset.src;
  const isPetVideo = petAssetSrc.toLowerCase().endsWith(".webm");
  const isAnimatedImage =
    !isPetVideo &&
    (state === "walk" ||
      state === "bell" ||
      (state === "dock" && dockPhase !== "stay") ||
      (form === "pixel" && formPhase === "none"));
  // rAF 回调里要判断「遮罩是否属于当前贴图」，渲染期同步更新（回调总是晚于本次渲染）
  petAssetSrcRef.current = petAssetSrc;
  petRenderAssetRef.current = petRenderAsset;

  // 图片复用缓存的轮廓，视频随解码画面读取轮廓。
  useEffect(() => {
    if (isPetVideo) {
      const video = petRef.current?.querySelector("video");
      petAlphaMaskRef.current = null;
      petAlphaMaskSrcRef.current = null;
      syncInteractiveRects();
      if (!video) {
        return;
      }
      return watchPetVideoAlphaMask(video, (mask) => {
        petAlphaMaskRef.current = mask;
        petAlphaMaskSrcRef.current = petAssetSrc;
        syncInteractiveRects();
      });
    }

    const cached = petMaskCacheRef.current.get(petAssetSrc);
    if (cached) {
      // 先复用已知轮廓，避免切换回来的瞬间出现「无轮廓」空档
      petAlphaMaskRef.current = cached;
      petAlphaMaskSrcRef.current = petAssetSrc;
      syncInteractiveRects();
    } else {
      // 新遮罩就绪前先标记为「不属于当前贴图」，避免旧姿态的遮罩被当成本帧轮廓
      petAlphaMaskSrcRef.current = null;
    }

    // 兜底：再用「自建 crossOrigin 图片」读一次静态轮廓。
    // DOM 里的 <img> 若跨域方式不对或尚未解码完成，读像素会失败；
    // 有这份静态轮廓兜底时，命中 / 撞边 / 行走不会因为「暂时没有轮廓」而停摆。
    let cancelled = false;
    if (!cached) {
      void loadPetAlphaMask(petAssetSrc).then((mask) => {
        if (cancelled || !mask) {
          return;
        }
        // 逐帧采样已经产出更新轮廓时不要覆盖
        if (petAlphaMaskSrcRef.current === petAssetSrc) {
          return;
        }
        petMaskCacheRef.current.set(petAssetSrc, mask);
        petAlphaMaskRef.current = mask;
        petAlphaMaskSrcRef.current = petAssetSrc;
        syncInteractiveRects();
      });
    }

    const image = petRef.current?.querySelector<HTMLImageElement>("img");
    if (!image) {
      return () => {
        cancelled = true;
      };
    }
    // 静态图只采样一次，动态 WebP 以小画布 + 定时节流持续跟随当前可见帧。
    // 采样失败（临时解码失败）时不清空缓存，下一轮继续重试。
    const stopWatchingMask = watchPetImageAlphaMask(
      image,
      (mask) => {
        if (mask) {
          petMaskCacheRef.current.set(petAssetSrc, mask);
          petAlphaMaskRef.current = mask;
          petAlphaMaskSrcRef.current = petAssetSrc;
        } else {
          petAlphaMaskRef.current = null;
          petAlphaMaskSrcRef.current = null;
        }
        // 轮廓变化后立即按当前可见帧重报热区与碰撞边界
        syncInteractiveRects();
      },
      { animated: isAnimatedImage }
    );
    return () => {
      cancelled = true;
      stopWatchingMask();
    };
  }, [isAnimatedImage, isPetVideo, petAssetSrc, syncInteractiveRects]);

  // 一次性片段素材预热：贴边四段与像素待机等图片素材按需预取（跳过 .webm 视频避免无效解码错误）
  useEffect(() => {
    if (typeof Image === "undefined") {
      return;
    }
    const { dockSegments, formAssets, assets } = profile;
    const sources = Array.from(
      new Set(
        [
          ...Object.values(dockSegments).map((segment) => segment?.src),
          assets.bell?.src,
          assets.pixelIdle?.src,
          assets.pixelFly?.src,
          formAssets.toPixel?.src,
          formAssets.toHuman?.src,
        ].filter(
          (src): src is string =>
            typeof src === "string" &&
            src.length > 0 &&
            !src.toLowerCase().endsWith(".webm")
        )
      )
    );
    sources.forEach((src) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = src;
    });
  }, [profile.dockSegments, profile.formAssets, profile.assets]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      syncInteractiveRects();
    });

    // 监听根视口尺寸变化，避免窗口缩扩时宠物自身宽高未变而漏算坐标
    observer.observe(document.documentElement);
    if (petRef.current) {
      observer.observe(petRef.current);
    }
    if (bubbleRef.current) {
      observer.observe(bubbleRef.current);
    }
    if (menuRef.current) {
      observer.observe(menuRef.current);
    }
    if (dismissLayerRef.current) {
      observer.observe(dismissLayerRef.current);
    }

    window.addEventListener("resize", syncInteractiveRects);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncInteractiveRects);
    };
  }, [syncInteractiveRects, bubbleText, reminders.activeReminder, startupWarning, bubbleNoticeText, bubbleChatOpen, menuState.open]);

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenTray: () => void = () => {};
    let unlistenMove: () => void = () => {};
    let unlistenResetPosition: () => void = () => {};
    let unlistenChatReply: () => void = () => {};
    let unlistenChatDelta: () => void = () => {};
    let unlistenBubbleChatClosed: () => void = () => {};
    let unlistenGameCompat: () => void = () => {};
    let unlistenMainResized: () => void = () => {};
    let unlistenPixelFormCmd: () => void = () => {};
    let unlistenPixelStateReq: () => void = () => {};
    let unlistenMenuAction: () => void = () => {};
    let unlistenMenuClosed: () => void = () => {};

    // 启动时读取本地持久化配置
    void getSettings()
      .then((payload) => {
        if (!disposed) {
          applySettings(payload.settings, true);
        }
      })
      .catch((error: unknown) => {
        if (disposed) {
          return;
        }
        // 读配置失败时界面会停在默认值（角色/缩放/AI 配置都不对），必须让用户看见
        setLlmConfigured(false);
        setStartupWarning(
          `读取本机配置失败，当前按默认设置运行：${normalizeChatErrorText(error)}`
        );
      });

    // 实时同步来自设置窗口、托盘或其他操作触发的配置变更
    void subscribeSettingsChanged((nextSettings) => {
      if (!disposed) {
        applySettings(nextSettings, false);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenSettings = unlisten;
      }
    });

    void subscribeTrayEvents({
      onSwitchPet: (nextPetId) => {
        if (currentPetIdRef.current !== nextPetId) {
          currentPetIdRef.current = nextPetId;
          switchPet(nextPetId);
        }
      },
      onPassthroughChanged: (locked) => {
        setPassthroughLockedState(locked);
        if (locked) {
          closeMenu();
          if (bubbleChatOpenRef.current) {
            cancelActiveBubbleRequest();
            setBubbleChatOpen(false);
          }
        }
      },
      onAlwaysOnTopChanged: (enabled) => {
        setAlwaysOnTop(enabled);
      },
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenTray = unlisten;
      }
    });

    void subscribeWindowMoved(() => {
      if (isDraggingRef.current && !settlingRef.current) {
        scheduleDragSettle();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenMove = unlisten;
      }
    });

    // 订阅流式增量事件，驱动气泡聊天实时输出
    void subscribeChatDelta((event) => {
      if (disposed) {
        return;
      }
      const active = activeBubbleReqRef.current;
      if (!active || active.requestId !== event.requestId) {
        return;
      }
      if (event.delta) {
        bubbleStreamingTextRef.current += event.delta;
        scheduleBubbleDeltaFlush();
      }
      if (event.error) {
        if (event.done) {
          active.streamError = event.error;
        } else {
          // 未结束前收到的属于非致命过程提示（如看屏授权撤销），独立呈现在轻提示条
          setBubbleNoticeText(event.error);
        }
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenChatDelta = unlisten;
      }
    });

    // 订阅主窗口尺寸调整完成广播，在下一帧立即按新视口重算热区
    void subscribeMainWindowResized(() => {
      if (!disposed) {
        // 尺寸变化后后端已作废旧轮廓/并集（并把尺寸不匹配的上报复位为「未知」），
        // 这里必须清掉本地去重缓存，保证新布局一定会重新上报，否则后端会一直拿不到
        // 合法数据、夹紧全部失效（或反过来用旧数据把窗口拽走）。
        lastVisualBoundsRef.current = null;
        lastContentBoundsRef.current = null;
        window.requestAnimationFrame(syncInteractiveRects);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenMainResized = unlisten;
      }
    });

    // 订阅独立对话窗口的回复摘要事件，仅在仍为对应角色时在主宠物气泡同步播报
    void subscribeChatReplyBubble((event) => {
      // 独立对话窗口的回复属于真实用户活动，刷新空闲计时
      if (!disposed) {
        lastInteractionAtRef.current = Date.now();
      }
      if (
        !disposed &&
        event.petId === currentPetIdRef.current &&
        event.preview.trim()
      ) {
        // 气泡聊天展开时，回复内容由会话历史同步负责展示，这里只解除可能残留的流式态，
        // 避免气泡一直停在「正在思考」；未展开时才用台词气泡播报摘要。
        if (bubbleChatOpenRef.current) {
          setBubbleStreaming(false);
          return;
        }
        stopActiveWalkRef.current();
        sayLine(event.preview, "happy");
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenChatReply = unlisten;
      }
    });

    // 订阅游戏兼容模式状态事件，激活期间暂停桌面自主漫步；hide 行为触发时兜底同步收起气泡
    void subscribeGameCompatChanged((event) => {
      if (!disposed) {
        setGameCompatActive(event.active);
        if (event.active && event.behavior === "hide" && bubbleChatOpenRef.current) {
          cancelActiveBubbleRequest();
          bubbleReplyReceivedRef.current = false;
          setBubbleChatOpen(false);
        }
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenGameCompat = unlisten;
      }
    });

    // 订阅后端主动收起气泡聊天通知（例如游戏兼容隐藏触发气泡收缩时同步关闭前端 UI）
    void subscribeBubbleChatClosed(() => {
      if (!disposed && bubbleChatOpenRef.current) {
        cancelActiveBubbleRequest();
        bubbleReplyReceivedRef.current = false;
        setBubbleChatOpen(false);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenBubbleChatClosed = unlisten;
      }
    });

    // 兼容旧事件通知：主窗口响应重置位置
    if (isTauriRuntime()) {
      void listen("pet:request-reset-position", () => {
        void resetPetPosition();
      })
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlistenResetPosition = unlisten;
          }
        })
        .catch(() => {
          // 注册失败仅影响这条兼容通道，其余订阅不受影响
        });
    }

    // 响应设置页发来的像素形态手动切换 / 飞行起降指令，以及运行态查询请求
    void subscribePixelFormCommand((action) => {
      if (disposed) {
        return;
      }
      if (action === "toggleForm") {
        manualPixelFormHandlerRef.current();
      } else {
        manualPixelFlightHandlerRef.current();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenPixelFormCmd = unlisten;
      }
    });

    void subscribePixelFormStateRequest(() => {
      if (!disposed) {
        void emitPixelFormRuntimeState({
          petId: currentPetIdRef.current,
          form: formRef.current,
          formPhase: formPhaseRef.current,
          flying: stateRef.current === "pixelFly",
        });
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenPixelStateReq = unlisten;
      }
    });

    // 订阅独立右键菜单弹窗发回的动作指令与被动关闭通知
    void subscribeContextMenuAction((action) => {
      if (!disposed) {
        menuActionHandlerRef.current(action);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenMenuAction = unlisten;
      }
    });

    void subscribeContextMenuClosed((closedRequestSeq) => {
      if (
        !disposed &&
        shouldApplyRemoteMenuClosed(closedRequestSeq, menuRequestSeqRef.current)
      ) {
        if (menuOpenRef.current) {
          menuClosedByRemoteAtRef.current = Date.now();
        }
        closeMenu();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenMenuClosed = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenTray();
      unlistenMove();
      unlistenResetPosition();
      unlistenChatReply();
      unlistenChatDelta();
      unlistenBubbleChatClosed();
      unlistenGameCompat();
      unlistenMainResized();
      unlistenPixelFormCmd();
      unlistenPixelStateReq();
      unlistenMenuAction();
      unlistenMenuClosed();
      cancelActiveBubbleRequest();
      void setBubbleChatOpenRemote(false);
      if (rectSyncRafRef.current !== null) {
        window.cancelAnimationFrame(rectSyncRafRef.current);
        rectSyncRafRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      if (doubleClickSettleTimerRef.current !== null) {
        window.clearTimeout(doubleClickSettleTimerRef.current);
        doubleClickSettleTimerRef.current = null;
      }
    };
  }, [
    applySettings,
    cancelActiveBubbleRequest,
    closeMenu,
    sayLine,
    scheduleBubbleDeltaFlush,
    scheduleDragSettle,
    switchPet,
    syncInteractiveRects,
  ]);

  const isPixelFlying = state === "pixelFly";
  // 每次角色 / 形态 / 飞行态变化后向设置窗口同步运行状态，驱动「像素形态」面板按钮状态
  useEffect(() => {
    if (!supportsPixelFormRuntime) {
      return;
    }
    void emitPixelFormRuntimeState({
      petId,
      form,
      formPhase,
      flying: isPixelFlying,
    });
  }, [petId, form, formPhase, isPixelFlying, supportsPixelFormRuntime]);

  // 跨窗口气泡镜像：历史落盘与对话窗口实时增量两条事件，收敛到同一个气泡展示态
  useBubbleChatMirror({
    currentPetIdRef,
    lastInteractionAtRef,
    activeBubbleReqRef,
    bubbleHistoryRevisionRef,
    bubbleClearGenerationRef,
    bubbleMirrorRef,
    mirrorStreamActiveRef,
    bubbleStreamingTextRef,
    cancelBubbleDeltaFlush,
    onApplyHistory: (preview) => {
      bubbleHistoryLoadSeqRef.current += 1;
      setBubbleLastUserText(preview.lastUserText);
      setBubbleReplyText(preview.replyText);
      setBubbleStreaming(false);
      setBubbleErrorText(null);
      setBubbleNoticeText(null);
    },
    onClearActiveRequest: () => {
      bubbleHistoryLoadSeqRef.current += 1;
      cancelActiveBubbleRequest();
      activeBubbleReqRef.current = null;
      bubbleReplyReceivedRef.current = false;
      setBubbleNoticeText(null);
    },
    onApplyMirror: (view) => {
      setBubbleReplyText(view.text);
      setBubbleStreaming(view.streaming);
      setBubbleErrorText(view.error);
    },
  });

  // 切换角色时取消旧气泡流式请求，重置镜像态与截屏缓存，并切换到新角色的输入草稿与最近会话摘要
  useEffect(() => {
    cancelActiveBubbleRequest();
    activeBubbleReqRef.current = null;
    bubbleStreamingTextRef.current = "";
    setBubbleStreaming(false);
    mirrorStreamActiveRef.current = false;
    bubbleMirrorRef.current = EMPTY_BUBBLE_MIRROR;
    screenFrameCacheRef.current = null;
    bubbleReplyReceivedRef.current = false;
    setBubbleErrorText(null);
    setBubbleNoticeText(null);
    setBubbleLastUserText("");
    setBubbleReplyText("");
    setBubbleInput(bubbleDraftByPetRef.current[petId] ?? "");
    void syncBubblePreviewFromHistory(petId);
  }, [cancelActiveBubbleRequest, petId, syncBubblePreviewFromHistory]);

  // 同步主窗口气泡聊天展开状态给 Rust 后端，并在窗口缩扩完成后兜底重算交互热区
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;
    let fallbackTimer: number | null = null;

    const syncPromise = setBubbleChatOpenRemote(bubbleChatOpen)
      .catch(() => {
        // 同步失败时仍走兜底热区重算，不阻断后续右键菜单串行等待
      })
      .finally(() => {
        if (pendingBubbleSyncRef.current === syncPromise) {
          pendingBubbleSyncRef.current = null;
        }
        if (cancelled) {
          return;
        }
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          if (!cancelled) {
            syncInteractiveRects();
          }
        });
        fallbackTimer = window.setTimeout(() => {
          fallbackTimer = null;
          if (!cancelled) {
            syncInteractiveRects();
          }
        }, 80);
      });
    pendingBubbleSyncRef.current = syncPromise;

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
      }
    };
  }, [bubbleChatOpen, syncInteractiveRects]);

  // 漫步落点记忆做节流：一次漫步只移动几十像素，没必要每次都原子落盘（写放大）
  const persistWalkedPosition = useCallback(() => {
    if (!rememberPositionRef.current) {
      return;
    }
    const now = Date.now();
    if (now - lastWalkPersistAtRef.current < WALK_POSITION_PERSIST_INTERVAL_MS) {
      return;
    }
    lastWalkPersistAtRef.current = now;
    void saveCurrentPetPosition().catch(() => {
      // 位置落盘失败不影响漫步，下一次节流窗口内会再尝试
    });
  }, []);

  /**
   * 停靠落位必须用「常驻」姿态的轮廓
   *
   * 出现 / 消失是贴着画布边缘滑动的过渡帧，轮廓只有一条细边（实测出现首帧仅 15×90 像素），
   * 按它落位会把窗口贴到错的位置。四段停靠素材共用同一张画布，因此用常驻段的静态轮廓
   * 配合当前贴图元素的布局盒就能算出正确落点。
   * 没有拆分停靠阶段的角色沿用当前可见帧轮廓（与拆分前的行为完全一致）。
   */
  const resolveDockAlignMask = useCallback(
    (retry: () => void) => {
      const currentProfile = getPetProfile(currentPetIdRef.current);
      if (Object.keys(currentProfile.dockSegments).length === 0) {
        return currentAlphaMask();
      }
      const staySrc = getDockSegmentAsset(currentProfile, "stay").src;
      const cached = petMaskCacheRef.current.get(staySrc);
      if (cached) {
        return cached;
      }
      // 常驻段还没被渲染过（材质缓存里没有）时，用自建 crossOrigin 图片静态采样一次；
      // 采样完成后重新给足逐帧重试次数再落位。
      if (dockStayMaskLoadingRef.current !== staySrc) {
        dockStayMaskLoadingRef.current = staySrc;
        void loadPetAlphaMask(staySrc).then((mask) => {
          dockStayMaskLoadingRef.current = null;
          if (!mask || unmountedRef.current) {
            return;
          }
          petMaskCacheRef.current.set(staySrc, mask);
          retry();
        });
      }
      return null;
    },
    [currentAlphaMask]
  );

  /**
   * 当前渲染的贴图是否已经是贴边素材
   *
   * 落位要用贴边贴图的布局盒来换算轮廓坐标：状态刚切到 `dock`、React 还没提交
   * 新贴图时，`img` 仍是漫步贴图（宽高比不同），此时算出的落点会偏。
   */
  const isDockSegmentRendered = useCallback(() => {
    const renderedSrc = petAssetSrcRef.current;
    if (!renderedSrc) {
      return false;
    }
    const currentProfile = getPetProfile(currentPetIdRef.current);
    const segmentSrcs = Object.values(currentProfile.dockSegments)
      .map((segment) => segment?.src)
      .filter((src): src is string => Boolean(src));
    if (segmentSrcs.length > 0) {
      return segmentSrcs.includes(renderedSrc);
    }
    // 没拆分阶段的角色只有一张停靠贴图：确认当前渲染的确实是它
    return renderedSrc === (currentProfile.assets.dock?.src ?? "");
  }, []);

  // 停靠贴边：等停靠贴图的 alpha 轮廓就绪后，把轮廓交给后端一次性算出落位。
  // 轮廓缺失（贴图刚切换 / 遮罩还在解码）时逐帧重试，最多 DOCK_ALIGN_MAX_ATTEMPTS 帧，
  // 覆盖「首帧延迟」而不需要任何固定延时；后端返回 snapped:false 或失败时不再重置计数，防止死循环。
  const alignDockToEdge = useCallback(
    (side: "left" | "right", token: number) => {
      let attempts = 0;
      const scheduleAttempt = () => {
        if (
          unmountedRef.current ||
          token !== dockSessionTokenRef.current ||
          stateRef.current !== "dock" ||
          dockAlignRafRef.current !== null ||
          attempts >= DOCK_ALIGN_MAX_ATTEMPTS
        ) {
          return;
        }
        dockAlignRafRef.current = window.requestAnimationFrame(attempt);
      };
      // 常驻轮廓异步加载完成时最多保留一次落位机会，仍受 DOCK_ALIGN_MAX_ATTEMPTS 上限约束
      const retryOnMaskReady = () => {
        if (token !== dockSessionTokenRef.current) {
          return;
        }
        if (attempts >= DOCK_ALIGN_MAX_ATTEMPTS) {
          attempts = DOCK_ALIGN_MAX_ATTEMPTS - 1;
        }
        scheduleAttempt();
      };

      function attempt() {
        dockAlignRafRef.current = null;
        if (
          unmountedRef.current ||
          token !== dockSessionTokenRef.current ||
          isDraggingRef.current ||
          stateRef.current !== "dock"
        ) {
          return;
        }
        attempts += 1;
        const imageBox = measureLayoutBox(
          petRef.current?.querySelector<HTMLElement>("img, video") ?? null
        );
        const mask = isDockSegmentRendered()
          ? resolveDockAlignMask(retryOnMaskReady)
          : null;
        if (!mask || !imageBox) {
          scheduleAttempt();
          return;
        }
        const bounds = maskContentRect(mask, imageBox, petFlippedRef.current);
        void dockPetToEdge(side, bounds)
          .then((outcome) => {
            if (token !== dockSessionTokenRef.current) {
              return;
            }
            // snapped=false 说明轮廓尺寸不可用（例如贴图尚未布局完成），在剩余上限内再试
            if (!outcome.snapped) {
              scheduleAttempt();
            }
          })
          .catch(() => {
            if (token === dockSessionTokenRef.current) {
              scheduleAttempt();
            }
          });
      }

      attempt();
    },
    [isDockSegmentRendered, resolveDockAlignMask]
  );

  // 停靠落位入口（组件级复用）：关闭自主漫步时也能在边缘触发贴边停靠
  const dockAtEdgeNow = useCallback(
    (inwardDir: -1 | 1) => {
      if (
        unmountedRef.current ||
        isDraggingRef.current ||
        formRef.current !== "human" ||
        formPhaseRef.current !== "none" ||
        edgeBehaviorRef.current === "bounce"
      ) {
        return;
      }
      clearActiveWalkTimersRef.current();
      cancelDockAlign();
      const token = dockSessionTokenRef.current;
      const side: "left" | "right" = inwardDir > 0 ? "left" : "right";
      walkDirectionRef.current = inwardDir;
      setWalkDirection(inwardDir);
      lastEdgeBounceDirectionRef.current = inwardDir;
      setDockEdge(side);
      persistWalkedPosition();
      stateRef.current = "dock";
      dockAtEdge();
      // 停靠贴图与漫步贴图宽高比不同，需等停靠贴图轮廓就绪后由后端一次性算准落位
      dockAlignRafRef.current = window.requestAnimationFrame(() =>
        alignDockToEdge(side, token)
      );
      if (!isDraggingRef.current) {
        ensureWalkScheduledRef.current();
      }
    },
    [alignDockToEdge, cancelDockAlign, dockAtEdge, persistWalkedPosition]
  );

  /** 判断当前状态与冷却是否允许发起边缘停靠接近检查 */
  const canAttemptEdgeDock = useCallback((trigger: EdgeDockTrigger): boolean => {
    if (unmountedRef.current || !isTauriRuntime()) {
      return false;
    }
    if (formRef.current !== "human" || formPhaseRef.current !== "none") {
      return false;
    }
    if (
      lockPositionRef.current ||
      passthroughLockedRef.current ||
      menuOpenRef.current ||
      bubbleChatOpenRef.current ||
      gameCompatActiveRef.current ||
      isDraggingRef.current
    ) {
      return false;
    }
    if (edgeBehaviorRef.current === "bounce") {
      return false;
    }
    if (stateRef.current !== "idle") {
      return false;
    }
    return isEdgeDockCooldownElapsed(lastDockExitAtRef.current, Date.now(), trigger);
  }, []);

  /** 统一的边缘停靠触发检查：查询后端靠近哪一侧边缘，并按触发来源概率决定是否贴边 */
  const triggerEdgeDockCheck = useCallback(
    async (trigger: EdgeDockTrigger): Promise<void> => {
      if (!canAttemptEdgeDock(trigger)) {
        return;
      }
      const checkToken = (edgeDockCheckTokenRef.current += 1);
      const side = await getPetEdgeProximity(EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX);
      if (checkToken !== edgeDockCheckTokenRef.current || !canAttemptEdgeDock(trigger)) {
        return;
      }
      if (!side || !shouldTriggerEdgeDock(edgeBehaviorRef.current, trigger)) {
        return;
      }
      dockAtEdgeNow(resolveDockInwardDirection(side));
    },
    [canAttemptEdgeDock, dockAtEdgeNow]
  );

  triggerEdgeDockCheckRef.current = triggerEdgeDockCheck;

  // 组件卸载时统一作废异步停靠对齐与边缘检测定时器
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (dragDockCheckTimerRef.current !== null) {
        window.clearTimeout(dragDockCheckTimerRef.current);
        dragDockCheckTimerRef.current = null;
      }
      if (formReturnDockTimerRef.current !== null) {
        window.clearTimeout(formReturnDockTimerRef.current);
        formReturnDockTimerRef.current = null;
      }
      cancelDockAlign();
    };
  }, [cancelDockAlign]);

  // 当切入不允许停靠的场景或将边缘行为改为 "bounce" 时清理停靠状态；
  // 仅关闭自主漫步或切换到 "random" 时保留当前停靠姿态
  useEffect(() => {
    if (
      !isTauriRuntime() ||
      form !== "human" ||
      formPhase !== "none" ||
      lockPosition ||
      passthroughLocked ||
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive ||
      frostBell.quietModeActive ||
      edgeBehavior === "bounce"
    ) {
      cancelDockAlign();
      pendingDockWalkRef.current = null;
      if (stateRef.current === "dock") {
        lastDockExitAtRef.current = Date.now();
      }
      setDockEdge(null);
      clearDock();
    }
  }, [
    bubbleChatOpen,
    cancelDockAlign,
    clearDock,
    edgeBehavior,
    form,
    formPhase,
    frostBell.quietModeActive,
    gameCompatActive,
    lockPosition,
    menuState.open,
    passthroughLocked,
  ]);

  // 桌面自主漫步调度：仅在允许漫步、未锁定位置、未处于游戏兼容保护且未打开菜单/气泡聊天时生效
  useEffect(() => {
    if (
      !isTauriRuntime() ||
      !autoWalkEnabled ||
      // 漫步是人形行为：像素形态与形态过渡期间一律停表，避免与飞行抢窗口
      form !== "human" ||
      formPhase !== "none" ||
      lockPosition ||
      passthroughLocked ||
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive ||
      frostBell.quietModeActive
    ) {
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
      clearActiveWalkTimersRef.current = () => {};
      ensureWalkScheduledRef.current = () => {};
      startWalkNowRef.current = () => {};
      pendingDockWalkRef.current = null;
      setWalkDirection(null);
      setWalking(false);
      return;
    }

    let cancelled = false;
    let idleWaitTimer: number | null = null;
    let walkStopTimer: number | null = null;
    let stepTimer: number | null = null;
    let stepping = false;

    const clearActiveWalkTimers = () => {
      if (walkStopTimer !== null) {
        window.clearTimeout(walkStopTimer);
        walkStopTimer = null;
      }
      if (stepTimer !== null) {
        window.clearInterval(stepTimer);
        stepTimer = null;
      }
      stepping = false;
    };

    clearActiveWalkTimersRef.current = clearActiveWalkTimers;

    const clearAllWalkTimers = () => {
      if (idleWaitTimer !== null) {
        window.clearTimeout(idleWaitTimer);
        idleWaitTimer = null;
      }
      clearActiveWalkTimers();
    };

    /** 真正起步：清掉停靠朝向、切到漫步状态，并按当前速度档位持续步进 */
    const startWalk = (direction: -1 | 1, speak: boolean) => {
      if (cancelled || isDraggingRef.current) {
        return;
      }
      cancelDockAlign();
      if (stateRef.current === "dock") {
        lastDockExitAtRef.current = Date.now();
      }
      setDockEdge(null);
      walkDirectionRef.current = direction;
      setWalkDirection(direction);
      setWalking(true, speak);

      const speedCfg = WALK_STEP_CONFIG[walkSpeed];
      let stepFailures = 0;
      stepTimer = window.setInterval(() => {
        if (cancelled || stepping || isDraggingRef.current || stateRef.current !== "walk") {
          return;
        }
        stepping = true;
        void stepPetWalk(walkDirectionRef.current, speedCfg.stepPx)
          .then((result) => {
            stepFailures = 0;
            if (cancelled || stateRef.current !== "walk") {
              return;
            }
            if (result.hitEdge) {
              const inwardDir: -1 | 1 = result.direction < 0 ? -1 : 1;
              if (shouldTriggerEdgeDock(edgeBehaviorRef.current, "walkHit")) {
                // 贴边停靠：停在边缘进入 dock 状态，并把下一次起步方向设为向内
                dockAtEdgeNow(inwardDir);
                return;
              }
              walkDirectionRef.current = inwardDir;
              lastEdgeBounceDirectionRef.current = inwardDir;
              setWalkDirection(inwardDir);
            }
          })
          .catch(() => {
            // 后端不可用（窗口销毁/退出中）时不要每秒刷出一串未处理拒绝，连续失败即中止本轮漫步
            stepFailures += 1;
            if (stepFailures >= 3) {
              stepFailures = 0;
              stopActiveWalkRef.current();
            }
          })
          .finally(() => {
            stepping = false;
          });
      }, speedCfg.intervalMs);

      const durationMs = 3000 + Math.floor(Math.random() * 2800);
      walkStopTimer = window.setTimeout(() => {
        walkStopTimer = null;
        // persistWalkedPosition 由 stopActiveWalk 统一处理，避免重复落盘
        stopActiveWalkRef.current();
        if (!cancelled) {
          void triggerEdgeDockCheckRef.current("walkStop");
        }
      }, durationMs);
    };

    startWalkNowRef.current = startWalk;

    const scheduleNextWalk = () => {
      if (cancelled || idleWaitTimer !== null) {
        return;
      }
      const waitMs = 8000 + Math.floor(Math.random() * 9000);
      idleWaitTimer = window.setTimeout(() => {
        idleWaitTimer = null;
        // 贴边停靠时允许到点后继续漫步（会优先朝远离边缘的方向起步）
        const inWalkableState =
          stateRef.current === "idle" || stateRef.current === "dock";
        if (cancelled || isDraggingRef.current || !inWalkableState) {
          if (!cancelled && stateRef.current !== "sleep") {
            scheduleNextWalk();
          }
          return;
        }

        // 若上次漫步刚撞边（反弹或停靠），优先沿远离边界的方向起步，否则随机左右
        const preferredDir = lastEdgeBounceDirectionRef.current;
        const nextDir: -1 | 1 =
          preferredDir !== null ? preferredDir : Math.random() < 0.5 ? -1 : 1;
        lastEdgeBounceDirectionRef.current = null;
        const speak = Math.random() < 0.35;

        // 贴边离场先播「消失」：宠物缩回屏幕边缘后再起步，避免「还没缩回去就开始走」。
        // 没有消失素材的角色（`beginDockExit` 返回 false）直接起步。
        if (stateRef.current === "dock" && beginDockExit()) {
          pendingDockWalkRef.current = { direction: nextDir, speak };
          return;
        }
        startWalk(nextDir, speak);
      }, waitMs);
    };

    // 封装活跃漫步清理逻辑，供打断或结束漫步时清除活跃步进定时器并继续待机排期
    stopActiveWalkRef.current = () => {
      clearActiveWalkTimers();
      pendingDockWalkRef.current = null;
      setWalkDirection(null);
      setDockEdge(null);
      if (stateRef.current === "walk") {
        stateRef.current = formRef.current === "pixel" ? "pixelIdle" : "idle";
      }
      setWalking(false);
      // 被打断（拖拽/菜单/入睡）时也要记住当前落点，否则退出后位置会回退到更早一次落盘
      persistWalkedPosition();
      if (!cancelled && !isDraggingRef.current && stateRef.current !== "sleep") {
        scheduleNextWalk();
      }
    };

    // 彻底清理全部漫步计时器（含 idleWaitTimer），供进入睡眠状态时使用
    cancelAllWalkRef.current = () => {
      clearAllWalkTimers();
      pendingDockWalkRef.current = null;
      setWalkDirection(null);
      setDockEdge(null);
      setWalking(false);
    };

    ensureWalkScheduledRef.current = () => {
      if (
        !cancelled &&
        !isDraggingRef.current &&
        (stateRef.current === "idle" || stateRef.current === "dock") &&
        idleWaitTimer === null &&
        stepTimer === null &&
        walkStopTimer === null
      ) {
        scheduleNextWalk();
      }
    };

    if (stateRef.current !== "sleep") {
      scheduleNextWalk();
    }

    return () => {
      cancelled = true;
      clearAllWalkTimers();
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
      clearActiveWalkTimersRef.current = () => {};
      ensureWalkScheduledRef.current = () => {};
      startWalkNowRef.current = () => {};
      pendingDockWalkRef.current = null;
      setWalkDirection(null);
      setWalking(false);
    };
  }, [
    autoWalkEnabled,
    beginDockExit,
    bubbleChatOpen,
    cancelDockAlign,
    dockAtEdgeNow,
    form,
    formPhase,
    frostBell.quietModeActive,
    gameCompatActive,
    lockPosition,
    menuState.open,
    passthroughLocked,
    persistWalkedPosition,
    setWalking,
    walkSpeed,
  ]);

  // 追踪离开停靠的时间戳并同步清理停靠边缘方向；同时保留入睡清表与醒来恢复漫步排期
  useEffect(() => {
    const prevState = prevDockStateRef.current;
    prevDockStateRef.current = state;
    if (prevState === "dock" && state !== "dock") {
      lastDockExitAtRef.current = Date.now();
      cancelDockAlign();
      setDockEdge(null);
      if (state !== "walk") {
        setWalkDirection(null);
      }
    }

    if (state === "sleep") {
      cancelAllWalkRef.current();
    } else if (state === "idle") {
      ensureWalkScheduledRef.current();
    }
  }, [cancelDockAlign, state]);

  // 像素形态切回人形且过渡结束后短延时检查是否靠近边缘并触发贴边停靠
  useEffect(() => {
    if (formReturnDockTimerRef.current !== null) {
      window.clearTimeout(formReturnDockTimerRef.current);
      formReturnDockTimerRef.current = null;
    }
    if (formPhase !== "none") {
      return;
    }
    const prevForm = prevFormForDockRef.current;
    prevFormForDockRef.current = form;
    if (isTauriRuntime() && prevForm !== "human" && form === "human") {
      formReturnDockTimerRef.current = window.setTimeout(() => {
        formReturnDockTimerRef.current = null;
        void triggerEdgeDockCheckRef.current("formReturn");
      }, DRAG_SETTLE_DEBOUNCE_MS);
    }
    return () => {
      if (formReturnDockTimerRef.current !== null) {
        window.clearTimeout(formReturnDockTimerRef.current);
        formReturnDockTimerRef.current = null;
      }
    };
  }, [form, formPhase]);

  // 独立边缘待机检查调度：人形待机且允许贴边时按 12–22s 随机间隔触发边缘接近检测
  useEffect(() => {
    if (
      !isTauriRuntime() ||
      state !== "idle" ||
      form !== "human" ||
      formPhase !== "none" ||
      lockPosition ||
      passthroughLocked ||
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive ||
      frostBell.quietModeActive ||
      edgeBehavior === "bounce"
    ) {
      return;
    }

    let cancelled = false;
    let timer: number | null = null;

    const scheduleCheck = () => {
      if (cancelled) {
        return;
      }
      const delayMs =
        IDLE_EDGE_CHECK_MIN_MS +
        Math.floor(Math.random() * (IDLE_EDGE_CHECK_MAX_MS - IDLE_EDGE_CHECK_MIN_MS));
      timer = window.setTimeout(() => {
        timer = null;
        if (cancelled) {
          return;
        }
        void triggerEdgeDockCheckRef.current("idle").finally(() => {
          if (!cancelled && stateRef.current === "idle") {
            scheduleCheck();
          }
        });
      }, delayMs);
    };

    scheduleCheck();

    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [
    bubbleChatOpen,
    edgeBehavior,
    form,
    formPhase,
    frostBell.quietModeActive,
    gameCompatActive,
    lockPosition,
    menuState.open,
    passthroughLocked,
    state,
  ]);

  /**
   * 像素飞行会话的生命周期
   *
   * 起飞时定一个截止时间（到点自行降落），一旦离开飞行状态就清空全部运动状态，
   * 下次起飞重新选点。把「会话」和「控制器」分开：菜单 / 聊天导致的暂停不会
   * 重置会话，恢复后会接着按剩余时间飞。
   */
  useEffect(() => {
    if (state === "pixelFly") {
      if (flightSessionEndRef.current === null) {
        const sessionMs =
          FLIGHT_SESSION_MIN_MS +
          Math.floor(Math.random() * (FLIGHT_SESSION_MAX_MS - FLIGHT_SESSION_MIN_MS));
        flightSessionEndRef.current = Date.now() + sessionMs;
      }
      return;
    }
    flightSessionEndRef.current = null;
    flightVelocityRef.current = { x: 0, y: 0 };
    flightTargetRef.current = null;
    flightCenterRef.current = null;
    flightBoundsRef.current = null;
  }, [state]);

  /**
   * 像素形态自主飞行控制器
   *
   * 视频只负责姿势，位移全部交给 Rust 的 `step_pet_move`：它按当前显示器工作区、
   * DPI 与**角色本体轮廓**夹紧，并回传轮廓中心与可用范围供这里选点。
   * 只有「像素形态 + 飞行中」才会跑，漫步控制器此时已停表，因此同一时刻
   * 只有一个控制器在写窗口位置。
   */
  useEffect(() => {
    if (
      !isTauriRuntime() ||
      form !== "pixel" ||
      formPhase !== "none" ||
      state !== "pixelFly" ||
      lockPosition ||
      passthroughLocked ||
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive ||
      frostBell.quietModeActive
    ) {
      return;
    }

    let cancelled = false;
    let ticking = false;
    let lastTickAt = performance.now();

    /** 到点自行降落，并把当前落点落盘 */
    const land = () => {
      flightSessionEndRef.current = null;
      stopFlying();
      if (rememberPositionRef.current) {
        void saveCurrentPetPosition().catch(() => {
          // 落盘失败不影响下次起飞，下一次交互还会再落盘
        });
      }
    };

    const runStep = async (dtSeconds: number) => {
      try {
        let bounds = flightBoundsRef.current;
        let center = flightCenterRef.current;
        // 首帧先用 (0,0) 探一次几何：窗口不动，但能拿到轮廓中心与可用范围
        if (!bounds || !center) {
          const probe = await stepPetMove(0, 0);
          if (cancelled || probe.blocked) {
            return;
          }
          bounds = { minX: probe.minX, minY: probe.minY, maxX: probe.maxX, maxY: probe.maxY };
          center = { x: probe.centerX, y: probe.centerY };
          flightBoundsRef.current = bounds;
          flightCenterRef.current = center;
        }

        const plan = planFlightStep({
          center,
          target: flightTargetRef.current,
          velocity: flightVelocityRef.current,
          bounds,
          facingLeft: flightFacingRef.current,
          dtSeconds,
        });
        flightTargetRef.current = plan.target;
        if (plan.facingLeft !== flightFacingRef.current) {
          flightFacingRef.current = plan.facingLeft;
          setFlightFacingLeft(plan.facingLeft);
        }

        // 位移小于半个物理像素时不发 IPC（DPI 换算后仍会取整成 0）
        if (Math.abs(plan.step.x) < 0.4 && Math.abs(plan.step.y) < 0.4) {
          flightVelocityRef.current = plan.velocity;
          return;
        }

        const outcome: MoveStepOutcome = await stepPetMove(plan.step.x, plan.step.y);
        if (cancelled) {
          return;
        }
        if (outcome.blocked) {
          // 被临时状态挡住（锁定位置 / 拖拽 / 菜单等后端侧状态）：保留运动状态待恢复
          flightVelocityRef.current = plan.velocity;
          return;
        }

        flightCenterRef.current = { x: outcome.centerX, y: outcome.centerY };
        flightBoundsRef.current = {
          minX: outcome.minX,
          minY: outcome.minY,
          maxX: outcome.maxX,
          maxY: outcome.maxY,
        };
        flightVelocityRef.current = {
          x: outcome.hitX ? 0 : plan.velocity.x,
          y: outcome.hitY ? 0 : plan.velocity.y,
        };
        // 后端报告撞边（轮廓贴住工作区边界）时立刻改选目标，避免继续顶着墙飞
        if (outcome.hitX || outcome.hitY) {
          flightTargetRef.current = null;
        }
      } catch {
        // 单帧 IPC 失败不终止飞行：下一帧继续，连续失败的场景由窗口不可见等状态兜住
      }
    };

    const tick = () => {
      if (cancelled || ticking) {
        return;
      }
      if (flightSessionEndRef.current !== null && Date.now() >= flightSessionEndRef.current) {
        land();
        return;
      }
      // 帧间隔取「上一次 tick 到现在」：必须在开始本次推进**之前**算好并推进计时基准，
      // 否则 dt 恒为 0，速度永远加不起来（曾真实出现：控制器在跑但窗口一动不动）。
      const now = performance.now();
      const dtSeconds = (now - lastTickAt) / 1000;
      lastTickAt = now;
      ticking = true;
      void runStep(dtSeconds).finally(() => {
        ticking = false;
      });
    };

    const timer = window.setInterval(tick, FLIGHT_TICK_MS);
    tick();

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    bubbleChatOpen,
    form,
    formPhase,
    frostBell.quietModeActive,
    gameCompatActive,
    lockPosition,
    menuState.open,
    passthroughLocked,
    state,
    stopFlying,
  ]);

  /**
   * 锁定桌面位置时终止飞行（而不是「原地悬停」）
   *
   * 锁定后后端会拒绝一切移动，飞行状态继续下去只会让角色在原地拍翅膀；
   * 这里直接降落回像素待机，解锁后由随机起飞 / 菜单重新起飞。
   */
  useEffect(() => {
    if (!lockPosition || state !== "pixelFly") {
      return;
    }
    flightSessionEndRef.current = null;
    stopFlying();
  }, [lockPosition, state, stopFlying]);

  // Effect A：同步独立右键菜单弹窗开合（桌面端主窗口零扩缩零位移，浏览器预览保留内联降级）
  useEffect(() => {
    if (!isTauriRuntime()) {
      if (!menuState.open) {
        menuOpenDesiredRef.current = false;
        setMenuLayout(null);
        return;
      }
      setMenuLayout({ side: "none", panelWidth: 0 });
      return;
    }

    if (!menuState.open) {
      const session = (menuSessionRef.current += 1);
      menuOpenDesiredRef.current = false;
      setMenuLayout(null);
      void closeContextMenuWindow().catch(() => {
        // 关闭弹窗失败不阻塞本地菜单态复位
      });
      void session;
      return;
    }

    let disposed = false;
    const session = (menuSessionRef.current += 1);
    const isStaleSession = () =>
      disposed || menuSessionRef.current !== session || !menuOpenDesiredRef.current;

    void (async () => {
      try {
        // 若气泡聊天刚刚触发收起，先等后端缩回常态尺寸并完成一帧布局重排再测量轮廓打开弹窗
        const pendingBubbleSync = pendingBubbleSyncRef.current;
        if (pendingBubbleSync) {
          await pendingBubbleSync;
          await new Promise<void>((resolve) => {
            window.requestAnimationFrame(() => resolve());
          });
          if (isStaleSession()) {
            return;
          }
        }
        await openContextMenuWindow({
          petRect: resolvePetVisualRect(),
          cursorX: menuState.x,
          cursorY: menuState.y,
          requestSeq: menuState.requestSeq,
          snapshot: menuSnapshotRef.current,
        });
        if (isStaleSession() && !menuOpenDesiredRef.current) {
          await closeContextMenuWindow();
        }
      } catch {
        if (!isStaleSession()) {
          closeMenu();
        }
      }
    })();

    return () => {
      disposed = true;
    };
  }, [
    closeMenu,
    menuState.open,
    menuState.requestSeq,
    menuState.x,
    menuState.y,
    resolvePetVisualRect,
  ]);

  // Effect B：菜单打开期间挂载全局关闭监听（桌面端独立菜单弹窗失焦由 menu 窗口自行处理，不绑定 main blur）
  useEffect(() => {
    if (!menuState.open) {
      return;
    }

    let disposed = false;
    let unlistenBlur: () => void = () => {};
    const desktopTauri = isTauriRuntime();

    const handleGlobalPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const menuEl = menuRef.current;
      const petEl = petRef.current;
      const isTargetInsideMenu = Boolean(menuEl && target && menuEl.contains(target));
      const isTargetInsidePet = Boolean(petEl && target && petEl.contains(target));
      const isPointOnPetBody =
        event.button === 2 && isTargetInsidePet
          ? isPointOnPet(event.clientX, event.clientY)
          : false;

      if (
        shouldDismissMenuOnPointerDown({
          button: event.button,
          hasMenuElement: desktopTauri || Boolean(menuEl),
          isTargetInsideMenu,
          isTargetInsidePet,
          isPointOnPetBody,
        })
      ) {
        closeMenu();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
      }
    };
    const handleWindowBlur = () => {
      closeMenu();
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        closeMenu();
      }
    };

    window.addEventListener("pointerdown", handleGlobalPointerDown);
    window.addEventListener("keydown", handleKeyDown);
    if (!desktopTauri) {
      window.addEventListener("blur", handleWindowBlur);
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void subscribeWindowBlurred(() => {
      if (!disposed) {
        closeMenu();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenBlur = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenBlur();
      window.removeEventListener("pointerdown", handleGlobalPointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      if (!desktopTauri) {
        window.removeEventListener("blur", handleWindowBlur);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [closeMenu, isPointOnPet, menuState.open]);

  /** 取消尚未结算的双击（开始拖拽、打开菜单或聊天时优先响应更明确的交互） */
  const cancelPendingDoubleClick = () => {
    if (doubleClickSettleTimerRef.current !== null) {
      window.clearTimeout(doubleClickSettleTimerRef.current);
      doubleClickSettleTimerRef.current = null;
    }
    clickSequenceRef.current = INITIAL_PET_CLICK_SEQUENCE;
  };

  /**
   * 手动切换人形 ↔ 像素形态（供右键菜单、设置页与中键 / Alt+左键快捷手势共用）
   */
  const handleManualTogglePixelForm = useCallback(() => {
    if (!supportsPixelFormRef.current || isDraggingRef.current || formPhaseRef.current !== "none") {
      return;
    }
    const target: PetForm = formRef.current === "pixel" ? "human" : "pixel";
    closeMenu();
    cancelPendingDoubleClick();
    wakeUp();
    requestFormSwitch(target);
  }, [closeMenu, requestFormSwitch, wakeUp]);

  /**
   * 手动开始 / 停止像素形态飞行（供右键菜单与设置页按钮共用）
   */
  const handleManualTogglePixelFlight = useCallback(() => {
    if (formRef.current !== "pixel" || formPhaseRef.current !== "none" || isDraggingRef.current) {
      return;
    }
    if (stateRef.current === "pixelFly") {
      stopFlying();
      if (rememberPositionRef.current) {
        void saveCurrentPetPosition().catch(() => {
          // 落盘失败不影响后续操作
        });
      }
      return;
    }
    if (!lockPositionRef.current) {
      startFlying();
    }
  }, [startFlying, stopFlying]);

  manualPixelFormHandlerRef.current = handleManualTogglePixelForm;
  manualPixelFlightHandlerRef.current = handleManualTogglePixelFlight;

  const handlePetPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // 快捷手势（鼠标中键 / Alt + 左键）：手动切换像素形态，彻底避开左键双击聊天气泡
    if (isPixelFormToggleGesture(event)) {
      if (event.button === 1) {
        event.preventDefault();
      }
      if (supportsPixelFormRef.current) {
        if (!isPointOnPet(event.clientX, event.clientY)) {
          return;
        }
        event.preventDefault();
        if (!bubbleChatOpenRef.current && !isDraggingRef.current) {
          handleManualTogglePixelForm();
        }
        return;
      } else if (supportsFrostBellRef.current) {
        if (!isPointOnPet(event.clientX, event.clientY)) {
          return;
        }
        event.preventDefault();
        if (!bubbleChatOpenRef.current && !isDraggingRef.current) {
          frostBellRingRef.current();
        }
        return;
      }
      if (event.button === 1) {
        return;
      }
    }

    if (event.button !== 0) {
      return;
    }
    // 贴图空白区域不参与交互（后端通常已放行穿透，这里兜底动画帧与遮罩不同步的瞬间）
    if (!isPointOnPet(event.clientX, event.clientY)) {
      return;
    }

    event.preventDefault();
    const wasMenuOpen =
      menuOpenRef.current ||
      Date.now() - menuClosedByRemoteAtRef.current < MENU_REMOTE_DISMISS_CLICK_GUARD_MS;
    menuClosedByRemoteAtRef.current = 0;
    closeMenu();
    // 菜单打开状态下左键点击宠物仅用于收起菜单，不触发拖拽起手、单击/双击或气泡互动
    if (wasMenuOpen) {
      return;
    }
    // 气泡聊天展开时，点击宠物本体即视为「点击气泡外部」：先收起聊天态，不进入拖拽/点击互动。
    // 刚打开后的极短时间内忽略点击，避免双击之后习惯性连点把聊天「闪开闪关」。
    if (bubbleChatOpenRef.current) {
      if (Date.now() - bubbleChatOpenedAtRef.current >= CHAT_OPEN_GUARD_MS) {
        cancelActiveBubbleRequest();
        setBubbleChatOpen(false);
        bubbleReplyReceivedRef.current = false;
      }
      return;
    }
    stopActiveWalkRef.current();
    wakeUp();

    // 拖拽阈值判定采用桌面绝对坐标 screenX/screenY，避免窗口位置或尺寸变化引起 clientX 跳变误判拖拽
    const startX = event.screenX;
    const startY = event.screenY;
    let dragInitiated = false;
    let longPressTriggered = false;
    let longPressTimer: number | null = null;

    const cancelLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    function cleanup() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
      cancelLongPress();
    }

    const handleWindowBlur = () => {
      // 窗口失焦（Alt-Tab 等）时结束本次指针会话，避免在后台误触摸头或点击
      cleanup();
    };

    /**
     * 单击 / 双击 / 长按分级响应
     * - 每次单击都立即交给状态机，保留原有「开心 / 狂点生气」手感与判定
     * - 连续点击的第 2 次判定为双击，但延迟一小段再结算：宽限期内若出现第 3 次点击，
     *   说明用户在狂点，交回生气反馈，不打开气泡聊天
     * - 双击判定窗口取自 Windows 系统设置（默认约 500ms），慢速双击也能识别
     * - 长按 500ms 触发摸头，松开时不再计入点击
     */
    const registerPetClick = () => {
      const now = performance.now();
      const resolution = resolvePetClick(
        clickSequenceRef.current,
        now,
        doubleClickMsRef.current
      );
      clickSequenceRef.current = resolution.sequence;

      // 每次点击都立即进状态机：保留原有「开心 / 狂点生气」的即时反馈
      triggerClickInteraction();

      if (resolution.kind !== "double") {
        return;
      }

      if (doubleClickSettleTimerRef.current !== null) {
        window.clearTimeout(doubleClickSettleTimerRef.current);
      }
      doubleClickSettleTimerRef.current = window.setTimeout(() => {
        doubleClickSettleTimerRef.current = null;
        // 结算前复核：宽限期内出现第 3 次点击，或已进入拖拽 / 菜单 / 聊天 / 穿透锁定，
        // 一律不打开聊天，避免聊天与拖拽、菜单等交互互相打架
        if (
          !isDoubleClickConfirmed(clickSequenceRef.current) ||
          isDraggingRef.current ||
          menuOpenRef.current ||
          bubbleChatOpenRef.current ||
          passthroughLockedRef.current
        ) {
          return;
        }
        handleOpenBubbleChat();
      }, DOUBLE_CLICK_SETTLE_MS);
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (dragInitiated || lockPosition) {
        return;
      }
      const deltaX = moveEvent.screenX - startX;
      const deltaY = moveEvent.screenY - startY;
      if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
        return;
      }

      dragInitiated = true;
      // 拖拽优先：取消尚未结算的双击与上一轮拖拽/形态切回后的边缘停靠检测
      if (dragDockCheckTimerRef.current !== null) {
        window.clearTimeout(dragDockCheckTimerRef.current);
        dragDockCheckTimerRef.current = null;
      }
      if (formReturnDockTimerRef.current !== null) {
        window.clearTimeout(formReturnDockTimerRef.current);
        formReturnDockTimerRef.current = null;
      }
      edgeDockCheckTokenRef.current += 1;
      cancelPendingDoubleClick();
      cleanup();

      stopActiveWalkRef.current();
      isDraggingRef.current = true;
      beginDrag();
      void setDraggingState(true);
      void startWindowDragging().finally(() => {
        scheduleDragSettle();
      });
    };

    const handlePointerUp = () => {
      cleanup();
      if (dragInitiated || longPressTriggered) {
        return;
      }
      registerPetClick();
    };

    const handlePointerCancel = () => {
      cleanup();
      if (dragInitiated) {
        finishDrag();
      }
    };

    // 长按摸头：按住超过阈值且未发生位移时触发，并立即结束本次指针会话
    longPressTimer = window.setTimeout(() => {
      longPressTimer = null;
      longPressTriggered = true;
      cleanup();
      stopActiveWalkRef.current();
      triggerHeadPat();
    }, LONG_PRESS_DURATION_MS);

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleWindowBlur);
  };

  const handlePetContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    // 右键同样只对角色本体生效，透明留白不弹出菜单
    if (!isPointOnPet(event.clientX, event.clientY)) {
      return;
    }
    // 右键菜单代表更明确的操作意图：取消尚未结算的双击，避免菜单与聊天同时弹出
    cancelPendingDoubleClick();
    // 气泡聊天展开时点击宠物本体视为点击气泡外部，先收起聊天态再决定是否弹出菜单
    if (bubbleChatOpenRef.current) {
      cancelActiveBubbleRequest();
      setBubbleChatOpen(false);
      bubbleReplyReceivedRef.current = false;
    }
    stopActiveWalkRef.current();
    wakeUp();
    // 记录最新意图与会话号：后续异步收尾与远端关闭过时过滤都要以它为准
    menuSessionRef.current += 1;
    const nextSeq = menuRequestSeqRef.current + 1;
    menuRequestSeqRef.current = nextSeq;
    menuClosedByRemoteAtRef.current = 0;
    menuOpenDesiredRef.current = true;
    setMenuState({
      open: true,
      x: event.clientX,
      y: event.clientY,
      requestSeq: nextSeq,
    });
  };

  const handleSwitchPet = useCallback(
    (nextPetId: PetId) => {
      if (currentPetIdRef.current !== nextPetId) {
        currentPetIdRef.current = nextPetId;
        switchPet(nextPetId);
      }
      void setCurrentPet(nextPetId).catch((error: unknown) => {
        notifyCommandFailure("切换角色", error);
      });
    },
    [switchPet]
  );

  // 托盘 / 菜单开关一律「乐观更新 + 失败回滚」：invoke 失败时把本地状态改回去，
// 否则界面会显示与后端/托盘不一致的勾选状态，直到下一次任意设置变更才被纠正。
  const handleToggleAlwaysOnTop = () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    void setAlwaysOnTopEnabled(next).catch(() => {
      setAlwaysOnTop(!next);
    });
  };

  const handleTogglePassthrough = () => {
    const next = !passthroughLocked;
    setPassthroughLockedState(next);
    void setPassthroughLocked(next).catch(() => {
      setPassthroughLockedState(!next);
    });
  };

  const handleToggleLockPosition = () => {
    const next = !lockPosition;
    setLockPosition(next);
    void setLockPositionRemote(next).catch(() => {
      setLockPosition(!next);
    });
  };

  const handleToggleAutoWalk = () => {
    const next = !autoWalkEnabled;
    setAutoWalkEnabled(next);
    void setAutoWalkEnabledRemote(next).catch(() => {
      setAutoWalkEnabled(!next);
    });
  };

  /** 命令失败时用台词气泡提示，避免「点了没反应」的静默失败 */
  const notifyCommandFailure = (action: string, error: unknown) => {
    const reason =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : typeof error === "string" && error.trim()
          ? error.trim()
          : "未知错误";
    sayLine(`${action}失败：${reason}`, "angry");
  };

  const handleOpenPetLibrary = () => {
    void openSettingsWindow("pets").catch((error: unknown) => {
      notifyCommandFailure("打开角色库", error);
    });
  };

  const handleOpenChat = () => {
    // 打开独立对话窗口同样视为用户活跃，避免对话途中被空闲提醒打断
    lastInteractionAtRef.current = Date.now();
    void openChatWindow().catch((error: unknown) => {
      notifyCommandFailure("打开对话窗口", error);
    });
  };

  const executeBubbleChatRequest = useCallback(
    async (
      targetPetId: PetId,
      history: ChatMessage[],
      sendToken: number,
      requestClearGeneration?: number
    ) => {
      if (
        currentPetIdRef.current !== targetPetId ||
        bubbleSendTokenRef.current !== sendToken ||
        !bubbleChatOpenRef.current
      ) {
        return;
      }

      const requestId = createMessageId();
      const requestContext: ActiveBubbleChatRequest = {
        requestId,
        petId: targetPetId,
        cancelled: false,
        streamError: null,
      };

      activeBubbleReqRef.current = requestContext;
      bubbleStreamingTextRef.current = "";
      // 本窗口接管流式输出，解除对话窗口镜像态，避免残留标记拦截后续历史同步
      mirrorStreamActiveRef.current = false;
      bubbleMirrorRef.current = EMPTY_BUBBLE_MIRROR;
      setBubbleReplyText("");
      setBubbleErrorText(null);
      setBubbleNoticeText(null);
      setBubbleStreaming(true);

      const requestMessages: ChatRequestMessage[] = history
        .slice(-MAX_CONTEXT_MESSAGES)
        .map((item) => ({
          role: item.role,
          content: item.content,
        }));

      // 记录本轮**采集开始前**的配置修订号：采集期间设置可能被改动（例如关闭「查看屏幕」），
      // 必须用旧修订号让后端在发送边界重新校验授权
      const requestRevision = latestRevisionRef.current;

      // 「查看屏幕」指令：仅当用户本轮显式要求且已开启该能力时采集一次画面（失败不阻断文字对话）
      const screenOutcome = await attachScreenFrameForLatestUserMessage({
        petId: targetPetId,
        history,
        requestMessages,
        screenViewEnabled: screenViewEnabledRef.current,
        frameCache: screenFrameCacheRef.current,
        setFrameCache: (next) => {
          screenFrameCacheRef.current = next;
        },
        // 采集结束后再次确认授权：功能在采集期间被关闭时本轮画面必须作废
        isScreenViewEnabled: () => screenViewEnabledRef.current,
      });
      if (
        activeBubbleReqRef.current?.requestId !== requestId ||
        requestContext.cancelled ||
        bubbleSendTokenRef.current !== sendToken ||
        currentPetIdRef.current !== targetPetId
      ) {
        if (activeBubbleReqRef.current?.requestId === requestId) {
          activeBubbleReqRef.current = null;
          bubbleStreamingTextRef.current = "";
          setBubbleStreaming(false);
        }
        return;
      }
      if (screenOutcome.error) {
        setBubbleNoticeText(screenOutcome.error);
      }
      // 兜底：功能已关闭时清空附件与缓存，避免任何路径把画面发出去
      if (!screenViewEnabledRef.current) {
        for (const message of requestMessages) {
          delete message.images;
        }
        screenFrameCacheRef.current = null;
      }

      const baseClearGen = requestClearGeneration ?? 0;

      try {
        const fullReply = await sendLlmChat({
          requestId,
          petId: targetPetId,
          expectedRevision: requestRevision,
          messages: requestMessages,
        });
        if (activeBubbleReqRef.current?.requestId !== requestId) {
          return;
        }
        cancelBubbleDeltaFlush();
        const wasCancelled = requestContext.cancelled;
        activeBubbleReqRef.current = null;
        setBubbleStreaming(false);

        const resolvedContent = (fullReply || bubbleStreamingTextRef.current).trim();
        bubbleStreamingTextRef.current = "";

        if (resolvedContent) {
          const latestClearGen = bubbleClearGenerationRef.current.get(targetPetId) ?? 0;
          if (latestClearGen > baseClearGen) {
            if (currentPetIdRef.current === targetPetId) {
              setBubbleReplyText("");
              setBubbleLastUserText("");
              setBubbleErrorText(null);
              setBubbleNoticeText(null);
              bubbleReplyReceivedRef.current = false;
            }
            return;
          }
          // 先回显已收到的完整回复，再落盘：落盘失败（磁盘满/权限）绝不能让用户看到空白
          if (currentPetIdRef.current === targetPetId) {
            setBubbleReplyText(resolvedContent);
            bubbleReplyReceivedRef.current = true;
            sayLine(resolvedContent, "happy");
          }
          const assistantMessage: ChatMessage = {
            id: createMessageId(),
            role: "assistant",
            content: resolvedContent,
            createdAt: Date.now(),
          };
          try {
            // 追加去重裁剪由后端同一事务完成，避免与独立对话窗口互相覆盖
            const appended = await appendChatMessages(
              targetPetId,
              [assistantMessage],
              requestClearGeneration
            );
            updateBubbleHistorySyncCursor(
              targetPetId,
              appended.revision,
              appended.clearGeneration
            );
          } catch (error: unknown) {
            // 落盘失败只作为非致命轻提示，绝不遮挡已生成的完整回复或误挂「重试」按钮
            if (currentPetIdRef.current === targetPetId) {
              setBubbleNoticeText(
                `回复已显示，但未能写入本地聊天记录：${normalizeChatErrorText(error)}`
              );
            }
          }
          // 正文已完整但后端给出了非致命提示（例如回复超长被截断），走轻提示条展示
          if (requestContext.streamError && currentPetIdRef.current === targetPetId) {
            setBubbleNoticeText(requestContext.streamError);
          }
        } else if (!wasCancelled && requestContext.streamError && currentPetIdRef.current === targetPetId) {
          setBubbleErrorText(requestContext.streamError);
        }
      } catch (error: unknown) {
        const latestClearGen = bubbleClearGenerationRef.current.get(targetPetId) ?? 0;
        // 严格要求当前仍处于原角色且活跃请求未变更：防止 A -> B -> A 快速切角后旧请求污染新会话，
        // 同时天然拦住已被「清空对话」提前接管并置空的请求。
        if (
          currentPetIdRef.current !== targetPetId ||
          activeBubbleReqRef.current?.requestId !== requestId
        ) {
          return;
        }
        cancelBubbleDeltaFlush();
        const wasCancelled = requestContext.cancelled;
        const streamError = requestContext.streamError;
        const partialContent = bubbleStreamingTextRef.current.trim();
        activeBubbleReqRef.current = null;
        bubbleStreamingTextRef.current = "";
        setBubbleStreaming(false);

        if (latestClearGen > baseClearGen) {
          setBubbleReplyText("");
          setBubbleLastUserText("");
          setBubbleErrorText(null);
          setBubbleNoticeText(null);
          bubbleReplyReceivedRef.current = false;
          return;
        }

        if (wasCancelled) {
          if (partialContent) {
            if (currentPetIdRef.current === targetPetId) {
              setBubbleReplyText(partialContent);
              bubbleReplyReceivedRef.current = true;
            }
            const partialMessage: ChatMessage = {
              id: createMessageId(),
              role: "assistant",
              content: partialContent,
              createdAt: Date.now(),
            };
            try {
              const appended = await appendChatMessages(
                targetPetId,
                [partialMessage],
                requestClearGeneration
              );
              updateBubbleHistorySyncCursor(
                targetPetId,
                appended.revision,
                appended.clearGeneration
              );
            } catch {
              // 中断后的半截回复仅作参考，落盘失败不再追加提示
            }
          }
          return;
        }

        setBubbleErrorText(streamError || normalizeChatErrorText(error));
      }
    },
    [cancelBubbleDeltaFlush, sayLine, updateBubbleHistorySyncCursor]
  );

  const handleOpenBubbleChat = useCallback(() => {
    // 打开即记录时间，用于短暂点击保护；同时清掉可能残留的双击结算
    bubbleChatOpenedAtRef.current = Date.now();
    cancelPendingDoubleClick();
    lastInteractionAtRef.current = Date.now();
    closeMenu();
    stopActiveWalkRef.current();
    wakeUp();
    const targetPetId = currentPetIdRef.current;
    bubbleReplyReceivedRef.current = false;
    setBubbleErrorText(null);
    setBubbleNoticeText(null);
    setBubbleInput(bubbleDraftByPetRef.current[targetPetId] ?? "");
    void syncBubblePreviewFromHistory(targetPetId);
    setBubbleChatOpen(true);
  }, [closeMenu, syncBubblePreviewFromHistory, wakeUp]);

  const handleCloseBubbleChat = useCallback(() => {
    bubbleSendTokenRef.current += 1;
    cancelActiveBubbleRequest();
    setBubbleChatOpen(false);
    // 若本轮气泡会话已收到新回复，关闭输入胶囊后以同一胶囊样式延续展示该回复
    if (bubbleReplyReceivedRef.current && bubbleReplyText.trim()) {
      bubbleReplyReceivedRef.current = false;
      sayLine(bubbleReplyText.trim(), "idle");
    }
  }, [bubbleReplyText, cancelActiveBubbleRequest, sayLine]);

  const handleExpandBubbleToWindow = useCallback(() => {
    bubbleSendTokenRef.current += 1;
    cancelActiveBubbleRequest();
    bubbleReplyReceivedRef.current = false;
    setBubbleChatOpen(false);
    void openChatWindow().catch((error: unknown) => {
      notifyCommandFailure("打开对话窗口", error);
    });
  }, [cancelActiveBubbleRequest]);

  const handleOpenAiSettings = useCallback(() => {
    void openSettingsWindow("llm").catch((error: unknown) => {
      notifyCommandFailure("打开 AI 设置", error);
    });
  }, []);

  const handleBubbleInputChange = useCallback((value: string) => {
    bubbleDraftByPetRef.current[currentPetIdRef.current] = value;
    setBubbleInput(value);
  }, []);

  const handleBubbleSend = useCallback(async () => {
    const content = bubbleInput.trim();
    if (!content || bubbleStreaming || bubbleSendingLockRef.current || !llmConfigured) {
      return;
    }
    bubbleSendingLockRef.current = true;
    // 在 appendChatMessages 之前即生成请求令牌：若落盘期间气泡关闭 / 切角 / 扩窗，
    // 令牌会立即失效，从而阻断落盘后的截屏与模型请求。
    const sendToken = (bubbleSendTokenRef.current += 1);
    stopActiveWalkRef.current();
    wakeUp();
    const targetPetId = currentPetIdRef.current;
    const expectedClearGeneration = bubbleClearGenerationRef.current.get(targetPetId);
    try {
      const userMessage: ChatMessage = {
        id: createMessageId(),
        role: "user",
        content,
        createdAt: Date.now(),
      };
      // 追加在同一事务内完成（读 → 去重 → 裁剪 → 写），并发窗口不会互相覆盖
      const appended = await appendChatMessages(
        targetPetId,
        [userMessage],
        expectedClearGeneration
      );
      updateBubbleHistorySyncCursor(
        targetPetId,
        appended.revision,
        appended.clearGeneration
      );
      if (appended.discardedStale) {
        return;
      }
      bubbleDraftByPetRef.current[targetPetId] = "";
      if (
        currentPetIdRef.current !== targetPetId ||
        bubbleSendTokenRef.current !== sendToken ||
        !bubbleChatOpenRef.current
      ) {
        return;
      }
      bubbleReplyReceivedRef.current = false;
      setBubbleInput("");
      setBubbleLastUserText(content);
      void executeBubbleChatRequest(
        targetPetId,
        appended.messages,
        sendToken,
        appended.clearGeneration ?? expectedClearGeneration
      );
    } catch (error: unknown) {
      // 写入失败时保留气泡输入草稿并说明原因
      if (currentPetIdRef.current === targetPetId) {
        setBubbleErrorText(`发送失败：${normalizeChatErrorText(error)}`);
      }
    } finally {
      bubbleSendingLockRef.current = false;
    }
  }, [
    bubbleInput,
    bubbleStreaming,
    executeBubbleChatRequest,
    llmConfigured,
    updateBubbleHistorySyncCursor,
    wakeUp,
  ]);

  const handleBubbleRetry = useCallback(async () => {
    if (bubbleStreaming || bubbleSendingLockRef.current || !llmConfigured) {
      return;
    }
    bubbleSendingLockRef.current = true;
    // 与发送共用令牌守卫：异步读盘 / 追加期间若关闭气泡、切角或扩窗，立即阻断后续截屏与请求
    const sendToken = (bubbleSendTokenRef.current += 1);
    const targetPetId = currentPetIdRef.current;
    const expectedClearGeneration = bubbleClearGenerationRef.current.get(targetPetId);
    try {
      const currentHistory = await loadChatHistory(targetPetId);
      if (
        currentPetIdRef.current !== targetPetId ||
        bubbleSendTokenRef.current !== sendToken ||
        !bubbleChatOpenRef.current
      ) {
        return;
      }
      const lastMsg = currentHistory[currentHistory.length - 1];
      if (lastMsg && lastMsg.role === "user") {
        setBubbleLastUserText(lastMsg.content);
        void executeBubbleChatRequest(
          targetPetId,
          currentHistory,
          sendToken,
          expectedClearGeneration
        );
        return;
      }
      const fallbackText = bubbleLastUserText.trim();
      if (!fallbackText) {
        return;
      }
      const retryUserMsg: ChatMessage = {
        id: createMessageId(),
        role: "user",
        content: fallbackText,
        createdAt: Date.now(),
      };
      // 重试同样走后端事务追加，避免覆盖另一窗口刚写入的消息
      const appended = await appendChatMessages(
        targetPetId,
        [retryUserMsg],
        expectedClearGeneration
      );
      updateBubbleHistorySyncCursor(
        targetPetId,
        appended.revision,
        appended.clearGeneration
      );
      if (
        appended.discardedStale ||
        currentPetIdRef.current !== targetPetId ||
        bubbleSendTokenRef.current !== sendToken ||
        !bubbleChatOpenRef.current
      ) {
        return;
      }
      void executeBubbleChatRequest(
        targetPetId,
        appended.messages,
        sendToken,
        appended.clearGeneration ?? expectedClearGeneration
      );
    } catch (error: unknown) {
      if (currentPetIdRef.current === targetPetId) {
        setBubbleErrorText(`重试失败：${normalizeChatErrorText(error)}`);
      }
    } finally {
      bubbleSendingLockRef.current = false;
    }
  }, [
    bubbleLastUserText,
    bubbleStreaming,
    executeBubbleChatRequest,
    llmConfigured,
    updateBubbleHistorySyncCursor,
  ]);

  const handleOpenSettings = () => {
    void openSettingsWindow().catch((error: unknown) => {
      notifyCommandFailure("打开设置窗口", error);
    });
  };

  const handleOpenRemindersSettings = () => {
    void openSettingsWindow("reminders").catch((error: unknown) => {
      notifyCommandFailure("打开提醒与联动设置", error);
    });
  };

  const handleHidePet = () => {
    void togglePetVisibility().catch((error: unknown) => {
      notifyCommandFailure("隐藏宠物", error);
    });
  };

  const handleExitApp = () => {
    void exitApp();
  };

  const handleKeyboardActivate = () => {
    stopActiveWalkRef.current();
    wakeUp();
    triggerClickInteraction();
  };

  menuActionHandlerRef.current = (action: ContextMenuAction) => {
    switch (action.type) {
      case "togglePixelForm":
        handleManualTogglePixelForm();
        break;
      case "togglePixelFlight":
        handleManualTogglePixelFlight();
        break;
      case "ringFrostBell":
        frostBell.ringBell();
        break;
      case "toggleFrostFocus":
        frostBell.toggleFocus();
        break;
      case "startCountdown":
        reminders.startCountdown(action.minutes);
        break;
      case "cancelCountdown":
        reminders.cancelCountdown();
        break;
      case "openRemindersSettings":
        handleOpenRemindersSettings();
        break;
      case "switchPet":
        handleSwitchPet(action.petId);
        break;
      case "toggleAlwaysOnTop":
        handleToggleAlwaysOnTop();
        break;
      case "togglePassthrough":
        handleTogglePassthrough();
        break;
      case "toggleLockPosition":
        handleToggleLockPosition();
        break;
      case "toggleAutoWalk":
        handleToggleAutoWalk();
        break;
      case "resetPosition":
        void resetPetPosition().catch((error: unknown) => {
          notifyCommandFailure("重置位置", error);
        });
        break;
      case "openChat":
        handleOpenChat();
        break;
      case "openBubbleChat":
        handleOpenBubbleChat();
        break;
      case "openPetLibrary":
        handleOpenPetLibrary();
        break;
      case "openSettings":
        handleOpenSettings();
        break;
      case "hidePet":
        handleHidePet();
        break;
      case "exitApp":
        handleExitApp();
        break;
    }
  };

  // 将缩放、透明度与当前角色动态主题色通过 CSS 变量挂载到舞台容器（无硬编码角色色）
  const stageStyle = {
    "--pet-scale": String(scale),
    "--pet-opacity": String(opacity),
    "--accent": profile.theme.accent,
    "--accent-hover": profile.theme.accentHover,
    "--accent-soft": profile.theme.accentSoft,
    "--accent-border": profile.theme.accentBorder,
  } as CSSProperties;

  // 贴边停靠的镜像只由「停在哪一侧」决定（停靠素材是贴着画布某一侧边缘绘制的，
  // 与漫步方向无关）；像素形态跟随飞行朝向（垂直飞行时保持上一次朝向）；
  // 其余状态沿用「漫步方向 / 用户镜像设置」的既有规则。
  const walkFlip =
    state === "walk" && walkDirection !== null
      ? shouldFlipForWalk(walkDirection, profile.walkNaturalFacing)
      : flipHorizontal;
  const effectiveFlipped =
    state === "dock"
      ? shouldFlipForDock(dockEdge, getDockEdgeAnchor(profile), walkFlip)
      : form === "pixel"
        ? flightFacingLeft
        : walkFlip;

  // 遮罩坐标需要跟随当前镜像状态：在渲染阶段写入，供 rAF 中的热区上报读取
  petFlippedRef.current = effectiveFlipped;

  return (
    <main
      className={`pet-stage ${bubbleChatOpen ? "is-bubble-chat-open" : ""}`}
      style={stageStyle}
      onContextMenu={(event) => event.preventDefault()}
    >
      {bubbleChatOpen && (
        <div ref={dismissLayerRef} className="pet-dismiss-layer" aria-hidden="true" />
      )}

      <div className="bubble-slot">
        <SpeechBubble
          ref={bubbleRef}
          text={bubbleText}
          onDismiss={dismissBubble}
          reminderNotice={reminders.activeReminder}
          onAcknowledgeReminder={reminders.acknowledgeReminder}
          onSnoozeReminder={reminders.snoozeReminder}
          chatOpen={bubbleChatOpen}
          petName={profile.name}
          llmConfigured={llmConfigured}
          llmEnabled={llmEnabled}
          replyText={bubbleReplyText}
          streaming={bubbleStreaming}
          errorText={bubbleErrorText}
          noticeText={bubbleNoticeText}
          onDismissNotice={() => setBubbleNoticeText(null)}
          startupWarning={startupWarning}
          onDismissStartupWarning={() => setStartupWarning(null)}
          inputValue={bubbleInput}
          onInputChange={handleBubbleInputChange}
          onOpenChatBubble={handleOpenBubbleChat}
          onCloseChatBubble={handleCloseBubbleChat}
          onExpandChatWindow={handleExpandBubbleToWindow}
          onOpenAiSettings={handleOpenAiSettings}
          onSend={() => {
            void handleBubbleSend();
          }}
          onCancel={handleStopBubbleStreaming}
          onRetry={() => {
            void handleBubbleRetry();
          }}
        />
      </div>

      <PetSprite
        ref={petRef}
        profile={profile}
        state={state}
        form={form}
        dockPhase={dockPhase}
        formPhase={formPhase}
        flipped={effectiveFlipped}
        lockedPosition={lockPosition}
        dockEdge={dockEdge}
        frostAuraActive={
          supportsFrostBellRuntime &&
          frostAuraEnabled &&
          (state === "bell" || frostBell.focusActive)
        }
        frostFocusActive={
          supportsFrostBellRuntime &&
          frostBell.focusActive &&
          !bubbleChatOpen &&
          !menuState.open
        }
        frostFocusCountdownText={
          frostBell.focusActive ? formatCountdownClock(frostBell.focusRemainingSeconds) : null
        }
        customCountdownActive={
          reminders.countdown.active &&
          !(supportsFrostBellRuntime && frostBell.focusActive) &&
          !bubbleChatOpen &&
          !menuState.open
        }
        customCountdownText={
          reminders.countdown.active
            ? formatCountdownCapsule(reminders.countdown.remainingSeconds)
            : null
        }
        musicRhythmActive={envContext.musicRhythmActive}
        onSingleShotEnd={() => {
          if (formPhase !== "none") {
            finishFormTransition(formToken, true);
          } else {
            finishMicroAction(petId, state);
          }
        }}
        onMediaError={() => {
          if (formPhase !== "none") {
            finishFormTransition(formToken, false);
          } else {
            finishMicroAction(petId, state);
          }
        }}
        onPointerDown={handlePetPointerDown}
        onContextMenu={handlePetContextMenu}
        onKeyboardActivate={handleKeyboardActivate}
      />

      {!isTauriRuntime() && (
        <PetContextMenu
          ref={menuRef}
          open={menuState.open && menuLayout !== null}
          x={menuState.x}
          y={menuState.y}
          panelSide={menuLayout?.side ?? "none"}
          panelWidth={menuLayout?.panelWidth ?? 0}
          getPetRect={resolvePetAnchorRect}
          currentPetId={petId}
          alwaysOnTop={alwaysOnTop}
          passthroughLocked={passthroughLocked}
          lockPosition={lockPosition}
          autoWalkEnabled={autoWalkEnabled}
          llmEnabled={llmEnabled}
          supportsPixelForm={supportsPixelFormRuntime}
          pixelForm={form}
          pixelFormPhase={formPhase}
          pixelFlying={state === "pixelFly"}
          onTogglePixelForm={handleManualTogglePixelForm}
          onTogglePixelFlight={handleManualTogglePixelFlight}
          supportsFrostBell={supportsFrostBellRuntime}
          frostRitualActive={frostBell.ritualActive}
          frostFocusActive={frostBell.focusActive}
          frostFocusMinutes={frostFocusMinutes}
          frostFocusRemainingText={frostFocusRemainingText}
          onRingFrostBell={frostBell.ringBell}
          onToggleFrostFocus={frostBell.toggleFocus}
          countdownActive={reminders.countdown.active}
          countdownRemainingText={countdownRemainingText}
          countdownNote={reminders.countdown.note}
          onStartCountdown={(minutes) => reminders.startCountdown(minutes)}
          onCancelCountdown={reminders.cancelCountdown}
          onOpenRemindersSettings={handleOpenRemindersSettings}
          onSwitchPet={handleSwitchPet}
          onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
          onTogglePassthrough={handleTogglePassthrough}
          onToggleLockPosition={handleToggleLockPosition}
          onToggleAutoWalk={handleToggleAutoWalk}
          onResetPosition={() => {
            void resetPetPosition().catch((error: unknown) => {
              notifyCommandFailure("重置位置", error);
            });
          }}
          onOpenChat={handleOpenChat}
          onOpenBubbleChat={handleOpenBubbleChat}
          onOpenPetLibrary={handleOpenPetLibrary}
          onOpenSettings={handleOpenSettings}
          onHidePet={handleHidePet}
          onExitApp={handleExitApp}
          onLayoutAdjusted={syncInteractiveRects}
          onClose={closeMenu}
        />
      )}
    </main>
  );
}

export default App;

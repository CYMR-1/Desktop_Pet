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
  subscribeChatHistory,
} from "./core/chatHistory";
import {
  getDockEdgeAnchor,
  getDockSegmentAsset,
  getPetProfile,
  pickProactiveLine,
  resolveRenderAsset,
  shouldFlipForDock,
  shouldFlipForWalk,
} from "./core/petRegistry";
import { getPetFeatureBoolean } from "./core/petFeatures";
import { resolveBodyBoxPx } from "./core/pixelFormLayout";
import { planFlightStep, type FlightBounds, type FlightVector } from "./core/flightController";
import { type MenuAnchorRect, type MenuPanelSide } from "./core/menuLayout";
import {
  EMPTY_BUBBLE_MIRROR,
  reduceBubbleMirror,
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
  type PetMaskBox,
  type PetMaskRect,
} from "./core/petHitMask";
import {
  INITIAL_PET_CLICK_SEQUENCE,
  isDoubleClickConfirmed,
  resolvePetClick,
  type PetClickSequence,
} from "./core/petGesture";
import {
  PROACTIVE_CHECK_INTERVAL_MS,
  proactiveMessageDurationMs,
  shouldSpeakProactively,
} from "./core/proactive";
import { type ScreenFrameCache } from "./core/screenView";
import { attachScreenFrameForLatestUserMessage } from "./core/screenViewRelay";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ChatMessage,
  type ChatRequestMessage,
  type ContextMenuLayout,
  type InteractiveRect,
  type MoveStepOutcome,
  type PetAssetConfig,
  type PetForm,
  type PetId,
  type WalkSpeed,
} from "./core/types";
import { usePetStateMachine } from "./core/usePetStateMachine";
import {
  cancelLlmChat,
  clampWindowPosition,
  exitApp,
  getSettings,
  getContextMenuPlacement,
  getSystemDoubleClickMs,
  isPrimaryMouseButtonDown,
  isTauriRuntime,
  openChatWindow,
  openSettingsWindow,
  resetPetPosition,
  saveCurrentPetPosition,
  sendLlmChat,
  setAlwaysOnTopEnabled,
  setAutoWalkEnabled as setAutoWalkEnabledRemote,
  setBubbleChatOpen as setBubbleChatOpenRemote,
  setContextMenuOpen,
  setCurrentPet,
  setDraggingState,
  setLockPosition as setLockPositionRemote,
  setPassthroughLocked,
  startWindowDragging,
  stepPetMove,
  stepPetWalk,
  dockPetToEdge,
  subscribeChatBubbleStream,
  subscribeChatDelta,
  subscribeChatReplyBubble,
  subscribeCursorLook,
  subscribeGameCompatChanged,
  subscribeMainWindowResized,
  subscribePetVisibilityChanged,
  subscribeSettingsChanged,
  subscribeTrayEvents,
  subscribeWindowBlurred,
  subscribeWindowMoved,
  togglePetVisibility,
  updateInteractiveRects,
  updatePetVisualBounds,
  updateWindowContentBounds,
} from "./core/windowController";

const DRAG_THRESHOLD_PX = 5;
const DRAG_SETTLE_DEBOUNCE_MS = 180;
/** 自主漫步落点记忆的最小间隔，避免每次漫步结束都原子写一次配置 */
const WALK_POSITION_PERSIST_INTERVAL_MS = 30_000;
/** 停靠贴边时等待停靠贴图轮廓就绪的最大帧数（约 0.5 秒，覆盖首帧延迟，不做固定延时） */
const DOCK_ALIGN_MAX_ATTEMPTS = 30;
const HIT_AREA_PADDING_PX = 2;
/** 双击后的结算宽限期：期间出现第三、四次点击说明在狂点，取消打开气泡聊天 */
const DOUBLE_CLICK_SETTLE_MS = 220;
/** 长按摸头的按住时长 */
const LONG_PRESS_DURATION_MS = 500;
/** 系统双击时限的兜底值与合法区间（系统默认约 500ms，允许用户在系统中调高） */
const DEFAULT_DOUBLE_CLICK_MS = 500;
const MIN_DOUBLE_CLICK_MS = 300;
const MAX_DOUBLE_CLICK_MS = 900;
/** 气泡聊天刚打开后的点击保护窗口：避免双击后的连点立刻把聊天关掉 */
const CHAT_OPEN_GUARD_MS = 300;

const WALK_STEP_CONFIG: Record<WalkSpeed, { stepPx: number; intervalMs: number }> = {
  slow: { stepPx: 1.4, intervalMs: 70 },
  normal: { stepPx: 2.4, intervalMs: 60 },
  fast: { stepPx: 3.8, intervalMs: 55 },
};

/**
 * 临时人工测试开关
 *
 * 打开时右键菜单会多出「切换为像素形态 / 恢复人形 / 开始飞行 / 停止飞行」四项，
 * 便于人工验收；宠物自身的随机形态切换与自主飞行**不依赖**这个开关。
 * 人工测试完成后把它改成 `false`（或直接删除这几项菜单）即可。
 */
const TEMP_PIXEL_MANUAL_CONTROLS = true;
/** 像素形态飞行的控制节拍（毫秒）：约 25Hz，给 Rust 单步位移留出 IPC 余量 */
const FLIGHT_TICK_MS = 40;
/** 单次自主飞行会话时长（毫秒）：到点自行降落回像素待机 */
const FLIGHT_SESSION_MIN_MS = 15_000;
const FLIGHT_SESSION_MAX_MS = 32_000;

/**
 * 读取元素在视口中的**布局**矩形（不含 transform / 动画 / 视线位移）
 *
 * `getBoundingClientRect()` 会把状态动画（呼吸缩放、开心弹跳、生气抖动、贴边起伏）、
 * 视线跟随位移与镜像翻转全部算进去，同一条贴图在不同帧会量到不同的位置和尺寸。
 * 这种抖动一旦被当成「角色姿态变了」上报给后端，就会反复触发窗口夹紧，
 * 把角色一点点推走——所以命中、轮廓与内容并集统一改用 offset 累加的布局盒。
 */
function measureLayoutBox(element: HTMLElement | null): PetMaskBox | null {
  if (!element) {
    return null;
  }
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (width <= 0 || height <= 0) {
    return null;
  }
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = element;
  while (node) {
    left += node.offsetLeft;
    top += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent) {
      // offsetLeft/Top 相对 offsetParent 的 padding 边，补上它的边框宽度
      left += parent.clientLeft;
      top += parent.clientTop;
    }
    node = parent;
  }
  return { left, top, width, height };
}

/**
 * 解析当前素材的「角色本体」可视矩形（窗口内逻辑像素）
 *
 * 默认按 alpha 轮廓包围盒；素材声明了 `bodyBox`（像素飞行）时改按声明的本体盒，
 * 这样工作区夹紧、撞边与落位都不会被四周零散的尾迹粒子带偏。
 */
function resolveAssetVisualBounds(
  asset: PetAssetConfig | null,
  mask: PetAlphaMask,
  imageBox: PetMaskBox,
  flipped: boolean
): PetMaskRect {
  const display = asset?.display;
  const bodyBox = asset?.bodyBox;
  if (display && bodyBox) {
    const box = resolveBodyBoxPx(bodyBox, display.canvas, imageBox);
    if (box.width > 0 && box.height > 0) {
      // 镜像显示时围绕贴图盒中心水平翻转
      const left = flipped ? imageBox.left * 2 + imageBox.width - (box.left + box.width) : box.left;
      return { x: left, y: box.top, width: box.width, height: box.height };
    }
  }
  return maskContentRect(mask, imageBox, flipped);
}

/** 由布局盒生成上报给后端的矩形（保留热区外扩，取整避免亚像素抖动引起的重复上报） */
function layoutBoxToInteractiveRect(box: PetMaskBox | null): InteractiveRect | null {
  if (!box) {
    return null;
  }
  return {
    x: Math.max(0, Math.round(box.left - HIT_AREA_PADDING_PX)),
    y: Math.max(0, Math.round(box.top - HIT_AREA_PADDING_PX)),
    width: Math.round(box.width + HIT_AREA_PADDING_PX * 2),
    height: Math.round(box.height + HIT_AREA_PADDING_PX * 2),
  };
}


/** 合并多个矩形为最小包围矩形（用于窗口夹紧的可见内容并集） */
function unionRects(rects: InteractiveRect[]): InteractiveRect | null {
  if (rects.length === 0) {
    return null;
  }
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function extractLatestTurnPreview(history: ChatMessage[]): {
  lastUserText: string;
  replyText: string;
} {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].role === "user") {
      const nextAssistant = history
        .slice(i + 1)
        .reverse()
        .find((item) => item.role === "assistant");
      return {
        lastUserText: history[i].content,
        replyText: nextAssistant?.content ?? "",
      };
    }
  }
  return { lastUserText: "", replyText: "" };
}

interface ActiveBubbleChatRequest {
  requestId: string;
  petId: PetId;
  cancelled: boolean;
  streamError: string | null;
}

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
  const [walkDirection, setWalkDirection] = useState<-1 | 1 | null>(null);
  const [menuState, setMenuState] = useState<{ open: boolean; x: number; y: number }>({
    open: false,
    x: 0,
    y: 0,
  });
  /**
   * 右键菜单展开布局（后端按屏幕空间决定菜单放在角色哪一侧）
   *
   * 为 null 表示尚未拿到布局：此时不渲染菜单，避免菜单先盖住角色再跳位。
   */
  const [menuLayout, setMenuLayout] = useState<ContextMenuLayout | null>(null);

  /** 舞台根元素：右键菜单的「让位内边距」需要绕过 React 状态、同步写到它上面 */
  const stageRef = useRef<HTMLElement | null>(null);
  /**
   * 右键菜单的「期望打开状态」
   *
   * 打开/关闭都要发起异步 IPC，快速连点右键时会出现「旧会话的异步回调晚于新会话返回」：
   * 旧会话若无条件收缩窗口 / 清空内联内边距，就会把新会话刚展开的净空抹掉，
   * 表现为「菜单压住角色或被裁切」且无法自愈。异步回调只允许按这个**最新意图**收尾。
   */
  const menuOpenDesiredRef = useRef(false);

  /**
   * 把「右键菜单让位规则」写入舞台内联样式
   *
   * 内边距由视口宽度推导（`100vw - 未展开菜单时的窗口宽度`）：窗口尺寸变化时浏览器会在
   * **同一次布局**里重算内边距，因此角色在屏幕上不会出现「先位移再回弹」的抖动。
   * 这里刻意用内联样式而非 React 状态，保证它能在窗口扩宽之前同步生效。
   */
  const applyMenuPanelToStage = useCallback((side: MenuPanelSide, nominalWidth: number) => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    stage.style.removeProperty("padding-right");
    stage.style.removeProperty("padding-left");
    stage.style.removeProperty("--pet-region-width");
    if (side === "none" || nominalWidth <= 0) {
      return;
    }
    stage.style.setProperty("--pet-region-width", `${nominalWidth}px`);
    const rule = "calc(12px + max(0px, 100vw - var(--pet-region-width)))";
    if (side === "right") {
      stage.style.paddingRight = rule;
    } else {
      stage.style.paddingLeft = rule;
    }
  }, []);

  /** 读取角色当前可见轮廓（窗口内逻辑像素），供右键菜单紧贴角色摆放 */
  const resolvePetAnchorRect = useCallback((): MenuAnchorRect | null => {
    // 现场用「贴图元素的当前布局盒 + alpha 遮罩」算真实轮廓：
    // - 布局盒保证与当前窗口布局同步（菜单展开后内边距会让角色在窗口内位移）；
    // - 遮罩保证菜单贴在角色实际像素边缘，而不是贴图透明留白的边缘。
    // 不能复用 lastVisualBoundsRef：窗口尺寸变化会把它清空，导致这里退化到热区盒子、
    // 菜单与角色之间凭空多出一段透明留白（实测间距会在 4px 与 50px 之间跳变）。
    const media = petRef.current?.querySelector("img, video") as HTMLElement | null;
    const imageBox = measureLayoutBox(media);
    const mask = currentAlphaMask();
    if (imageBox && mask) {
      const content = maskContentRect(mask, imageBox, petFlippedRef.current);
      if (content.width > 0) {
        return { left: content.x, width: content.width };
      }
    }
    const fallback = measureLayoutBox(petRef.current);
    return fallback ? { left: fallback.left, width: fallback.width } : null;
  }, []);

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
  const handleFormSwitchRequest = useCallback((target: PetForm) => {
    cancelAllWalkRef.current();
    clearDockRef.current();
    beginFormTransitionRef.current(target);
  }, []);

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
    requestFormSwitch,
    beginFormTransition,
    finishFormTransition,
    startFlying,
    stopFlying,
  } = usePetStateMachine({
    initialPetId: DEFAULT_APP_SETTINGS.petId,
    showSpeechBubble,
    bubbleDurationSeconds,
    idleSleepSeconds,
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
  });
  beginFormTransitionRef.current = beginFormTransition;
  clearDockRef.current = clearDock;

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
  /** 已应用的后端会话修订号：小于它的广播（乱序到达）必须丢弃 */
  const bubbleHistoryRevisionRef = useRef<number>(0);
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
  const ensureWalkScheduledRef = useRef<() => void>(() => {});
  /** 停靠贴边对齐的逐帧重试句柄（停靠贴图轮廓未就绪时按帧重试，不用固定延时） */
  const dockAlignRafRef = useRef<number | null>(null);
  const stateRef = useRef(state);
  /** 视线跟随：(x, y) 归一化偏移在 rAF 中合并写入宠物热区的 CSS 变量 */
  const gazeRafRef = useRef<number | null>(null);
  const pendingGazeRef = useRef<{ x: number; y: number } | null>(null);
  /** 上一次用户操作时间戳，用于「空闲定时主动搭话」 */
  const lastInteractionAtRef = useRef<number>(Date.now());
  /** 右键菜单开合镜像，供定时器回调读取最新值 */
  const menuOpenRef = useRef<boolean>(menuState.open);
  /** 最新的窗口内光标坐标（用于拖拽结束/醒来后立即恢复视线） */
  const lastCursorLocalRef = useRef<{ x: number; y: number } | null>(null);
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
  /** 上一条主动搭话台词，避免短时间重复 */
  const lastProactiveLineRef = useRef<string | null>(null);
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

  currentPetIdRef.current = petId;
  rememberPositionRef.current = rememberPosition;
  bubbleChatOpenRef.current = bubbleChatOpen;
  screenViewEnabledRef.current = screenViewEnabled;
  stateRef.current = state;
  menuOpenRef.current = menuState.open;
  passthroughLockedRef.current = passthroughLocked;
  edgeBehaviorRef.current = edgeBehavior;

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

  /** 将归一化视线偏移写入宠物热区的 CSS 变量（rAF 合并，避免高频重渲染） */
  const applyGazeOffset = useCallback((targetX: number, targetY: number) => {
    pendingGazeRef.current = { x: targetX, y: targetY };
    if (gazeRafRef.current !== null) {
      return;
    }
    gazeRafRef.current = window.requestAnimationFrame(() => {
      gazeRafRef.current = null;
      const node = petRef.current;
      const pending = pendingGazeRef.current;
      if (!node || !pending) {
        return;
      }
      node.style.setProperty("--gaze-x", pending.x.toFixed(3));
      node.style.setProperty("--gaze-y", pending.y.toFixed(3));
    });
  }, []);

  /**
   * 依据窗口内光标坐标计算宠物视线偏移
   * 以头部区域为锚点归一化到 -1 ~ 1，由 CSS 换算为几像素的 translate 微动
   */
  const syncGazeFromCursor = useCallback(
    (localX: number, localY: number) => {
      const node = petRef.current;
      if (!node) {
        return;
      }
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const anchorX = rect.left + rect.width * 0.5;
      const anchorY = rect.top + rect.height * 0.32;
      const clampAxis = (value: number) => Math.max(-1, Math.min(1, value));
      applyGazeOffset(
        clampAxis((localX - anchorX) / (rect.width * 0.62)),
        clampAxis((localY - anchorY) / (rect.height * 0.5))
      );
    },
    [applyGazeOffset]
  );

  // 视线跟随：桌面端由 Rust 热区轮询推送全局光标位置（全屏范围内都能看向光标），
  // 浏览器预览模式没有后台轮询，退化为窗口内 pointermove 监听。
  useEffect(() => {
    let disposed = false;
    let unlistenLook: () => void = () => {};

    if (isTauriRuntime()) {
      void subscribeCursorLook((event) => {
        if (disposed) {
          return;
        }
        if (!event.active) {
          lastCursorLocalRef.current = null;
          applyGazeOffset(0, 0);
          return;
        }
        // 始终记录最新坐标：拖拽 / 睡眠期间不应用，但结束后可立即恢复视线
        lastCursorLocalRef.current = { x: event.x, y: event.y };
        if (stateRef.current === "drag" || stateRef.current === "sleep") {
          return;
        }
        syncGazeFromCursor(event.x, event.y);
      }).then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenLook = unlisten;
        }
      });

      const handleWindowBlur = () => applyGazeOffset(0, 0);
      window.addEventListener("blur", handleWindowBlur);
      return () => {
        disposed = true;
        unlistenLook();
        window.removeEventListener("blur", handleWindowBlur);
      };
    }

    const handlePointerMove = (event: PointerEvent) => {
      lastCursorLocalRef.current = { x: event.clientX, y: event.clientY };
      if (stateRef.current === "drag" || stateRef.current === "sleep") {
        return;
      }
      syncGazeFromCursor(event.clientX, event.clientY);
    };
    const handlePointerLeave = () => {
      lastCursorLocalRef.current = null;
      applyGazeOffset(0, 0);
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      disposed = true;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [applyGazeOffset, syncGazeFromCursor]);

  // 拖拽与睡眠时视线回到正中；离开这些状态后按最近一次光标位置立即恢复，
  // 避免拖拽结束或醒来后宠物一直直视前方直到用户再次移动鼠标
  useEffect(() => {
    if (state === "drag" || state === "sleep") {
      applyGazeOffset(0, 0);
      return;
    }
    const lastCursor = lastCursorLocalRef.current;
    if (lastCursor) {
      syncGazeFromCursor(lastCursor.x, lastCursor.y);
    }
  }, [applyGazeOffset, state, syncGazeFromCursor]);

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
  }, []);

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
  }, []);

  // 从托盘隐藏后重新显示时刷新空闲计时：避免一显示就立刻冒泡
  useEffect(() => {
    let cancelled = false;
    let unlisten: () => void = () => {};
    void subscribePetVisibilityChanged((visible) => {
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

  // 空闲定时主动搭话：只弹轻柔台词；拖拽 / 菜单 / 气泡聊天 / 窗口隐藏时跳过，
  // 阈值非法或为 0 时整体关闭（同时不保留空转的 interval）。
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
      const { text } = pickProactiveLine(
        getPetProfile(currentPetIdRef.current),
        new Date(),
        lastProactiveLineRef.current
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
  }, [bubbleDurationSeconds, proactiveChatSeconds, sayAmbientLine]);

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

  const cancelActiveBubbleRequest = useCallback(() => {
    const active = activeBubbleReqRef.current;
    if (active) {
      active.cancelled = true;
      activeBubbleReqRef.current = null;
      void cancelLlmChat(active.requestId);
    }
    cancelBubbleDeltaFlush();
    bubbleStreamingTextRef.current = "";
    setBubbleStreaming(false);
    // 截屏缓存（单张全屏 PNG 数 MB）随本轮对话结束一起释放，不长期驻留
    screenFrameCacheRef.current = null;
  }, [cancelBubbleDeltaFlush]);

  const syncBubblePreviewFromHistory = useCallback(async (targetPetId: PetId) => {
    // 读盘失败不能让气泡静默空着，也不能抛出未处理拒绝：只提示、不阻断输入
    try {
      const history = await loadChatHistory(targetPetId);
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      const preview = extractLatestTurnPreview(history);
      setBubbleLastUserText(preview.lastUserText);
      setBubbleReplyText(preview.replyText);
    } catch (error: unknown) {
      if (currentPetIdRef.current === targetPetId) {
        setBubbleErrorText(
          `读取本地聊天记录失败：${normalizeChatErrorText(error)}`
        );
      }
    }
  }, []);

  const closeMenu = useCallback(() => {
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
        if (rememberPositionRef.current) {
          lastWalkPersistAtRef.current = Date.now();
          void saveCurrentPetPosition().catch(() => {
            // 位置记忆失败不影响落位，下次拖拽或漫步会再次尝试
          });
        }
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

      const bubbleRect = layoutBoxToInteractiveRect(measureLayoutBox(bubbleRef.current));
      const menuRect = layoutBoxToInteractiveRect(measureLayoutBox(menuRef.current));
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
        void updatePetVisualBounds(visualBounds).catch(() => {
          // 轮廓上报失败时后端回退整窗尺寸，下一帧会重试
        });
      }

      // 可见内容并集（角色 + 气泡聊天界面 / 右键菜单）用于窗口夹紧：
      // 贴边允许透明留白越界，但展开的聊天界面与菜单必须完整留在工作区内。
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
        void updateWindowContentBounds(contentBounds)
          .then(() => {
            // 内容变化（气泡展开 / 收起、状态切换、缩放）后按并集区域夹紧；
            // 拖拽、漫步与像素飞行由各自流程负责，避免抢写坐标
            if (
              !isDraggingRef.current &&
              stateRef.current !== "walk" &&
              stateRef.current !== "pixelFly"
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
  }, [syncInteractiveRects, bubbleText, bubbleChatOpen, menuState.open, menuState.x, menuState.y, petId, state, scale, walkDirection, flipHorizontal]);

  // 当前状态对应的贴图地址（用于跟踪 alpha 遮罩来源）
  // 停靠状态要按当前停靠阶段取素材：出现 / 常驻 / 眨眼 / 消失是四张不同贴图，
  // 轮廓采样与命中热区必须跟着阶段一起切换；形态过渡期间优先播放过渡片段。
  const petRenderAsset = resolveRenderAsset(profile, state, dockPhase, formPhase);
  const petAssetSrc = petRenderAsset.src;
  const isPetVideo = petAssetSrc.toLowerCase().endsWith(".webm");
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
    // 动态 WebP 的逐帧边界会变化：持续跟随当前可见帧，而不是按 URL 只采样一次。
    // 采样失败（临时解码失败）时不清空缓存，下一帧继续重试。
    const stopWatchingMask = watchPetImageAlphaMask(image, (mask) => {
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
    });
    return () => {
      cancelled = true;
      stopWatchingMask();
    };
  }, [isPetVideo, petAssetSrc, syncInteractiveRects]);

  // 一次性片段素材预热：贴边四段、像素待机 / 飞行、形态过渡片段都是「撞到才加载」的，
  // 首次切换时现下载解析会出现「角色先消失一下」的空档。切换到该角色后立即以
  // crossOrigin 方式预取（与 <img>/<video> 同源缓存键），之后切换接近零延迟。
  useEffect(() => {
    if (typeof Image === "undefined") {
      return;
    }
    const { dockSegments, formAssets, assets } = profile;
    const sources = Array.from(
      new Set(
        [
          ...Object.values(dockSegments).map((segment) => segment?.src),
          assets.pixelIdle?.src,
          assets.pixelFly?.src,
          formAssets.toPixel?.src,
          formAssets.toHuman?.src,
        ].filter((src): src is string => Boolean(src))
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
  }, [syncInteractiveRects, bubbleText, bubbleChatOpen, menuState.open]);

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenTray: () => void = () => {};
    let unlistenMove: () => void = () => {};
    let unlistenResetPosition: () => void = () => {};
    let unlistenChatReply: () => void = () => {};
    let unlistenChatBubbleStream: () => void = () => {};
    let unlistenChatDelta: () => void = () => {};
    let unlistenChatHistory: () => void = () => {};
    let unlistenGameCompat: () => void = () => {};
    let unlistenMainResized: () => void = () => {};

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
        setBubbleErrorText(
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
        active.streamError = event.error;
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

    // 订阅跨窗口 AI 会话历史同步事件（与独立对话窗口保持实时一致）
    void subscribeChatHistory((event) => {
      // 任何一侧的会话落盘都说明用户正在和宠物对话，刷新空闲计时
      if (!disposed) {
        lastInteractionAtRef.current = Date.now();
      }
      if (disposed || event.petId !== currentPetIdRef.current) {
        return;
      }
      // 按修订号丢弃乱序广播：清空与迟到写入交错时不能把旧记录重新贴回气泡
      if (event.revision > 0 && event.revision < bubbleHistoryRevisionRef.current) {
        return;
      }
      if (event.revision > 0) {
        bubbleHistoryRevisionRef.current = event.revision;
      }
      // 仅当本窗口自己还有未完成的流式请求时才跳过；否则一律以历史为准。
      // 独立对话窗口的会话属于「外部更新」，若此时仍残留气泡流式态（如请求被中断后未复位），
      // 必须解除流式态，否则气泡会一直停留在「正在思考」而看不到任何回复。
      if (activeBubbleReqRef.current !== null) {
        return;
      }
      // 对话窗口的实时镜像正在进行时，历史落盘事件可能先于最后一段增量到达，
      // 此时保留实时文本，交由镜像的 done 事件收尾，避免内容回退。
      if (mirrorStreamActiveRef.current) {
        return;
      }
      const preview = extractLatestTurnPreview(event.messages);
      setBubbleLastUserText(preview.lastUserText);
      setBubbleReplyText(preview.replyText);
      cancelBubbleDeltaFlush();
      bubbleStreamingTextRef.current = preview.replyText;
      setBubbleStreaming(false);
      setBubbleErrorText(null);
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenChatHistory = unlisten;
      }
    });

    // 订阅独立对话窗口的实时流式镜像：让桌面气泡与对话窗口同步显示同一轮内容
    void subscribeChatBubbleStream((event) => {
      if (disposed || event.petId !== currentPetIdRef.current) {
        return;
      }
      // 状态转移统一交给 reduceBubbleMirror：断流 / 解析失败 / 总超时 / 用户取消
      // 都会按请求 ID 把气泡从「正在生成」复位，不会再卡住。
      // 本窗口自己有进行中的气泡请求时以本地为准，避免两路增量互相污染。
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
      setBubbleReplyText(next.text);
      setBubbleStreaming(next.streaming);
      setBubbleErrorText(next.error);
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenChatBubbleStream = unlisten;
      }
    });

    // 订阅游戏兼容模式状态事件，激活期间暂停桌面自主漫步
    void subscribeGameCompatChanged((event) => {
      if (!disposed) {
        setGameCompatActive(event.active);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenGameCompat = unlisten;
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

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenTray();
      unlistenMove();
      unlistenResetPosition();
      unlistenChatReply();
      unlistenChatBubbleStream();
      unlistenChatDelta();
      unlistenChatHistory();
      unlistenGameCompat();
      unlistenMainResized();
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
      if (gazeRafRef.current !== null) {
        window.cancelAnimationFrame(gazeRafRef.current);
        gazeRafRef.current = null;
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

  // 切换角色时取消旧气泡流式请求，并切换到新角色的输入草稿与最近会话摘要
  useEffect(() => {
    cancelActiveBubbleRequest();
    bubbleReplyReceivedRef.current = false;
    setBubbleErrorText(null);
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

    void setBubbleChatOpenRemote(bubbleChatOpen).finally(() => {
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
      gameCompatActive
    ) {
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
      ensureWalkScheduledRef.current = () => {};
      startWalkNowRef.current = () => {};
      pendingDockWalkRef.current = null;
      if (dockAlignRafRef.current !== null) {
        window.cancelAnimationFrame(dockAlignRafRef.current);
        dockAlignRafRef.current = null;
      }
      setWalkDirection(null);
      setDockEdge(null);
      clearDock();
      setWalking(false);
      return;
    }

    let cancelled = false;
    let idleWaitTimer: number | null = null;
    let walkStopTimer: number | null = null;
    let stepTimer: number | null = null;
    let stepping = false;

    // 漫步落点记忆做节流：一次漫步只移动几十像素，没必要每次都原子落盘（写放大）
    const persistWalkedPosition = () => {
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
    };

    const clearActiveWalkTimers = () => {
      if (walkStopTimer !== null) {
        window.clearTimeout(walkStopTimer);
        walkStopTimer = null;
      }
      if (dockAlignRafRef.current !== null) {
        window.cancelAnimationFrame(dockAlignRafRef.current);
        dockAlignRafRef.current = null;
      }
      if (stepTimer !== null) {
        window.clearInterval(stepTimer);
        stepTimer = null;
      }
      stepping = false;
    };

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
              if (edgeBehaviorRef.current === "dock") {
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

    /**
     * 停靠落位必须用「常驻」姿态的轮廓
     *
     * 出现 / 消失是贴着画布边缘滑动的过渡帧，轮廓只有一条细边（实测出现首帧仅 15×90 像素），
     * 按它落位会把窗口贴到错的位置。四段停靠素材共用同一张画布，因此用常驻段的静态轮廓
     * 配合当前贴图元素的布局盒就能算出正确落点。
     * 没有拆分停靠阶段的角色沿用当前可见帧轮廓（与拆分前的行为完全一致）。
     */
    const resolveDockAlignMask = (retry: () => void) => {
      const profile = getPetProfile(currentPetIdRef.current);
      if (Object.keys(profile.dockSegments).length === 0) {
        return currentAlphaMask();
      }
      const staySrc = getDockSegmentAsset(profile, "stay").src;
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
          if (!mask) {
            return;
          }
          petMaskCacheRef.current.set(staySrc, mask);
          retry();
        });
      }
      return null;
    };

    /**
     * 当前渲染的贴图是否已经是贴边素材
     *
     * 落位要用贴边贴图的布局盒来换算轮廓坐标：状态刚切到 `dock`、React 还没提交
     * 新贴图时，`img` 仍是漫步贴图（宽高比不同），此时算出的落点会偏。
     */
    const isDockSegmentRendered = () => {
      const renderedSrc = petAssetSrcRef.current;
      if (!renderedSrc) {
        return false;
      }
      const profile = getPetProfile(currentPetIdRef.current);
      const segmentSrcs = Object.values(profile.dockSegments)
        .map((segment) => segment?.src)
        .filter((src): src is string => Boolean(src));
      if (segmentSrcs.length > 0) {
        return segmentSrcs.includes(renderedSrc);
      }
      // 没拆分阶段的角色只有一张停靠贴图：确认当前渲染的确实是它
      return renderedSrc === (profile.assets.dock?.src ?? "");
    };

    // 停靠贴边：等停靠贴图的 alpha 轮廓就绪后，把轮廓交给后端一次性算出落位。
    // 轮廓缺失（贴图刚切换 / 遮罩还在解码）时逐帧重试，最多 DOCK_ALIGN_MAX_ATTEMPTS 帧，
    // 覆盖「首帧延迟」而不需要任何固定延时。
    const alignDockToEdge = (side: "left" | "right") => {
      let attempts = 0;
      /** 重新给足重试帧数再排下一帧（贴图加载 / 后端抖动恢复后继续尝试落位） */
      const scheduleAttempt = () => {
        if (cancelled || stateRef.current !== "dock" || dockAlignRafRef.current !== null) {
          return;
        }
        dockAlignRafRef.current = window.requestAnimationFrame(attempt);
      };
      const retry = () => {
        attempts = 0;
        scheduleAttempt();
      };

      function attempt() {
        dockAlignRafRef.current = null;
        if (cancelled || isDraggingRef.current || stateRef.current !== "dock") {
          return;
        }
        attempts += 1;
        const imageBox = measureLayoutBox(
          petRef.current?.querySelector<HTMLElement>("img, video") ?? null
        );
        const mask = isDockSegmentRendered() ? resolveDockAlignMask(retry) : null;
        if (!mask || !imageBox) {
          if (attempts <= DOCK_ALIGN_MAX_ATTEMPTS) {
            dockAlignRafRef.current = window.requestAnimationFrame(attempt);
          }
          return;
        }
        const bounds = maskContentRect(mask, imageBox, petFlippedRef.current);
        void dockPetToEdge(side, bounds)
          .then((outcome) => {
            // snapped=false 说明轮廓尺寸不可用（例如贴图尚未布局完成），下一帧再试
            if (!outcome.snapped) {
              retry();
            }
          })
          .catch(retry);
      }

      attempt();
    };

    // 撞边停靠：停在边缘、更新朝向并进入 dock 状态，随后按正常间隔排下一次漫步
    const dockAtEdgeNow = (inwardDir: -1 | 1) => {
      clearActiveWalkTimers();
      walkDirectionRef.current = inwardDir;
      setWalkDirection(inwardDir);
      lastEdgeBounceDirectionRef.current = inwardDir;
      setDockEdge(inwardDir > 0 ? "left" : "right");
      persistWalkedPosition();
      dockAtEdge();
      // 停靠贴图与漫步贴图宽高比不同，切换后角色在窗口内的水平位置会整体平移。
      // 过去这里固定等 220ms 再朝边缘「走 1 像素」，指望后端夹紧兜底——但步进只移动
      // 1 像素，两侧各差十几像素时根本贴不住（实测 hit_edge 仍为 false）。
      // 现在改为：等**停靠贴图**的 alpha 轮廓就绪后，把轮廓交给后端一次性算出落位。
      dockAlignRafRef.current = window.requestAnimationFrame(() =>
        alignDockToEdge(inwardDir > 0 ? "left" : "right")
      );
      if (!cancelled && !isDraggingRef.current && stateRef.current !== "sleep") {
        scheduleNextWalk();
      }
    };

    // 封装活跃漫步清理逻辑，供打断或结束漫步时清除活跃步进定时器并继续待机排期
    stopActiveWalkRef.current = () => {
      clearActiveWalkTimers();
      pendingDockWalkRef.current = null;
      setWalkDirection(null);
      setDockEdge(null);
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
        stateRef.current === "idle" &&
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
      // 停靠贴边对齐可能仍在等待中：卸载/重建漫步逻辑时一并取消
      if (dockAlignRafRef.current !== null) {
        window.cancelAnimationFrame(dockAlignRafRef.current);
        dockAlignRafRef.current = null;
      }
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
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
    clearDock,
    dockAtEdge,
    form,
    formPhase,
    gameCompatActive,
    lockPosition,
    menuState.open,
    passthroughLocked,
    setWalking,
    walkSpeed,
  ]);

  // 进入睡眠时立即清理全部漫步计时器；从睡眠唤醒回到待机时恢复自主漫步排期
  useEffect(() => {
    if (state === "sleep") {
      cancelAllWalkRef.current();
    } else if (state === "idle") {
      ensureWalkScheduledRef.current();
    }
  }, [state]);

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
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive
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
    gameCompatActive,
    lockPosition,
    menuState.open,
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

  useEffect(() => {
    if (!menuState.open) {
      menuOpenDesiredRef.current = false;
      setMenuLayout(null);
      // 收起顺序很关键：先清掉菜单渲染，再让后端收缩窗口。
      // 让位内边距由视口宽度推导，窗口一缩小它就自动归零（同一次布局完成），
      // 最后再清掉内联样式即可，全程角色不会位移。
      void (async () => {
        try {
          await setContextMenuOpen(false);
        } catch {
          // 收缩失败最多让窗口多留一块透明区域，关闭菜单本身不受影响
        }
        // 期间若已重新打开菜单，净空归新会话所有，绝不能在这里清掉
        if (!menuOpenDesiredRef.current) {
          applyMenuPanelToStage("none", 0);
        }
      })();
      return;
    }

    let disposed = false;
    let unlistenBlur: () => void = () => {};

    // 打开顺序同样关键：
    // 1) 先向后端查询「菜单该放哪一侧 + 未展开时的窗口宽度」（纯查询，不改窗口）；
    // 2) 立刻把让位内边距写进 DOM —— 此刻窗口还没变宽，内边距仍为 0，角色不动；
    // 3) 再触发扩窗 —— 浏览器在同一次布局里按新视口宽度补齐内边距，与窗口位移互相抵消；
    // 4) 最后渲染菜单（此时净空已经存在，菜单不会先出现再跳位或被裁切）。
    void (async () => {
      try {
        const placement = await getContextMenuPlacement();
        if (disposed || !menuOpenDesiredRef.current) {
          return;
        }
        applyMenuPanelToStage(placement.side, placement.nominalWidth);
        const layout = await setContextMenuOpen(true);
        if (disposed || !menuOpenDesiredRef.current) {
          // 期间菜单确实被关闭了：把这次展开的净空收回去，避免窗口卡在展开尺寸
          try {
            await setContextMenuOpen(false);
          } catch {
            // 忽略：窗口大小最多多留一块透明区域
          }
          if (!menuOpenDesiredRef.current) {
            applyMenuPanelToStage("none", 0);
          }
          return;
        }
        // 以后端返回的**真实**布局为准：查询与展开之间窗口可能被夹紧，侧向会被重新决议
        if (
          layout.side !== placement.side ||
          Math.abs(layout.panelWidth - placement.panelWidth) > 0.5
        ) {
          applyMenuPanelToStage(layout.side, placement.nominalWidth);
        }
        setMenuLayout(layout);
      } catch {
        if (disposed || !menuOpenDesiredRef.current) {
          return;
        }
        // 后端不可用时退回「按光标位置显示」的旧行为；同时把可能已展开的净空收回
        applyMenuPanelToStage("none", 0);
        setMenuLayout({ side: "none", panelWidth: 0 });
        try {
          await setContextMenuOpen(false);
        } catch {
          // 忽略：失败时最多残留一块透明区域
        }
      }
    })();

    const handleGlobalPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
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
    window.addEventListener("blur", handleWindowBlur);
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
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [applyMenuPanelToStage, closeMenu, menuState.open]);

  /** 取消尚未结算的双击（开始拖拽、打开菜单或聊天时优先响应更明确的交互） */
  const cancelPendingDoubleClick = () => {
    if (doubleClickSettleTimerRef.current !== null) {
      window.clearTimeout(doubleClickSettleTimerRef.current);
      doubleClickSettleTimerRef.current = null;
    }
    clickSequenceRef.current = INITIAL_PET_CLICK_SEQUENCE;
  };

  /**
   * 屏幕坐标是否落在角色实际轮廓内
   *
   * 后端按遮罩热区放行穿透，但遮罩可能滞后于动画帧；前端再兜底判定一次，
   * 确保点击贴图空白区域不会触发拖拽、点击或右键菜单。
   */
  const isPointOnPet = (x: number, y: number): boolean => {
    const mask = currentAlphaMask();
    const visual = petRef.current?.querySelector("img, video");
    const rect = visual?.getBoundingClientRect();
    if (!mask || !rect || rect.width <= 0 || rect.height <= 0) {
      return !(visual instanceof HTMLVideoElement);
    }
    return isPointInPetMask(
      mask,
      { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      x,
      y,
      petFlippedRef.current
    );
  };

  const handlePetPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    // 贴图空白区域不参与交互（后端通常已放行穿透，这里兜底动画帧与遮罩不同步的瞬间）
    if (!isPointOnPet(event.clientX, event.clientY)) {
      return;
    }

    event.preventDefault();
    closeMenu();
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

    const startX = event.clientX;
    const startY = event.clientY;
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
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
        return;
      }

      dragInitiated = true;
      // 拖拽优先：取消尚未结算的双击，避免拖拽中弹出气泡聊天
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
    // 记录最新意图：后续异步收尾（扩窗 / 清内边距）都要以它为准
    menuOpenDesiredRef.current = true;
    setMenuState({
      open: true,
      x: event.clientX,
      y: event.clientY,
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

  /**
   * 人工测试入口：切换形态
   *
   * 只做「请求」：真正开始播放过渡前会先停掉漫步 / 贴边（见 handleFormSwitchRequest），
   * 重复点击由状态机的过渡阶段与令牌挡住。
   */
  const handleManualSwitchForm = useCallback(
    (target: PetForm) => {
      if (!profile.supportsPixelForm) {
        return;
      }
      requestFormSwitch(target);
    },
    [profile.supportsPixelForm, requestFormSwitch]
  );

  /** 人工测试入口：开始 / 停止飞行（停止后回到像素待机） */
  const handleManualToggleFlight = useCallback(() => {
    if (stateRef.current === "pixelFly") {
      stopFlying();
      if (rememberPositionRef.current) {
        void saveCurrentPetPosition().catch(() => {
          // 落盘失败不影响后续操作
        });
      }
      return;
    }
    startFlying();
  }, [startFlying, stopFlying]);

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
    async (targetPetId: PetId, history: ChatMessage[]) => {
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
      if (screenOutcome.error && activeBubbleReqRef.current?.requestId === requestId) {
        setBubbleErrorText(screenOutcome.error);
      }
      if (activeBubbleReqRef.current?.requestId !== requestId) {
        return;
      }
      // 兜底：功能已关闭时清空附件与缓存，避免任何路径把画面发出去
      if (!screenViewEnabledRef.current) {
        for (const message of requestMessages) {
          delete message.images;
        }
        screenFrameCacheRef.current = null;
      }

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
            const appended = await appendChatMessages(targetPetId, [assistantMessage]);
            bubbleHistoryRevisionRef.current = Math.max(
              bubbleHistoryRevisionRef.current,
              appended.revision
            );
          } catch (error: unknown) {
            // 落盘失败只影响历史记录，不影响本轮回复展示
            if (currentPetIdRef.current === targetPetId) {
              setBubbleErrorText(
                `回复已显示，但未能写入本地聊天记录：${normalizeChatErrorText(error)}`
              );
            }
          }
          // 正文已完整但后端给出了提示（例如回复超长被截断），仍需让用户看到
          if (requestContext.streamError) {
            setBubbleErrorText(requestContext.streamError);
          }
        } else if (!wasCancelled && requestContext.streamError) {
          setBubbleErrorText(requestContext.streamError);
        }
      } catch (error: unknown) {
        // 成功分支已把 ref 置空，此时 ref 为空说明失败来自本请求自身（落盘等后续步骤），
        // 只有被更新的请求接管时才需要静默返回。
        if (
          activeBubbleReqRef.current !== null &&
          activeBubbleReqRef.current.requestId !== requestId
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
              const appended = await appendChatMessages(targetPetId, [partialMessage]);
              bubbleHistoryRevisionRef.current = Math.max(
                bubbleHistoryRevisionRef.current,
                appended.revision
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
    [cancelBubbleDeltaFlush, sayLine]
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
    setBubbleInput(bubbleDraftByPetRef.current[targetPetId] ?? "");
    void syncBubblePreviewFromHistory(targetPetId);
    setBubbleChatOpen(true);
  }, [closeMenu, syncBubblePreviewFromHistory, wakeUp]);

  const handleCloseBubbleChat = useCallback(() => {
    cancelActiveBubbleRequest();
    setBubbleChatOpen(false);
    // 若本轮气泡会话已收到新回复，关闭输入胶囊后以同一胶囊样式延续展示该回复
    if (bubbleReplyReceivedRef.current && bubbleReplyText.trim()) {
      bubbleReplyReceivedRef.current = false;
      sayLine(bubbleReplyText.trim(), "idle");
    }
  }, [bubbleReplyText, cancelActiveBubbleRequest, sayLine]);

  const handleExpandBubbleToWindow = useCallback(() => {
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
    stopActiveWalkRef.current();
    wakeUp();
    const targetPetId = currentPetIdRef.current;
    try {
      const userMessage: ChatMessage = {
        id: createMessageId(),
        role: "user",
        content,
        createdAt: Date.now(),
      };
      // 追加在同一事务内完成（读 → 去重 → 裁剪 → 写），并发窗口不会互相覆盖
      const appended = await appendChatMessages(targetPetId, [userMessage]);
      bubbleHistoryRevisionRef.current = Math.max(
        bubbleHistoryRevisionRef.current,
        appended.revision
      );
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      bubbleDraftByPetRef.current[targetPetId] = "";
      bubbleReplyReceivedRef.current = false;
      setBubbleInput("");
      setBubbleLastUserText(content);
      void executeBubbleChatRequest(targetPetId, appended.messages);
    } catch (error: unknown) {
      // 写入失败时保留气泡输入草稿并说明原因
      if (currentPetIdRef.current === targetPetId) {
        setBubbleErrorText(`发送失败：${normalizeChatErrorText(error)}`);
      }
    } finally {
      bubbleSendingLockRef.current = false;
    }
  }, [bubbleInput, bubbleStreaming, executeBubbleChatRequest, llmConfigured, wakeUp]);

  const handleBubbleRetry = useCallback(async () => {
    if (bubbleStreaming || bubbleSendingLockRef.current || !llmConfigured) {
      return;
    }
    bubbleSendingLockRef.current = true;
    const targetPetId = currentPetIdRef.current;
    try {
      const currentHistory = await loadChatHistory(targetPetId);
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      const lastMsg = currentHistory[currentHistory.length - 1];
      if (lastMsg && lastMsg.role === "user") {
        setBubbleLastUserText(lastMsg.content);
        void executeBubbleChatRequest(targetPetId, currentHistory);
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
      const appended = await appendChatMessages(targetPetId, [retryUserMsg]);
      bubbleHistoryRevisionRef.current = Math.max(
        bubbleHistoryRevisionRef.current,
        appended.revision
      );
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      void executeBubbleChatRequest(targetPetId, appended.messages);
    } catch (error: unknown) {
      if (currentPetIdRef.current === targetPetId) {
        setBubbleErrorText(`重试失败：${normalizeChatErrorText(error)}`);
      }
    } finally {
      bubbleSendingLockRef.current = false;
    }
  }, [bubbleLastUserText, bubbleStreaming, executeBubbleChatRequest, llmConfigured]);

  const handleOpenSettings = () => {
    void openSettingsWindow().catch((error: unknown) => {
      notifyCommandFailure("打开设置窗口", error);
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

  // 将缩放、透明度与当前角色动态主题色通过 CSS 变量挂载到舞台容器（无硬编码角色色）
  // 菜单面板展开时额外注入面板宽度：舞台用对应侧的内边距让位，角色在屏幕上保持不动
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
      ref={stageRef}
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
          chatOpen={bubbleChatOpen}
          petName={profile.name}
          llmConfigured={llmConfigured}
          llmEnabled={llmEnabled}
          replyText={bubbleReplyText}
          streaming={bubbleStreaming}
          errorText={bubbleErrorText}
          inputValue={bubbleInput}
          onInputChange={handleBubbleInputChange}
          onOpenChatBubble={handleOpenBubbleChat}
          onCloseChatBubble={handleCloseBubbleChat}
          onExpandChatWindow={handleExpandBubbleToWindow}
          onOpenAiSettings={handleOpenAiSettings}
          onSend={() => {
            void handleBubbleSend();
          }}
          onCancel={cancelActiveBubbleRequest}
          onRetry={() => {
            void handleBubbleRetry();
          }}
        />
      </div>

      <PetSprite
        ref={petRef}
        profile={profile}
        state={state}
        dockPhase={dockPhase}
        formPhase={formPhase}
        flipped={effectiveFlipped}
        lockedPosition={lockPosition}
        dockEdge={dockEdge}
        // 过渡片段真正播完才切形态：令牌随片段一起传回，旧片段的迟到回调会被丢弃
        onSingleShotEnd={() => finishFormTransition(formToken, true)}
        onMediaError={() => {
          if (formPhase !== "none") {
            finishFormTransition(formToken, false);
          }
        }}
        onPointerDown={handlePetPointerDown}
        onContextMenu={handlePetContextMenu}
        onKeyboardActivate={handleKeyboardActivate}
      />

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
        showPixelFormControls={TEMP_PIXEL_MANUAL_CONTROLS}
        supportsPixelForm={profile.supportsPixelForm}
        pixelForm={form}
        pixelFlying={state === "pixelFly"}
        onSwitchForm={handleManualSwitchForm}
        onToggleFlight={handleManualToggleFlight}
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
    </main>
  );
}

export default App;

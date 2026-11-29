import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PetContextMenu } from "./components/PetContextMenu";
import { PetSprite } from "./components/PetSprite";
import { SpeechBubble } from "./components/SpeechBubble";
import {
  MAX_CONTEXT_MESSAGES,
  createMessageId,
  loadChatHistory,
  normalizeChatErrorText,
  saveChatHistory,
  subscribeChatHistory,
} from "./core/chatHistory";
import { getPetProfile, pickProactiveLine, shouldFlipForWalk } from "./core/petRegistry";
import { type ScreenFrameCache } from "./core/screenView";
import { attachScreenFrameForLatestUserMessage } from "./core/screenViewRelay";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ChatMessage,
  type ChatRequestMessage,
  type InteractiveRect,
  type PetId,
  type WalkSpeed,
} from "./core/types";
import { usePetStateMachine } from "./core/usePetStateMachine";
import {
  cancelLlmChat,
  clampWindowPosition,
  exitApp,
  getSettings,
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
  stepPetWalk,
  subscribeChatBubbleStream,
  subscribeChatDelta,
  subscribeChatReplyBubble,
  subscribeCursorLook,
  subscribeGameCompatChanged,
  subscribeMainWindowResized,
  subscribeSettingsChanged,
  subscribeTrayEvents,
  subscribeWindowBlurred,
  subscribeWindowMoved,
  togglePetVisibility,
  updateInteractiveRects,
} from "./core/windowController";

const DRAG_THRESHOLD_PX = 5;
const DRAG_SETTLE_DEBOUNCE_MS = 180;
/** 自主漫步落点记忆的最小间隔，避免每次漫步结束都原子写一次配置 */
const WALK_POSITION_PERSIST_INTERVAL_MS = 30_000;
const HIT_AREA_PADDING_PX = 2;
/** 双击判定窗口：两次点击间隔不超过该值时视为双击 */
const DOUBLE_CLICK_WINDOW_MS = 260;
/** 双击后的结算宽限期：期间出现第三、四次点击说明在狂点，取消打开气泡聊天 */
const DOUBLE_CLICK_SETTLE_MS = 220;
/** 长按摸头的按住时长 */
const LONG_PRESS_DURATION_MS = 500;
/** 主动搭话的检查周期（真正的空闲阈值由用户配置决定） */
const PROACTIVE_CHECK_INTERVAL_MS = 5_000;

const WALK_STEP_CONFIG: Record<WalkSpeed, { stepPx: number; intervalMs: number }> = {
  slow: { stepPx: 1.4, intervalMs: 70 },
  normal: { stepPx: 2.4, intervalMs: 60 },
  fast: { stepPx: 3.8, intervalMs: 55 },
};

function toInteractiveRect(element: HTMLElement | null): InteractiveRect | null {
  if (!element) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return {
    x: Math.max(0, rect.left - HIT_AREA_PADDING_PX),
    y: Math.max(0, rect.top - HIT_AREA_PADDING_PX),
    width: rect.width + HIT_AREA_PADDING_PX * 2,
    height: rect.height + HIT_AREA_PADDING_PX * 2,
  };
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

  const {
    petId,
    profile,
    state,
    bubbleText,
    triggerClickInteraction,
    triggerHeadPat,
    dismissBubble,
    setWalking,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
    sayLine,
    sayAmbientLine,
  } = usePetStateMachine({
    initialPetId: DEFAULT_APP_SETTINGS.petId,
    showSpeechBubble,
    bubbleDurationSeconds,
    idleSleepSeconds,
    enableAngryReaction,
    // 气泡聊天展开时暂停待机微动作，避免聊天过程中宠物在背景里打哈欠
    enableMicroActions: !bubbleChatOpen,
  });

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
  /** 独立对话窗口的流式镜像是否正在进行（期间不允许历史同步覆盖实时文本） */
  const mirrorStreamActiveRef = useRef(false);
  /** 热区上报的帧合并句柄，避免同一帧重复 invoke */
  const rectSyncRafRef = useRef<number | null>(null);
  /** 上次漫步落点落盘时间戳（节流用） */
  const lastWalkPersistAtRef = useRef<number>(0);
  const isDraggingRef = useRef(false);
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
  const stateRef = useRef(state);
  /** 视线跟随：(x, y) 归一化偏移在 rAF 中合并写入宠物热区的 CSS 变量 */
  const gazeRafRef = useRef<number | null>(null);
  const pendingGazeRef = useRef<{ x: number; y: number } | null>(null);
  /** 上一次用户操作时间戳，用于「空闲定时主动搭话」 */
  const lastInteractionAtRef = useRef<number>(Date.now());
  /** 右键菜单开合镜像，供定时器回调读取最新值 */
  const menuOpenRef = useRef<boolean>(menuState.open);
  /** 双击判定：上一次点击时间与连续快速点击次数 */
  const lastPetClickAtRef = useRef<number>(0);
  const rapidClickCountRef = useRef<number>(0);
  /** 双击结算定时器（宽限期内出现更多点击则取消打开气泡聊天） */
  const doubleClickSettleTimerRef = useRef<number | null>(null);

  currentPetIdRef.current = petId;
  rememberPositionRef.current = rememberPosition;
  bubbleChatOpenRef.current = bubbleChatOpen;
  screenViewEnabledRef.current = screenViewEnabled;
  stateRef.current = state;
  menuOpenRef.current = menuState.open;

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
          applyGazeOffset(0, 0);
          return;
        }
        // 拖拽与睡眠期间不追光标，避免贴图在拖动/闭眼时还在偏移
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
      if (stateRef.current === "drag" || stateRef.current === "sleep") {
        return;
      }
      syncGazeFromCursor(event.clientX, event.clientY);
    };
    const handlePointerLeave = () => applyGazeOffset(0, 0);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      disposed = true;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [applyGazeOffset, syncGazeFromCursor]);

  // 拖拽与睡眠时视线回到正中，避免宠物「闭着眼追光标」
  useEffect(() => {
    if (state === "drag" || state === "sleep") {
      applyGazeOffset(0, 0);
    }
  }, [applyGazeOffset, state]);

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

  // 空闲定时主动搭话：只弹轻柔台词，不改变宠物状态、不重置打盹计时，
  // 且拖拽中 / 菜单打开 / 气泡聊天展开 / 窗口隐藏时自动跳过；配置为 0 时整体关闭。
  useEffect(() => {
    if (proactiveChatSeconds <= 0) {
      return;
    }
    const thresholdMs = proactiveChatSeconds * 1000;
    const speakIntervalMs = Math.max(bubbleDurationSeconds * 1000, 5000);

    const tick = () => {
      if (Date.now() - lastInteractionAtRef.current < thresholdMs) {
        return;
      }
      if (isDraggingRef.current || menuOpenRef.current || bubbleChatOpenRef.current) {
        return;
      }
      if (document.hidden) {
        return;
      }
      const { text } = pickProactiveLine(getPetProfile(currentPetIdRef.current));
      sayAmbientLine(text, speakIntervalMs);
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
  }, [cancelBubbleDeltaFlush]);

  const syncBubblePreviewFromHistory = useCallback(async (targetPetId: PetId) => {
    const history = await loadChatHistory(targetPetId);
    if (currentPetIdRef.current !== targetPetId) {
      return;
    }
    const preview = extractLatestTurnPreview(history);
    setBubbleLastUserText(preview.lastUserText);
    setBubbleReplyText(preview.replyText);
  }, []);

  const closeMenu = useCallback(() => {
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
      setProactiveChatSeconds(nextSettings.proactiveChatSeconds);
      setRememberPosition(nextSettings.rememberPosition);
      setLockPosition(nextSettings.lockPosition);
      setFlipHorizontal(nextSettings.flipHorizontal);
      setAutoWalkEnabled(nextSettings.autoWalkEnabled);
      setWalkSpeed(nextSettings.walkSpeed);
      setLlmEnabled(nextSettings.llm.enabled);
      setScreenViewEnabled(nextSettings.llm.screenViewEnabled);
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

  /** 收集所有可见交互元件坐标并上报 Rust 后端控制穿透 */
  const syncInteractiveRects = useCallback(() => {
    // 同一帧内多次触发只上报一次：流式输出时气泡高度会逐 chunk 变化，
    // 若每次变化都直接 invoke 会产生大量冗余 IPC 并拖慢渲染。
    if (rectSyncRafRef.current !== null) {
      return;
    }
    rectSyncRafRef.current = window.requestAnimationFrame(() => {
      rectSyncRafRef.current = null;
      const rects = [
        toInteractiveRect(petRef.current),
        toInteractiveRect(bubbleRef.current),
        toInteractiveRect(menuRef.current),
        // 收起层覆盖整窗：仅在气泡聊天展开时存在，用于承接「点空白处关闭」的点击
        toInteractiveRect(dismissLayerRef.current),
      ].filter((rect): rect is InteractiveRect => rect !== null);

      void updateInteractiveRects(rects).catch(() => {
        // 热区上报失败仅影响穿透判定，下一帧会再次上报，无需打扰用户
      });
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
  }, [syncInteractiveRects, bubbleText, bubbleChatOpen, menuState.open, menuState.x, menuState.y, petId, state, scale]);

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
    void getSettings().then((payload) => {
      if (!disposed) {
        applySettings(payload.settings, true);
      }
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
      if (disposed || event.petId !== currentPetIdRef.current) {
        return;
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
    let mirroredRequestId: string | null = null;
    void subscribeChatBubbleStream((event) => {
      if (
        disposed ||
        event.petId !== currentPetIdRef.current ||
        // 本窗口自己有进行中的气泡请求时以本地为准，避免两路增量互相污染
        activeBubbleReqRef.current !== null
      ) {
        return;
      }
      // 新一轮请求（requestId 变化）时清空上一轮累加内容
      if (mirroredRequestId !== event.requestId) {
        mirroredRequestId = event.requestId;
        bubbleStreamingTextRef.current = "";
        setBubbleReplyText("");
        setBubbleErrorText(null);
      }
      if (event.error) {
        mirrorStreamActiveRef.current = false;
        setBubbleErrorText(event.error);
        setBubbleStreaming(false);
        return;
      }
      if (event.delta) {
        // 标记镜像进行中：期间的历史落盘广播可能先于最后一段增量到达，需保留实时文本
        mirrorStreamActiveRef.current = true;
        // 后端每次只推送增量片段，这里持续累加以还原完整回复
        const accumulated = bubbleStreamingTextRef.current + event.delta;
        bubbleStreamingTextRef.current = accumulated;
        setBubbleReplyText(accumulated);
        setBubbleStreaming(!event.done);
        if (event.done) {
          mirrorStreamActiveRef.current = false;
        }
        return;
      }
      if (event.done) {
        // 结束时不丢弃已累积的文本，仅解除流式态
        setBubbleStreaming(false);
        mirrorStreamActiveRef.current = false;
      }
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
      lockPosition ||
      passthroughLocked ||
      menuState.open ||
      bubbleChatOpen ||
      gameCompatActive
    ) {
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
      ensureWalkScheduledRef.current = () => {};
      setWalkDirection(null);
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

    const scheduleNextWalk = () => {
      if (cancelled || idleWaitTimer !== null) {
        return;
      }
      const waitMs = 8000 + Math.floor(Math.random() * 9000);
      idleWaitTimer = window.setTimeout(() => {
        idleWaitTimer = null;
        if (cancelled || isDraggingRef.current || stateRef.current !== "idle") {
          if (!cancelled && stateRef.current !== "sleep") {
            scheduleNextWalk();
          }
          return;
        }

        // 若上次漫步刚撞边反弹，优先沿远离边界的方向起步，否则随机左右
        const preferredDir = lastEdgeBounceDirectionRef.current;
        const nextDir: -1 | 1 =
          preferredDir !== null ? preferredDir : Math.random() < 0.5 ? -1 : 1;
        lastEdgeBounceDirectionRef.current = null;
        walkDirectionRef.current = nextDir;
        setWalkDirection(nextDir);
        setWalking(true, Math.random() < 0.35);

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
                const bouncedDir: -1 | 1 = result.direction < 0 ? -1 : 1;
                walkDirectionRef.current = bouncedDir;
                lastEdgeBounceDirectionRef.current = bouncedDir;
                setWalkDirection(bouncedDir);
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
      }, waitMs);
    };

    // 封装活跃漫步清理逻辑，供打断或结束漫步时清除活跃步进定时器并继续待机排期
    stopActiveWalkRef.current = () => {
      clearActiveWalkTimers();
      setWalkDirection(null);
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
      setWalkDirection(null);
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
      stopActiveWalkRef.current = () => {};
      cancelAllWalkRef.current = () => {};
      ensureWalkScheduledRef.current = () => {};
      setWalkDirection(null);
      setWalking(false);
    };
  }, [
    autoWalkEnabled,
    bubbleChatOpen,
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

  useEffect(() => {
    void setContextMenuOpen(menuState.open);
    if (!menuState.open) {
      return;
    }

    let disposed = false;
    let unlistenBlur: () => void = () => {};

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
  }, [closeMenu, menuState.open]);

  const handlePetPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    closeMenu();
    // 气泡聊天展开时，点击宠物本体即视为「点击气泡外部」：先收起聊天态，不进入拖拽/点击互动
    if (bubbleChatOpenRef.current) {
      cancelActiveBubbleRequest();
      setBubbleChatOpen(false);
      bubbleReplyReceivedRef.current = false;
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

    const cleanup = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      cancelLongPress();
    };

    /**
     * 单击 / 双击 / 长按分级响应
     * - 每次单击都立即交给状态机，保留原有「开心 / 狂点生气」手感与判定
     * - 两次点击间隔在双击窗口内时，额外判定为双击：留一小段宽限期后打开气泡聊天，
     *   这样连续狂点（第三、四次点击）不会被误判成双击
     * - 长按 500ms 触发摸头，松开时不再计入点击
     */
    const registerPetClick = () => {
      const now = performance.now();
      const isRapid = now - lastPetClickAtRef.current <= DOUBLE_CLICK_WINDOW_MS;
      lastPetClickAtRef.current = now;
      rapidClickCountRef.current = isRapid ? rapidClickCountRef.current + 1 : 1;

      triggerClickInteraction();

      if (!isRapid || rapidClickCountRef.current !== 2) {
        return;
      }

      if (doubleClickSettleTimerRef.current !== null) {
        window.clearTimeout(doubleClickSettleTimerRef.current);
      }
      doubleClickSettleTimerRef.current = window.setTimeout(() => {
        doubleClickSettleTimerRef.current = null;
        // 宽限期内又出现点击说明用户在狂点，交回生气的反馈逻辑，不打开聊天
        if (rapidClickCountRef.current >= 3) {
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
  };

  const handlePetContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    // 气泡聊天展开时点击宠物本体视为点击气泡外部，先收起聊天态再决定是否弹出菜单
    if (bubbleChatOpenRef.current) {
      cancelActiveBubbleRequest();
      setBubbleChatOpen(false);
      bubbleReplyReceivedRef.current = false;
    }
    stopActiveWalkRef.current();
    wakeUp();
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
      void setCurrentPet(nextPetId);
    },
    [switchPet]
  );

  const handleToggleAlwaysOnTop = () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    void setAlwaysOnTopEnabled(next);
  };

  const handleTogglePassthrough = () => {
    const next = !passthroughLocked;
    setPassthroughLockedState(next);
    void setPassthroughLocked(next);
  };

  const handleToggleLockPosition = () => {
    const next = !lockPosition;
    setLockPosition(next);
    void setLockPositionRemote(next);
  };

  const handleToggleAutoWalk = () => {
    const next = !autoWalkEnabled;
    setAutoWalkEnabled(next);
    void setAutoWalkEnabledRemote(next);
  };

  const handleOpenPetLibrary = () => {
    void openSettingsWindow("pets");
  };

  const handleOpenChat = () => {
    void openChatWindow();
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
      setBubbleReplyText("");
      setBubbleErrorText(null);
      setBubbleStreaming(true);

      const requestMessages: ChatRequestMessage[] = history
        .slice(-MAX_CONTEXT_MESSAGES)
        .map((item) => ({
          role: item.role,
          content: item.content,
        }));

      // 「查看屏幕」指令：仅当用户本轮显式要求且已开启该能力时采集一次画面（失败不阻断文字对话）
      const screenOutcome = await attachScreenFrameForLatestUserMessage({
        history,
        requestMessages,
        screenViewEnabled: screenViewEnabledRef.current,
        frameCache: screenFrameCacheRef.current,
        setFrameCache: (next) => {
          screenFrameCacheRef.current = next;
        },
      });
      if (screenOutcome.error && activeBubbleReqRef.current?.requestId === requestId) {
        setBubbleErrorText(screenOutcome.error);
      }
      if (activeBubbleReqRef.current?.requestId !== requestId) {
        return;
      }

      try {
        const fullReply = await sendLlmChat({
          requestId,
          petId: targetPetId,
          expectedRevision: latestRevisionRef.current,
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
            const latestHistory = await loadChatHistory(targetPetId);
            await saveChatHistory(targetPetId, [...latestHistory, assistantMessage]);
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
              const latestHistory = await loadChatHistory(targetPetId);
              await saveChatHistory(targetPetId, [...latestHistory, partialMessage]);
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
    void openChatWindow();
  }, [cancelActiveBubbleRequest]);

  const handleOpenAiSettings = useCallback(() => {
    void openSettingsWindow("llm");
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
      const baseHistory = await loadChatHistory(targetPetId);
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      const userMessage: ChatMessage = {
        id: createMessageId(),
        role: "user",
        content,
        createdAt: Date.now(),
      };
      const saved = await saveChatHistory(targetPetId, [...baseHistory, userMessage]);
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      bubbleDraftByPetRef.current[targetPetId] = "";
      bubbleReplyReceivedRef.current = false;
      setBubbleInput("");
      setBubbleLastUserText(content);
      void executeBubbleChatRequest(targetPetId, saved);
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
      const saved = await saveChatHistory(targetPetId, [...currentHistory, retryUserMsg]);
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      void executeBubbleChatRequest(targetPetId, saved);
    } finally {
      bubbleSendingLockRef.current = false;
    }
  }, [bubbleLastUserText, bubbleStreaming, executeBubbleChatRequest, llmConfigured]);

  const handleOpenSettings = () => {
    void openSettingsWindow();
  };

  const handleHidePet = () => {
    void togglePetVisibility();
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
  const stageStyle = {
    "--pet-scale": String(scale),
    "--pet-opacity": String(opacity),
    "--accent": profile.theme.accent,
    "--accent-hover": profile.theme.accentHover,
    "--accent-soft": profile.theme.accentSoft,
    "--accent-border": profile.theme.accentBorder,
  } as CSSProperties;

  const effectiveFlipped =
    state === "walk" && walkDirection !== null
      ? shouldFlipForWalk(walkDirection, profile.walkNaturalFacing)
      : flipHorizontal;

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
        flipped={effectiveFlipped}
        lockedPosition={lockPosition}
        onPointerDown={handlePetPointerDown}
        onContextMenu={handlePetContextMenu}
        onKeyboardActivate={handleKeyboardActivate}
      />

      <PetContextMenu
        ref={menuRef}
        open={menuState.open}
        x={menuState.x}
        y={menuState.y}
        currentPetId={petId}
        alwaysOnTop={alwaysOnTop}
        passthroughLocked={passthroughLocked}
        lockPosition={lockPosition}
        autoWalkEnabled={autoWalkEnabled}
        llmEnabled={llmEnabled}
        onSwitchPet={handleSwitchPet}
        onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
        onTogglePassthrough={handleTogglePassthrough}
        onToggleLockPosition={handleToggleLockPosition}
        onToggleAutoWalk={handleToggleAutoWalk}
        onResetPosition={() => {
          void resetPetPosition();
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

import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PetContextMenu } from "./components/PetContextMenu";
import { PetSprite } from "./components/PetSprite";
import { SpeechBubble } from "./components/SpeechBubble";
import { shouldFlipForWalk } from "./core/petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type InteractiveRect,
  type PetId,
  type WalkSpeed,
} from "./core/types";
import { usePetStateMachine } from "./core/usePetStateMachine";
import {
  clampWindowPosition,
  exitApp,
  getSettings,
  isTauriRuntime,
  openChatWindow,
  openSettingsWindow,
  resetPetPosition,
  saveCurrentPetPosition,
  setAlwaysOnTopEnabled,
  setAutoWalkEnabled as setAutoWalkEnabledRemote,
  setContextMenuOpen,
  setCurrentPet,
  setDraggingState,
  setLockPosition as setLockPositionRemote,
  setPassthroughLocked,
  startWindowDragging,
  stepPetWalk,
  subscribeChatReplyBubble,
  subscribeSettingsChanged,
  subscribeTrayEvents,
  subscribeWindowBlurred,
  subscribeWindowMoved,
  togglePetVisibility,
  updateInteractiveRects,
} from "./core/windowController";

const DRAG_THRESHOLD_PX = 5;
const DRAG_SETTLE_DEBOUNCE_MS = 180;
const HIT_AREA_PADDING_PX = 2;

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
    dismissBubble,
    setWalking,
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
    sayLine,
  } = usePetStateMachine({
    initialPetId: DEFAULT_APP_SETTINGS.petId,
    showSpeechBubble,
    bubbleDurationSeconds,
    idleSleepSeconds,
    enableAngryReaction,
  });

  const petRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentPetIdRef = useRef<PetId>(petId);
  const latestRevisionRef = useRef<number>(0);
  const rememberPositionRef = useRef<boolean>(rememberPosition);
  const isDraggingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const walkDirectionRef = useRef<-1 | 1>(-1);
  const lastEdgeBounceDirectionRef = useRef<-1 | 1 | null>(null);
  const stopActiveWalkRef = useRef<() => void>(() => {});
  const cancelAllWalkRef = useRef<() => void>(() => {});
  const ensureWalkScheduledRef = useRef<() => void>(() => {});
  const stateRef = useRef(state);

  currentPetIdRef.current = petId;
  rememberPositionRef.current = rememberPosition;
  stateRef.current = state;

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
      setRememberPosition(nextSettings.rememberPosition);
      setLockPosition(nextSettings.lockPosition);
      setFlipHorizontal(nextSettings.flipHorizontal);
      setAutoWalkEnabled(nextSettings.autoWalkEnabled);
      setWalkSpeed(nextSettings.walkSpeed);
      setLlmEnabled(nextSettings.llm.enabled);

      if (nextSettings.passthroughLocked) {
        closeMenu();
      }

      if (currentPetIdRef.current !== nextSettings.petId) {
        currentPetIdRef.current = nextSettings.petId;
        switchPet(nextSettings.petId, silentPetSwitch);
      }
    },
    [closeMenu, switchPet]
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
    void clampWindowPosition().finally(() => {
      if (rememberPositionRef.current) {
        void saveCurrentPetPosition();
      }
    });
  }, [endDrag]);

  const scheduleDragSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }
    settleTimerRef.current = window.setTimeout(() => {
      finishDrag();
    }, DRAG_SETTLE_DEBOUNCE_MS);
  }, [finishDrag]);

  /** 收集所有可见交互元件坐标并上报 Rust 后端控制穿透 */
  const syncInteractiveRects = useCallback(() => {
    const rects = [
      toInteractiveRect(petRef.current),
      toInteractiveRect(bubbleRef.current),
      toInteractiveRect(menuRef.current),
    ].filter((rect): rect is InteractiveRect => rect !== null);

    void updateInteractiveRects(rects);
  }, []);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(syncInteractiveRects);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    syncInteractiveRects,
    bubbleText,
    menuState.open,
    menuState.x,
    menuState.y,
    petId,
    state,
    scale,
  ]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      syncInteractiveRects();
    });

    if (petRef.current) {
      observer.observe(petRef.current);
    }
    if (bubbleRef.current) {
      observer.observe(bubbleRef.current);
    }
    if (menuRef.current) {
      observer.observe(menuRef.current);
    }

    return () => observer.disconnect();
  }, [syncInteractiveRects, bubbleText, menuState.open, scale]);

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenTray: () => void = () => {};
    let unlistenMove: () => void = () => {};
    let unlistenResetPosition: () => void = () => {};
    let unlistenChatReply: () => void = () => {};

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
      if (isDraggingRef.current) {
        scheduleDragSettle();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenMove = unlisten;
      }
    });

    // 订阅 AI 回复摘要事件，仅在仍为对应角色时在主宠物气泡同步播报
    void subscribeChatReplyBubble((event) => {
      if (
        !disposed &&
        event.petId === currentPetIdRef.current &&
        event.preview.trim()
      ) {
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

    // 兼容旧事件通知：主窗口响应重置位置
    if (isTauriRuntime()) {
      void listen("pet:request-reset-position", () => {
        void resetPetPosition();
      }).then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenResetPosition = unlisten;
        }
      });
    }

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenTray();
      unlistenMove();
      unlistenResetPosition();
      unlistenChatReply();
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
    };
  }, [applySettings, closeMenu, sayLine, scheduleDragSettle, switchPet]);

  // 桌面自主漫步调度：仅在允许漫步、未锁定位置、未打开菜单且处于待机/漫步态时生效
  useEffect(() => {
    if (!isTauriRuntime() || !autoWalkEnabled || lockPosition || passthroughLocked || menuState.open) {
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
        stepTimer = window.setInterval(() => {
          if (cancelled || stepping || isDraggingRef.current || stateRef.current !== "walk") {
            return;
          }
          stepping = true;
          void stepPetWalk(walkDirectionRef.current, speedCfg.stepPx)
            .then((result) => {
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
            .finally(() => {
              stepping = false;
            });
        }, speedCfg.intervalMs);

        const durationMs = 3000 + Math.floor(Math.random() * 2800);
        walkStopTimer = window.setTimeout(() => {
          walkStopTimer = null;
          if (rememberPositionRef.current) {
            void saveCurrentPetPosition();
          }
          stopActiveWalkRef.current();
        }, durationMs);
      }, waitMs);
    };

    // 封装活跃漫步清理逻辑，供打断或结束漫步时清除活跃步进定时器并继续待机排期
    stopActiveWalkRef.current = () => {
      clearActiveWalkTimers();
      setWalkDirection(null);
      setWalking(false);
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
  }, [autoWalkEnabled, lockPosition, menuState.open, passthroughLocked, setWalking, walkSpeed]);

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
    stopActiveWalkRef.current();
    wakeUp();

    const startX = event.clientX;
    const startY = event.clientY;
    let dragInitiated = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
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
      if (!dragInitiated) {
        triggerClickInteraction();
      }
    };

    const handlePointerCancel = () => {
      cleanup();
      if (dragInitiated) {
        finishDrag();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
  };

  const handlePetContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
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

  // 将缩放与透明度通过 CSS 变量挂载到舞台容器，透明度仅作用于宠物本体
  const stageStyle = {
    "--pet-scale": String(scale),
    "--pet-opacity": String(opacity),
  } as CSSProperties;

  const effectiveFlipped =
    state === "walk" && walkDirection !== null
      ? shouldFlipForWalk(walkDirection, profile.walkNaturalFacing)
      : flipHorizontal;

  return (
    <main
      className="pet-stage"
      style={stageStyle}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="bubble-slot">
        <SpeechBubble ref={bubbleRef} text={bubbleText} onDismiss={dismissBubble} />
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

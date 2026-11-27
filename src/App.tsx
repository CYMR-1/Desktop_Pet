import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PetContextMenu } from "./components/PetContextMenu";
import { PetSprite } from "./components/PetSprite";
import { SpeechBubble } from "./components/SpeechBubble";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type InteractiveRect,
  type PetId,
} from "./core/types";
import { usePetStateMachine } from "./core/usePetStateMachine";
import {
  clampWindowPosition,
  getSettings,
  isTauriRuntime,
  openSettingsWindow,
  resetPetPosition,
  setAlwaysOnTopEnabled,
  setCurrentPet,
  setDraggingState,
  setPassthroughLocked,
  startWindowDragging,
  subscribeSettingsChanged,
  subscribeTrayEvents,
  subscribeWindowMoved,
  updateInteractiveRects,
} from "./core/windowController";

const DRAG_THRESHOLD_PX = 5;
const DRAG_SETTLE_DEBOUNCE_MS = 180;
const HIT_AREA_PADDING_PX = 2;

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
  const [idleSleepSeconds, setIdleSleepSeconds] = useState<number>(
    DEFAULT_APP_SETTINGS.idleSleepSeconds
  );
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
    beginDrag,
    endDrag,
    switchPet,
    wakeUp,
  } = usePetStateMachine({
    initialPetId: DEFAULT_APP_SETTINGS.petId,
    showSpeechBubble,
    idleSleepSeconds,
  });

  const petRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentPetIdRef = useRef<PetId>(petId);
  const isDraggingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);

  currentPetIdRef.current = petId;

  const closeMenu = useCallback(() => {
    setMenuState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  /** 将后端加载或广播的配置同步到主宠物窗口状态 */
  const applySettings = useCallback(
    (nextSettings: AppSettings, silentPetSwitch: boolean) => {
      setScale(nextSettings.scale);
      setOpacity(nextSettings.opacity);
      setAlwaysOnTop(nextSettings.alwaysOnTop);
      setPassthroughLockedState(nextSettings.passthroughLocked);
      setShowSpeechBubble(nextSettings.showSpeechBubble);
      setIdleSleepSeconds(nextSettings.idleSleepSeconds);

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

  /** 完成拖拽落位并触发显示器工作区边界保护 */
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
    void clampWindowPosition();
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

    // 响应设置窗口发出的重置主宠物窗口位置请求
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
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
    };
  }, [applySettings, closeMenu, scheduleDragSettle, switchPet]);

  useEffect(() => {
    if (!menuState.open) {
      return;
    }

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

    window.addEventListener("pointerdown", handleGlobalPointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handleGlobalPointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeMenu, menuState.open]);

  const handlePetPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    closeMenu();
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
      if (dragInitiated) {
        return;
      }
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
        return;
      }

      dragInitiated = true;
      cleanup();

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

  const handleOpenSettings = () => {
    void openSettingsWindow();
  };

  // 将缩放与透明度通过 CSS 变量挂载到舞台容器，透明度仅作用于宠物本体
  const stageStyle = {
    "--pet-scale": String(scale),
    "--pet-opacity": String(opacity),
  } as CSSProperties;

  return (
    <main
      className="pet-stage"
      style={stageStyle}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="bubble-slot">
        <SpeechBubble ref={bubbleRef} text={bubbleText} />
      </div>

      <PetSprite
        ref={petRef}
        profile={profile}
        state={state}
        onPointerDown={handlePetPointerDown}
        onContextMenu={handlePetContextMenu}
      />

      <PetContextMenu
        ref={menuRef}
        open={menuState.open}
        x={menuState.x}
        y={menuState.y}
        currentPetId={petId}
        alwaysOnTop={alwaysOnTop}
        passthroughLocked={passthroughLocked}
        onSwitchPet={handleSwitchPet}
        onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
        onTogglePassthrough={handleTogglePassthrough}
        onResetPosition={() => {
          void resetPetPosition();
        }}
        onOpenSettings={handleOpenSettings}
        onClose={closeMenu}
      />
    </main>
  );
}

export default App;

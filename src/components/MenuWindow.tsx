import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { PetContextMenu } from "./PetContextMenu";
import type { ContextMenuAction, ContextMenuPopupState } from "../core/types";
import {
  closeContextMenuWindow,
  dispatchContextMenuAction,
  getContextMenuState,
  subscribeContextMenuState,
} from "../core/windowController";

/**
 * 独立右键菜单弹窗（`?window=menu`）
 *
 * 由 Rust 端以透明置顶无边框窗口定位在角色旁侧，主窗口全程零扩缩零移动，
 * 从机制上消除右键展开时的闪烁与收起后的坐标漂移。
 */
export function MenuWindow() {
  const [menuState, setMenuState] = useState<ContextMenuPopupState | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 216,
    height: typeof window !== "undefined" ? window.innerHeight : 532,
  }));

  useEffect(() => {
    let disposed = false;
    let unlistenState: () => void = () => {};

    // 首次挂载水合：防止窗口初创期间的 pet:menu-state 早于 JS 订阅发出而丢失
    void getContextMenuState()
      .then((initial) => {
        if (!disposed && initial) {
          setMenuState(initial);
        }
      })
      .catch(() => {
        // 水合失败时等待后续状态事件推送即可
      });

    void subscribeContextMenuState((nextState) => {
      if (!disposed) {
        setMenuState(nextState);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenState = unlisten;
      }
    });

    const handleResize = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };
    window.addEventListener("resize", handleResize);

    return () => {
      disposed = true;
      unlistenState();
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  useEffect(() => {
    if (!menuState?.open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        void closeContextMenuWindow();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuState?.open]);

  const emitAction = useCallback((action: ContextMenuAction) => {
    void dispatchContextMenuAction(action).catch(() => {
      // 主窗口不可用时忽略，菜单项本身随后会关闭弹窗
    });
  }, []);

  const handleClose = useCallback(() => {
    void closeContextMenuWindow();
  }, []);

  const handleGetPetRect = useCallback(() => null, []);

  if (!menuState || !menuState.open) {
    return <main className="menu-window-stage" onContextMenu={(e) => e.preventDefault()} />;
  }

  const { snapshot } = menuState;
  const stageStyle = {
    "--accent": snapshot.theme.accent,
    "--accent-hover": snapshot.theme.accentHover,
    "--accent-soft": snapshot.theme.accentSoft,
    "--accent-border": snapshot.theme.accentBorder,
  } as CSSProperties;

  return (
    <main
      className="menu-window-stage"
      style={stageStyle}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <PetContextMenu
        open={menuState.open}
        standaloneWindow
        viewportWidth={viewport.width}
        viewportHeight={viewport.height}
        x={0}
        y={menuState.cursorY}
        panelSide={menuState.side}
        panelWidth={0}
        getPetRect={handleGetPetRect}
        currentPetId={snapshot.currentPetId}
        alwaysOnTop={snapshot.alwaysOnTop}
        passthroughLocked={snapshot.passthroughLocked}
        lockPosition={snapshot.lockPosition}
        autoWalkEnabled={snapshot.autoWalkEnabled}
        llmEnabled={snapshot.llmEnabled}
        supportsPixelForm={snapshot.supportsPixelForm}
        pixelForm={snapshot.pixelForm}
        pixelFormPhase={snapshot.pixelFormPhase}
        pixelFlying={snapshot.pixelFlying}
        onTogglePixelForm={() => emitAction({ type: "togglePixelForm" })}
        onTogglePixelFlight={() => emitAction({ type: "togglePixelFlight" })}
        supportsFrostBell={snapshot.supportsFrostBell}
        frostRitualActive={snapshot.frostRitualActive}
        frostFocusActive={snapshot.frostFocusActive}
        frostFocusMinutes={snapshot.frostFocusMinutes}
        frostFocusRemainingText={snapshot.frostFocusRemainingText}
        onRingFrostBell={() => emitAction({ type: "ringFrostBell" })}
        onToggleFrostFocus={() => emitAction({ type: "toggleFrostFocus" })}
        countdownActive={snapshot.countdownActive}
        countdownRemainingText={snapshot.countdownRemainingText}
        countdownNote={snapshot.countdownNote}
        onStartCountdown={(minutes) => emitAction({ type: "startCountdown", minutes })}
        onCancelCountdown={() => emitAction({ type: "cancelCountdown" })}
        onOpenRemindersSettings={() => emitAction({ type: "openRemindersSettings" })}
        onSwitchPet={(petId) => emitAction({ type: "switchPet", petId })}
        onToggleAlwaysOnTop={() => emitAction({ type: "toggleAlwaysOnTop" })}
        onTogglePassthrough={() => emitAction({ type: "togglePassthrough" })}
        onToggleLockPosition={() => emitAction({ type: "toggleLockPosition" })}
        onToggleAutoWalk={() => emitAction({ type: "toggleAutoWalk" })}
        onResetPosition={() => emitAction({ type: "resetPosition" })}
        onOpenChat={() => emitAction({ type: "openChat" })}
        onOpenBubbleChat={() => emitAction({ type: "openBubbleChat" })}
        onOpenPetLibrary={() => emitAction({ type: "openPetLibrary" })}
        onOpenSettings={() => emitAction({ type: "openSettings" })}
        onHidePet={() => emitAction({ type: "hidePet" })}
        onExitApp={() => emitAction({ type: "exitApp" })}
        onClose={handleClose}
      />
    </main>
  );
}

export default MenuWindow;

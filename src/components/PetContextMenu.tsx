import { forwardRef, useCallback, useLayoutEffect, useRef, useState } from "react";
import { PET_LIST } from "../core/petRegistry";
import type { PetId } from "../core/types";

interface PetContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  currentPetId: PetId;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  lockPosition: boolean;
  autoWalkEnabled: boolean;
  onSwitchPet: (petId: PetId) => void;
  onToggleAlwaysOnTop: () => void;
  onTogglePassthrough: () => void;
  onToggleLockPosition: () => void;
  onToggleAutoWalk: () => void;
  onResetPosition: () => void;
  onOpenSettings: () => void;
  onHidePet: () => void;
  onExitApp: () => void;
  onLayoutAdjusted?: () => void;
  onClose: () => void;
}

const MENU_ESTIMATED_WIDTH = 166;
const MENU_ESTIMATED_HEIGHT = 336;
const VIEWPORT_PADDING = 8;

function clampMenuPosition(
  targetX: number,
  targetY: number,
  width: number,
  height: number
): { left: number; top: number } {
  const maxLeft = Math.max(VIEWPORT_PADDING, window.innerWidth - width - VIEWPORT_PADDING);
  const maxTop = Math.max(VIEWPORT_PADDING, window.innerHeight - height - VIEWPORT_PADDING);
  return {
    left: Math.min(Math.max(VIEWPORT_PADDING, targetX), maxLeft),
    top: Math.min(Math.max(VIEWPORT_PADDING, targetY), maxTop),
  };
}

/** 宠物右键控制菜单 */
export const PetContextMenu = forwardRef<HTMLDivElement, PetContextMenuProps>(
  function PetContextMenu(
    {
      open,
      x,
      y,
      currentPetId,
      alwaysOnTop,
      passthroughLocked,
      lockPosition,
      autoWalkEnabled,
      onSwitchPet,
      onToggleAlwaysOnTop,
      onTogglePassthrough,
      onToggleLockPosition,
      onToggleAutoWalk,
      onResetPosition,
      onOpenSettings,
      onHidePet,
      onExitApp,
      onLayoutAdjusted,
      onClose,
    },
    ref
  ) {
    const localMenuRef = useRef<HTMLDivElement | null>(null);
    const [measuredPos, setMeasuredPos] = useState<{
      x: number;
      y: number;
      left: number;
      top: number;
    } | null>(null);

    const setMenuRefs = useCallback(
      (node: HTMLDivElement | null) => {
        localMenuRef.current = node;
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      },
      [ref]
    );

    const estimatedPos = clampMenuPosition(x, y, MENU_ESTIMATED_WIDTH, MENU_ESTIMATED_HEIGHT);
    const displayPos =
      measuredPos && measuredPos.x === x && measuredPos.y === y
        ? { left: measuredPos.left, top: measuredPos.top }
        : estimatedPos;

    // 首帧使用粗略估值防闪烁，挂载后用真实 DOM 尺寸精确夹紧并通知热区同步
    useLayoutEffect(() => {
      if (!open) {
        return;
      }
      const node = localMenuRef.current;
      if (!node) {
        return;
      }
      const width = node.offsetWidth || MENU_ESTIMATED_WIDTH;
      const height = node.offsetHeight || MENU_ESTIMATED_HEIGHT;
      const next = clampMenuPosition(x, y, width, height);
      setMeasuredPos((prev) => {
        if (
          prev &&
          prev.x === x &&
          prev.y === y &&
          prev.left === next.left &&
          prev.top === next.top
        ) {
          return prev;
        }
        return { x, y, left: next.left, top: next.top };
      });
    }, [open, x, y]);

    useLayoutEffect(() => {
      if (!open) {
        return;
      }
      onLayoutAdjusted?.();
    }, [open, displayPos.left, displayPos.top, onLayoutAdjusted]);

    if (!open) {
      return null;
    }

    return (
      <div
        ref={setMenuRefs}
        className="context-menu"
        style={{ left: `${displayPos.left}px`, top: `${displayPos.top}px` }}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
        role="menu"
      >
        <div className="context-menu-section-label">切换角色</div>
        {PET_LIST.map((pet) => {
          const active = pet.id === currentPetId;
          return (
            <button
              key={pet.id}
              type="button"
              className={`context-menu-item ${active ? "is-active" : ""}`}
              onClick={() => {
                onSwitchPet(pet.id);
                onClose();
              }}
              role="menuitemradio"
              aria-checked={active}
            >
              <span>{pet.name}</span>
              <span className="context-menu-badge">{active ? "当前" : ""}</span>
            </button>
          );
        })}

        <div className="context-menu-divider" />

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onToggleAlwaysOnTop();
            onClose();
          }}
          role="menuitemcheckbox"
          aria-checked={alwaysOnTop}
        >
          <span>窗口置顶</span>
          <span className="context-menu-badge">{alwaysOnTop ? "开" : "关"}</span>
        </button>

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onTogglePassthrough();
            onClose();
          }}
          role="menuitemcheckbox"
          aria-checked={passthroughLocked}
        >
          <span>锁定穿透</span>
          <span className="context-menu-badge">{passthroughLocked ? "开" : "关"}</span>
        </button>

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onToggleLockPosition();
            onClose();
          }}
          role="menuitemcheckbox"
          aria-checked={lockPosition}
        >
          <span>锁定位置</span>
          <span className="context-menu-badge">{lockPosition ? "开" : "关"}</span>
        </button>

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onToggleAutoWalk();
            onClose();
          }}
          role="menuitemcheckbox"
          aria-checked={autoWalkEnabled}
        >
          <span>自主漫步</span>
          <span className="context-menu-badge">{autoWalkEnabled ? "开" : "关"}</span>
        </button>

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onResetPosition();
            onClose();
          }}
          role="menuitem"
        >
          <span>重置位置</span>
          <span className="context-menu-badge">右下角</span>
        </button>

        <div className="context-menu-divider" />

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onOpenSettings();
            onClose();
          }}
          role="menuitem"
        >
          <span>设置</span>
          <span className="context-menu-badge">···</span>
        </button>

        <button
          type="button"
          className="context-menu-item"
          onClick={() => {
            onHidePet();
            onClose();
          }}
          role="menuitem"
        >
          <span>隐藏到托盘</span>
        </button>

        <div className="context-menu-divider" />

        <button
          type="button"
          className="context-menu-item is-danger"
          onClick={() => {
            onExitApp();
            onClose();
          }}
          role="menuitem"
        >
          <span>退出程序</span>
        </button>
      </div>
    );
  }
);

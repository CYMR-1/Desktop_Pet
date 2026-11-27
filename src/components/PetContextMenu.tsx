import { forwardRef } from "react";
import { PET_LIST } from "../core/petRegistry";
import type { PetId } from "../core/types";

interface PetContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  currentPetId: PetId;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  onSwitchPet: (petId: PetId) => void;
  onToggleAlwaysOnTop: () => void;
  onTogglePassthrough: () => void;
  onResetPosition: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

const MENU_ESTIMATED_WIDTH = 166;
const MENU_ESTIMATED_HEIGHT = 248;
const VIEWPORT_PADDING = 8;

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
      onSwitchPet,
      onToggleAlwaysOnTop,
      onTogglePassthrough,
      onResetPosition,
      onOpenSettings,
      onClose,
    },
    ref
  ) {
    if (!open) {
      return null;
    }

    // 约束菜单在当前无边框窗口可视范围内展开，避免被边缘裁切
    const maxLeft = Math.max(
      VIEWPORT_PADDING,
      window.innerWidth - MENU_ESTIMATED_WIDTH - VIEWPORT_PADDING
    );
    const maxTop = Math.max(
      VIEWPORT_PADDING,
      window.innerHeight - MENU_ESTIMATED_HEIGHT - VIEWPORT_PADDING
    );
    const left = Math.min(Math.max(VIEWPORT_PADDING, x), maxLeft);
    const top = Math.min(Math.max(VIEWPORT_PADDING, y), maxTop);

    return (
      <div
        ref={ref}
        className="context-menu"
        style={{ left: `${left}px`, top: `${top}px` }}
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
      </div>
    );
  }
);

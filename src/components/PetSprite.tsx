import { forwardRef } from "react";
import { getPetAsset } from "../core/petRegistry";
import type { PetProfile, PetState } from "../core/types";

interface PetSpriteProps {
  profile: PetProfile;
  state: PetState;
  flipped?: boolean;
  lockedPosition?: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  onKeyboardActivate?: () => void;
}

/** 宠物渲染组件：仅负责根据状态展示对应资源与 CSS 动效 */
export const PetSprite = forwardRef<HTMLDivElement, PetSpriteProps>(
  function PetSprite(
    {
      profile,
      state,
      flipped = false,
      lockedPosition = false,
      onPointerDown,
      onContextMenu,
      onKeyboardActivate,
    },
    ref
  ) {
    const asset = getPetAsset(profile, state);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onKeyboardActivate?.();
      }
    };

    return (
      <div
        ref={ref}
        className={`pet-hit-area pet-state-${state} ${
          lockedPosition ? "is-position-locked" : ""
        }`}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
        onKeyDown={handleKeyDown}
        role="button"
        tabIndex={0}
        aria-label={`${profile.name}桌面宠物`}
      >
        <img
          className={`pet-image ${flipped ? "is-flipped" : ""}`}
          src={asset.src}
          alt={asset.alt}
          draggable={false}
        />
      </div>
    );
  }
);

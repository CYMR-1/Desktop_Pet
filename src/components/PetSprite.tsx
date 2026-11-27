import { forwardRef } from "react";
import { getPetAsset } from "../core/petRegistry";
import type { PetProfile, PetState } from "../core/types";

interface PetSpriteProps {
  profile: PetProfile;
  state: PetState;
  facingLeft?: boolean;
  lockedPosition?: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
}

/** 宠物渲染组件：仅负责根据状态展示对应资源与 CSS 动效 */
export const PetSprite = forwardRef<HTMLDivElement, PetSpriteProps>(
  function PetSprite(
    {
      profile,
      state,
      facingLeft = false,
      lockedPosition = false,
      onPointerDown,
      onContextMenu,
    },
    ref
  ) {
    const asset = getPetAsset(profile, state);

    return (
      <div
        ref={ref}
        className={`pet-hit-area pet-state-${state} ${
          lockedPosition ? "is-position-locked" : ""
        }`}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
        role="button"
        tabIndex={0}
        aria-label={`${profile.name}桌面宠物`}
      >
        <img
          className={`pet-image ${facingLeft ? "is-flipped" : ""}`}
          src={asset.src}
          alt={asset.alt}
          draggable={false}
        />
      </div>
    );
  }
);

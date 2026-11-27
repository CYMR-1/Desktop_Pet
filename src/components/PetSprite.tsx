import { forwardRef, type ReactNode } from "react";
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

/** 透明图片渲染器（当前默认实现，支持 PNG 与 GIF 动图） */
function renderImagePet(profile: PetProfile, state: PetState, flipped: boolean): ReactNode {
  const asset = getPetAsset(profile, state);
  return (
    <img
      className={`pet-image ${flipped ? "is-flipped" : ""}`}
      src={asset.src}
      alt={asset.alt}
      draggable={false}
    />
  );
}

/** 按角色声明的 renderer 分发对应渲染实现 */
function renderPetVisual(profile: PetProfile, state: PetState, flipped: boolean): ReactNode {
  switch (profile.renderer) {
    case "spritesheet":
      // 预留序列帧精灵图渲染接入点（后续可在此接入 Canvas / CSS steps 帧动画播放器）
      return renderImagePet(profile, state, flipped);
    case "live2d":
      // 预留 Live2D 模型渲染接入点（后续可在此挂载 WebGL / Live2D Cubism 视图组件）
      return renderImagePet(profile, state, flipped);
    case "image":
    default:
      return renderImagePet(profile, state, flipped);
  }
}

/** 宠物渲染组件：仅负责根据状态与渲染器类型展示对应视觉内容与交互载体 */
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
        {renderPetVisual(profile, state, flipped)}
      </div>
    );
  }
);

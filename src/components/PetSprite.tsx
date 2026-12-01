import { forwardRef, type ReactNode } from "react";
import { getPetRenderAsset } from "../core/petRegistry";
import type { PetAssetConfig, PetDockPhase, PetProfile, PetState } from "../core/types";

interface PetSpriteProps {
  profile: PetProfile;
  state: PetState;
  /** 贴边停靠当前阶段：决定停靠状态该取哪一段素材 */
  dockPhase?: PetDockPhase;
  flipped?: boolean;
  lockedPosition?: boolean;
  /** 贴边停靠时靠住的一侧，用于播放对应方向的倚靠动画 */
  dockEdge?: "left" | "right" | null;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  onKeyboardActivate?: () => void;
}

/** 透明图片 / 视频渲染器（WebP 静态图、动态 WebP 与 WebM 视频共用一个入口） */
function renderImagePet(asset: PetAssetConfig, flipped: boolean): ReactNode {
  const flippedClass = flipped ? "is-flipped" : "";

  // 约定（AGENTS.md）：超大循环动画使用带 alpha 通道的 WebM（VP9 + yuva420p）时，
  // 走 <video> 播放；其余静态图与动态 WebP 仍由 <img> 承担，浏览器原生逐帧播放。
  if (asset.src.toLowerCase().endsWith(".webm")) {
    return (
      <video
        key={asset.src}
        className={`pet-video ${flippedClass}`}
        crossOrigin="anonymous"
        src={asset.src}
        aria-label={asset.alt}
        autoPlay
        loop
        muted
        playsInline
        disablePictureInPicture
      />
    );
  }

  return (
    <img
      // 必须声明 CORS 方式加载：`petasset` 是独立源，缺少该属性时贴图会污染画布，
      // 导致 `getImageData` 抛错、alpha 轮廓永远采样失败（命中与撞边随之失效）。
      // 属性必须写在 `src` 之前，浏览器才会按 CORS 模式发起请求。
      crossOrigin="anonymous"
      className={`pet-image ${flippedClass}`}
      src={asset.src}
      alt={asset.alt}
      draggable={false}
    />
  );
}

/** 按角色声明的 renderer 分发对应渲染实现 */
function renderPetVisual(asset: PetAssetConfig, profile: PetProfile, flipped: boolean): ReactNode {
  switch (profile.renderer) {
    case "spritesheet":
      // 预留序列帧精灵图渲染接入点（后续可在此接入 Canvas / CSS steps 帧动画播放器）
      return renderImagePet(asset, flipped);
    case "live2d":
      // 预留 Live2D 模型渲染接入点（后续可在此挂载 WebGL / Live2D Cubism 视图组件）
      return renderImagePet(asset, flipped);
    case "image":
    default:
      return renderImagePet(asset, flipped);
  }
}

/** 心形图标（内联 SVG：跟随主题色渲染，避免 emoji 字体把颜色固定成红色） */
function HeartGlyph() {
  return (
    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
    </svg>
  );
}

/**
 * 摸头反馈的装饰层
 * 不引入新贴图：以少量上浮爱心强化「被摸头」的即时反馈，颜色自动跟随角色主题色
 */
function renderHeadPatEffects() {
  return (
    <div className="pet-pat-effects" aria-hidden="true">
      <span className="pet-pat-heart pet-pat-heart-a">
        <HeartGlyph />
      </span>
      <span className="pet-pat-heart pet-pat-heart-b">
        <HeartGlyph />
      </span>
      <span className="pet-pat-heart pet-pat-heart-c">
        <HeartGlyph />
      </span>
    </div>
  );
}

/** 宠物渲染组件：仅负责根据状态与渲染器类型展示对应视觉内容与交互载体 */
export const PetSprite = forwardRef<HTMLDivElement, PetSpriteProps>(
  function PetSprite(
    {
      profile,
      state,
      dockPhase = "stay",
      flipped = false,
      lockedPosition = false,
      dockEdge = null,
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

    // 停靠状态按阶段取素材（出现 / 常驻 / 眨眼 / 消失），其余状态按状态取；
    // 阶段类名供样式区分「常驻的轻微起伏」与三段一次性过渡素材。
    const asset = getPetRenderAsset(profile, state, dockPhase);
    const dockClass =
      state === "dock"
        ? `pet-dock-phase-${dockPhase} ${dockEdge ? `pet-dock-${dockEdge}` : ""}`
        : "";

    return (
      <div
        ref={ref}
        className={`pet-hit-area pet-state-${state} ${dockClass} ${
          lockedPosition ? "is-position-locked" : ""
        }`}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
        onKeyDown={handleKeyDown}
        role="button"
        tabIndex={0}
        aria-label={`${profile.name}桌面宠物`}
      >
        {renderPetVisual(asset, profile, flipped)}
        {state === "pat" && renderHeadPatEffects()}
      </div>
    );
  }
);

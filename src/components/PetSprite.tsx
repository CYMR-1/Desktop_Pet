import { forwardRef, useMemo, type CSSProperties, type ReactNode } from "react";
import { getPetAsset, getPixelDisplayReference, resolveRenderAsset } from "../core/petRegistry";
import {
  PET_MEDIA_AREA,
  isNaturalMediaBox,
  resolvePixelMediaBox,
} from "../core/pixelFormLayout";
import type {
  PetAssetConfig,
  PetDockPhase,
  PetForm,
  PetFormPhase,
  PetPixelDisplay,
  PetProfile,
  PetState,
} from "../core/types";

interface PetSpriteProps {
  profile: PetProfile;
  state: PetState;
  /** 当前形态：与动作状态配合决定渲染像素还是人形素材 */
  form?: PetForm;
  /** 贴边停靠当前阶段：决定停靠状态该取哪一段素材 */
  dockPhase?: PetDockPhase;
  /** 形态切换过渡阶段：非 `none` 时优先播放过渡片段 */
  formPhase?: PetFormPhase;
  flipped?: boolean;
  lockedPosition?: boolean;
  /** 贴边停靠时靠住的一侧，用于播放对应方向的倚靠动画 */
  dockEdge?: "left" | "right" | null;
  /** 绯雪专属「铃音祈福」：是否显示霜雪绯樱光效 */
  frostAuraActive?: boolean;
  /** 绯雪专属「铃音祈福」：凝霜守望倒计时是否进行中 */
  frostFocusActive?: boolean;
  /** 绯雪专属「铃音祈福」：倒计时胶囊文本（如 24:59） */
  frostFocusCountdownText?: string | null;
  /** 通用单一活跃桌面倒计时状态与文本（与凝霜守望互斥共用底部胶囊位） */
  customCountdownActive?: boolean;
  customCountdownText?: string | null;
  /** 本机放歌律动是否激活（仅待机且非过渡态展示音符氛围层） */
  musicRhythmActive?: boolean;
  /** 单次播放片段自然播完后回调，由状态机推进下一步 */
  onSingleShotEnd?: () => void;
  /** 视频 / 图片加载或解码失败，由状态机兜底回到安全形态 */
  onMediaError?: () => void;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  onKeyboardActivate?: () => void;
}

/**
 * 像素形态素材的显示盒换算成内联样式
 *
 * 用布局尺寸（width/height + relative 偏移）而不是 transform 缩放：
 * 命中热区与碰撞边界都按贴图元素的**布局盒**换算 alpha 轮廓，
 * transform 不会改变布局盒，会让轮廓与实际像素错位。
 * `--pet-scale` 由舞台注入，这里只给出未缩放的基准值，交给 calc 统一缩放。
 */
function buildMediaStyle(
  display: PetPixelDisplay | undefined,
  profile: PetProfile,
  flipped: boolean
): { style: CSSProperties; calibrated: boolean } {
  const reference = getPixelDisplayReference(profile);
  if (!display || !reference) {
    return { style: {}, calibrated: false };
  }
  const box = resolvePixelMediaBox(display, reference, PET_MEDIA_AREA, flipped);
  if (isNaturalMediaBox(box, display.canvas)) {
    return { style: {}, calibrated: false };
  }
  // 元素默认由 flex 居中，这里换算成相对居中位置的偏移
  const naturalLeft = (PET_MEDIA_AREA.width - box.width) / 2;
  const naturalTop = (PET_MEDIA_AREA.height - box.height) / 2;
  const offsetX = box.left - naturalLeft;
  const offsetY = box.top - naturalTop;
  const style = {
    "--pet-media-width": `calc(${box.width.toFixed(2)}px * var(--pet-scale, 1))`,
    "--pet-media-height": `calc(${box.height.toFixed(2)}px * var(--pet-scale, 1))`,
    "--pet-media-dx": `calc(${offsetX.toFixed(2)}px * var(--pet-scale, 1))`,
    "--pet-media-dy": `calc(${offsetY.toFixed(2)}px * var(--pet-scale, 1))`,
  } as CSSProperties;
  return { style, calibrated: true };
}

/** 透明图片 / 视频渲染器（WebP 静态图、动态 WebP 与 WebM 视频共用一个入口） */
function renderImagePet(
  asset: PetAssetConfig,
  profile: PetProfile,
  flipped: boolean,
  callbacks: { onSingleShotEnd?: () => void; onMediaError?: () => void; poster?: string }
): ReactNode {
  const flippedClass = flipped ? "is-flipped" : "";
  const { style: mediaStyle, calibrated: hasCalibration } = buildMediaStyle(
    asset.display,
    profile,
    flipped
  );

  // 约定（AGENTS.md）：超大循环动画与形态过渡片段使用带 alpha 通道的 WebM
  // （VP9 + yuva420p），走 <video> 播放；其余静态图与动态 WebP 仍由 <img> 承担。
  if (asset.src.toLowerCase().endsWith(".webm")) {
    return (
      <video
        key={asset.src}
        className={`pet-video ${flippedClass} ${hasCalibration ? "is-calibrated" : ""}`}
        crossOrigin="anonymous"
        style={mediaStyle}
        src={asset.src}
        poster={callbacks.poster}
        aria-label={asset.alt}
        autoPlay
        // 单次播放片段停在末帧，由 ended 事件推进状态。
        loop={!asset.singleShot}
        muted
        playsInline
        disablePictureInPicture
        onEnded={asset.singleShot ? callbacks.onSingleShotEnd : undefined}
        onError={asset.singleShot ? callbacks.onMediaError : undefined}
      />
    );
  }

  return (
    <img
      // 必须声明 CORS 方式加载：`petasset` 是独立源，缺少该属性时贴图会污染画布，
      // 导致 `getImageData` 抛错、alpha 轮廓永远采样失败（命中与撞边随之失效）。
      // 属性必须写在 `src` 之前，浏览器才会按 CORS 模式发起请求。
      crossOrigin="anonymous"
      className={`pet-image ${flippedClass} ${hasCalibration ? "is-calibrated" : ""}`}
      style={mediaStyle}
      src={asset.src}
      alt={asset.alt}
      draggable={false}
      onError={callbacks.onMediaError}
    />
  );
}

/** 按角色声明的 renderer 分发对应渲染实现 */
function renderPetVisual(
  asset: PetAssetConfig,
  profile: PetProfile,
  flipped: boolean,
  callbacks: { onSingleShotEnd?: () => void; onMediaError?: () => void; poster?: string }
): ReactNode {
  switch (profile.renderer) {
    case "spritesheet":
      // 预留序列帧精灵图渲染接入点（后续可在此接入 Canvas / CSS steps 帧动画播放器）
      return renderImagePet(asset, profile, flipped, callbacks);
    case "live2d":
      // 预留 Live2D 模型渲染接入点（后续可在此挂载 WebGL / Live2D Cubism 视图组件）
      return renderImagePet(asset, profile, flipped, callbacks);
    case "image":
    default:
      return renderImagePet(asset, profile, flipped, callbacks);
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

/**
 * 绯雪专属「铃音祈福」凝霜绯樱装饰层
 * 纯 `pointer-events: none` 视觉氛围层，不影响角色 `<img>` 布局盒与命中轮廓
 */
function renderFrostBellEffects(isRitual: boolean) {
  return (
    <div
      className={`pet-frost-effects ${isRitual ? "is-ritual" : ""}`}
      aria-hidden="true"
    >
      <span className="pet-frost-halo" />
      <span className="pet-frost-particle is-crystal p1">
        <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
          <path d="M8 1v14M1 8h14M3.2 3.2l9.6 9.6M12.8 3.2L3.2 12.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </span>
      <span className="pet-frost-particle is-petal p2">
        <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
          <path d="M8 2c2.5 2.4 4.2 5.2 4.2 8.1A4.2 4.2 0 0 1 8 14.3a4.2 4.2 0 0 1-4.2-4.2C3.8 7.2 5.5 4.4 8 2Z" fill="currentColor" />
        </svg>
      </span>
      <span className="pet-frost-particle is-crystal p3">
        <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
          <path d="M8 1.5l1.8 4.7 4.7 1.8-4.7 1.8L8 14.5l-1.8-4.7L1.5 8l4.7-1.8L8 1.5Z" fill="currentColor" />
        </svg>
      </span>
      <span className="pet-frost-particle is-petal p4">
        <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
          <path d="M8 2c2.5 2.4 4.2 5.2 4.2 8.1A4.2 4.2 0 0 1 8 14.3a4.2 4.2 0 0 1-4.2-4.2C3.8 7.2 5.5 4.4 8 2Z" fill="currentColor" />
        </svg>
      </span>
      <span className="pet-frost-particle is-crystal p5">
        <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
          <path d="M8 1.5l1.8 4.7 4.7 1.8-4.7 1.8L8 14.5l-1.8-4.7L1.5 8l4.7-1.8L8 1.5Z" fill="currentColor" />
        </svg>
      </span>
    </div>
  );
}

/**
 * 放歌律动的漂浮音符装饰层
 * 纯 `pointer-events: none` 覆盖层，绝不改动贴图尺寸或 `measureLayoutBox` 布局盒
 */
function renderMusicNotesEffects() {
  return (
    <div className="pet-music-effects" aria-hidden="true">
      <span className="pet-music-note n1">
        <svg viewBox="0 0 20 20" focusable="false" aria-hidden="true">
          <path
            d="M14.5 3v9.2a2.7 2.7 0 1 1-1.6-2.46V5.7L8 7.05v6.95a2.7 2.7 0 1 1-1.6-2.46V5.5l8.1-2.5Z"
            fill="currentColor"
          />
        </svg>
      </span>
      <span className="pet-music-note n2">
        <svg viewBox="0 0 20 20" focusable="false" aria-hidden="true">
          <path
            d="M12.5 3.5v9a2.8 2.8 0 1 1-1.6-2.53V5.4l4.1 1.1v1.85l-2.5-.68Z"
            fill="currentColor"
          />
        </svg>
      </span>
      <span className="pet-music-note n3">
        <svg viewBox="0 0 20 20" focusable="false" aria-hidden="true">
          <path
            d="M14.5 3v9.2a2.7 2.7 0 1 1-1.6-2.46V5.7L8 7.05v6.95a2.7 2.7 0 1 1-1.6-2.46V5.5l8.1-2.5Z"
            fill="currentColor"
          />
        </svg>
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
      form = "human",
      dockPhase = "stay",
      formPhase = "none",
      flipped = false,
      lockedPosition = false,
      dockEdge = null,
      frostAuraActive = false,
      frostFocusActive = false,
      frostFocusCountdownText = null,
      customCountdownActive = false,
      customCountdownText = null,
      musicRhythmActive = false,
      onSingleShotEnd,
      onMediaError,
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

    // 形态过渡优先，其次像素形态保底、停靠阶段、最后按状态取素材；
    // 阶段类名供样式区分「常驻的轻微起伏」与一次性过渡素材。
    const asset = resolveRenderAsset(profile, state, dockPhase, formPhase, form);
    const dockClass =
      state === "dock"
        ? `pet-dock-phase-${dockPhase} ${dockEdge ? `pet-dock-${dockEdge}` : ""}`
        : "";
    const { appear, blink, vanish } = profile.dockSegments;
    const segmentedDock = state === "dock" && Boolean(appear || blink || vanish);
    const poster =
      formPhase === "none" && asset.singleShot
        ? form === "pixel"
          ? (profile.assets.pixelIdle?.src ?? getPetAsset(profile, "idle").src)
          : getPetAsset(profile, "idle").src
        : undefined;
    const mediaCallbacks = useMemo(
      () => ({ onSingleShotEnd, onMediaError, poster }),
      [onSingleShotEnd, onMediaError, poster]
    );
    const showMusicRhythm = musicRhythmActive && state === "idle";

    return (
      <div
        ref={ref}
        className={`pet-hit-area pet-form-${form} pet-state-${state} ${dockClass} ${segmentedDock ? "pet-dock-segmented" : ""} ${
          lockedPosition ? "is-position-locked" : ""
        } ${showMusicRhythm ? "is-music-rhythm" : ""}`}
        onPointerDown={onPointerDown}
        onMouseDown={(event) => {
          // 阻止 Windows WebView2 中键点击弹出自动滚动圆标
          if (event.button === 1) {
            event.preventDefault();
          }
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
          }
        }}
        onContextMenu={onContextMenu}
        onKeyDown={handleKeyDown}
        role="button"
        tabIndex={0}
        aria-label={`${profile.name}桌面宠物`}
      >
        {renderPetVisual(asset, profile, flipped, mediaCallbacks)}
        {frostAuraActive && renderFrostBellEffects(state === "bell")}
        {showMusicRhythm && renderMusicNotesEffects()}
        {frostFocusActive && frostFocusCountdownText ? (
          <div className="pet-frost-focus-pill" aria-hidden="true">
            <span className="pet-frost-focus-dot" />
            <span>{frostFocusCountdownText}</span>
          </div>
        ) : (
          customCountdownActive &&
          customCountdownText && (
            <div className="pet-frost-focus-pill is-reminder" aria-hidden="true">
              <span className="pet-frost-focus-dot" />
              <span>{customCountdownText}</span>
            </div>
          )
        )}
        {state === "pat" && renderHeadPatEffects()}
      </div>
    );
  }
);

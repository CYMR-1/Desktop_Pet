/**
 * 像素形态素材的显示布局（纯函数）
 *
 * 背景：像素待机素材是 768×880、角色本体约 315×330；像素飞行素材是 1024×1024、
 * 角色本体约 504×544。两者都按 `object-fit: contain` 铺进同一个媒体区域时，
 * 屏幕上看到的本体大小差 30% 以上，起飞 / 落地瞬间会明显「变大」或「变小」。
 *
 * 这里不解码素材，只做纯几何换算：
 * 1. 以**像素待机**（形态过渡片段的结束姿态）为基准，得到屏幕上统一的本体高度；
 * 2. 其它素材按「本体可见高度一致」反推它在媒体区域内的显示盒尺寸；
 * 3. 再按颈部锚点平移，让两者的颈部落到同一个屏幕点上。
 *
 * 布局盒（而不是 transform）必须承担缩放与位移：命中热区与碰撞边界都是按
 * 贴图元素的**布局盒**换算 alpha 轮廓的，用 transform 缩放会让轮廓与实际像素错位。
 */
import type { PetPixelDisplay } from "./types";

/**
 * 宠物媒体区域（逻辑像素）
 *
 * 与 `src/styles/global.css` 中 `.pet-hit-area` 的 `186px × 196px` 保持一致，
 * 缩放系数由 CSS 变量 `--pet-scale` 统一承担，这里只算未缩放的基准值。
 */
export const PET_MEDIA_AREA = { width: 186, height: 196 } as const;

/** 媒体区域内的显示盒（未缩放的 CSS 像素） */
export interface PetMediaBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 按 contain 规则把画布等比放进媒体区域，并居中 */
export function containBox(
  canvas: readonly [number, number],
  area: { width: number; height: number } = PET_MEDIA_AREA
): PetMediaBox {
  const [canvasWidth, canvasHeight] = canvas;
  if (canvasWidth <= 0 || canvasHeight <= 0) {
    return { left: 0, top: 0, width: area.width, height: area.height };
  }
  const scale = Math.min(area.width / canvasWidth, area.height / canvasHeight);
  const width = canvasWidth * scale;
  const height = canvasHeight * scale;
  return {
    left: (area.width - width) / 2,
    top: (area.height - height) / 2,
    width,
    height,
  };
}

/** 屏幕上可见的「角色本体高度」（像素）：基准素材自然铺满媒体区域后的本体高度 */
export function referenceBodyHeightPx(
  reference: PetPixelDisplay,
  area: { width: number; height: number } = PET_MEDIA_AREA
): number {
  return containBox(reference.canvas, area).height * reference.bodyHeight;
}

/**
 * 计算某个像素形态素材的显示盒
 *
 * 返回 `null` 表示不需要标定（直接按 contain 自然铺满即可）——基准素材本身就走这条路，
 * 这样过渡片段的结束姿态与像素待机的自然布局天然一致，不会引入任何额外偏移。
 *
 * @param display   目标素材的显示标定
 * @param reference 基准素材（像素待机）的显示标定
 * @param area      媒体区域基准尺寸
 * @param flipped   是否水平镜像展示（左向飞行时将显示盒沿媒体区域对称翻转，避免起降跳位）
 */
export function resolvePixelMediaBox(
  display: PetPixelDisplay,
  reference: PetPixelDisplay,
  area: { width: number; height: number } = PET_MEDIA_AREA,
  flipped = false
): PetMediaBox {
  const natural = containBox(display.canvas, area);
  const targetBodyPx = referenceBodyHeightPx(reference, area);
  const nativeBodyPx = natural.height * display.bodyHeight;
  if (nativeBodyPx <= 0 || targetBodyPx <= 0) {
    return natural;
  }

  const scale = targetBodyPx / nativeBodyPx;
  const width = natural.width * scale;
  const height = natural.height * scale;

  // 基准素材的颈部在媒体区域内的落点
  const referenceBox = containBox(reference.canvas, area);
  const neckX = referenceBox.left + reference.neck[0] * referenceBox.width;
  const neckY = referenceBox.top + reference.neck[1] * referenceBox.height;
  const rawLeft = neckX - display.neck[0] * width;

  return {
    left: flipped ? area.width - (rawLeft + width) : rawLeft,
    top: neckY - display.neck[1] * height,
    width,
    height,
  };
}

/** 判断显示盒是否与自然 contain 结果一致（容差 0.5px），一致时无需注入内联样式 */
export function isNaturalMediaBox(
  box: PetMediaBox,
  canvas: readonly [number, number],
  area: { width: number; height: number } = PET_MEDIA_AREA
): boolean {
  const natural = containBox(canvas, area);
  return (
    Math.abs(box.left - natural.left) < 0.5 &&
    Math.abs(box.top - natural.top) < 0.5 &&
    Math.abs(box.width - natural.width) < 0.5 &&
    Math.abs(box.height - natural.height) < 0.5
  );
}

/** 素材声明的本体包围盒（归一化）换算为媒体盒内的像素矩形 */
export function resolveBodyBoxPx(
  bodyBox: readonly [number, number, number, number],
  canvas: readonly [number, number],
  mediaBox: PetMediaBox
): { left: number; top: number; width: number; height: number } {
  const [canvasWidth, canvasHeight] = canvas;
  const scaleX = canvasWidth > 0 ? mediaBox.width / canvasWidth : 0;
  const scaleY = canvasHeight > 0 ? mediaBox.height / canvasHeight : 0;
  const left = mediaBox.left + bodyBox[0] * canvasWidth * scaleX;
  const top = mediaBox.top + bodyBox[1] * canvasHeight * scaleY;
  const right = mediaBox.left + bodyBox[2] * canvasWidth * scaleX;
  const bottom = mediaBox.top + bodyBox[3] * canvasHeight * scaleY;
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}
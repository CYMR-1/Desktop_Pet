import { maskContentRect, type PetAlphaMask, type PetMaskBox, type PetMaskRect } from "./petHitMask";
import { resolveBodyBoxPx } from "./pixelFormLayout";
import type { ChatMessage, InteractiveRect, PetAssetConfig } from "./types";

/**
 * 悬浮层布局盒与上报矩形换算
 *
 * 从 `App.tsx` 抽出的纯函数：命中热区、角色轮廓与窗口夹紧都基于同一套「布局盒」，
 * 集中放在这里可以保证「热区用什么坐标、夹紧用什么坐标」不会再各算一套。
 */

/** 交互热区在轮廓外扩的像素数（给点击留一点容差，同时避免整窗拦截） */
const HIT_AREA_PADDING_PX = 2;

/**
 * 读取元素在视口中的**布局**矩形（不含 transform / 动画 / 视线位移）
 *
 * `getBoundingClientRect()` 会把状态动画（呼吸缩放、开心弹跳、生气抖动、贴边起伏）、
 * 视线跟随位移与镜像翻转全部算进去，同一条贴图在不同帧会量到不同的位置和尺寸。
 * 这种抖动一旦被当成「角色姿态变了」上报给后端，就会反复触发窗口夹紧，
 * 把角色一点点推走——所以命中、轮廓与内容并集统一改用 offset 累加的布局盒。
 */
export function measureLayoutBox(element: HTMLElement | null): PetMaskBox | null {
  if (!element) {
    return null;
  }
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (width <= 0 || height <= 0) {
    return null;
  }
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = element;
  while (node) {
    left += node.offsetLeft;
    top += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent) {
      // offsetLeft/Top 相对 offsetParent 的 padding 边，补上它的边框宽度
      left += parent.clientLeft;
      top += parent.clientTop;
    }
    node = parent;
  }
  return { left, top, width, height };
}

/**
 * 解析当前素材的「角色本体」可视矩形（窗口内逻辑像素）
 *
 * 默认按 alpha 轮廓包围盒；素材声明了 `bodyBox`（像素飞行）时改按声明的本体盒，
 * 这样工作区夹紧、撞边与落位都不会被四周零散的尾迹粒子带偏。
 */
export function resolveAssetVisualBounds(
  asset: PetAssetConfig | null,
  mask: PetAlphaMask,
  imageBox: PetMaskBox,
  flipped: boolean
): PetMaskRect {
  const display = asset?.display;
  const bodyBox = asset?.bodyBox;
  if (display && bodyBox) {
    const box = resolveBodyBoxPx(bodyBox, display.canvas, imageBox);
    if (box.width > 0 && box.height > 0) {
      // 镜像显示时围绕贴图盒中心水平翻转
      const left = flipped ? imageBox.left * 2 + imageBox.width - (box.left + box.width) : box.left;
      return { x: left, y: box.top, width: box.width, height: box.height };
    }
  }
  return maskContentRect(mask, imageBox, flipped);
}

/** 由布局盒生成上报给后端的矩形（保留热区外扩，取整避免亚像素抖动引起的重复上报） */
export function layoutBoxToInteractiveRect(box: PetMaskBox | null): InteractiveRect | null {
  if (!box) {
    return null;
  }
  return {
    x: Math.max(0, Math.round(box.left - HIT_AREA_PADDING_PX)),
    y: Math.max(0, Math.round(box.top - HIT_AREA_PADDING_PX)),
    width: Math.round(box.width + HIT_AREA_PADDING_PX * 2),
    height: Math.round(box.height + HIT_AREA_PADDING_PX * 2),
  };
}

/** 合并多个矩形为最小包围矩形（用于窗口夹紧的可见内容并集） */
export function unionRects(rects: InteractiveRect[]): InteractiveRect | null {
  if (rects.length === 0) {
    return null;
  }
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 抽取最后一条用户消息与其后的首条助手回复，用于桌面气泡的回复预览 */
export function extractLatestTurnPreview(history: ChatMessage[]): {
  lastUserText: string;
  replyText: string;
} {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].role === "user") {
      const nextAssistant = history
        .slice(i + 1)
        .reverse()
        .find((item) => item.role === "assistant");
      return {
        lastUserText: history[i].content,
        replyText: nextAssistant?.content ?? "",
      };
    }
  }
  return { lastUserText: "", replyText: "" };
}
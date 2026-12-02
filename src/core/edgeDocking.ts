import type { EdgeBehavior } from "./types";

/** 边缘接近检测阈值（逻辑像素，后端按当前显示器 DPI 换算） */
export const EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX = 36;
/** 退出贴边后再次通过待机/停步/归位自动触发停靠的冷却时间（毫秒） */
export const EDGE_DOCK_COOLDOWN_MS = 20_000;
/** 待机边缘停靠检查的最小随机间隔（毫秒） */
export const IDLE_EDGE_CHECK_MIN_MS = 12_000;
/** 待机边缘停靠检查的最大随机间隔（毫秒） */
export const IDLE_EDGE_CHECK_MAX_MS = 22_000;

/** 允许尝试触发贴边停靠的行为来源 */
export type EdgeDockTrigger = "walkHit" | "walkStop" | "dragDrop" | "idle" | "formReturn";

const EDGE_DOCK_PROBABILITIES: Record<EdgeBehavior, Record<EdgeDockTrigger, number>> = {
  bounce: {
    walkHit: 0,
    dragDrop: 0,
    walkStop: 0,
    formReturn: 0,
    idle: 0,
  },
  dock: {
    walkHit: 1,
    dragDrop: 0.75,
    walkStop: 0.45,
    formReturn: 0.45,
    idle: 0.45,
  },
  random: {
    walkHit: 0.5,
    dragDrop: 0.5,
    walkStop: 0.3,
    formReturn: 0.3,
    idle: 0.3,
  },
};

/**
 * 查询指定边缘行为与触发入口对应的贴边停靠触发概率
 */
export function getEdgeDockProbability(
  behavior: EdgeBehavior,
  trigger: EdgeDockTrigger
): number {
  return EDGE_DOCK_PROBABILITIES[behavior]?.[trigger] ?? 0;
}

/**
 * 判断本次触发是否应当进入贴边停靠
 *
 * 概率 >= 1 时直接返回 true，<= 0 时直接返回 false（不消费随机数）。
 */
export function shouldTriggerEdgeDock(
  behavior: EdgeBehavior,
  trigger: EdgeDockTrigger,
  rng: () => number = Math.random
): boolean {
  const probability = getEdgeDockProbability(behavior, trigger);
  if (probability >= 1) {
    return true;
  }
  if (probability <= 0) {
    return false;
  }
  return rng() < probability;
}

/**
 * 判断本次边缘停靠尝试是否已满足冷却要求
 *
 * 漫步撞边（`walkHit`）与拖拽落位（`dragDrop`）属于显式到达边缘事件，跳过冷却直接允许；
 * 其余入口需距离上次离开停靠达到 `EDGE_DOCK_COOLDOWN_MS`，同时防御系统时钟回拨导致的负数差值。
 */
export function isEdgeDockCooldownElapsed(
  lastDockExitAt: number,
  now: number,
  trigger: EdgeDockTrigger
): boolean {
  if (trigger === "walkHit" || trigger === "dragDrop") {
    return true;
  }
  if (!Number.isFinite(lastDockExitAt) || lastDockExitAt <= 0) {
    return true;
  }
  if (!Number.isFinite(now)) {
    return false;
  }
  const elapsed = now - lastDockExitAt;
  if (elapsed < 0) {
    return false;
  }
  return elapsed >= EDGE_DOCK_COOLDOWN_MS;
}

/**
 * 根据贴边所在工作区边缘解析离开边缘时的朝内方向（左侧朝右 +1，右侧朝左 -1）
 */
export function resolveDockInwardDirection(side: "left" | "right"): -1 | 1 {
  return side === "left" ? 1 : -1;
}

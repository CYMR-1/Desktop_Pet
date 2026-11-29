/**
 * 空闲主动搭话的纯逻辑：判定是否该说话、气泡停留时长
 *
 * 抽成纯函数便于单元测试，并集中处理非有限值等脏数据（避免 NaN 让计时判断恒真）。
 */

/** 检查周期：真正的空闲阈值由用户配置的 `proactiveChatSeconds` 决定 */
export const PROACTIVE_CHECK_INTERVAL_MS = 5_000;

/** 主动搭话气泡的最小停留时长（毫秒） */
export const MIN_PROACTIVE_MESSAGE_DURATION_MS = 5_000;

/** 自定义主动搭话间隔的合法分钟范围（与 Rust 端 3600 秒上限对齐） */
export const PROACTIVE_MIN_MINUTES = 1;
export const PROACTIVE_MAX_MINUTES = 60;
/** 自定义输入留空或非法时的兜底分钟数 */
export const DEFAULT_PROACTIVE_MINUTES = 10;

/** 将任意输入的分钟数规整到合法区间；非法值回退到兜底值 */
export function clampProactiveMinutes(
  value: number,
  fallback: number = DEFAULT_PROACTIVE_MINUTES
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  return Math.min(PROACTIVE_MAX_MINUTES, Math.max(PROACTIVE_MIN_MINUTES, rounded));
}

/** 一次主动搭话判定所需的上下文 */
export interface ProactiveSpeechContext {
  /** 当前时间戳（毫秒） */
  now: number;
  /** 最近一次用户操作时间戳（毫秒） */
  lastInteractionAt: number;
  /** 空闲阈值（秒），0 表示关闭 */
  intervalSeconds: number;
  /** 主窗口是否隐藏 */
  hidden: boolean;
  /** 是否正在拖拽宠物 */
  dragging: boolean;
  /** 右键菜单是否打开 */
  menuOpen: boolean;
  /** 气泡聊天是否展开 */
  chatOpen: boolean;
}

/**
 * 是否应当主动搭话
 *
 * 任一会打断用户的场景（拖拽 / 菜单 / 气泡聊天 / 窗口隐藏）都直接跳过，
 * 并且对非有限数值做防御：NaN 阈值会让 `now - last >= NaN` 恒为 false，
 * 若漏掉这层校验会出现「每 5 秒提醒一次」的失控。
 */
export function shouldSpeakProactively(context: ProactiveSpeechContext): boolean {
  const { now, lastInteractionAt, intervalSeconds } = context;
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    return false;
  }
  if (!Number.isFinite(now) || !Number.isFinite(lastInteractionAt)) {
    return false;
  }
  if (context.hidden || context.dragging || context.menuOpen || context.chatOpen) {
    return false;
  }
  return now - lastInteractionAt >= intervalSeconds * 1000;
}

/** 计算主动搭话气泡的停留时长：不少于 5 秒，避免长句一闪而过 */
export function proactiveMessageDurationMs(bubbleDurationSeconds: number): number {
  const base = Number.isFinite(bubbleDurationSeconds) ? bubbleDurationSeconds * 1000 : 0;
  return Math.max(base, MIN_PROACTIVE_MESSAGE_DURATION_MS);
}
/**
 * 宠物点击手势的纯逻辑：单击 / 双击 / 狂点的滚动判定
 *
 * 抽成纯函数便于单元测试，也避免点击判定规则散落在事件处理器里。
 */

/** 连续点击的滚动状态 */
export interface PetClickSequence {
  /** 上一次点击的时间戳（0 表示尚未点击） */
  lastClickAt: number;
  /** 当前连续快速点击序列中的点击次数 */
  rapidCount: number;
}

/** 一次点击的判定结果 */
export type PetClickKind = "single" | "double" | "burst";

/** 初始（未点击）状态 */
export const INITIAL_PET_CLICK_SEQUENCE: PetClickSequence = {
  lastClickAt: 0,
  rapidCount: 0,
};

export interface PetClickResolution {
  /** 供下一次点击继续使用的滚动状态 */
  sequence: PetClickSequence;
  kind: PetClickKind;
}

/**
 * 解析一次点击
 *
 * - 与上一次点击间隔不超过 `doubleClickWindowMs` 时视为连续点击，计数累加；
 * - 连续序列中的第 2 次判定为双击（由调用方延迟结算，避免与狂点冲突）；
 * - 第 3 次及以后判定为狂点，交回状态机的「生气」反馈，不再触发双击。
 */
export function resolvePetClick(
  previous: PetClickSequence,
  now: number,
  doubleClickWindowMs: number
): PetClickResolution {
  const windowMs =
    Number.isFinite(doubleClickWindowMs) && doubleClickWindowMs > 0 ? doubleClickWindowMs : 0;
  const delta = now - previous.lastClickAt;
  const rapid = previous.lastClickAt > 0 && delta >= 0 && delta <= windowMs;
  const rapidCount = rapid ? previous.rapidCount + 1 : 1;

  let kind: PetClickKind = "single";
  if (rapid && rapidCount === 2) {
    kind = "double";
  } else if (rapidCount >= 3) {
    kind = "burst";
  }

  return { sequence: { lastClickAt: now, rapidCount }, kind };
}

/** 双击结算前的复核：只有仍停留在「恰好两次」时才打开气泡聊天 */
export function isDoubleClickConfirmed(sequence: PetClickSequence): boolean {
  return sequence.rapidCount === 2;
}

/**
 * 判断一次指针按下是否命中「手动切换像素形态」快捷手势
 *
 * 使用鼠标中键（`button === 1`）或 `Alt + 左键`（`button === 0 && altKey`），
 * 完全避开左键单击 / 双击呼出聊天气泡 / 长按摸头 / 拖拽与右键菜单。
 */
export function isPixelFormToggleGesture(input: { button: number; altKey: boolean }): boolean {
  return input.button === 1 || (input.button === 0 && input.altKey);
}
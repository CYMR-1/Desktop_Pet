import type { WalkSpeed } from "./types";

/**
 * 主窗口的时序与手势参数
 *
 * 从 `App.tsx` 集中到这里的都是「行为节奏」类常量：它们决定拖拽、双击、长按、
 * 漫步速度、飞行节拍与各类保护窗口的时长。
 *
 * 集中存放的原因：这些数值既被定时器使用、也被回调与样式逻辑读取，散落在组件顶部时
 * 很难判断「某个 180ms 到底属于拖拽还是双击」。**注意**：真正属于用户可配置的项目
 * （打盹秒数、气泡停留、主动搭话间隔、像素形态会话时长）不在这里，它们来自设置，
 * 由状态机与 hook 读取，切勿在此再抄一份默认值。
 */

/** 拖拽判定阈值（像素）：超过即认为用户在拖拽而不是点击 */
export const DRAG_THRESHOLD_PX = 5;
/** 拖拽落位后的结算防抖（毫秒） */
export const DRAG_SETTLE_DEBOUNCE_MS = 180;
/** 自主漫步落点记忆的最小间隔，避免每次漫步结束都原子写一次配置 */
export const WALK_POSITION_PERSIST_INTERVAL_MS = 30_000;
/** 停靠贴边时等待停靠贴图轮廓就绪的最大帧数（约 0.5 秒，覆盖首帧延迟，不做固定延时） */
export const DOCK_ALIGN_MAX_ATTEMPTS = 30;
/** 双击结算宽限期：期间出现第三、四次点击说明在狂点，取消打开气泡聊天 */
export const DOUBLE_CLICK_SETTLE_MS = 220;
/** 长按摸头的按住时长 */
export const LONG_PRESS_DURATION_MS = 500;
/** 系统双击时限的兜底值与合法区间（系统默认约 500ms，允许用户在系统中调高） */
export const DEFAULT_DOUBLE_CLICK_MS = 500;
export const MIN_DOUBLE_CLICK_MS = 300;
export const MAX_DOUBLE_CLICK_MS = 900;
/** 气泡聊天刚打开后的点击保护窗口：避免双击后的连点立刻把聊天关掉 */
export const CHAT_OPEN_GUARD_MS = 300;

/** 三档漫步速度对应的单步位移与节拍 */
export const WALK_STEP_CONFIG: Record<WalkSpeed, { stepPx: number; intervalMs: number }> = {
  slow: { stepPx: 1.4, intervalMs: 70 },
  normal: { stepPx: 2.4, intervalMs: 60 },
  fast: { stepPx: 3.8, intervalMs: 55 },
};

/**
 * 临时人工测试开关
 *
 * 打开时右键菜单会多出「切换为像素形态 / 恢复人形 / 开始飞行 / 停止飞行」四项，
 * 便于人工验收；宠物自身的随机形态切换与自主飞行**不依赖**这个开关。
 * 人工测试完成后把它改成 `false`（或直接删除这几项菜单）即可。
 */
export const TEMP_PIXEL_MANUAL_CONTROLS = true;
/** 像素形态飞行的控制节拍（毫秒）：约 25Hz，给 Rust 单步位移留出 IPC 余量 */
export const FLIGHT_TICK_MS = 40;
/** 单次自主飞行会话时长（毫秒）：到点自行降落回像素待机 */
export const FLIGHT_SESSION_MIN_MS = 15_000;
export const FLIGHT_SESSION_MAX_MS = 32_000;
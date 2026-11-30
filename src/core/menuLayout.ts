/**
 * 右键菜单定位的纯几何逻辑
 *
 * 为了不再让菜单盖住角色，后端会在角色旁边为菜单腾出一块专属面板
 * （`pet:context-menu` 命令返回 `side` / `panelWidth`）：
 * - 面板在右侧：菜单贴窗口右侧放置，左侧全部留给角色；
 * - 面板在左侧：菜单贴窗口左侧放置，右侧全部留给角色；
 * - 面板宽度为 0（屏幕两侧空间都不足）：退回按光标位置显示，并夹紧在视口内。
 *
 * 抽成纯函数便于单元测试（`menuLayout.test.ts`），也避免定位规则散落在组件里。
 */

/** 菜单与视口边缘之间的最小间距（逻辑像素） */
export const MENU_VIEWPORT_PADDING = 8;

/** 菜单面板展开侧 */
export type MenuPanelSide = "left" | "right" | "none";

/** 定位输入 */
export interface MenuPositionInput {
  /** 触发菜单的光标横坐标（窗口内逻辑像素） */
  cursorX: number;
  /** 触发菜单的光标纵坐标（窗口内逻辑像素） */
  cursorY: number;
  /** 菜单自身宽度 */
  width: number;
  /** 菜单自身高度 */
  height: number;
  /** 窗口可视宽度 */
  viewportWidth: number;
  /** 窗口可视高度 */
  viewportHeight: number;
  /** 后端为菜单展开的面板侧 */
  panelSide: MenuPanelSide;
  /** 面板横向净空（逻辑像素，0 表示未展开） */
  panelWidth: number;
}

/** 把数值夹紧到 `[min, max]`；`max < min` 时以 `min` 为准 */
function clampRange(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** 按光标位置定位并夹紧在视口内（旧行为，面板未展开时使用） */
export function clampMenuPosition(
  targetX: number,
  targetY: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number
): { left: number; top: number } {
  return {
    left: clampRange(
      targetX,
      MENU_VIEWPORT_PADDING,
      viewportWidth - width - MENU_VIEWPORT_PADDING
    ),
    top: clampRange(
      targetY,
      MENU_VIEWPORT_PADDING,
      viewportHeight - height - MENU_VIEWPORT_PADDING
    ),
  };
}

/** 仅夹紧垂直方向（水平方向由菜单面板侧决定） */
export function clampMenuTop(
  targetY: number,
  height: number,
  viewportHeight: number
): number {
  return clampRange(
    targetY,
    MENU_VIEWPORT_PADDING,
    viewportHeight - height - MENU_VIEWPORT_PADDING
  );
}

/**
 * 解析菜单最终位置
 *
 * 面板展开时菜单落在角色之外的那一侧，因此菜单矩形与角色区域不会有水平重叠。
 */
export function resolveMenuPosition(input: MenuPositionInput): {
  left: number;
  top: number;
} {
  const { cursorX, cursorY, width, height, viewportWidth, viewportHeight } = input;
  const top = clampMenuTop(cursorY, height, viewportHeight);

  if (input.panelWidth > 0 && input.panelSide === "right") {
    return {
      left: Math.max(
        MENU_VIEWPORT_PADDING,
        viewportWidth - width - MENU_VIEWPORT_PADDING
      ),
      top,
    };
  }
  if (input.panelWidth > 0 && input.panelSide === "left") {
    return { left: MENU_VIEWPORT_PADDING, top };
  }
  return clampMenuPosition(
    cursorX,
    cursorY,
    width,
    height,
    viewportWidth,
    viewportHeight
  );
}
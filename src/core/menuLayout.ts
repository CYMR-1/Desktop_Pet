/**
 * 右键菜单定位的纯几何逻辑
 *
 * 为了不遮挡角色，后端会在角色旁边为菜单腾出一块专属净空
 * （`set_context_menu_open` 返回 `side` / `panelWidth`）：
 * - 菜单**紧贴角色轮廓**摆放（间隔 `MENU_PET_GAP`），既不留大空隙也不重叠；
 * - 面板在右侧时菜单放在角色右侧净空内，在左侧时放在角色左侧净空内；
 * - 面板宽度为 0（屏幕两侧空间都不足）：退回按光标位置显示，并夹紧在视口内。
 *
 * 抽成纯函数便于单元测试（`menuLayout.test.ts`），也避免定位规则散落在组件里。
 */

/** 菜单与视口边缘之间的最小间距（逻辑像素） */
export const MENU_VIEWPORT_PADDING = 8;

/** 菜单与角色轮廓之间的间距（逻辑像素）：紧挨但不重叠 */
export const MENU_PET_GAP = 6;

/** 独立菜单窗口四周预留的透明阴影边距（逻辑像素） */
export const MENU_WINDOW_SHADOW_PADDING = 12;

/** 收起菜单后等待视口缩回常态宽度的像素容差（逻辑像素，吸收 DPI 舍入误差） */
export const MENU_VIEWPORT_SETTLE_TOLERANCE_PX = 2;

/** 菜单面板展开侧 */
export type MenuPanelSide = "left" | "right" | "none";

/** 右键菜单打开期间，全局 pointerdown 是否应触发关闭的输入 */
export interface MenuPointerDismissInput {
  /** 鼠标按键编号（0=左键，1=中键，2=右键） */
  button: number;
  /** 菜单 DOM 是否已经挂载 */
  hasMenuElement: boolean;
  /** 点击目标是否位于菜单容器内部 */
  isTargetInsideMenu: boolean;
  /** 点击目标是否位于宠物热区容器内部 */
  isTargetInsidePet: boolean;
  /** 在宠物热区内时，光标是否命中宠物非透明本体 */
  isPointOnPetBody: boolean;
}

/** 舞台容器当前已应用的菜单让位状态 */
export interface MenuStagePanelState {
  side: MenuPanelSide;
  nominalWidth: number;
}

/** 未展开菜单面板时的舞台让位空状态 */
export const EMPTY_MENU_STAGE_PANEL: MenuStagePanelState = {
  side: "none",
  nominalWidth: 0,
};

/** 角色在窗口内的可见区域（逻辑像素） */
export interface MenuAnchorRect {
  left: number;
  width: number;
}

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
  /** 角色可见区域；为 null 时退化为贴边定位 */
  petRect: MenuAnchorRect | null;
}

/** 把数值夹紧到 `[min, max]`；`max < min` 时以 `min` 为准 */
function clampRange(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** 仅夹紧垂直方向（水平方向由菜单面板侧与角色位置决定） */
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
    top: clampMenuTop(targetY, height, viewportHeight),
  };
}

/**
 * 解析菜单最终位置
 *
 * 面板展开且有角色轮廓时，菜单贴着角色轮廓摆放到对应侧的净空里，
 * 因此既不会覆盖角色，也不会离角色很远。
 */
export function resolveMenuPosition(input: MenuPositionInput): {
  left: number;
  top: number;
} {
  const { cursorX, cursorY, width, height, viewportWidth, viewportHeight } = input;
  const top = clampMenuTop(cursorY, height, viewportHeight);
  const maxLeft = viewportWidth - width - MENU_VIEWPORT_PADDING;

  if (input.panelWidth > 0 && input.panelSide !== "none") {
    const petLeft = input.petRect?.left ?? null;
    const petRight =
      input.petRect != null ? input.petRect.left + input.petRect.width : null;

    if (input.panelSide === "right") {
      // 贴角色右边缘摆放；角色轮廓未知时退回窗口右侧
      const desired = petRight != null ? petRight + MENU_PET_GAP : maxLeft;
      return { left: clampRange(desired, MENU_VIEWPORT_PADDING, maxLeft), top };
    }

    // 贴角色左边缘摆放；角色轮廓未知时退回窗口左侧
    const desired =
      petLeft != null ? petLeft - MENU_PET_GAP - width : MENU_VIEWPORT_PADDING;
    return { left: clampRange(desired, MENU_VIEWPORT_PADDING, maxLeft), top };
  }

  return clampMenuPosition(cursorX, cursorY, width, height, viewportWidth, viewportHeight);
}

/** 独立菜单弹窗内的卡片定位输入 */
export interface StandaloneMenuPositionInput {
  cursorY: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  panelSide: MenuPanelSide;
}

/**
 * 解析独立右键菜单弹窗内的卡片坐标
 *
 * - `panelSide === "left"` 时右对齐（`viewportWidth - width - 12`），使主菜单（176px）与
 *   切换角色子视图（192px）的右缘始终紧贴角色左轮廓（间隔 6px）而不跳位；
 * - 其余情况左对齐到 `12px`；
 * - 纵坐标夹紧在 `[12, viewportHeight - height - 12]` 内防止越界裁切。
 */
export function resolveStandaloneMenuPosition(
  input: StandaloneMenuPositionInput
): { left: number; top: number } {
  const pad = MENU_WINDOW_SHADOW_PADDING;
  const maxLeft = input.viewportWidth - input.width - pad;
  const left =
    input.panelSide === "left" ? clampRange(maxLeft, pad, maxLeft) : pad;
  const top = clampRange(
    input.cursorY,
    pad,
    input.viewportHeight - input.height - pad
  );
  return { left, top };
}

/**
 * 判定全局 pointerdown 是否应关闭已打开的右键菜单
 *
 * 菜单已展开时再次在宠物非透明本体上右键按下（`button === 2`），
 * 随后会在松手时触发 `contextmenu` 原位刷新菜单；若在 `pointerdown` 阶段先关窗缩窗，
 * 会导致窗口向右侧收窄再向左扩宽的双重横跳闪烁。
 */
export function shouldDismissMenuOnPointerDown(
  input: MenuPointerDismissInput
): boolean {
  if (!input.hasMenuElement || input.isTargetInsideMenu) {
    return false;
  }
  if (input.button === 2 && input.isTargetInsidePet && input.isPointOnPetBody) {
    return false;
  }
  return true;
}

/** 归一化舞台容器的菜单让位状态，非法宽度或 `none` 侧统一收敛为空状态 */
export function normalizeMenuStagePanel(
  side: MenuPanelSide,
  nominalWidth: number
): MenuStagePanelState {
  if (side === "none" || !Number.isFinite(nominalWidth) || nominalWidth <= 0) {
    return EMPTY_MENU_STAGE_PANEL;
  }
  return { side, nominalWidth };
}

/** 判断两次舞台菜单让位状态是否等效，避免重复重写内联样式 */
export function isSameMenuStagePanel(
  prev: MenuStagePanelState,
  next: MenuStagePanelState
): boolean {
  return (
    prev.side === next.side &&
    Math.abs(prev.nominalWidth - next.nominalWidth) < 0.01
  );
}

/**
 * 判断收起菜单后是否可以立即清空舞台让位内联样式
 *
 * Tauri 环境下 `setContextMenuOpen(false)` resolve 时 WebView2 的 `100vw`
 * 可能仍处于扩窗宽度（如 452px），需等视口真正缩回常态宽度后再移除内联 padding，
 * 避免清空瞬间角色因居中而多闪一帧横向位移。
 */
export function canClearMenuStageNow(
  panel: MenuStagePanelState,
  viewportWidth: number,
  isTauri: boolean
): boolean {
  if (panel.side === "none" || !isTauri || panel.nominalWidth <= 0) {
    return true;
  }
  return (
    Number.isFinite(viewportWidth) &&
    viewportWidth <= panel.nominalWidth + MENU_VIEWPORT_SETTLE_TOLERANCE_PX
  );
}

/** 判断后端发来的菜单关闭通知是否仍作用于当前菜单会话（丢弃过时 requestSeq 防止连续右键闪关） */
export function shouldApplyRemoteMenuClosed(
  closedRequestSeq: number | null | undefined,
  currentRequestSeq: number
): boolean {
  if (closedRequestSeq === null || closedRequestSeq === undefined) {
    return true;
  }
  return Number.isFinite(closedRequestSeq) && closedRequestSeq >= currentRequestSeq;
}
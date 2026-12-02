import { describe, expect, it } from "vitest";
import {
  MENU_PET_GAP,
  MENU_VIEWPORT_PADDING,
  clampMenuPosition,
  resolveMenuPosition,
  type MenuPositionInput,
} from "./menuLayout";

/**
 * 构造一组默认的定位输入
 * 例：角色区域 260 宽、右侧展开 208 面板，角色轮廓在 [37, 223]
 */
function makeInput(overrides: Partial<MenuPositionInput> = {}): MenuPositionInput {
  return {
    cursorX: 120,
    cursorY: 240,
    width: 176,
    height: 370,
    viewportWidth: 468,
    viewportHeight: 420,
    panelSide: "right",
    panelWidth: 208,
    petRect: { left: 37, width: 186 },
    ...overrides,
  };
}

describe("resolveMenuPosition", () => {
  it("面板在右侧时，菜单紧贴角色右边缘且不重叠", () => {
    const input = makeInput();
    const { left } = resolveMenuPosition(input);

    expect(left).toBe(37 + 186 + MENU_PET_GAP);
    // 既不重叠（≥ 角色右边缘），也不留大间隙（恰好隔一个 gap）
    expect(left).toBeGreaterThanOrEqual(37 + 186);
    expect(left - (37 + 186)).toBe(MENU_PET_GAP);
    // 仍在窗口内
    expect(left + input.width).toBeLessThanOrEqual(input.viewportWidth);
  });

  it("面板在左侧时，菜单紧贴角色左边缘", () => {
    // 面板在左侧时角色区域整体右移，轮廓位于 [208+37, 208+223]
    const input = makeInput({
      panelSide: "left",
      petRect: { left: 245, width: 186 },
    });
    const { left } = resolveMenuPosition(input);

    expect(left).toBe(245 - MENU_PET_GAP - 176);
    expect(left + 176).toBe(245 - MENU_PET_GAP);
    expect(left).toBeGreaterThanOrEqual(MENU_VIEWPORT_PADDING);
  });

  it("角色轮廓未知时退化为贴窗口对应侧", () => {
    const right = resolveMenuPosition(makeInput({ petRect: null }));
    expect(right.left).toBe(468 - 176 - MENU_VIEWPORT_PADDING);

    const leftSide = resolveMenuPosition(makeInput({ petRect: null, panelSide: "left" }));
    expect(leftSide.left).toBe(MENU_VIEWPORT_PADDING);
  });

  it("角色贴边导致放不下时夹回窗口内（宁可多留间隙也不溢出）", () => {
    // 角色右边缘已经贴到窗口右侧：菜单只能被夹到窗口内
    const input = makeInput({ petRect: { left: 274, width: 186 } });
    const { left } = resolveMenuPosition(input);
    expect(left).toBe(468 - 176 - MENU_VIEWPORT_PADDING);
    expect(left + 176).toBeLessThanOrEqual(input.viewportWidth);
  });

  it("没有可用面板时退回光标定位并夹紧在视口内", () => {
    const input = makeInput({ panelSide: "none", panelWidth: 0, cursorX: 2, cursorY: 5 });
    const { left, top } = resolveMenuPosition(input);

    expect(left).toBe(MENU_VIEWPORT_PADDING);
    expect(top).toBe(MENU_VIEWPORT_PADDING);

    // 光标在边距之内时保持光标位置，不做无意义位移
    expect(
      resolveMenuPosition(
        makeInput({ panelSide: "none", panelWidth: 0, cursorX: 10, cursorY: 20 })
      )
    ).toEqual({ left: 10, top: 20 });
  });

  it("垂直方向始终夹紧，菜单再高也不会溢出窗口", () => {
    const tall = resolveMenuPosition(makeInput({ height: 600, cursorY: 300 }));
    expect(tall.top).toBe(MENU_VIEWPORT_PADDING);

    const bottom = resolveMenuPosition(makeInput({ cursorY: 999 }));
    expect(bottom.top).toBe(
      makeInput().viewportHeight - makeInput().height - MENU_VIEWPORT_PADDING
    );
  });

  it("404px 常态视口下 384px 主菜单可无滚动完整容纳并安全夹紧", () => {
    // 窗口不因展开菜单而增高（恒定 404px）：无论右键点在宠物上沿还是下沿，
    // 主菜单（384px）都完整落在 [8, 396] 内且不溢出
    const base = makeInput({
      width: 176,
      height: 384,
      viewportWidth: 452,
      viewportHeight: 404,
      panelSide: "right",
      panelWidth: 192,
      petRect: { left: 37, width: 186 },
    });

    const clickTop = resolveMenuPosition({ ...base, cursorY: 0 });
    expect(clickTop.top).toBe(MENU_VIEWPORT_PADDING);
    expect(clickTop.top + base.height).toBeLessThanOrEqual(base.viewportHeight - MENU_VIEWPORT_PADDING);

    const clickPetBody = resolveMenuPosition({ ...base, cursorY: 260 });
    expect(clickPetBody.top).toBe(404 - 384 - MENU_VIEWPORT_PADDING);
    expect(clickPetBody.top + base.height).toBe(404 - MENU_VIEWPORT_PADDING);
    expect(clickPetBody.left).toBe(37 + 186 + MENU_PET_GAP);
  });
});

describe("clampMenuPosition", () => {
  it("把超出视口的目标坐标夹回边距之内", () => {
    expect(clampMenuPosition(-50, -50, 176, 370, 468, 420)).toEqual({
      left: MENU_VIEWPORT_PADDING,
      top: MENU_VIEWPORT_PADDING,
    });
    expect(clampMenuPosition(1000, 1000, 176, 370, 468, 420)).toEqual({
      left: 468 - 176 - MENU_VIEWPORT_PADDING,
      top: 420 - 370 - MENU_VIEWPORT_PADDING,
    });
  });
});
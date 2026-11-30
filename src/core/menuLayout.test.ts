import { describe, expect, it } from "vitest";
import {
  MENU_VIEWPORT_PADDING,
  clampMenuPosition,
  resolveMenuPosition,
  type MenuPositionInput,
} from "./menuLayout";

/** 构造一组默认的定位输入（角色 260 宽 + 右侧 208 面板） */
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
    ...overrides,
  };
}

describe("resolveMenuPosition", () => {
  it("面板在右侧时把菜单放进右侧净空，不与角色区域重叠", () => {
    const input = makeInput({ panelSide: "right", panelWidth: 208 });
    const { left } = resolveMenuPosition(input);

    // 菜单完全落在右侧面板内：[302, 468]
    expect(left).toBeGreaterThanOrEqual(input.viewportWidth - input.panelWidth);
    expect(left + input.width).toBeLessThanOrEqual(input.viewportWidth);
    // 角色区域宽度 = 视口宽度 - 面板宽度，菜单绝不进入该区域
    expect(left).toBeGreaterThanOrEqual(input.viewportWidth - input.panelWidth);
  });

  it("面板在左侧时把菜单放进左侧净空", () => {
    const input = makeInput({ panelSide: "left", panelWidth: 208 });
    const { left } = resolveMenuPosition(input);

    expect(left).toBe(MENU_VIEWPORT_PADDING);
    expect(left + input.width).toBeLessThanOrEqual(input.panelWidth);
  });

  it("没有可用面板时退回光标定位并夹紧在视口内", () => {
    const input = makeInput({ panelSide: "none", panelWidth: 0, cursorX: 2, cursorY: 5 });
    const { left, top } = resolveMenuPosition(input);

    // 光标贴到左上角时被夹回最小边距
    expect(left).toBe(MENU_VIEWPORT_PADDING);
    expect(top).toBe(MENU_VIEWPORT_PADDING);

    // 光标在边距之内时保持光标位置，不做无意义位移
    expect(
      resolveMenuPosition(
        makeInput({ panelSide: "none", panelWidth: 0, cursorX: 10, cursorY: 20 })
      )
    ).toEqual({ left: 10, top: 20 });

    // 光标靠近右下角时同样被夹回视口内
    const corner = resolveMenuPosition(
      makeInput({
        panelSide: "none",
        panelWidth: 0,
        cursorX: 460,
        cursorY: 415,
      })
    );
    expect(corner.left).toBe(input.viewportWidth - input.width - MENU_VIEWPORT_PADDING);
    expect(corner.top).toBe(input.viewportHeight - input.height - MENU_VIEWPORT_PADDING);
  });

  it("垂直方向始终夹紧，菜单再高也不会溢出窗口", () => {
    // 菜单比窗口还高：顶部仍贴住上边距，底部交由容器滚动
    const tall = resolveMenuPosition(makeInput({ height: 600, cursorY: 300 }));
    expect(tall.top).toBe(MENU_VIEWPORT_PADDING);

    const bottom = resolveMenuPosition(makeInput({ cursorY: 999 }));
    expect(bottom.top).toBe(
      makeInput().viewportHeight - makeInput().height - MENU_VIEWPORT_PADDING
    );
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
import { describe, expect, it } from "vitest";
import {
  EMPTY_MENU_STAGE_PANEL,
  MENU_PET_GAP,
  MENU_VIEWPORT_PADDING,
  MENU_VIEWPORT_SETTLE_TOLERANCE_PX,
  MENU_WINDOW_SHADOW_PADDING,
  canClearMenuStageNow,
  clampMenuPosition,
  isSameMenuStagePanel,
  normalizeMenuStagePanel,
  resolveMenuPosition,
  resolveStandaloneMenuPosition,
  shouldApplyRemoteMenuClosed,
  shouldDismissMenuOnPointerDown,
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

describe("shouldDismissMenuOnPointerDown 菜单关闭裁决", () => {
  it("右侧边缘菜单已展开时，再次在宠物非透明本体右键按下不触发关闭", () => {
    expect(
      shouldDismissMenuOnPointerDown({
        button: 2,
        hasMenuElement: true,
        isTargetInsideMenu: false,
        isTargetInsidePet: true,
        isPointOnPetBody: true,
      })
    ).toBe(false);
  });

  it("在宠物透明留白处右键按下时，立即关闭菜单", () => {
    expect(
      shouldDismissMenuOnPointerDown({
        button: 2,
        hasMenuElement: true,
        isTargetInsideMenu: false,
        isTargetInsidePet: true,
        isPointOnPetBody: false,
      })
    ).toBe(true);
  });

  it("左键或中键按在宠物本体上时关闭菜单", () => {
    expect(
      shouldDismissMenuOnPointerDown({
        button: 0,
        hasMenuElement: true,
        isTargetInsideMenu: false,
        isTargetInsidePet: true,
        isPointOnPetBody: true,
      })
    ).toBe(true);
    expect(
      shouldDismissMenuOnPointerDown({
        button: 1,
        hasMenuElement: true,
        isTargetInsideMenu: false,
        isTargetInsidePet: true,
        isPointOnPetBody: true,
      })
    ).toBe(true);
  });

  it("点在菜单内部或菜单尚未挂载时不关闭", () => {
    expect(
      shouldDismissMenuOnPointerDown({
        button: 0,
        hasMenuElement: true,
        isTargetInsideMenu: true,
        isTargetInsidePet: false,
        isPointOnPetBody: false,
      })
    ).toBe(false);
    expect(
      shouldDismissMenuOnPointerDown({
        button: 2,
        hasMenuElement: false,
        isTargetInsideMenu: false,
        isTargetInsidePet: false,
        isPointOnPetBody: false,
      })
    ).toBe(false);
  });

  it("点在菜单与宠物之外的气泡或空白区时关闭菜单", () => {
    expect(
      shouldDismissMenuOnPointerDown({
        button: 2,
        hasMenuElement: true,
        isTargetInsideMenu: false,
        isTargetInsidePet: false,
        isPointOnPetBody: false,
      })
    ).toBe(true);
  });
});

describe("舞台内边距幂等与视口收缩清理边界", () => {
  it("normalizeMenuStagePanel 与 isSameMenuStagePanel 保证连续同侧配置幂等", () => {
    const first = normalizeMenuStagePanel("left", 260);
    const repeat = normalizeMenuStagePanel("left", 260.004);
    expect(first).toEqual({ side: "left", nominalWidth: 260 });
    expect(isSameMenuStagePanel(first, repeat)).toBe(true);
    expect(isSameMenuStagePanel(first, normalizeMenuStagePanel("right", 260))).toBe(false);

    expect(normalizeMenuStagePanel("none", 260)).toBe(EMPTY_MENU_STAGE_PANEL);
    expect(normalizeMenuStagePanel("left", 0)).toBe(EMPTY_MENU_STAGE_PANEL);
    expect(normalizeMenuStagePanel("left", Number.NaN)).toBe(EMPTY_MENU_STAGE_PANEL);
  });

  it("canClearMenuStageNow 在 Tauri 视口尚未从 452px 缩回 260px 前拒绝过早清样式", () => {
    const leftPanel = normalizeMenuStagePanel("left", 260);

    // 后端刚 resolve、WebView2 仍停留在扩窗宽度 452px 时不可清空
    expect(canClearMenuStageNow(leftPanel, 452, true)).toBe(false);
    expect(canClearMenuStageNow(leftPanel, 263, true)).toBe(false);

    // 视口缩回常态宽度（含 2px DPI 舍入容差）后允许立即清空
    expect(
      canClearMenuStageNow(leftPanel, 260 + MENU_VIEWPORT_SETTLE_TOLERANCE_PX, true)
    ).toBe(true);
    expect(canClearMenuStageNow(leftPanel, 260, true)).toBe(true);

    // 浏览器预览模式或未展开态无需等待视口收缩
    expect(canClearMenuStageNow(leftPanel, 452, false)).toBe(true);
    expect(canClearMenuStageNow(EMPTY_MENU_STAGE_PANEL, 452, true)).toBe(true);
  });
});

describe("resolveStandaloneMenuPosition 独立菜单弹窗定位", () => {
  it("panelSide=left 时主视图(176px)与切换角色视图(192px)右缘始终恒定贴近角色", () => {
    const mainCard = resolveStandaloneMenuPosition({
      cursorY: 40,
      width: 176,
      height: 384,
      viewportWidth: 216,
      viewportHeight: 440,
      panelSide: "left",
    });
    expect(mainCard.left).toBe(216 - 176 - MENU_WINDOW_SHADOW_PADDING);
    expect(mainCard.left + 176).toBe(216 - MENU_WINDOW_SHADOW_PADDING);
    expect(mainCard.top).toBe(40);

    const pickerCard = resolveStandaloneMenuPosition({
      cursorY: 40,
      width: 192,
      height: 384,
      viewportWidth: 216,
      viewportHeight: 440,
      panelSide: "left",
    });
    expect(pickerCard.left).toBe(MENU_WINDOW_SHADOW_PADDING);
    expect(pickerCard.left + 192).toBe(216 - MENU_WINDOW_SHADOW_PADDING);
    // 切换视图时卡片右缘坐标严格保持一致，不会盖住或远离角色
    expect(pickerCard.left + 192).toBe(mainCard.left + 176);
  });

  it("panelSide=right/none 时左对齐 12px 阴影边距，纵向贴底安全夹紧", () => {
    const rightCard = resolveStandaloneMenuPosition({
      cursorY: 300,
      width: 176,
      height: 384,
      viewportWidth: 216,
      viewportHeight: 440,
      panelSide: "right",
    });
    expect(rightCard.left).toBe(MENU_WINDOW_SHADOW_PADDING);
    expect(rightCard.top).toBe(440 - 384 - MENU_WINDOW_SHADOW_PADDING);
    expect(rightCard.top + 384).toBe(440 - MENU_WINDOW_SHADOW_PADDING);

    const noneCard = resolveStandaloneMenuPosition({
      cursorY: 2,
      width: 176,
      height: 384,
      viewportWidth: 216,
      viewportHeight: 440,
      panelSide: "none",
    });
    expect(noneCard).toEqual({
      left: MENU_WINDOW_SHADOW_PADDING,
      top: MENU_WINDOW_SHADOW_PADDING,
    });
  });
});

describe("shouldApplyRemoteMenuClosed 远端菜单关闭过时序号过滤", () => {
  it("忽略早于当前请求序号的关闭通知，对强制关闭与当前序号放行", () => {
    expect(shouldApplyRemoteMenuClosed(1, 2)).toBe(false);
    expect(shouldApplyRemoteMenuClosed(2, 2)).toBe(true);
    expect(shouldApplyRemoteMenuClosed(3, 2)).toBe(true);
    expect(shouldApplyRemoteMenuClosed(null, 2)).toBe(true);
    expect(shouldApplyRemoteMenuClosed(undefined, 2)).toBe(true);
    expect(shouldApplyRemoteMenuClosed(Number.NaN, 2)).toBe(false);
  });
});
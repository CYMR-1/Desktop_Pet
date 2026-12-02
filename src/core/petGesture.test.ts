import { describe, expect, it } from "vitest";
import {
  INITIAL_PET_CLICK_SEQUENCE,
  isDoubleClickConfirmed,
  isPixelFormToggleGesture,
  resolvePetClick,
} from "./petGesture";

describe("resolvePetClick", () => {
  it("首次点击判定为单击", () => {
    const result = resolvePetClick(INITIAL_PET_CLICK_SEQUENCE, 1000, 500);
    expect(result.kind).toBe("single");
    expect(result.sequence).toEqual({ lastClickAt: 1000, rapidCount: 1 });
  });

  it("间隔在系统双击窗口内的第二次点击判定为双击", () => {
    const first = resolvePetClick(INITIAL_PET_CLICK_SEQUENCE, 1000, 500);
    const second = resolvePetClick(first.sequence, 1300, 500);
    expect(second.kind).toBe("double");
    expect(second.sequence.rapidCount).toBe(2);
  });

  it("间隔超过双击窗口时开启新的单击序列", () => {
    const first = resolvePetClick(INITIAL_PET_CLICK_SEQUENCE, 1000, 500);
    const second = resolvePetClick(first.sequence, 1600, 500);
    expect(second.kind).toBe("single");
    expect(second.sequence.rapidCount).toBe(1);
  });

  it("第三次快速点击判定为狂点，不会再次触发双击", () => {
    let sequence = INITIAL_PET_CLICK_SEQUENCE;
    sequence = resolvePetClick(sequence, 1000, 500).sequence;
    sequence = resolvePetClick(sequence, 1200, 500).sequence;
    const third = resolvePetClick(sequence, 1400, 500);
    expect(third.kind).toBe("burst");
    expect(third.sequence.rapidCount).toBe(3);
  });

  it("双击结算复核只接受恰好两次点击", () => {
    expect(isDoubleClickConfirmed({ lastClickAt: 0, rapidCount: 2 })).toBe(true);
    expect(isDoubleClickConfirmed({ lastClickAt: 0, rapidCount: 3 })).toBe(false);
    expect(isDoubleClickConfirmed(INITIAL_PET_CLICK_SEQUENCE)).toBe(false);
  });

  it("非法双击窗口退化为每次点击独立判定", () => {
    const first = resolvePetClick(INITIAL_PET_CLICK_SEQUENCE, 1000, Number.NaN);
    const second = resolvePetClick(first.sequence, 1010, Number.NaN);
    expect(second.kind).toBe("single");
  });

  it("时间戳回退时不误判为双击", () => {
    const first = resolvePetClick(INITIAL_PET_CLICK_SEQUENCE, 2000, 500);
    const second = resolvePetClick(first.sequence, 1500, 500);
    expect(second.kind).toBe("single");
  });
});

describe("isPixelFormToggleGesture", () => {
  it("鼠标中键或 Alt+左键命中像素形态手动切换手势", () => {
    expect(isPixelFormToggleGesture({ button: 1, altKey: false })).toBe(true);
    expect(isPixelFormToggleGesture({ button: 1, altKey: true })).toBe(true);
    expect(isPixelFormToggleGesture({ button: 0, altKey: true })).toBe(true);
  });

  it("普通左键、右键与其他修饰组合不误触", () => {
    expect(isPixelFormToggleGesture({ button: 0, altKey: false })).toBe(false);
    expect(isPixelFormToggleGesture({ button: 2, altKey: false })).toBe(false);
    expect(isPixelFormToggleGesture({ button: 2, altKey: true })).toBe(false);
  });
});
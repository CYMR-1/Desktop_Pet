import { describe, expect, it } from "vitest";
import {
  buildPetMaskRects,
  isPointInPetMask,
  isSameAlphaMask,
  maskContentRect,
  type PetAlphaMask,
  type PetMaskBox,
} from "./petHitMask";

const BOX: PetMaskBox = { left: 100, top: 200, width: 40, height: 20 };

function maskFromRows(rows: number[][], bounds: PetAlphaMask["bounds"]): PetAlphaMask {
  const cols = rows[0].length;
  return {
    cols,
    rows: rows.length,
    cells: Uint8Array.from(rows.flat()),
    bounds,
  };
}

describe("buildPetMaskRects", () => {
  it("把同一边界的两行合并为一个矩形", () => {
    const mask = maskFromRows(
      [
        [1, 1, 0, 0],
        [1, 1, 0, 0],
      ],
      { left: 0, top: 0, right: 0.5, bottom: 1 }
    );
    expect(buildPetMaskRects(mask, BOX)).toEqual([
      { x: 100, y: 200, width: 20, height: 20 },
    ]);
  });

  it("不相邻的轮廓片段拆分为多个矩形", () => {
    const mask = maskFromRows(
      [
        [1, 0, 1, 0],
        [0, 0, 1, 0],
      ],
      { left: 0, top: 0, right: 0.75, bottom: 1 }
    );
    const rects = buildPetMaskRects(mask, BOX);
    expect(rects).toHaveLength(2);
    expect(rects).toContainEqual({ x: 100, y: 200, width: 10, height: 10 });
    expect(rects).toContainEqual({ x: 120, y: 200, width: 10, height: 20 });
  });

  it("空轮廓或非法盒尺寸返回空数组", () => {
    const empty = maskFromRows(
      [
        [0, 0],
        [0, 0],
      ],
      { left: 0, top: 0, right: 0, bottom: 0 }
    );
    expect(buildPetMaskRects(empty, BOX)).toEqual([]);
    expect(buildPetMaskRects(empty, { ...BOX, width: 0 })).toEqual([]);
  });
});

describe("isPointInPetMask", () => {
  const mask = maskFromRows(
    [
      [1, 0, 1, 0],
      [0, 0, 1, 0],
    ],
    { left: 0.0, top: 0.0, right: 0.75, bottom: 1.0 }
  );

  it("命中不透明格", () => {
    expect(isPointInPetMask(mask, BOX, 105, 205)).toBe(true);
    expect(isPointInPetMask(mask, BOX, 125, 215)).toBe(true);
  });

  it("空白格与盒外坐标不命中", () => {
    expect(isPointInPetMask(mask, BOX, 115, 205)).toBe(false);
    expect(isPointInPetMask(mask, BOX, 130, 205)).toBe(false);
    expect(isPointInPetMask(mask, BOX, 99, 205)).toBe(false);
    expect(isPointInPetMask(mask, BOX, 105, 220)).toBe(false);
  });
});

describe("maskContentRect", () => {
  it("按归一化包围盒换算屏幕矩形", () => {
    const mask = maskFromRows(
      [
        [1, 1, 0, 0],
        [1, 1, 0, 0],
      ],
      { left: 0, top: 0, right: 0.5, bottom: 1 }
    );
    expect(maskContentRect(mask, BOX)).toEqual({
      x: 100,
      y: 200,
      width: 20,
      height: 20,
    });
  });
});

describe("镜像显示", () => {
  const mask = maskFromRows(
    [
      [1, 0, 0, 0],
      [1, 0, 0, 0],
    ],
    { left: 0, top: 0, right: 0.25, bottom: 1 }
  );

  it("命中矩形围绕图片盒中心水平镜像", () => {
    expect(buildPetMaskRects(mask, BOX, true)).toEqual([
      { x: 130, y: 200, width: 10, height: 20 },
    ]);
  });

  it("点判定按镜像后的列号取样", () => {
    expect(isPointInPetMask(mask, BOX, 105, 205, false)).toBe(true);
    expect(isPointInPetMask(mask, BOX, 105, 205, true)).toBe(false);
    expect(isPointInPetMask(mask, BOX, 135, 205, true)).toBe(true);
  });

  it("内容包围盒随镜像翻转", () => {
    expect(maskContentRect(mask, BOX, true)).toEqual({
      x: 130,
      y: 200,
      width: 10,
      height: 20,
    });
  });
});

describe("动态帧轮廓去重", () => {
  const frameA = maskFromRows(
    [
      [1, 1, 0, 0],
      [0, 1, 0, 0],
    ],
    { left: 0, top: 0, right: 0.5, bottom: 1 }
  );

  it("同一帧不重复上报", () => {
    expect(isSameAlphaMask(frameA, { ...frameA, cells: Uint8Array.from(frameA.cells) })).toBe(true);
  });

  it("逐帧边界变化必须被识别为不同帧", () => {
    // 步行动画相邻帧的左边界不同（实测原图在 27–68 像素间变化），必须重新上报
    const frameB = maskFromRows(
      [
        [0, 1, 1, 0],
        [0, 0, 1, 0],
      ],
      { left: 0.25, top: 0, right: 0.75, bottom: 1 }
    );
    expect(isSameAlphaMask(frameA, frameB)).toBe(false);
  });

  it("缺帧（null）不与任何帧相等，便于暂停依赖轮廓的动作", () => {
    expect(isSameAlphaMask(frameA, null)).toBe(false);
    expect(isSameAlphaMask(null, frameA)).toBe(false);
    expect(isSameAlphaMask(null, null)).toBe(false);
  });
});
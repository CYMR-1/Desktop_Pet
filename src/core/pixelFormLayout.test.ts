import { describe, expect, it } from "vitest";
import {
  PET_MEDIA_AREA,
  containBox,
  isNaturalMediaBox,
  referenceBodyHeightPx,
  resolveBodyBoxPx,
  resolvePixelMediaBox,
} from "./pixelFormLayout";
import type { PetPixelDisplay } from "./types";

/** 爱弥斯像素待机素材的实测标定（画布 768×880，本体 315×330） */
const IDLE_DISPLAY: PetPixelDisplay = {
  canvas: [768, 880],
  bodyHeight: 330 / 880,
  neck: [324 / 768, 410 / 880],
};

/** 爱弥斯像素飞行素材的实测标定（画布 1024×1024，本体中位 504×544，颈部取自图集） */
const FLY_DISPLAY: PetPixelDisplay = {
  canvas: [1024, 1024],
  bodyHeight: 544 / 1024,
  neck: [66 / 128, 68 / 128],
};

describe("containBox", () => {
  it("按 contain 比例居中铺进媒体区域", () => {
    const box = containBox([768, 880]);
    expect(box.height).toBeCloseTo(PET_MEDIA_AREA.height, 5);
    expect(box.width).toBeCloseTo((PET_MEDIA_AREA.height * 768) / 880, 5);
    expect(box.left).toBeCloseTo((PET_MEDIA_AREA.width - box.width) / 2, 5);
    expect(box.top).toBeCloseTo(0, 5);

    // 正方形画布：受较窄的宽度约束，纵向居中
    const square = containBox([1024, 1024]);
    expect(square.width).toBeCloseTo(PET_MEDIA_AREA.width, 5);
    expect(square.height).toBeCloseTo(PET_MEDIA_AREA.width, 5);
    expect(square.top).toBeCloseTo((PET_MEDIA_AREA.height - square.height) / 2, 5);
  });

  it("画布尺寸异常时退回整个媒体区域，不产生 NaN", () => {
    expect(containBox([0, 0])).toEqual({ left: 0, top: 0, width: 186, height: 196 });
  });
});

describe("resolvePixelMediaBox", () => {
  it("基准素材（像素待机）保持自然 contain 布局，过渡片段结束姿态不会跳位", () => {
    const box = resolvePixelMediaBox(IDLE_DISPLAY, IDLE_DISPLAY);
    expect(isNaturalMediaBox(box, IDLE_DISPLAY.canvas)).toBe(true);
  });

  it("飞行素材按本体可见尺寸缩小，并把颈部对齐到待机姿态的颈部位置", () => {
    const idleBox = resolvePixelMediaBox(IDLE_DISPLAY, IDLE_DISPLAY);
    const flyBox = resolvePixelMediaBox(FLY_DISPLAY, IDLE_DISPLAY);

    // 可见本体高度一致
    const idleBodyPx = idleBox.height * IDLE_DISPLAY.bodyHeight;
    const flyBodyPx = flyBox.height * FLY_DISPLAY.bodyHeight;
    expect(flyBodyPx).toBeCloseTo(idleBodyPx, 5);
    expect(referenceBodyHeightPx(IDLE_DISPLAY)).toBeCloseTo(idleBodyPx, 5);

    // 颈部落在同一个屏幕上
    const idleNeck = {
      x: idleBox.left + IDLE_DISPLAY.neck[0] * idleBox.width,
      y: idleBox.top + IDLE_DISPLAY.neck[1] * idleBox.height,
    };
    const flyNeck = {
      x: flyBox.left + FLY_DISPLAY.neck[0] * flyBox.width,
      y: flyBox.top + FLY_DISPLAY.neck[1] * flyBox.height,
    };
    expect(flyNeck.x).toBeCloseTo(idleNeck.x, 5);
    expect(flyNeck.y).toBeCloseTo(idleNeck.y, 5);

    // 飞行素材明显小于自然 contain 尺寸，且仍然完整落在媒体区域内
    const natural = containBox(FLY_DISPLAY.canvas);
    expect(flyBox.width).toBeLessThan(natural.width);
    expect(flyBox.left).toBeGreaterThanOrEqual(0);
    expect(flyBox.top).toBeGreaterThanOrEqual(0);
    expect(flyBox.left + flyBox.width).toBeLessThanOrEqual(PET_MEDIA_AREA.width + 0.001);
    expect(flyBox.top + flyBox.height).toBeLessThanOrEqual(PET_MEDIA_AREA.height + 0.001);
  });

  it("标定数据缺失（本体高度为 0）时退回自然布局", () => {
    const broken: PetPixelDisplay = { canvas: [1024, 1024], bodyHeight: 0, neck: [0.5, 0.5] };
    const box = resolvePixelMediaBox(broken, IDLE_DISPLAY);
    expect(isNaturalMediaBox(box, broken.canvas)).toBe(true);
  });

  it("水平镜像（朝左起飞/降落）时，飞行素材镜像后的颈部锚点仍与待机镜像精确重合", () => {
    const idleFlippedBox = resolvePixelMediaBox(IDLE_DISPLAY, IDLE_DISPLAY, PET_MEDIA_AREA, true);
    expect(isNaturalMediaBox(idleFlippedBox, IDLE_DISPLAY.canvas)).toBe(true);

    const flyFlippedBox = resolvePixelMediaBox(FLY_DISPLAY, IDLE_DISPLAY, PET_MEDIA_AREA, true);
    const idleFlippedNeckX =
      idleFlippedBox.left + (1 - IDLE_DISPLAY.neck[0]) * idleFlippedBox.width;
    const flyFlippedNeckX =
      flyFlippedBox.left + (1 - FLY_DISPLAY.neck[0]) * flyFlippedBox.width;

    expect(flyFlippedNeckX).toBeCloseTo(idleFlippedNeckX, 5);
    expect(flyFlippedBox.left).toBeGreaterThanOrEqual(0);
    expect(flyFlippedBox.left + flyFlippedBox.width).toBeLessThanOrEqual(
      PET_MEDIA_AREA.width + 0.001
    );
  });
});

describe("resolveBodyBoxPx", () => {
  it("把归一化本体包围盒换算到媒体盒内的像素矩形", () => {
    const media = { left: 10, top: 20, width: 100, height: 200 };
    const bodyBox = resolveBodyBoxPx([0.25, 0.5, 0.75, 0.75], [1000, 1000], media);
    expect(bodyBox.left).toBeCloseTo(10 + 25, 5);
    expect(bodyBox.top).toBeCloseTo(20 + 100, 5);
    expect(bodyBox.width).toBeCloseTo(50, 5);
    expect(bodyBox.height).toBeCloseTo(50, 5);
  });

  it("飞行素材本体盒明显小于完整画布（尾迹粒子被排除在碰撞之外）", () => {
    const flyBox = resolvePixelMediaBox(FLY_DISPLAY, IDLE_DISPLAY);
    const body = resolveBodyBoxPx(
      [248 / 1024, 192 / 1024, 768 / 1024, 784 / 1024],
      FLY_DISPLAY.canvas,
      flyBox
    );
    expect(body.width).toBeLessThan(flyBox.width);
    expect(body.height).toBeLessThan(flyBox.height);
    expect(body.width).toBeGreaterThan(0);
  });
});
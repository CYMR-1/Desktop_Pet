import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPetMaskRects,
  isPointInPetMask,
  isSameAlphaMask,
  maskContentRect,
  watchPetImageAlphaMask,
  watchPetVideoAlphaMask,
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

describe("watchPetImageAlphaMask / watchPetVideoAlphaMask 同步卸载防泄漏与节流", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function installCanvasEnv(alphaPattern: () => number = () => 255) {
    const createdCanvases: Array<{ width: number; height: number }> = [];
    const setTimeoutCallbacks: Array<{ id: number; fn: () => void }> = [];
    let nextTimerId = 1;
    const setTimeoutMock = vi.fn((fn: () => void) => {
      const id = nextTimerId++;
      setTimeoutCallbacks.push({ id, fn });
      return id;
    });
    const clearTimeoutMock = vi.fn((id: number) => {
      const index = setTimeoutCallbacks.findIndex((item) => item.id === id);
      if (index >= 0) {
        setTimeoutCallbacks.splice(index, 1);
      }
    });
    const rafMock = vi.fn(() => 999);

    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag !== "canvas") {
          throw new Error(`unexpected tag ${tag}`);
        }
        const canvas: {
          width: number;
          height: number;
          getContext: () => {
            canvas: typeof canvas;
            clearRect: () => void;
            drawImage: () => void;
            getImageData: (_x: number, _y: number, w: number, h: number) => { data: Uint8ClampedArray };
          };
        } = {
          width: 0,
          height: 0,
          getContext: () => ({
            canvas,
            clearRect: vi.fn(),
            drawImage: vi.fn(),
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              const data = new Uint8ClampedArray(w * h * 4);
              const alpha = alphaPattern();
              data[3] = alpha;
              return { data };
            },
          }),
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    });
    vi.stubGlobal("window", {
      setTimeout: setTimeoutMock,
      clearTimeout: clearTimeoutMock,
      requestAnimationFrame: rafMock,
      cancelAnimationFrame: vi.fn(),
    });
    vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });

    return { createdCanvases, setTimeoutCallbacks, setTimeoutMock, clearTimeoutMock, rafMock };
  }

  function createFakeImage(complete = true) {
    const listeners = new Map<string, Set<() => void>>();
    const image = {
      complete,
      naturalWidth: complete ? 800 : 0,
      naturalHeight: complete ? 800 : 0,
      width: complete ? 800 : 0,
      height: complete ? 800 : 0,
      addEventListener: vi.fn((event: string, cb: () => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      }),
      removeEventListener: vi.fn((event: string, cb: () => void) => {
        listeners.get(event)?.delete(cb);
      }),
      emitLoad: () => {
        image.complete = true;
        image.naturalWidth = 800;
        image.naturalHeight = 800;
        for (const cb of listeners.get("load") ?? []) {
          cb();
        }
      },
    };
    return image;
  }

  it("watchPetImageAlphaMask 首次回调内同步卸载（load 触发）时不挂起任何定时器或 rAF", () => {
    const env = installCanvasEnv();
    const image = createFakeImage(false);
    let stop: (() => void) | null = null;
    const onMask = vi.fn(() => {
      stop?.();
    });

    stop = watchPetImageAlphaMask(
      image as unknown as HTMLImageElement,
      onMask,
      { animated: false }
    );
    expect(onMask).not.toHaveBeenCalled();

    image.emitLoad();

    expect(onMask).toHaveBeenCalledTimes(1);
    expect(env.setTimeoutMock).not.toHaveBeenCalled();
    expect(env.rafMock).not.toHaveBeenCalled();
    expect(env.setTimeoutCallbacks).toHaveLength(0);
  });

  it("watchPetImageAlphaMask 动态图限边为 168，且在定时器回调内同步卸载时不重挂", () => {
    let sampleRound = 0;
    const env = installCanvasEnv(() => {
      sampleRound += 1;
      // 第一轮返回含不透明像素的画布，第二轮返回全透明触发 onMask(null)
      return sampleRound === 1 ? 255 : 0;
    });
    const image = createFakeImage(true);
    let stop: (() => void) | null = null;
    let callCount = 0;
    const onMask = vi.fn(() => {
      callCount += 1;
      if (callCount >= 2) {
        stop?.();
      }
    });

    stop = watchPetImageAlphaMask(
      image as unknown as HTMLImageElement,
      onMask,
      { animated: true, intervalMs: 150 }
    );

    expect(env.createdCanvases[0].width).toBe(168);
    expect(env.setTimeoutCallbacks).toHaveLength(1);
    expect(env.rafMock).not.toHaveBeenCalled();

    // 推进超过节流间隔并触发第二轮定时器回调，onMask 内同步调用 stop() 不得再排第三轮
    const nowSpy = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
    try {
      const tick = env.setTimeoutCallbacks.shift()!.fn;
      tick();
    } finally {
      nowSpy.mockRestore();
    }
    expect(onMask).toHaveBeenCalledTimes(2);
    expect(env.setTimeoutCallbacks).toHaveLength(0);
  });

  it("watchPetImageAlphaMask 静态图未就绪时不消耗采样窗口，load 后立即首采且不启用轮询", () => {
    const env = installCanvasEnv();
    const image = createFakeImage(false);
    const onMask = vi.fn();

    const stop = watchPetImageAlphaMask(
      image as unknown as HTMLImageElement,
      onMask,
      { animated: false }
    );

    expect(onMask).not.toHaveBeenCalled();
    expect(env.setTimeoutMock).not.toHaveBeenCalled();

    image.emitLoad();

    expect(onMask).toHaveBeenCalledTimes(1);
    expect(env.setTimeoutMock).not.toHaveBeenCalled();
    expect(env.rafMock).not.toHaveBeenCalled();
    stop();
  });

  it("watchPetVideoAlphaMask 卸载后不再触发回调也不重注册 requestVideoFrameCallback", () => {
    installCanvasEnv();
    const frameCallbacks = new Map<number, (now: number) => void>();
    let nextFrameId = 1;
    const video = {
      readyState: 2,
      videoWidth: 1024,
      videoHeight: 1024,
      requestVideoFrameCallback: vi.fn((cb: (now: number) => void) => {
        const id = nextFrameId++;
        frameCallbacks.set(id, cb);
        return id;
      }),
      cancelVideoFrameCallback: vi.fn((id: number) => {
        frameCallbacks.delete(id);
      }),
    };

    const onMask = vi.fn();
    const stop = watchPetVideoAlphaMask(video as unknown as HTMLVideoElement, onMask);
    expect(onMask).toHaveBeenCalledTimes(1);
    expect(video.requestVideoFrameCallback).toHaveBeenCalledTimes(1);

    // 模拟已被 cancel 但浏览器仍遗留触发一次旧回调的场景
    const lingeringCb = frameCallbacks.get(1)!;
    stop();
    expect(frameCallbacks.size).toBe(0);
    lingeringCb(performance.now() + 200);
    expect(video.requestVideoFrameCallback).toHaveBeenCalledTimes(1);
  });

  it("watchPetVideoAlphaMask 在帧回调内同步卸载时，不再追加新一帧回调", () => {
    installCanvasEnv();
    const frameCallbacks = new Map<number, (now: number) => void>();
    let nextFrameId = 1;
    const video = {
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      requestVideoFrameCallback: vi.fn((cb: (now: number) => void) => {
        const id = nextFrameId++;
        frameCallbacks.set(id, cb);
        return id;
      }),
      cancelVideoFrameCallback: vi.fn((id: number) => {
        frameCallbacks.delete(id);
      }),
    };

    let stop: (() => void) | null = null;
    const onMask = vi.fn(() => {
      stop?.();
    });

    stop = watchPetVideoAlphaMask(video as unknown as HTMLVideoElement, onMask);
    expect(video.requestVideoFrameCallback).toHaveBeenCalledTimes(1);

    // 模拟首帧解码就绪并在回调触发时同步卸载
    video.readyState = 2;
    video.videoWidth = 640;
    video.videoHeight = 640;
    const firstCb = frameCallbacks.get(1)!;
    frameCallbacks.delete(1);
    firstCb(performance.now());

    expect(onMask).toHaveBeenCalledTimes(1);
    expect(video.requestVideoFrameCallback).toHaveBeenCalledTimes(1);
    expect(frameCallbacks.size).toBe(0);
  });
});
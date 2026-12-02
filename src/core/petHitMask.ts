/**
 * 宠物贴图的 alpha 命中遮罩
 *
 * 透明 PNG / WebP 的图片矩形里有大量空白，直接按矩形做命中和碰撞会让
 * 「空白区域也能点、贴边时停在透明留白上」。这里把贴图 alpha 通道降采样成
 * 归一化网格，再用网格生成精确到角色轮廓的命中矩形与内容包围盒。
 *
 * 注意：读取跨域图片像素需要 `petasset` 协议返回 `Access-Control-Allow-Origin`，
 * 加载图片时必须设置 `crossOrigin = "anonymous"`，否则 canvas 会被污染。
 */

/** 归一化 alpha 网格（坐标均为 0–1） */
export interface PetAlphaMask {
  cols: number;
  rows: number;
  /** 每格是否包含不透明像素（1/0） */
  cells: Uint8Array;
  /** 角色内容包围盒（含边缘留白推断） */
  bounds: { left: number; top: number; right: number; bottom: number };
}

/** 屏幕/视口坐标下的矩形盒子 */
export interface PetMaskBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 命中矩形（与 InteractiveRect 结构一致，可直接上报后端） */
export interface PetMaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** alpha 超过该值才视为角色实体，忽略极淡的抗锯齿边缘 */
const ALPHA_THRESHOLD = 20;

/** 采样画布的最长边，避免超大贴图带来无谓的解码与遍历开销 */
const MAX_SAMPLE_EDGE = 512;
const DYNAMIC_SAMPLE_EDGE = 168;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const image = new Image();
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    // 超时兜底：资源协议异常时不阻塞界面，直接回退到整块矩形
    const timer = window.setTimeout(() => finish(null), 8000);
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = src;
  });
}

/**
 * 加载贴图并计算 alpha 网格；失败（跨域污染 / 加载失败 / 全透明）时返回 null
 */
export async function loadPetAlphaMask(
  src: string,
  cols = 56,
  rows = 56
): Promise<PetAlphaMask | null> {
  if (typeof document === "undefined") {
    return null;
  }
  const image = await loadImage(src);
  if (!image) {
    return null;
  }
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }

  const sampleScale = Math.min(1, MAX_SAMPLE_EDGE / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(cols, Math.round(naturalWidth * sampleScale));
  const height = Math.max(rows, Math.round(naturalHeight * sampleScale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return null;
  }
  return sampleAlphaMask(context, image, cols, rows);
}

/** 在视频解码出新画面后读取当前帧，限制采样频率以配合穿透轮询。 */
export function watchPetVideoAlphaMask(
  video: HTMLVideoElement,
  onMask: (mask: PetAlphaMask | null) => void
): () => void {
  if (typeof document === "undefined" || typeof video.requestVideoFrameCallback !== "function") {
    return () => {};
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return () => {};
  }

  let disposed = false;
  let lastSample = -Infinity;
  let previous: PetAlphaMask | null | undefined;
  let frameId: number | null = null;
  const haveCurrentData =
    typeof HTMLMediaElement !== "undefined" ? HTMLMediaElement.HAVE_CURRENT_DATA : 2;

  const sample = (now: number) => {
    if (
      disposed ||
      video.readyState < haveCurrentData ||
      video.videoWidth === 0 ||
      video.videoHeight === 0 ||
      now - lastSample < 60
    ) {
      return;
    }
    lastSample = now;
    const scale = Math.min(
      1,
      DYNAMIC_SAMPLE_EDGE / Math.max(video.videoWidth, video.videoHeight)
    );
    const width = Math.max(56, Math.round(video.videoWidth * scale));
    const height = Math.max(56, Math.round(video.videoHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const mask = sampleAlphaMask(context, video, 56, 56);
    if (mask === previous || isSameAlphaMask(previous, mask)) {
      return;
    }
    previous = mask;
    onMask(mask);
  };

  const tick: VideoFrameRequestCallback = (now) => {
    frameId = null;
    if (disposed) {
      return;
    }
    sample(now);
    if (disposed) {
      return;
    }
    frameId = video.requestVideoFrameCallback(tick);
  };
  sample(performance.now());
  if (!disposed) {
    frameId = video.requestVideoFrameCallback(tick);
  }
  return () => {
    disposed = true;
    if (frameId !== null) {
      video.cancelVideoFrameCallback(frameId);
      frameId = null;
    }
  };
}

/** 判断两帧 alpha 网格是否完全一致（用于逐帧采样去重，避免无谓上报） */
export function isSameAlphaMask(
  a: PetAlphaMask | null | undefined,
  b: PetAlphaMask | null | undefined
): boolean {
  if (!a || !b) {
    return false;
  }
  if (a.cols !== b.cols || a.rows !== b.rows) {
    return false;
  }
  return a.cells.every((cell, index) => cell === b.cells[index]);
}

/** 图片（含动态 WebP）轮廓的采样节流间隔：动态 WebP 逐帧边界会变化，必须持续跟随 */
export const IMAGE_MASK_SAMPLE_MS = 150;

/**
 * 跟随 `<img>` 当前可见帧的 alpha 轮廓
 *
 * - `animated === false`（静态 WebP / PNG）：仅在就绪后采样一次即止，不挂任何轮询定时器；
 * - `animated === true`（动态 WebP）：将采样边长上限降至 `168`，并用节流定时器替代 60Hz 空转 rAF；
 * - 采样结果与上次一致时不回调，避免无谓上报；
 * - 采样失败（画布未就绪 / 临时解码失败）返回 null，且不缓存失败结果。
 */
export function watchPetImageAlphaMask(
  image: HTMLImageElement,
  onMask: (mask: PetAlphaMask | null) => void,
  options: { intervalMs?: number; cols?: number; rows?: number; animated?: boolean } = {}
): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return () => {};
  }
  const cols = options.cols ?? 56;
  const rows = options.rows ?? 56;
  const animated = options.animated ?? true;
  const interval = Math.max(50, options.intervalMs ?? IMAGE_MASK_SAMPLE_MS);
  const sampleEdgeLimit = animated ? DYNAMIC_SAMPLE_EDGE : MAX_SAMPLE_EDGE;
  let lastSample = -Infinity;
  let previous: PetAlphaMask | null | undefined;
  let disposed = false;
  let timerId: number | null = null;
  let staticCompleted = false;

  const stopTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const sample = (now: number, force = false): boolean => {
    if (disposed || (!force && now - lastSample < interval)) {
      return false;
    }
    const naturalWidth = image.naturalWidth || image.width;
    const naturalHeight = image.naturalHeight || image.height;
    if (!image.complete || naturalWidth <= 0 || naturalHeight <= 0) {
      return false;
    }
    // 确认图片已完成解码后再推进节流时间戳，避免未就绪时被误计为已采样而白等一个周期
    lastSample = now;
    const sampleScale = Math.min(1, sampleEdgeLimit / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(cols, Math.round(naturalWidth * sampleScale));
    const height = Math.max(rows, Math.round(naturalHeight * sampleScale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const mask = sampleAlphaMask(context, image, cols, rows);
    if (mask === null) {
      // 临时失败：回调一次让调用方暂停依赖轮廓的动作，随后继续轮询重试
      if (previous !== null) {
        previous = null;
        onMask(null);
      }
      return true;
    }
    if (!isSameAlphaMask(previous, mask)) {
      previous = mask;
      onMask(mask);
    }
    return true;
  };

  const scheduleNext = () => {
    if (disposed || !animated || timerId !== null) {
      return;
    }
    timerId = window.setTimeout(() => {
      timerId = null;
      if (disposed) {
        return;
      }
      sample(performance.now());
      if (disposed) {
        return;
      }
      scheduleNext();
    }, interval);
  };

  const handleLoad = () => {
    if (disposed) {
      return;
    }
    const sampled = sample(performance.now(), true);
    if (!animated && sampled) {
      staticCompleted = true;
      image.removeEventListener("load", handleLoad);
    }
  };

  const initialSampled = sample(performance.now(), true);
  if (!disposed) {
    if (!animated) {
      if (initialSampled) {
        staticCompleted = true;
      } else {
        image.addEventListener("load", handleLoad);
      }
    } else {
      if (!initialSampled) {
        image.addEventListener("load", handleLoad);
      }
      scheduleNext();
    }
  }

  return () => {
    disposed = true;
    stopTimer();
    if (!staticCompleted) {
      image.removeEventListener("load", handleLoad);
    }
  };
}

function sampleAlphaMask(
  context: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  cols: number,
  rows: number
): PetAlphaMask | null {
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  let pixels: Uint8ClampedArray;
  try {
    context.drawImage(source, 0, 0, width, height);
    pixels = context.getImageData(0, 0, width, height).data;
  } catch {
    // 读取未就绪或画布跨域时，交由调用方决定是否回退。
    return null;
  }

  const cells = new Uint8Array(cols * rows);
  let minCol = cols;
  let maxCol = -1;
  let minRow = rows;
  let maxRow = -1;

  for (let row = 0; row < rows; row += 1) {
    const yStart = Math.floor((row * height) / rows);
    const yEnd = Math.max(yStart + 1, Math.floor(((row + 1) * height) / rows));
    for (let col = 0; col < cols; col += 1) {
      const xStart = Math.floor((col * width) / cols);
      const xEnd = Math.max(xStart + 1, Math.floor(((col + 1) * width) / cols));
      let opaque = false;
      for (let y = yStart; y < yEnd && !opaque; y += 1) {
        for (let x = xStart; x < xEnd; x += 1) {
          if (pixels[(y * width + x) * 4 + 3] >= ALPHA_THRESHOLD) {
            opaque = true;
            break;
          }
        }
      }
      if (opaque) {
        cells[row * cols + col] = 1;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
    }
  }

  if (maxCol < 0 || maxRow < 0) {
    return null;
  }

  return {
    cols,
    rows,
    cells,
    bounds: {
      left: minCol / cols,
      top: minRow / rows,
      right: (maxCol + 1) / cols,
      bottom: (maxRow + 1) / rows,
    },
  };
}

/**
 * 把 alpha 网格换算成屏幕坐标下的命中矩形
 *
 * 先按行合并连续不透明格，再把相邻行中起止格完全一致的片段纵向合并，
 * 这样几十行网格通常只需上报几十个矩形，后端 60ms 轮询判定依然很轻。
 * `flipped` 表示贴图以 `scaleX(-1)` 镜像显示（漫步转向 / 手动镜像），需要水平翻转坐标。
 */
export function buildPetMaskRects(
  mask: PetAlphaMask,
  box: PetMaskBox,
  flipped = false
): PetMaskRect[] {
  if (box.width <= 0 || box.height <= 0) {
    return [];
  }
  const cellWidth = box.width / mask.cols;
  const cellHeight = box.height / mask.rows;
  const rects: PetMaskRect[] = [];
  let active = new Map<string, PetMaskRect>();

  for (let row = 0; row < mask.rows; row += 1) {
    const next = new Map<string, PetMaskRect>();
    let col = 0;
    while (col < mask.cols) {
      if (mask.cells[row * mask.cols + col] === 0) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < mask.cols && mask.cells[row * mask.cols + col] === 1) {
        col += 1;
      }
      const end = col;
      const key = `${start}:${end}`;
      const previous = active.get(key);
      next.set(
        key,
        previous
          ? { ...previous, height: previous.height + cellHeight }
          : {
              x: box.left + start * cellWidth,
              y: box.top + row * cellHeight,
              width: (end - start) * cellWidth,
              height: cellHeight,
            }
      );
    }
    active.forEach((rect, key) => {
      if (!next.has(key)) {
        rects.push(rect);
      }
    });
    active = next;
  }
  active.forEach((rect) => rects.push(rect));

  if (!flipped) {
    return rects;
  }
  // 镜像显示时，围绕图片盒中心水平翻转每个矩形
  return rects.map((rect) => ({
    ...rect,
    x: box.left * 2 + box.width - rect.x - rect.width,
  }));
}

/** 判断屏幕坐标点是否落在角色轮廓内（无遮罩时由调用方决定回退策略） */
export function isPointInPetMask(
  mask: PetAlphaMask,
  box: PetMaskBox,
  x: number,
  y: number,
  flipped = false
): boolean {
  if (box.width <= 0 || box.height <= 0) {
    return false;
  }
  if (x < box.left || y < box.top || x >= box.left + box.width || y >= box.top + box.height) {
    return false;
  }
  const columnIndex = Math.min(
    mask.cols - 1,
    Math.max(0, Math.floor(((x - box.left) / box.width) * mask.cols))
  );
  const row = Math.min(
    mask.rows - 1,
    Math.max(0, Math.floor(((y - box.top) / box.height) * mask.rows))
  );
  const col = flipped ? mask.cols - 1 - columnIndex : columnIndex;
  return mask.cells[row * mask.cols + col] === 1;
}

/** 角色内容包围盒（屏幕坐标），用于碰撞与贴边判定 */
export function maskContentRect(
  mask: PetAlphaMask,
  box: PetMaskBox,
  flipped = false
): PetMaskRect {
  const left = flipped ? 1 - mask.bounds.right : mask.bounds.left;
  const right = flipped ? 1 - mask.bounds.left : mask.bounds.right;
  return {
    x: box.left + left * box.width,
    y: box.top + mask.bounds.top * box.height,
    width: (right - left) * box.width,
    height: (mask.bounds.bottom - mask.bounds.top) * box.height,
  };
}

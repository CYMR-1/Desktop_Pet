/**
 * 「查看屏幕」对话指令识别与权限开关模块。
 *
 * 设计要点：
 * - 屏幕采集属于敏感能力，必须由用户在设置中显式开启（默认关闭）；
 * - 只在用户首次提出「看看屏幕」类需求时采集一次画面，后续追问复用同一画面缓存；
 *   仅当用户再次显式提出查看请求，或缓存超过建议时长、显示器发生变化时才重新采集；
 * - 识别为纯关键词规则，不依赖大模型，避免每轮对话都产生额外请求且结果可预期。
 */

/** 屏幕画面缓存建议复用时长：超过该时长后再次请求会重新采集 */
export const SCREEN_CAPTURE_REUSE_MS = 90_000;

/** 允许触发屏幕采集的正向动词模式（可按需扩展，保持中文口语覆盖） */
const SCREEN_VIEW_VERB_PATTERN =
  /(看看|看一下|看下|瞧瞧|瞅瞅|观察|查看|识别|分析|描述|读一下|读读|这是什么|帮我看看|扫描)/;

/** 屏幕相关对象模式 */
const SCREEN_OBJECT_PATTERN = /(屏幕|桌面|显示器|画面|窗口|报错|代码|界面|文档|这张图|这张截图|这个页面|这个错误|这上面)/;

/**
 * 判断单条用户消息是否属于「查看屏幕」类请求。
 * 仅当动词与对象同时出现才算命中，避免把普通闲聊误判为屏幕请求。
 */
export function isScreenViewRequest(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) {
    return false;
  }
  return SCREEN_VIEW_VERB_PATTERN.test(normalized) && SCREEN_OBJECT_PATTERN.test(normalized);
}

/** 已缓存的屏幕画面（用于后续追问复用，避免每轮重复采集） */
export interface ScreenFrameCache {
  displayId: string;
  imageBase64: string;
  width: number;
  height: number;
  capturedAt: number;
}

/** 判断缓存画面是否仍可复用（显示器一致且未超过建议有效期） */
export function isScreenFrameReusable(
  cache: ScreenFrameCache | null,
  displayId: string,
  now: number = Date.now()
): boolean {
  if (!cache) {
    return false;
  }
  if (cache.displayId !== displayId) {
    return false;
  }
  return now - cache.capturedAt <= SCREEN_CAPTURE_REUSE_MS;
}

/** 仅按时间判断缓存画面是否仍在建议有效期内（不校验显示器，用于同一显示器内的追问复用） */
export function isScreenFrameFresh(
  cache: ScreenFrameCache | null,
  now: number = Date.now()
): boolean {
  if (!cache) {
    return false;
  }
  return now - cache.capturedAt <= SCREEN_CAPTURE_REUSE_MS;
}

/** 组装喂给多模态模型的数据 URI（前端只做拼接，不解析图像像素） */
export function toImageDataUri(imageBase64: string): string {
  return `data:image/png;base64,${imageBase64}`;
}
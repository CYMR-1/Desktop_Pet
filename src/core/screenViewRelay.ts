/**
 * 「查看屏幕」对话指令执行器。
 *
 * 气泡聊天与独立对话窗口共用同一套采集/复用策略：
 * - 仅当用户在最新一条消息中显式提出「看看屏幕」类请求且已在设置中开启该能力时才采集；
 * - 采集结果按显示器缓存 90 秒，后续追问直接复用同一画面，避免重复截屏与重复计费；
 * - 采集失败不阻断普通文字对话，只把可读原因回传给调用方做轻提示。
 */

import {
  type ChatMessage,
  type ChatRequestMessage,
  type ScreenCaptureResult,
} from "./types";
import { capturePetScreen } from "./windowController";
import {
  type ScreenFrameCache,
  isScreenFrameFresh,
  isScreenFrameReusable,
  isScreenViewRequest,
} from "./screenView";

/** 单次「查看屏幕」执行结果 */
export interface ScreenViewOutcome {
  /** 本轮是否命中「查看屏幕」意图 */
  requested: boolean;
  /** 已注入图片的消息索引（无图片时为 -1） */
  injectedIndex: number;
  /** 采集是否命中了缓存（命中时不重复调用后端截屏） */
  usedCache: boolean;
  /** 采集失败原因（成功时为 null） */
  error: string | null;
}

const EMPTY_OUTCOME: ScreenViewOutcome = {
  requested: false,
  injectedIndex: -1,
  usedCache: false,
  error: null,
};

/**
 * 判断并执行「查看屏幕」采集，就地为首条/最新的用户消息注入图片负载。
 *
 * @param history         完整本地历史（用于定位最新一条用户消息的原文）
 * @param requestMessages 即将发送给后端的消息数组（就地修改最后一条用户消息）
 * @param screenViewEnabled 设置中是否已开启「允许宠物查看屏幕」
 * @param frameCache      当前缓存的屏幕画面（可复用时不重新采集）
 * @param setFrameCache   回写最新采集结果供后续追问复用
 */
export async function attachScreenFrameForLatestUserMessage(options: {
  history: ChatMessage[];
  requestMessages: ChatRequestMessage[];
  screenViewEnabled: boolean;
  frameCache: ScreenFrameCache | null;
  setFrameCache: (next: ScreenFrameCache) => void;
}): Promise<ScreenViewOutcome> {
  const { history, requestMessages, screenViewEnabled, frameCache, setFrameCache } = options;

  if (!screenViewEnabled) {
    return EMPTY_OUTCOME;
  }

  // 定位最新一条用户消息的原文与在请求数组中的位置
  const latestUserIndex = (() => {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].role === "user") {
        return i;
      }
    }
    return -1;
  })();
  if (latestUserIndex < 0) {
    return EMPTY_OUTCOME;
  }

  const latestUserText = history[latestUserIndex].content;
  if (!isScreenViewRequest(latestUserText)) {
    return EMPTY_OUTCOME;
  }

  const targetIndex = requestMessages.length - 1;
  const target = requestMessages[targetIndex];
  if (!target || target.role !== "user") {
    return { ...EMPTY_OUTCOME, requested: true };
  }

  let frame = frameCache;
  let usedCache = false;

  try {
    // 先尝试复用最近一次画面：命中则完全跳过后端截屏，避免重复采集与重复计费
    if (isScreenFrameFresh(frame)) {
      usedCache = true;
    } else {
      const captured: ScreenCaptureResult = await capturePetScreen();
      // 后端会返回真实显示器标识，若与缓存一致则说明画面仍有效，可直接沿用
      if (frame && isScreenFrameReusable(frame, captured.displayId)) {
        usedCache = true;
      } else {
        frame = {
          displayId: captured.displayId,
          imageBase64: captured.imageBase64,
          width: captured.width,
          height: captured.height,
          capturedAt: captured.capturedAt,
        };
        setFrameCache(frame);
      }
    }
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : typeof error === "string" && error.trim()
          ? error.trim()
          : "读取屏幕画面失败";
    return { requested: true, injectedIndex: -1, usedCache: false, error: message };
  }

  if (!frame) {
    return { requested: true, injectedIndex: -1, usedCache: false, error: "未获取到屏幕画面" };
  }

  target.images = [{ mimeType: "image/png", dataBase64: frame.imageBase64 }];
  return { requested: true, injectedIndex: targetIndex, usedCache, error: null };
}
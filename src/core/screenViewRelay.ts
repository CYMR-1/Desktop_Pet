/**
 * 「查看屏幕」对话指令执行器。
 *
 * 气泡聊天与独立对话窗口共用同一套采集/复用策略：
 * - 仅当用户在最新一条消息中**明确提出「看一眼当前屏幕」**且已在设置中开启该能力时才采集；
 * - 复用缓存画面之前必须确认宠物仍在**同一块显示器**上，否则重新采集
 *   （只按时间复用会把 A 屏的旧画面当成 B 屏的实时内容发给模型）；
 * - 采集期间若用户关闭了该功能，本轮画面立即作废：不注入附件、不写缓存；
 * - 采集失败不阻断普通文字对话，只把可读原因回传给调用方做轻提示。
 */

import {
  type ChatMessage,
  type ChatRequestMessage,
  type PetId,
  type ScreenCaptureResult,
} from "./types";
import { capturePetScreen, getPetDisplayId } from "./windowController";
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
  /** 采集失败或授权被撤销时的可读提示（成功时为 null） */
  error: string | null;
  /** 本轮采集期间「查看屏幕」被关闭：已采集画面作废，不得发送 */
  revoked: boolean;
}

/** 采集/查询依赖，便于单测注入可控实现 */
export interface ScreenViewRelayDeps {
  capture?: (requestText: string) => Promise<ScreenCaptureResult>;
  queryDisplayId?: (requestText: string) => Promise<string | null>;
}

const EMPTY_OUTCOME: ScreenViewOutcome = {
  requested: false,
  injectedIndex: -1,
  usedCache: false,
  error: null,
  revoked: false,
};

/** 本次关闭「查看屏幕」导致的作废提示 */
export const SCREEN_VIEW_REVOKED_NOTICE = "已在设置中关闭「查看屏幕」，本轮画面已作废";

/**
 * 判断并执行「查看屏幕」采集，就地为首条/最新的用户消息注入图片负载。
 *
 * @param history         完整本地历史（用于定位最新一条用户消息的原文）
 * @param requestMessages 即将发送给后端的消息数组（就地修改最后一条用户消息）
 * @param screenViewEnabled 本轮开始前设置中是否已开启「允许宠物查看屏幕」
 * @param frameCache      当前缓存的屏幕画面（显示器一致且未过期时才复用）
 * @param setFrameCache   回写最新采集结果；传 `null` 表示作废缓存
 * @param isScreenViewEnabled 采集结束后再次确认授权（设置可能在采集期间被关闭）
 * @param deps            测试注入点
 */
export async function attachScreenFrameForLatestUserMessage(options: {
  petId?: PetId;
  history: ChatMessage[];
  requestMessages: ChatRequestMessage[];
  screenViewEnabled: boolean;
  frameCache: ScreenFrameCache | null;
  setFrameCache: (next: ScreenFrameCache | null) => void;
  isScreenViewEnabled?: () => boolean;
  deps?: ScreenViewRelayDeps;
}): Promise<ScreenViewOutcome> {
  const {
    petId,
    history,
    requestMessages,
    screenViewEnabled,
    frameCache,
    setFrameCache,
    isScreenViewEnabled,
    deps,
  } = options;

  if (!screenViewEnabled) {
    return EMPTY_OUTCOME;
  }

  const capture = deps?.capture ?? capturePetScreen;
  const queryDisplayId = deps?.queryDisplayId ?? getPetDisplayId;
  const stillEnabled = () => (isScreenViewEnabled ? isScreenViewEnabled() : true);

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
  // 必须确认待注入的消息就是被识别的那条用户消息，避免把画面挂到别的历史消息上
  if (target.content.trim() !== latestUserText.trim()) {
    return { ...EMPTY_OUTCOME, requested: true };
  }

  let frame = frameCache;
  let usedCache = false;

  try {
    // 先尝试复用最近一次画面：命中则完全跳过后端截屏，避免重复采集与重复计费
    if (frame && isScreenFrameFresh(frame, Date.now(), petId)) {
      // 复用前核验宠物当前所在显示器：换屏后旧画面已经不代表「当前屏幕」
      const displayId = await queryDisplayId(latestUserText);
      if (displayId && isScreenFrameReusable(frame, displayId, Date.now(), petId)) {
        usedCache = true;
      } else {
        // 换屏或无法确认显示器：旧缓存一律作废，重新采集
        frame = null;
      }
    } else if (frame) {
      // 超过建议有效期、时钟回拨或已切换角色：直接丢弃，避免拿着过期/他角画面继续追问
      frame = null;
    }

    if (!usedCache) {
      // 查询显示器是异步的：真正发起截屏前必须再次复核授权，避免期间关闭开关仍多截一帧
      if (!stillEnabled()) {
        setFrameCache(null);
        return {
          requested: true,
          injectedIndex: -1,
          usedCache: false,
          error: SCREEN_VIEW_REVOKED_NOTICE,
          revoked: true,
        };
      }
      const captured = await capture(latestUserText);
      // 采集是异步的：期间用户可能已在设置里关闭该功能，此时画面必须作废
      if (!stillEnabled()) {
        setFrameCache(null);
        return {
          requested: true,
          injectedIndex: -1,
          usedCache: false,
          error: SCREEN_VIEW_REVOKED_NOTICE,
          revoked: true,
        };
      }
      frame = {
        ...(petId !== undefined ? { petId } : {}),
        displayId: captured.displayId,
        imageBase64: captured.imageBase64,
        width: captured.width,
        height: captured.height,
        capturedAt: captured.capturedAt,
      };
      setFrameCache(frame);
    }
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : typeof error === "string" && error.trim()
          ? error.trim()
          : "读取屏幕画面失败";
    return {
      requested: true,
      injectedIndex: -1,
      usedCache: false,
      error: message,
      revoked: false,
    };
  }

  // 注入前最后一道授权确认（覆盖复用缓存后才关闭功能的路径）
  if (!stillEnabled()) {
    setFrameCache(null);
    return {
      requested: true,
      injectedIndex: -1,
      usedCache: false,
      error: SCREEN_VIEW_REVOKED_NOTICE,
      revoked: true,
    };
  }

  if (!frame) {
    return {
      requested: true,
      injectedIndex: -1,
      usedCache: false,
      error: "未获取到屏幕画面",
      revoked: false,
    };
  }
  if (!frame.displayId.trim() || !frame.imageBase64.trim()) {
    return {
      requested: true,
      injectedIndex: -1,
      usedCache: false,
      error: "屏幕画面内容无效，已取消发送",
      revoked: false,
    };
  }

  target.images = [{ mimeType: "image/png", dataBase64: frame.imageBase64 }];
  return { requested: true, injectedIndex: targetIndex, usedCache, error: null, revoked: false };
}
import type { ChatMessage, PetId } from "./types";

/** 按角色隔离的 AI 对话历史 localStorage 键名前缀 */
export const CHAT_HISTORY_KEY_PREFIX = "desktop-pet.chat-history.";

/** 每个角色本地保留的最大对话条数 */
export const MAX_CHAT_HISTORY = 60;

/** 单次发送给大模型接口的最大上下文消息条数 */
export const MAX_CONTEXT_MESSAGES = 20;

/** 生成指定角色对应的会话历史存储键名 */
export function getHistoryStorageKey(petId: PetId): string {
  return `${CHAT_HISTORY_KEY_PREFIX}${petId}`;
}

/** 生成全局唯一的本地消息 ID */
export function createMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 读取指定角色的本地对话历史（自动过滤非法条目并限制最近 60 条） */
export function loadChatHistory(petId: PetId): ChatMessage[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(getHistoryStorageKey(petId));
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const validMessages: ChatMessage[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string" &&
        typeof item.createdAt === "number"
      ) {
        validMessages.push({
          id: item.id,
          role: item.role,
          content: item.content,
          createdAt: item.createdAt,
        });
      }
    }
    return validMessages.slice(-MAX_CHAT_HISTORY);
  } catch {
    return [];
  }
}

/** 保存指定角色的本地对话历史（仅保留最近 60 条） */
export function saveChatHistory(petId: PetId, messages: ChatMessage[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const trimmed = messages.slice(-MAX_CHAT_HISTORY);
    window.localStorage.setItem(getHistoryStorageKey(petId), JSON.stringify(trimmed));
  } catch {
    // 忽略本地存储空间受限异常
  }
}

/** 将未知异常规范化为中文可读错误提示 */
export function normalizeChatErrorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return "请求大模型失败，请检查接口地址、模型名称或网络连通性。";
}

import type { UnlistenFn } from "@tauri-apps/api/event";
import type {
  ChatHistoryAppendResult,
  ChatHistoryChangedEvent,
  ChatHistoryClearResult,
  ChatMessage,
  PetId,
} from "./types";
import {
  appendChatMessagesRemote,
  clearChatHistoryRemote,
  getChatHistoryRemote,
  isTauriRuntime,
  migrateChatHistoryRemote,
  saveChatHistoryRemote,
  subscribeChatHistoryChanged,
} from "./windowController";

/** 按角色隔离的 AI 对话历史旧版 localStorage 键名前缀（用于迁移与浏览器预览兜底） */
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

function parseChatMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const validMessages: ChatMessage[] = [];
  for (const item of raw) {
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
}

function readLegacyLocalStorageHistory(petId: PetId): ChatMessage[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(getHistoryStorageKey(petId));
    if (!raw) {
      return [];
    }
    return parseChatMessages(JSON.parse(raw));
  } catch {
    return [];
  }
}

function removeLegacyLocalStorageHistory(petId: PetId): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(getHistoryStorageKey(petId));
  } catch {
    // 忽略本地存储清理异常
  }
}

function writePreviewLocalStorageHistory(petId: PetId, messages: ChatMessage[]): ChatMessage[] {
  const trimmed = messages.slice(-MAX_CHAT_HISTORY);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(getHistoryStorageKey(petId), JSON.stringify(trimmed));
    } catch {
      // 忽略浏览器预览存储空间受限异常
    }
  }
  return trimmed;
}

/**
 * 读取指定角色的本地对话历史（最多 60 条）：
 * - Tauri 桌面端从用户本机 `%APPDATA%` 目录 `chat_history/` 读取；
 * - 若检测到旧版 localStorage 缓存，则通过原子迁移接口按 id 合并并清理旧键
 *   （避免「先读空再整表覆盖」冲掉另一窗口并发写入的新消息）；
 * - 浏览器预览模式降级读写 localStorage。
 */
export async function loadChatHistory(petId: PetId): Promise<ChatMessage[]> {
  if (!isTauriRuntime()) {
    return readLegacyLocalStorageHistory(petId);
  }

  const legacy = readLegacyLocalStorageHistory(petId);
  if (legacy.length > 0) {
    const migrated = await migrateChatHistoryRemote(petId, legacy);
    removeLegacyLocalStorageHistory(petId);
    return parseChatMessages(migrated.messages);
  }

  return parseChatMessages(await getChatHistoryRemote(petId));
}

/** 保存指定角色的本地对话历史（仅保留最近 60 条，桌面端自动原子写盘并跨窗口广播） */
export async function saveChatHistory(
  petId: PetId,
  messages: ChatMessage[]
): Promise<ChatMessage[]> {
  const trimmed = messages.slice(-MAX_CHAT_HISTORY);
  if (!isTauriRuntime()) {
    return writePreviewLocalStorageHistory(petId, trimmed);
  }
  return parseChatMessages(await saveChatHistoryRemote(petId, trimmed));
}

/**
 * 把新消息追加到指定角色的本地对话历史
 *
 * 追加、按 id 去重与条数/字节裁剪全部在后端**同一事务**内完成并返回完整记录，
 * 因此气泡窗口与独立对话窗口并发发送时不会用各自的旧快照互相覆盖。
 */
export async function appendChatMessages(
  petId: PetId,
  messages: ChatMessage[],
  expectedClearGeneration?: number | null
): Promise<ChatHistoryAppendResult> {
  if (!isTauriRuntime()) {
    const merged = [...readLegacyLocalStorageHistory(petId), ...messages];
    const deduped: ChatMessage[] = [];
    const seen = new Set<string>();
    for (const message of merged) {
      if (seen.has(message.id)) {
        continue;
      }
      seen.add(message.id);
      deduped.push(message);
    }
    return { messages: writePreviewLocalStorageHistory(petId, deduped), revision: 0 };
  }
  const result = await appendChatMessagesRemote(petId, messages, expectedClearGeneration);
  return {
    messages: parseChatMessages(result.messages),
    revision: result.revision,
    ...(result.clearGeneration !== undefined
      ? { clearGeneration: result.clearGeneration }
      : {}),
    ...(result.discardedStale !== undefined
      ? { discardedStale: result.discardedStale }
      : {}),
  };
}

/** 清空指定角色的本地对话历史（返回本次递增后的修订号与清空代次，供调用方同步游标） */
export async function clearChatHistory(petId: PetId): Promise<ChatHistoryClearResult> {
  removeLegacyLocalStorageHistory(petId);
  if (!isTauriRuntime()) {
    return { revision: 0, clearGeneration: 0 };
  }
  return clearChatHistoryRemote(petId);
}

/** 订阅跨窗口 AI 会话历史变更（桌面端监听后端广播，浏览器预览监听 storage 事件） */
export async function subscribeChatHistory(
  onChange: (event: ChatHistoryChangedEvent) => void
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return subscribeChatHistoryChanged((event) => {
      onChange({
        petId: event.petId,
        revision: event.revision,
        ...(event.clearGeneration !== undefined
          ? { clearGeneration: event.clearGeneration }
          : {}),
        messages: parseChatMessages(event.messages),
      });
    });
  }

  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (event: StorageEvent) => {
    if (!event.key || !event.key.startsWith(CHAT_HISTORY_KEY_PREFIX)) {
      return;
    }
    const petId = event.key.slice(CHAT_HISTORY_KEY_PREFIX.length);
    if (!petId) {
      return;
    }
    onChange({
      petId,
      revision: 0,
      messages: readLegacyLocalStorageHistory(petId),
    });
  };

  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener("storage", handleStorage);
  };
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

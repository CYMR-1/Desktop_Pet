import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { getPetProfile } from "../core/petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ChatMessage,
  type ChatRequestMessage,
  type PetId,
} from "../core/types";
import {
  cancelLlmChat,
  getSettings,
  openSettingsWindow,
  sendLlmChat,
  subscribeChatDelta,
  subscribeSettingsChanged,
} from "../core/windowController";

const CHAT_HISTORY_KEY_PREFIX = "desktop-pet.chat-history.";
const MAX_CHAT_HISTORY = 60;
const MAX_CONTEXT_MESSAGES = 20;

const QUICK_STARTER_PROMPTS = [
  "跟我打个招呼吧，顺便说说你今天的心情~",
  "我现在有点累了，陪我聊两句放松一下好吗？",
  "给我一个今天的小目标或暖心提醒吧。",
];

function getHistoryStorageKey(petId: PetId): string {
  return `${CHAT_HISTORY_KEY_PREFIX}${petId}`;
}

function createMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function loadChatHistory(petId: PetId): ChatMessage[] {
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

function saveChatHistory(petId: PetId, messages: ChatMessage[]): void {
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

function formatMessageTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function normalizeErrorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return "请求大模型失败，请检查接口地址、模型名称或网络连通性。";
}

interface ActiveChatRequest {
  requestId: string;
  petId: PetId;
  cancelled: boolean;
  streamError: string | null;
}

/** 独立 AI 对话窗口：支持流式响应、按角色隔离历史与主宠物气泡联动 */
export function ChatWindow() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadChatHistory(DEFAULT_APP_SETTINGS.petId)
  );
  const [inputText, setInputText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const currentPetIdRef = useRef<PetId>(DEFAULT_APP_SETTINGS.petId);
  const latestRevisionRef = useRef<number>(0);
  const draftByPetRef = useRef<Record<PetId, string>>({});
  const messagesRef = useRef<ChatMessage[]>(messages);
  const streamingTextRef = useRef<string>("");
  const deltaFlushRafRef = useRef<number | null>(null);
  const activeRequestRef = useRef<ActiveChatRequest | null>(null);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const cancelPendingDeltaFlush = useCallback(() => {
    if (deltaFlushRafRef.current !== null) {
      window.cancelAnimationFrame(deltaFlushRafRef.current);
      deltaFlushRafRef.current = null;
    }
  }, []);

  const scheduleDeltaFlush = useCallback(() => {
    if (deltaFlushRafRef.current !== null) {
      return;
    }
    deltaFlushRafRef.current = window.requestAnimationFrame(() => {
      deltaFlushRafRef.current = null;
      setStreamingText(streamingTextRef.current);
    });
  }, []);

  messagesRef.current = messages;

  const currentProfile = getPetProfile(settings.petId);
  const hasBaseUrl = settings.llm.baseUrl.trim().length > 0;
  const hasModel = settings.llm.model.trim().length > 0;
  const isLlmReady = settings.llm.enabled && hasBaseUrl && hasModel;

  const modelStatusLabel = !settings.llm.enabled
    ? "未启用"
    : !hasBaseUrl || !hasModel
      ? "待配置"
      : settings.llm.model.trim();

  // 动态注入当前角色主题色变量，保持与设置窗口一致且无硬编码角色样式
  const shellThemeStyle = useMemo(
    () =>
      ({
        "--accent": currentProfile.theme.accent,
        "--accent-hover": currentProfile.theme.accentHover,
        "--accent-soft": currentProfile.theme.accentSoft,
        "--accent-border": currentProfile.theme.accentBorder,
      }) as CSSProperties,
    [currentProfile.theme]
  );

  // 切换角色时取消旧流式会话并切换到目标角色的独立历史记录与输入草稿
  const syncPetContext = useCallback(
    (nextSettings: AppSettings) => {
      if (nextSettings.revision < latestRevisionRef.current) {
        return;
      }
      latestRevisionRef.current = nextSettings.revision;
      const prevPetId = currentPetIdRef.current;
      setSettings(nextSettings);

      if (prevPetId !== nextSettings.petId) {
        if (activeRequestRef.current) {
          const staleRequestId = activeRequestRef.current.requestId;
          activeRequestRef.current = null;
          void cancelLlmChat(staleRequestId);
        }
        cancelPendingDeltaFlush();
        currentPetIdRef.current = nextSettings.petId;
        streamingTextRef.current = "";
        setStreamingText("");
        setIsStreaming(false);
        setErrorText(null);
        setInputText(draftByPetRef.current[nextSettings.petId] ?? "");
        const nextHistory = loadChatHistory(nextSettings.petId);
        messagesRef.current = nextHistory;
        setMessages(nextHistory);
      }
    },
    [cancelPendingDeltaFlush]
  );

  useEffect(() => {
    document.title = `${currentProfile.name} · AI 对话`;
  }, [currentProfile.name]);

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenDelta: () => void = () => {};

    void getSettings().then((payload) => {
      if (disposed || payload.settings.revision < latestRevisionRef.current) {
        return;
      }
      latestRevisionRef.current = payload.settings.revision;
      currentPetIdRef.current = payload.settings.petId;
      setSettings(payload.settings);
      setInputText(draftByPetRef.current[payload.settings.petId] ?? "");
      const loaded = loadChatHistory(payload.settings.petId);
      messagesRef.current = loaded;
      setMessages(loaded);
    });

    void subscribeSettingsChanged((incoming) => {
      if (!disposed) {
        syncPetContext(incoming);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenSettings = unlisten;
      }
    });

    void subscribeChatDelta((event) => {
      if (disposed) {
        return;
      }
      const active = activeRequestRef.current;
      if (!active || active.requestId !== event.requestId) {
        return;
      }
      if (event.delta) {
        streamingTextRef.current += event.delta;
        scheduleDeltaFlush();
      }
      if (event.error) {
        active.streamError = event.error;
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenDelta = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenDelta();
      cancelPendingDeltaFlush();
      if (activeRequestRef.current) {
        const activeId = activeRequestRef.current.requestId;
        activeRequestRef.current = null;
        void cancelLlmChat(activeId);
      }
    };
  }, [cancelPendingDeltaFlush, scheduleDeltaFlush, syncPetContext]);

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streamingText, errorText]);

  const executeChatRequest = useCallback(async (targetPetId: PetId, history: ChatMessage[]) => {
    const requestId = createMessageId();
    const requestContext: ActiveChatRequest = {
      requestId,
      petId: targetPetId,
      cancelled: false,
      streamError: null,
    };

    activeRequestRef.current = requestContext;
    streamingTextRef.current = "";
    setStreamingText("");
    setErrorText(null);
    setIsStreaming(true);

    const requestMessages: ChatRequestMessage[] = history
      .slice(-MAX_CONTEXT_MESSAGES)
      .map((item) => ({
        role: item.role,
        content: item.content,
      }));

    try {
      const fullReply = await sendLlmChat({
        requestId,
        petId: targetPetId,
        expectedRevision: latestRevisionRef.current,
        messages: requestMessages,
      });
      if (activeRequestRef.current?.requestId !== requestId) {
        return;
      }
      cancelPendingDeltaFlush();
      const wasCancelled = requestContext.cancelled;
      activeRequestRef.current = null;
      setIsStreaming(false);

      const resolvedContent = (fullReply || streamingTextRef.current).trim();
      streamingTextRef.current = "";
      setStreamingText("");

      if (resolvedContent) {
        const assistantMessage: ChatMessage = {
          id: createMessageId(),
          role: "assistant",
          content: resolvedContent,
          createdAt: Date.now(),
        };
        setMessages((prev) => {
          const next = [...prev, assistantMessage].slice(-MAX_CHAT_HISTORY);
          saveChatHistory(targetPetId, next);
          return next;
        });
      } else if (!wasCancelled && requestContext.streamError) {
        setErrorText(requestContext.streamError);
      }
    } catch (error: unknown) {
      if (activeRequestRef.current?.requestId !== requestId) {
        return;
      }
      cancelPendingDeltaFlush();
      const wasCancelled = requestContext.cancelled;
      const streamError = requestContext.streamError;
      const partialContent = streamingTextRef.current.trim();
      activeRequestRef.current = null;
      streamingTextRef.current = "";
      setStreamingText("");
      setIsStreaming(false);

      if (wasCancelled) {
        if (partialContent) {
          const partialMessage: ChatMessage = {
            id: createMessageId(),
            role: "assistant",
            content: partialContent,
            createdAt: Date.now(),
          };
          setMessages((prev) => {
            const next = [...prev, partialMessage].slice(-MAX_CHAT_HISTORY);
            saveChatHistory(targetPetId, next);
            return next;
          });
        }
        return;
      }

      setErrorText(streamError || normalizeErrorText(error));
    }
  }, [cancelPendingDeltaFlush]);

  const handleSendText = useCallback(
    (rawContent: string) => {
      const content = rawContent.trim();
      if (!content || isStreaming || !isLlmReady) {
        return;
      }
      const targetPetId = currentPetIdRef.current;
      const userMessage: ChatMessage = {
        id: createMessageId(),
        role: "user",
        content,
        createdAt: Date.now(),
      };
      const nextHistory = [...messagesRef.current, userMessage].slice(-MAX_CHAT_HISTORY);
      messagesRef.current = nextHistory;
      setMessages(nextHistory);
      saveChatHistory(targetPetId, nextHistory);
      draftByPetRef.current[targetPetId] = "";
      setInputText("");
      void executeChatRequest(targetPetId, nextHistory);
    },
    [executeChatRequest, isLlmReady, isStreaming]
  );

  const handleStopGenerating = useCallback(() => {
    const active = activeRequestRef.current;
    if (!active) {
      return;
    }
    active.cancelled = true;
    void cancelLlmChat(active.requestId);
  }, []);

  const handleRetryLastUserMessage = useCallback(() => {
    if (isStreaming || !isLlmReady) {
      return;
    }
    const currentHistory = messagesRef.current;
    if (currentHistory.length === 0) {
      return;
    }
    const lastMessage = currentHistory[currentHistory.length - 1];
    if (lastMessage.role === "user") {
      void executeChatRequest(currentPetIdRef.current, currentHistory);
      return;
    }
    // 若最后一条不是用户消息，提取最近一条用户提问作为新一轮续聊
    const lastUserMessage = [...currentHistory].reverse().find((item) => item.role === "user");
    if (lastUserMessage) {
      handleSendText(lastUserMessage.content);
    }
  }, [executeChatRequest, handleSendText, isLlmReady, isStreaming]);

  const handleClearHistory = useCallback(() => {
    if (isStreaming) {
      return;
    }
    const targetPetId = currentPetIdRef.current;
    messagesRef.current = [];
    setMessages([]);
    setErrorText(null);
    saveChatHistory(targetPetId, []);
    textareaRef.current?.focus();
  }, [isStreaming]);

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSendText(inputText);
    }
  };

  const canRetryLast =
    !isStreaming &&
    isLlmReady &&
    Boolean(errorText) &&
    messages.some((item) => item.role === "user");

  return (
    <div className="chat-shell" style={shellThemeStyle}>
      <header className="chat-header">
        <div className="chat-pet-identity">
          <div className="chat-pet-avatar">
            <img
              src={currentProfile.assets.idle.src}
              alt={currentProfile.name}
              draggable={false}
            />
          </div>
          <div className="chat-pet-meta">
            <div className="chat-pet-title-row">
              <h1 className="chat-pet-name">{currentProfile.name}</h1>
              <span className={`chat-model-badge ${isLlmReady ? "is-ready" : "is-unconfigured"}`}>
                {modelStatusLabel}
              </span>
            </div>
            <p className="chat-pet-tagline">{currentProfile.tagline}</p>
          </div>
        </div>

        <div className="chat-header-actions">
          <button
            type="button"
            className="chat-btn chat-btn-ghost"
            onClick={handleClearHistory}
            disabled={messages.length === 0 || isStreaming}
            title="清空当前角色对话记录"
          >
            清空对话
          </button>
          <button
            type="button"
            className="chat-btn"
            onClick={() => {
              void openSettingsWindow("llm");
            }}
          >
            AI 设置
          </button>
        </div>
      </header>

      <main className="chat-messages" aria-live="polite">
        {!isLlmReady && (
          <section className="chat-setup-card" aria-label="AI 配置引导">
            <div className="chat-setup-badge">
              {!settings.llm.enabled ? "AI 对话未启用" : "缺少接口配置"}
            </div>
            <h2 className="chat-setup-title">开启与 {currentProfile.name} 的桌面对话</h2>
            <p className="chat-setup-desc">
              {!settings.llm.enabled
                ? "请先在设置窗口中开启「AI 对话」，并填入兼容 OpenAI Chat Completions 协议的接口地址与模型名称。"
                : "当前尚未填写完整的 Base URL 或模型名称，补全后即可开始实时流式对话。"}
            </p>
            <button
              type="button"
              className="chat-btn chat-btn-primary"
              onClick={() => {
                void openSettingsWindow("llm");
              }}
            >
              前往配置 AI
            </button>
          </section>
        )}

        {messages.length === 0 && !isStreaming && isLlmReady && (
          <section className="chat-empty-state">
            <div className="chat-empty-avatar">
              <img
                src={currentProfile.assets.happy?.src ?? currentProfile.assets.idle.src}
                alt={currentProfile.name}
                draggable={false}
              />
            </div>
            <h2 className="chat-empty-title">和 {currentProfile.name} 打个招呼吧</h2>
            <p className="chat-empty-desc">
              对话记录按角色独立保存在本机，回复摘要也会同步显示在桌面宠物气泡中。
            </p>
            <div className="chat-starter-list">
              {QUICK_STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="chat-starter-btn"
                  onClick={() => handleSendText(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </section>
        )}

        {messages.map((message) => {
          const isUser = message.role === "user";
          return (
            <div
              key={message.id}
              className={`chat-message-row ${isUser ? "is-user" : "is-assistant"}`}
            >
              {!isUser && (
                <div className="chat-message-avatar" aria-hidden="true">
                  <img src={currentProfile.assets.idle.src} alt="" draggable={false} />
                </div>
              )}
              <div className="chat-message-stack">
                <div className="chat-message-bubble">{message.content}</div>
                <span className="chat-message-time">{formatMessageTime(message.createdAt)}</span>
              </div>
            </div>
          );
        })}

        {isStreaming && (
          <div className="chat-message-row is-assistant">
            <div className="chat-message-avatar" aria-hidden="true">
              <img src={currentProfile.assets.idle.src} alt="" draggable={false} />
            </div>
            <div className="chat-message-stack">
              <div className="chat-message-bubble is-streaming">
                {streamingText || "正在思考"}
                <span className="chat-typing-cursor" aria-hidden="true" />
              </div>
            </div>
          </div>
        )}

        {errorText && (
          <div className="chat-error-banner" role="alert">
            <span className="chat-error-text">{errorText}</span>
            {canRetryLast && (
              <button
                type="button"
                className="chat-btn chat-btn-danger-outline"
                onClick={handleRetryLastUserMessage}
              >
                重试上一条
              </button>
            )}
          </div>
        )}

        <div ref={scrollAnchorRef} />
      </main>

      <footer className="chat-composer">
        <div className="chat-composer-box">
          <textarea
            ref={textareaRef}
            className="chat-input"
            value={inputText}
            onChange={(event) => {
              const nextValue = event.target.value;
              draftByPetRef.current[currentPetIdRef.current] = nextValue;
              setInputText(nextValue);
            }}
            onKeyDown={handleComposerKeyDown}
            placeholder={
              isLlmReady
                ? `对 ${currentProfile.name} 说点什么…（Enter 发送，Shift+Enter 换行）`
                : "请先前往「AI 设置」完成启用与配置"
            }
            disabled={!isLlmReady || isStreaming}
            rows={2}
          />
          <div className="chat-composer-actions">
            <span className="chat-composer-hint">
              {isStreaming
                ? "正在生成回复…"
                : isLlmReady
                  ? "保留最近 60 条历史"
                  : "配置保存在本机"}
            </span>
            {isStreaming ? (
              <button
                type="button"
                className="chat-btn chat-btn-stop"
                onClick={handleStopGenerating}
              >
                停止
              </button>
            ) : (
              <button
                type="button"
                className="chat-btn chat-btn-primary"
                onClick={() => handleSendText(inputText)}
                disabled={!isLlmReady || inputText.trim().length === 0}
              >
                发送
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

export default ChatWindow;

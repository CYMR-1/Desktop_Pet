import "../styles/chat.css";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  MAX_CONTEXT_MESSAGES,
  appendChatMessages,
  clearChatHistory,
  createMessageId,
  loadChatHistory,
  normalizeChatErrorText,
  subscribeChatHistory,
} from "../core/chatHistory";
import { getPetProfile } from "../core/petRegistry";
import { type ScreenFrameCache } from "../core/screenView";
import { attachScreenFrameForLatestUserMessage } from "../core/screenViewRelay";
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

const QUICK_STARTER_PROMPTS = [
  "跟我打个招呼吧，顺便说说你今天的心情~",
  "我现在有点累了，陪我聊两句放松一下好吗？",
  "给我一个今天的小目标或暖心提醒吧。",
];

/**
 * 按「相对当前系统时间」的日期层级格式化消息时间：
 * - 当日：`hh:mm`
 * - 昨天：`昨天 hh:mm`
 * - 今年更早：`m月d日 hh:mm`
 * - 跨年更早：`y年m月d日 hh:mm`
 *
 * @param timestamp 消息创建时间的 Unix 毫秒时间戳
 * @param now       用于比较的「当前时间」，默认取系统时间（便于测试注入固定值）
 */
export function formatMessageTime(timestamp: number, now: number = Date.now()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const clock = `${hours}:${minutes}`;

  const today = new Date(now);
  // 统一裁剪到「当天零点」再比较，避免直接用毫秒差除以 24h 时受夏令时/闰秒影响
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfYesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1
  ).getTime();
  const startOfMessageDay = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  ).getTime();

  if (startOfMessageDay === startOfToday) {
    return clock;
  }
  if (startOfMessageDay === startOfYesterday) {
    return `昨天 ${clock}`;
  }
  if (date.getFullYear() === today.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  /** 「查看屏幕」相关的轻提示（采集失败等），与模型错误分开呈现 */
  const [screenViewNotice, setScreenViewNotice] = useState<string | null>(null);

  const currentPetIdRef = useRef<PetId>(DEFAULT_APP_SETTINGS.petId);
  const latestRevisionRef = useRef<number>(0);
  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  const draftByPetRef = useRef<Record<PetId, string>>({});
  const messagesRef = useRef<ChatMessage[]>(messages);
  const sendingLockRef = useRef<boolean>(false);
  const streamingTextRef = useRef<string>("");
  const deltaFlushRafRef = useRef<number | null>(null);
  const activeRequestRef = useRef<ActiveChatRequest | null>(null);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLElement | null>(null);
  /** 流式输出期间仅在用户贴底时自动跟随滚动，用户主动上翻查看历史时不抢滚动条 */
  const isNearBottomRef = useRef<boolean>(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const screenFrameCacheRef = useRef<ScreenFrameCache | null>(null);
  /** 按角色记录的已应用后端会话修订号：同代次下小于它的广播（乱序到达）必须丢弃 */
  const historyRevisionRef = useRef<Map<string, number>>(new Map());
  /** 按角色记录的已应用清空代次：用于拦截清空前发起的迟到追加与过期广播 */
  const clearGenerationRef = useRef<Map<string, number>>(new Map());
  /** 历史加载请求单调代次：丢弃落后于最新切角/清空/实时落盘的慢加载结果 */
  const historyLoadSeqRef = useRef<number>(0);

  const updateHistorySyncCursor = useCallback(
    (targetPetId: PetId, revision?: number, clearGeneration?: number) => {
      if (clearGeneration !== undefined) {
        const prevGen = clearGenerationRef.current.get(targetPetId) ?? 0;
        if (clearGeneration > prevGen) {
          clearGenerationRef.current.set(targetPetId, clearGeneration);
        }
      }
      if (revision !== undefined && revision > 0) {
        const prevRev = historyRevisionRef.current.get(targetPetId) ?? 0;
        if (revision > prevRev) {
          historyRevisionRef.current.set(targetPetId, revision);
        }
      }
    },
    []
  );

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
  settingsRef.current = settings;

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
      // 「查看屏幕」一旦关闭，立即作废缓存画面：后续追问不得再复用旧截图
      if (!nextSettings.llm.screenViewEnabled) {
        screenFrameCacheRef.current = null;
      }
      setSettings(nextSettings);

      if (prevPetId !== nextSettings.petId) {
        if (activeRequestRef.current) {
          const staleRequestId = activeRequestRef.current.requestId;
          activeRequestRef.current = null;
          void cancelLlmChat(staleRequestId);
        }
        cancelPendingDeltaFlush();
        const nextPetId = nextSettings.petId;
        currentPetIdRef.current = nextPetId;
        screenFrameCacheRef.current = null;
        isNearBottomRef.current = true;
        streamingTextRef.current = "";
        setStreamingText("");
        setIsStreaming(false);
        setErrorText(null);
        setScreenViewNotice(null);
        setInputText(draftByPetRef.current[nextPetId] ?? "");
        messagesRef.current = [];
        setMessages([]);
        const loadSeq = (historyLoadSeqRef.current += 1);
        const startRevision = historyRevisionRef.current.get(nextPetId) ?? 0;
        const startClearGen = clearGenerationRef.current.get(nextPetId) ?? 0;
        void loadChatHistory(nextPetId)
          .then((nextHistory) => {
            if (
              currentPetIdRef.current !== nextPetId ||
              historyLoadSeqRef.current !== loadSeq ||
              activeRequestRef.current !== null ||
              (historyRevisionRef.current.get(nextPetId) ?? 0) > startRevision ||
              (clearGenerationRef.current.get(nextPetId) ?? 0) > startClearGen
            ) {
              return;
            }
            messagesRef.current = nextHistory;
            setMessages(nextHistory);
          })
          .catch((error: unknown) => {
            // 读取失败（IO/权限/被占用）不能静默当成空历史：明确告知用户
            if (
              currentPetIdRef.current === nextPetId &&
              historyLoadSeqRef.current === loadSeq
            ) {
              setErrorText(`读取本地聊天记录失败：${normalizeChatErrorText(error)}`);
            }
          });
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
    let unlistenHistory: () => void = () => {};

    void getSettings()
      .then(async (payload) => {
        if (disposed || payload.settings.revision < latestRevisionRef.current) {
          return;
        }
        latestRevisionRef.current = payload.settings.revision;
        const targetPetId = payload.settings.petId;
        currentPetIdRef.current = targetPetId;
        setSettings(payload.settings);
        setInputText(draftByPetRef.current[targetPetId] ?? "");
        // 读取失败必须让用户看见（区分「没有历史」和「读不出来」）
        const loadSeq = (historyLoadSeqRef.current += 1);
        const startRevision = historyRevisionRef.current.get(targetPetId) ?? 0;
        const startClearGen = clearGenerationRef.current.get(targetPetId) ?? 0;
        const loaded = await loadChatHistory(targetPetId).catch((error: unknown) => {
          if (
            !disposed &&
            currentPetIdRef.current === targetPetId &&
            historyLoadSeqRef.current === loadSeq
          ) {
            setErrorText(`读取本地聊天记录失败：${normalizeChatErrorText(error)}`);
          }
          return null;
        });
        if (
          disposed ||
          loaded === null ||
          currentPetIdRef.current !== targetPetId ||
          historyLoadSeqRef.current !== loadSeq ||
          activeRequestRef.current !== null ||
          (historyRevisionRef.current.get(targetPetId) ?? 0) > startRevision ||
          (clearGenerationRef.current.get(targetPetId) ?? 0) > startClearGen
        ) {
          return;
        }
        messagesRef.current = loaded;
        setMessages(loaded);
      })
      .catch((error: unknown) => {
        // 读取配置失败时不能停在默认角色上而无提示
        if (!disposed) {
          setErrorText(`读取本机配置失败，当前按默认设置运行：${normalizeChatErrorText(error)}`);
        }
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
        if (event.done) {
          active.streamError = event.error;
        } else {
          // 未结束前收到的属于非致命过程提示（如查看屏幕授权撤销），走轻提示条而不阻断重试流程
          setScreenViewNotice(event.error);
        }
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenDelta = unlisten;
      }
    });

    void subscribeChatHistory((event) => {
      if (disposed) {
        return;
      }
      const prevRev = historyRevisionRef.current.get(event.petId) ?? 0;
      const prevClearGen = clearGenerationRef.current.get(event.petId) ?? 0;
      const eventClearGen = event.clearGeneration ?? prevClearGen;
      // 按清空代次与修订号丢弃乱序/过期广播：清空与迟到写入交错时不能把旧记录重新贴回界面
      if (eventClearGen < prevClearGen) {
        return;
      }
      if (eventClearGen === prevClearGen && event.revision > 0 && event.revision < prevRev) {
        return;
      }
      updateHistorySyncCursor(event.petId, event.revision, event.clearGeneration);
      if (event.petId !== currentPetIdRef.current) {
        return;
      }
      // 仅当本窗口自己还有未完成的流式请求时才跳过；否则以历史为准。
      // 气泡聊天或另一端写入的记录属于「外部更新」，需一并解除可能残留的流式态，
      // 避免对话窗口一直停留在「正在生成回复…」而看不到对方发来的消息。
      if (activeRequestRef.current !== null) {
        return;
      }
      historyLoadSeqRef.current += 1;
      cancelPendingDeltaFlush();
      streamingTextRef.current = "";
      setStreamingText("");
      setIsStreaming(false);
      setErrorText(null);
      messagesRef.current = event.messages;
      setMessages(event.messages);
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenHistory = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenDelta();
      unlistenHistory();
      cancelPendingDeltaFlush();
      if (activeRequestRef.current) {
        const activeId = activeRequestRef.current.requestId;
        activeRequestRef.current = null;
        void cancelLlmChat(activeId);
      }
    };
  }, [cancelPendingDeltaFlush, scheduleDeltaFlush, syncPetContext, updateHistorySyncCursor]);

  const handleMessagesScroll = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) {
      return;
    }
    const distanceToBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceToBottom <= 48;
  }, []);

  useEffect(() => {
    if (!isNearBottomRef.current) {
      return;
    }
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    } else {
      scrollAnchorRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    }
  }, [messages, streamingText, errorText]);

  const executeChatRequest = useCallback(
    async (
      targetPetId: PetId,
      history: ChatMessage[],
      requestClearGeneration?: number
    ) => {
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

      // 记录本轮**采集开始前**的配置修订号：采集是异步的，期间设置可能被改动
      // （例如用户关闭「查看屏幕」）。必须在发送时按旧修订号让后端重新校验，
      // 不能在采集结束后才读取新修订号，否则会掩盖采集期间的授权变化。
      const requestRevision = latestRevisionRef.current;

      // 「查看屏幕」指令：仅当用户本轮显式要求且已开启该能力时采集一次画面（失败不阻断文字对话）
      const screenOutcome = await attachScreenFrameForLatestUserMessage({
        petId: targetPetId,
        history,
        requestMessages,
        screenViewEnabled: settingsRef.current.llm.screenViewEnabled,
        frameCache: screenFrameCacheRef.current,
        setFrameCache: (next) => {
          screenFrameCacheRef.current = next;
        },
        // 采集结束后再次确认授权：功能在采集期间被关闭时本轮画面必须作废
        isScreenViewEnabled: () => settingsRef.current.llm.screenViewEnabled,
      });
      if (activeRequestRef.current?.requestId !== requestId) {
        return;
      }
      if (screenOutcome.error) {
        setScreenViewNotice(screenOutcome.error);
      }
      if (requestContext.cancelled) {
        activeRequestRef.current = null;
        streamingTextRef.current = "";
        setStreamingText("");
        setIsStreaming(false);
        return;
      }
      // 兜底：即使采集器没有走到作废分支，只要功能已关闭就清空附件与缓存
      if (!settingsRef.current.llm.screenViewEnabled) {
        for (const message of requestMessages) {
          delete message.images;
        }
        screenFrameCacheRef.current = null;
      }

      try {
        const fullReply = await sendLlmChat({
          requestId,
          petId: targetPetId,
          expectedRevision: requestRevision,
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
          const latestClearGen = clearGenerationRef.current.get(targetPetId);
          if (
            latestClearGen !== undefined &&
            requestClearGeneration !== undefined &&
            latestClearGen > requestClearGeneration
          ) {
            return;
          }
          const assistantMessage: ChatMessage = {
            id: createMessageId(),
            role: "assistant",
            content: resolvedContent,
            createdAt: Date.now(),
          };
          // 先回显已收到的完整回复，再落盘：落盘失败不应让整轮回复凭空消失
          if (currentPetIdRef.current === targetPetId) {
            const optimistic = [...messagesRef.current, assistantMessage];
            messagesRef.current = optimistic;
            setMessages(optimistic);
          }
          try {
            // 追加由后端在同一事务内完成（读 → 去重 → 裁剪 → 写），并发窗口不会互相覆盖
            const appended = await appendChatMessages(
              targetPetId,
              [assistantMessage],
              requestClearGeneration
            );
            updateHistorySyncCursor(
              targetPetId,
              appended.revision,
              appended.clearGeneration
            );
            if (currentPetIdRef.current === targetPetId) {
              messagesRef.current = appended.messages;
              setMessages(appended.messages);
            }
          } catch (error: unknown) {
            // 落盘失败属于非致命提示（完整回复已展示），不得遮挡正文或误挂「重试上一条」
            if (currentPetIdRef.current === targetPetId) {
              setScreenViewNotice(
                `回复已显示，但未能写入本地聊天记录：${normalizeChatErrorText(error)}`
              );
            }
          }
          // 正文已完整但后端给出了非致命提示（例如回复超长被截断），走轻提示条展现
          if (requestContext.streamError && currentPetIdRef.current === targetPetId) {
            setScreenViewNotice(requestContext.streamError);
          }
        } else if (!wasCancelled && requestContext.streamError) {
          setErrorText(requestContext.streamError);
        }
      } catch (error: unknown) {
        // 严格要求当前仍为发起该请求的上下文与 requestId：防止 A -> B -> A 快速切角后旧请求污染新会话
        if (
          currentPetIdRef.current !== targetPetId ||
          activeRequestRef.current?.requestId !== requestId
        ) {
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
            const latestClearGen = clearGenerationRef.current.get(targetPetId);
            if (
              latestClearGen !== undefined &&
              requestClearGeneration !== undefined &&
              latestClearGen > requestClearGeneration
            ) {
              return;
            }
            const partialMessage: ChatMessage = {
              id: createMessageId(),
              role: "assistant",
              content: partialContent,
              createdAt: Date.now(),
            };
            if (currentPetIdRef.current === targetPetId) {
              const optimistic = [...messagesRef.current, partialMessage];
              messagesRef.current = optimistic;
              setMessages(optimistic);
            }
            try {
              const appended = await appendChatMessages(
                targetPetId,
                [partialMessage],
                requestClearGeneration
              );
              updateHistorySyncCursor(
                targetPetId,
                appended.revision,
                appended.clearGeneration
              );
              if (currentPetIdRef.current === targetPetId) {
                messagesRef.current = appended.messages;
                setMessages(appended.messages);
              }
            } catch {
              // 中断后的半截回复仅作参考，落盘失败不再追加提示
            }
          }
          return;
        }

        setErrorText(streamError || normalizeChatErrorText(error));
      }
    },
    [cancelPendingDeltaFlush, updateHistorySyncCursor]
  );

  const handleSendText = useCallback(
    async (rawContent: string) => {
      const content = rawContent.trim();
      if (!content || isStreaming || sendingLockRef.current || !isLlmReady) {
        return;
      }
      sendingLockRef.current = true;
      isNearBottomRef.current = true;
      const targetPetId = currentPetIdRef.current;
      const expectedClearGeneration = clearGenerationRef.current.get(targetPetId);
      try {
        const userMessage: ChatMessage = {
          id: createMessageId(),
          role: "user",
          content,
          createdAt: Date.now(),
        };
        // 追加由后端在同一事务内完成（读 → 去重 → 裁剪 → 写），
        // 两个窗口并发发送时不会再拿各自的旧快照互相覆盖
        const appended = await appendChatMessages(
          targetPetId,
          [userMessage],
          expectedClearGeneration
        );
        updateHistorySyncCursor(
          targetPetId,
          appended.revision,
          appended.clearGeneration
        );
        if (currentPetIdRef.current !== targetPetId) {
          return;
        }
        messagesRef.current = appended.messages;
        setMessages(appended.messages);
        if (appended.discardedStale) {
          return;
        }
        draftByPetRef.current[targetPetId] = "";
        setInputText("");
        void executeChatRequest(
          targetPetId,
          appended.messages,
          appended.clearGeneration ?? expectedClearGeneration
        );
      } catch (error: unknown) {
        // 写入失败时保留输入草稿，避免用户重打的这条消息直接丢失
        setErrorText(`发送失败：${normalizeChatErrorText(error)}`);
      } finally {
        sendingLockRef.current = false;
      }
    },
    [executeChatRequest, isLlmReady, isStreaming, updateHistorySyncCursor]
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
    const targetPetId = currentPetIdRef.current;
    const lastMessage = currentHistory[currentHistory.length - 1];
    if (lastMessage.role === "user") {
      isNearBottomRef.current = true;
      void executeChatRequest(
        targetPetId,
        currentHistory,
        clearGenerationRef.current.get(targetPetId)
      );
      return;
    }
    // 若最后一条不是用户消息，提取最近一条用户提问作为新一轮续聊
    const lastUserMessage = [...currentHistory].reverse().find((item) => item.role === "user");
    if (lastUserMessage) {
      void handleSendText(lastUserMessage.content);
    }
  }, [executeChatRequest, handleSendText, isLlmReady, isStreaming]);

  const handleClearHistory = useCallback(async () => {
    if (isStreaming) {
      return;
    }
    const targetPetId = currentPetIdRef.current;
    try {
      const cleared = await clearChatHistory(targetPetId);
      // 同步立即推进修订号与清空代次游标，防止清空后立刻发送被当成上一代次过期消息丢弃
      updateHistorySyncCursor(targetPetId, cleared.revision, cleared.clearGeneration);
      historyLoadSeqRef.current += 1;
      if (currentPetIdRef.current !== targetPetId) {
        return;
      }
      messagesRef.current = [];
      setMessages([]);
      setErrorText(null);
      textareaRef.current?.focus();
    } catch (error: unknown) {
      if (currentPetIdRef.current === targetPetId) {
        setErrorText(`清空对话记录失败：${normalizeChatErrorText(error)}`);
      }
    }
  }, [isStreaming, updateHistorySyncCursor]);

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      void handleSendText(inputText);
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

      <main
        ref={messagesContainerRef}
        className="chat-messages"
        aria-live="polite"
        onScroll={handleMessagesScroll}
      >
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

        {screenViewNotice && (
          <div className="chat-screen-notice" role="status">
            <span className="chat-screen-notice-text">{screenViewNotice}</span>
            <button
              type="button"
              className="chat-btn chat-btn-ghost"
              onClick={() => setScreenViewNotice(null)}
            >
              知道了
            </button>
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
                  ? settings.llm.screenViewEnabled
                    ? "可以说「看看我的屏幕」让我看一眼"
                    : "保留最近 60 条历史"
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

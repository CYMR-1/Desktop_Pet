import { forwardRef, useEffect, useRef, type KeyboardEvent } from "react";

interface SpeechBubbleProps {
  text: string | null;
  onDismiss?: () => void;
  chatOpen: boolean;
  petName: string;
  llmConfigured: boolean;
  llmEnabled: boolean;
  lastUserText: string;
  replyText: string;
  streaming: boolean;
  errorText: string | null;
  inputValue: string;
  onInputChange: (value: string) => void;
  onOpenChatBubble: () => void;
  onCloseChatBubble: () => void;
  onExpandChatWindow: () => void;
  onOpenAiSettings: () => void;
  onSend: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

/** 宠物互动台词气泡组件（支持普通台词展示与桌面气泡直接聊天双模式） */
export const SpeechBubble = forwardRef<HTMLDivElement, SpeechBubbleProps>(
  function SpeechBubble(
    {
      text,
      onDismiss,
      chatOpen,
      petName,
      llmConfigured,
      llmEnabled,
      lastUserText,
      replyText,
      streaming,
      errorText,
      inputValue,
      onInputChange,
      onOpenChatBubble,
      onCloseChatBubble,
      onExpandChatWindow,
      onOpenAiSettings,
      onSend,
      onCancel,
      onRetry,
    },
    ref
  ) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    const replyScrollRef = useRef<HTMLDivElement | null>(null);

    // 展开气泡聊天后自动聚焦输入框，方便用户直接键入
    useEffect(() => {
      if (!chatOpen) {
        return;
      }
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 30);
      return () => window.clearTimeout(timer);
    }, [chatOpen]);

    // 流式输出或回复内容变化时自动滚动到底部
    useEffect(() => {
      if (!chatOpen || !replyScrollRef.current) {
        return;
      }
      replyScrollRef.current.scrollTop = replyScrollRef.current.scrollHeight;
    }, [chatOpen, lastUserText, replyText, streaming, errorText]);

    if (!chatOpen) {
      if (!text) {
        return null;
      }

      return (
        <div
          ref={ref}
          className="speech-bubble"
          role="status"
          aria-live="polite"
          title={onDismiss ? "点击收起" : undefined}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onDismiss}
        >
          <span className="speech-bubble-text">{text}</span>
          <button
            type="button"
            className="speech-bubble-reply-trigger"
            title="在气泡中发消息"
            aria-label="在气泡中发消息"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onOpenChatBubble();
            }}
          >
            💬
          </button>
        </div>
      );
    }

    const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseChatBubble();
        return;
      }
      // 严格排除输入法合成回车（isComposing / keyCode 229）
      if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (!streaming && llmConfigured && inputValue.trim().length > 0) {
          onSend();
        }
      }
    };

    const canSend = llmConfigured && !streaming && inputValue.trim().length > 0;

    return (
      <div
        ref={ref}
        className="speech-bubble is-chat-open"
        role="dialog"
        aria-label={`${petName} 气泡聊天`}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      >
        <div className="speech-bubble-chat-header">
          <span className="speech-bubble-chat-title">
            <span
              className={`speech-bubble-chat-dot ${streaming ? "is-streaming" : ""}`}
              aria-hidden="true"
            />
            <span>{petName} · 气泡聊天</span>
          </span>
          <div className="speech-bubble-chat-actions">
            <button
              type="button"
              className="speech-bubble-icon-btn"
              title="展开完整对话窗口"
              aria-label="展开完整对话窗口"
              onClick={onExpandChatWindow}
            >
              ↗
            </button>
            <button
              type="button"
              className="speech-bubble-icon-btn"
              title="关闭气泡聊天"
              aria-label="关闭气泡聊天"
              onClick={onCloseChatBubble}
            >
              ×
            </button>
          </div>
        </div>

        <div ref={replyScrollRef} className="speech-bubble-reply" aria-live="polite">
          {!llmConfigured ? (
            <div className="speech-bubble-setup">
              <p className="speech-bubble-setup-text">
                {!llmEnabled
                  ? "AI 对话尚未开启，请先前往设置启用并填写接口参数。"
                  : "尚未填写完整的 Base URL 或模型名称。"}
              </p>
              <button
                type="button"
                className="speech-bubble-action-btn"
                onClick={onOpenAiSettings}
              >
                前往 AI 设置
              </button>
            </div>
          ) : (
            <>
              {lastUserText && (
                <div className="speech-bubble-user-preview" title={lastUserText}>
                  我：{lastUserText}
                </div>
              )}
              {errorText ? (
                <div className="speech-bubble-error" role="alert">
                  <span className="speech-bubble-error-text">{errorText}</span>
                  {lastUserText && (
                    <button
                      type="button"
                      className="speech-bubble-retry-btn"
                      onClick={onRetry}
                    >
                      重试
                    </button>
                  )}
                </div>
              ) : streaming ? (
                <div className="speech-bubble-reply-body">
                  {replyText || "正在思考"}
                  <span className="speech-bubble-cursor" aria-hidden="true" />
                </div>
              ) : replyText ? (
                <div className="speech-bubble-reply-body">{replyText}</div>
              ) : text ? (
                <div className="speech-bubble-reply-body is-muted">{text}</div>
              ) : (
                <div className="speech-bubble-reply-body is-muted">
                  和 {petName} 直接聊两句吧～
                </div>
              )}
            </>
          )}
        </div>

        <div className="speech-bubble-composer">
          <input
            ref={inputRef}
            type="text"
            className="speech-bubble-input"
            value={inputValue}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={llmConfigured ? `对 ${petName} 说点什么…` : "请先前往 AI 设置"}
            disabled={!llmConfigured || streaming}
          />
          {streaming ? (
            <button
              type="button"
              className="speech-bubble-send-btn is-stop"
              onClick={onCancel}
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              className="speech-bubble-send-btn"
              disabled={!canSend}
              onClick={onSend}
            >
              发送
            </button>
          )}
        </div>
      </div>
    );
  }
);

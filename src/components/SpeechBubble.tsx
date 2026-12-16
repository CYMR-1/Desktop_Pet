import { forwardRef, useEffect, useRef, type KeyboardEvent } from "react";
import type { ActiveReminderNotice } from "../core/types";

interface SpeechBubbleProps {
  text: string | null;
  onDismiss?: () => void;
  /** 正在桌面展示的陪伴提醒条目 */
  reminderNotice?: ActiveReminderNotice | null;
  onAcknowledgeReminder?: () => void;
  onSnoozeReminder?: () => void;
  chatOpen: boolean;
  petName: string;
  llmConfigured: boolean;
  llmEnabled: boolean;
  replyText: string;
  streaming: boolean;
  errorText: string | null;
  /** 非致命提示文本（例如看屏回退纯文本、超长截断或历史落盘告警），独立展示且不遮挡回复 */
  noticeText?: string | null;
  onDismissNotice?: () => void;
  /** 启动期目录版本不一致或配置读取失败告警，独立于普通台词气泡，防止切角后被覆盖 */
  startupWarning?: string | null;
  onDismissStartupWarning?: () => void;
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

/** 宠物互动台词气泡组件（普通态与聊天态统一采用深色半透明圆角胶囊风格） */
export const SpeechBubble = forwardRef<HTMLDivElement, SpeechBubbleProps>(
  function SpeechBubble(
    {
      text,
      onDismiss,
      reminderNotice = null,
      onAcknowledgeReminder,
      onSnoozeReminder,
      chatOpen,
      petName,
      llmConfigured,
      llmEnabled,
      replyText,
      streaming,
      errorText,
      noticeText,
      onDismissNotice,
      startupWarning,
      onDismissStartupWarning,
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

    // 流式输出、回复内容或提示文本变化时自动滚动到底部
    useEffect(() => {
      if (!chatOpen || !replyScrollRef.current) {
        return;
      }
      replyScrollRef.current.scrollTop = replyScrollRef.current.scrollHeight;
    }, [chatOpen, replyText, streaming, errorText, noticeText, startupWarning]);

    if (!chatOpen) {
      if (startupWarning) {
        return (
          <div
            ref={ref}
            className="speech-bubble is-warning"
            role="alert"
            title={onDismissStartupWarning ? "点击收起告警" : undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onDismissStartupWarning}
          >
            <span className="speech-bubble-text">{startupWarning}</span>
            <button
              type="button"
              className="speech-bubble-circle-btn speech-bubble-reply-trigger"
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

      if (reminderNotice) {
        return (
          <div
            ref={ref}
            className="speech-bubble is-reminder"
            role="status"
            aria-live="polite"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="speech-bubble-reminder-body">
              <div className="speech-bubble-reminder-header">
                <span className="speech-bubble-reminder-badge">
                  {reminderNotice.title}
                </span>
              </div>
              <span className="speech-bubble-text">{reminderNotice.line}</span>
              <div className="speech-bubble-reminder-actions">
                <button
                  type="button"
                  className="speech-bubble-pill-btn is-accent"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onAcknowledgeReminder?.();
                  }}
                >
                  知道了
                </button>
                <button
                  type="button"
                  className="speech-bubble-pill-btn"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSnoozeReminder?.();
                  }}
                >
                  延后 5 分钟
                </button>
              </div>
            </div>
          </div>
        );
      }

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
            className="speech-bubble-circle-btn speech-bubble-reply-trigger"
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
    const activeNotice = noticeText || startupWarning || null;
    const handleDismissActiveNotice = () => {
      if (noticeText) {
        onDismissNotice?.();
      } else if (startupWarning) {
        onDismissStartupWarning?.();
      }
    };

    return (
      <div
        ref={ref}
        className="speech-bubble-stack"
        role="dialog"
        aria-label={`${petName} 气泡聊天`}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      >
        <div className="speech-bubble speech-bubble-reply-capsule">
          <div ref={replyScrollRef} className="speech-bubble-reply" aria-live="polite">
            {!llmConfigured ? (
              <div className="speech-bubble-inline-action">
                <span className="speech-bubble-muted">
                  {!llmEnabled
                    ? "尚未开启 AI 对话，请先前往设置启用。"
                    : "尚未填写 Base URL 或模型名称。"}
                </span>
                <button
                  type="button"
                  className="speech-bubble-pill-btn"
                  onClick={onOpenAiSettings}
                >
                  AI 设置
                </button>
              </div>
            ) : errorText ? (
              <div className="speech-bubble-inline-action" role="alert">
                <span className="speech-bubble-error-text">{errorText}</span>
                <button
                  type="button"
                  className="speech-bubble-pill-btn is-danger"
                  onClick={onRetry}
                >
                  重试
                </button>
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
                对 {petName} 说点什么…
              </div>
            )}
            {activeNotice && (
              <div className="speech-bubble-notice" role="status">
                <span className="speech-bubble-notice-text">{activeNotice}</span>
                <button
                  type="button"
                  className="speech-bubble-notice-close"
                  title="知道了"
                  aria-label="收起提示"
                  onClick={handleDismissActiveNotice}
                >
                  ×
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="speech-bubble-circle-btn"
            title="展开完整对话窗口"
            aria-label="展开完整对话窗口"
            onClick={onExpandChatWindow}
          >
            ↗
          </button>
        </div>

        <div className="speech-bubble-input-capsule">
          <input
            ref={inputRef}
            type="text"
            className="speech-bubble-input"
            value={inputValue}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={llmConfigured ? `对 ${petName} 说点什么…` : "请先配置 AI"}
            disabled={!llmConfigured || streaming}
          />
          <div className="speech-bubble-capsule-actions">
            {streaming ? (
              <button
                type="button"
                className="speech-bubble-circle-btn is-stop"
                title="停止生成"
                aria-label="停止生成"
                onClick={onCancel}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                  <rect x="2" y="2" width="6" height="6" rx="1" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                className="speech-bubble-circle-btn is-send"
                title="发送"
                aria-label="发送"
                disabled={!canSend}
                onClick={onSend}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M8 12.5V3.5M8 3.5L4 7.5M8 3.5L12 7.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="speech-bubble-circle-btn"
              title="关闭"
              aria-label="关闭气泡聊天"
              onClick={onCloseChatBubble}
            >
              ×
            </button>
          </div>
        </div>
      </div>
    );
  }
);

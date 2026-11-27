import { forwardRef } from "react";

interface SpeechBubbleProps {
  text: string | null;
}

/** 宠物互动台词气泡组件（预留后续 LLM 对话回复扩展） */
export const SpeechBubble = forwardRef<HTMLDivElement, SpeechBubbleProps>(
  function SpeechBubble({ text }, ref) {
    if (!text) {
      return null;
    }

    return (
      <div ref={ref} className="speech-bubble" role="status" aria-live="polite">
        <span className="speech-bubble-text">{text}</span>
      </div>
    );
  }
);

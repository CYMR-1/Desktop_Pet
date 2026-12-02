import { useEffect, useState } from "react";

export interface InlineConfirmButtonProps {
  /** 初始触发按钮文案 */
  triggerLabel: string;
  /** 二次确认提示文案 */
  confirmPrompt: string;
  /** 确认按钮文案 */
  confirmLabel: string;
  /** 取消按钮文案 */
  cancelLabel?: string;
  /** 异步执行中按钮文案 */
  loadingLabel?: string;
  /** 是否正在执行 */
  loading?: boolean;
  /** 是否禁用 */
  disabled?: boolean;
  /** 按钮视觉风格 */
  variant?: "danger" | "default";
  /** 确认回调 */
  onConfirm: () => void | Promise<void>;
}

/** 支持 Esc 快速取消的内联二次确认按钮 */
export function InlineConfirmButton({
  triggerLabel,
  confirmPrompt,
  confirmLabel,
  cancelLabel = "取消",
  loadingLabel = "处理中...",
  loading = false,
  disabled = false,
  variant = "danger",
  onConfirm,
}: InlineConfirmButtonProps) {
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !loading) {
        setConfirming(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirming, loading]);

  if (!confirming) {
    return (
      <button
        type="button"
        className={`settings-btn ${variant === "danger" ? "settings-btn-danger" : ""}`}
        disabled={disabled || loading}
        onClick={() => setConfirming(true)}
      >
        {triggerLabel}
      </button>
    );
  }

  return (
    <div className="settings-inline-confirm">
      <span className="settings-inline-confirm-text">{confirmPrompt}</span>
      <button
        type="button"
        className={`settings-btn ${
          variant === "danger" ? "settings-btn-danger-solid" : "settings-btn-primary"
        }`}
        disabled={disabled || loading}
        onClick={() => {
          void Promise.resolve(onConfirm()).finally(() => {
            setConfirming(false);
          });
        }}
      >
        {loading ? loadingLabel : confirmLabel}
      </button>
      <button
        type="button"
        className="settings-btn settings-btn-ghost"
        disabled={loading}
        onClick={() => setConfirming(false)}
      >
        {cancelLabel}
      </button>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ShortcutRecorderProps {
  /** 快捷键动作名称（用于无障碍标签） */
  actionLabel: string;
  /** 当前已绑定的快捷键字符串 */
  value: string;
  /** 该动作的默认快捷键字符串 */
  defaultValue: string;
  /** 本页重复冲突时显示的目标动作名称 */
  conflictLabel?: string | null;
  /** 后端系统级热键注册错误信息 */
  statusError?: string | null;
  /** 是否禁用录制与清除操作 */
  disabled?: boolean;
  /** 绑定变更回调（清空时传入空字符串） */
  onChange: (nextValue: string) => void;
  /** 录制状态变更回调（用于通知后端暂停全局热键拦截） */
  onRecordingChange?: (recording: boolean) => void;
}

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

const NAMED_PRIMARY_CODES = new Set([
  "Space",
  "Tab",
  "Enter",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Insert",
]);

/** 将浏览器 KeyboardEvent.code 映射为跨端统一的快捷键主键标识 */
function mapEventCodeToPrimaryKey(
  code: string
): { key: string; isFunctionKey: boolean } | null {
  const letterMatch = /^Key([A-Z])$/.exec(code);
  if (letterMatch) {
    return { key: letterMatch[1], isFunctionKey: false };
  }

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) {
    return { key: digitMatch[1], isFunctionKey: false };
  }

  if (/^F([1-9]|1[0-2])$/.test(code)) {
    return { key: code, isFunctionKey: true };
  }

  if (NAMED_PRIMARY_CODES.has(code)) {
    return { key: code, isFunctionKey: false };
  }

  return null;
}

/** 通用全局快捷键录制组件 */
export function ShortcutRecorder({
  actionLabel,
  value,
  defaultValue,
  conflictLabel = null,
  statusError = null,
  disabled = false,
  onChange,
  onRecordingChange,
}: ShortcutRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [captureHint, setCaptureHint] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const recordingRef = useRef(false);
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;

  const stopRecording = useCallback(() => {
    setCaptureHint(null);
    if (!recordingRef.current) {
      return;
    }
    recordingRef.current = false;
    setRecording(false);
    onRecordingChangeRef.current?.(false);
  }, []);

  const startRecording = useCallback(() => {
    if (disabled) {
      return;
    }
    setCaptureHint(null);
    if (!recordingRef.current) {
      recordingRef.current = true;
      setRecording(true);
      onRecordingChangeRef.current?.(true);
    }
    triggerRef.current?.focus();
  }, [disabled]);

  // 禁用状态生效时立即退出录制并恢复全局热键
  useEffect(() => {
    if (disabled) {
      stopRecording();
    }
  }, [disabled, stopRecording]);

  // 录制期间若窗口失焦（例如切换至其他应用），自动取消录制并恢复热键
  useEffect(() => {
    if (!recording) {
      return;
    }
    const handleWindowBlur = () => {
      stopRecording();
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [recording, stopRecording]);

  // 组件卸载时兜底恢复全局热键监听
  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        recordingRef.current = false;
        onRecordingChangeRef.current?.(false);
      }
    };
  }, []);

  const keyTokens = useMemo(
    () =>
      value
        .split("+")
        .map((token) => token.trim())
        .filter(Boolean),
    [value]
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!recording || disabled) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const { code } = event;
    if (code === "Escape") {
      stopRecording();
      return;
    }

    const modifiers: string[] = [];
    if (event.ctrlKey) {
      modifiers.push("Ctrl");
    }
    if (event.altKey) {
      modifiers.push("Alt");
    }
    if (event.shiftKey) {
      modifiers.push("Shift");
    }
    if (event.metaKey) {
      modifiers.push("Super");
    }

    const hasModifier = modifiers.length > 0;

    // 无修饰键按下 Backspace 或 Delete 时清空当前绑定
    if (!hasModifier && (code === "Backspace" || code === "Delete")) {
      stopRecording();
      onChange("");
      return;
    }

    // 仅按下修饰键时继续等待主键输入
    if (MODIFIER_CODES.has(code)) {
      setCaptureHint(null);
      return;
    }

    const mapped = mapEventCodeToPrimaryKey(code);
    if (!mapped) {
      setCaptureHint("暂不支持该按键，请使用字母、数字、F1-F12 或方向/导航键");
      return;
    }

    if (!mapped.isFunctionKey && !hasModifier) {
      setCaptureHint("普通按键需搭配至少一个修饰键（Ctrl / Alt / Shift / Super）");
      return;
    }

    const nextAccelerator = [...modifiers, mapped.key].join("+");
    stopRecording();
    onChange(nextAccelerator);
  };

  const handleClear = () => {
    if (disabled) {
      return;
    }
    stopRecording();
    onChange("");
  };

  const hasError = Boolean(conflictLabel || statusError);
  const recorderClassName = [
    "shortcut-recorder",
    recording ? "is-recording" : "",
    disabled ? "is-disabled" : "",
    hasError ? "has-error" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={recorderClassName}>
      <div className="shortcut-recorder-controls">
        <button
          ref={triggerRef}
          type="button"
          className="shortcut-recorder-trigger"
          disabled={disabled}
          title={defaultValue ? `默认快捷键：${defaultValue}` : undefined}
          aria-label={`${actionLabel}快捷键，当前为${keyTokens.length > 0 ? keyTokens.join("+") : "未设置"}，点击开始录制`}
          onClick={startRecording}
          onKeyDown={handleKeyDown}
          onBlur={stopRecording}
        >
          {recording ? (
            <span className="shortcut-recorder-prompt">按下组合键… Esc 取消</span>
          ) : keyTokens.length > 0 ? (
            <span className="settings-kbd-group">
              {keyTokens.map((token, index) => (
                <span key={`${token}-${index}`} className="settings-kbd-item">
                  {index > 0 && <span className="settings-kbd-plus">+</span>}
                  <kbd className="settings-kbd">{token}</kbd>
                </span>
              ))}
            </span>
          ) : (
            <span className="shortcut-recorder-empty">未设置</span>
          )}
        </button>

        <button
          type="button"
          className="settings-btn settings-btn-ghost settings-btn-compact"
          disabled={disabled || keyTokens.length === 0}
          onClick={handleClear}
        >
          清除
        </button>
      </div>

      {conflictLabel ? (
        <div className="shortcut-recorder-hint is-error">
          该快捷键与「{conflictLabel}」冲突
        </div>
      ) : statusError ? (
        <div className="shortcut-recorder-hint is-error">{statusError}</div>
      ) : recording && captureHint ? (
        <div className="shortcut-recorder-hint is-warn">{captureHint}</div>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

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
  /** 录制状态变更回调（返回 false 或抛错表示后端暂停热键失败，应立即终止录制） */
  onRecordingChange?: (recording: boolean) => boolean | Promise<boolean> | void;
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
  const hintId = useId();
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [captureHint, setCaptureHint] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  const recordingRef = useRef(false);
  const startingRef = useRef(false);
  const blurredDuringStartRef = useRef(false);
  const onRecordingChangeRef = useRef(onRecordingChange);

  disabledRef.current = disabled;
  onRecordingChangeRef.current = onRecordingChange;

  const notifyRecordingStopped = useCallback(() => {
    const callback = onRecordingChangeRef.current;
    if (!callback) {
      return;
    }
    try {
      const result = callback(false);
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).catch(() => {
          // 忽略恢复热键时的异步异常，由上层统一处理提示
        });
      }
    } catch {
      // 忽略恢复热键时的同步异常
    }
  }, []);

  const stopRecording = useCallback(() => {
    setCaptureHint(null);
    if (startingRef.current) {
      blurredDuringStartRef.current = true;
    }
    if (!recordingRef.current) {
      return;
    }
    recordingRef.current = false;
    setRecording(false);
    notifyRecordingStopped();
  }, [notifyRecordingStopped]);

  const startRecording = useCallback(async () => {
    if (disabledRef.current || recordingRef.current || startingRef.current) {
      return;
    }

    setCaptureHint(null);
    startingRef.current = true;
    blurredDuringStartRef.current = false;
    setStarting(true);
    triggerRef.current?.focus();

    let pauseConfirmed = true;
    if (onRecordingChangeRef.current) {
      try {
        const result = await onRecordingChangeRef.current(true);
        if (result === false) {
          pauseConfirmed = false;
        }
      } catch {
        pauseConfirmed = false;
      }
    }

    startingRef.current = false;
    if (mountedRef.current) {
      setStarting(false);
    }

    // 暂停确认失败时立即取消，绝不进入录制态或继续收键
    if (!pauseConfirmed) {
      recordingRef.current = false;
      if (mountedRef.current) {
        setRecording(false);
      }
      return;
    }

    // 等待暂停期间组件若已卸载、禁用或失焦，立刻通知恢复热键并取消进入录制态
    if (!mountedRef.current || disabledRef.current || blurredDuringStartRef.current) {
      recordingRef.current = false;
      if (mountedRef.current) {
        setRecording(false);
      }
      notifyRecordingStopped();
      return;
    }

    recordingRef.current = true;
    setRecording(true);
    triggerRef.current?.focus();
  }, [notifyRecordingStopped]);

  // 禁用状态生效时立即退出录制并恢复全局热键
  useEffect(() => {
    if (disabled) {
      stopRecording();
    }
  }, [disabled, stopRecording]);

  // 录制或等待暂停期间若窗口失焦（例如切换至其他应用），自动取消录制并恢复热键
  useEffect(() => {
    if (!recording && !starting) {
      return;
    }
    const handleWindowBlur = () => {
      stopRecording();
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [recording, starting, stopRecording]);

  // 组件卸载时兜底恢复全局热键监听
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (startingRef.current) {
        blurredDuringStartRef.current = true;
      }
      if (recordingRef.current) {
        recordingRef.current = false;
        notifyRecordingStopped();
      }
    };
  }, [notifyRecordingStopped]);

  const keyTokens = useMemo(
    () =>
      value
        .split("+")
        .map((token) => token.trim())
        .filter(Boolean),
    [value]
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!recordingRef.current || disabled) {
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
  const hintMessage = conflictLabel
    ? `该快捷键与「${conflictLabel}」冲突`
    : statusError
      ? statusError
      : recording && captureHint
        ? captureHint
        : null;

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
          aria-describedby={hintMessage ? hintId : undefined}
          aria-invalid={hasError || undefined}
          onClick={() => {
            void startRecording();
          }}
          onKeyDown={handleKeyDown}
          onBlur={stopRecording}
        >
          {recording ? (
            <span className="shortcut-recorder-prompt">按下组合键… Esc 取消</span>
          ) : starting ? (
            <span className="shortcut-recorder-prompt">正在暂停全局热键…</span>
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
          aria-label={`清除${actionLabel}快捷键`}
          disabled={disabled || starting || keyTokens.length === 0}
          onClick={handleClear}
        >
          清除
        </button>
      </div>

      {hintMessage && (
        <div
          id={hintId}
          role={hasError ? "alert" : "status"}
          className={`shortcut-recorder-hint ${hasError ? "is-error" : "is-warn"}`}
        >
          {hintMessage}
        </div>
      )}
    </div>
  );
}

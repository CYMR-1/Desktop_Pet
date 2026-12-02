import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type TextareaHTMLAttributes,
} from "react";

export interface ResizableTextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "style"> {
  /** 默认初始高度（像素） */
  defaultHeight?: number;
  /** 允许调节的最小高度（像素） */
  minHeight?: number;
  /** 允许调节的最大高度（像素） */
  maxHeight?: number;
}

type DragEdge = "top" | "bottom";

function clampHeight(value: number, minHeight: number, maxHeight: number): number {
  const lower = Math.min(minHeight, maxHeight);
  const upper = Math.max(minHeight, maxHeight);
  return Math.min(upper, Math.max(lower, Math.round(value)));
}

/** 支持鼠标从顶部与底部双边拖拽调节高度的多行文本框（双击手柄复位默认高度） */
export function ResizableTextarea({
  defaultHeight = 220,
  minHeight = 140,
  maxHeight = 520,
  className,
  disabled,
  ...textareaProps
}: ResizableTextareaProps) {
  const initialHeight = clampHeight(defaultHeight, minHeight, maxHeight);
  const [height, setHeight] = useState<number>(initialHeight);
  const [activeEdge, setActiveEdge] = useState<DragEdge | null>(null);

  const dragRef = useRef<{
    edge: DragEdge;
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);

  const handlePointerDown = useCallback(
    (edge: DragEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        edge,
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: height,
      };
      setActiveEdge(edge);
    },
    [disabled, height]
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) {
        return;
      }
      const deltaY = event.clientY - drag.startY;
      // 拖动顶边时向上为增高、向下为减高；拖动底边时方向相反
      const rawNext =
        drag.edge === "top" ? drag.startHeight - deltaY : drag.startHeight + deltaY;
      setHeight(clampHeight(rawNext, minHeight, maxHeight));
    },
    [minHeight, maxHeight]
  );

  const finishDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setActiveEdge(null);
  }, []);

  const handleResetHeight = useCallback(() => {
    if (disabled) {
      return;
    }
    setHeight(clampHeight(defaultHeight, minHeight, maxHeight));
  }, [defaultHeight, disabled, minHeight, maxHeight]);

  const wrapperClassName = [
    "settings-resizable-textarea",
    activeEdge !== null ? "is-resizing" : "",
    disabled ? "is-disabled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const inputClassName = ["settings-textarea", "settings-resizable-textarea-input", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperClassName}>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖动顶边调整输入框高度，双击恢复默认高度"
        title="拖动调整高度（双击恢复默认）"
        className={`settings-resize-handle settings-resize-handle-top ${
          activeEdge === "top" ? "is-active" : ""
        }`}
        onPointerDown={handlePointerDown("top")}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onDoubleClick={handleResetHeight}
      >
        <span className="settings-resize-handle-bar" aria-hidden="true" />
      </div>

      <textarea
        {...textareaProps}
        disabled={disabled}
        className={inputClassName}
        style={{ height: `${height}px`, resize: "none" }}
      />

      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖动底边调整输入框高度，双击恢复默认高度"
        title="拖动调整高度（双击恢复默认）"
        className={`settings-resize-handle settings-resize-handle-bottom ${
          activeEdge === "bottom" ? "is-active" : ""
        }`}
        onPointerDown={handlePointerDown("bottom")}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onDoubleClick={handleResetHeight}
      >
        <span className="settings-resize-handle-bar" aria-hidden="true" />
      </div>
    </div>
  );
}

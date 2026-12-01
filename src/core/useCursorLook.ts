import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { PetState } from "./types";
import { isTauriRuntime, subscribeCursorLook } from "./windowController";

/**
 * 视线跟随
 *
 * 桌面端由 Rust 热区轮询推送窗口内光标位置（全屏范围都能看向光标），
 * 浏览器预览没有后台轮询，退化为窗口内 `pointermove` 监听。
 *
 * 两个实现细节是刻意保留的：
 *
 * 1. 偏移写入走 `requestAnimationFrame` 合并 + CSS 变量，避免 16 次/秒的 React 重渲染；
 * 2. 拖拽与打盹期间**只记录不应用**（视线回正中），离开这些状态后立刻按最近一次
 *    光标位置恢复，否则拖拽结束或醒来后会一直直视前方直到用户再次移动鼠标。
 */
export interface CursorLookOptions {
  /** 宠物热区节点（承载 `--gaze-x` / `--gaze-y` CSS 变量） */
  petRef: RefObject<HTMLDivElement | null>;
  /** 当前行为状态：拖拽与打盹时不应用视线偏移 */
  petState: PetState;
}

export function useCursorLook({ petRef, petState }: CursorLookOptions): void {
  const gazeRafRef = useRef<number | null>(null);
  const pendingGazeRef = useRef<{ x: number; y: number } | null>(null);
  /** 最新的窗口内光标坐标（拖拽/打盹结束后立即复用） */
  const lastCursorLocalRef = useRef<{ x: number; y: number } | null>(null);
  const stateRef = useRef<PetState>(petState);
  stateRef.current = petState;

  /** 将归一化视线偏移写入宠物热区的 CSS 变量（rAF 合并，避免高频重渲染） */
  const applyGazeOffset = useCallback((targetX: number, targetY: number) => {
    pendingGazeRef.current = { x: targetX, y: targetY };
    if (gazeRafRef.current !== null) {
      return;
    }
    gazeRafRef.current = window.requestAnimationFrame(() => {
      gazeRafRef.current = null;
      const node = petRef.current;
      const pending = pendingGazeRef.current;
      if (!node || !pending) {
        return;
      }
      node.style.setProperty("--gaze-x", pending.x.toFixed(3));
      node.style.setProperty("--gaze-y", pending.y.toFixed(3));
    });
  }, [petRef]);

  /**
   * 依据窗口内光标坐标计算宠物视线偏移
   * 以头部区域为锚点归一化到 -1 ~ 1，由 CSS 换算为几像素的 translate 微动
   */
  const syncGazeFromCursor = useCallback(
    (localX: number, localY: number) => {
      const node = petRef.current;
      if (!node) {
        return;
      }
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const anchorX = rect.left + rect.width * 0.5;
      const anchorY = rect.top + rect.height * 0.32;
      const clampAxis = (value: number) => Math.max(-1, Math.min(1, value));
      applyGazeOffset(
        clampAxis((localX - anchorX) / (rect.width * 0.62)),
        clampAxis((localY - anchorY) / (rect.height * 0.5))
      );
    },
    [applyGazeOffset, petRef]
  );

  useEffect(() => {
    let disposed = false;
    let unlistenLook: () => void = () => {};

    if (isTauriRuntime()) {
      void subscribeCursorLook((event) => {
        if (disposed) {
          return;
        }
        if (!event.active) {
          lastCursorLocalRef.current = null;
          applyGazeOffset(0, 0);
          return;
        }
        // 始终记录最新坐标：拖拽 / 睡眠期间不应用，但结束后可立即恢复视线
        lastCursorLocalRef.current = { x: event.x, y: event.y };
        if (stateRef.current === "drag" || stateRef.current === "sleep") {
          return;
        }
        syncGazeFromCursor(event.x, event.y);
      }).then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenLook = unlisten;
        }
      });

      const handleWindowBlur = () => applyGazeOffset(0, 0);
      window.addEventListener("blur", handleWindowBlur);
      return () => {
        disposed = true;
        unlistenLook();
        window.removeEventListener("blur", handleWindowBlur);
      };
    }

    const handlePointerMove = (event: PointerEvent) => {
      lastCursorLocalRef.current = { x: event.clientX, y: event.clientY };
      if (stateRef.current === "drag" || stateRef.current === "sleep") {
        return;
      }
      syncGazeFromCursor(event.clientX, event.clientY);
    };
    const handlePointerLeave = () => {
      lastCursorLocalRef.current = null;
      applyGazeOffset(0, 0);
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      disposed = true;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [applyGazeOffset, syncGazeFromCursor]);

  // 拖拽与睡眠时视线回到正中；离开这些状态后按最近一次光标位置立即恢复
  useEffect(() => {
    if (petState === "drag" || petState === "sleep") {
      applyGazeOffset(0, 0);
      return;
    }
    const lastCursor = lastCursorLocalRef.current;
    if (lastCursor) {
      syncGazeFromCursor(lastCursor.x, lastCursor.y);
    }
  }, [applyGazeOffset, petState, syncGazeFromCursor]);

  // 卸载时取消挂起的 rAF，避免组件已经销毁还往旧节点写 CSS 变量
  useEffect(
    () => () => {
      if (gazeRafRef.current !== null) {
        window.cancelAnimationFrame(gazeRafRef.current);
        gazeRafRef.current = null;
      }
    },
    []
  );
}
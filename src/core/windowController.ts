import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { InteractiveRect, PetId } from "./types";

/** 判断当前是否运行在 Tauri 2 桌面容器环境中 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 启动原生无边框窗口拖拽 */
export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await getCurrentWindow().startDragging();
}

/** 上报当前界面中需要拦截鼠标事件的矩形热区 */
export async function updateInteractiveRects(rects: InteractiveRect[]): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("update_interactive_rects", { rects });
}

/** 同步拖拽状态给 Rust 后端，防止拖拽过程中切换鼠标穿透 */
export async function setDraggingState(dragging: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_dragging_state", { dragging });
}

/** 将窗口位置约束到当前显示器工作区内，防止越界 */
export async function clampWindowPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("clamp_window_position");
}

/** 将宠物窗口重置到工作区右下角 */
export async function resetPetPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("reset_pet_position");
}

/** 查询当前窗口是否置顶 */
export async function getAlwaysOnTop(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return getCurrentWindow().isAlwaysOnTop();
}

/** 设置窗口置顶并同步系统托盘勾选状态 */
export async function setAlwaysOnTopEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_always_on_top_enabled", { enabled });
}

/** 设置锁定鼠标穿透并同步系统托盘勾选状态 */
export async function setPassthroughLocked(locked: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_passthrough_locked", { locked });
}

/** 订阅窗口移动事件（用于拖拽结束后边界校正） */
export async function subscribeWindowMoved(onMoved: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return getCurrentWindow().onMoved(() => {
    onMoved();
  });
}

export interface TrayEventHandlers {
  onSwitchPet: (petId: PetId) => void;
  onPassthroughChanged: (locked: boolean) => void;
  onAlwaysOnTopChanged: (enabled: boolean) => void;
}

/** 订阅来自 Rust 系统托盘的控制事件 */
export async function subscribeTrayEvents(handlers: TrayEventHandlers): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const unlistenSwitch = await listen<string>("pet:switch", (event) => {
    if (event.payload === "hutao" || event.payload === "odette") {
      handlers.onSwitchPet(event.payload);
    }
  });

  const unlistenPassthrough = await listen<boolean>("pet:passthrough-changed", (event) => {
    handlers.onPassthroughChanged(Boolean(event.payload));
  });

  const unlistenAlwaysOnTop = await listen<boolean>("pet:always-on-top-changed", (event) => {
    handlers.onAlwaysOnTopChanged(Boolean(event.payload));
  });

  return () => {
    unlistenSwitch();
    unlistenPassthrough();
    unlistenAlwaysOnTop();
  };
}

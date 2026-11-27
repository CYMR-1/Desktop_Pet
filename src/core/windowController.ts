import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntimeEnv, resolvePetAssetUrl } from "./assetUrl";
import { isValidSettingsSection } from "./features";
import { isValidPetId } from "./petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type InteractiveRect,
  type PetId,
  type SettingsPayload,
  type SettingsSection,
  type WalkStepResult,
} from "./types";

export { resolvePetAssetUrl };

const LOCAL_PREVIEW_STORAGE_KEY = "desktop-pet.preview-settings";

/** 判断当前是否运行在 Tauri 2 桌面容器环境中 */
export function isTauriRuntime(): boolean {
  return isTauriRuntimeEnv();
}

function readLocalPreviewSettings(): AppSettings {
  if (typeof window === "undefined") {
    return DEFAULT_APP_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APP_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      llm: {
        ...DEFAULT_APP_SETTINGS.llm,
        ...(parsed.llm ?? {}),
      },
    };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function writeLocalPreviewSettings(settings: AppSettings): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(LOCAL_PREVIEW_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 浏览器预览环境忽略存储受限错误
  }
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

/** 同步右键菜单打开状态给 Rust 后端（打开时聚焦窗口以便点击外部失焦关闭） */
export async function setContextMenuOpen(open: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_context_menu_open", { open });
}

/** 将窗口位置约束到当前显示器工作区内，防止越界 */
export async function clampWindowPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("clamp_window_position");
}

/** 保存主宠物窗口当前桌面坐标（供下次启动恢复） */
export async function saveCurrentPetPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("save_current_pet_position");
}

/** 执行一次自主漫步位移（自动限制在当前显示器工作区内） */
export async function stepPetWalk(
  direction: number,
  stepLogicalPx: number
): Promise<WalkStepResult> {
  if (!isTauriRuntime()) {
    return { moved: false, hitEdge: false, direction };
  }
  return invoke<WalkStepResult>("step_pet_walk", { direction, stepLogicalPx });
}

/** 将宠物窗口重置到工作区右下角 */
export async function resetPetPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("reset_pet_position");
}

/** 切换主宠物窗口显示或隐藏，返回切换后的可见状态 */
export async function togglePetVisibility(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("toggle_pet_visibility");
}

/** 查询主宠物窗口当前是否可见 */
export async function getPetVisibility(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("get_pet_visibility");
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

/** 设置锁定桌面位置并同步系统托盘勾选状态 */
export async function setLockPosition(locked: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_lock_position", { locked });
}

/** 设置自主漫步开关并同步系统托盘勾选状态 */
export async function setAutoWalkEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_auto_walk_enabled", { enabled });
}

/** 在 Windows 资源管理器中打开配置文件所在目录 */
export async function openConfigDir(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("open_config_dir");
}

/** 切换并持久化当前宠物角色 */
export async function setCurrentPet(petId: PetId): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const next = { ...readLocalPreviewSettings(), petId };
    writeLocalPreviewSettings(next);
    return next;
  }
  return invoke<AppSettings>("set_current_pet", { petId });
}

/** 打开或聚焦独立设置窗口，并支持直达指定分区 */
export async function openSettingsWindow(section?: SettingsSection): Promise<void> {
  if (!isTauriRuntime()) {
    const targetUrl = section
      ? `?window=settings&section=${encodeURIComponent(section)}`
      : "?window=settings";
    window.open(targetUrl, "desktop-pet-settings", "width=780,height=560");
    return;
  }
  await invoke("open_settings_window", { section: section ?? null });
}

/** 安全关闭（隐藏）独立设置窗口 */
export async function closeSettingsWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("close_settings_window");
}

/** 安全退出整个 Desktop Pet 应用程序 */
export async function exitApp(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("exit_app");
}

/** 获取当前配置与版本、配置路径元信息 */
export async function getSettings(): Promise<SettingsPayload> {
  if (!isTauriRuntime()) {
    return {
      settings: readLocalPreviewSettings(),
      appVersion: "0.3.0",
      configPath: "浏览器本地预览（localStorage）",
    };
  }
  return invoke<SettingsPayload>("get_settings");
}

/** 保存并立即生效应用设置 */
export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    writeLocalPreviewSettings(settings);
    return settings;
  }
  return invoke<AppSettings>("save_settings", { settings });
}

/** 恢复默认设置 */
export async function resetSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    writeLocalPreviewSettings(DEFAULT_APP_SETTINGS);
    return DEFAULT_APP_SETTINGS;
  }
  return invoke<AppSettings>("reset_settings");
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

/** 订阅来自 Rust 后端的配置变更广播 */
export async function subscribeSettingsChanged(
  onChange: (settings: AppSettings) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<AppSettings>("pet:settings-changed", (event) => {
    onChange(event.payload);
  });
}

/** 订阅主宠物窗口可见状态变化事件 */
export async function subscribePetVisibilityChanged(
  onChange: (visible: boolean) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<boolean>("pet:visibility-changed", (event) => {
    onChange(Boolean(event.payload));
  });
}

/** 订阅来自 Rust 后端的设置窗口分区跳转事件 */
export async function subscribeSettingsNavigate(
  onNavigate: (section: SettingsSection) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<string>("pet:settings-navigate", (event) => {
    if (isValidSettingsSection(event.payload)) {
      onNavigate(event.payload);
    }
  });
}

/** 订阅主宠物窗口失焦事件（用于点击窗口外部时自动关闭右键菜单） */
export async function subscribeWindowBlurred(onBlur: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen("pet:window-blurred", () => {
    onBlur();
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
    if (isValidPetId(event.payload)) {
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

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettingsPatch,
  type ShortcutActionId,
  type ShortcutSettings,
  type ShortcutStatusItem,
} from "../../../core/types";
import {
  getShortcutStatuses,
  setShortcutsPaused,
} from "../../../core/windowController";
import {
  ShortcutPauseCoordinator,
  findDuplicateShortcutConflicts,
  findShortcutConflict,
  normalizeShortcutForConflict,
  type ShortcutCoordinatorTransport,
} from "./shortcutCoordinator";

export interface UseShortcutControllerOptions {
  shortcuts: ShortcutSettings;
  isActiveSection: boolean;
  onPatchSettings: (patch: AppSettingsPatch) => void;
  onNotify?: (message: string) => void;
  transport?: ShortcutCoordinatorTransport;
}

export interface ShortcutController {
  enabled: boolean;
  bindings: ShortcutSettings["bindings"];
  statuses: Partial<Record<ShortcutActionId, ShortcutStatusItem>>;
  duplicateConflicts: Partial<Record<ShortcutActionId, string>>;
  paused: boolean;
  resumeFailed: boolean;
  pauseError: string | null;
  setEnabled: (enabled: boolean) => void;
  setBinding: (action: ShortcutActionId, nextValue: string) => void;
  setRecording: (action: ShortcutActionId, recording: boolean) => Promise<boolean>;
  restoreDefaults: () => void;
  refreshStatuses: () => Promise<void>;
  retryResume: () => Promise<boolean>;
}

const DEFAULT_TRANSPORT: ShortcutCoordinatorTransport = {
  getShortcutStatuses,
  setShortcutsPaused,
};

/**
 * 快捷键设置控制器 Hook
 *
 * 包装 `ShortcutPauseCoordinator`：串行化暂停/恢复、按 `action + combo + generation`
 * 匹配注册状态、规范化冲突拦截，并在离开分区或卸载时兜底恢复全局热键。
 */
export function useShortcutController(
  options: UseShortcutControllerOptions
): ShortcutController {
  const {
    shortcuts,
    isActiveSection,
    onPatchSettings,
    onNotify,
    transport = DEFAULT_TRANSPORT,
  } = options;

  const coordinatorRef = useRef<ShortcutPauseCoordinator | null>(null);
  if (coordinatorRef.current === null) {
    coordinatorRef.current = new ShortcutPauseCoordinator(transport);
  }
  const coordinator = coordinatorRef.current;

  const shortcutsRef = useRef(shortcuts);
  const onPatchRef = useRef(onPatchSettings);
  const onNotifyRef = useRef(onNotify);
  shortcutsRef.current = shortcuts;
  onPatchRef.current = onPatchSettings;
  onNotifyRef.current = onNotify;

  const coordinatorState = useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getState,
    coordinator.getState
  );

  // 进入快捷键分区时刷新注册状态；离开该分区时自动恢复被暂停的热键
  useEffect(() => {
    if (isActiveSection) {
      void coordinator.refreshStatuses();
      return;
    }
    void coordinator.restoreIfPaused();
  }, [isActiveSection, coordinator]);

  // 当绑定的快捷键或总开关变化后，在快捷键分区内刷新一次状态
  const bindingsSignature = JSON.stringify(shortcuts);
  useEffect(() => {
    coordinator.bumpGeneration();
    if (isActiveSection) {
      void coordinator.refreshStatuses();
    }
  }, [bindingsSignature, isActiveSection, coordinator]);

  // 组件挂载时复位协调器活跃态，卸载时兜底恢复全局快捷键
  useEffect(() => {
    coordinator.revive();
    return () => {
      void coordinator.restoreIfPaused().finally(() => {
        coordinator.dispose();
      });
    };
  }, [coordinator]);

  const setEnabled = useCallback(
    (enabled: boolean) => {
      coordinator.bumpGeneration();
      onPatchRef.current({
        shortcuts: {
          ...shortcutsRef.current,
          enabled,
        },
      });
    },
    [coordinator]
  );

  const setBinding = useCallback(
    (action: ShortcutActionId, nextValue: string) => {
      const trimmed = nextValue.trim();
      const normalized = normalizeShortcutForConflict(trimmed);
      const conflictItem = findShortcutConflict(
        action,
        trimmed,
        shortcutsRef.current.bindings
      );
      if (conflictItem) {
        onNotifyRef.current?.(`该快捷键已被「${conflictItem.label}」占用`);
        return;
      }

      coordinator.bumpGeneration();
      onPatchRef.current({
        shortcuts: {
          ...shortcutsRef.current,
          bindings: {
            ...shortcutsRef.current.bindings,
            [action]: normalized || trimmed,
          },
        },
      });
    },
    [coordinator]
  );

  const setRecording = useCallback(
    async (action: ShortcutActionId, recording: boolean): Promise<boolean> => {
      const ok = await coordinator.setRecording(action, recording);
      if (!ok) {
        const err = coordinator.getState().pauseError;
        if (err) {
          onNotifyRef.current?.(err);
        }
      }
      return ok;
    },
    [coordinator]
  );

  const restoreDefaults = useCallback(() => {
    coordinator.bumpGeneration();
    onPatchRef.current({
      shortcuts: {
        enabled: DEFAULT_APP_SETTINGS.shortcuts.enabled,
        bindings: { ...DEFAULT_APP_SETTINGS.shortcuts.bindings },
      },
    });
    onNotifyRef.current?.("已恢复默认快捷键");
  }, [coordinator]);

  const refreshStatuses = useCallback(async () => {
    await coordinator.refreshStatuses();
  }, [coordinator]);

  const retryResume = useCallback(async (): Promise<boolean> => {
    const ok = await coordinator.retryResume();
    if (ok) {
      onNotifyRef.current?.("已恢复全局快捷键监听");
    } else {
      const err = coordinator.getState().pauseError;
      if (err) {
        onNotifyRef.current?.(err);
      }
    }
    return ok;
  }, [coordinator]);

  const duplicateConflicts = useMemo(
    () => findDuplicateShortcutConflicts(shortcuts.bindings),
    [shortcuts.bindings]
  );

  const statuses = useMemo(
    () => coordinator.matchStatuses(shortcuts.bindings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [coordinator, coordinatorState, shortcuts.bindings]
  );

  return {
    enabled: shortcuts.enabled,
    bindings: shortcuts.bindings,
    statuses,
    duplicateConflicts,
    paused: coordinatorState.paused,
    resumeFailed: coordinatorState.resumeFailed,
    pauseError: coordinatorState.pauseError,
    setEnabled,
    setBinding,
    setRecording,
    restoreDefaults,
    refreshStatuses,
    retryResume,
  };
}

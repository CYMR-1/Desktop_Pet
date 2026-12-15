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
  resolveShortcutBindingUpdate,
  type ShortcutCoordinatorTransport,
} from "./shortcutCoordinator";

export interface UseShortcutControllerOptions {
  shortcuts: ShortcutSettings;
  /** 最近一次经服务端落盘确认的快捷键配置（用于等待 sync_shortcuts 完成后再刷新徽章） */
  serverShortcuts?: ShortcutSettings;
  /** 当前角色已激活的专属功能 ID 列表（仅对当前生效动作做冲突检测） */
  activeFeatureIds?: readonly string[];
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
 * 匹配注册状态、按当前角色生效动作拦截冲突，并在离开分区或卸载时兜底恢复全局热键。
 */
export function useShortcutController(
  options: UseShortcutControllerOptions
): ShortcutController {
  const {
    shortcuts,
    serverShortcuts,
    activeFeatureIds,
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
  const activeFeatureIdsRef = useRef(activeFeatureIds);
  const onPatchRef = useRef(onPatchSettings);
  const onNotifyRef = useRef(onNotify);
  shortcutsRef.current = shortcuts;
  activeFeatureIdsRef.current = activeFeatureIds;
  onPatchRef.current = onPatchSettings;
  onNotifyRef.current = onNotify;

  const coordinatorState = useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getState,
    coordinator.getState
  );

  // 乐观绑定视图、开关或当前角色生效功能列表变化时推进代次，使在途旧状态查询结果失效
  const bindingsSignature = JSON.stringify(shortcuts);
  const activeFeaturesSignature = (activeFeatureIds ?? []).join(",");
  useEffect(() => {
    coordinator.bumpGeneration();
  }, [bindingsSignature, activeFeaturesSignature, coordinator]);

  // 进入快捷键相关分区、切换角色专属功能或后端快捷键落盘完成后，刷新系统热键注册状态；离开分区则恢复监听
  const persistedShortcuts = serverShortcuts ?? shortcuts;
  const persistedSignature = JSON.stringify(persistedShortcuts);
  useEffect(() => {
    if (isActiveSection) {
      void coordinator.refreshStatuses();
      return;
    }
    void coordinator.restoreIfPaused();
  }, [isActiveSection, persistedSignature, activeFeaturesSignature, coordinator]);

  // 组件挂载时递增 mountToken 复位活跃态；仅当令牌仍匹配当前挂载周期才允许 dispose
  useEffect(() => {
    const mountToken = coordinator.revive();
    return () => {
      void coordinator.restoreIfPaused().finally(() => {
        coordinator.dispose(mountToken);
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
      const result = resolveShortcutBindingUpdate(
        action,
        nextValue,
        shortcutsRef.current.bindings,
        activeFeatureIdsRef.current
      );
      if (!result.ok) {
        onNotifyRef.current?.(`该快捷键已被「${result.conflictLabel}」占用`);
        return;
      }

      coordinator.bumpGeneration();
      onPatchRef.current({
        shortcuts: {
          ...shortcutsRef.current,
          bindings: result.nextBindings,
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
    () => findDuplicateShortcutConflicts(shortcuts.bindings, activeFeatureIds),
    [shortcuts.bindings, activeFeatureIds]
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

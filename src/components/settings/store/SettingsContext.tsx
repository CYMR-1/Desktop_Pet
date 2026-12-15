import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  getFeatureIdFromSection,
  getPetFeatureDescriptors,
  getVisibleStudioNavGroups,
  getVisibleStudioNavItems,
  resolveSettingsRoute,
  type PetFeatureDescriptor,
  type PetFeatureFilterOptions,
  type StudioNavGroupSection,
} from "../../../core/petFeatures";
import type { StudioNavItem } from "../../../core/features";
import { getPetCategory, getPetProfile } from "../../../core/petRegistry";
import type {
  AppSettings,
  AppSettingsPatch,
  PetCategory,
  PetId,
  PetProfile,
  StudioSectionId,
} from "../../../core/types";
import {
  closeSettingsWindow,
  consumePendingSettingsSection,
  exitApp,
  getPetVisibility,
  getSettings,
  isTauriRuntime,
  openChatWindow,
  openConfigDir,
  patchPetFeatureSettings,
  patchSettings,
  resetPetPosition,
  resetSettings,
  setCurrentPet as setCurrentPetRemote,
  subscribePetVisibilityChanged,
  subscribeSettingsChanged,
  subscribeSettingsNavigate,
  togglePetVisibility,
} from "../../../core/windowController";
import {
  SettingsSaveEngine,
  type SettingsSaveEngineTransport,
  type SettingsSaveStatus,
} from "./settingsSaveEngine";
import {
  useCatalogConsistency,
  type CatalogConsistencyState,
} from "./useCatalogConsistency";
import {
  useLlmDraftController,
  type LlmDraftController,
} from "./useLlmDraftController";
import { SHORTCUT_ITEMS } from "../shortcutItems";
import {
  useShortcutController,
  type ShortcutController,
} from "./useShortcutController";

const TOAST_DURATION_MS = 1800;

/** 设置页核心只读状态切片 */
export interface SettingsContextState {
  settings: AppSettings;
  serverSettings: AppSettings;
  activeSection: StudioSectionId;
  focusGroup: string | undefined;
  currentPetProfile: PetProfile;
  currentPetCategory: PetCategory;
  visibleStudioNavItems: StudioNavItem[];
  visibleStudioNavGroups: StudioNavGroupSection[];
  visibleFeatureDescriptors: PetFeatureDescriptor[];
  appVersion: string;
  configPath: string;
  loadWarning: string | null;
  saveStatus: SettingsSaveStatus;
  lastError: string | null;
  canRetrySave: boolean;
  petVisible: boolean;
  isPreviewMode: boolean;
  resetRevision: number;
  initialized: boolean;
  toastText: string | null;
}

/** 设置页全局操作动作集 */
export interface SettingsContextActions {
  setActiveSection: (section: StudioSectionId, focusGroup?: string) => void;
  navigateToRawSection: (rawSection: string | null | undefined) => void;
  updateSettings: (patch: AppSettingsPatch) => void;
  patchDebounced: (patch: AppSettingsPatch) => void;
  setCurrentPet: (petId: PetId) => Promise<void>;
  patchAutoStart: (enabled: boolean) => Promise<void>;
  patchPetFeature: (
    ownerPetId: PetId,
    featureId: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  flushPendingSaves: () => Promise<void>;
  retryLastFailedSave: () => Promise<void>;
  resetAll: () => Promise<AppSettings | null>;
  togglePetVisibility: () => Promise<void>;
  resetPetPosition: () => Promise<void>;
  openConfigDir: () => Promise<void>;
  openChatWindow: () => Promise<void>;
  closeSettings: () => Promise<void>;
  exitApp: () => Promise<void>;
  dismissLoadWarning: () => void;
  showToast: (message: string) => void;
}

export interface SettingsProviderProps {
  children: ReactNode;
  /** 可选注入传输层（便于测试或无 Tauri 环境定制） */
  transport?: SettingsSaveEngineTransport;
}

const SettingsStateContext = createContext<SettingsContextState | null>(null);
const SettingsActionsContext = createContext<SettingsContextActions | null>(null);
const LlmDraftContext = createContext<LlmDraftController | null>(null);
const ShortcutContext = createContext<ShortcutController | null>(null);
const CatalogConsistencyContext = createContext<CatalogConsistencyState | null>(null);

const DEFAULT_ENGINE_TRANSPORT: SettingsSaveEngineTransport = {
  fetchInitial: getSettings,
  patchSettings,
  setCurrentPet: setCurrentPetRemote,
  patchPetFeature: patchPetFeatureSettings,
  resetSettings,
  subscribeSettingsChanged,
  exitApp,
};

function readInitialRawSectionFromUrl(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  return new URLSearchParams(window.location.search).get("section");
}

/**
 * 新版 Studio 设置页状态容器
 *
 * 聚合三通道保存引擎、LLM/人设草稿控制器、快捷键串行协调器与目录一致性闸门，
 * 并通过按关注点拆分的 Context Hook 向各个独立面板暴露。
 */
export function SettingsProvider({ children, transport }: SettingsProviderProps) {
  const engineRef = useRef<SettingsSaveEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new SettingsSaveEngine(transport ?? DEFAULT_ENGINE_TRANSPORT);
  }
  const engine = engineRef.current;

  const engineState = useSyncExternalStore(
    engine.subscribe,
    engine.getState,
    engine.getState
  );

  const catalogConsistency = useCatalogConsistency();

  const [toastText, setToastText] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToastText(message);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastText(null);
      toastTimerRef.current = null;
    }, TOAST_DURATION_MS);
  }, []);

  const isPreviewMode = !isTauriRuntime();
  const currentPetProfile = useMemo(
    () => getPetProfile(engineState.settings.petId),
    [engineState.settings.petId]
  );
  const currentPetCategory = useMemo(
    () => getPetCategory(currentPetProfile.categoryId),
    [currentPetProfile.categoryId]
  );

  // 真机环境下当后端已同步当前角色的快照时，启用 availableFeatures 第二道可见性约束
  const featureFilterOptions = useMemo<PetFeatureFilterOptions>(
    () => ({
      availableFeatures: engineState.serverSettings.availableFeatures,
      enforceBackendFeatures:
        !isPreviewMode &&
        engineState.hasServerSnapshot &&
        engineState.serverSettings.petId === engineState.settings.petId,
    }),
    [
      engineState.hasServerSnapshot,
      engineState.serverSettings.availableFeatures,
      engineState.serverSettings.petId,
      engineState.settings.petId,
      isPreviewMode,
    ]
  );
  const featureFilterOptionsRef = useRef<PetFeatureFilterOptions>(featureFilterOptions);
  featureFilterOptionsRef.current = featureFilterOptions;

  const initialRoute = useMemo(
    () => resolveSettingsRoute(readInitialRawSectionFromUrl(), currentPetProfile, featureFilterOptions),
    // 仅在首次挂载时计算 URL 初始路由
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [activeSection, setActiveSectionState] = useState<StudioSectionId>(
    initialRoute.section
  );
  const [focusGroup, setFocusGroup] = useState<string | undefined>(initialRoute.focusGroup);
  /** 记录冷启动 URL 初始请求的原始分区与尚未初始化完成时收到的定向跳转，避免初始化完成前按默认角色误裁掉 */
  const initialRawSectionRef = useRef<string | null>(readInitialRawSectionFromUrl());
  const pendingRawSectionRef = useRef<string | null>(null);
  const userNavigatedRef = useRef<boolean>(false);
  const [petVisible, setPetVisible] = useState<boolean>(true);
  const [resetRevision, setResetRevision] = useState<number>(0);

  // 当目录一致性、后端 availableFeatures 或当前角色变化时自动收窄当前分区
  // 初始化尚未完成前暂不收窄，避免按默认角色提前把冷启动专属深链裁回默认分区
  useEffect(() => {
    if (!engineState.initialized) {
      return;
    }
    const resolved = resolveSettingsRoute(
      activeSection,
      currentPetProfile,
      featureFilterOptions
    );
    if (resolved.section !== activeSection) {
      setActiveSectionState(resolved.section);
      setFocusGroup(resolved.focusGroup);
    }
  }, [
    activeSection,
    currentPetProfile,
    engineState.initialized,
    featureFilterOptions,
    catalogConsistency.consistent,
  ]);

  const setActiveSection = useCallback(
    (section: StudioSectionId, nextFocusGroup?: string) => {
      userNavigatedRef.current = true;
      const resolved = resolveSettingsRoute(
        section,
        currentPetProfile,
        featureFilterOptions
      );
      setActiveSectionState(resolved.section);
      setFocusGroup(nextFocusGroup ?? resolved.focusGroup);
    },
    [currentPetProfile, featureFilterOptions]
  );

  const navigateToRawSection = useCallback(
    (rawSection: string | null | undefined) => {
      userNavigatedRef.current = true;
      const resolved = resolveSettingsRoute(
        rawSection,
        currentPetProfile,
        featureFilterOptions
      );
      setActiveSectionState(resolved.section);
      setFocusGroup(resolved.focusGroup);
    },
    [currentPetProfile, featureFilterOptions]
  );

  const handleCommitLlmSnapshot = useCallback(
    (saved: AppSettings) => {
      engine.applyServerSnapshot(saved);
    },
    [engine]
  );

  const llmController = useLlmDraftController({
    serverLlm: engineState.serverSettings.llm,
    activePetId: engineState.settings.petId,
    onCommitSaved: handleCommitLlmSnapshot,
    onNotify: showToast,
  });

  // 导航清单同时响应目录一致性与后端 availableFeatures
  const visibleFeatureDescriptors = useMemo(
    () => getPetFeatureDescriptors(currentPetProfile, featureFilterOptions),
    // catalogConsistency.consistent 显式参与依赖，确保版本恢复一致后重新计算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentPetProfile, featureFilterOptions, catalogConsistency.consistent]
  );

  const activeFeatureIds = useMemo(
    () => visibleFeatureDescriptors.map((item) => item.id),
    [visibleFeatureDescriptors]
  );

  const isShortcutActiveSection = useMemo(() => {
    if (activeSection === "shortcuts") {
      return true;
    }
    const featureId = getFeatureIdFromSection(activeSection);
    return Boolean(featureId && SHORTCUT_ITEMS.some((item) => item.featureId === featureId));
  }, [activeSection]);

  const handleShortcutPatch = useCallback(
    (patch: AppSettingsPatch) => {
      // 快捷键绑定与开关修改需立即刷盘落盘，确保后端 sync_shortcuts 完成后及时回刷生效徽章
      void engine.patchImmediate(patch).catch(() => {
        // 写入异常已由保存引擎记录到 lastError/canRetry，供顶部状态栏展示与重试
      });
    },
    [engine]
  );

  const shortcutController = useShortcutController({
    shortcuts: engineState.settings.shortcuts,
    serverShortcuts: engineState.serverSettings.shortcuts,
    activeFeatureIds,
    isActiveSection: isShortcutActiveSection,
    onPatchSettings: handleShortcutPatch,
    onNotify: showToast,
  });

  // 初始化会话引擎、宠物可见性、跨窗口直达跳转事件
  useEffect(() => {
    let disposed = false;
    let unlistenVisibility: () => void = () => {};
    let unlistenNavigate: () => void = () => {};

    void engine.initialize();

    const syncVisibility = () => {
      void getPetVisibility()
        .then((visible) => {
          if (!disposed) {
            setPetVisible(visible);
          }
        })
        .catch(() => {
          // 忽略读取失败，保留上一次可见性
        });
    };
    syncVisibility();

    void subscribePetVisibilityChanged((visible) => {
      if (!disposed) {
        setPetVisible(visible);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenVisibility = unlisten;
      }
    });

    void subscribeSettingsNavigate((section) => {
      if (disposed) {
        return;
      }
      if (!engine.getState().initialized) {
        // 初始配置尚未加载完成，先暂存跳转目标，待真实角色与 availableFeatures 就绪后再解析
        pendingRawSectionRef.current = section;
        return;
      }
      userNavigatedRef.current = true;
      const resolved = resolveSettingsRoute(
        section,
        getPetProfile(engine.getState().settings.petId),
        featureFilterOptionsRef.current
      );
      setActiveSectionState(resolved.section);
      setFocusGroup(resolved.focusGroup);
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
        return;
      }
      unlistenNavigate = unlisten;
    });

    window.addEventListener("focus", syncVisibility);

    return () => {
      disposed = true;
      unlistenVisibility();
      unlistenNavigate();
      window.removeEventListener("focus", syncVisibility);
      engine.dispose();
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [engine]);

  // 初始化完成后再消费后端挂起分区与冷启动深链：此时真实 petId 与 availableFeatures 均已就绪
  useEffect(() => {
    if (!engineState.initialized) {
      return;
    }
    let cancelled = false;
    void consumePendingSettingsSection()
      .catch(() => null)
      .then((pendingSection) => {
        if (cancelled) {
          return;
        }
        const deferredNav = pendingRawSectionRef.current;
        pendingRawSectionRef.current = null;
        const targetRawSection =
          pendingSection ??
          deferredNav ??
          (!userNavigatedRef.current ? initialRawSectionRef.current : null);
        if (!targetRawSection) {
          return;
        }
        const resolved = resolveSettingsRoute(
          targetRawSection,
          getPetProfile(engine.getState().settings.petId),
          featureFilterOptionsRef.current
        );
        setActiveSectionState(resolved.section);
        setFocusGroup(resolved.focusGroup);
      });
    return () => {
      cancelled = true;
    };
  }, [engine, engineState.initialized]);

  const visibleStudioNavItems = useMemo(
    () => getVisibleStudioNavItems(currentPetProfile, featureFilterOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentPetProfile, featureFilterOptions, catalogConsistency.consistent]
  );

  const visibleStudioNavGroups = useMemo(
    () => getVisibleStudioNavGroups(currentPetProfile, featureFilterOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentPetProfile, featureFilterOptions, catalogConsistency.consistent]
  );

  const resetAll = useCallback(async (): Promise<AppSettings | null> => {
    try {
      const defaults = await engine.resetSettings();
      llmController.syncAfterSettingsReset(defaults);
      setResetRevision((prev) => prev + 1);
      if (isShortcutActiveSection) {
        void shortcutController.refreshStatuses();
      }
      showToast("已恢复默认设置");
      return defaults;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "恢复默认设置失败");
      return null;
    }
  }, [engine, isShortcutActiveSection, llmController, shortcutController, showToast]);

  const handleTogglePetVisibility = useCallback(async () => {
    if (isPreviewMode) {
      setPetVisible((prev) => !prev);
      return;
    }
    try {
      const nextVisible = await togglePetVisibility();
      setPetVisible(nextVisible);
      showToast(nextVisible ? "已显示宠物" : "已隐藏到系统托盘");
    } catch {
      showToast("切换显示状态失败");
    }
  }, [isPreviewMode, showToast]);

  const handleResetPetPosition = useCallback(async () => {
    if (isPreviewMode) {
      showToast("浏览器预览模式无法移动桌面窗口");
      return;
    }
    try {
      await resetPetPosition();
      showToast("已重置宠物到右下角");
    } catch {
      showToast("重置位置失败");
    }
  }, [isPreviewMode, showToast]);

  const handleOpenConfigDir = useCallback(async () => {
    if (isPreviewMode) {
      showToast("浏览器预览模式不支持打开本机配置目录");
      return;
    }
    try {
      await openConfigDir();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "打开配置目录失败");
    }
  }, [isPreviewMode, showToast]);

  const handleOpenChatWindow = useCallback(async () => {
    try {
      await openChatWindow();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "打开对话窗口失败");
    }
  }, [showToast]);

  const handleCloseSettings = useCallback(async () => {
    try {
      await engine.flush();
    } catch {
      // 关闭窗口时兜底放行
    }
    await closeSettingsWindow();
  }, [engine]);

  const handleExitApp = useCallback(async () => {
    await engine.exitApp();
  }, [engine]);

  const stateValue = useMemo<SettingsContextState>(
    () => ({
      settings: engineState.settings,
      serverSettings: engineState.serverSettings,
      activeSection,
      focusGroup,
      currentPetProfile,
      currentPetCategory,
      visibleStudioNavItems,
      visibleStudioNavGroups,
      visibleFeatureDescriptors,
      appVersion: engineState.appVersion,
      configPath: engineState.configPath,
      loadWarning: engineState.loadWarning,
      saveStatus: engineState.saveStatus,
      lastError: engineState.lastError,
      canRetrySave: engineState.canRetry,
      petVisible,
      isPreviewMode,
      resetRevision,
      initialized: engineState.initialized,
      toastText,
    }),
    [
      activeSection,
      currentPetCategory,
      currentPetProfile,
      engineState,
      focusGroup,
      isPreviewMode,
      petVisible,
      resetRevision,
      toastText,
      visibleFeatureDescriptors,
      visibleStudioNavGroups,
      visibleStudioNavItems,
    ]
  );

  const actionsValue = useMemo<SettingsContextActions>(
    () => ({
      setActiveSection,
      navigateToRawSection,
      updateSettings: (patch) => engine.updateSettings(patch),
      patchDebounced: (patch) => engine.patchDebounced(patch),
      setCurrentPet: (petId) => engine.setCurrentPet(petId),
      patchAutoStart: (enabled) => engine.patchAutoStart(enabled),
      patchPetFeature: (ownerPetId, featureId, patch) =>
        engine.patchPetFeature(ownerPetId, featureId, patch),
      flushPendingSaves: () => engine.flush(),
      retryLastFailedSave: () => engine.retryLastFailed(),
      resetAll,
      togglePetVisibility: handleTogglePetVisibility,
      resetPetPosition: handleResetPetPosition,
      openConfigDir: handleOpenConfigDir,
      openChatWindow: handleOpenChatWindow,
      closeSettings: handleCloseSettings,
      exitApp: handleExitApp,
      dismissLoadWarning: () => engine.dismissLoadWarning(),
      showToast,
    }),
    [
      engine,
      handleCloseSettings,
      handleExitApp,
      handleOpenChatWindow,
      handleOpenConfigDir,
      handleResetPetPosition,
      handleTogglePetVisibility,
      navigateToRawSection,
      resetAll,
      setActiveSection,
      showToast,
    ]
  );

  return (
    <CatalogConsistencyContext.Provider value={catalogConsistency}>
      <SettingsStateContext.Provider value={stateValue}>
        <SettingsActionsContext.Provider value={actionsValue}>
          <LlmDraftContext.Provider value={llmController}>
            <ShortcutContext.Provider value={shortcutController}>
              {children}
            </ShortcutContext.Provider>
          </LlmDraftContext.Provider>
        </SettingsActionsContext.Provider>
      </SettingsStateContext.Provider>
    </CatalogConsistencyContext.Provider>
  );
}

/** 读取设置页核心状态（需在 `SettingsProvider` 内调用） */
export function useSettingsState(): SettingsContextState {
  const ctx = useContext(SettingsStateContext);
  if (!ctx) {
    throw new Error("useSettingsState 必须在 SettingsProvider 内部使用");
  }
  return ctx;
}

/** 读取设置页动作集合（需在 `SettingsProvider` 内调用） */
export function useSettingsActions(): SettingsContextActions {
  const ctx = useContext(SettingsActionsContext);
  if (!ctx) {
    throw new Error("useSettingsActions 必须在 SettingsProvider 内部使用");
  }
  return ctx;
}

/** 读取 AI 与人设草稿控制器（需在 `SettingsProvider` 内调用） */
export function useLlmDraft(): LlmDraftController {
  const ctx = useContext(LlmDraftContext);
  if (!ctx) {
    throw new Error("useLlmDraft 必须在 SettingsProvider 内部使用");
  }
  return ctx;
}

/** 读取快捷键状态与录制控制器（需在 `SettingsProvider` 内调用） */
export function useShortcutSettings(): ShortcutController {
  const ctx = useContext(ShortcutContext);
  if (!ctx) {
    throw new Error("useShortcutSettings 必须在 SettingsProvider 内部使用");
  }
  return ctx;
}

/** 读取角色目录版本一致性校验状态（需在 `SettingsProvider` 内调用） */
export function useCatalogConsistencyState(): CatalogConsistencyState {
  const ctx = useContext(CatalogConsistencyContext);
  if (!ctx) {
    throw new Error("useCatalogConsistencyState 必须在 SettingsProvider 内部使用");
  }
  return ctx;
}

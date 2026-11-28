import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { SETTINGS_NAV_ITEMS, isValidSettingsSection } from "../core/features";
import { getPetCategory, getPetProfile } from "../core/petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type LlmSettings,
  type SettingsSection,
  type ShortcutActionId,
  type ShortcutStatusItem,
  type WalkSpeed,
} from "../core/types";
import {
  closeSettingsWindow,
  exitApp,
  getPetVisibility,
  getSettings,
  getShortcutStatuses,
  isTauriRuntime,
  openChatWindow,
  openConfigDir,
  resetPetPosition,
  resetSettings,
  saveSettings,
  setShortcutsPaused,
  subscribePetVisibilityChanged,
  subscribeSettingsChanged,
  subscribeSettingsNavigate,
  testLlmConnection,
  togglePetVisibility,
} from "../core/windowController";
import { PetGallery } from "./PetGallery";
import { ShortcutRecorder } from "./ShortcutRecorder";

interface IdleSleepOption {
  value: number;
  label: string;
}

const IDLE_SLEEP_OPTIONS: IdleSleepOption[] = [
  { value: 0, label: "关闭" },
  { value: 30, label: "30 秒" },
  { value: 45, label: "45 秒" },
  { value: 60, label: "60 秒" },
  { value: 120, label: "120 秒" },
  { value: 300, label: "300 秒" },
];

const BUBBLE_DURATION_OPTIONS: IdleSleepOption[] = [
  { value: 2, label: "2 秒" },
  { value: 3, label: "3 秒" },
  { value: 5, label: "5 秒" },
];

const WALK_SPEED_OPTIONS: { value: WalkSpeed; label: string }[] = [
  { value: "slow", label: "慢速" },
  { value: "normal", label: "适中" },
  { value: "fast", label: "轻快" },
];

interface ShortcutItemMeta {
  action: ShortcutActionId;
  label: string;
  description: string;
}

const SHORTCUT_ITEMS: ShortcutItemMeta[] = [
  {
    action: "toggleVisibility",
    label: "显示 / 隐藏宠物",
    description: "快速显示桌面宠物或将其隐藏到系统托盘",
  },
  {
    action: "togglePassthrough",
    label: "锁定鼠标穿透",
    description: "切换宠物窗口是否忽略鼠标点击（穿透期间仍可用快捷键还原）",
  },
  {
    action: "toggleAlwaysOnTop",
    label: "窗口置顶",
    description: "切换宠物是否始终置顶显示在其他桌面窗口之上",
  },
  {
    action: "toggleAutoWalk",
    label: "桌面自主漫步",
    description: "开启或暂停宠物在桌面工作区内的自主散步行为",
  },
  {
    action: "openChat",
    label: "打开 AI 对话",
    description: "唤起或聚焦独立 AI 对话窗口",
  },
  {
    action: "openSettings",
    label: "打开设置窗口",
    description: "唤起或聚焦 Desktop Pet 设置中心",
  },
];

const AUTO_SAVE_DEBOUNCE_MS = 120;
const TOAST_DURATION_MS = 1800;

/** 若配置中的人设为空，则自动补全对应角色的官方默认人设 */
function resolveEffectiveLlm(llm: LlmSettings, petId: string): LlmSettings {
  if (llm.systemPrompt.trim()) {
    return llm;
  }
  return {
    ...llm,
    systemPrompt: getPetProfile(petId).defaultSystemPrompt,
  };
}

/** 从 URL 查询参数读取初始设置分区 */
function getInitialSettingsSection(): SettingsSection {
  if (typeof window === "undefined") {
    return "general";
  }
  const sectionParam = new URLSearchParams(window.location.search).get("section");
  return isValidSettingsSection(sectionParam) ? sectionParam : "general";
}

/** 导航图标（轻量内联 SVG，避免外部图标依赖） */
function SectionIcon({ section }: { section: SettingsSection }) {
  switch (section) {
    case "general":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M4 5.5h12M4 10h12M4 14.5h12"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="7" cy="5.5" r="1.35" fill="currentColor" />
          <circle cx="13" cy="10" r="1.35" fill="currentColor" />
          <circle cx="8.5" cy="14.5" r="1.35" fill="currentColor" />
        </svg>
      );
    case "pets":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect
            x="3.25"
            y="3.25"
            width="5.75"
            height="5.75"
            rx="1.4"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="11"
            y="3.25"
            width="5.75"
            height="5.75"
            rx="1.4"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="3.25"
            y="11"
            width="5.75"
            height="5.75"
            rx="1.4"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="11"
            y="11"
            width="5.75"
            height="5.75"
            rx="1.4"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
      );
    case "appearance":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 3.25a6.75 6.75 0 1 0 0 13.5h1.15a1.85 1.85 0 0 0 1.4-3.05 1.45 1.45 0 0 1 1.1-2.4h1.1A2 2 0 0 0 16.75 9.3 6.05 6.05 0 0 0 10 3.25Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <circle cx="7.25" cy="8.25" r="0.95" fill="currentColor" />
          <circle cx="10.25" cy="6.65" r="0.95" fill="currentColor" />
          <circle cx="13.05" cy="8.15" r="0.95" fill="currentColor" />
        </svg>
      );
    case "behavior":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect
            x="3"
            y="4"
            width="14"
            height="12"
            rx="2.2"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path d="M3 7.5h14" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="5.5" cy="5.75" r="0.7" fill="currentColor" />
          <circle cx="7.8" cy="5.75" r="0.7" fill="currentColor" />
        </svg>
      );
    case "shortcuts":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect
            x="2.5"
            y="4.75"
            width="15"
            height="10.5"
            rx="2"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M5.5 8.25h1.5M9.25 8.25h1.5M13 8.25h1.5M6.5 11.75h7"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "llm":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M4.5 5.25h11a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H9.2l-3.45 2.4a.5.5 0 0 1-.78-.41v-1.99H4.5a1.5 1.5 0 0 1-1.5-1.5v-6.5a1.5 1.5 0 0 1 1.5-1.5Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <circle cx="7.5" cy="10" r="0.85" fill="currentColor" />
          <circle cx="10" cy="10" r="0.85" fill="currentColor" />
          <circle cx="12.5" cy="10" r="0.85" fill="currentColor" />
        </svg>
      );
    case "about":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="6.75" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M10 9v4.25M10 6.75h.01"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

/** 独立 Tauri 2 设置窗口组件 */
export function SettingsWindow() {
  const [activeSection, setActiveSection] = useState<SettingsSection>(
    getInitialSettingsSection
  );
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [petVisible, setPetVisible] = useState(true);
  const [llmDraft, setLlmDraft] = useState<LlmSettings>(() =>
    resolveEffectiveLlm(DEFAULT_APP_SETTINGS.llm, DEFAULT_APP_SETTINGS.petId)
  );
  const [llmDirty, setLlmDirty] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [llmFeedback, setLlmFeedback] = useState<{
    kind: "idle" | "success" | "error";
    message: string;
  }>({ kind: "idle", message: "" });
  const [savingLlm, setSavingLlm] = useState(false);
  const [testingLlm, setTestingLlm] = useState(false);
  const [shortcutStatuses, setShortcutStatuses] = useState<Record<string, ShortcutStatusItem>>({});

  const [appVersion, setAppVersion] = useState("0.3.0");
  const [configPath, setConfigPath] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  const savedLlmRef = useRef<LlmSettings>(
    resolveEffectiveLlm(DEFAULT_APP_SETTINGS.llm, DEFAULT_APP_SETTINGS.petId)
  );
  const llmDirtyRef = useRef(false);
  const activeSectionRef = useRef<SettingsSection>(activeSection);
  const recordingActionsRef = useRef<Set<ShortcutActionId>>(new Set());
  const shortcutsPausedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingAutoSaveRef = useRef<{ target: AppSettings; toastMessage: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  settingsRef.current = settings;
  llmDirtyRef.current = llmDirty;
  activeSectionRef.current = activeSection;

  const showToast = useCallback((message: string) => {
    setToastText(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastText(null);
      toastTimerRef.current = null;
    }, TOAST_DURATION_MS);
  }, []);

  /** 刷新全部全局快捷键的运行时注册状态 */
  const refreshShortcutStatuses = useCallback(async () => {
    try {
      const list = await getShortcutStatuses();
      const statusMap: Record<string, ShortcutStatusItem> = {};
      for (const item of list) {
        statusMap[item.action] = item;
      }
      setShortcutStatuses(statusMap);
    } catch {
      // 忽略快捷键状态查询异常
    }
  }, []);

  /** 同步全局快捷键暂停状态，防止录制期间按键被系统热键拦截 */
  const syncShortcutsPaused = useCallback(
    (paused: boolean) => {
      if (shortcutsPausedRef.current === paused) {
        return;
      }
      shortcutsPausedRef.current = paused;
      void setShortcutsPaused(paused)
        .then(() => {
          if (!paused && activeSectionRef.current === "shortcuts") {
            void refreshShortcutStatuses();
          }
        })
        .catch(() => {
          // 忽略非桌面环境或窗口销毁时的暂停同步异常
        });
    },
    [refreshShortcutStatuses]
  );

  /** 通过 120ms 防抖自动保存常规/外观/行为/快捷键变更（绝不附带未保存的 AI 草稿） */
  const scheduleAutoSave = useCallback(
    (nextSettings: AppSettings, toastMessage = "已保存") => {
      const payloadToSave: AppSettings = {
        ...nextSettings,
        llm: savedLlmRef.current,
      };
      pendingAutoSaveRef.current = { target: payloadToSave, toastMessage };

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }

      saveTimerRef.current = window.setTimeout(() => {
        const pending = pendingAutoSaveRef.current;
        saveTimerRef.current = null;
        pendingAutoSaveRef.current = null;
        if (!pending) {
          return;
        }
        void saveSettings(pending.target)
          .then((saved) => {
            const effectiveLlm = resolveEffectiveLlm(saved.llm, saved.petId);
            savedLlmRef.current = effectiveLlm;
            settingsRef.current = saved;
            setSettings(saved);
            if (!llmDirtyRef.current) {
              setLlmDraft(effectiveLlm);
            }
            showToast(pending.toastMessage);
            if (activeSectionRef.current === "shortcuts") {
              void refreshShortcutStatuses();
            }
          })
          .catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            showToast(reason || "保存失败，请重试");
            void getSettings().then((payload) => {
              settingsRef.current = payload.settings;
              setSettings(payload.settings);
            });
          });
      }, AUTO_SAVE_DEBOUNCE_MS);
    },
    [refreshShortcutStatuses, showToast]
  );

  /** 更新常规/角色/外观/行为/快捷键配置并触发防抖自动保存 */
  const updateNonLlmSettings = useCallback(
    (updater: (prev: AppSettings) => AppSettings, toastMessage?: string) => {
      const next = updater(settingsRef.current);
      settingsRef.current = next;
      setSettings(next);
      scheduleAutoSave(next, toastMessage);
    },
    [scheduleAutoSave]
  );

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenVisibility: () => void = () => {};
    let unlistenNavigate: () => void = () => {};

    const syncVisibility = () => {
      void getPetVisibility().then((visible) => {
        if (!disposed) {
          setPetVisible(visible);
        }
      });
    };

    // 初始化读取完整配置、宠物可见状态与元信息
    void getSettings().then((payload) => {
      if (disposed) {
        return;
      }
      const effectiveLlm = resolveEffectiveLlm(payload.settings.llm, payload.settings.petId);
      settingsRef.current = payload.settings;
      setSettings(payload.settings);
      savedLlmRef.current = effectiveLlm;
      setLlmDraft(effectiveLlm);
      setLlmDirty(false);
      setAppVersion(payload.appVersion);
      setConfigPath(payload.configPath);
    });
    syncVisibility();

    // 订阅配置广播：实时同步常规/外观/行为/快捷键，但严禁覆盖用户未保存的 AI 表单草稿
    void subscribeSettingsChanged((incoming) => {
      if (disposed) {
        return;
      }
      const effectiveLlm = resolveEffectiveLlm(incoming.llm, incoming.petId);
      savedLlmRef.current = effectiveLlm;
      settingsRef.current = incoming;
      setSettings(incoming);
      if (!llmDirtyRef.current) {
        setLlmDraft(effectiveLlm);
      }
      if (activeSectionRef.current === "shortcuts") {
        void refreshShortcutStatuses();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenSettings = unlisten;
      }
    });

    // 订阅主窗口显示/隐藏广播，保持托盘、右键菜单与常规页按钮状态实时同步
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

    // 订阅设置窗口直达分区跳转事件（如从托盘或右键菜单直达「角色库」）
    void subscribeSettingsNavigate((section) => {
      if (!disposed) {
        setActiveSection(section);
        setConfirmingReset(false);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenNavigate = unlisten;
      }
    });

    window.addEventListener("focus", syncVisibility);

    return () => {
      disposed = true;
      unlistenSettings();
      unlistenVisibility();
      unlistenNavigate();
      window.removeEventListener("focus", syncVisibility);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingAutoSaveRef.current) {
        const pending = pendingAutoSaveRef.current;
        pendingAutoSaveRef.current = null;
        void saveSettings(pending.target);
      }
      if (shortcutsPausedRef.current) {
        shortcutsPausedRef.current = false;
        recordingActionsRef.current.clear();
        void setShortcutsPaused(false);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [refreshShortcutStatuses]);

  // 进入快捷键分区时刷新注册状态；切离该分区时务必恢复全局快捷键监听
  useEffect(() => {
    if (activeSection === "shortcuts") {
      void refreshShortcutStatuses();
      return;
    }
    recordingActionsRef.current.clear();
    syncShortcutsPaused(false);
  }, [activeSection, refreshShortcutStatuses, syncShortcutsPaused]);

  // 二次确认恢复默认设置期间按下 Esc 自动取消确认
  useEffect(() => {
    if (!confirmingReset) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setConfirmingReset(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmingReset]);

  const currentPetProfile = getPetProfile(settings.petId);
  const currentPetCategory = getPetCategory(currentPetProfile.categoryId);
  const activeNavMeta = useMemo(
    () => SETTINGS_NAV_ITEMS.find((item) => item.id === activeSection) ?? SETTINGS_NAV_ITEMS[0],
    [activeSection]
  );

  // 动态注入当前角色主题色变量，消除硬编码角色样式规则
  const shellThemeStyle = useMemo(
    () =>
      ({
        "--accent": currentPetProfile.theme.accent,
        "--accent-hover": currentPetProfile.theme.accentHover,
        "--accent-soft": currentPetProfile.theme.accentSoft,
        "--accent-border": currentPetProfile.theme.accentBorder,
      }) as CSSProperties,
    [currentPetProfile.theme]
  );

  const scalePercent = Math.round(settings.scale * 100);
  const opacityPercent = Math.round(settings.opacity * 100);

  // 兼容可能从磁盘读取到的自定义打盹秒数
  const idleSleepOptions = useMemo(() => {
    const exists = IDLE_SLEEP_OPTIONS.some((opt) => opt.value === settings.idleSleepSeconds);
    if (exists) {
      return IDLE_SLEEP_OPTIONS;
    }
    return [
      ...IDLE_SLEEP_OPTIONS,
      { value: settings.idleSleepSeconds, label: `${settings.idleSleepSeconds} 秒（自定义）` },
    ];
  }, [settings.idleSleepSeconds]);

  const bubbleDurationOptions = useMemo(() => {
    const exists = BUBBLE_DURATION_OPTIONS.some(
      (opt) => opt.value === settings.bubbleDurationSeconds
    );
    if (exists) {
      return BUBBLE_DURATION_OPTIONS;
    }
    return [
      ...BUBBLE_DURATION_OPTIONS,
      {
        value: settings.bubbleDurationSeconds,
        label: `${settings.bubbleDurationSeconds} 秒（自定义）`,
      },
    ];
  }, [settings.bubbleDurationSeconds]);

  const handleResetPetPosition = async () => {
    if (isTauriRuntime()) {
      try {
        await resetPetPosition();
        showToast("已重置宠物到右下角");
      } catch {
        showToast("重置位置失败");
      }
      return;
    }
    showToast("浏览器预览模式无法移动桌面窗口");
  };

  const handleTogglePetVisibility = async () => {
    if (!isTauriRuntime()) {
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
  };

  const updateLlmField = <K extends keyof LlmSettings>(key: K, value: LlmSettings[K]) => {
    setLlmDraft((prev) => ({ ...prev, [key]: value }));
    setLlmDirty(true);
    setLlmFeedback((prev) => (prev.kind === "idle" ? prev : { kind: "idle", message: "" }));
  };

  const handleSaveLlm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingLlm) {
      return;
    }

    const trimmedBaseUrl = llmDraft.baseUrl.trim();
    const trimmedModel = llmDraft.model.trim();

    // 仅在启用 AI 对话时校验必填接口地址与模型名称；关闭启用时允许保存草稿
    if (llmDraft.enabled) {
      const lowerBaseUrl = trimmedBaseUrl.toLowerCase();
      if (
        !trimmedBaseUrl ||
        (!lowerBaseUrl.startsWith("http://") && !lowerBaseUrl.startsWith("https://"))
      ) {
        setLlmFeedback({
          kind: "error",
          message: "启用 AI 对话时请填写以 http:// 或 https:// 开头的 API Base URL",
        });
        return;
      }
      if (!trimmedModel) {
        setLlmFeedback({
          kind: "error",
          message: "启用 AI 对话时请填写模型名称",
        });
        return;
      }
    }

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      pendingAutoSaveRef.current = null;
    }

    setSavingLlm(true);
    setLlmFeedback({ kind: "idle", message: "" });

    try {
      const saved = await saveSettings({
        ...settingsRef.current,
        llm: {
          ...llmDraft,
          baseUrl: trimmedBaseUrl,
          model: trimmedModel,
        },
      });
      const effectiveLlm = resolveEffectiveLlm(saved.llm, saved.petId);
      savedLlmRef.current = effectiveLlm;
      settingsRef.current = saved;
      setSettings(saved);
      setLlmDraft(effectiveLlm);
      setLlmDirty(false);
      setLlmFeedback({
        kind: "success",
        message: "AI 配置已保存并立即生效。",
      });
      showToast("AI 配置已保存");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setLlmFeedback({
        kind: "error",
        message: `保存失败：${reason}`,
      });
    } finally {
      setSavingLlm(false);
    }
  };

  /** 放弃未保存的 AI 表单草稿并还原到最近一次已保存配置 */
  const handleDiscardLlm = () => {
    setLlmDraft(savedLlmRef.current);
    setLlmDirty(false);
    setLlmFeedback({ kind: "idle", message: "" });
  };

  /** 重置系统提示词为当前角色官方人设 */
  const handleResetLlmPersona = () => {
    const officialPrompt = currentPetProfile.defaultSystemPrompt;
    const nextDraft: LlmSettings = {
      ...llmDraft,
      systemPrompt: officialPrompt,
    };
    setLlmDraft(nextDraft);
    const hasChanges =
      nextDraft.enabled !== savedLlmRef.current.enabled ||
      nextDraft.baseUrl !== savedLlmRef.current.baseUrl ||
      nextDraft.model !== savedLlmRef.current.model ||
      nextDraft.apiKey !== savedLlmRef.current.apiKey ||
      nextDraft.systemPrompt !== savedLlmRef.current.systemPrompt;
    setLlmDirty(hasChanges);
    setLlmFeedback((prev) => (prev.kind === "idle" ? prev : { kind: "idle", message: "" }));
    showToast("已重置为当前角色官方人设");
  };

  /** 使用当前表单参数测试大模型连通性 */
  const handleTestLlmConnection = async () => {
    if (testingLlm) {
      return;
    }
    const trimmedBaseUrl = llmDraft.baseUrl.trim();
    const trimmedModel = llmDraft.model.trim();
    const lowerBaseUrl = trimmedBaseUrl.toLowerCase();

    if (
      !trimmedBaseUrl ||
      (!lowerBaseUrl.startsWith("http://") && !lowerBaseUrl.startsWith("https://"))
    ) {
      setLlmFeedback({
        kind: "error",
        message: "测试连接前请填写以 http:// 或 https:// 开头的 API Base URL",
      });
      return;
    }
    if (!trimmedModel) {
      setLlmFeedback({
        kind: "error",
        message: "测试连接前请填写模型名称",
      });
      return;
    }

    setTestingLlm(true);
    setLlmFeedback({ kind: "idle", message: "" });
    try {
      const result = await testLlmConnection({
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        apiKey: llmDraft.apiKey,
      });
      if (result.ok) {
        const preview = result.replyPreview.trim();
        setLlmFeedback({
          kind: "success",
          message: preview
            ? `连接成功（耗时 ${result.latencyMs} ms），回复预览：${preview}`
            : `连接成功（耗时 ${result.latencyMs} ms）`,
        });
        showToast("AI 连接测试成功");
      } else {
        setLlmFeedback({
          kind: "error",
          message: result.replyPreview.trim() || "连接测试未通过，请检查接口地址与密钥",
        });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setLlmFeedback({
        kind: "error",
        message: `连接失败：${reason}`,
      });
    } finally {
      setTestingLlm(false);
    }
  };

  /** 打开或聚焦独立 AI 对话窗口 */
  const handleOpenChatWindow = async () => {
    try {
      await openChatWindow();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "打开对话窗口失败");
    }
  };

  /** 检测当前快捷键表中的跨动作重复绑定（用于提示异常磁盘配置） */
  const duplicateShortcutConflicts = useMemo(() => {
    const conflicts: Partial<Record<ShortcutActionId, string>> = {};
    for (const item of SHORTCUT_ITEMS) {
      const current = settings.shortcuts.bindings[item.action]?.trim().toLowerCase();
      if (!current) {
        continue;
      }
      const conflictOther = SHORTCUT_ITEMS.find(
        (other) =>
          other.action !== item.action &&
          settings.shortcuts.bindings[other.action]?.trim().toLowerCase() === current
      );
      if (conflictOther) {
        conflicts[item.action] = conflictOther.label;
      }
    }
    return conflicts;
  }, [settings.shortcuts.bindings]);

  /** 更新单项快捷键绑定（检测并阻止本页重复占用） */
  const handleShortcutBindingChange = useCallback(
    (action: ShortcutActionId, nextValue: string) => {
      const normalized = nextValue.trim();
      if (normalized) {
        const conflictItem = SHORTCUT_ITEMS.find(
          (item) =>
            item.action !== action &&
            settingsRef.current.shortcuts.bindings[item.action]?.trim().toLowerCase() ===
              normalized.toLowerCase()
        );
        if (conflictItem) {
          showToast(`该快捷键已被「${conflictItem.label}」占用`);
          return;
        }
      }

      updateNonLlmSettings((prev) => ({
        ...prev,
        shortcuts: {
          ...prev.shortcuts,
          bindings: {
            ...prev.shortcuts.bindings,
            [action]: normalized,
          },
        },
      }));
    },
    [showToast, updateNonLlmSettings]
  );

  /** 联动快捷键录制框状态与后端热键暂停开关 */
  const handleShortcutRecordingChange = useCallback(
    (action: ShortcutActionId, recording: boolean) => {
      if (recording) {
        recordingActionsRef.current.add(action);
      } else {
        recordingActionsRef.current.delete(action);
      }
      syncShortcutsPaused(recordingActionsRef.current.size > 0);
    },
    [syncShortcutsPaused]
  );

  /** 仅将快捷键分区恢复为默认组合键 */
  const handleRestoreDefaultShortcuts = () => {
    updateNonLlmSettings(
      (prev) => ({
        ...prev,
        shortcuts: {
          enabled: DEFAULT_APP_SETTINGS.shortcuts.enabled,
          bindings: { ...DEFAULT_APP_SETTINGS.shortcuts.bindings },
        },
      }),
      "已恢复默认快捷键"
    );
  };

  const handleCopyConfigPath = async () => {
    if (!configPath) {
      return;
    }
    try {
      await navigator.clipboard.writeText(configPath);
      setCopiedPath(true);
      showToast("已复制配置文件路径");
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedPath(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      showToast("复制失败，请手动选中复制");
    }
  };

  const handleOpenConfigDir = async () => {
    if (!isTauriRuntime()) {
      showToast("浏览器预览模式不支持打开本机配置目录");
      return;
    }
    try {
      await openConfigDir();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "打开配置目录失败");
    }
  };

  const handleConfirmResetAll = async () => {
    if (resetting) {
      return;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      pendingAutoSaveRef.current = null;
    }

    setResetting(true);
    try {
      const defaults = await resetSettings();
      const effectiveLlm = resolveEffectiveLlm(defaults.llm, defaults.petId);
      savedLlmRef.current = effectiveLlm;
      settingsRef.current = defaults;
      setSettings(defaults);
      setLlmDraft(effectiveLlm);
      setLlmDirty(false);
      setLlmFeedback({ kind: "idle", message: "" });
      setConfirmingReset(false);
      if (activeSectionRef.current === "shortcuts") {
        void refreshShortcutStatuses();
      }
      showToast("已恢复默认设置");
    } catch {
      showToast("恢复默认设置失败");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="settings-shell" style={shellThemeStyle}>
      <aside className="settings-sidebar" aria-label="设置分组导航">
        <div className="sidebar-pet-profile">
          <div className="sidebar-pet-avatar">
            <img
              src={currentPetProfile.assets.idle.src}
              alt={currentPetProfile.assets.idle.alt}
              className={settings.flipHorizontal ? "is-flipped" : undefined}
              draggable={false}
            />
          </div>
          <div className="sidebar-pet-meta">
            <div className="sidebar-pet-name">{currentPetProfile.name}</div>
            <div className="sidebar-app-version">
              {currentPetCategory.name} · v{appVersion}
            </div>
          </div>
        </div>

        <nav className="settings-nav" role="tablist" aria-orientation="vertical">
          {SETTINGS_NAV_ITEMS.map((item) => {
            const active = item.id === activeSection;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`settings-nav-item ${active ? "is-active" : ""}`}
                onClick={() => {
                  setActiveSection(item.id);
                  setConfirmingReset(false);
                }}
              >
                <SectionIcon section={item.id} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-actions">
          <button
            type="button"
            className="settings-btn settings-sidebar-btn"
            onClick={() => {
              void closeSettingsWindow();
            }}
          >
            关闭设置
          </button>
          <button
            type="button"
            className="settings-btn settings-btn-danger settings-sidebar-btn"
            onClick={() => {
              void exitApp();
            }}
          >
            退出程序
          </button>
        </div>
      </aside>

      <main className="settings-content" role="tabpanel">
        <header className="settings-header">
          <h1 className="settings-title">{activeNavMeta.label}</h1>
          <p className="settings-subtitle">{activeNavMeta.subtitle}</p>
        </header>

        {activeSection === "general" && (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">开机自动启动</div>
                <div className="settings-desc">
                  登录 Windows 时自动运行 Desktop Pet（写入当前用户启动项，免管理员权限）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoStart}
                  aria-label="开机自动启动"
                  className={`settings-switch ${settings.autoStart ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      autoStart: !prev.autoStart,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启动时隐藏到系统托盘</div>
                <div className="settings-desc">
                  程序启动后默认隐身驻留右下角系统托盘，点击托盘图标即可召唤宠物
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.startMinimized}
                  aria-label="启动时隐藏到系统托盘"
                  className={`settings-switch ${settings.startMinimized ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      startMinimized: !prev.startMinimized,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">记住上次桌面位置</div>
                <div className="settings-desc">
                  自动记录宠物在桌面上的停留坐标，下次启动时恢复原位（关闭则每次回到右下角）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.rememberPosition}
                  aria-label="记住上次桌面位置"
                  className={`settings-switch ${settings.rememberPosition ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      rememberPosition: !prev.rememberPosition,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">锁定桌面位置</div>
                <div className="settings-desc">
                  开启后禁止左键拖拽移动并暂停自主漫步，避免误拖宠物，点击互动与右键菜单仍可用
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.lockPosition}
                  aria-label="锁定桌面位置"
                  className={`settings-switch ${settings.lockPosition ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      lockPosition: !prev.lockPosition,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">快捷控制</div>
                <div className="settings-desc">快速隐藏/显示桌面上的宠物，或将宠物归位至右下角</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void handleTogglePetVisibility();
                  }}
                >
                  {petVisible ? "隐藏宠物" : "显示宠物"}
                </button>
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void handleResetPetPosition();
                  }}
                >
                  重置到右下角
                </button>
              </div>
            </div>
          </div>
        )}

        {activeSection === "pets" && (
          <PetGallery
            currentPetId={settings.petId}
            flipHorizontal={settings.flipHorizontal}
            onSelectPet={(petId) => {
              if (settings.petId === petId) {
                return;
              }
              updateNonLlmSettings((prev) => ({ ...prev, petId }));
            }}
          />
        )}

        {activeSection === "appearance" && (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="pet-scale-slider">
                  宠物大小
                </label>
                <div className="settings-desc">按比例缩放宠物与窗口尺寸，范围 20% 至 180%</div>
              </div>
              <div className="settings-row-control settings-slider-control">
                <input
                  id="pet-scale-slider"
                  type="range"
                  className="settings-range"
                  min={20}
                  max={180}
                  step={5}
                  value={scalePercent}
                  onChange={(event) => {
                    const nextScale = Number(event.target.value) / 100;
                    updateNonLlmSettings((prev) => ({ ...prev, scale: nextScale }));
                  }}
                />
                <span className="settings-metric">{scalePercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={scalePercent === 100}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({ ...prev, scale: 1 }))
                  }
                >
                  恢复 100%
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="pet-opacity-slider">
                  宠物透明度
                </label>
                <div className="settings-desc">仅作用于宠物本体，右键控制菜单始终保持清晰可读</div>
              </div>
              <div className="settings-row-control settings-slider-control">
                <input
                  id="pet-opacity-slider"
                  type="range"
                  className="settings-range"
                  min={40}
                  max={100}
                  step={5}
                  value={opacityPercent}
                  onChange={(event) => {
                    const nextOpacity = Number(event.target.value) / 100;
                    updateNonLlmSettings((prev) => ({ ...prev, opacity: nextOpacity }));
                  }}
                />
                <span className="settings-metric">{opacityPercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={opacityPercent === 100}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({ ...prev, opacity: 1 }))
                  }
                >
                  恢复 100%
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">默认水平镜像翻转</div>
                <div className="settings-desc">在待机、开心与交互状态时左右翻转宠物朝向</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.flipHorizontal}
                  aria-label="默认水平镜像翻转"
                  className={`settings-switch ${settings.flipHorizontal ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      flipHorizontal: !prev.flipHorizontal,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>
          </div>
        )}

        {activeSection === "behavior" && (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">窗口置顶</div>
                <div className="settings-desc">始终保持宠物显示在其他常规桌面窗口之上</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.alwaysOnTop}
                  aria-label="窗口置顶"
                  className={`settings-switch ${settings.alwaysOnTop ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      alwaysOnTop: !prev.alwaysOnTop,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">锁定鼠标穿透</div>
                <div className="settings-desc">
                  开启后鼠标点击将直接穿透宠物本体，需通过右下角系统托盘菜单关闭锁定
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.passthroughLocked}
                  aria-label="锁定鼠标穿透"
                  className={`settings-switch ${settings.passthroughLocked ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      passthroughLocked: !prev.passthroughLocked,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">桌面自主漫步</div>
                <div className="settings-desc">
                  待机空闲时在当前显示器工作区内偶尔散步（开启「锁定桌面位置」时会自动暂停）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoWalkEnabled}
                  aria-label="桌面自主漫步"
                  className={`settings-switch ${settings.autoWalkEnabled ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      autoWalkEnabled: !prev.autoWalkEnabled,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">漫步移动速度</div>
                <div className="settings-desc">调整宠物自主在桌面上走动时的步伐节奏</div>
              </div>
              <div className="settings-row-control">
                <div className="settings-segmented" role="radiogroup" aria-label="漫步移动速度">
                  {WALK_SPEED_OPTIONS.map((option) => {
                    const active = settings.walkSpeed === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`settings-segment-btn ${active ? "is-active" : ""}`}
                        disabled={!settings.autoWalkEnabled}
                        onClick={() => {
                          if (active) {
                            return;
                          }
                          updateNonLlmSettings((prev) => ({
                            ...prev,
                            walkSpeed: option.value,
                          }));
                        }}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">显示互动台词气泡</div>
                <div className="settings-desc">点击、拖拽、切换角色或进入打盹状态时弹出台词气泡</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showSpeechBubble}
                  aria-label="显示互动台词气泡"
                  className={`settings-switch ${settings.showSpeechBubble ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      showSpeechBubble: !prev.showSpeechBubble,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="bubble-duration-select">
                  台词气泡显示时长
                </label>
                <div className="settings-desc">互动台词弹出后自动淡出隐藏的停留时间</div>
              </div>
              <div className="settings-row-control">
                <select
                  id="bubble-duration-select"
                  className="settings-select"
                  disabled={!settings.showSpeechBubble}
                  value={settings.bubbleDurationSeconds}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      bubbleDurationSeconds: seconds,
                    }));
                  }}
                >
                  {bubbleDurationOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">连续点击触发「生气」反应</div>
                <div className="settings-desc">3 秒内连续点击 4 次以上会生气吐槽，关闭则始终保持开心反应</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.enableAngryReaction}
                  aria-label="连续点击触发生气反应"
                  className={`settings-switch ${settings.enableAngryReaction ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      enableAngryReaction: !prev.enableAngryReaction,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="idle-sleep-select">
                  无操作自动打盹
                </label>
                <div className="settings-desc">超过设定时长未互动时，宠物将自动进入犯困待机状态</div>
              </div>
              <div className="settings-row-control">
                <select
                  id="idle-sleep-select"
                  className="settings-select"
                  value={settings.idleSleepSeconds}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      idleSleepSeconds: seconds,
                    }));
                  }}
                >
                  {idleSleepOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {activeSection === "shortcuts" && (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启用全局快捷键</div>
                <div className="settings-desc">
                  在任意应用界面按下组合键即可快速控制宠物显示、穿透、漫步或打开对话窗口
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.shortcuts.enabled}
                  aria-label="启用全局快捷键"
                  className={`settings-switch ${settings.shortcuts.enabled ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      ...prev,
                      shortcuts: {
                        ...prev.shortcuts,
                        enabled: !prev.shortcuts.enabled,
                      },
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            {SHORTCUT_ITEMS.map((item) => {
              const binding = settings.shortcuts.bindings[item.action] ?? "";
              const statusItem = shortcutStatuses[item.action];
              const conflictLabel = duplicateShortcutConflicts[item.action] ?? null;

              let statusBadgeText = "未设置";
              let statusBadgeClass = "shortcut-status-badge";
              if (!settings.shortcuts.enabled) {
                statusBadgeText = "总开关已关闭";
              } else if (conflictLabel) {
                statusBadgeText = "存在冲突";
                statusBadgeClass = "shortcut-status-badge is-error";
              } else if (!binding.trim()) {
                statusBadgeText = "未设置";
              } else if (statusItem?.registered) {
                statusBadgeText = "已生效";
                statusBadgeClass = "shortcut-status-badge is-ok";
              } else if (statusItem?.error) {
                statusBadgeText = "注册失败";
                statusBadgeClass = "shortcut-status-badge is-error";
              } else if (statusItem) {
                statusBadgeText = "已暂停";
              }

              return (
                <div key={item.action} className="settings-row shortcut-row">
                  <div className="settings-row-info">
                    <div className="shortcut-row-head">
                      <span className="settings-label">{item.label}</span>
                      <span className={statusBadgeClass}>{statusBadgeText}</span>
                    </div>
                    <div className="settings-desc">{item.description}</div>
                  </div>
                  <div className="settings-row-control">
                    <ShortcutRecorder
                      actionLabel={item.label}
                      value={binding}
                      defaultValue={DEFAULT_APP_SETTINGS.shortcuts.bindings[item.action]}
                      conflictLabel={conflictLabel}
                      statusError={statusItem?.error ?? null}
                      disabled={!settings.shortcuts.enabled}
                      onChange={(nextValue) => handleShortcutBindingChange(item.action, nextValue)}
                      onRecordingChange={(recording) =>
                        handleShortcutRecordingChange(item.action, recording)
                      }
                    />
                  </div>
                </div>
              );
            })}

            <div className="shortcut-footer-actions">
              <div className="settings-desc">
                点击任意快捷键区域后按下目标组合键即可录制，录制期间会暂时挂起全局热键响应
              </div>
              <button
                type="button"
                className="settings-btn"
                onClick={handleRestoreDefaultShortcuts}
              >
                恢复默认快捷键
              </button>
            </div>
          </div>
        )}

        {activeSection === "llm" && (
          <form className="settings-section" onSubmit={handleSaveLlm}>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启用 AI 对话</div>
                <div className="settings-desc">
                  开启后可通过托盘菜单、右键菜单或快捷键呼出 AI 对话窗口，所有配置仅保存在本机
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={llmDraft.enabled}
                  aria-label="启用 AI 对话"
                  className={`settings-switch ${llmDraft.enabled ? "is-checked" : ""}`}
                  onClick={() => updateLlmField("enabled", !llmDraft.enabled)}
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-field-row">
              <label className="settings-label" htmlFor="llm-base-url">
                API Base URL
              </label>
              <input
                id="llm-base-url"
                type="text"
                inputMode="url"
                className="settings-input"
                placeholder="例如：https://api.openai.com/v1"
                value={llmDraft.baseUrl}
                onChange={(event) => updateLlmField("baseUrl", event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="settings-desc">兼容 OpenAI 协议的接口地址前缀</div>
            </div>

            <div className="settings-field-row">
              <label className="settings-label" htmlFor="llm-model">
                模型名称
              </label>
              <input
                id="llm-model"
                type="text"
                className="settings-input"
                placeholder="例如：gpt-4o-mini / deepseek-chat"
                value={llmDraft.model}
                onChange={(event) => updateLlmField("model", event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div className="settings-field-row">
              <label className="settings-label" htmlFor="llm-api-key">
                API Key
              </label>
              <div className="settings-secret-group">
                <input
                  id="llm-api-key"
                  type={showApiKey ? "text" : "password"}
                  className="settings-input"
                  placeholder="输入你的接口密钥"
                  value={llmDraft.apiKey}
                  onChange={(event) => updateLlmField("apiKey", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  onClick={() => setShowApiKey((prev) => !prev)}
                >
                  {showApiKey ? "隐藏" : "显示"}
                </button>
              </div>
              <div className="settings-desc">
                密钥仅存于本机 %APPDATA% 用户配置目录中，绝不写入项目源码或上传至其他位置
              </div>
            </div>

            <div className="settings-field-row">
              <div className="settings-label-row">
                <label className="settings-label" htmlFor="llm-system-prompt">
                  角色系统提示词
                </label>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost settings-btn-compact"
                  onClick={handleResetLlmPersona}
                >
                  重置人设
                </button>
              </div>
              <textarea
                id="llm-system-prompt"
                className="settings-textarea"
                rows={4}
                placeholder="为桌面宠物设定语气、性格与回复风格（可选）"
                value={llmDraft.systemPrompt}
                onChange={(event) => updateLlmField("systemPrompt", event.target.value)}
              />
              <div className="settings-desc">
                默认自动填入当前角色官方人设，支持自由修改，点击「重置人设」可随时恢复。
              </div>
            </div>

            <div className="settings-form-actions">
              <button
                type="submit"
                className="settings-btn settings-btn-primary"
                disabled={savingLlm}
              >
                {savingLlm ? "正在保存..." : "保存 AI 配置"}
              </button>
              <button
                type="button"
                className="settings-btn"
                disabled={savingLlm || testingLlm}
                onClick={() => {
                  void handleTestLlmConnection();
                }}
              >
                {testingLlm ? "正在测试..." : "测试连接"}
              </button>
              <button
                type="button"
                className="settings-btn"
                onClick={() => {
                  void handleOpenChatWindow();
                }}
              >
                打开对话窗口
              </button>
              {llmDirty && (
                <>
                  <button
                    type="button"
                    className="settings-btn settings-btn-ghost"
                    disabled={savingLlm}
                    onClick={handleDiscardLlm}
                  >
                    放弃修改
                  </button>
                  <span className="settings-draft-hint">存在未保存的编辑内容</span>
                </>
              )}
            </div>
            {llmFeedback.kind !== "idle" && (
              <div className="settings-form-feedback">
                <span
                  className={`settings-status-text ${
                    llmFeedback.kind === "success" ? "is-success" : "is-error"
                  }`}
                >
                  {llmFeedback.message}
                </span>
              </div>
            )}
          </form>
        )}

        {activeSection === "about" && (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">应用名称</div>
                <div className="settings-desc">Windows 轻量级透明桌面宠物应用</div>
              </div>
              <div className="settings-row-control">
                <span className="settings-value-text">Desktop Pet</span>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">当前版本</div>
                <div className="settings-desc">基于 Tauri 2 + React + TypeScript 构建</div>
              </div>
              <div className="settings-row-control">
                <span className="settings-metric">v{appVersion}</span>
              </div>
            </div>

            <div className="settings-field-row">
              <div className="settings-label">本机配置文件路径</div>
              <div className="settings-path-group">
                <code className="settings-path-code" title={configPath}>
                  {configPath || "加载中..."}
                </code>
                <button
                  type="button"
                  className="settings-btn"
                  disabled={!configPath}
                  onClick={() => {
                    void handleCopyConfigPath();
                  }}
                >
                  {copiedPath ? "已复制" : "复制路径"}
                </button>
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void handleOpenConfigDir();
                  }}
                >
                  打开目录
                </button>
              </div>
              <div className="settings-desc">所有个性化配置与密钥均仅保存在此本机路径下</div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">恢复默认设置</div>
                <div className="settings-desc">
                  将常规、外观、行为、快捷键与 AI 配置全部重置为初始默认值
                </div>
              </div>
              <div className="settings-row-control">
                {!confirmingReset ? (
                  <button
                    type="button"
                    className="settings-btn settings-btn-danger"
                    onClick={() => setConfirmingReset(true)}
                  >
                    恢复默认设置
                  </button>
                ) : (
                  <div className="settings-confirm-inline">
                    <span className="settings-confirm-label">确定重置全部配置？</span>
                    <button
                      type="button"
                      className="settings-btn settings-btn-danger-solid"
                      disabled={resetting}
                      onClick={() => {
                        void handleConfirmResetAll();
                      }}
                    >
                      {resetting ? "重置中..." : "确认恢复"}
                    </button>
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      disabled={resetting}
                      onClick={() => setConfirmingReset(false)}
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="settings-row settings-row-danger">
              <div className="settings-row-info">
                <div className="settings-label">退出 Desktop Pet</div>
                <div className="settings-desc">立即关闭宠物主窗口、设置窗口并停止后台驻留进程</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="settings-btn settings-btn-danger-solid"
                  onClick={() => {
                    void exitApp();
                  }}
                >
                  退出程序
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {toastText && (
        <div className="settings-toast" role="status" aria-live="polite">
          {toastText}
        </div>
      )}
    </div>
  );
}

export default SettingsWindow;

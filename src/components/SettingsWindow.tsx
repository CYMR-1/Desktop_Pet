import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  findPetFeatureDescriptor,
  getFeatureIdFromSection,
  getPetFeatureDescriptors,
  getPetFeatureValues,
  getVisibleSettingsNavItems,
  isValidSettingsSection,
  resolveVisibleSettingsSection,
} from "../core/petFeatures";
import { getPetCategory, getPetProfile } from "../core/petRegistry";
import {
  DEFAULT_PROACTIVE_MINUTES,
  PROACTIVE_MAX_MINUTES,
  PROACTIVE_MIN_MINUTES,
  clampProactiveMinutes,
} from "../core/proactive";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AppSettingsPatch,
  type EdgeBehavior,
  type GameCompatBehavior,
  type PublicLlmSettings,
  type SettingsSection,
  type ShortcutActionId,
  type ShortcutStatusItem,
  type WalkSpeed,
} from "../core/types";
import {
  closeSettingsWindow,
  consumePendingSettingsSection,
  exitApp,
  getPetVisibility,
  getSettings,
  getShortcutStatuses,
  isTauriRuntime,
  openChatWindow,
  openConfigDir,
  patchSettings,
  patchPetFeatureSettings,
  resetPetPosition,
  resetSettings,
  saveLlmSettings,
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

const EDGE_BEHAVIOR_OPTIONS: { value: EdgeBehavior; label: string }[] = [
  { value: "bounce", label: "反弹继续走" },
  { value: "dock", label: "贴边停靠" },
];

const GAME_COMPAT_BEHAVIOR_OPTIONS: { value: GameCompatBehavior; label: string }[] = [
  { value: "overlay", label: "游戏上方显示（推荐）" },
  { value: "passthrough", label: "取消置顶并穿透" },
  { value: "hide", label: "全屏时自动隐藏" },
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

type LlmDirtyField =
  | "enabled"
  | "baseUrl"
  | "model"
  | "apiKey"
  | "systemPrompt"
  | "screenViewEnabled";

interface LlmFormDraft {
  enabled: boolean;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  /** 是否允许宠物在对话中按用户指令查看屏幕（敏感权限，默认关闭） */
  screenViewEnabled: boolean;
}

/** 将脱敏的 LLM 配置转换为表单草稿（人设为空时自动填入当前角色官方人设） */
function toLlmFormDraft(llm: PublicLlmSettings, petId: string): LlmFormDraft {
  return {
    enabled: llm.enabled,
    baseUrl: llm.baseUrl,
    model: llm.model,
    systemPrompt: llm.systemPrompt.trim()
      ? llm.systemPrompt
      : getPetProfile(petId).defaultSystemPrompt,
    screenViewEnabled: llm.screenViewEnabled,
  };
}

/** 校验 AI 接口地址：远程必须 https://，仅本机环回允许 http://，拒绝 userinfo 与 # */
function validateLlmBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "请填写 API Base URL";
  }
  if (trimmed.includes("#")) {
    return "API Base URL 不能包含 # 片段标识";
  }

  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd > 0) {
    const authority = trimmed.slice(schemeEnd + 3).split(/[/?#]/)[0] ?? "";
    if (authority.includes("@")) {
      return "API Base URL 不能包含用户名或密码信息";
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "API Base URL 格式无效，请填写完整的 https:// 地址";
  }

  if (parsed.username || parsed.password) {
    return "API Base URL 不能包含用户名或密码信息";
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    return "API Base URL 仅支持 https://（本机调试允许 http://localhost 或 127.0.0.1）";
  }

  if (protocol === "http:") {
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1";
    if (!isLoopback) {
      return "远程 API Base URL 必须使用 https://，仅 localhost / 127.0.0.1 / [::1] 允许 http://";
    }
  }

  return null;
}

function canonicalModifierName(token: string): string | null {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
      return "Ctrl";
    case "alt":
    case "option":
      return "Alt";
    case "shift":
      return "Shift";
    case "super":
    case "meta":
    case "win":
    case "cmd":
    case "command":
      return "Super";
    default:
      return null;
  }
}

/** 将快捷键字符串规范化为统一的 Ctrl+Alt+Shift+Super+Key 形式用于冲突比对 */
function normalizeShortcutForConflict(accelerator: string): string {
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return "";
  }

  const modifierSet = new Set<string>();
  const primaryKeys: string[] = [];

  for (const part of parts) {
    const canonicalMod = canonicalModifierName(part);
    if (canonicalMod) {
      modifierSet.add(canonicalMod);
    } else {
      primaryKeys.push(part.toUpperCase());
    }
  }

  const orderedModifiers = ["Ctrl", "Alt", "Shift", "Super"].filter((mod) =>
    modifierSet.has(mod)
  );
  return [...orderedModifiers, ...primaryKeys].join("+");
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
    case "window":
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
    case "behavior":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M3.25 10.5h2.9l1.6-4.4 2.75 7.8 2-3.4h4.25"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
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
    default:
      // 角色专属功能分区：用星形标记，和公共分区在视觉上区分开
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 3.2l1.86 3.77 4.16.6-3.01 2.93.71 4.14L10 12.68l-3.72 1.96.71-4.14L3.98 7.57l4.16-.6L10 3.2Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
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
  const [llmDraft, setLlmDraft] = useState<LlmFormDraft>(() =>
    toLlmFormDraft(DEFAULT_APP_SETTINGS.llm, DEFAULT_APP_SETTINGS.petId)
  );
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [llmDirtyFields, setLlmDirtyFields] = useState<Set<LlmDirtyField>>(() => new Set());
  const [showApiKey, setShowApiKey] = useState(false);
  const [llmFeedback, setLlmFeedback] = useState<{
    kind: "idle" | "success" | "error";
    message: string;
  }>({ kind: "idle", message: "" });
  const [savingLlm, setSavingLlm] = useState(false);
  const [testingLlm, setTestingLlm] = useState(false);
  const [shortcutStatuses, setShortcutStatuses] = useState<Record<string, ShortcutStatusItem>>({});
  const [loadWarning, setLoadWarning] = useState<string | null>(null);

  const [appVersion, setAppVersion] = useState("0.12.0");
  const [configPath, setConfigPath] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  const savedLlmRef = useRef<LlmFormDraft>(
    toLlmFormDraft(DEFAULT_APP_SETTINGS.llm, DEFAULT_APP_SETTINGS.petId)
  );
  /**
   * 人设草稿当前归属的角色
   *
   * 保存人设必须写到「这段文字是给哪个角色写的」那个角色名下，而不是保存那一刻
   * 的当前角色——否则「编辑 A 的人设 → 期间从托盘切到 B → 点保存」会把 A 的
   * 自定义人设写进 B。草稿未编辑时跟随后端当前角色，编辑后锁定为编辑时的角色。
   */
  const llmOwnerPetIdRef = useRef<string>(DEFAULT_APP_SETTINGS.petId);
  const llmDirtyFieldsRef = useRef<Set<LlmDirtyField>>(llmDirtyFields);
  const latestRevisionRef = useRef<number>(DEFAULT_APP_SETTINGS.revision);
  const activeSectionRef = useRef<SettingsSection>(activeSection);
  const recordingActionsRef = useRef<Set<ShortcutActionId>>(new Set());
  const shortcutsPausedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<AppSettingsPatch | null>(null);
  const pendingToastRef = useRef<string>("已保存");
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  settingsRef.current = settings;
  llmDirtyFieldsRef.current = llmDirtyFields;
  activeSectionRef.current = activeSection;

  const llmDirty = llmDirtyFields.size > 0;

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

  /** 将状态数组映射为按动作索引的字典 */
  const applyShortcutStatuses = useCallback((list: ShortcutStatusItem[]) => {
    const statusMap: Record<string, ShortcutStatusItem> = {};
    for (const item of list) {
      statusMap[item.action] = item;
    }
    setShortcutStatuses(statusMap);
  }, []);

  /** 刷新全部全局快捷键的运行时注册状态 */
  const refreshShortcutStatuses = useCallback(async () => {
    try {
      const list = await getShortcutStatuses();
      applyShortcutStatuses(list);
    } catch {
      // 忽略快捷键状态查询异常
    }
  }, [applyShortcutStatuses]);

  /** 仅同步非脏字段的 AI 表单草稿（保留用户正在编辑的其他字段） */
  const syncLlmDraftWithIncoming = useCallback(
    (incomingLlm: PublicLlmSettings, petId: string) => {
      const effective = toLlmFormDraft(incomingLlm, petId);
      savedLlmRef.current = effective;
      const dirty = llmDirtyFieldsRef.current;
      // 草稿归属：用户正在编辑人设时保持原归属（这段文字是为原角色写的），
      // 未编辑时跟随后端当前角色
      if (!dirty.has("systemPrompt")) {
        llmOwnerPetIdRef.current = petId;
      }
      if (dirty.size === 0) {
        setLlmDraft(effective);
        return;
      }
      setLlmDraft((prev) => ({
        enabled: dirty.has("enabled") ? prev.enabled : effective.enabled,
        baseUrl: dirty.has("baseUrl") ? prev.baseUrl : effective.baseUrl,
        model: dirty.has("model") ? prev.model : effective.model,
        systemPrompt: dirty.has("systemPrompt") ? prev.systemPrompt : effective.systemPrompt,
        screenViewEnabled: dirty.has("screenViewEnabled")
          ? prev.screenViewEnabled
          : effective.screenViewEnabled,
      }));
    },
    []
  );

  /** 同步恢复全局快捷键监听（用于切离分区或组件卸载兜底） */
  const restoreShortcutsIfPaused = useCallback(() => {
    recordingActionsRef.current.clear();
    if (!shortcutsPausedRef.current) {
      return;
    }
    shortcutsPausedRef.current = false;
    void setShortcutsPaused(false)
      .then((list) => {
        if (activeSectionRef.current === "shortcuts") {
          applyShortcutStatuses(list);
        }
      })
      .catch(() => {
        // 忽略窗口销毁或非桌面环境的恢复异常
      });
  }, [applyShortcutStatuses]);

  /** 通过 120ms 防抖增量提交常规/外观/行为/快捷键补丁（绝不覆盖未修改字段） */
  const schedulePatchSave = useCallback(
    (patch: AppSettingsPatch, toastMessage = "已保存") => {
      pendingPatchRef.current = {
        ...(pendingPatchRef.current ?? {}),
        ...patch,
      };
      pendingToastRef.current = toastMessage;

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }

      saveTimerRef.current = window.setTimeout(() => {
        const patchToSend = pendingPatchRef.current;
        const message = pendingToastRef.current;
        saveTimerRef.current = null;
        pendingPatchRef.current = null;
        pendingToastRef.current = "已保存";
        if (!patchToSend) {
          return;
        }
        void patchSettings(patchToSend)
          .then((saved) => {
            if (saved.revision < latestRevisionRef.current) {
              return;
            }
            latestRevisionRef.current = saved.revision;
            const merged = pendingPatchRef.current
              ? { ...saved, ...pendingPatchRef.current }
              : saved;
            settingsRef.current = merged;
            setSettings(merged);
            syncLlmDraftWithIncoming(saved.llm, saved.petId);
            showToast(message);
            if (activeSectionRef.current === "shortcuts") {
              void refreshShortcutStatuses();
            }
          })
          .catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            showToast(reason || "保存失败，请重试");
            void getSettings()
              .then((payload) => {
                if (payload.settings.revision < latestRevisionRef.current) {
                  return;
                }
                latestRevisionRef.current = payload.settings.revision;
                settingsRef.current = payload.settings;
                setSettings(payload.settings);
                syncLlmDraftWithIncoming(payload.settings.llm, payload.settings.petId);
              })
              .catch(() => {
                // 回读失败时保持当前界面状态，仅保留上方失败提示
              });
          });
      }, AUTO_SAVE_DEBOUNCE_MS);
    },
    [refreshShortcutStatuses, showToast, syncLlmDraftWithIncoming]
  );

  /** 更新常规/角色/外观/行为/快捷键配置并触发增量防抖保存 */
  const updateNonLlmSettings = useCallback(
    (
      patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
      toastMessage?: string
    ) => {
      const patch =
        typeof patchOrBuilder === "function"
          ? patchOrBuilder(settingsRef.current)
          : patchOrBuilder;
      const next: AppSettings = {
        ...settingsRef.current,
        ...patch,
      };
      settingsRef.current = next;
      setSettings(next);
      schedulePatchSave(patch, toastMessage);
    },
    [schedulePatchSave]
  );

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};
    let unlistenVisibility: () => void = () => {};
    let unlistenNavigate: () => void = () => {};

    const syncVisibility = () => {
      void getPetVisibility()
        .then((visible) => {
          if (!disposed) {
            setPetVisible(visible);
          }
        })
        .catch(() => {
          // 读取可见状态失败时保持上一次状态，不影响其余设置
        });
    };

    // 初始化读取完整配置、宠物可见状态、异常提示与元信息
    void getSettings()
      .then((payload) => {
        if (disposed) {
          return;
        }
        if (payload.loadWarning) {
          setLoadWarning(payload.loadWarning);
        }
        if (payload.settings.revision >= latestRevisionRef.current) {
          latestRevisionRef.current = payload.settings.revision;
          const effectiveLlm = toLlmFormDraft(payload.settings.llm, payload.settings.petId);
          settingsRef.current = payload.settings;
          setSettings(payload.settings);
          savedLlmRef.current = effectiveLlm;
          llmOwnerPetIdRef.current = payload.settings.petId;
          setLlmDraft(effectiveLlm);
          setApiKeyDraft("");
          setClearApiKey(false);
          setShowApiKey(false);
          setLlmDirtyFields(new Set());
        }
        setAppVersion(payload.appVersion);
        setConfigPath(payload.configPath);
      })
      .catch((error: unknown) => {
        if (disposed) {
          return;
        }
        const reason = error instanceof Error ? error.message : String(error);
        setLoadWarning(
          `读取本机配置失败，界面当前展示的是默认值：${reason || "未知错误"}`
        );
      });
    syncVisibility();

    // 订阅配置广播：忽略旧版本号广播，且仅同步未处于编辑态的 AI 表单字段
    void subscribeSettingsChanged((incoming) => {
      if (disposed || incoming.revision < latestRevisionRef.current) {
        return;
      }
      latestRevisionRef.current = incoming.revision;
      const merged = pendingPatchRef.current
        ? { ...incoming, ...pendingPatchRef.current }
        : incoming;
      settingsRef.current = merged;
      setSettings(merged);
      syncLlmDraftWithIncoming(incoming.llm, incoming.petId);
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

    // 订阅设置窗口直达分区跳转事件，并在监听就绪后消费建窗期间缓冲的目标分区
    void subscribeSettingsNavigate((section) => {
      if (!disposed) {
        setActiveSection(section);
        setConfirmingReset(false);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
        return;
      }
      unlistenNavigate = unlisten;
      void consumePendingSettingsSection().then((pendingSection) => {
        if (!disposed && pendingSection) {
          setActiveSection(pendingSection);
          setConfirmingReset(false);
        }
      });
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
      if (pendingPatchRef.current) {
        const pendingPatch = pendingPatchRef.current;
        pendingPatchRef.current = null;
        void patchSettings(pendingPatch);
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
  }, [refreshShortcutStatuses, syncLlmDraftWithIncoming]);

  // 进入快捷键分区时刷新注册状态；切离该分区时务必恢复全局快捷键监听
  useEffect(() => {
    if (activeSection === "shortcuts") {
      void refreshShortcutStatuses();
      return;
    }
    restoreShortcutsIfPaused();
  }, [activeSection, refreshShortcutStatuses, restoreShortcutsIfPaused]);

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

  const activeFeatureDescriptor = useMemo(() => {
    const featureId = getFeatureIdFromSection(activeSection);
    if (!featureId) {
      return null;
    }
    const descriptor = findPetFeatureDescriptor(featureId);
    if (!descriptor) {
      return null;
    }
    // 分区可见性已由上面的回落 effect 收窄，这里是第二道防御：
    // 角色没有该能力时绝不渲染设置项
    const owned = getPetFeatureDescriptors(currentPetProfile).some(
      (item) => item.id === descriptor.id
    );
    return owned ? descriptor : null;
  }, [activeSection, currentPetProfile]);

  /** 切换某个角色专属功能里的布尔设置项 */
  const handleTogglePetFeature = useCallback(
    async (featureId: string, key: string, nextValue: boolean) => {
      // owner 在点击这一刻就确定：之后即使从托盘切了角色，本次补丁仍然落在原角色名下
      const ownerPetId = settingsRef.current.petId;
      try {
        const updated = await patchPetFeatureSettings({
          ownerPetId,
          featureId,
          patch: { [key]: nextValue },
        });
        if (updated.revision >= latestRevisionRef.current) {
          latestRevisionRef.current = updated.revision;
          settingsRef.current = updated;
          setSettings(updated);
        }
        showToast("已保存");
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        showToast(reason || "保存角色专属设置失败");
      }
    },
    [showToast]
  );

  const currentPetCategory = getPetCategory(currentPetProfile.categoryId);

  /** 当前角色可见的设置分区：公共分区 + 它自己声明且实现齐备的专属分区 */
  const visibleNavItems = useMemo(
    () => getVisibleSettingsNavItems(currentPetProfile),
    [currentPetProfile]
  );

  const activeNavMeta = useMemo(
    () => visibleNavItems.find((item) => item.id === activeSection) ?? visibleNavItems[0],
    [activeSection, visibleNavItems]
  );

  // 切角后原来停留的专属分区可能已经不属于当前角色（例如从爱弥斯切到胡桃）：
  // 统一回落到「行为与互动」，而不是把一个空页面留给用户。直达链接、
  // 跳转事件与待消费跳转最终都会走到这里，是可见性的最后一道闸门。
  useEffect(() => {
    const resolved = resolveVisibleSettingsSection(activeSection, currentPetProfile);
    if (resolved !== activeSection) {
      setActiveSection(resolved);
      setConfirmingReset(false);
    }
  }, [activeSection, currentPetProfile]);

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

  // 主动搭话间隔使用「开关 + 分钟输入」，支持 1–60 分钟的任意自定义时长
  const proactiveEnabled = settings.proactiveChatSeconds > 0;
  const [proactiveMinutesDraft, setProactiveMinutesDraft] = useState<string>(
    String(
      clampProactiveMinutes(
        settings.proactiveChatSeconds > 0
          ? settings.proactiveChatSeconds / 60
          : DEFAULT_PROACTIVE_MINUTES
      )
    )
  );

  // 设置被其它入口修改（托盘/其它窗口）时同步输入框显示；关闭状态保留上次的分钟数
  useEffect(() => {
    if (settings.proactiveChatSeconds > 0) {
      setProactiveMinutesDraft(
        String(clampProactiveMinutes(settings.proactiveChatSeconds / 60))
      );
    }
  }, [settings.proactiveChatSeconds]);

  const applyProactiveMinutes = (raw: string) => {
    const trimmed = raw.trim();
    const minutes =
      trimmed === ""
        ? DEFAULT_PROACTIVE_MINUTES
        : clampProactiveMinutes(Number(trimmed), DEFAULT_PROACTIVE_MINUTES);
    setProactiveMinutesDraft(String(minutes));
    updateNonLlmSettings({ proactiveChatSeconds: minutes * 60 });
  };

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

  const updateLlmField = <K extends keyof LlmFormDraft>(key: K, value: LlmFormDraft[K]) => {
    setLlmDraft((prev) => ({ ...prev, [key]: value }));
    setLlmDirtyFields((prev) => {
      const next = new Set(prev);
      if (value === savedLlmRef.current[key]) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    setLlmFeedback((prev) => (prev.kind === "idle" ? prev : { kind: "idle", message: "" }));
  };

  const handleApiKeyDraftChange = (nextValue: string) => {
    setApiKeyDraft(nextValue);
    const hasInput = nextValue.trim().length > 0;
    const nextClear = hasInput ? false : clearApiKey;
    if (hasInput && clearApiKey) {
      setClearApiKey(false);
    }
    setLlmDirtyFields((prev) => {
      const next = new Set(prev);
      if (hasInput || nextClear) {
        next.add("apiKey");
      } else {
        next.delete("apiKey");
      }
      return next;
    });
    setLlmFeedback((prev) => (prev.kind === "idle" ? prev : { kind: "idle", message: "" }));
  };

  const handleToggleClearApiKey = () => {
    const nextClear = !clearApiKey;
    setClearApiKey(nextClear);
    if (nextClear) {
      setApiKeyDraft("");
      setShowApiKey(false);
    }
    const hasInput = !nextClear && apiKeyDraft.trim().length > 0;
    setLlmDirtyFields((prev) => {
      const next = new Set(prev);
      if (nextClear || hasInput) {
        next.add("apiKey");
      } else {
        next.delete("apiKey");
      }
      return next;
    });
    setLlmFeedback((prev) => (prev.kind === "idle" ? prev : { kind: "idle", message: "" }));
  };

  const handleSaveLlm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingLlm) {
      return;
    }

    const trimmedBaseUrl = llmDraft.baseUrl.trim();
    const trimmedModel = llmDraft.model.trim();

    // 仅在启用 AI 对话时校验必填接口地址（远程 https://）与模型名称；关闭启用时允许保存草稿
    if (llmDraft.enabled) {
      const urlError = validateLlmBaseUrl(trimmedBaseUrl);
      if (urlError) {
        setLlmFeedback({ kind: "error", message: urlError });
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

    setSavingLlm(true);
    setLlmFeedback({ kind: "idle", message: "" });

    try {
      const trimmedApiKey = apiKeyDraft.trim();
      const apiKeyUpdate: string | null = trimmedApiKey
        ? trimmedApiKey
        : clearApiKey
          ? ""
          : null;

      const saved = await saveLlmSettings({
        enabled: llmDraft.enabled,
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        apiKeyUpdate,
        systemPrompt: llmDraft.systemPrompt,
        systemPromptTouched: llmDirtyFieldsRef.current.has("systemPrompt"),
        screenViewEnabled: llmDraft.screenViewEnabled,
        expectedPetId: llmOwnerPetIdRef.current,
      });

      if (saved.revision >= latestRevisionRef.current) {
        latestRevisionRef.current = saved.revision;
        const merged = pendingPatchRef.current
          ? { ...saved, ...pendingPatchRef.current }
          : saved;
        settingsRef.current = merged;
        setSettings(merged);
      }

      const effectiveLlm = toLlmFormDraft(saved.llm, saved.petId);
      savedLlmRef.current = effectiveLlm;
      setLlmDraft(effectiveLlm);
      setApiKeyDraft("");
      setClearApiKey(false);
      setShowApiKey(false);
      setLlmDirtyFields(new Set());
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
    setApiKeyDraft("");
    setClearApiKey(false);
    setShowApiKey(false);
    setLlmDirtyFields(new Set());
    setLlmFeedback({ kind: "idle", message: "" });
  };

  /** 重置系统提示词为当前角色官方人设，并标记 systemPrompt 已触碰 */
  const handleResetLlmPersona = () => {
    const officialPrompt = currentPetProfile.defaultSystemPrompt;
    setLlmDraft((prev) => ({
      ...prev,
      systemPrompt: officialPrompt,
    }));
    setLlmDirtyFields((prev) => {
      const next = new Set(prev);
      next.add("systemPrompt");
      return next;
    });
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
    const urlError = validateLlmBaseUrl(trimmedBaseUrl);
    if (urlError) {
      setLlmFeedback({ kind: "error", message: urlError });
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
      const trimmedApiKey = apiKeyDraft.trim();
      const apiKeyParam: string | null = trimmedApiKey
        ? trimmedApiKey
        : clearApiKey
          ? ""
          : null;

      const result = await testLlmConnection({
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        apiKey: apiKeyParam,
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

  /** 检测当前快捷键表中的跨动作重复绑定（规范化比对，用于提示异常磁盘配置） */
  const duplicateShortcutConflicts = useMemo(() => {
    const conflicts: Partial<Record<ShortcutActionId, string>> = {};
    for (const item of SHORTCUT_ITEMS) {
      const current = normalizeShortcutForConflict(
        settings.shortcuts.bindings[item.action] ?? ""
      );
      if (!current) {
        continue;
      }
      const conflictOther = SHORTCUT_ITEMS.find(
        (other) =>
          other.action !== item.action &&
          normalizeShortcutForConflict(settings.shortcuts.bindings[other.action] ?? "") ===
            current
      );
      if (conflictOther) {
        conflicts[item.action] = conflictOther.label;
      }
    }
    return conflicts;
  }, [settings.shortcuts.bindings]);

  /** 更新单项快捷键绑定（规范化比对并阻止本页重复占用） */
  const handleShortcutBindingChange = useCallback(
    (action: ShortcutActionId, nextValue: string) => {
      const trimmed = nextValue.trim();
      const normalized = normalizeShortcutForConflict(trimmed);
      if (normalized) {
        const conflictItem = SHORTCUT_ITEMS.find(
          (item) =>
            item.action !== action &&
            normalizeShortcutForConflict(
              settingsRef.current.shortcuts.bindings[item.action] ?? ""
            ) === normalized
        );
        if (conflictItem) {
          showToast(`该快捷键已被「${conflictItem.label}」占用`);
          return;
        }
      }

      updateNonLlmSettings((prev) => ({
        shortcuts: {
          ...prev.shortcuts,
          bindings: {
            ...prev.shortcuts.bindings,
            [action]: normalized || trimmed,
          },
        },
      }));
    },
    [showToast, updateNonLlmSettings]
  );

  /** 联动快捷键录制框状态与后端热键暂停开关，返回是否允许进入录制 */
  const handleShortcutRecordingChange = useCallback(
    async (action: ShortcutActionId, recording: boolean): Promise<boolean> => {
      if (recording) {
        recordingActionsRef.current.add(action);
      } else {
        recordingActionsRef.current.delete(action);
      }

      const shouldPause = recordingActionsRef.current.size > 0;
      try {
        const nextStatuses = await setShortcutsPaused(shouldPause);
        shortcutsPausedRef.current = shouldPause;
        applyShortcutStatuses(nextStatuses);
        return true;
      } catch (error: unknown) {
        if (recording) {
          recordingActionsRef.current.delete(action);
        }
        shortcutsPausedRef.current = false;
        const reason = error instanceof Error ? error.message : String(error);
        showToast(reason || "暂停全局快捷键失败，请重试");
        return false;
      }
    },
    [applyShortcutStatuses, showToast]
  );

  /** 仅将快捷键分区恢复为默认组合键 */
  const handleRestoreDefaultShortcuts = () => {
    updateNonLlmSettings(
      {
        shortcuts: {
          enabled: DEFAULT_APP_SETTINGS.shortcuts.enabled,
          bindings: { ...DEFAULT_APP_SETTINGS.shortcuts.bindings },
        },
      },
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
      pendingPatchRef.current = null;
      pendingToastRef.current = "已保存";
    }

    setResetting(true);
    try {
      const defaults = await resetSettings();
      const effectiveLlm = toLlmFormDraft(defaults.llm, defaults.petId);
      latestRevisionRef.current = Math.max(latestRevisionRef.current, defaults.revision);
      savedLlmRef.current = effectiveLlm;
      settingsRef.current = defaults;
      setSettings(defaults);
      llmOwnerPetIdRef.current = defaults.petId;
      setLlmDraft(effectiveLlm);
      setApiKeyDraft("");
      setClearApiKey(false);
      setShowApiKey(false);
      setLlmDirtyFields(new Set());
      setLlmFeedback({ kind: "idle", message: "" });
      setLoadWarning(null);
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
          {visibleNavItems.map((item) => {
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

        {loadWarning && (
          <div className="settings-warning-banner" role="alert">
            <span>{loadWarning}</span>
            <button
              type="button"
              className="settings-btn settings-btn-ghost settings-btn-compact"
              onClick={() => setLoadWarning(null)}
            >
              知道了
            </button>
          </div>
        )}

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
              updateNonLlmSettings({ petId });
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
                    updateNonLlmSettings({ scale: nextScale });
                  }}
                />
                <span className="settings-metric">{scalePercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={scalePercent === 100}
                  onClick={() => updateNonLlmSettings({ scale: 1 })}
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
                    updateNonLlmSettings({ opacity: nextOpacity });
                  }}
                />
                <span className="settings-metric">{opacityPercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={opacityPercent === 100}
                  onClick={() => updateNonLlmSettings({ opacity: 1 })}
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

        {activeSection === "window" && (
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
                  开启后鼠标点击将直接穿透宠物本体，需通过右下角系统托盘菜单或快捷键关闭锁定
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
                <div className="settings-label">游戏兼容模式</div>
                <div className="settings-desc">
                  启用后桌面宠物启用防抢焦点机制（WS_EX_NOACTIVATE），可在无边框全屏或窗口化游戏上方保持置顶显示、自动穿透且暂停漫步，避免压屏或误触；若旧版游戏为真独占全屏，请在游戏内设为「无边框全屏」
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.gameCompatMode}
                  aria-label="游戏兼容模式"
                  className={`settings-switch ${settings.gameCompatMode ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      gameCompatMode: !prev.gameCompatMode,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">全屏游戏触发策略</div>
                <div className="settings-desc">
                  {settings.gameCompatMode
                    ? "检测到无边框全屏游戏处于前台时：「游戏上方显示」将持续保活置顶并自动全穿透点击；「取消置顶并穿透」让出前景；「全屏时自动隐藏」则在退出后恢复"
                    : "需先开启上方「游戏兼容模式」才会生效；若需边玩游戏边显示桌宠，开启后默认使用「游戏上方显示（推荐）」"}
                </div>
              </div>
              <div className="settings-row-control">
                <div
                  className={`settings-segmented ${!settings.gameCompatMode ? "is-disabled" : ""}`}
                  role="radiogroup"
                  aria-label="全屏游戏触发策略"
                >
                  {GAME_COMPAT_BEHAVIOR_OPTIONS.map((option) => {
                    const active = settings.gameCompatBehavior === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`settings-segment-btn ${active ? "is-active" : ""}`}
                        disabled={!settings.gameCompatMode}
                        onClick={() => {
                          if (active) {
                            return;
                          }
                          updateNonLlmSettings({ gameCompatBehavior: option.value });
                        }}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeSection === "behavior" && (
          <div className="settings-section">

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
                          updateNonLlmSettings({ walkSpeed: option.value });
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
                <div className="settings-label">撞到屏幕边缘时</div>
                <div className="settings-desc">
                  选择反弹继续漫步，或贴边停靠在屏幕边缘休息（碰撞与贴边均以角色实际轮廓判定，
                  不会停在贴图的透明留白处）
                </div>
              </div>
              <div className="settings-row-control">
                <div className="settings-segmented" role="radiogroup" aria-label="撞边行为">
                  {EDGE_BEHAVIOR_OPTIONS.map((option) => {
                    const active = settings.edgeBehavior === option.value;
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
                          updateNonLlmSettings({ edgeBehavior: option.value });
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
                    updateNonLlmSettings({ bubbleDurationSeconds: seconds });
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
                    updateNonLlmSettings({ idleSleepSeconds: seconds });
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

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="proactive-chat-minutes">
                  空闲定时主动搭话
                </label>
                <div className="settings-desc">
                  默认关闭。开启后，超过设定时长没有与宠物互动时会轻声提醒一句（清晨问候、白天久坐提醒、深夜劝睡），
                  并按设定间隔持续提醒；间隔支持 1–60 分钟自定义，拖拽、菜单或气泡聊天期间不会打扰
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={proactiveEnabled}
                  aria-label="启用空闲定时主动搭话"
                  className={`settings-switch ${proactiveEnabled ? "is-checked" : ""}`}
                  onClick={() => {
                    if (proactiveEnabled) {
                      updateNonLlmSettings({ proactiveChatSeconds: 0 });
                      return;
                    }
                    applyProactiveMinutes(proactiveMinutesDraft);
                  }}
                >
                  <span className="settings-switch-thumb" />
                </button>
                <input
                  id="proactive-chat-minutes"
                  type="number"
                  inputMode="numeric"
                  min={PROACTIVE_MIN_MINUTES}
                  max={PROACTIVE_MAX_MINUTES}
                  step={1}
                  className="settings-input settings-number-input"
                  value={proactiveMinutesDraft}
                  disabled={!proactiveEnabled}
                  aria-label="主动搭话间隔（分钟）"
                  onChange={(event) => {
                    const raw = event.target.value;
                    setProactiveMinutesDraft(raw);
                    // 仅在合法区间内即时保存，避免输入中间态（空值 / 越界）写入配置
                    const minutes = Number(raw);
                    if (
                      Number.isFinite(minutes) &&
                      minutes >= PROACTIVE_MIN_MINUTES &&
                      minutes <= PROACTIVE_MAX_MINUTES
                    ) {
                      updateNonLlmSettings({
                        proactiveChatSeconds: Math.round(minutes) * 60,
                      });
                    }
                  }}
                  onBlur={() => applyProactiveMinutes(proactiveMinutesDraft)}
                />
                <span className="settings-unit-label">分钟</span>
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
                  开启后支持通过独立对话窗口或宠物桌面气泡直接聊天，也可从托盘、右键菜单与快捷键呼出，所有配置仅保存在本机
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

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">允许宠物查看屏幕</div>
                <div className="settings-desc">
                  开启后可在对话中说「看看我的屏幕」类指令，宠物会截取当前显示器画面并交由多模态模型解读；画面仅在本机内存中处理，不会写入磁盘或上传到除已配置接口以外的任何位置，默认关闭
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={llmDraft.screenViewEnabled}
                  aria-label="允许宠物查看屏幕"
                  className={`settings-switch ${llmDraft.screenViewEnabled ? "is-checked" : ""}`}
                  onClick={() =>
                    updateLlmField("screenViewEnabled", !llmDraft.screenViewEnabled)
                  }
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
              <div className="settings-label-row">
                <label className="settings-label" htmlFor="llm-api-key">
                  API Key
                </label>
                {settings.llm.hasApiKey && !clearApiKey && (
                  <span className="settings-key-badge is-configured">已配置</span>
                )}
                {clearApiKey && (
                  <span className="settings-key-badge is-clearing">已标记清除</span>
                )}
              </div>
              <div className="settings-secret-group">
                <input
                  id="llm-api-key"
                  type={showApiKey ? "text" : "password"}
                  className="settings-input"
                  placeholder={
                    clearApiKey
                      ? "保存后将清除已存密钥，或直接输入新密钥"
                      : settings.llm.hasApiKey
                        ? "已配置密钥（留空保持当前密钥，输入新值可覆盖）"
                        : "输入你的接口密钥"
                  }
                  value={apiKeyDraft}
                  onChange={(event) => handleApiKeyDraftChange(event.target.value)}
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
                {(settings.llm.hasApiKey || clearApiKey) && (
                  <button
                    type="button"
                    className={`settings-btn ${clearApiKey ? "settings-btn-ghost" : "settings-btn-danger"}`}
                    onClick={handleToggleClearApiKey}
                  >
                    {clearApiKey ? "取消清除" : "清除密钥"}
                  </button>
                )}
              </div>
              <div className="settings-desc">
                密钥仅存于本机 %APPDATA% 用户配置目录中，保存后不再向前端回显明文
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

        {activeFeatureDescriptor && (
          <div className="settings-section">
            <div className="settings-feature-banner" role="note">
              「{activeFeatureDescriptor.label}」是 {currentPetProfile.name} 独有的功能，
              相关设置只保存在该角色名下；切换到其它角色时此分区会自动隐藏。
            </div>
            {activeFeatureDescriptor.items.map((item) => {
              const values = getPetFeatureValues(settings, activeFeatureDescriptor.id);
              const checked = values[item.key] === true;
              return (
                <div className="settings-row" key={item.key}>
                  <div className="settings-row-info">
                    <div className="settings-label">{item.label}</div>
                    <div className="settings-desc">{item.description}</div>
                  </div>
                  <div className="settings-row-control">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-label={item.label}
                      className={`settings-switch ${checked ? "is-checked" : ""}`}
                      onClick={() => {
                        void handleTogglePetFeature(
                          activeFeatureDescriptor.id,
                          item.key,
                          !checked
                        );
                      }}
                    >
                      <span className="settings-switch-thumb" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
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
              <div className="settings-desc">
                配置文件 settings.json 与按角色隔离的聊天记录目录 chat_history/ 均保存在同一用户本机目录，点击「打开目录」即可直达查看
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">恢复默认设置</div>
                <div className="settings-desc">
                  将常规、外观、窗口、行为、快捷键与 AI 配置全部重置为初始默认值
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

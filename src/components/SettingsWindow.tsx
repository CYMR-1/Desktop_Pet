import { emitTo } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PET_LIST, PET_REGISTRY } from "../core/petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type LlmSettings,
  type PetId,
} from "../core/types";
import {
  getSettings,
  isTauriRuntime,
  resetSettings,
  saveSettings,
  subscribeSettingsChanged,
} from "../core/windowController";

type SettingsSection = "appearance" | "behavior" | "llm" | "about";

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

const PET_TAGLINES: Record<PetId, string> = {
  hutao: "往生堂第七十七代堂主 · 灵动活泼",
  odette: "冰雪与星光伴侣 · 优雅沉静",
};

const AUTO_SAVE_DEBOUNCE_MS = 120;
const TOAST_DURATION_MS = 1800;

interface NavItemConfig {
  id: SettingsSection;
  label: string;
  subtitle: string;
}

const NAV_ITEMS: NavItemConfig[] = [
  {
    id: "appearance",
    label: "外观与角色",
    subtitle: "切换当前陪伴角色，调节桌面显示尺寸与透明度",
  },
  {
    id: "behavior",
    label: "行为与窗口",
    subtitle: "管理置顶、鼠标穿透、台词气泡与闲置打盹策略",
  },
  {
    id: "llm",
    label: "AI 对话",
    subtitle: "提前配置模型接口与角色人设，仅保存在本机用户目录",
  },
  {
    id: "about",
    label: "关于与维护",
    subtitle: "查看版本、本机配置文件路径及恢复默认设置",
  },
];

/** 导航图标（轻量内联 SVG，避免外部图标依赖） */
function SectionIcon({ section }: { section: SettingsSection }) {
  switch (section) {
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
  const [activeSection, setActiveSection] = useState<SettingsSection>("appearance");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [llmDraft, setLlmDraft] = useState<LlmSettings>(DEFAULT_APP_SETTINGS.llm);
  const [llmDirty, setLlmDirty] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [llmFeedback, setLlmFeedback] = useState<{
    kind: "idle" | "success" | "error";
    message: string;
  }>({ kind: "idle", message: "" });
  const [savingLlm, setSavingLlm] = useState(false);

  const [appVersion, setAppVersion] = useState("0.1.2");
  const [configPath, setConfigPath] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);

  const savedLlmRef = useRef<LlmSettings>(DEFAULT_APP_SETTINGS.llm);
  const llmDirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingAutoSaveRef = useRef<AppSettings | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  llmDirtyRef.current = llmDirty;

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

  /** 通过 120ms 防抖自动保存外观与行为变更（绝不附带未保存的 AI 草稿） */
  const scheduleAutoSave = useCallback(
    (nextSettings: AppSettings) => {
      const payloadToSave: AppSettings = {
        ...nextSettings,
        llm: savedLlmRef.current,
      };
      pendingAutoSaveRef.current = payloadToSave;

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }

      saveTimerRef.current = window.setTimeout(() => {
        const target = pendingAutoSaveRef.current;
        saveTimerRef.current = null;
        pendingAutoSaveRef.current = null;
        if (!target) {
          return;
        }
        void saveSettings(target)
          .then((saved) => {
            savedLlmRef.current = saved.llm;
            showToast("已保存");
          })
          .catch(() => {
            showToast("保存失败，请重试");
          });
      }, AUTO_SAVE_DEBOUNCE_MS);
    },
    [showToast]
  );

  /** 更新外观与行为配置并触发防抖自动保存 */
  const updateAppearanceOrBehavior = useCallback(
    (updater: (prev: AppSettings) => AppSettings) => {
      setSettings((prev) => {
        const next = updater(prev);
        scheduleAutoSave(next);
        return next;
      });
    },
    [scheduleAutoSave]
  );

  useEffect(() => {
    let disposed = false;
    let unlistenSettings: () => void = () => {};

    // 初始化读取完整配置与元信息
    void getSettings().then((payload) => {
      if (disposed) {
        return;
      }
      setSettings(payload.settings);
      savedLlmRef.current = payload.settings.llm;
      setLlmDraft(payload.settings.llm);
      setLlmDirty(false);
      setAppVersion(payload.appVersion);
      setConfigPath(payload.configPath);
    });

    // 订阅配置广播：实时同步外观与行为，但严禁覆盖用户未保存的 AI 表单草稿
    void subscribeSettingsChanged((incoming) => {
      if (disposed) {
        return;
      }
      savedLlmRef.current = incoming.llm;
      setSettings((prev) => ({
        ...prev,
        schemaVersion: incoming.schemaVersion,
        petId: incoming.petId,
        scale: incoming.scale,
        opacity: incoming.opacity,
        alwaysOnTop: incoming.alwaysOnTop,
        passthroughLocked: incoming.passthroughLocked,
        showSpeechBubble: incoming.showSpeechBubble,
        idleSleepSeconds: incoming.idleSleepSeconds,
        llm: incoming.llm,
      }));
      if (!llmDirtyRef.current) {
        setLlmDraft(incoming.llm);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenSettings = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenSettings();
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingAutoSaveRef.current) {
        const pending = pendingAutoSaveRef.current;
        pendingAutoSaveRef.current = null;
        void saveSettings(pending);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const currentPetProfile = PET_REGISTRY[settings.petId] ?? PET_REGISTRY.hutao;
  const activeNavMeta = useMemo(
    () => NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0],
    [activeSection]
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

  const handleResetPetPosition = async () => {
    if (isTauriRuntime()) {
      try {
        // 通知主宠物窗口在自身上下文中执行重置，避免移动当前设置窗口
        await emitTo("main", "pet:request-reset-position");
        showToast("已重置宠物位置");
      } catch {
        showToast("重置位置失败");
      }
      return;
    }
    showToast("浏览器预览模式无法移动桌面窗口");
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

    // 取消挂起的自动保存，合并最新外观/行为与 AI 草稿一次性保存
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      pendingAutoSaveRef.current = null;
    }

    setSavingLlm(true);
    setLlmFeedback({ kind: "idle", message: "" });

    try {
      const saved = await saveSettings({
        ...settings,
        llm: {
          ...llmDraft,
          baseUrl: llmDraft.baseUrl.trim(),
          model: llmDraft.model.trim(),
        },
      });
      savedLlmRef.current = saved.llm;
      setSettings(saved);
      setLlmDraft(saved.llm);
      setLlmDirty(false);
      setLlmFeedback({
        kind: "success",
        message: "AI 配置已保存到本机，将在后续对话功能上线后自动生效。",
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
      savedLlmRef.current = defaults.llm;
      setSettings(defaults);
      setLlmDraft(defaults.llm);
      setLlmDirty(false);
      setLlmFeedback({ kind: "idle", message: "" });
      setConfirmingReset(false);
      showToast("已恢复默认设置");
    } catch {
      showToast("恢复默认设置失败");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="settings-shell" data-pet={settings.petId}>
      <aside className="settings-sidebar" aria-label="设置分组导航">
        <div className="sidebar-pet-profile">
          <div className="sidebar-pet-avatar">
            <img
              src={currentPetProfile.assets.idle.src}
              alt={currentPetProfile.assets.idle.alt}
              draggable={false}
            />
          </div>
          <div className="sidebar-pet-meta">
            <div className="sidebar-pet-name">{currentPetProfile.name}</div>
            <div className="sidebar-app-version">Desktop Pet · v{appVersion}</div>
          </div>
        </div>

        <nav className="settings-nav" role="tablist" aria-orientation="vertical">
          {NAV_ITEMS.map((item) => {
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

        <div className="sidebar-footer">
          <span className="sidebar-footer-dot" aria-hidden="true" />
          <span>Windows 桌面工坊</span>
        </div>
      </aside>

      <main className="settings-content" role="tabpanel">
        <header className="settings-header">
          <h1 className="settings-title">{activeNavMeta.label}</h1>
          <p className="settings-subtitle">{activeNavMeta.subtitle}</p>
        </header>

        {activeSection === "appearance" && (
          <div className="settings-section">
            <div className="settings-block">
              <div className="settings-block-head">
                <div className="settings-label">陪伴角色</div>
                <div className="settings-desc">选择当前显示在桌面上的宠物角色，主题强调色会同步切换</div>
              </div>
              <div className="pet-card-grid" role="radiogroup" aria-label="选择宠物角色">
                {PET_LIST.map((pet) => {
                  const selected = settings.petId === pet.id;
                  return (
                    <button
                      key={pet.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`pet-choice-card ${selected ? "is-selected" : ""}`}
                      onClick={() =>
                        updateAppearanceOrBehavior((prev) =>
                          prev.petId === pet.id ? prev : { ...prev, petId: pet.id }
                        )
                      }
                    >
                      <div className="pet-choice-figure">
                        <img
                          src={pet.assets.idle.src}
                          alt={pet.assets.idle.alt}
                          draggable={false}
                        />
                      </div>
                      <div className="pet-choice-info">
                        <div className="pet-choice-title-row">
                          <span className="pet-choice-name">{pet.name}</span>
                          {selected && <span className="pet-choice-tag">当前</span>}
                        </div>
                        <span className="pet-choice-desc">{PET_TAGLINES[pet.id]}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="pet-scale-slider">
                  宠物大小
                </label>
                <div className="settings-desc">按比例缩放宠物与窗口尺寸，范围 70% 至 130%</div>
              </div>
              <div className="settings-row-control settings-slider-control">
                <input
                  id="pet-scale-slider"
                  type="range"
                  className="settings-range"
                  min={70}
                  max={130}
                  step={5}
                  value={scalePercent}
                  onChange={(event) => {
                    const nextScale = Number(event.target.value) / 100;
                    updateAppearanceOrBehavior((prev) => ({ ...prev, scale: nextScale }));
                  }}
                />
                <span className="settings-metric">{scalePercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={scalePercent === 100}
                  onClick={() =>
                    updateAppearanceOrBehavior((prev) => ({ ...prev, scale: 1 }))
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
                    updateAppearanceOrBehavior((prev) => ({ ...prev, opacity: nextOpacity }));
                  }}
                />
                <span className="settings-metric">{opacityPercent}%</span>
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
                    updateAppearanceOrBehavior((prev) => ({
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
                    updateAppearanceOrBehavior((prev) => ({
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
                    updateAppearanceOrBehavior((prev) => ({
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
                    updateAppearanceOrBehavior((prev) => ({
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

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">桌面位置校准</div>
                <div className="settings-desc">宠物被拖离视野或更换显示器分辨率后，可一键归位</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void handleResetPetPosition();
                  }}
                >
                  重置宠物到右下角
                </button>
              </div>
            </div>
          </div>
        )}

        {activeSection === "llm" && (
          <form className="settings-section" onSubmit={handleSaveLlm}>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启用 AI 对话</div>
                <div className="settings-desc">配置仅保存在本机，对话交互将在后续版本接入</div>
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
              <label className="settings-label" htmlFor="llm-system-prompt">
                角色系统提示词
              </label>
              <textarea
                id="llm-system-prompt"
                className="settings-textarea"
                rows={4}
                placeholder="为桌面宠物设定语气、性格与回复风格（可选）"
                value={llmDraft.systemPrompt}
                onChange={(event) => updateLlmField("systemPrompt", event.target.value)}
              />
            </div>

            <div className="settings-form-actions">
              <button
                type="submit"
                className="settings-btn settings-btn-primary"
                disabled={savingLlm}
              >
                {savingLlm ? "正在保存..." : "保存 AI 配置"}
              </button>
              {llmDirty && (
                <span className="settings-draft-hint">存在未保存的编辑内容</span>
              )}
              {!llmDirty && llmFeedback.kind === "success" && (
                <span className="settings-status-text is-success">{llmFeedback.message}</span>
              )}
              {llmFeedback.kind === "error" && (
                <span className="settings-status-text is-error">{llmFeedback.message}</span>
              )}
            </div>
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
              </div>
              <div className="settings-desc">所有个性化配置与密钥均仅保存在此本机路径下</div>
            </div>

            <div className="settings-row settings-row-danger">
              <div className="settings-row-info">
                <div className="settings-label">恢复默认设置</div>
                <div className="settings-desc">
                  将角色、缩放、透明度、窗口行为与 AI 配置全部重置为初始默认值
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

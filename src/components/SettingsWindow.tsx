import "./settings/styles/index.css";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { resolveEffectiveSettingsTheme } from "../core/settingsTheme";
import type { StudioSectionId } from "../core/types";
import { SettingsBanners, SettingsHeader } from "./settings/chrome/SettingsHeader";
import { SettingsSearchModal } from "./settings/chrome/SettingsSearchModal";
import { SettingsSidebar } from "./settings/chrome/SettingsSidebar";
import {
  computeAccentThemeVars,
  renderSectionContent,
} from "./settings/registry/sectionRegistry";
import {
  SettingsProvider,
  useSettingsActions,
  useSettingsState,
} from "./settings/store/SettingsContext";

const HIGHLIGHT_DURATION_MS = 1500;
const SIDEBAR_COLLAPSED_STORAGE_KEY = "desktop-pet.settings-sidebar-collapsed";

function readInitialSidebarCollapsed(): boolean {
  try {
    if (typeof window === "undefined") {
      return false;
    }
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function readSystemPrefersDark(): boolean {
  try {
    if (typeof window === "undefined") {
      return true;
    }
    return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  } catch {
    return true;
  }
}

/** 内部工作台外壳：同步主题模式、注入角色对比度令牌并协调搜索直达滚动高亮 */
function SettingsStudioShell() {
  const {
    settings,
    activeSection,
    focusGroup,
    currentPetProfile,
    visibleFeatureDescriptors,
    saveStatus,
    canRetrySave,
    toastText,
  } = useSettingsState();
  const { setActiveSection, retryLastFailedSave } = useSettingsActions();

  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readInitialSidebarCollapsed);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const mediaQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mediaQuery) {
      return;
    }
    setSystemPrefersDark(mediaQuery.matches);
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    mediaQuery.addEventListener?.("change", handleChange);
    return () => {
      mediaQuery.removeEventListener?.("change", handleChange);
    };
  }, []);

  const resolvedTheme = resolveEffectiveSettingsTheme(
    settings.settingsTheme,
    systemPrefersDark
  );

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SIDEBAR_COLLAPSED_STORAGE_KEY,
        sidebarCollapsed ? "1" : "0"
      );
    } catch {
      // 忽略存储受限或无痕模式异常
    }
  }, [sidebarCollapsed]);

  const shellThemeStyle = useMemo<CSSProperties>(() => {
    const contrastVars = computeAccentThemeVars(currentPetProfile.theme.accent);
    return {
      "--accent": currentPetProfile.theme.accent,
      "--accent-hover": currentPetProfile.theme.accentHover,
      "--accent-soft": currentPetProfile.theme.accentSoft,
      "--accent-border": currentPetProfile.theme.accentBorder,
      ...contrastVars,
    } as CSSProperties;
  }, [currentPetProfile.theme]);

  // Ctrl+K / Cmd+K 呼出全局设置搜索
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // 通过深链路由带入 focusGroup 时平滑滚动到目标卡片
  useEffect(() => {
    if (!focusGroup) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      const target = contentRef.current?.querySelector<HTMLElement>(
        `[data-focus-group="${CSS.escape(focusGroup)}"]`
      );
      target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frameId);
  }, [activeSection, focusGroup]);

  const handleNavigateToSetting = useCallback(
    (section: StudioSectionId, settingId: string, nextFocusGroup?: string) => {
      setActiveSection(section, nextFocusGroup);
      setHighlightedSettingId(settingId);
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedSettingId(null);
        highlightTimerRef.current = null;
      }, HIGHLIGHT_DURATION_MS);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const target = contentRef.current?.querySelector<HTMLElement>(
            `[data-setting-id="${CSS.escape(settingId)}"]`
          );
          target?.scrollIntoView({ block: "center", behavior: "smooth" });
        });
      });
    },
    [setActiveSection]
  );

  const showSavePopup =
    saveStatus === "saving" || saveStatus === "saved" || saveStatus === "error";

  return (
    <div
      className={`settings-shell${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}
      data-theme={resolvedTheme}
      style={shellThemeStyle}
    >
      <SettingsSidebar
        onOpenSearch={() => setSearchOpen(true)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
      />

      <div className="settings-main">
        <SettingsHeader />

        <main ref={contentRef} className="settings-content">
          <SettingsBanners />
          {renderSectionContent({
            section: activeSection,
            focusGroup,
            highlightedSettingId,
            visibleFeatureDescriptors,
          })}
        </main>

        {(showSavePopup || toastText) && (
          <div className="settings-top-toast-stack">
            {showSavePopup && (
              <div
                className={`settings-save-popup is-${saveStatus}`}
                role="status"
                aria-live="polite"
              >
                {saveStatus === "saving" && (
                  <>
                    <span className="settings-save-popup-dot" aria-hidden="true" />
                    <span>正在保存…</span>
                  </>
                )}
                {saveStatus === "saved" && (
                  <>
                    <svg
                      className="settings-save-popup-icon"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M3.5 8.2 6.6 11.3 12.5 4.8"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>已自动保存</span>
                  </>
                )}
                {saveStatus === "error" && (
                  <>
                    <span className="settings-save-popup-dot" aria-hidden="true" />
                    <span>保存失败</span>
                    {canRetrySave && (
                      <button
                        type="button"
                        className="settings-save-popup-retry"
                        onClick={() => {
                          void retryLastFailedSave();
                        }}
                      >
                        重试
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            {toastText && (
              <div className="settings-toast" role="status" aria-live="polite">
                {toastText}
              </div>
            )}
          </div>
        )}
      </div>

      <SettingsSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectEntry={handleNavigateToSetting}
      />
    </div>
  );
}

/** 独立设置窗口根组件（挂载 Studio 状态容器与工作台外壳） */
export function SettingsWindow() {
  return (
    <SettingsProvider>
      <SettingsStudioShell />
    </SettingsProvider>
  );
}

export default SettingsWindow;

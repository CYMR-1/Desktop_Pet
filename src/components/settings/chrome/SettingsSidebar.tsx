import { useEffect, useRef } from "react";
import { SectionIcon } from "../registry/sectionRegistry";
import {
  useLlmDraft,
  useSettingsActions,
  useSettingsState,
} from "../store/SettingsContext";

export interface SettingsSidebarProps {
  onOpenSearch: () => void;
}

/** Studio 左侧固定导航轨：角色名片 + Ctrl+K 搜索入口 + 分组导航 + 实时保存胶囊 */
export function SettingsSidebar({ onOpenSearch }: SettingsSidebarProps) {
  const {
    settings,
    activeSection,
    currentPetProfile,
    currentPetCategory,
    visibleStudioNavGroups,
    saveStatus,
    canRetrySave,
    isPreviewMode,
  } = useSettingsState();
  const { setActiveSection, retryLastFailedSave, closeSettings } = useSettingsActions();
  const llm = useLlmDraft();

  const navRef = useRef<HTMLElement | null>(null);
  const prevSectionRef = useRef(activeSection);

  // 当切换角色导致当前专属分区自动收窄回落时，自动将焦点引导至新的活动导航项
  useEffect(() => {
    const prev = prevSectionRef.current;
    prevSectionRef.current = activeSection;
    if (prev === activeSection) {
      return;
    }
    const activeEl = document.activeElement;
    const lostFocusToBody = activeEl === null || activeEl === document.body;
    const focusInsideNav = Boolean(activeEl && navRef.current?.contains(activeEl));
    if (lostFocusToBody || focusInsideNav) {
      const nextBtn = navRef.current?.querySelector<HTMLButtonElement>(
        `[data-section="${CSS.escape(activeSection)}"]`
      );
      nextBtn?.focus();
    }
  }, [activeSection]);

  const saveLabel =
    saveStatus === "saving"
      ? "正在保存…"
      : saveStatus === "pending"
        ? "即将保存…"
        : saveStatus === "saved"
          ? "已自动保存"
          : saveStatus === "error"
            ? "保存失败"
            : isPreviewMode
              ? "预览模式"
              : "实时保存就绪";

  return (
    <aside className="settings-sidebar" aria-label="设置分组导航">
      <div className="sidebar-pet-card">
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
          <div className="sidebar-pet-badge">{currentPetCategory.name}</div>
        </div>
      </div>

      <button
        type="button"
        className="sidebar-search-btn"
        aria-label="搜索设置项 (Ctrl+K)"
        onClick={onOpenSearch}
      >
        <span className="sidebar-search-left">
          <svg
            className="sidebar-search-icon"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="m13.2 13.2 3.3 3.3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span>搜索设置…</span>
        </span>
        <kbd className="sidebar-search-kbd">Ctrl+K</kbd>
      </button>

      <nav ref={navRef} className="settings-nav" aria-label="设置分区">
        {visibleStudioNavGroups.map((group) => (
          <div key={group.id} className="settings-nav-group">
            <div className="settings-nav-group-label">{group.label}</div>
            {group.items.map((item) => {
              const active = item.id === activeSection;
              const showLlmDirtyDot = item.id === "llm" && llm.dirty;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-section={item.id}
                  aria-current={active ? "page" : undefined}
                  className={`settings-nav-item ${active ? "is-active" : ""}`}
                  onClick={() => setActiveSection(item.id)}
                >
                  <SectionIcon section={item.id} />
                  <span className="settings-nav-label">{item.label}</span>
                  {showLlmDirtyDot && (
                    <span
                      className="settings-nav-dirty-dot"
                      aria-hidden="true"
                      title="有未保存的 AI 配置修改"
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-footer">
        <div
          className={`sidebar-save-pill is-${saveStatus}`}
          role="status"
          aria-live="polite"
        >
          <span className="sidebar-save-pill-main">
            <span className="sidebar-save-dot" aria-hidden="true" />
            <span>{saveLabel}</span>
          </span>
          {saveStatus === "error" && canRetrySave && (
            <button
              type="button"
              className="sidebar-save-retry"
              onClick={() => {
                void retryLastFailedSave();
              }}
            >
              重试
            </button>
          )}
        </div>

        <button
          type="button"
          className="settings-btn settings-btn-block"
          onClick={() => {
            void closeSettings();
          }}
        >
          关闭设置
        </button>
      </div>
    </aside>
  );
}

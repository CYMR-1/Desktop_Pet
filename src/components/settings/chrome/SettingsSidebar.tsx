import { useEffect, useRef } from "react";
import { SectionIcon } from "../registry/sectionRegistry";
import {
  useLlmDraft,
  useSettingsActions,
  useSettingsState,
} from "../store/SettingsContext";

export interface SettingsSidebarProps {
  onOpenSearch: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

/** Studio 左侧可折叠导航轨：角色名片 + 折叠开关 + Ctrl+K 搜索入口 + 分组导航 + 实时保存胶囊 */
export function SettingsSidebar({
  onOpenSearch,
  collapsed,
  onToggleCollapse,
}: SettingsSidebarProps) {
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

  // 首次挂载及切换分区时确保活动导航项可见；切换角色导致分区收窄回落时引导焦点
  useEffect(() => {
    const activeBtn = navRef.current?.querySelector<HTMLButtonElement>(
      `[data-section="${CSS.escape(activeSection)}"]`
    );
    activeBtn?.scrollIntoView?.({ block: "nearest" });

    const prev = prevSectionRef.current;
    prevSectionRef.current = activeSection;
    if (prev === activeSection) {
      return;
    }
    const activeEl = document.activeElement;
    const lostFocusToBody = activeEl === null || activeEl === document.body;
    const focusInsideNav = Boolean(activeEl && navRef.current?.contains(activeEl));
    if (lostFocusToBody || focusInsideNav) {
      activeBtn?.focus();
    }
  }, [activeSection, collapsed]);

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

  const collapseActionLabel = collapsed ? "展开侧边栏" : "收起侧边栏";
  const petTooltip = `${currentPetProfile.name} · ${currentPetCategory.name}`;

  return (
    <aside
      className={`settings-sidebar${collapsed ? " is-collapsed" : ""}`}
      aria-label="设置分组导航"
    >
      <div className="sidebar-pet-card">
        <div className="sidebar-pet-avatar" title={collapsed ? petTooltip : undefined}>
          <img
            src={currentPetProfile.assets.idle.src}
            alt={currentPetProfile.assets.idle.alt}
            className={settings.flipHorizontal ? "is-flipped" : undefined}
            draggable={false}
          />
        </div>
        {!collapsed && (
          <div className="sidebar-pet-meta">
            <div className="sidebar-pet-name">{currentPetProfile.name}</div>
            <div className="sidebar-pet-badge">{currentPetCategory.name}</div>
          </div>
        )}
        <button
          type="button"
          className="sidebar-collapse-btn"
          aria-expanded={!collapsed}
          aria-label={collapseActionLabel}
          title={collapseActionLabel}
          onClick={onToggleCollapse}
        >
          <svg
            className="sidebar-collapse-icon"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="2.75"
              y="3.5"
              width="14.5"
              height="13"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path d="M7.75 3.5v13" stroke="currentColor" strokeWidth="1.6" />
            <path
              d={collapsed ? "M11.1 7.75 13.6 10l-2.5 2.25" : "M13.4 7.75 10.9 10l2.5 2.25"}
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      <button
        type="button"
        className="sidebar-search-btn"
        aria-label="搜索设置项 (Ctrl+K)"
        title="搜索设置 (Ctrl+K)"
        onClick={onOpenSearch}
      >
        <span className="sidebar-search-left">
          <svg
            className="sidebar-search-icon"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.6" />
            <path
              d="m13.2 13.2 3.3 3.3"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
          <span className="sidebar-search-text">搜索设置…</span>
        </span>
        <kbd className="sidebar-search-kbd">Ctrl+K</kbd>
      </button>

      <nav ref={navRef} className="settings-nav" aria-label="设置分区">
        {visibleStudioNavGroups.map((group) => (
          <div key={group.id} className="settings-nav-group">
            <div className="settings-nav-group-label">
              <span className="settings-nav-group-label-text">{group.label}</span>
            </div>
            {group.items.map((item) => {
              const active = item.id === activeSection;
              const showLlmDirtyDot = item.id === "llm" && llm.dirty;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-section={item.id}
                  aria-current={active ? "page" : undefined}
                  aria-label={item.label}
                  title={collapsed ? item.label : undefined}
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
          title={collapsed ? saveLabel : undefined}
        >
          <span className="sidebar-save-pill-main">
            <span className="sidebar-save-dot" aria-hidden="true" />
            <span className="sidebar-save-label">{saveLabel}</span>
          </span>
          {saveStatus === "error" && canRetrySave && (
            <button
              type="button"
              className="sidebar-save-retry"
              title="重试保存"
              aria-label="重试保存"
              onClick={() => {
                void retryLastFailedSave();
              }}
            >
              {collapsed ? (
                <svg
                  className="sidebar-retry-icon"
                  viewBox="0 0 20 20"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M15.25 10a5.25 5.25 0 1 1-1.38-3.55M14.75 3.75v3h-3"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                "重试"
              )}
            </button>
          )}
        </div>

        <button
          type="button"
          className="settings-btn settings-btn-block sidebar-close-btn"
          title={collapsed ? "关闭设置" : undefined}
          aria-label="关闭设置"
          onClick={() => {
            void closeSettings();
          }}
        >
          {collapsed && (
            <svg
              className="sidebar-close-icon"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M5.5 5.5 14.5 14.5M14.5 5.5 5.5 14.5"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          )}
          <span className="sidebar-close-label">关闭设置</span>
        </button>
      </div>
    </aside>
  );
}

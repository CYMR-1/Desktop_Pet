import { useEffect, useState, type MouseEvent } from "react";
import {
  isSettingsWindowMaximized,
  minimizeSettingsWindow,
  startSettingsWindowDragging,
  toggleMaximizeSettingsWindow,
} from "../../../core/windowController";
import {
  useCatalogConsistencyState,
  useSettingsActions,
  useSettingsState,
} from "../store/SettingsContext";

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, a, input, select, textarea, [role="button"]'))
  );
}

/** 无边框设置窗口顶部固定标题栏（支持拖拽移动、双击最大化与窗口控制按钮） */
export function SettingsHeader() {
  const { activeSection, visibleStudioNavItems } = useSettingsState();
  const { openChatWindow, closeSettings } = useSettingsActions();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    const syncMaximized = () => {
      void isSettingsWindowMaximized()
        .then((value) => {
          if (active) {
            setMaximized(value);
          }
        })
        .catch(() => {
          // 忽略预览态或查询失败，保留当前窗口状态
        });
    };

    syncMaximized();
    window.addEventListener("resize", syncMaximized);
    return () => {
      active = false;
      window.removeEventListener("resize", syncMaximized);
    };
  }, []);

  const activeNav =
    visibleStudioNavItems.find((item) => item.id === activeSection) ??
    visibleStudioNavItems[0];

  const handleHeaderMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || isInteractiveTarget(event.target)) {
      return;
    }
    void startSettingsWindowDragging();
  };

  const handleHeaderDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target)) {
      return;
    }
    void toggleMaximizeSettingsWindow()
      .then((next) => setMaximized(next))
      .catch(() => {});
  };

  return (
    <header
      className="settings-header"
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
    >
      <div className="settings-header-text">
        <h1 className="settings-title" title={activeNav?.label ?? "设置"}>
          {activeNav?.label ?? "设置"}
        </h1>
        {activeNav?.subtitle && (
          <p className="settings-subtitle" title={activeNav.subtitle}>
            {activeNav.subtitle}
          </p>
        )}
      </div>

      <div className="settings-header-actions">
        {activeSection === "llm" && (
          <button
            type="button"
            className="settings-btn settings-btn-compact"
            onClick={() => {
              void openChatWindow();
            }}
          >
            打开对话窗口
          </button>
        )}

        <div className="settings-window-controls" role="group" aria-label="窗口控制">
          <button
            type="button"
            className="settings-win-btn is-minimize"
            aria-label="最小化"
            title="最小化"
            onClick={() => {
              void minimizeSettingsWindow();
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.25 8h9.5"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            className="settings-win-btn is-maximize"
            aria-label={maximized ? "还原" : "最大化"}
            title={maximized ? "还原" : "最大化"}
            onClick={() => {
              void toggleMaximizeSettingsWindow()
                .then((next) => setMaximized(next))
                .catch(() => {});
            }}
          >
            {maximized ? (
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M5.5 5V3.75c0-.41.34-.75.75-.75h6c.41 0 .75.34.75.75v6c0 .41-.34.75-.75.75H11M3.75 5h6c.41 0 .75.34.75.75v6c0 .41-.34.75-.75.75h-6a.75.75 0 0 1-.75-.75v-6c0-.41.34-.75.75-.75Z"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect
                  x="3.25"
                  y="3.25"
                  width="9.5"
                  height="9.5"
                  rx="1.25"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="settings-win-btn is-close"
            aria-label="关闭"
            title="关闭"
            onClick={() => {
              void closeSettings();
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="m4 4 8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}

/** 渲染于内容区顶部的上下文警告与错误重试横幅 */
export function SettingsBanners() {
  const { loadWarning, lastError, canRetrySave } = useSettingsState();
  const { dismissLoadWarning, retryLastFailedSave } = useSettingsActions();
  const catalogConsistency = useCatalogConsistencyState();

  return (
    <>
      {loadWarning && (
        <div className="settings-warning-banner" role="alert">
          <span>{loadWarning}</span>
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            onClick={dismissLoadWarning}
          >
            知道了
          </button>
        </div>
      )}

      {!catalogConsistency.consistent && (
        <div className="settings-warning-banner is-error" role="alert">
          <span>
            角色目录版本不一致（界面 v{catalogConsistency.bundledVersion} / 后端 v
            {catalogConsistency.serverVersion ?? "未知"}），已自动停用角色专属功能写入。
          </span>
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            disabled={catalogConsistency.checking}
            onClick={() => {
              void catalogConsistency.recheck();
            }}
          >
            {catalogConsistency.checking ? "校验中…" : "重新校验"}
          </button>
        </div>
      )}

      {lastError && (
        <div className="settings-warning-banner is-error" role="alert">
          <span>保存失败：{lastError}</span>
          {canRetrySave && (
            <button
              type="button"
              className="settings-btn settings-btn-danger-solid settings-btn-compact"
              onClick={() => {
                void retryLastFailedSave();
              }}
            >
              立即重试
            </button>
          )}
        </div>
      )}
    </>
  );
}

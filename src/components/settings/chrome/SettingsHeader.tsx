import {
  useCatalogConsistencyState,
  useSettingsActions,
  useSettingsState,
} from "../store/SettingsContext";

/** 设置内容区顶部标题与上下文告警横幅 */
export function SettingsHeader() {
  const {
    activeSection,
    visibleStudioNavItems,
    loadWarning,
    lastError,
    canRetrySave,
  } = useSettingsState();
  const { dismissLoadWarning, retryLastFailedSave, openChatWindow } =
    useSettingsActions();
  const catalogConsistency = useCatalogConsistencyState();

  const activeNav =
    visibleStudioNavItems.find((item) => item.id === activeSection) ??
    visibleStudioNavItems[0];

  return (
    <>
      <header className="settings-header">
        <div className="settings-header-text">
          <h1 className="settings-title">{activeNav?.label ?? "设置"}</h1>
          {activeNav?.subtitle && (
            <p className="settings-subtitle">{activeNav.subtitle}</p>
          )}
        </div>
        {activeSection === "llm" && (
          <div className="settings-header-actions">
            <button
              type="button"
              className="settings-btn settings-btn-compact"
              onClick={() => {
                void openChatWindow();
              }}
            >
              打开对话窗口
            </button>
          </div>
        )}
      </header>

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

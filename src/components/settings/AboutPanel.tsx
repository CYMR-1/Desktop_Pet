/**
 * 「关于与维护」分区
 *
 * 版本信息、配置文件路径与危险操作（恢复默认 / 退出程序）。
 * 重置需要二次确认，因此把「是否处于确认态」与「是否正在重置」都交给父组件持有，
 * 本组件保持纯粹展示 + 回调。
 */
export interface AboutPanelProps {
  appVersion: string;
  configPath: string;
  /** 路径是否刚刚被复制（用于按钮文案） */
  copiedPath: boolean;
  confirmingReset: boolean;
  resetting: boolean;
  onCopyConfigPath: () => void;
  onOpenConfigDir: () => void;
  onRequestReset: () => void;
  onConfirmReset: () => void;
  onCancelReset: () => void;
  onExitApp: () => void;
}

export function AboutPanel({
  appVersion,
  configPath,
  copiedPath,
  confirmingReset,
  resetting,
  onCopyConfigPath,
  onOpenConfigDir,
  onRequestReset,
  onConfirmReset,
  onCancelReset,
  onExitApp,
}: AboutPanelProps) {
  return (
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
            onClick={onCopyConfigPath}
          >
            {copiedPath ? "已复制" : "复制路径"}
          </button>
          <button type="button" className="settings-btn" onClick={onOpenConfigDir}>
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
              onClick={onRequestReset}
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
                onClick={onConfirmReset}
              >
                {resetting ? "重置中..." : "确认恢复"}
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                disabled={resetting}
                onClick={onCancelReset}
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
            onClick={onExitApp}
          >
            退出程序
          </button>
        </div>
      </div>
    </div>
  );
}
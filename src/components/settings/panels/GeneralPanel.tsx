import { useEffect, useRef, useState } from "react";
import {
  PROJECT_REPOSITORY_URL,
  openProjectRepository,
} from "../../../core/windowController";
import { InlineConfirmButton, SettingGroup, SettingRow, SettingSwitch } from "../primitives";
import { useLlmDraft, useSettingsActions, useSettingsState } from "../store/SettingsContext";

export interface GeneralPanelProps {
  focusGroup?: string;
  highlightedSettingId?: string | null;
}

/** 「通用与维护」工作区面板（合并启动与记忆、关于与配置目录、危险操作区） */
export function GeneralPanel({
  focusGroup,
  highlightedSettingId = null,
}: GeneralPanelProps) {
  const { settings, appVersion, configPath, petVisible } = useSettingsState();
  const {
    updateSettings,
    patchAutoStart,
    togglePetVisibility,
    resetPetPosition,
    openConfigDir,
    flushPendingSaves,
    resetAll,
    exitApp,
    showToast,
  } = useSettingsActions();
  const llm = useLlmDraft();

  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedRepo, setCopiedRepo] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmingExit, setConfirmingExit] = useState(false);
  const [exiting, setExiting] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRepoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      if (copyRepoTimerRef.current !== null) {
        clearTimeout(copyRepoTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!confirmingExit) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !exiting) {
        setConfirmingExit(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmingExit, exiting]);

  const handleCopyConfigPath = async () => {
    if (!configPath) {
      return;
    }
    try {
      await navigator.clipboard.writeText(configPath);
      setCopiedPath(true);
      showToast("已复制配置文件路径");
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedPath(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      showToast("复制失败，请手动选中复制");
    }
  };

  const handleCopyRepoUrl = async () => {
    try {
      await navigator.clipboard.writeText(PROJECT_REPOSITORY_URL);
      setCopiedRepo(true);
      showToast("已复制开源仓库地址");
      if (copyRepoTimerRef.current !== null) {
        clearTimeout(copyRepoTimerRef.current);
      }
      copyRepoTimerRef.current = setTimeout(() => {
        setCopiedRepo(false);
        copyRepoTimerRef.current = null;
      }, 1800);
    } catch {
      showToast("复制失败，请手动选中复制");
    }
  };

  const handleOpenProjectRepository = async () => {
    try {
      await openProjectRepository();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "打开仓库页面失败");
    }
  };

  const handleConfirmReset = async () => {
    if (resetting) {
      return;
    }
    setResetting(true);
    try {
      await resetAll();
    } finally {
      setResetting(false);
    }
  };

  const executeExit = async () => {
    if (exiting) {
      return;
    }
    setExiting(true);
    try {
      try {
        await flushPendingSaves();
      } catch {
        // 退出流程不能被单次未落盘异常永久阻断
      }
      await exitApp();
    } finally {
      setExiting(false);
    }
  };

  const handleExitRequest = () => {
    if (llm.dirty) {
      setConfirmingExit(true);
      return;
    }
    void executeExit();
  };

  return (
    <div className="settings-section">
      <SettingGroup title="启动与桌面位置">
        <SettingRow
          settingId="auto-start"
          label="开机自动启动"
          description="登录 Windows 时自动运行 Desktop Pet（写入当前用户启动项，免管理员权限）"
          highlighted={highlightedSettingId === "auto-start"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="开机自动启动"
              checked={settings.autoStart}
              describedBy={descId}
              onChange={(next) => {
                void patchAutoStart(next);
              }}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="start-minimized"
          label="启动时隐藏到系统托盘"
          description="程序启动后默认隐身驻留右下角系统托盘，点击托盘图标即可召唤宠物"
          highlighted={highlightedSettingId === "start-minimized"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="启动时隐藏到系统托盘"
              checked={settings.startMinimized}
              describedBy={descId}
              onChange={(next) => updateSettings({ startMinimized: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="remember-position"
          label="记住上次桌面位置"
          description="自动记录宠物在桌面上的停留坐标，下次启动时恢复原位（关闭则每次回到右下角）"
          highlighted={highlightedSettingId === "remember-position"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="记住上次桌面位置"
              checked={settings.rememberPosition}
              describedBy={descId}
              onChange={(next) => updateSettings({ rememberPosition: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="quick-window-actions"
          label="快捷控制"
          description="快速隐藏/显示桌面上的宠物，或将宠物归位至右下角"
          highlighted={highlightedSettingId === "quick-window-actions"}
        >
          <>
            <button
              type="button"
              className="settings-btn"
              onClick={() => {
                void togglePetVisibility();
              }}
            >
              {petVisible ? "隐藏宠物" : "显示宠物"}
            </button>
            <button
              type="button"
              className="settings-btn"
              onClick={() => {
                void resetPetPosition();
              }}
            >
              重置到右下角
            </button>
          </>
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="关于与配置维护"
        focusGroup="maintenance"
        highlighted={focusGroup === "maintenance"}
      >
        <SettingRow
          settingId="app-info"
          label="应用与版本"
          description="Windows 轻量级透明桌面宠物应用（Tauri 2 + React + TypeScript）"
          highlighted={highlightedSettingId === "app-info"}
        >
          <span className="settings-value-text">
            Desktop Pet · <span className="settings-metric">v{appVersion}</span>
          </span>
        </SettingRow>

        <div
          className="settings-field-row"
          data-setting-id="config-path"
          data-setting-highlight={highlightedSettingId === "config-path" ? "true" : undefined}
        >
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
                void openConfigDir();
              }}
            >
              打开目录
            </button>
          </div>
          <div className="settings-desc">
            配置文件 settings.json 与按角色隔离的聊天记录目录 chat_history/ 均保存在同一用户本机目录，点击「打开目录」即可直达查看
          </div>
        </div>

        <div
          className="settings-field-row"
          data-setting-id="project-repo"
          data-setting-highlight={highlightedSettingId === "project-repo" ? "true" : undefined}
        >
          <div className="settings-label">开源仓库</div>
          <div className="settings-path-group">
            <a
              href={PROJECT_REPOSITORY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="settings-path-code settings-repo-link"
              title={PROJECT_REPOSITORY_URL}
              onClick={(event) => {
                event.preventDefault();
                void handleOpenProjectRepository();
              }}
            >
              {PROJECT_REPOSITORY_URL}
            </a>
            <button
              type="button"
              className="settings-btn"
              onClick={() => {
                void handleCopyRepoUrl();
              }}
            >
              {copiedRepo ? "已复制" : "复制地址"}
            </button>
            <button
              type="button"
              className="settings-btn"
              onClick={() => {
                void handleOpenProjectRepository();
              }}
            >
              打开仓库
            </button>
          </div>
          <div className="settings-desc">
            前往 GitHub 远程仓库查看完整源代码、更新日志或提交问题反馈
          </div>
        </div>
      </SettingGroup>

      <SettingGroup title="危险操作区" danger>
        <SettingRow
          settingId="reset-all-settings"
          label="恢复默认设置"
          description="将常规、外观与窗口、行为、快捷键与 AI 配置全部重置为初始默认值"
          highlighted={highlightedSettingId === "reset-all-settings"}
        >
          <InlineConfirmButton
            triggerLabel="恢复默认设置"
            confirmPrompt="确定重置全部配置？"
            confirmLabel="确认恢复"
            loadingLabel="重置中..."
            loading={resetting}
            onConfirm={handleConfirmReset}
          />
        </SettingRow>

        <SettingRow
          settingId="exit-app"
          label="退出 Desktop Pet"
          description="立即关闭宠物主窗口、设置窗口并停止后台驻留进程"
          highlighted={highlightedSettingId === "exit-app"}
          danger
        >
          {!confirmingExit ? (
            <button
              type="button"
              className="settings-btn settings-btn-danger-solid"
              disabled={exiting}
              onClick={handleExitRequest}
            >
              {exiting ? "正在退出..." : "退出程序"}
            </button>
          ) : (
            <div className="settings-inline-confirm">
              <span className="settings-inline-confirm-text">
                AI 配置存在未保存草稿，确定仍要退出？
              </span>
              <button
                type="button"
                className="settings-btn settings-btn-danger-solid"
                disabled={exiting}
                onClick={() => {
                  void executeExit();
                }}
              >
                {exiting ? "正在退出..." : "确认退出"}
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                disabled={exiting}
                onClick={() => setConfirmingExit(false)}
              >
                取消
              </button>
            </div>
          )}
        </SettingRow>
      </SettingGroup>
    </div>
  );
}

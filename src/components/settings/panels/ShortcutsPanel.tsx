import { DEFAULT_APP_SETTINGS } from "../../../core/types";
import { ShortcutRecorder } from "../../ShortcutRecorder";
import { SettingGroup, SettingRow } from "../primitives";
import { SHORTCUT_ITEMS } from "../shortcutItems";
import { useShortcutSettings } from "../store/SettingsContext";

export interface ShortcutsPanelProps {
  highlightedSettingId?: string | null;
}

/** 「快捷键」工作区面板 */
export function ShortcutsPanel({ highlightedSettingId = null }: ShortcutsPanelProps) {
  const shortcuts = useShortcutSettings();

  return (
    <div className="settings-section">
      {shortcuts.resumeFailed && (
        <div className="shortcut-resume-banner" role="alert">
          <span>
            {shortcuts.pauseError ||
              "全局快捷键录制结束后恢复系统热键监听失败，当前热键可能仍处于暂停状态。"}
          </span>
          <button
            type="button"
            className="settings-btn settings-btn-danger-solid settings-btn-compact"
            onClick={() => {
              void shortcuts.retryResume();
            }}
          >
            重试恢复快捷键
          </button>
        </div>
      )}

      <SettingGroup title="全局快捷键">
        <SettingRow
          settingId="shortcuts-enabled"
          label="启用全局快捷键"
          description="在任意应用界面按下组合键即可快速控制宠物显示、穿透、漫步或打开对话窗口"
          highlighted={highlightedSettingId === "shortcuts-enabled"}
        >
          {({ descId }) => (
            <button
              type="button"
              role="switch"
              aria-checked={shortcuts.enabled}
              aria-label="启用全局快捷键"
              aria-describedby={descId}
              className={`settings-switch ${shortcuts.enabled ? "is-checked" : ""}`}
              onClick={() => shortcuts.setEnabled(!shortcuts.enabled)}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          )}
        </SettingRow>

        {SHORTCUT_ITEMS.map((item) => {
          const binding = shortcuts.bindings[item.action] ?? "";
          const statusItem = shortcuts.statuses[item.action];
          const conflictLabel = shortcuts.duplicateConflicts[item.action] ?? null;

          let statusBadgeText = "未设置";
          let statusBadgeClass = "shortcut-status-badge";
          if (!shortcuts.enabled) {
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
          } else if (statusItem || shortcuts.paused) {
            statusBadgeText = "已暂停";
          }

          const settingId = `shortcut-${item.action}`;

          return (
            <SettingRow
              key={item.action}
              settingId={settingId}
              label={item.label}
              description={item.description}
              badge={<span className={statusBadgeClass}>{statusBadgeText}</span>}
              highlighted={highlightedSettingId === settingId}
            >
              <ShortcutRecorder
                actionLabel={item.label}
                value={binding}
                defaultValue={DEFAULT_APP_SETTINGS.shortcuts.bindings[item.action]}
                conflictLabel={conflictLabel}
                statusError={statusItem?.error ?? null}
                disabled={!shortcuts.enabled}
                onChange={(nextValue) => shortcuts.setBinding(item.action, nextValue)}
                onRecordingChange={(recording) =>
                  shortcuts.setRecording(item.action, recording)
                }
              />
            </SettingRow>
          );
        })}

        <div className="shortcut-footer-actions">
          <div className="settings-desc">
            点击任意快捷键区域后按下目标组合键即可录制，录制期间会暂时挂起全局热键响应
          </div>
          <button
            type="button"
            className="settings-btn"
            onClick={shortcuts.restoreDefaults}
          >
            恢复默认快捷键
          </button>
        </div>
      </SettingGroup>
    </div>
  );
}

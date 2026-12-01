/**
 * 「快捷键」分区
 *
 * 全局快捷键的录制、冲突提示与恢复默认。录制状态机与真实注册仍在父组件，
 * 这里只展示当前绑定与状态，并把用户操作转成回调。
 */
import { DEFAULT_APP_SETTINGS } from "../../core/types";
import type { AppSettings, AppSettingsPatch } from "../../core/types";
import { ShortcutRecorder } from "../ShortcutRecorder";
import { SHORTCUT_ITEMS } from "./shortcutItems";
import type { ShortcutActionId, ShortcutStatusItem } from "../../core/types";

export interface ShortcutsPanelProps {
  settings: AppSettings;
  updateNonLlmSettings: (
    patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
    toastMessage?: string
  ) => void;
  /** 各快捷键动作的运行时注册状态 */
  shortcutStatuses: Record<string, ShortcutStatusItem>;
  /** 重复绑定冲突提示（动作 ID → 冲突说明） */
  duplicateShortcutConflicts: Partial<Record<ShortcutActionId, string>>;
  onShortcutBindingChange: (action: ShortcutActionId, nextValue: string) => void;
  /** 进入/退出录制；返回是否允许 */
  onShortcutRecordingChange: (action: ShortcutActionId, recording: boolean) => Promise<boolean>;
  onRestoreDefaultShortcuts: () => void;
}

export function ShortcutsPanel({
  settings,
  updateNonLlmSettings,
  shortcutStatuses,
  duplicateShortcutConflicts,
  onShortcutBindingChange,
  onShortcutRecordingChange,
  onRestoreDefaultShortcuts,
}: ShortcutsPanelProps) {
  return (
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
                      onChange={(nextValue) => onShortcutBindingChange(item.action, nextValue)}
                      onRecordingChange={(recording) =>
                        onShortcutRecordingChange(item.action, recording)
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
                onClick={onRestoreDefaultShortcuts}
              >
                恢复默认快捷键
              </button>
            </div>
          </div>
  );
}

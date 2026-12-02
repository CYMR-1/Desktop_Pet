import { useMemo } from "react";
import { DEFAULT_APP_SETTINGS } from "../../../core/types";
import { ShortcutRecorder } from "../../ShortcutRecorder";
import { SettingGroup, SettingRow } from "../primitives";
import {
  SHORTCUT_ITEMS,
  getShortcutStatusBadge,
  type ShortcutItemMeta,
} from "../shortcutItems";
import { useSettingsState, useShortcutSettings } from "../store/SettingsContext";
import type { ShortcutController } from "../store/useShortcutController";

export interface ShortcutsPanelProps {
  highlightedSettingId?: string | null;
}

export interface ShortcutBindingRowProps {
  item: ShortcutItemMeta;
  shortcuts: ShortcutController;
  settingId?: string;
  highlighted?: boolean;
}

/** 可复用的单条快捷键录制行（供「快捷键」面板与专属功能页共用） */
export function ShortcutBindingRow({
  item,
  shortcuts,
  settingId = `shortcut-${item.action}`,
  highlighted = false,
}: ShortcutBindingRowProps) {
  const binding = shortcuts.bindings[item.action] ?? "";
  const statusItem = shortcuts.statuses[item.action];
  const conflictLabel = shortcuts.duplicateConflicts[item.action] ?? null;
  const badge = getShortcutStatusBadge({
    enabled: shortcuts.enabled,
    binding,
    statusItem,
    conflictLabel,
    paused: shortcuts.paused,
  });

  return (
    <SettingRow
      settingId={settingId}
      label={item.label}
      description={item.description}
      badge={<span className={badge.className}>{badge.text}</span>}
      highlighted={highlighted}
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
}

/** 「快捷键」工作区面板 */
export function ShortcutsPanel({ highlightedSettingId = null }: ShortcutsPanelProps) {
  const shortcuts = useShortcutSettings();
  const { visibleFeatureDescriptors, currentPetProfile } = useSettingsState();

  const activeFeatureSet = useMemo(
    () => new Set(visibleFeatureDescriptors.map((item) => item.id)),
    [visibleFeatureDescriptors]
  );

  const globalItems = useMemo(
    () => SHORTCUT_ITEMS.filter((item) => !item.featureId),
    []
  );

  const featureItems = useMemo(
    () =>
      SHORTCUT_ITEMS.filter(
        (item) => Boolean(item.featureId) && activeFeatureSet.has(item.featureId!)
      ),
    [activeFeatureSet]
  );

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

        {globalItems.map((item) => (
          <ShortcutBindingRow
            key={item.action}
            item={item}
            shortcuts={shortcuts}
            highlighted={highlightedSettingId === `shortcut-${item.action}`}
          />
        ))}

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

      {featureItems.length > 0 && (
        <SettingGroup
          title="当前角色专属快捷键"
          description={`跟随上方全局快捷键总开关；仅当前角色具备对应专属功能时生效（当前：${currentPetProfile.name}）`}
        >
          {featureItems.map((item) => (
            <ShortcutBindingRow
              key={item.action}
              item={item}
              shortcuts={shortcuts}
              highlighted={highlightedSettingId === `shortcut-${item.action}`}
            />
          ))}
        </SettingGroup>
      )}
    </div>
  );
}

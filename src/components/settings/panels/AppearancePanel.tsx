import type { GameCompatBehavior, SettingsTheme } from "../../../core/types";
import {
  SettingGroup,
  SettingRow,
  SettingSegmented,
  SettingSlider,
  SettingSwitch,
  type SegmentedOption,
} from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

const SETTINGS_THEME_OPTIONS: readonly SegmentedOption<SettingsTheme>[] = [
  { value: "system", label: "跟随系统" },
  { value: "dark", label: "深色" },
  { value: "light", label: "浅色" },
];

const GAME_COMPAT_BEHAVIOR_OPTIONS: readonly SegmentedOption<GameCompatBehavior>[] = [
  { value: "overlay", label: "游戏上方显示（推荐）" },
  { value: "passthrough", label: "取消置顶并穿透" },
  { value: "hide", label: "全屏时自动隐藏" },
];

export interface AppearancePanelProps {
  focusGroup?: string;
  highlightedSettingId?: string | null;
}

/** 「外观与窗口」工作区面板（合并外观表现、桌面置顶穿透/位置锁定与游戏兼容） */
export function AppearancePanel({
  focusGroup,
  highlightedSettingId = null,
}: AppearancePanelProps) {
  const { settings } = useSettingsState();
  const { updateSettings } = useSettingsActions();

  const scalePercent = Math.round(settings.scale * 100);
  const opacityPercent = Math.round(settings.opacity * 100);

  return (
    <div className="settings-section">
      <SettingGroup title="界面主题">
        <SettingRow
          settingId="settings-theme"
          label="主题模式"
          description="切换设置窗口的外观配色，支持跟随系统深浅色"
          highlighted={highlightedSettingId === "settings-theme"}
        >
          {({ descId }) => (
            <SettingSegmented
              label="主题模式"
              value={settings.settingsTheme}
              options={SETTINGS_THEME_OPTIONS}
              describedBy={descId}
              onChange={(next) => updateSettings({ settingsTheme: next })}
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="外观表现">
        <SettingRow
          settingId="pet-scale"
          label="宠物大小"
          description="按比例缩放宠物大小（20%–180%）"
          highlighted={highlightedSettingId === "pet-scale"}
        >
          {({ descId }) => (
            <SettingSlider
              label="宠物大小"
              min={20}
              max={180}
              step={5}
              unit="%"
              defaultValue={100}
              value={scalePercent}
              describedBy={descId}
              onChange={(nextPercent) => updateSettings({ scale: nextPercent / 100 })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="pet-opacity"
          label="宠物透明度"
          description="调整宠物透明度（40%–100%），右键菜单保持清晰"
          highlighted={highlightedSettingId === "pet-opacity"}
        >
          {({ descId }) => (
            <SettingSlider
              label="宠物透明度"
              min={40}
              max={100}
              step={5}
              unit="%"
              defaultValue={100}
              value={opacityPercent}
              describedBy={descId}
              onChange={(nextPercent) => updateSettings({ opacity: nextPercent / 100 })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="pet-flip"
          label="默认水平镜像翻转"
          description="左右翻转待机与互动时的宠物朝向"
          highlighted={highlightedSettingId === "pet-flip"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="默认水平镜像翻转"
              checked={settings.flipHorizontal}
              describedBy={descId}
              onChange={(next) => updateSettings({ flipHorizontal: next })}
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="桌面交互与置顶"
        focusGroup="window"
        highlighted={focusGroup === "window"}
      >
        <SettingRow
          settingId="always-on-top"
          label="窗口置顶"
          description="保持宠物窗口悬浮在其他常规窗口之上"
          highlighted={highlightedSettingId === "always-on-top"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="窗口置顶"
              checked={settings.alwaysOnTop}
              describedBy={descId}
              onChange={(next) => updateSettings({ alwaysOnTop: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="passthrough-locked"
          label="锁定鼠标穿透"
          description="开启后鼠标点击穿透宠物，可从托盘或快捷键恢复"
          highlighted={highlightedSettingId === "passthrough-locked"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="锁定鼠标穿透"
              checked={settings.passthroughLocked}
              describedBy={descId}
              onChange={(next) => updateSettings({ passthroughLocked: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="lock-position"
          label="锁定桌面位置"
          description="禁止拖拽移动并暂停漫步，点击互动与菜单仍可用"
          highlighted={highlightedSettingId === "lock-position"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="锁定桌面位置"
              checked={settings.lockPosition}
              describedBy={descId}
              onChange={(next) => updateSettings({ lockPosition: next })}
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="全屏游戏兼容">
        <SettingRow
          settingId="game-compat-mode"
          label="游戏兼容模式"
          description="在无边框全屏或窗口化游戏上方保持置顶且防抢焦点"
          highlighted={highlightedSettingId === "game-compat-mode"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="游戏兼容模式"
              checked={settings.gameCompatMode}
              describedBy={descId}
              onChange={(next) => updateSettings({ gameCompatMode: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="game-compat-behavior"
          label="全屏游戏触发策略"
          description={
            settings.gameCompatMode
              ? "检测到全屏游戏时选择置顶穿透、取消置顶或自动隐藏"
              : "需先开启「游戏兼容模式」，默认在游戏上方显示"
          }
          highlighted={highlightedSettingId === "game-compat-behavior"}
          disabled={!settings.gameCompatMode}
        >
          {({ descId }) => (
            <SettingSegmented
              label="全屏游戏触发策略"
              value={settings.gameCompatBehavior}
              options={GAME_COMPAT_BEHAVIOR_OPTIONS}
              disabled={!settings.gameCompatMode}
              describedBy={descId}
              onChange={(next) => updateSettings({ gameCompatBehavior: next })}
            />
          )}
        </SettingRow>
      </SettingGroup>
    </div>
  );
}

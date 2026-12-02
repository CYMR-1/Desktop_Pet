import type { GameCompatBehavior } from "../../../core/types";
import {
  SettingGroup,
  SettingRow,
  SettingSegmented,
  SettingSlider,
  SettingSwitch,
  type SegmentedOption,
} from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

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
      <SettingGroup title="外观表现">
        <SettingRow
          settingId="pet-scale"
          label="宠物大小"
          description="按比例缩放宠物与窗口尺寸，范围 20% 至 180%"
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
          description="仅作用于宠物本体，右键控制菜单始终保持清晰可读"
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
          description="在待机、开心与交互状态时左右翻转宠物朝向"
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
          description="始终保持宠物显示在其他常规桌面窗口之上"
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
          description="开启后鼠标点击将直接穿透宠物本体，需通过右下角系统托盘菜单或快捷键关闭锁定"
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
          description="开启后禁止左键拖拽移动并暂停自主漫步，避免误拖宠物，点击互动与右键菜单仍可用"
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
          description="启用后桌面宠物启用防抢焦点机制（WS_EX_NOACTIVATE），可在无边框全屏或窗口化游戏上方保持置顶显示、自动穿透且暂停漫步，避免压屏或误触；若旧版游戏为真独占全屏，请在游戏内设为「无边框全屏」"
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
              ? "检测到无边框全屏游戏处于前台时：「游戏上方显示」将持续保活置顶并自动全穿透点击；「取消置顶并穿透」让出前景；「全屏时自动隐藏」则在退出后恢复"
              : "需先开启上方「游戏兼容模式」才会生效；若需边玩游戏边显示桌宠，开启后默认使用「游戏上方显示（推荐）」"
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

/**
 * 「窗口」分区
 *
 * 纯展示 + 回调：状态与保存队列由 `SettingsWindow` 持有，本面板只渲染行并转发用户操作。
 * 这样调整某一分区的排版不会牵动窗口的补丁合并、快捷键状态机与角色切换逻辑。
 */
import type { AppSettings, AppSettingsPatch, GameCompatBehavior } from "../../core/types";

/** 「游戏兼容模式」三档行为的展示文案（仅窗口分区使用） */
const GAME_COMPAT_BEHAVIOR_OPTIONS: { value: GameCompatBehavior; label: string }[] = [
  { value: "overlay", label: "游戏上方显示（推荐）" },
  { value: "passthrough", label: "取消置顶并穿透" },
  { value: "hide", label: "全屏时自动隐藏" },
];

export interface WindowPanelProps {
  settings: AppSettings;
  updateNonLlmSettings: (
    patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
    toastMessage?: string
  ) => void;

}

export function WindowPanel({
  settings,
  updateNonLlmSettings,
}: WindowPanelProps) {
  return (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">窗口置顶</div>
                <div className="settings-desc">始终保持宠物显示在其他常规桌面窗口之上</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.alwaysOnTop}
                  aria-label="窗口置顶"
                  className={`settings-switch ${settings.alwaysOnTop ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      alwaysOnTop: !prev.alwaysOnTop,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">锁定鼠标穿透</div>
                <div className="settings-desc">
                  开启后鼠标点击将直接穿透宠物本体，需通过右下角系统托盘菜单或快捷键关闭锁定
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.passthroughLocked}
                  aria-label="锁定鼠标穿透"
                  className={`settings-switch ${settings.passthroughLocked ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      passthroughLocked: !prev.passthroughLocked,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">游戏兼容模式</div>
                <div className="settings-desc">
                  启用后桌面宠物启用防抢焦点机制（WS_EX_NOACTIVATE），可在无边框全屏或窗口化游戏上方保持置顶显示、自动穿透且暂停漫步，避免压屏或误触；若旧版游戏为真独占全屏，请在游戏内设为「无边框全屏」
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.gameCompatMode}
                  aria-label="游戏兼容模式"
                  className={`settings-switch ${settings.gameCompatMode ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      gameCompatMode: !prev.gameCompatMode,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">全屏游戏触发策略</div>
                <div className="settings-desc">
                  {settings.gameCompatMode
                    ? "检测到无边框全屏游戏处于前台时：「游戏上方显示」将持续保活置顶并自动全穿透点击；「取消置顶并穿透」让出前景；「全屏时自动隐藏」则在退出后恢复"
                    : "需先开启上方「游戏兼容模式」才会生效；若需边玩游戏边显示桌宠，开启后默认使用「游戏上方显示（推荐）」"}
                </div>
              </div>
              <div className="settings-row-control">
                <div
                  className={`settings-segmented ${!settings.gameCompatMode ? "is-disabled" : ""}`}
                  role="radiogroup"
                  aria-label="全屏游戏触发策略"
                >
                  {GAME_COMPAT_BEHAVIOR_OPTIONS.map((option) => {
                    const active = settings.gameCompatBehavior === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`settings-segment-btn ${active ? "is-active" : ""}`}
                        disabled={!settings.gameCompatMode}
                        onClick={() => {
                          if (active) {
                            return;
                          }
                          updateNonLlmSettings({ gameCompatBehavior: option.value });
                        }}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
  );
}
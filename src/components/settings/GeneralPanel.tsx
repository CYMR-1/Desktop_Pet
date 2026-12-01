/**
 * 「常规」分区
 *
 * 纯展示 + 回调：状态与保存队列由 `SettingsWindow` 持有，本面板只渲染行并转发用户操作。
 * 这样调整某一分区的排版不会牵动窗口的补丁合并、快捷键状态机与角色切换逻辑。
 */
import type { AppSettings, AppSettingsPatch } from "../../core/types";

export interface GeneralPanelProps {
  settings: AppSettings;
  updateNonLlmSettings: (
    patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
    toastMessage?: string
  ) => void;
  petVisible: boolean;
  onTogglePetVisibility: () => void;
  onResetPetPosition: () => void;
}

export function GeneralPanel({
  settings,
  updateNonLlmSettings,
  petVisible,
  onTogglePetVisibility,
  onResetPetPosition,
}: GeneralPanelProps) {
  return (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">开机自动启动</div>
                <div className="settings-desc">
                  登录 Windows 时自动运行 Desktop Pet（写入当前用户启动项，免管理员权限）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoStart}
                  aria-label="开机自动启动"
                  className={`settings-switch ${settings.autoStart ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      autoStart: !prev.autoStart,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启动时隐藏到系统托盘</div>
                <div className="settings-desc">
                  程序启动后默认隐身驻留右下角系统托盘，点击托盘图标即可召唤宠物
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.startMinimized}
                  aria-label="启动时隐藏到系统托盘"
                  className={`settings-switch ${settings.startMinimized ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      startMinimized: !prev.startMinimized,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">记住上次桌面位置</div>
                <div className="settings-desc">
                  自动记录宠物在桌面上的停留坐标，下次启动时恢复原位（关闭则每次回到右下角）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.rememberPosition}
                  aria-label="记住上次桌面位置"
                  className={`settings-switch ${settings.rememberPosition ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      rememberPosition: !prev.rememberPosition,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">锁定桌面位置</div>
                <div className="settings-desc">
                  开启后禁止左键拖拽移动并暂停自主漫步，避免误拖宠物，点击互动与右键菜单仍可用
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.lockPosition}
                  aria-label="锁定桌面位置"
                  className={`settings-switch ${settings.lockPosition ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      lockPosition: !prev.lockPosition,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">快捷控制</div>
                <div className="settings-desc">快速隐藏/显示桌面上的宠物，或将宠物归位至右下角</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void onTogglePetVisibility();
                  }}
                >
                  {petVisible ? "隐藏宠物" : "显示宠物"}
                </button>
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    void onResetPetPosition();
                  }}
                >
                  重置到右下角
                </button>
              </div>
            </div>
          </div>
  );
}
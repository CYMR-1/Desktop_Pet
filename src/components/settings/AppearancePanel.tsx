/**
 * 「外观」分区
 *
 * 纯展示 + 回调：状态与保存队列由 `SettingsWindow` 持有，本面板只渲染行并转发用户操作。
 * 这样调整某一分区的排版不会牵动窗口的补丁合并、快捷键状态机与角色切换逻辑。
 */
import type { AppSettings, AppSettingsPatch } from "../../core/types";

export interface AppearancePanelProps {
  settings: AppSettings;
  updateNonLlmSettings: (
    patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
    toastMessage?: string
  ) => void;
  scalePercent: number;
  opacityPercent: number;
}

export function AppearancePanel({
  settings,
  updateNonLlmSettings,
  scalePercent,
  opacityPercent,
}: AppearancePanelProps) {
  return (
          <div className="settings-section">
            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="pet-scale-slider">
                  宠物大小
                </label>
                <div className="settings-desc">按比例缩放宠物与窗口尺寸，范围 20% 至 180%</div>
              </div>
              <div className="settings-row-control settings-slider-control">
                <input
                  id="pet-scale-slider"
                  type="range"
                  className="settings-range"
                  min={20}
                  max={180}
                  step={5}
                  value={scalePercent}
                  onChange={(event) => {
                    const nextScale = Number(event.target.value) / 100;
                    updateNonLlmSettings({ scale: nextScale });
                  }}
                />
                <span className="settings-metric">{scalePercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={scalePercent === 100}
                  onClick={() => updateNonLlmSettings({ scale: 1 })}
                >
                  恢复 100%
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="pet-opacity-slider">
                  宠物透明度
                </label>
                <div className="settings-desc">仅作用于宠物本体，右键控制菜单始终保持清晰可读</div>
              </div>
              <div className="settings-row-control settings-slider-control">
                <input
                  id="pet-opacity-slider"
                  type="range"
                  className="settings-range"
                  min={40}
                  max={100}
                  step={5}
                  value={opacityPercent}
                  onChange={(event) => {
                    const nextOpacity = Number(event.target.value) / 100;
                    updateNonLlmSettings({ opacity: nextOpacity });
                  }}
                />
                <span className="settings-metric">{opacityPercent}%</span>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  disabled={opacityPercent === 100}
                  onClick={() => updateNonLlmSettings({ opacity: 1 })}
                >
                  恢复 100%
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">默认水平镜像翻转</div>
                <div className="settings-desc">在待机、开心与交互状态时左右翻转宠物朝向</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.flipHorizontal}
                  aria-label="默认水平镜像翻转"
                  className={`settings-switch ${settings.flipHorizontal ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      flipHorizontal: !prev.flipHorizontal,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>
          </div>
  );
}
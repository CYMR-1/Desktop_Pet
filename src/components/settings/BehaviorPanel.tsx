/**
 * 「行为与互动」分区
 *
 * 打盹、气泡停留、漫步、撞边与主动搭话。选项常量与「自定义值补位」逻辑一并放在这里，
 * 因为只有本分区消费它们：父组件不再需要知道有哪些档位。
 */
import { useMemo } from "react";

import { PROACTIVE_MAX_MINUTES, PROACTIVE_MIN_MINUTES } from "../../core/proactive";
import type { AppSettings, AppSettingsPatch, EdgeBehavior, WalkSpeed } from "../../core/types";

interface IdleSleepOption {
  value: number;
  label: string;
}

const IDLE_SLEEP_OPTIONS: IdleSleepOption[] = [
  { value: 0, label: "关闭" },
  { value: 30, label: "30 秒" },
  { value: 45, label: "45 秒" },
  { value: 60, label: "60 秒" },
  { value: 120, label: "120 秒" },
  { value: 300, label: "300 秒" },
];

const BUBBLE_DURATION_OPTIONS: IdleSleepOption[] = [
  { value: 2, label: "2 秒" },
  { value: 3, label: "3 秒" },
  { value: 5, label: "5 秒" },
];

const WALK_SPEED_OPTIONS: { value: WalkSpeed; label: string }[] = [
  { value: "slow", label: "慢速" },
  { value: "normal", label: "适中" },
  { value: "fast", label: "轻快" },
];

const EDGE_BEHAVIOR_OPTIONS: { value: EdgeBehavior; label: string }[] = [
  { value: "bounce", label: "反弹继续走" },
  { value: "dock", label: "贴边停靠" },
];

export interface BehaviorPanelProps {
  settings: AppSettings;
  updateNonLlmSettings: (
    patchOrBuilder: AppSettingsPatch | ((prev: AppSettings) => AppSettingsPatch),
    toastMessage?: string
  ) => void;
  /** 主动搭话分钟数的受控草稿（用户输入中） */
  proactiveMinutesDraft: string;
  /** 提交主动搭话分钟数，空值回落到默认 */
  onApplyProactiveMinutes: (raw: string) => void;
  /** 写回主动搭话分钟数草稿 */
  onSetProactiveMinutesDraft: (value: string) => void;
}

export function BehaviorPanel({
  settings,
  updateNonLlmSettings,
  proactiveMinutesDraft,
  onApplyProactiveMinutes,
  onSetProactiveMinutesDraft,
}: BehaviorPanelProps) {
  // 兼容可能从磁盘读取到的自定义打盹秒数
  const idleSleepOptions = useMemo(() => {
    const exists = IDLE_SLEEP_OPTIONS.some((opt) => opt.value === settings.idleSleepSeconds);
    if (exists) {
      return IDLE_SLEEP_OPTIONS;
    }
    return [
      ...IDLE_SLEEP_OPTIONS,
      { value: settings.idleSleepSeconds, label: `${settings.idleSleepSeconds} 秒（自定义）` },
    ];
  }, [settings.idleSleepSeconds]);

  const bubbleDurationOptions = useMemo(() => {
    const exists = BUBBLE_DURATION_OPTIONS.some(
      (opt) => opt.value === settings.bubbleDurationSeconds
    );
    if (exists) {
      return BUBBLE_DURATION_OPTIONS;
    }
    return [
      ...BUBBLE_DURATION_OPTIONS,
      {
        value: settings.bubbleDurationSeconds,
        label: `${settings.bubbleDurationSeconds} 秒（自定义）`,
      },
    ];
  }, [settings.bubbleDurationSeconds]);

  const proactiveEnabled = settings.proactiveChatSeconds > 0;

  return (
          <div className="settings-section">

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">桌面自主漫步</div>
                <div className="settings-desc">
                  待机空闲时在当前显示器工作区内偶尔散步（开启「锁定桌面位置」时会自动暂停）
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoWalkEnabled}
                  aria-label="桌面自主漫步"
                  className={`settings-switch ${settings.autoWalkEnabled ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      autoWalkEnabled: !prev.autoWalkEnabled,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">漫步移动速度</div>
                <div className="settings-desc">调整宠物自主在桌面上走动时的步伐节奏</div>
              </div>
              <div className="settings-row-control">
                <div className="settings-segmented" role="radiogroup" aria-label="漫步移动速度">
                  {WALK_SPEED_OPTIONS.map((option) => {
                    const active = settings.walkSpeed === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`settings-segment-btn ${active ? "is-active" : ""}`}
                        disabled={!settings.autoWalkEnabled}
                        onClick={() => {
                          if (active) {
                            return;
                          }
                          updateNonLlmSettings({ walkSpeed: option.value });
                        }}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">撞到屏幕边缘时</div>
                <div className="settings-desc">
                  选择反弹继续漫步，或贴边停靠在屏幕边缘休息（碰撞与贴边均以角色实际轮廓判定，
                  不会停在贴图的透明留白处）
                </div>
              </div>
              <div className="settings-row-control">
                <div className="settings-segmented" role="radiogroup" aria-label="撞边行为">
                  {EDGE_BEHAVIOR_OPTIONS.map((option) => {
                    const active = settings.edgeBehavior === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`settings-segment-btn ${active ? "is-active" : ""}`}
                        disabled={!settings.autoWalkEnabled}
                        onClick={() => {
                          if (active) {
                            return;
                          }
                          updateNonLlmSettings({ edgeBehavior: option.value });
                        }}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">显示互动台词气泡</div>
                <div className="settings-desc">点击、拖拽、切换角色或进入打盹状态时弹出台词气泡</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showSpeechBubble}
                  aria-label="显示互动台词气泡"
                  className={`settings-switch ${settings.showSpeechBubble ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      showSpeechBubble: !prev.showSpeechBubble,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="bubble-duration-select">
                  台词气泡显示时长
                </label>
                <div className="settings-desc">互动台词弹出后自动淡出隐藏的停留时间</div>
              </div>
              <div className="settings-row-control">
                <select
                  id="bubble-duration-select"
                  className="settings-select"
                  disabled={!settings.showSpeechBubble}
                  value={settings.bubbleDurationSeconds}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    updateNonLlmSettings({ bubbleDurationSeconds: seconds });
                  }}
                >
                  {bubbleDurationOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">连续点击触发「生气」反应</div>
                <div className="settings-desc">3 秒内连续点击 4 次以上会生气吐槽，关闭则始终保持开心反应</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.enableAngryReaction}
                  aria-label="连续点击触发生气反应"
                  className={`settings-switch ${settings.enableAngryReaction ? "is-checked" : ""}`}
                  onClick={() =>
                    updateNonLlmSettings((prev) => ({
                      enableAngryReaction: !prev.enableAngryReaction,
                    }))
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="idle-sleep-select">
                  无操作自动打盹
                </label>
                <div className="settings-desc">超过设定时长未互动时，宠物将自动进入犯困待机状态</div>
              </div>
              <div className="settings-row-control">
                <select
                  id="idle-sleep-select"
                  className="settings-select"
                  value={settings.idleSleepSeconds}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    updateNonLlmSettings({ idleSleepSeconds: seconds });
                  }}
                >
                  {idleSleepOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label className="settings-label" htmlFor="proactive-chat-minutes">
                  空闲定时主动搭话
                </label>
                <div className="settings-desc">
                  默认关闭。开启后，超过设定时长没有与宠物互动时会轻声提醒一句（清晨问候、白天久坐提醒、深夜劝睡），
                  并按设定间隔持续提醒；间隔支持 1–60 分钟自定义，拖拽、菜单或气泡聊天期间不会打扰
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={proactiveEnabled}
                  aria-label="启用空闲定时主动搭话"
                  className={`settings-switch ${proactiveEnabled ? "is-checked" : ""}`}
                  onClick={() => {
                    if (proactiveEnabled) {
                      updateNonLlmSettings({ proactiveChatSeconds: 0 });
                      return;
                    }
                    onApplyProactiveMinutes(proactiveMinutesDraft);
                  }}
                >
                  <span className="settings-switch-thumb" />
                </button>
                <input
                  id="proactive-chat-minutes"
                  type="number"
                  inputMode="numeric"
                  min={PROACTIVE_MIN_MINUTES}
                  max={PROACTIVE_MAX_MINUTES}
                  step={1}
                  className="settings-input settings-number-input"
                  value={proactiveMinutesDraft}
                  disabled={!proactiveEnabled}
                  aria-label="主动搭话间隔（分钟）"
                  onChange={(event) => {
                    const raw = event.target.value;
                    onSetProactiveMinutesDraft(raw);
                    // 仅在合法区间内即时保存，避免输入中间态（空值 / 越界）写入配置
                    const minutes = Number(raw);
                    if (
                      Number.isFinite(minutes) &&
                      minutes >= PROACTIVE_MIN_MINUTES &&
                      minutes <= PROACTIVE_MAX_MINUTES
                    ) {
                      updateNonLlmSettings({
                        proactiveChatSeconds: Math.round(minutes) * 60,
                      });
                    }
                  }}
                  onBlur={() => onApplyProactiveMinutes(proactiveMinutesDraft)}
                />
                <span className="settings-unit-label">分钟</span>
              </div>
            </div>
          </div>
  );
}
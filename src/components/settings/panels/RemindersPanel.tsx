import { useEffect, useMemo, useState } from "react";
import { playPetSound } from "../../../core/petAudio";
import { formatCountdownCapsule } from "../../../core/reminders";
import type { CustomCountdownState } from "../../../core/types";
import {
  emitCountdownCommand,
  requestCountdownState,
  subscribeCountdownState,
} from "../../../core/windowController";
import {
  SettingGroup,
  SettingRow,
  SettingSelect,
  SettingSlider,
  SettingSwitch,
  type SelectOption,
} from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

export interface RemindersPanelProps {
  highlightedSettingId?: string | null;
}

const WATER_INTERVAL_OPTIONS: readonly SelectOption[] = [
  { value: 30, label: "30 分钟" },
  { value: 45, label: "45 分钟" },
  { value: 60, label: "60 分钟" },
  { value: 90, label: "90 分钟" },
  { value: 120, label: "120 分钟" },
  { value: 180, label: "180 分钟" },
];

const EYE_REST_INTERVAL_OPTIONS: readonly SelectOption[] = [
  { value: 20, label: "20 分钟" },
  { value: 30, label: "30 分钟" },
  { value: 45, label: "45 分钟" },
  { value: 60, label: "60 分钟" },
  { value: 90, label: "90 分钟" },
  { value: 120, label: "120 分钟" },
];

const HOUR_OPTIONS: readonly SelectOption[] = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: `${String(hour).padStart(2, "0")}:00`,
}));

const COUNTDOWN_PRESETS = [5, 15, 25] as const;

const EMPTY_COUNTDOWN: CustomCountdownState = {
  active: false,
  totalSeconds: 0,
  remainingSeconds: 0,
  note: "",
  endAt: null,
};

/** 「提醒与联动」工作区面板：管理轻量互动音效、日常提醒、桌面倒计时与系统联动预留 */
export function RemindersPanel({ highlightedSettingId = null }: RemindersPanelProps) {
  const { settings, resetRevision } = useSettingsState();
  const { updateSettings, showToast } = useSettingsActions();

  const [countdown, setCountdown] = useState<CustomCountdownState>(EMPTY_COUNTDOWN);
  const [minutesDraft, setMinutesDraft] = useState<string>(() =>
    String(settings.reminders.defaultCountdownMinutes)
  );
  const [noteDraft, setNoteDraft] = useState<string>(
    settings.reminders.defaultCountdownNote
  );

  useEffect(() => {
    setMinutesDraft(String(settings.reminders.defaultCountdownMinutes));
    setNoteDraft(settings.reminders.defaultCountdownNote);
  }, [
    resetRevision,
    settings.reminders.defaultCountdownMinutes,
    settings.reminders.defaultCountdownNote,
  ]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: () => void = () => {};

    void subscribeCountdownState((nextState) => {
      if (!cancelled) {
        setCountdown(nextState);
      }
    }).then((stop) => {
      if (cancelled) {
        stop();
      } else {
        unlisten = stop;
      }
    });

    void requestCountdownState();

    return () => {
      cancelled = true;
      unlisten();
    };
  }, []);

  const waterOptions = useMemo(() => {
    const cur = settings.reminders.waterIntervalMinutes;
    if (WATER_INTERVAL_OPTIONS.some((opt) => Number(opt.value) === cur)) {
      return WATER_INTERVAL_OPTIONS;
    }
    return [...WATER_INTERVAL_OPTIONS, { value: cur, label: `${cur} 分钟（自定义）` }];
  }, [settings.reminders.waterIntervalMinutes]);

  const eyeOptions = useMemo(() => {
    const cur = settings.reminders.eyeRestIntervalMinutes;
    if (EYE_REST_INTERVAL_OPTIONS.some((opt) => Number(opt.value) === cur)) {
      return EYE_REST_INTERVAL_OPTIONS;
    }
    return [...EYE_REST_INTERVAL_OPTIONS, { value: cur, label: `${cur} 分钟（自定义）` }];
  }, [settings.reminders.eyeRestIntervalMinutes]);

  const resolveClampedMinutes = (raw: string): number => {
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || raw.trim() === "") {
      return settings.reminders.defaultCountdownMinutes;
    }
    return Math.min(180, Math.max(1, Math.round(parsed)));
  };

  const commitMinutesDraft = (): number => {
    const clamped = resolveClampedMinutes(minutesDraft);
    setMinutesDraft(String(clamped));
    if (clamped !== settings.reminders.defaultCountdownMinutes) {
      updateSettings({ reminders: { defaultCountdownMinutes: clamped } });
    }
    return clamped;
  };

  const commitNoteDraft = (): string => {
    const trimmed = noteDraft.trim().slice(0, 40);
    setNoteDraft(trimmed);
    if (trimmed !== settings.reminders.defaultCountdownNote) {
      updateSettings({ reminders: { defaultCountdownNote: trimmed } });
    }
    return trimmed;
  };

  const handleStartCountdown = async (minutes: number, note?: string) => {
    const safeMinutes = Math.min(180, Math.max(1, Math.round(minutes)));
    const safeNote = (note ?? noteDraft).trim().slice(0, 40);
    updateSettings({
      reminders: {
        defaultCountdownMinutes: safeMinutes,
        defaultCountdownNote: safeNote,
      },
    });
    setMinutesDraft(String(safeMinutes));
    setNoteDraft(safeNote);
    const sent = await emitCountdownCommand({
      action: "start",
      minutes: safeMinutes,
      note: safeNote || undefined,
    });
    if (sent) {
      showToast(`已开启 ${safeMinutes} 分钟桌面倒计时`);
    } else {
      showToast("请确保桌面宠物主窗口处于运行状态");
    }
  };

  const handleCancelCountdown = async () => {
    const sent = await emitCountdownCommand({ action: "cancel" });
    if (sent) {
      showToast("已取消当前倒计时");
    }
  };

  const handlePreviewAudio = () => {
    const played = playPetSound("preview", settings.sound);
    if (!played) {
      showToast("请先把音量调到 0% 以上后再试听");
    }
  };

  return (
    <div className="settings-section">
      <SettingGroup
        title="轻量互动音效"
        description="纯 Web Audio 合成轻音，全屏游戏期间自动静音，兼作绯雪神铃音量上限"
      >
        <SettingRow
          settingId="sound-enabled"
          label="启用桌面音效"
          description="总开关关闭时互动轻音与提醒提示音均保持静音"
          highlighted={highlightedSettingId === "sound-enabled"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="启用桌面音效"
              checked={settings.sound.enabled}
              describedBy={descId}
              onChange={(next) => updateSettings({ sound: { enabled: next } })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="sound-volume"
          label="音效总音量"
          description="调节提示音音量，并同时作为绯雪摇铃清音的音量上限"
          highlighted={highlightedSettingId === "sound-volume"}
        >
          {({ descId }) => (
            <div className="reminders-inline-group">
              <SettingSlider
                label="音效总音量"
                value={settings.sound.volume}
                min={0}
                max={100}
                step={5}
                unit="%"
                defaultValue={45}
                describedBy={descId}
                onChange={(next) => updateSettings({ sound: { volume: next } })}
              />
              <button
                type="button"
                className="settings-btn settings-btn-compact"
                disabled={settings.sound.volume <= 0}
                onClick={handlePreviewAudio}
              >
                试听
              </button>
            </div>
          )}
        </SettingRow>

        <SettingRow
          settingId="sound-interaction"
          label="互动动作轻音"
          description="左键轻点、摸头、飞起与靠边时播放简短轻音"
          highlighted={highlightedSettingId === "sound-interaction"}
          disabled={!settings.sound.enabled}
        >
          {({ descId }) => (
            <SettingSwitch
              label="互动动作轻音"
              checked={settings.sound.interactionSounds}
              disabled={!settings.sound.enabled}
              describedBy={descId}
              onChange={(next) =>
                updateSettings({ sound: { interactionSounds: next } })
              }
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="sound-reminder"
          label="提醒与里程碑提示音"
          description="日常提醒到期与亲密等级 / 徽章解锁时播放温和铃音"
          highlighted={highlightedSettingId === "sound-reminder"}
          disabled={!settings.sound.enabled}
        >
          {({ descId }) => (
            <SettingSwitch
              label="提醒与里程碑提示音"
              checked={settings.sound.reminderSounds}
              disabled={!settings.sound.enabled}
              describedBy={descId}
              onChange={(next) =>
                updateSettings({ sound: { reminderSounds: next } })
              }
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="桌面倒计时"
        description="单一活跃计时，与绯雪「凝霜守望」共用底部唯一迷你胶囊位"
      >
        <div
          className="reminders-countdown-controls"
          data-setting-id="reminder-countdown"
          data-setting-highlight={highlightedSettingId === "reminder-countdown"}
        >
          {countdown.active ? (
            <div className="reminders-countdown-active-bar">
              <div className="settings-row-info">
                <span className="settings-label">
                  {countdown.note ? `进行中：${countdown.note}` : "桌面倒计时进行中"}
                </span>
                <span className="reminders-countdown-clock">
                  {formatCountdownCapsule(countdown.remainingSeconds)}
                </span>
              </div>
              <button
                type="button"
                className="settings-btn settings-btn-danger"
                onClick={() => {
                  void handleCancelCountdown();
                }}
              >
                停止倒计时
              </button>
            </div>
          ) : (
            <>
              <div className="reminders-countdown-presets">
                {COUNTDOWN_PRESETS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    className="settings-btn"
                    onClick={() => {
                      void handleStartCountdown(minutes);
                    }}
                  >
                    {minutes} 分钟
                  </button>
                ))}
              </div>
              <div className="reminders-countdown-custom-row">
                <div className="settings-number-group">
                  <input
                    type="number"
                    className="settings-input settings-number-input"
                    aria-label="自定义倒计时分钟"
                    min={1}
                    max={180}
                    value={minutesDraft}
                    onChange={(event) => setMinutesDraft(event.target.value)}
                    onBlur={commitMinutesDraft}
                  />
                  <span className="settings-unit-label">分钟</span>
                </div>
                <input
                  type="text"
                  className="settings-input reminders-countdown-note-input"
                  aria-label="倒计时备注"
                  maxLength={40}
                  placeholder="可选备注（如：热汤、站会、番茄钟）"
                  value={noteDraft}
                  onChange={(event) => setNoteDraft(event.target.value)}
                  onBlur={commitNoteDraft}
                />
                <button
                  type="button"
                  className="settings-btn settings-btn-primary"
                  onClick={() => {
                    const mins = commitMinutesDraft();
                    const note = commitNoteDraft();
                    void handleStartCountdown(mins, note);
                  }}
                >
                  开始倒计时
                </button>
              </div>
            </>
          )}
        </div>
      </SettingGroup>

      <SettingGroup
        title="日常陪伴提醒"
        description="默认全部关闭；全屏游戏、气泡聊天与凝霜守望勿扰期自动顺延"
      >
        <SettingRow
          settingId="reminder-water"
          label="喝水提醒"
          description="按设定的分钟周期提醒起身喝一杯温水"
          highlighted={highlightedSettingId === "reminder-water"}
        >
          {({ descId }) => (
            <div className="reminders-inline-group">
              <SettingSelect
                label="喝水提醒间隔"
                value={settings.reminders.waterIntervalMinutes}
                options={waterOptions}
                disabled={!settings.reminders.waterEnabled}
                onChange={(raw) =>
                  updateSettings({
                    reminders: { waterIntervalMinutes: Number(raw) },
                  })
                }
              />
              <SettingSwitch
                label="开启喝水提醒"
                checked={settings.reminders.waterEnabled}
                describedBy={descId}
                onChange={(next) =>
                  updateSettings({ reminders: { waterEnabled: next } })
                }
              />
            </div>
          )}
        </SettingRow>

        <SettingRow
          settingId="reminder-eye-rest"
          label="护眼远眺提醒"
          description="连续看屏一段时间后提醒远眺放松双眼"
          highlighted={highlightedSettingId === "reminder-eye-rest"}
        >
          {({ descId }) => (
            <div className="reminders-inline-group">
              <SettingSelect
                label="护眼提醒间隔"
                value={settings.reminders.eyeRestIntervalMinutes}
                options={eyeOptions}
                disabled={!settings.reminders.eyeRestEnabled}
                onChange={(raw) =>
                  updateSettings({
                    reminders: { eyeRestIntervalMinutes: Number(raw) },
                  })
                }
              />
              <SettingSwitch
                label="开启护眼提醒"
                checked={settings.reminders.eyeRestEnabled}
                describedBy={descId}
                onChange={(next) =>
                  updateSettings({ reminders: { eyeRestEnabled: next } })
                }
              />
            </div>
          )}
        </SettingRow>

        <SettingRow
          settingId="reminder-hourly"
          label="整点报时"
          description="每逢整点用当前角色口吻轻声报时（过期不补发）"
          highlighted={highlightedSettingId === "reminder-hourly"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="开启整点报时"
              checked={settings.reminders.hourlyChimeEnabled}
              describedBy={descId}
              onChange={(next) =>
                updateSettings({ reminders: { hourlyChimeEnabled: next } })
              }
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="reminder-quiet-hours"
          label="夜间静音时段"
          description="该时段内暂停整点报时、喝水与护眼循环提醒"
          highlighted={highlightedSettingId === "reminder-quiet-hours"}
        >
          {({ descId }) => (
            <div className="reminders-inline-group">
              <SettingSelect
                label="静音开始时间"
                value={settings.reminders.quietStartHour}
                options={HOUR_OPTIONS}
                disabled={!settings.reminders.quietHoursEnabled}
                onChange={(raw) =>
                  updateSettings({ reminders: { quietStartHour: Number(raw) } })
                }
              />
              <span className="settings-unit-label">至</span>
              <SettingSelect
                label="静音结束时间"
                value={settings.reminders.quietEndHour}
                options={HOUR_OPTIONS}
                disabled={!settings.reminders.quietHoursEnabled}
                onChange={(raw) =>
                  updateSettings({ reminders: { quietEndHour: Number(raw) } })
                }
              />
              <SettingSwitch
                label="启用夜间静音"
                checked={settings.reminders.quietHoursEnabled}
                describedBy={descId}
                onChange={(next) =>
                  updateSettings({ reminders: { quietHoursEnabled: next } })
                }
              />
            </div>
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="系统环境联动"
        description="后续阶段将开放系统媒体会话与前台场景感知能力"
      >
        <div className="reminders-roadmap-item">
          <div className="settings-row-info">
            <div className="settings-label">播放音乐律动（SMTC）</div>
            <div className="settings-desc">检测系统媒体播放时让宠物展示轻快听歌节奏与专属气泡</div>
          </div>
          <span className="settings-badge">第二阶段规划</span>
        </div>
        <div className="reminders-roadmap-item">
          <div className="settings-row-info">
            <div className="settings-label">前景应用情境感知</div>
            <div className="settings-desc">仅本地读取前台进程短名称，在编码/创作时适度保持安静陪伴</div>
          </div>
          <span className="settings-badge">第二阶段规划</span>
        </div>
      </SettingGroup>
    </div>
  );
}

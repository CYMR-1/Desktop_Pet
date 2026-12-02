import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_PROACTIVE_MINUTES,
  PROACTIVE_MAX_MINUTES,
  PROACTIVE_MIN_MINUTES,
  clampProactiveMinutes,
} from "../../../core/proactive";
import type { EdgeBehavior, WalkSpeed } from "../../../core/types";
import {
  SettingGroup,
  SettingRow,
  SettingSegmented,
  SettingSelect,
  SettingSwitch,
  type SegmentedOption,
  type SelectOption,
} from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

const IDLE_SLEEP_OPTIONS: readonly SelectOption[] = [
  { value: 0, label: "关闭" },
  { value: 30, label: "30 秒" },
  { value: 45, label: "45 秒" },
  { value: 60, label: "60 秒" },
  { value: 120, label: "120 秒" },
  { value: 300, label: "300 秒" },
];

const BUBBLE_DURATION_OPTIONS: readonly SelectOption[] = [
  { value: 2, label: "2 秒" },
  { value: 3, label: "3 秒" },
  { value: 5, label: "5 秒" },
];

const WALK_SPEED_OPTIONS: readonly SegmentedOption<WalkSpeed>[] = [
  { value: "slow", label: "慢速" },
  { value: "normal", label: "适中" },
  { value: "fast", label: "轻快" },
];

const EDGE_BEHAVIOR_OPTIONS: readonly SegmentedOption<EdgeBehavior>[] = [
  { value: "bounce", label: "反弹继续走" },
  { value: "dock", label: "贴边停靠" },
  { value: "random", label: "随机触发" },
];

export interface BehaviorPanelProps {
  highlightedSettingId?: string | null;
}

/** 「行为与互动」工作区面板（桌面漫步、台词气泡与陪伴节奏） */
export function BehaviorPanel({ highlightedSettingId = null }: BehaviorPanelProps) {
  const { settings, resetRevision } = useSettingsState();
  const { updateSettings } = useSettingsActions();

  const [proactiveMinutesDraft, setProactiveMinutesDraft] = useState<string>(() =>
    String(
      clampProactiveMinutes(
        settings.proactiveChatSeconds > 0
          ? settings.proactiveChatSeconds / 60
          : DEFAULT_PROACTIVE_MINUTES
      )
    )
  );

  // 外部变更配置或执行全部恢复默认（resetRevision 递增）时同步草稿分钟数
  useEffect(() => {
    if (settings.proactiveChatSeconds > 0) {
      setProactiveMinutesDraft(
        String(clampProactiveMinutes(settings.proactiveChatSeconds / 60))
      );
      return;
    }
    setProactiveMinutesDraft(String(DEFAULT_PROACTIVE_MINUTES));
  }, [settings.proactiveChatSeconds, resetRevision]);

  const idleSleepOptions = useMemo(() => {
    if (IDLE_SLEEP_OPTIONS.some((opt) => Number(opt.value) === settings.idleSleepSeconds)) {
      return IDLE_SLEEP_OPTIONS;
    }
    return [
      ...IDLE_SLEEP_OPTIONS,
      {
        value: settings.idleSleepSeconds,
        label: `${settings.idleSleepSeconds} 秒（自定义）`,
      },
    ];
  }, [settings.idleSleepSeconds]);

  const bubbleDurationOptions = useMemo(() => {
    if (
      BUBBLE_DURATION_OPTIONS.some(
        (opt) => Number(opt.value) === settings.bubbleDurationSeconds
      )
    ) {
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

  const commitProactiveMinutes = (raw: string) => {
    const trimmed = raw.trim();
    const minutes =
      trimmed === ""
        ? DEFAULT_PROACTIVE_MINUTES
        : clampProactiveMinutes(Number(trimmed), DEFAULT_PROACTIVE_MINUTES);
    setProactiveMinutesDraft(String(minutes));
    updateSettings({ proactiveChatSeconds: minutes * 60 });
  };

  return (
    <div className="settings-section">
      <SettingGroup title="桌面漫步">
        <SettingRow
          settingId="auto-walk"
          label="桌面自主漫步"
          description="待机时在当前桌面偶尔走动"
          highlighted={highlightedSettingId === "auto-walk"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="桌面自主漫步"
              checked={settings.autoWalkEnabled}
              describedBy={descId}
              onChange={(next) => updateSettings({ autoWalkEnabled: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="walk-speed"
          label="漫步移动速度"
          description="调节漫步移动快慢"
          highlighted={highlightedSettingId === "walk-speed"}
          disabled={!settings.autoWalkEnabled}
        >
          {({ descId }) => (
            <SettingSegmented
              label="漫步移动速度"
              value={settings.walkSpeed}
              options={WALK_SPEED_OPTIONS}
              disabled={!settings.autoWalkEnabled}
              describedBy={descId}
              onChange={(next) => updateSettings({ walkSpeed: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="edge-behavior"
          label="屏幕边缘行为"
          description="选择反弹、靠边休息或两者随机触发"
          highlighted={highlightedSettingId === "edge-behavior"}
        >
          {({ descId }) => (
            <SettingSegmented
              label="屏幕边缘行为"
              value={settings.edgeBehavior}
              options={EDGE_BEHAVIOR_OPTIONS}
              describedBy={descId}
              onChange={(next) => updateSettings({ edgeBehavior: next })}
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="台词气泡">
        <SettingRow
          settingId="show-speech-bubble"
          label="显示互动台词气泡"
          description="触发互动时弹出台词气泡"
          highlighted={highlightedSettingId === "show-speech-bubble"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="显示互动台词气泡"
              checked={settings.showSpeechBubble}
              describedBy={descId}
              onChange={(next) => updateSettings({ showSpeechBubble: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="bubble-duration"
          label="台词气泡显示时长"
          description="气泡自动隐藏前的停留时间"
          htmlFor="bubble-duration-select"
          highlighted={highlightedSettingId === "bubble-duration"}
          disabled={!settings.showSpeechBubble}
        >
          {({ descId }) => (
            <SettingSelect
              id="bubble-duration-select"
              label="台词气泡显示时长"
              value={settings.bubbleDurationSeconds}
              options={bubbleDurationOptions}
              disabled={!settings.showSpeechBubble}
              describedBy={descId}
              onChange={(raw) =>
                updateSettings({ bubbleDurationSeconds: Number(raw) })
              }
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="陪伴节奏">
        <SettingRow
          settingId="enable-angry-reaction"
          label="连续点击触发「生气」反应"
          description="3 秒内连点 4 次以上触发生气反应"
          highlighted={highlightedSettingId === "enable-angry-reaction"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="连续点击触发生气反应"
              checked={settings.enableAngryReaction}
              describedBy={descId}
              onChange={(next) => updateSettings({ enableAngryReaction: next })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="idle-sleep"
          label="无操作自动打盹"
          description="超过设定时长无互动自动犯困休息"
          htmlFor="idle-sleep-select"
          highlighted={highlightedSettingId === "idle-sleep"}
        >
          {({ descId }) => (
            <SettingSelect
              id="idle-sleep-select"
              label="无操作自动打盹"
              value={settings.idleSleepSeconds}
              options={idleSleepOptions}
              describedBy={descId}
              onChange={(raw) => updateSettings({ idleSleepSeconds: Number(raw) })}
            />
          )}
        </SettingRow>

        <SettingRow
          settingId="proactive-chat"
          label="空闲定时主动搭话"
          description="超过设定分钟数未互动时轻声提醒（1–60 分钟）"
          htmlFor="proactive-chat-minutes"
          highlighted={highlightedSettingId === "proactive-chat"}
        >
          {({ descId }) => (
            <>
              <SettingSwitch
                label="启用空闲定时主动搭话"
                checked={proactiveEnabled}
                describedBy={descId}
                onChange={(nextEnabled) => {
                  if (!nextEnabled) {
                    updateSettings({ proactiveChatSeconds: 0 });
                    return;
                  }
                  commitProactiveMinutes(proactiveMinutesDraft);
                }}
              />
              <div className="settings-number-group">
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
                  aria-describedby={descId}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setProactiveMinutesDraft(raw);
                    const minutes = Number(raw);
                    if (
                      Number.isFinite(minutes) &&
                      minutes >= PROACTIVE_MIN_MINUTES &&
                      minutes <= PROACTIVE_MAX_MINUTES
                    ) {
                      updateSettings({
                        proactiveChatSeconds: Math.round(minutes) * 60,
                      });
                    }
                  }}
                  onBlur={() => {
                    if (proactiveEnabled) {
                      commitProactiveMinutes(proactiveMinutesDraft);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && proactiveEnabled) {
                      commitProactiveMinutes(proactiveMinutesDraft);
                      event.currentTarget.blur();
                    }
                  }}
                />
                <span className="settings-unit-label">分钟</span>
              </div>
            </>
          )}
        </SettingRow>
      </SettingGroup>
    </div>
  );
}

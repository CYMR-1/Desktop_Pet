import { useCallback, useEffect, useRef, useState } from "react";
import { playPetSound } from "./petAudio";
import {
  REMINDER_SNOOZE_MS,
  computeNextHourlyChimeDelayMs,
  getReminderBubbleLine,
  getReminderTitle,
  isWithinQuietHours,
  shouldDeferReminder,
} from "./reminders";
import type {
  ActiveReminderNotice,
  CustomCountdownState,
  PetId,
  ReminderKind,
  ReminderSettings,
  SoundSettings,
} from "./types";
import {
  emitCountdownState,
  subscribeCountdownCommand,
  subscribeCountdownStateRequest,
} from "./windowController";

export interface UseRemindersOptions {
  petId: PetId;
  reminderSettings: ReminderSettings;
  soundSettings: SoundSettings;
  gameCompatActive: boolean;
  bubbleChatOpen: boolean;
  frostQuietActive: boolean;
  dragging: boolean;
  petHidden: boolean;
  /** 完成一轮自定义倒计时（用于计入陪伴档案） */
  onCountdownCompleted?: () => void;
  /** 可选轻提示（如开始倒计时时在无冲突下轻声报备） */
  sayAmbientLine?: (text: string, durationMs?: number) => void;
}

const EMPTY_COUNTDOWN_STATE: CustomCountdownState = {
  active: false,
  totalSeconds: 0,
  remainingSeconds: 0,
  note: "",
  endAt: null,
};

interface QueuedReminderItem {
  kind: ReminderKind;
  note?: string;
  durationMinutes?: number;
  hour?: number;
}

/**
 * 通用日常陪伴提醒与单一活跃自定义倒计时调度控制器（运行在主宠物窗口）
 *
 * 覆盖喝水循环、护眼远眺循环、整点报时（含夜间静音时段）、单一自定义倒计时
 * 及全屏游戏/气泡聊天/凝霜守望静心勿扰期间的顺延补发。
 */
export function useReminders(options: UseRemindersOptions) {
  const {
    petId,
    reminderSettings,
    soundSettings,
    gameCompatActive,
    bubbleChatOpen,
    frostQuietActive,
    dragging,
    petHidden,
    onCountdownCompleted,
    sayAmbientLine,
  } = options;

  const [activeReminder, setActiveReminder] = useState<ActiveReminderNotice | null>(null);
  const [countdown, setCountdown] = useState<CustomCountdownState>(EMPTY_COUNTDOWN_STATE);

  const petIdRef = useRef(petId);
  const reminderSettingsRef = useRef(reminderSettings);
  const soundSettingsRef = useRef(soundSettings);
  const gameCompatActiveRef = useRef(gameCompatActive);
  const onCountdownCompletedRef = useRef(onCountdownCompleted);
  const sayAmbientLineRef = useRef(sayAmbientLine);
  const countdownStateRef = useRef<CustomCountdownState>(countdown);

  const waterDeadlineRef = useRef<number | null>(null);
  const eyeRestDeadlineRef = useRef<number | null>(null);
  const snoozeTimersRef = useRef<Map<number, number>>(new Map());
  const deferredQueueRef = useRef<QueuedReminderItem[]>([]);
  const nextReminderSeqRef = useRef(1);

  petIdRef.current = petId;
  reminderSettingsRef.current = reminderSettings;
  soundSettingsRef.current = soundSettings;
  gameCompatActiveRef.current = gameCompatActive;
  onCountdownCompletedRef.current = onCountdownCompleted;
  sayAmbientLineRef.current = sayAmbientLine;
  countdownStateRef.current = countdown;

  const shouldDefer = shouldDeferReminder({
    gameCompatActive,
    bubbleChatOpen,
    frostQuietActive,
    dragging,
    hidden: petHidden,
  });
  const shouldDeferRef = useRef(shouldDefer);
  shouldDeferRef.current = shouldDefer;

  const presentReminderNow = useCallback((item: QueuedReminderItem) => {
    const id = `rem-${Date.now()}-${nextReminderSeqRef.current++}`;
    const title = getReminderTitle(item.kind, item.note);
    const line = getReminderBubbleLine(petIdRef.current, item.kind, {
      hour: item.hour,
      note: item.note,
      durationMinutes: item.durationMinutes,
    });
    setActiveReminder({
      id,
      kind: item.kind,
      title,
      line,
      note: item.note,
      durationMinutes: item.durationMinutes,
      triggeredAt: Date.now(),
    });
    playPetSound("reminder", soundSettingsRef.current, {
      mutedByGameCompat: gameCompatActiveRef.current,
    });
  }, []);

  const triggerOrDeferReminder = useCallback(
    (item: QueuedReminderItem) => {
      if (shouldDeferRef.current) {
        // 整点报时属于即时报时，过期后不补发；其余循环与倒计时提醒合并同类型等待补发
        if (item.kind === "hourly") {
          return;
        }
        const filtered = deferredQueueRef.current.filter((queued) => queued.kind !== item.kind);
        filtered.push(item);
        deferredQueueRef.current = filtered;
        return;
      }
      presentReminderNow(item);
    },
    [presentReminderNow]
  );

  // 免打扰解除且当前无正在展示的提醒时，按序补发积压提醒
  useEffect(() => {
    if (shouldDefer || activeReminder || deferredQueueRef.current.length === 0) {
      return;
    }
    const [nextItem, ...rest] = deferredQueueRef.current;
    deferredQueueRef.current = rest;
    if (nextItem) {
      presentReminderNow(nextItem);
    }
  }, [shouldDefer, activeReminder, presentReminderNow]);

  // 喝水循环提醒
  useEffect(() => {
    if (!reminderSettings.waterEnabled) {
      waterDeadlineRef.current = null;
      return;
    }
    const intervalMs = Math.min(240, Math.max(15, reminderSettings.waterIntervalMinutes)) * 60_000;
    waterDeadlineRef.current = Date.now() + intervalMs;

    const timer = window.setInterval(() => {
      const deadline = waterDeadlineRef.current;
      if (deadline === null) {
        return;
      }
      const now = Date.now();
      if (now >= deadline) {
        waterDeadlineRef.current = now + intervalMs;
        const cfg = reminderSettingsRef.current;
        const mutedByQuiet = isWithinQuietHours(
          new Date(now).getHours(),
          cfg.quietHoursEnabled,
          cfg.quietStartHour,
          cfg.quietEndHour
        );
        if (!mutedByQuiet) {
          triggerOrDeferReminder({ kind: "water" });
        }
      }
    }, 5_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    reminderSettings.waterEnabled,
    reminderSettings.waterIntervalMinutes,
    triggerOrDeferReminder,
  ]);

  // 护眼远眺循环提醒
  useEffect(() => {
    if (!reminderSettings.eyeRestEnabled) {
      eyeRestDeadlineRef.current = null;
      return;
    }
    const intervalMs =
      Math.min(180, Math.max(15, reminderSettings.eyeRestIntervalMinutes)) * 60_000;
    eyeRestDeadlineRef.current = Date.now() + intervalMs;

    const timer = window.setInterval(() => {
      const deadline = eyeRestDeadlineRef.current;
      if (deadline === null) {
        return;
      }
      const now = Date.now();
      if (now >= deadline) {
        eyeRestDeadlineRef.current = now + intervalMs;
        const cfg = reminderSettingsRef.current;
        const mutedByQuiet = isWithinQuietHours(
          new Date(now).getHours(),
          cfg.quietHoursEnabled,
          cfg.quietStartHour,
          cfg.quietEndHour
        );
        if (!mutedByQuiet) {
          triggerOrDeferReminder({ kind: "eyeRest" });
        }
      }
    }, 5_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    reminderSettings.eyeRestEnabled,
    reminderSettings.eyeRestIntervalMinutes,
    triggerOrDeferReminder,
  ]);

  // 整点报时（遵守夜间静音时段，跨过整点时精确调度下一轮）
  useEffect(() => {
    if (!reminderSettings.hourlyChimeEnabled) {
      return;
    }
    let timerId: number | null = null;
    let cancelled = false;

    const scheduleNext = () => {
      const delay = computeNextHourlyChimeDelayMs(Date.now());
      timerId = window.setTimeout(() => {
        if (cancelled) {
          return;
        }
        const now = new Date();
        const cfg = reminderSettingsRef.current;
        const mutedByQuiet = isWithinQuietHours(
          now.getHours(),
          cfg.quietHoursEnabled,
          cfg.quietStartHour,
          cfg.quietEndHour
        );
        if (!mutedByQuiet) {
          triggerOrDeferReminder({ kind: "hourly", hour: now.getHours() });
        }
        scheduleNext();
      }, delay);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [reminderSettings.hourlyChimeEnabled, triggerOrDeferReminder]);

  /** 启动单一活跃自定义倒计时（开启新一轮会自动替换旧倒计时） */
  const startCountdown = useCallback(
    (minutes: number, note?: string) => {
      const safeMinutes = Math.min(
        180,
        Math.max(1, Math.round(Number.isFinite(minutes) ? minutes : 15))
      );
      const safeNote = (note ?? reminderSettingsRef.current.defaultCountdownNote ?? "")
        .trim()
        .slice(0, 40);
      const totalSeconds = safeMinutes * 60;
      const endAt = Date.now() + totalSeconds * 1_000;
      const nextState: CustomCountdownState = {
        active: true,
        totalSeconds,
        remainingSeconds: totalSeconds,
        note: safeNote,
        endAt,
      };
      countdownStateRef.current = nextState;
      setCountdown(nextState);
      void emitCountdownState(nextState);

      if (!shouldDeferRef.current) {
        const label = safeNote ? `（${safeNote}）` : "";
        sayAmbientLineRef.current?.(
          `已开启 ${safeMinutes} 分钟桌面倒计时${label}，到点我会轻声叫你。`,
          2_800
        );
      }
    },
    []
  );

  /** 取消当前进行中的自定义倒计时 */
  const cancelCountdown = useCallback(() => {
    if (!countdownStateRef.current.active) {
      return;
    }
    countdownStateRef.current = EMPTY_COUNTDOWN_STATE;
    setCountdown(EMPTY_COUNTDOWN_STATE);
    void emitCountdownState(EMPTY_COUNTDOWN_STATE);
  }, []);

  // 倒计时每秒校准与到期结算
  useEffect(() => {
    if (!countdown.active || countdown.endAt === null) {
      return;
    }
    const tick = () => {
      const current = countdownStateRef.current;
      if (!current.active || current.endAt === null) {
        return;
      }
      const remainingMs = current.endAt - Date.now();
      if (remainingMs <= 0) {
        const durationMinutes = Math.max(1, Math.round(current.totalSeconds / 60));
        const completedNote = current.note;
        countdownStateRef.current = EMPTY_COUNTDOWN_STATE;
        setCountdown(EMPTY_COUNTDOWN_STATE);
        void emitCountdownState(EMPTY_COUNTDOWN_STATE);
        onCountdownCompletedRef.current?.();
        triggerOrDeferReminder({
          kind: "countdown",
          note: completedNote || undefined,
          durationMinutes,
        });
        return;
      }
      const nextRemaining = Math.ceil(remainingMs / 1_000);
      if (nextRemaining !== current.remainingSeconds) {
        const nextState: CustomCountdownState = {
          ...current,
          remainingSeconds: nextRemaining,
        };
        countdownStateRef.current = nextState;
        setCountdown(nextState);
        void emitCountdownState(nextState);
      }
    };

    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [countdown.active, countdown.endAt, triggerOrDeferReminder]);

  /** 收起当前提醒气泡（「知道了」） */
  const acknowledgeReminder = useCallback(() => {
    setActiveReminder(null);
  }, []);

  /** 将当前提醒延后 5 分钟再次弹出 */
  const snoozeReminder = useCallback(() => {
    setActiveReminder((current) => {
      if (!current) {
        return null;
      }
      const snapshot: QueuedReminderItem = {
        kind: current.kind,
        note: current.note,
        durationMinutes: current.durationMinutes,
      };
      const seq = nextReminderSeqRef.current++;
      const timerId = window.setTimeout(() => {
        snoozeTimersRef.current.delete(seq);
        triggerOrDeferReminder(snapshot);
      }, REMINDER_SNOOZE_MS);
      snoozeTimersRef.current.set(seq, timerId);
      return null;
    });
  }, [triggerOrDeferReminder]);

  // 监听来自设置窗口的倒计时指令与状态查询请求
  useEffect(() => {
    let disposed = false;
    let unlistenCmd: () => void = () => {};
    let unlistenReq: () => void = () => {};

    void subscribeCountdownCommand((cmd) => {
      if (disposed) {
        return;
      }
      if (cmd.action === "start") {
        startCountdown(cmd.minutes, cmd.note);
      } else if (cmd.action === "cancel") {
        cancelCountdown();
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlistenCmd = stop;
      }
    });

    void subscribeCountdownStateRequest(() => {
      if (!disposed) {
        void emitCountdownState(countdownStateRef.current);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlistenReq = stop;
      }
    });

    return () => {
      disposed = true;
      unlistenCmd();
      unlistenReq();
    };
  }, [cancelCountdown, startCountdown]);

  // 卸载时清理全部延后定时器
  useEffect(() => {
    const timers = snoozeTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  return {
    activeReminder,
    countdown,
    startCountdown,
    cancelCountdown,
    acknowledgeReminder,
    snoozeReminder,
  };
}

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  formatLocalDateKey,
  formatTalismanBubbleText,
  loadDailyTalismanRecord,
  normalizeFrostBellCategory,
  pickFrostBellTalisman,
  playFrostBellChime,
  saveDailyTalismanRecord,
} from "./frostBell";
import type {
  FrostBellCategory,
  FrostBellDailyRecord,
  FrostBellRuntimeState,
  PetId,
  PetState,
} from "./types";
import {
  emitFrostBellRuntimeState,
  subscribeFrostBellCommand,
  subscribeFrostBellStateRequest,
} from "./windowController";

export interface UseFrostBellOptions {
  petId: PetId;
  enabled: boolean;
  bellSoundEnabled: boolean;
  /** 全局音效总音量百分比（作为铃音清音音量上限） */
  soundVolumePercent?: number;
  /** 是否处于全屏游戏静音状态 */
  soundMuted?: boolean;
  /** 完成一轮凝霜守望专注后回调 */
  onFocusCompleted?: () => void;
  blessingCategory: string;
  focusMinutes: number;
  quietDuringFocus: boolean;
  isDraggingRef: MutableRefObject<boolean>;
  stopActiveWalk: () => void;
  cancelDock: () => void;
  wakeUp: () => void;
  sayLine: (text: string, mood?: PetState) => void;
  triggerBellRitual: (lineText: string, durationMs?: number) => void;
}

/**
 * 绯雪专属「铃音祈福 · 未来之什一」运行期控制器
 *
 * 负责每日护符求签（按角色 + 本地日期隔离保存）、凝霜守望专注倒计时、
 * 神铃清音播放，以及与 Studio 设置窗口之间的实时状态同步。
 */
export function useFrostBell(options: UseFrostBellOptions) {
  const {
    petId,
    enabled,
    bellSoundEnabled,
    soundVolumePercent = 100,
    soundMuted = false,
    onFocusCompleted,
    blessingCategory,
    focusMinutes,
    quietDuringFocus,
    isDraggingRef,
    stopActiveWalk,
    cancelDock,
    wakeUp,
    sayLine,
    triggerBellRitual,
  } = options;

  const [ritualActive, setRitualActive] = useState(false);
  const [focusActive, setFocusActive] = useState(false);
  const [focusTotalSeconds, setFocusTotalSeconds] = useState(0);
  const [focusRemainingSeconds, setFocusRemainingSeconds] = useState(0);
  const [todayRecord, setTodayRecord] = useState<FrostBellDailyRecord | null>(() =>
    enabled ? loadDailyTalismanRecord(petId) : null
  );
  const [completedFocusCount, setCompletedFocusCount] = useState(0);

  const ritualTimerRef = useRef<number | null>(null);
  const focusEndAtRef = useRef<number | null>(null);
  const focusTotalRef = useRef<number>(0);

  const enabledRef = useRef(enabled);
  const petIdRef = useRef(petId);
  const soundEnabledRef = useRef(bellSoundEnabled);
  const soundVolumeRef = useRef(soundVolumePercent);
  const soundMutedRef = useRef(soundMuted);
  const onFocusCompletedRef = useRef(onFocusCompleted);
  const categoryRef = useRef<FrostBellCategory>(normalizeFrostBellCategory(blessingCategory));
  const focusMinutesRef = useRef(focusMinutes);
  const todayRecordRef = useRef(todayRecord);
  const focusActiveRef = useRef(focusActive);
  const ritualActiveRef = useRef(ritualActive);
  const focusTotalStateRef = useRef(focusTotalSeconds);
  const focusRemainingStateRef = useRef(focusRemainingSeconds);
  const completedCountRef = useRef(completedFocusCount);

  enabledRef.current = enabled;
  petIdRef.current = petId;
  soundEnabledRef.current = bellSoundEnabled;
  soundVolumeRef.current = soundVolumePercent;
  soundMutedRef.current = soundMuted;
  onFocusCompletedRef.current = onFocusCompleted;
  categoryRef.current = normalizeFrostBellCategory(blessingCategory);
  focusMinutesRef.current = Math.max(5, Math.min(90, Math.round(focusMinutes)));
  todayRecordRef.current = todayRecord;
  focusActiveRef.current = focusActive;
  ritualActiveRef.current = ritualActive;
  focusTotalStateRef.current = focusTotalSeconds;
  focusRemainingStateRef.current = focusRemainingSeconds;
  completedCountRef.current = completedFocusCount;

  const stopActiveWalkRef = useRef(stopActiveWalk);
  const cancelDockRef = useRef(cancelDock);
  const wakeUpRef = useRef(wakeUp);
  const sayLineRef = useRef(sayLine);
  const triggerBellRitualRef = useRef(triggerBellRitual);

  stopActiveWalkRef.current = stopActiveWalk;
  cancelDockRef.current = cancelDock;
  wakeUpRef.current = wakeUp;
  sayLineRef.current = sayLine;
  triggerBellRitualRef.current = triggerBellRitual;

  const clearRitualTimer = useCallback(() => {
    if (ritualTimerRef.current !== null) {
      window.clearTimeout(ritualTimerRef.current);
      ritualTimerRef.current = null;
    }
  }, []);

  const drawAndSaveTalisman = useCallback((): FrostBellDailyRecord => {
    const now = new Date();
    const todayKey = formatLocalDateKey(now);
    const prev = todayRecordRef.current;
    const prevSameDay = prev && prev.dateKey === todayKey ? prev : null;
    const talisman = pickFrostBellTalisman(
      categoryRef.current,
      prevSameDay?.talisman.id ?? null
    );
    const nextRecord: FrostBellDailyRecord = {
      dateKey: todayKey,
      talisman,
      drawnAt: now.getTime(),
      drawCount: (prevSameDay?.drawCount ?? 0) + 1,
    };
    todayRecordRef.current = nextRecord;
    setTodayRecord(nextRecord);
    saveDailyTalismanRecord(petIdRef.current, nextRecord);
    return nextRecord;
  }, []);

  const startRitualWindow = useCallback(
    (durationMs: number) => {
      clearRitualTimer();
      setRitualActive(true);
      ritualTimerRef.current = window.setTimeout(() => {
        ritualTimerRef.current = null;
        setRitualActive(false);
      }, durationMs);
    },
    [clearRitualTimer]
  );

  /** 摇动岁主之铃求取祈福护符 */
  const ringBell = useCallback(() => {
    if (!enabledRef.current || isDraggingRef.current) {
      return;
    }
    stopActiveWalkRef.current();
    cancelDockRef.current();
    wakeUpRef.current();

    if (soundEnabledRef.current) {
      playFrostBellChime("ring", {
        volumePercent: soundVolumeRef.current,
        muted: soundMutedRef.current,
      });
    }

    const record = drawAndSaveTalisman();
    const bubbleText = formatTalismanBubbleText(record.talisman, false);
    startRitualWindow(3_800);
    triggerBellRitualRef.current(bubbleText, 3_800);
  }, [drawAndSaveTalisman, isDraggingRef, startRitualWindow]);

  /** 开启或手动结束「凝霜守望」倒计时 */
  const toggleFocus = useCallback(() => {
    if (!enabledRef.current || isDraggingRef.current) {
      return;
    }
    if (focusActiveRef.current) {
      focusEndAtRef.current = null;
      focusTotalRef.current = 0;
      setFocusActive(false);
      setFocusTotalSeconds(0);
      setFocusRemainingSeconds(0);
      sayLineRef.current(
        "本轮凝霜守望已收起。喝口热茶，活动一下肩颈吧。",
        "idle"
      );
      return;
    }

    stopActiveWalkRef.current();
    cancelDockRef.current();
    wakeUpRef.current();

    const minutes = focusMinutesRef.current;
    const totalSeconds = minutes * 60;
    focusTotalRef.current = totalSeconds;
    focusEndAtRef.current = Date.now() + totalSeconds * 1_000;
    setFocusTotalSeconds(totalSeconds);
    setFocusRemainingSeconds(totalSeconds);
    setFocusActive(true);

    if (soundEnabledRef.current) {
      playFrostBellChime("focusStart", {
        volumePercent: soundVolumeRef.current,
        muted: soundMutedRef.current,
      });
    }
    startRitualWindow(2_600);
    triggerBellRitualRef.current(
      `凝霜守望已开启（${minutes} 分钟）。……请放心专注，我会静静守在边上。`,
      2_600
    );
  }, [isDraggingRef, startRitualWindow]);

  const ringBellRef = useRef(ringBell);
  const toggleFocusRef = useRef(toggleFocus);
  ringBellRef.current = ringBell;
  toggleFocusRef.current = toggleFocus;

  // 切换角色或停用功能时立即清理计时器与临时运行态
  useEffect(() => {
    clearRitualTimer();
    setRitualActive(false);
    focusEndAtRef.current = null;
    focusTotalRef.current = 0;
    setFocusActive(false);
    setFocusTotalSeconds(0);
    setFocusRemainingSeconds(0);

    if (!enabled) {
      todayRecordRef.current = null;
      setTodayRecord(null);
      return;
    }
    const loaded = loadDailyTalismanRecord(petId);
    todayRecordRef.current = loaded;
    setTodayRecord(loaded);
  }, [clearRitualTimer, enabled, petId]);

  // 凝霜守望倒计时轮询（基于真实时钟截止时间，避免定时器漂移）
  useEffect(() => {
    if (!focusActive || !enabled) {
      return;
    }
    const tick = () => {
      const endAt = focusEndAtRef.current;
      if (endAt === null) {
        return;
      }
      const remainingMs = endAt - Date.now();
      if (remainingMs <= 0) {
        focusEndAtRef.current = null;
        focusTotalRef.current = 0;
        setFocusActive(false);
        setFocusTotalSeconds(0);
        setFocusRemainingSeconds(0);
        setCompletedFocusCount((prev) => prev + 1);
        onFocusCompletedRef.current?.();

        if (soundEnabledRef.current) {
          playFrostBellChime("focusComplete", {
            volumePercent: soundVolumeRef.current,
            muted: soundMutedRef.current,
          });
        }
        const record = drawAndSaveTalisman();
        startRitualWindow(4_200);
        triggerBellRitualRef.current(
          formatTalismanBubbleText(record.talisman, true),
          4_200
        );
        return;
      }
      setFocusRemainingSeconds(Math.ceil(remainingMs / 1_000));
    };

    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [drawAndSaveTalisman, enabled, focusActive, startRitualWindow]);

  const buildRuntimeSnapshot = useCallback(
    (): FrostBellRuntimeState => ({
      petId: petIdRef.current,
      ritualActive: ritualActiveRef.current,
      focusActive: focusActiveRef.current,
      focusTotalSeconds: focusTotalStateRef.current,
      focusRemainingSeconds: focusRemainingStateRef.current,
      todayRecord: todayRecordRef.current,
      completedFocusCount: completedCountRef.current,
    }),
    []
  );

  // 订阅设置窗口按钮与全局快捷键发来的指令，以及设置页主动查询
  useEffect(() => {
    let disposed = false;
    let unlistenCmd: () => void = () => {};
    let unlistenReq: () => void = () => {};

    void subscribeFrostBellCommand((action) => {
      if (disposed || !enabledRef.current) {
        return;
      }
      if (action === "ringBell") {
        ringBellRef.current();
      } else {
        toggleFocusRef.current();
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlistenCmd = stop;
      }
    });

    void subscribeFrostBellStateRequest(() => {
      if (!disposed && enabledRef.current) {
        void emitFrostBellRuntimeState(buildRuntimeSnapshot());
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
  }, [buildRuntimeSnapshot]);

  // 运行态变化时向设置窗口广播实时状态
  useEffect(() => {
    if (!enabled) {
      return;
    }
    void emitFrostBellRuntimeState({
      petId,
      ritualActive,
      focusActive,
      focusTotalSeconds,
      focusRemainingSeconds,
      todayRecord,
      completedFocusCount,
    });
  }, [
    completedFocusCount,
    enabled,
    focusActive,
    focusRemainingSeconds,
    focusTotalSeconds,
    petId,
    ritualActive,
    todayRecord,
  ]);

  useEffect(() => {
    return () => {
      clearRitualTimer();
    };
  }, [clearRitualTimer]);

  return {
    ritualActive,
    focusActive,
    focusTotalSeconds,
    focusRemainingSeconds,
    todayRecord,
    completedFocusCount,
    quietModeActive: enabled && focusActive && quietDuringFocus,
    ringBell,
    toggleFocus,
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import {
  advanceForegroundTracker,
  buildTrackKey,
  createForegroundTracker,
  isForegroundSceneReady,
  markForegroundSceneTriggered,
  MUSIC_STOP_RESET_MS,
  MUSIC_TRACK_DEBOUNCE_MS,
  pickForegroundCareLine,
  pickMusicCommentLine,
  shouldShowMusicRhythm,
  shouldTriggerMusicComment,
  type ForegroundSceneTracker,
} from "./envContext";
import type {
  ContextSettings,
  EnvContextSnapshot,
  PetFormPhase,
  PetId,
  PetState,
} from "./types";
import { getEnvContextSnapshot, subscribeEnvContextChanged } from "./windowController";

const EMPTY_ENV_SNAPSHOT: EnvContextSnapshot = {
  media: { playing: false, title: "", artist: "" },
  foregroundCategory: null,
};

const FOREGROUND_CHECK_INTERVAL_MS = 15_000;

export interface UseEnvContextOptions {
  petId: PetId;
  state: PetState;
  formPhase: PetFormPhase;
  contextSettings: ContextSettings;
  proactiveChatSeconds: number;
  bubbleDurationSeconds: number;
  gameCompatActive: boolean;
  petHidden: boolean;
  frostQuietActive: boolean;
  dragging: boolean;
  menuOpen: boolean;
  bubbleChatOpen: boolean;
  sayAmbientLine: (text: string, durationMs?: number) => void;
}

export interface UseEnvContextResult {
  snapshot: EnvContextSnapshot;
  /** 主窗口此刻是否应当展示放歌音符律动 */
  musicRhythmActive: boolean;
  /** 供主动搭话 Hook 消费当前达到停留阈值的前景场景关怀台词 */
  consumeForegroundCareLine: (petId: PetId) => string | null;
}

/**
 * 系统环境联动主窗 Hook（SMTC 放歌律动 + 前景应用情境感知）
 *
 * - 双开关关闭或全屏游戏/隐藏期主动清空状态与定时器，零额外开销；
 * - 曲目点评带 2.5s 防抖与 45s 冷静期，停播超过 60s 重置记忆；
 * - 前景场景优先经 `consumeForegroundCareLine` 嵌入闲置搭话周期，若用户未开启闲置搭话，
 *   则在达到停留阈值时由内部低频心跳轻声触发一次场景关怀（不打扰正在操作期）。
 */
export function useEnvContext(options: UseEnvContextOptions): UseEnvContextResult {
  const {
    petId,
    state,
    formPhase,
    contextSettings,
    proactiveChatSeconds,
    bubbleDurationSeconds,
    gameCompatActive,
    petHidden,
    frostQuietActive,
    dragging,
    menuOpen,
    bubbleChatOpen,
    sayAmbientLine,
  } = options;

  const [snapshot, setSnapshot] = useState<EnvContextSnapshot>(EMPTY_ENV_SNAPSHOT);

  const anyEnabled =
    contextSettings.musicRhythmEnabled || contextSettings.foregroundAwarenessEnabled;
  const dndActive = gameCompatActive || petHidden || frostQuietActive || dragging || menuOpen || bubbleChatOpen;

  const petIdRef = useRef(petId);
  petIdRef.current = petId;
  const contextSettingsRef = useRef(contextSettings);
  contextSettingsRef.current = contextSettings;
  const dndActiveRef = useRef(dndActive);
  dndActiveRef.current = dndActive;
  const bubbleDurationRef = useRef(bubbleDurationSeconds);
  bubbleDurationRef.current = bubbleDurationSeconds;
  const sayAmbientLineRef = useRef(sayAmbientLine);
  sayAmbientLineRef.current = sayAmbientLine;

  const lastCommentAtRef = useRef<number>(0);
  const lastCommentedTrackKeyRef = useRef<string>("");
  const lastMusicLineRef = useRef<string | null>(null);
  const lastStoppedAtRef = useRef<number | null>(null);

  const foregroundTrackerRef = useRef<ForegroundSceneTracker>(createForegroundTracker());
  const lastCareLineRef = useRef<string | null>(null);

  // 订阅后端推送并在任一开关开启时首次拉取快照
  useEffect(() => {
    if (!anyEnabled) {
      setSnapshot(EMPTY_ENV_SNAPSHOT);
      lastCommentedTrackKeyRef.current = "";
      lastStoppedAtRef.current = null;
      foregroundTrackerRef.current = createForegroundTracker();
      return;
    }

    let disposed = false;
    let unlisten: () => void = () => {};

    void getEnvContextSnapshot()
      .then((initial) => {
        if (!disposed) {
          setSnapshot(initial);
        }
      })
      .catch(() => {
        // 首次快照读取失败时等待后续轮询事件推送
      });

    void subscribeEnvContextChanged((nextSnapshot) => {
      if (!disposed) {
        setSnapshot(nextSnapshot);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    });

    return () => {
      disposed = true;
      unlisten();
    };
  }, [anyEnabled]);

  // 开关关闭各自独立分支时及时复位内部追踪记忆
  useEffect(() => {
    if (!contextSettings.musicRhythmEnabled) {
      lastCommentedTrackKeyRef.current = "";
      lastStoppedAtRef.current = null;
    }
  }, [contextSettings.musicRhythmEnabled]);

  useEffect(() => {
    if (!contextSettings.foregroundAwarenessEnabled) {
      foregroundTrackerRef.current = createForegroundTracker();
    }
  }, [contextSettings.foregroundAwarenessEnabled]);

  // 曲目变化防抖点评：2.5s 稳定后再检出一次角色口吻气泡
  const trackKey = buildTrackKey(snapshot.media);
  useEffect(() => {
    if (!contextSettings.musicRhythmEnabled) {
      return;
    }
    if (!snapshot.media.playing || !trackKey) {
      if (lastStoppedAtRef.current === null && lastCommentedTrackKeyRef.current) {
        lastStoppedAtRef.current = Date.now();
      }
      return;
    }

    const now = Date.now();
    if (
      lastStoppedAtRef.current !== null &&
      now - lastStoppedAtRef.current >= MUSIC_STOP_RESET_MS
    ) {
      lastCommentedTrackKeyRef.current = "";
    }
    lastStoppedAtRef.current = null;

    if (!contextSettings.musicCommentEnabled) {
      return;
    }

    const timer = window.setTimeout(() => {
      const triggerNow = Date.now();
      if (
        !shouldTriggerMusicComment({
          musicRhythmEnabled: contextSettingsRef.current.musicRhythmEnabled,
          musicCommentEnabled: contextSettingsRef.current.musicCommentEnabled,
          playing: true,
          trackKey,
          lastCommentedTrackKey: lastCommentedTrackKeyRef.current,
          lastCommentAt: lastCommentAtRef.current,
          now: triggerNow,
          dndActive: dndActiveRef.current,
        })
      ) {
        return;
      }
      const line = pickMusicCommentLine(
        petIdRef.current,
        snapshot.media,
        lastMusicLineRef.current
      );
      if (!line) {
        return;
      }
      lastCommentedTrackKeyRef.current = trackKey;
      lastCommentAtRef.current = triggerNow;
      lastMusicLineRef.current = line;
      const durationMs = Math.min(8_000, Math.max(3_200, bubbleDurationRef.current * 1_000 + 800));
      sayAmbientLineRef.current(line, durationMs);
    }, MUSIC_TRACK_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    contextSettings.musicRhythmEnabled,
    contextSettings.musicCommentEnabled,
    snapshot.media,
    trackKey,
  ]);

  // 前景类别变化时立即推进停留计时（全屏游戏期间暂停累计）
  useEffect(() => {
    if (!contextSettings.foregroundAwarenessEnabled || gameCompatActive || petHidden) {
      return;
    }
    foregroundTrackerRef.current = advanceForegroundTracker(
      foregroundTrackerRef.current,
      snapshot.foregroundCategory,
      Date.now()
    );
  }, [
    contextSettings.foregroundAwarenessEnabled,
    gameCompatActive,
    petHidden,
    snapshot.foregroundCategory,
  ]);

  const consumeForegroundCareLine = useCallback((targetPetId: PetId): string | null => {
    const cfg = contextSettingsRef.current;
    if (!cfg.foregroundAwarenessEnabled || dndActiveRef.current) {
      return null;
    }
    const now = Date.now();
    const current = foregroundTrackerRef.current;
    if (!isForegroundSceneReady(current, cfg.foregroundThresholdMinutes, now)) {
      return null;
    }
    const category = current.activeCategory;
    if (!category) {
      return null;
    }
    const line = pickForegroundCareLine(targetPetId, category, lastCareLineRef.current);
    if (!line) {
      return null;
    }
    lastCareLineRef.current = line;
    foregroundTrackerRef.current = markForegroundSceneTriggered(current);
    return line;
  }, []);

  // 独立低频推进器：用户即使未启用常规「闲置主动搭话」，达到停留阈值时也能收到情境轻关怀
  const proactiveChatEnabled = Number.isFinite(proactiveChatSeconds) && proactiveChatSeconds > 0;
  useEffect(() => {
    if (!contextSettings.foregroundAwarenessEnabled) {
      return;
    }
    const timer = window.setInterval(() => {
      if (gameCompatActive || petHidden) {
        return;
      }
      foregroundTrackerRef.current = advanceForegroundTracker(
        foregroundTrackerRef.current,
        snapshot.foregroundCategory,
        Date.now()
      );
      if (proactiveChatEnabled) {
        return;
      }
      const line = consumeForegroundCareLine(petIdRef.current);
      if (line) {
        const durationMs = Math.min(8_000, Math.max(3_200, bubbleDurationRef.current * 1_000 + 1_000));
        sayAmbientLineRef.current(line, durationMs);
      }
    }, FOREGROUND_CHECK_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    consumeForegroundCareLine,
    contextSettings.foregroundAwarenessEnabled,
    gameCompatActive,
    petHidden,
    proactiveChatEnabled,
    snapshot.foregroundCategory,
  ]);

  const musicRhythmActive = shouldShowMusicRhythm({
    musicRhythmEnabled: contextSettings.musicRhythmEnabled,
    playing: snapshot.media.playing,
    state,
    formPhase,
    gameCompatActive,
    petHidden,
    frostFocusActive: frostQuietActive,
  });

  return {
    snapshot,
    musicRhythmActive,
    consumeForegroundCareLine,
  };
}

import type { SoundSettings } from "./types";

/** 轻量互动音效动作类型 */
export type PetSoundEffect =
  | "click"
  | "pat"
  | "angry"
  | "fly"
  | "dock"
  | "reminder"
  | "milestone"
  | "preview";

type AudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window & { webkitAudioContext?: AudioContextCtor };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

/** 根据总音量百分比计算实际合成峰值增益 */
export function computeAudioGain(volumePercent: number, basePeakGain: number): number {
  const safePercent = Number.isFinite(volumePercent)
    ? Math.min(100, Math.max(0, volumePercent))
    : 0;
  const safePeak = Number.isFinite(basePeakGain) ? Math.max(0, basePeakGain) : 0;
  return Number(((safePercent / 100) * safePeak).toFixed(6));
}

/** 判断指定音效在当前配置与游戏兼容状态下是否应当发声 */
export function shouldPlayPetSound(
  settings: SoundSettings,
  effect: PetSoundEffect,
  mutedByGameCompat = false
): boolean {
  const safeVolume = Number.isFinite(settings.volume)
    ? Math.min(100, Math.max(0, settings.volume))
    : 0;
  if (safeVolume <= 0) {
    return false;
  }
  // 试听按钮只受总音量 > 0 约束，方便开启总开关前先校准音量
  if (effect === "preview") {
    return true;
  }
  if (mutedByGameCompat || !settings.enabled) {
    return false;
  }
  if (effect === "reminder" || effect === "milestone") {
    return settings.reminderSounds;
  }
  return settings.interactionSounds;
}

interface ToneNote {
  offsetSec: number;
  freq: number;
  endFreq?: number;
  durationSec: number;
  peakGain: number;
  wave?: OscillatorType;
}

const SOUND_PRESETS: Record<PetSoundEffect, readonly ToneNote[]> = {
  click: [
    { offsetSec: 0, freq: 660, endFreq: 880, durationSec: 0.09, peakGain: 0.06, wave: "sine" },
  ],
  pat: [
    { offsetSec: 0, freq: 523.25, durationSec: 0.14, peakGain: 0.055, wave: "triangle" },
    { offsetSec: 0.09, freq: 659.25, durationSec: 0.18, peakGain: 0.055, wave: "sine" },
  ],
  angry: [
    { offsetSec: 0, freq: 392, endFreq: 311.13, durationSec: 0.12, peakGain: 0.055, wave: "triangle" },
    { offsetSec: 0.1, freq: 349.23, endFreq: 277.18, durationSec: 0.12, peakGain: 0.045, wave: "triangle" },
  ],
  fly: [
    { offsetSec: 0, freq: 587.33, endFreq: 880, durationSec: 0.18, peakGain: 0.055, wave: "sine" },
    { offsetSec: 0.1, freq: 880, endFreq: 1174.66, durationSec: 0.18, peakGain: 0.045, wave: "sine" },
  ],
  dock: [
    { offsetSec: 0, freq: 523.25, endFreq: 392, durationSec: 0.18, peakGain: 0.045, wave: "sine" },
  ],
  reminder: [
    { offsetSec: 0, freq: 783.99, durationSec: 0.18, peakGain: 0.065, wave: "sine" },
    { offsetSec: 0.14, freq: 1046.5, durationSec: 0.32, peakGain: 0.07, wave: "sine" },
  ],
  milestone: [
    { offsetSec: 0, freq: 659.25, durationSec: 0.16, peakGain: 0.065, wave: "sine" },
    { offsetSec: 0.12, freq: 783.99, durationSec: 0.18, peakGain: 0.07, wave: "sine" },
    { offsetSec: 0.25, freq: 1046.5, durationSec: 0.38, peakGain: 0.08, wave: "sine" },
  ],
  preview: [
    { offsetSec: 0, freq: 659.25, durationSec: 0.14, peakGain: 0.06, wave: "sine" },
    { offsetSec: 0.11, freq: 987.77, durationSec: 0.26, peakGain: 0.065, wave: "sine" },
  ],
};

/**
 * 播放纯 Web Audio 合成的轻量互动音效（零外部音频资源依赖）
 *
 * 音频受 `SoundSettings` 总开关、分类开关、总音量与全屏游戏静音联合控制。
 */
export function playPetSound(
  effect: PetSoundEffect,
  settings: SoundSettings,
  options?: { mutedByGameCompat?: boolean }
): boolean {
  if (!shouldPlayPetSound(settings, effect, options?.mutedByGameCompat === true)) {
    return false;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    return false;
  }
  try {
    const ctx = new Ctor();
    const now = ctx.currentTime;
    const notes = SOUND_PRESETS[effect];
    let maxEndSec = 0.2;

    for (const note of notes) {
      const scaledGain = computeAudioGain(settings.volume, note.peakGain);
      if (scaledGain <= 0) {
        continue;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const startAt = now + note.offsetSec;
      const stopAt = startAt + note.durationSec + 0.04;
      maxEndSec = Math.max(maxEndSec, note.offsetSec + note.durationSec + 0.15);

      osc.type = note.wave ?? "sine";
      osc.frequency.setValueAtTime(note.freq, startAt);
      if (note.endFreq !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(note.endFreq, startAt + note.durationSec);
      }

      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, scaledGain), startAt + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + note.durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(stopAt);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, Math.ceil(maxEndSec * 1000) + 120);
    return true;
  } catch {
    return false;
  }
}

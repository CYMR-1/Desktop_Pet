import { describe, expect, it } from "vitest";
import { computeAudioGain, shouldPlayPetSound } from "./petAudio";
import type { SoundSettings } from "./types";

const BASE_SOUND: SoundSettings = {
  enabled: true,
  volume: 45,
  interactionSounds: true,
  reminderSounds: true,
};

describe("petAudio 轻量音效策略与增益换算", () => {
  it("总开关关闭或全屏游戏时阻止普通音效，试听音在音量>0时放行", () => {
    expect(shouldPlayPetSound({ ...BASE_SOUND, enabled: false }, "click")).toBe(false);
    expect(shouldPlayPetSound({ ...BASE_SOUND, enabled: false }, "reminder")).toBe(false);
    expect(shouldPlayPetSound({ ...BASE_SOUND, enabled: false }, "preview")).toBe(true);

    // 全屏游戏期间强制静音互动与提醒，试听仍允许在设置页校准
    expect(shouldPlayPetSound(BASE_SOUND, "click", true)).toBe(false);
    expect(shouldPlayPetSound(BASE_SOUND, "milestone", true)).toBe(false);
    expect(shouldPlayPetSound(BASE_SOUND, "preview", true)).toBe(true);
  });

  it("互动音效与提醒/里程碑音按各自开关隔离控制，音量为0一律静音", () => {
    expect(shouldPlayPetSound({ ...BASE_SOUND, interactionSounds: false }, "pat")).toBe(false);
    expect(shouldPlayPetSound({ ...BASE_SOUND, interactionSounds: false }, "reminder")).toBe(true);

    expect(shouldPlayPetSound({ ...BASE_SOUND, reminderSounds: false }, "milestone")).toBe(false);
    expect(shouldPlayPetSound({ ...BASE_SOUND, reminderSounds: false }, "click")).toBe(true);

    expect(shouldPlayPetSound({ ...BASE_SOUND, volume: 0 }, "preview")).toBe(false);
    expect(shouldPlayPetSound({ ...BASE_SOUND, volume: 0 }, "click")).toBe(false);
  });

  it("computeAudioGain 安全夹紧音量百分比区间 [0, 100]", () => {
    expect(computeAudioGain(-20, 0.08)).toBe(0);
    expect(computeAudioGain(0, 0.08)).toBe(0);
    expect(computeAudioGain(50, 0.08)).toBeCloseTo(0.04, 5);
    expect(computeAudioGain(150, 0.08)).toBeCloseTo(0.08, 5);
    expect(computeAudioGain(Number.NaN, 0.08)).toBe(0);
  });
});

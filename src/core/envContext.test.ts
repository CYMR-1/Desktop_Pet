import { describe, expect, it } from "vitest";
import {
  FOREGROUND_CATEGORY_LABELS,
  FOREGROUND_GAP_RESET_MS,
  MUSIC_COMMENT_COOLDOWN_MS,
  advanceForegroundTracker,
  buildTrackKey,
  createForegroundTracker,
  isForegroundSceneReady,
  markForegroundSceneTriggered,
  pickForegroundCareLine,
  pickMusicCommentLine,
  shouldShowMusicRhythm,
  shouldTriggerMusicComment,
} from "./envContext";

describe("envContext", () => {
  it("buildTrackKey 区分未播放、纯状态播放与具名曲目", () => {
    expect(buildTrackKey({ playing: false, title: "晴天", artist: "周杰伦" })).toBe("");
    expect(buildTrackKey({ playing: true, title: "  ", artist: "" })).toBe("__playing__");
    expect(buildTrackKey({ playing: true, title: " 晴天 ", artist: " 周杰伦 " })).toBe("晴天::周杰伦");
  });

  it("shouldShowMusicRhythm 仅在启用且处于待机非过渡、非免打扰时激活", () => {
    const base = {
      musicRhythmEnabled: true,
      playing: true,
      state: "idle" as const,
      formPhase: "none" as const,
      gameCompatActive: false,
      petHidden: false,
      frostFocusActive: false,
    };

    expect(shouldShowMusicRhythm(base)).toBe(true);
    expect(shouldShowMusicRhythm({ ...base, musicRhythmEnabled: false })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, playing: false })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, state: "sleep" })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, state: "drag" })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, state: "dock" })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, state: "bell" })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, formPhase: "toPixel" })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, gameCompatActive: true })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, petHidden: true })).toBe(false);
    expect(shouldShowMusicRhythm({ ...base, frostFocusActive: true })).toBe(false);
  });

  it("shouldTriggerMusicComment 严格执行开关、冷静期、同曲目去重与免打扰", () => {
    const base = {
      musicRhythmEnabled: true,
      musicCommentEnabled: true,
      playing: true,
      trackKey: "SongA::Artist",
      lastCommentedTrackKey: "",
      lastCommentAt: 0,
      now: 100_000,
      dndActive: false,
    };

    expect(shouldTriggerMusicComment(base)).toBe(true);
    expect(shouldTriggerMusicComment({ ...base, musicCommentEnabled: false })).toBe(false);
    expect(shouldTriggerMusicComment({ ...base, dndActive: true })).toBe(false);
    expect(
      shouldTriggerMusicComment({ ...base, lastCommentedTrackKey: "SongA::Artist" })
    ).toBe(false);
    expect(
      shouldTriggerMusicComment({
        ...base,
        lastCommentedTrackKey: "Old::Artist",
        lastCommentAt: 100_000 - MUSIC_COMMENT_COOLDOWN_MS + 100,
      })
    ).toBe(false);
    expect(
      shouldTriggerMusicComment({
        ...base,
        lastCommentedTrackKey: "Old::Artist",
        lastCommentAt: 100_000 - MUSIC_COMMENT_COOLDOWN_MS,
      })
    ).toBe(true);
  });

  it("前景场景追踪器能抵御短暂空窗并按阈值和停顿重置正确触发", () => {
    let tracker = createForegroundTracker();
    tracker = advanceForegroundTracker(tracker, "coding", 10_000);
    expect(tracker.activeCategory).toBe("coding");
    expect(tracker.enteredAt).toBe(10_000);

    // Alt+Tab 短暂经过桌面或未识别弹窗（< 60s）不打断连续计时
    tracker = advanceForegroundTracker(tracker, null, 25_000);
    expect(tracker.activeCategory).toBe("coding");

    // 切回同一分类仍延续原始 enteredAt，15 分钟后达到阈值
    tracker = advanceForegroundTracker(tracker, "coding", 30_000);
    expect(isForegroundSceneReady(tracker, 15, 10_000 + 14 * 60_000)).toBe(false);
    expect(isForegroundSceneReady(tracker, 15, 10_000 + 15 * 60_000)).toBe(true);

    // 同次停留标记已提醒后不得重复触发
    tracker = markForegroundSceneTriggered(tracker);
    expect(isForegroundSceneReady(tracker, 15, 10_000 + 20 * 60_000)).toBe(false);

    // 切换到其它场景重开计时
    tracker = advanceForegroundTracker(tracker, "office", 10_000 + 21 * 60_000);
    expect(tracker.activeCategory).toBe("office");
    expect(tracker.triggeredForStay).toBe(false);

    // 离开超过 gapResetMs 后彻底重置为空
    tracker = advanceForegroundTracker(
      tracker,
      null,
      10_000 + 21 * 60_000 + FOREGROUND_GAP_RESET_MS + 1
    );
    expect(tracker.activeCategory).toBeNull();
  });

  it("四位角色均有完备的曲目点评与四类场景关怀台词且标签齐全", () => {
    expect(Object.keys(FOREGROUND_CATEGORY_LABELS)).toEqual([
      "coding",
      "office",
      "creative",
      "media",
    ]);

    for (const petId of ["hutao", "odette", "aemeath", "hiyuki"] as const) {
      const titled = pickMusicCommentLine(
        petId,
        { playing: true, title: "春雪", artist: "测试歌手" },
        null
      );
      expect(titled).toContain("《春雪》");
      expect(pickMusicCommentLine(petId, { playing: true, title: "", artist: "" }, null).length).toBeGreaterThan(4);

      for (const category of ["coding", "office", "creative", "media"] as const) {
        const line1 = pickForegroundCareLine(petId, category, null);
        const line2 = pickForegroundCareLine(petId, category, line1);
        expect(line1.length).toBeGreaterThan(4);
        expect(line2.length).toBeGreaterThan(4);
        expect(line2).not.toBe(line1);
      }
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  EDGE_DOCK_COOLDOWN_MS,
  EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX,
  IDLE_EDGE_CHECK_MAX_MS,
  IDLE_EDGE_CHECK_MIN_MS,
  getEdgeDockProbability,
  isEdgeDockCooldownElapsed,
  resolveDockInwardDirection,
  shouldTriggerEdgeDock,
  type EdgeDockTrigger,
} from "./edgeDocking";

const ALL_TRIGGERS: EdgeDockTrigger[] = [
  "walkHit",
  "dragDrop",
  "walkStop",
  "formReturn",
  "idle",
];

describe("edgeDocking", () => {
  it("导出正确的边缘停靠阈值与冷却常量", () => {
    expect(EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX).toBe(36);
    expect(EDGE_DOCK_COOLDOWN_MS).toBe(20_000);
    expect(IDLE_EDGE_CHECK_MIN_MS).toBe(12_000);
    expect(IDLE_EDGE_CHECK_MAX_MS).toBe(22_000);
    expect(IDLE_EDGE_CHECK_MIN_MS).toBeLessThan(IDLE_EDGE_CHECK_MAX_MS);
  });

  it("按行为模式与触发入口返回预期概率", () => {
    for (const trigger of ALL_TRIGGERS) {
      expect(getEdgeDockProbability("bounce", trigger)).toBe(0);
    }

    expect(getEdgeDockProbability("dock", "walkHit")).toBe(1);
    expect(getEdgeDockProbability("dock", "dragDrop")).toBe(0.75);
    expect(getEdgeDockProbability("dock", "walkStop")).toBe(0.45);
    expect(getEdgeDockProbability("dock", "formReturn")).toBe(0.45);
    expect(getEdgeDockProbability("dock", "idle")).toBe(0.45);

    expect(getEdgeDockProbability("random", "walkHit")).toBe(0.5);
    expect(getEdgeDockProbability("random", "dragDrop")).toBe(0.5);
    expect(getEdgeDockProbability("random", "walkStop")).toBe(0.3);
    expect(getEdgeDockProbability("random", "formReturn")).toBe(0.3);
    expect(getEdgeDockProbability("random", "idle")).toBe(0.3);
  });

  it("shouldTriggerEdgeDock 正确处理确定性边界与随机比较", () => {
    const neverCalledRng = vi.fn(() => 0.5);

    // 概率为 1 与 0 时不应依赖随机数结果
    expect(shouldTriggerEdgeDock("dock", "walkHit", neverCalledRng)).toBe(true);
    expect(shouldTriggerEdgeDock("bounce", "walkHit", () => 0)).toBe(false);
    expect(shouldTriggerEdgeDock("bounce", "idle", neverCalledRng)).toBe(false);
    expect(neverCalledRng).not.toHaveBeenCalled();

    // 概率区间内严格按 rng() < prob 判定
    expect(shouldTriggerEdgeDock("dock", "dragDrop", () => 0.749)).toBe(true);
    expect(shouldTriggerEdgeDock("dock", "dragDrop", () => 0.75)).toBe(false);
    expect(shouldTriggerEdgeDock("random", "walkHit", () => 0.49)).toBe(true);
    expect(shouldTriggerEdgeDock("random", "walkHit", () => 0.5)).toBe(false);
    expect(shouldTriggerEdgeDock("random", "idle", () => 0.29)).toBe(true);
    expect(shouldTriggerEdgeDock("random", "idle", () => 0.3)).toBe(false);
  });

  it("isEdgeDockCooldownElapsed 正确处理免冷却入口、正常冷却与时钟回拨", () => {
    const lastExit = 100_000;

    // 显式撞边与拖拽落位跳过冷却
    expect(isEdgeDockCooldownElapsed(lastExit, lastExit + 1, "walkHit")).toBe(true);
    expect(isEdgeDockCooldownElapsed(lastExit, lastExit - 5_000, "dragDrop")).toBe(true);

    // 未曾退出过停靠（<= 0）时允许触发
    for (const trigger of ["walkStop", "formReturn", "idle"] as const) {
      expect(isEdgeDockCooldownElapsed(0, 1_000, trigger)).toBe(true);
      expect(isEdgeDockCooldownElapsed(-100, 1_000, trigger)).toBe(true);

      // 冷却窗口内拦截，恰好到达边界放行
      expect(
        isEdgeDockCooldownElapsed(lastExit, lastExit + EDGE_DOCK_COOLDOWN_MS - 1, trigger)
      ).toBe(false);
      expect(
        isEdgeDockCooldownElapsed(lastExit, lastExit + EDGE_DOCK_COOLDOWN_MS, trigger)
      ).toBe(true);

      // 系统时钟回拨（now < lastExit）不得误判为已过冷却
      expect(isEdgeDockCooldownElapsed(lastExit, lastExit - 30_000, trigger)).toBe(false);
    }

    // 非有限时间戳防御
    expect(isEdgeDockCooldownElapsed(Number.NaN, 50_000, "idle")).toBe(true);
    expect(isEdgeDockCooldownElapsed(10_000, Number.NaN, "idle")).toBe(false);
  });

  it("resolveDockInwardDirection 将靠边侧映射为朝屏幕内的方向", () => {
    expect(resolveDockInwardDirection("left")).toBe(1);
    expect(resolveDockInwardDirection("right")).toBe(-1);
  });
});

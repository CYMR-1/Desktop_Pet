import { describe, expect, it } from "vitest";
import {
  FLIGHT_TUNING,
  pickFlightTarget,
  planFlightStep,
  type FlightBounds,
} from "./flightController";

const BOUNDS: FlightBounds = { minX: 100, minY: 100, maxX: 1700, maxY: 900 };

/** 可复现的伪随机（线性同余） */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

describe("pickFlightTarget", () => {
  it("目标点始终落在可用范围内", () => {
    const random = seededRandom(7);
    for (let index = 0; index < 200; index += 1) {
      const target = pickFlightTarget({ x: 900, y: 500 }, BOUNDS, random);
      expect(target.x).toBeGreaterThanOrEqual(BOUNDS.minX);
      expect(target.x).toBeLessThanOrEqual(BOUNDS.maxX);
      expect(target.y).toBeGreaterThanOrEqual(BOUNDS.minY);
      expect(target.y).toBeLessThanOrEqual(BOUNDS.maxY);
    }
  });

  it("优先挑出足够远的目标，避免原地打转", () => {
    const random = seededRandom(11);
    const center = { x: 900, y: 500 };
    let farEnough = 0;
    for (let index = 0; index < 100; index += 1) {
      const target = pickFlightTarget(center, BOUNDS, random);
      if (Math.hypot(target.x - center.x, target.y - center.y) >= FLIGHT_TUNING.minTargetDistance) {
        farEnough += 1;
      }
    }
    expect(farEnough).toBe(100);
  });

  it("工作区比最小目标距离还小时退回最远的候选，不返回 NaN", () => {
    const tiny: FlightBounds = { minX: 0, minY: 0, maxX: 30, maxY: 30 };
    const target = pickFlightTarget({ x: 15, y: 15 }, tiny, seededRandom(3));
    expect(Number.isFinite(target.x)).toBe(true);
    expect(Number.isFinite(target.y)).toBe(true);
    expect(target.x).toBeGreaterThanOrEqual(0);
    expect(target.x).toBeLessThanOrEqual(30);
  });
});

describe("planFlightStep", () => {
  it("没有目标时先选点，并朝目标加速", () => {
    const plan = planFlightStep({
      center: { x: 200, y: 200 },
      target: null,
      velocity: { x: 0, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
      random: seededRandom(5),
    });
    expect(plan.target).not.toBeNull();
    // 第一帧就应当产生位移，且速度不超过加速度上限
    expect(Math.hypot(plan.step.x, plan.step.y)).toBeGreaterThan(0);
    const speed = Math.hypot(plan.velocity.x, plan.velocity.y);
    expect(speed).toBeLessThanOrEqual(FLIGHT_TUNING.accel / 25 + 0.001);
    expect(speed).toBeLessThanOrEqual(FLIGHT_TUNING.maxSpeed + 0.001);
  });

  it("远距离巡航时速度收敛到上限，接近目标时减速", () => {
    const far = planFlightStep({
      center: { x: 200, y: 500 },
      target: { x: 1600, y: 500 },
      velocity: { x: FLIGHT_TUNING.maxSpeed, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
    });
    expect(Math.hypot(far.velocity.x, far.velocity.y)).toBeCloseTo(FLIGHT_TUNING.maxSpeed, 5);

    const near = planFlightStep({
      center: { x: 1575, y: 500 },
      target: { x: 1600, y: 500 },
      velocity: { x: FLIGHT_TUNING.maxSpeed, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
    });
    // 制动距离约 52px（v²/2a），25px 处已进入减速段：期望速度低于巡航上限
    expect(Math.abs(near.velocity.x)).toBeLessThan(FLIGHT_TUNING.maxSpeed);
    expect(near.velocity.x).toBeGreaterThan(0);
  });

  it("到达目标后改选下一点（允许继续飞，不会停住）", () => {
    const plan = planFlightStep({
      center: { x: 800, y: 500 },
      target: { x: 802, y: 500 },
      velocity: { x: 100, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
      random: seededRandom(9),
    });
    expect(plan.arrived).toBe(true);
    expect(plan.target).not.toBeNull();
    expect(plan.target.x).not.toBe(802);
  });

  it("支持垂直与斜向飞行", () => {
    const vertical = planFlightStep({
      center: { x: 900, y: 800 },
      target: { x: 900, y: 150 },
      velocity: { x: 0, y: 0 },
      bounds: BOUNDS,
      facingLeft: true,
      dtSeconds: 1 / 25,
    });
    expect(vertical.step.y).toBeLessThan(0);
    expect(Math.abs(vertical.step.x)).toBeLessThan(0.001);
    // 近乎垂直时保持上一次朝向
    expect(vertical.facingLeft).toBe(true);

    const diagonal = planFlightStep({
      center: { x: 300, y: 300 },
      target: { x: 1200, y: 850 },
      velocity: { x: 0, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
    });
    expect(diagonal.step.x).toBeGreaterThan(0);
    expect(diagonal.step.y).toBeGreaterThan(0);
    expect(diagonal.facingLeft).toBe(false);
  });

  it("水平速度明显向左时镜像，明显向右时恢复", () => {
    const left = planFlightStep({
      center: { x: 1200, y: 500 },
      target: { x: 200, y: 500 },
      velocity: { x: -FLIGHT_TUNING.maxSpeed, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
    });
    expect(left.facingLeft).toBe(true);

    const right = planFlightStep({
      center: { x: 400, y: 500 },
      target: { x: 1500, y: 500 },
      velocity: { x: 60, y: 0 },
      bounds: BOUNDS,
      facingLeft: true,
      dtSeconds: 1 / 25,
    });
    expect(right.facingLeft).toBe(false);
  });

  it("撞到工作区边界时该轴速度清零并改选目标，不会越界", () => {
    const plan = planFlightStep({
      center: { x: BOUNDS.maxX - 2, y: 500 },
      target: { x: BOUNDS.maxX + 500, y: 500 },
      velocity: { x: FLIGHT_TUNING.maxSpeed, y: 0 },
      bounds: BOUNDS,
      facingLeft: false,
      dtSeconds: 1 / 25,
    });
    expect(plan.step.x).toBeLessThanOrEqual(2.001);
    expect(plan.velocity.x).toBe(0);
    expect(plan.target.x).toBeLessThanOrEqual(BOUNDS.maxX);
  });

  it("dt 为 0 或异常值时不产生位移与 NaN", () => {
    for (const dt of [0, -1, Number.NaN, 10]) {
      const plan = planFlightStep({
        center: { x: 500, y: 500 },
        target: { x: 1500, y: 500 },
        velocity: { x: 100, y: 0 },
        bounds: BOUNDS,
        facingLeft: false,
        dtSeconds: dt,
        random: seededRandom(13),
      });
      expect(Number.isFinite(plan.step.x)).toBe(true);
      expect(Number.isFinite(plan.step.y)).toBe(true);
      expect(Number.isFinite(plan.velocity.x)).toBe(true);
      if (!(dt > 0)) {
        expect(plan.step.x).toBe(0);
      }
    }
  });
});
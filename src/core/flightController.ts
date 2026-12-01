/**
 * 像素形态自主飞行的运动规划（纯函数）
 *
 * 只负责「这一帧该往哪走、走多远、朝哪边」，不碰 DOM 也不碰窗口：
 * 真实位移由 Rust 的 `step_pet_move` 按角色轮廓夹紧工作区后执行，
 * 因此这里可以放心用理想化的加速 / 减速曲线。
 *
 * 行为约定：
 * 1. 在当前显示器工作区的「轮廓中心可用范围」内随机选点；
 * 2. 朝目标平滑加速，接近时按 `sqrt(2 * decel * 距离)` 减速；
 * 3. 到达（或两轴都撞到边界）后立刻改选下一个目标，水平、垂直与斜向都允许；
 * 4. 水平速度明显向左时镜像飞行动画，明显向右时恢复原朝向，
 *    近乎垂直时保持上一次朝向（带滞回阈值，避免在临界点抖动）。
 */

/** 飞行手感参数（逻辑像素 / 秒） */
export const FLIGHT_TUNING = {
  /** 巡航速度上限 */
  maxSpeed: 210,
  /** 加速度 */
  accel: 780,
  /** 用于计算到站减速曲线的减速度 */
  decel: 420,
  /** 到达判定半径 */
  arriveRadius: 10,
  /** 重新选点时与当前位置的最小距离，避免原地打转 */
  minTargetDistance: 140,
  /** 选点失败时的候选数量 */
  targetSamples: 6,
  /** 判定「明显向左 / 向右」的水平速度阈值（滞回，避免临界抖动） */
  facingThreshold: 15,
} as const;

export interface FlightVector {
  x: number;
  y: number;
}

/** 轮廓中心可用的取值范围（逻辑像素） */
export interface FlightBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FlightPlanInput {
  /** 当前轮廓中心（来自 Rust 的实时几何） */
  center: FlightVector;
  /** 当前目标点，null 表示还没选 */
  target: FlightVector | null;
  /** 当前速度 */
  velocity: FlightVector;
  bounds: FlightBounds;
  /** 当前是否已经镜像（朝左） */
  facingLeft: boolean;
  /** 距上一帧的时间（秒） */
  dtSeconds: number;
  random?: () => number;
}

export interface FlightPlan {
  /** 本帧要下发的位移（逻辑像素） */
  step: FlightVector;
  velocity: FlightVector;
  target: FlightVector;
  facingLeft: boolean;
  /** 本帧是否刚到达目标并改选了下一点 */
  arrived: boolean;
}

function clampValue(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function length(vector: FlightVector): number {
  return Math.hypot(vector.x, vector.y);
}

/** 在工作区可用范围内随机取一个与当前位置拉开距离的目标点 */
export function pickFlightTarget(
  center: FlightVector,
  bounds: FlightBounds,
  random: () => number = Math.random
): FlightVector {
  const minX = Math.min(bounds.minX, bounds.maxX);
  const maxX = Math.max(bounds.minX, bounds.maxX);
  const minY = Math.min(bounds.minY, bounds.maxY);
  const maxY = Math.max(bounds.minY, bounds.maxY);
  const sample = (): FlightVector => ({
    x: minX + random() * (maxX - minX),
    y: minY + random() * (maxY - minY),
  });

  let farthest = sample();
  let farthestDistance = length({ x: farthest.x - center.x, y: farthest.y - center.y });
  for (let index = 1; index < FLIGHT_TUNING.targetSamples; index += 1) {
    const candidate = sample();
    const distance = length({ x: candidate.x - center.x, y: candidate.y - center.y });
    if (distance >= FLIGHT_TUNING.minTargetDistance) {
      return candidate;
    }
    if (distance > farthestDistance) {
      farthest = candidate;
      farthestDistance = distance;
    }
  }
  // 工作区太小、怎么取都凑不够距离时，取最远的一个，至少保证真的会移动
  return farthest;
}

/** 规划一帧的飞行位移 */
export function planFlightStep(input: FlightPlanInput): FlightPlan {
  const { bounds, facingLeft: previousFacing, dtSeconds } = input;
  const random = input.random ?? Math.random;
  // 帧间隔做上下限保护：暂停恢复 / 系统休眠回来后不能一步跳出屏幕，脏值一律按 0 处理
  const safeDt = Number.isFinite(dtSeconds) ? dtSeconds : 0;
  const dt = Math.max(0, Math.min(0.25, safeDt));

  let target = input.target;
  let arrived = false;
  if (!target) {
    target = pickFlightTarget(input.center, bounds, random);
  } else if (
    length({ x: target.x - input.center.x, y: target.y - input.center.y }) <=
    FLIGHT_TUNING.arriveRadius
  ) {
    target = pickFlightTarget(input.center, bounds, random);
    arrived = true;
  }

  const toTarget = { x: target.x - input.center.x, y: target.y - input.center.y };
  const distance = length(toTarget);
  // 到站减速曲线：越近上限越低，远了就按巡航速度
  const speedCap = Math.min(
    FLIGHT_TUNING.maxSpeed,
    Math.sqrt(2 * FLIGHT_TUNING.decel * Math.max(distance, 0))
  );
  const desired =
    distance > 0.001
      ? { x: (toTarget.x / distance) * speedCap, y: (toTarget.y / distance) * speedCap }
      : { x: 0, y: 0 };

  // 加速度受限地逼近期望速度，避免瞬间变向的突变感
  let velocity = { x: input.velocity.x, y: input.velocity.y };
  const delta = { x: desired.x - velocity.x, y: desired.y - velocity.y };
  const deltaLength = length(delta);
  const maxDelta = FLIGHT_TUNING.accel * dt;
  if (deltaLength <= maxDelta || deltaLength === 0) {
    velocity = desired;
  } else {
    velocity = {
      x: velocity.x + (delta.x / deltaLength) * maxDelta,
      y: velocity.y + (delta.y / deltaLength) * maxDelta,
    };
  }

  // 朝向滞回：明显朝左才镜像，明显朝右才恢复，近乎垂直时保持上一次朝向
  let facingLeft = previousFacing;
  if (velocity.x <= -FLIGHT_TUNING.facingThreshold) {
    facingLeft = true;
  } else if (velocity.x >= FLIGHT_TUNING.facingThreshold) {
    facingLeft = false;
  }

  // 预测落点并按工作区截断；撞到哪一轴就把该轴速度清零并立刻改选目标
  const predicted = {
    x: input.center.x + velocity.x * dt,
    y: input.center.y + velocity.y * dt,
  };
  const clamped = {
    x: clampValue(predicted.x, bounds.minX, bounds.maxX),
    y: clampValue(predicted.y, bounds.minY, bounds.maxY),
  };
  const step = { x: clamped.x - input.center.x, y: clamped.y - input.center.y };
  const hitX = Math.abs(step.x - velocity.x * dt) > 0.001;
  const hitY = Math.abs(step.y - velocity.y * dt) > 0.001;
  if (hitX) {
    velocity = { x: 0, y: velocity.y };
  }
  if (hitY) {
    velocity = { x: velocity.x, y: 0 };
  }
  if (hitX || hitY) {
    target = pickFlightTarget(clamped, bounds, random);
  }

  return { step, velocity, target, facingLeft, arrived };
}
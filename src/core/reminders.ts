import type { PetId, ReminderKind } from "./types";

/** 延后提醒默认时长（5 分钟） */
export const REMINDER_SNOOZE_MS = 5 * 60 * 1000;

/** 提醒免打扰场景输入参数 */
export interface ReminderDeferInput {
  gameCompatActive: boolean;
  bubbleChatOpen: boolean;
  frostQuietActive: boolean;
  dragging: boolean;
  hidden: boolean;
}

/**
 * 判断给定本地小时是否落在静音时段内
 *
 * 正确处理跨越午夜的区间（例如 `23:00 → 08:00`）。起止相同视为区间为空（不静音）。
 */
export function isWithinQuietHours(
  hour: number,
  enabled: boolean,
  startHour: number,
  endHour: number
): boolean {
  if (!enabled || !Number.isFinite(hour)) {
    return false;
  }
  const h = Math.min(23, Math.max(0, Math.floor(hour)));
  const start = Math.min(23, Math.max(0, Math.floor(startHour)));
  const end = Math.min(23, Math.max(0, Math.floor(endHour)));
  if (start === end) {
    return false;
  }
  if (start < end) {
    return h >= start && h < end;
  }
  return h >= start || h < end;
}

/**
 * 判断当前是否处于应当静默顺延提醒的场景
 *
 * 全屏游戏、气泡聊天展开、绯雪凝霜守望静心勿扰、拖拽窗口或宠物隐藏时一律顺延，绝不抢焦打断。
 */
export function shouldDeferReminder(input: ReminderDeferInput): boolean {
  return Boolean(
    input.gameCompatActive ||
      input.bubbleChatOpen ||
      input.frostQuietActive ||
      input.dragging ||
      input.hidden
  );
}

/** 计算距离下一个本地整点（`MM:00`）的毫秒数 */
export function computeNextHourlyChimeDelayMs(nowMs: number = Date.now()): number {
  const next = new Date(nowMs);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  return Math.max(1_000, next.getTime() - nowMs);
}

/** 将倒计时剩余秒数格式化为底部胶囊显示字符串 */
export function formatCountdownCapsule(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(remainingSeconds) ? remainingSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** 生成提醒标题 */
export function getReminderTitle(kind: ReminderKind, note?: string): string {
  switch (kind) {
    case "water":
      return "喝水提醒";
    case "eyeRest":
      return "护眼远眺提醒";
    case "hourly":
      return "整点报时";
    case "countdown": {
      const trimmed = note?.trim() ?? "";
      return trimmed ? `倒计时 · ${trimmed}` : "桌面倒计时";
    }
  }
}

/** 按当前角色口吻生成日常提醒台词 */
export function getReminderBubbleLine(
  petId: PetId,
  kind: ReminderKind,
  options?: { hour?: number; note?: string; durationMinutes?: number }
): string {
  const hour = Math.min(23, Math.max(0, Math.floor(options?.hour ?? new Date().getHours())));
  const hourLabel = `${String(hour).padStart(2, "0")}:00`;
  const note = options?.note?.trim() ?? "";
  const durationMinutes = options?.durationMinutes;

  if (petId === "hutao") {
    switch (kind) {
      case "water":
        return "太阳晒着嘴皮干啦～快喝口温水润润喉，不然本堂主要给你念打油诗催水咯！";
      case "eyeRest":
        return "盯着屏幕这么久，眼睛都要变成蚊香圈啦！快朝窗外远眺几十秒歇歇神～";
      case "hourly":
        return `铛铛铛～现在是 ${hourLabel} 整！往生堂准点报时完毕，忙完别忘活动下筋骨哟！`;
      case "countdown":
        return note
          ? `叮铃铃～「${note}」的倒计时到点啦，快去办正事吧～`
          : `叮铃铃～${durationMinutes ?? ""}分钟倒计时完成啦！起来伸个懒腰再接着冲～`.trim();
    }
  }

  if (petId === "odette") {
    switch (kind) {
      case "water":
        return "该补水了。脱水会很快影响专注力，现在喝半杯温水再继续。";
      case "eyeRest":
        return "视觉疲劳已经累积到临界值。移开视线，望向远处让焦距放松片刻。";
      case "hourly":
        return `此刻是 ${hourLabel} 整。校对一下手头的节奏，别让效率被无意义的疲惫拖慢。`;
      case "countdown":
        return note
          ? `既定节点已到：「${note}」。收拢手头动作，按计划执行下一步。`
          : "倒计时已结束。花几秒钟呼吸调整好状态，然后再决定下一轮安排。";
    }
  }

  if (petId === "aemeath") {
    switch (kind) {
      case "water":
        return "呐，漂泊者！喝水时间到咯——快咕咚咕咚补满体力条再继续冒险吧♪";
      case "eyeRest":
        return "盯屏时间超标警告～！快眨眨眼看看远处绿色植物，让视界帧率回满吧！";
      case "hourly":
        return `飞行雪绒准点播报～现在已经 ${hourLabel} 啦！忙碌的同时也别忘了一起哼会儿歌哦～`;
      case "countdown":
        return note
          ? `滴——「${note}」时间到啦！星辉巡航顺利抵达目标节点～`
          : "滴——你的小爱倒计时圆满结束啦！要再来一轮，还是歇会儿呢？";
    }
  }

  if (petId === "hiyuki") {
    switch (kind) {
      case "water":
        return "风凉茶冷，该起身喝口温热的饮品了。……照顾好自己，我才安心。";
      case "eyeRest":
        return "屏幕的冷光看太久会伤神。暂且合眼数秒，或望向远处的天色吧。";
      case "hourly":
        return `右腕的铃替你记下了时辰——此刻已是 ${hourLabel}。不必急躁，一步一步稳稳走就好。`;
      case "countdown":
        return note
          ? `铃音轻轻落定了，「${note}」的时间已经到了。……请收好这一刻的提醒。`
          : "倒计时已悄然落尽。……喝口热汤、活络一下肩颈再启程吧。";
    }
  }

  switch (kind) {
    case "water":
      return "喝水时间到啦，记得补充一杯温水哦。";
    case "eyeRest":
      return "连续用眼有一会儿了，抬头看看远处放松一下眼睛吧。";
    case "hourly":
      return `现在是 ${hourLabel} 整，注意劳逸结合哦。`;
    case "countdown":
      return note ? `倒计时「${note}」到点啦！` : "桌面倒计时时间到啦！";
  }
}

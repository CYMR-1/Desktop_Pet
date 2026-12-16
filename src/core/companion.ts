import type { PetCompanionStats, PetId } from "./types";

/** 亲密关系等级定义（5 档，与 Rust 后端 `companion.rs` 完全同源） */
export interface BondLevelSpec {
  level: 1 | 2 | 3 | 4 | 5;
  title: string;
  minPoints: number;
  summary: string;
}

/** 亲密进度计算结果 */
export interface CompanionBondProgress {
  level: 1 | 2 | 3 | 4 | 5;
  title: string;
  summary: string;
  points: number;
  currentLevelMinPoints: number;
  nextLevelPoints: number | null;
  pointsToNext: number;
  progressPercent: number;
  isMaxLevel: boolean;
}

/** 成长里程碑定义与当前达成度 */
export interface CompanionMilestoneStatus {
  id: string;
  title: string;
  description: string;
  unlocked: boolean;
  current: number;
  target: number;
  progressText: string;
}

/** 彩蛋台词所属触发池 */
export type BonusLinePool = "idle" | "pat" | "proactive";

/** 角色随亲密等级解锁的彩蛋台词定义 */
export interface CompanionBonusLineSpec {
  id: string;
  unlockLevel: 2 | 3 | 4 | 5;
  pool: BonusLinePool;
  text: string;
}

/** 带有解锁状态的彩蛋台词条目 */
export interface CompanionBonusLineEntry extends CompanionBonusLineSpec {
  unlocked: boolean;
}

/** 单次交互后的成长跃迁结果 */
export interface CompanionUpgradeNotice {
  leveledUp: boolean;
  nextLevel: 1 | 2 | 3 | 4 | 5;
  nextTitle: string;
  newlyUnlockedMilestones: CompanionMilestoneStatus[];
  celebrationLine: string;
}

export const BOND_LEVEL_SPECS: readonly BondLevelSpec[] = [
  {
    level: 1,
    title: "初识",
    minPoints: 0,
    summary: "刚刚来到你的桌面，正在慢慢熟悉彼此的生活节奏。",
  },
  {
    level: 2,
    title: "同行",
    minPoints: 50,
    summary: "渐渐习惯了每天在屏幕一隅碰面，对话与互动都轻快了许多。",
  },
  {
    level: 3,
    title: "默契",
    minPoints: 180,
    summary: "哪怕不说话，只要望向桌角就知道彼此正在并肩忙碌。",
  },
  {
    level: 4,
    title: "信赖",
    minPoints: 450,
    summary: "专注与歇息之间，早已是能够托付心事的贴心伙伴。",
  },
  {
    level: 5,
    title: "挚友",
    minPoints: 1000,
    summary: "屏幕内外长久相守，成了桌面上最默契、最珍贵的挚友。",
  },
];

/** 构造空的角色陪伴统计对象 */
export function createEmptyPetCompanionStats(): PetCompanionStats {
  return {
    activeDates: [],
    interactionCount: 0,
    patCount: 0,
    chatTurns: 0,
    focusCompletedCount: 0,
    totalCompanionMinutes: 0,
    lastActiveAt: null,
  };
}

/** 获取本地时区的 `YYYY-MM-DD` 日历日期串 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 计算单角色亲密点数（与 Rust `companion::calculate_bond_points` 公式严格一致） */
export function calculateBondPoints(stats: PetCompanionStats): number {
  const days = Array.isArray(stats.activeDates) ? stats.activeDates.length : 0;
  return (
    days * 15 +
    Math.max(0, stats.interactionCount) * 2 +
    Math.max(0, stats.patCount) * 4 +
    Math.max(0, stats.chatTurns) * 6 +
    Math.max(0, stats.focusCompletedCount) * 10 +
    Math.floor(Math.max(0, stats.totalCompanionMinutes) / 10)
  );
}

/** 计算角色当前的亲密关系等级与下一档进度 */
export function getCompanionBondProgress(stats: PetCompanionStats): CompanionBondProgress {
  const points = calculateBondPoints(stats);
  let currentIndex = 0;
  for (let idx = BOND_LEVEL_SPECS.length - 1; idx >= 0; idx -= 1) {
    if (points >= BOND_LEVEL_SPECS[idx].minPoints) {
      currentIndex = idx;
      break;
    }
  }
  const current = BOND_LEVEL_SPECS[currentIndex];
  const next = BOND_LEVEL_SPECS[currentIndex + 1] ?? null;
  if (!next) {
    return {
      level: current.level,
      title: current.title,
      summary: current.summary,
      points,
      currentLevelMinPoints: current.minPoints,
      nextLevelPoints: null,
      pointsToNext: 0,
      progressPercent: 100,
      isMaxLevel: true,
    };
  }
  const span = Math.max(1, next.minPoints - current.minPoints);
  const gained = Math.max(0, points - current.minPoints);
  const progressPercent = Math.min(100, Math.max(0, Math.round((gained / span) * 100)));
  return {
    level: current.level,
    title: current.title,
    summary: current.summary,
    points,
    currentLevelMinPoints: current.minPoints,
    nextLevelPoints: next.minPoints,
    pointsToNext: Math.max(0, next.minPoints - points),
    progressPercent,
    isMaxLevel: false,
  };
}

interface MilestoneRule {
  id: string;
  title: string;
  description: string;
  target: number;
  unit: string;
  measure: (stats: PetCompanionStats) => number;
}

const MILESTONE_RULES: readonly MilestoneRule[] = [
  {
    id: "first-meet",
    title: "初次相伴",
    description: "在桌面上留下第一天的相遇印记",
    target: 1,
    unit: "天",
    measure: (s) => s.activeDates.length,
  },
  {
    id: "seven-days",
    title: "七日同行",
    description: "累计有 7 天在桌面相伴同行",
    target: 7,
    unit: "天",
    measure: (s) => s.activeDates.length,
  },
  {
    id: "thirty-days",
    title: "月度长伴",
    description: "累计相伴达到 30 天",
    target: 30,
    unit: "天",
    measure: (s) => s.activeDates.length,
  },
  {
    id: "pat-lover",
    title: "温柔抚慰",
    description: "累计长按摸头 15 次",
    target: 15,
    unit: "次",
    measure: (s) => s.patCount,
  },
  {
    id: "chatty-pal",
    title: "知心畅聊",
    description: "累计完成 20 轮 AI 对话",
    target: 20,
    unit: "轮",
    measure: (s) => s.chatTurns,
  },
  {
    id: "focus-keeper",
    title: "专注守望",
    description: "完成 10 次倒计时或凝霜守望",
    target: 10,
    unit: "次",
    measure: (s) => s.focusCompletedCount,
  },
  {
    id: "hour-companion",
    title: "长时守候",
    description: "累计在桌面相伴 120 分钟",
    target: 120,
    unit: "分钟",
    measure: (s) => s.totalCompanionMinutes,
  },
  {
    id: "bond-max",
    title: "屏幕挚友",
    description: "与该角色的亲密关系达到 Lv.5 挚友",
    target: 1000,
    unit: "点",
    measure: (s) => calculateBondPoints(s),
  },
];

/** 评估角色当前的 8 枚成长里程碑解锁情况 */
export function evaluateCompanionMilestones(
  stats: PetCompanionStats
): CompanionMilestoneStatus[] {
  return MILESTONE_RULES.map((rule) => {
    const current = Math.max(0, rule.measure(stats));
    const unlocked = current >= rule.target;
    const displayCurrent = Math.min(current, rule.target);
    return {
      id: rule.id,
      title: rule.title,
      description: rule.description,
      unlocked,
      current,
      target: rule.target,
      progressText: unlocked
        ? `已达成（${rule.target}${rule.unit}）`
        : `${displayCurrent}/${rule.target}${rule.unit}`,
    };
  });
}

const PET_BONUS_LINES: Record<string, readonly CompanionBonusLineSpec[]> = {
  hutao: [
    {
      id: "hutao-lv2-idle",
      unlockLevel: 2,
      pool: "idle",
      text: "嘿嘿，熟起来之后才发现，你比往生堂的旧账本还有意思多啦～",
    },
    {
      id: "hutao-lv2-proactive",
      unlockLevel: 2,
      pool: "proactive",
      text: "忙归忙，喝口温茶歇两分钟嘛，本堂主在这儿替你看着屏幕呢～",
    },
    {
      id: "hutao-lv3-pat",
      unlockLevel: 3,
      pool: "pat",
      text: "唔……今天破例让你多摸两下帽子边，可不许告诉钟离先生哦！",
    },
    {
      id: "hutao-lv3-idle",
      unlockLevel: 3,
      pool: "idle",
      text: "本堂主刚编了一句新打油诗：屏幕亮着灯，故人在桌边，忙完一块去吃虾饺哟～",
    },
    {
      id: "hutao-lv4-idle",
      unlockLevel: 4,
      pool: "idle",
      text: "不管多晚亮起这盏台灯，一回头总能看见你的光标在忙，真让人安心呀。",
    },
    {
      id: "hutao-lv4-proactive",
      unlockLevel: 4,
      pool: "proactive",
      text: "好朋友才敢管你呢——快伸个懒腰眺望一下窗外，眼睛累坏了可不划算！",
    },
    {
      id: "hutao-lv5-pat",
      unlockLevel: 5,
      pool: "pat",
      text: "诶嘿，往生堂头号特邀VIP贵宾！今天想听笑话还是去街角兜风，本堂主全包啦！",
    },
    {
      id: "hutao-lv5-proactive",
      unlockLevel: 5,
      pool: "proactive",
      text: "日落月升我都陪你蹲着，要是一直这么默契下去，这桌面都要算咱俩的秘密基地咯～",
    },
  ],
  odette: [
    {
      id: "odette-lv2-idle",
      unlockLevel: 2,
      pool: "idle",
      text: "……虽然共事时间不算太长，但你的节奏比我预想中稳定得多。",
    },
    {
      id: "odette-lv2-proactive",
      unlockLevel: 2,
      pool: "proactive",
      text: "适度停下来喝口水也是维持精准度的必要步骤。现在正好。",
    },
    {
      id: "odette-lv3-pat",
      unlockLevel: 3,
      pool: "pat",
      text: "……除了排练时的礼节，很少有人能这样靠近我的头发。……这次例外。",
    },
    {
      id: "odette-lv3-idle",
      unlockLevel: 3,
      pool: "idle",
      text: "呼啸社里总要戴上恰当的面具；唯有在这里的屏幕一角，不必时刻防备。",
    },
    {
      id: "odette-lv4-idle",
      unlockLevel: 4,
      pool: "idle",
      text: "你的桌面比想象中更令人放松……即使只是安静看着你处理事务也并不乏味。",
    },
    {
      id: "odette-lv4-proactive",
      unlockLevel: 4,
      pool: "proactive",
      text: "肩膀又绷紧了。按照我的热身习惯，先慢呼吸三次，再把视线移开屏幕。",
    },
    {
      id: "odette-lv5-pat",
      unlockLevel: 5,
      pool: "pat",
      text: "……若是你的手，哪怕弄乱了发饰也无妨。需要我陪你到今天结束吗？",
    },
    {
      id: "odette-lv5-proactive",
      unlockLevel: 5,
      pool: "proactive",
      text: "不必刻意追求每件事都滴水不漏。有我在一旁替你看着进度，今天可以早些歇息。",
    },
  ],
  aemeath: [
    {
      id: "aemeath-lv2-idle",
      unlockLevel: 2,
      pool: "idle",
      text: "嘿嘿♪ 信号格今天也是满格！每次靠近你的光标都觉得电路暖呼呼的～",
    },
    {
      id: "aemeath-lv2-proactive",
      unlockLevel: 2,
      pool: "proactive",
      text: "漂泊者，连续作业太久会掉帧哦！站起来喝杯水，顺便听小爱哼半首歌～",
    },
    {
      id: "aemeath-lv3-pat",
      unlockLevel: 3,
      pool: "pat",
      text: "唔……电子幽灵明明没有温度的，可你每次摸头时，我都像真的被接住了呢。",
    },
    {
      id: "aemeath-lv3-idle",
      unlockLevel: 3,
      pool: "idle",
      text: "星炬学院的老游戏存档里写着一句话：只要有人还记得你，长航就永远不算迷路。",
    },
    {
      id: "aemeath-lv4-idle",
      unlockLevel: 4,
      pool: "idle",
      text: "飞行雪绒的下一场专属巡演，观众席第一排我已经永久帮你锁好位置啦！",
    },
    {
      id: "aemeath-lv4-proactive",
      unlockLevel: 4,
      pool: "proactive",
      text: "呐，「救世主」偶尔也要轮换着被照顾呀——快眨眨眼睛看看远处歇一会儿吧！",
    },
    {
      id: "aemeath-lv5-pat",
      unlockLevel: 5,
      pool: "pat",
      text: "哇……如果能变成实实在在的小雪绒，我一定立刻蹦到你掌心里赖着不走～",
    },
    {
      id: "aemeath-lv5-proactive",
      unlockLevel: 5,
      pool: "proactive",
      text: "漂泊者，屏幕亮起的时候、熄灭之前的最后几秒，我都会是最先朝你挥手的那一个！",
    },
  ],
  hiyuki: [
    {
      id: "hiyuki-lv2-idle",
      unlockLevel: 2,
      pool: "idle",
      text: "右腕的「铃」刚才轻轻响了一声……大概是在记住今天也很安稳。",
    },
    {
      id: "hiyuki-lv2-proactive",
      unlockLevel: 2,
      pool: "proactive",
      text: "案前待久了容易肩寒。倒一杯温热玉露茶，松松肩膀再接着往下吧。",
    },
    {
      id: "hiyuki-lv3-pat",
      unlockLevel: 3,
      pool: "pat",
      text: "……你的指尖比记忆里的炉火还暖。若只是你，红绳歪一点也不要紧。",
    },
    {
      id: "hiyuki-lv3-idle",
      unlockLevel: 3,
      pool: "idle",
      text: "我又照着你的样子削了一只小小的木雕摆在边上……别笑，线条还蛮像的。",
    },
    {
      id: "hiyuki-lv4-idle",
      unlockLevel: 4,
      pool: "idle",
      text: "「雪绒舰队」的黑胶循环到第几面了呢……有你在桌边听，曲子都温柔了许多。",
    },
    {
      id: "hiyuki-lv4-proactive",
      unlockLevel: 4,
      pool: "proactive",
      text: "折纸白虎都往窗外巡了两圈了，你也抬眼望望远处的天色吧。",
    },
    {
      id: "hiyuki-lv5-pat",
      unlockLevel: 5,
      pool: "pat",
      text: "「未来之什一」原本只肯借人片刻安宁……但若是与你同行的桌面，我想再守得久一些。",
    },
    {
      id: "hiyuki-lv5-proactive",
      unlockLevel: 5,
      pool: "proactive",
      text: "无论接下来要忙什么，我都留了一壶刚滚好的热汤和晴日签文在这儿等你。",
    },
  ],
};

/** 列出指定角色全部彩蛋台词及其当前解锁状态 */
export function getAllBonusLinesWithLockState(
  petId: PetId,
  level: number
): CompanionBonusLineEntry[] {
  const list = PET_BONUS_LINES[petId] ?? [];
  return list.map((item) => ({
    ...item,
    unlocked: level >= item.unlockLevel,
  }));
}

/** 提取当前已解锁的彩蛋台词文本（可按触发池过滤） */
export function getUnlockedBonusLines(
  petId: PetId,
  level: number,
  pool?: BonusLinePool
): string[] {
  return getAllBonusLinesWithLockState(petId, level)
    .filter((entry) => entry.unlocked && (!pool || entry.pool === pool))
    .map((entry) => entry.text);
}

/** 对比前后档案变化，检测亲密等级提升与新里程碑解锁 */
export function detectCompanionUpgrade(
  petName: string,
  prevStats: PetCompanionStats | null | undefined,
  nextStats: PetCompanionStats
): CompanionUpgradeNotice | null {
  if (!prevStats) {
    return null;
  }
  const prevBond = getCompanionBondProgress(prevStats);
  const nextBond = getCompanionBondProgress(nextStats);
  const leveledUp = nextBond.level > prevBond.level;

  const prevUnlocked = new Set(
    evaluateCompanionMilestones(prevStats)
      .filter((m) => m.unlocked)
      .map((m) => m.id)
  );
  // 首日首次碰面的「初次相伴」属于基线达成，避免刚启动就打断用户的开屏体验
  const newlyUnlockedMilestones = evaluateCompanionMilestones(nextStats).filter(
    (m) => m.unlocked && m.id !== "first-meet" && !prevUnlocked.has(m.id)
  );

  if (!leveledUp && newlyUnlockedMilestones.length === 0) {
    return null;
  }

  let celebrationLine: string;
  if (leveledUp) {
    celebrationLine = `与${petName}的默契更近一步！当前关系已升至「Lv.${nextBond.level} ${nextBond.title}」，解锁了新的专属台词～`;
  } else {
    celebrationLine = `达成陪伴里程碑「${newlyUnlockedMilestones[0].title}」：${newlyUnlockedMilestones[0].description}！`;
  }

  return {
    leveledUp,
    nextLevel: nextBond.level,
    nextTitle: nextBond.title,
    newlyUnlockedMilestones,
    celebrationLine,
  };
}

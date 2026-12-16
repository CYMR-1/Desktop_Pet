import type {
  FrostBellCategory,
  FrostBellDailyRecord,
  FrostBellTalisman,
  PetId,
} from "./types";

const DAILY_TALISMAN_STORAGE_PREFIX = "desktop-pet.frost-bell.daily.";

/** 绯雪专属「铃音祈福 · 未来之什一」护符签文库（4 类别共 20 签） */
export const FROST_BELL_TALISMANS: readonly FrostBellTalisman[] = [
  // 考学精进 (study)
  {
    id: "study-01",
    category: "study",
    categoryLabel: "考学精进",
    rank: "大吉",
    title: "星炬窗台祈福符",
    blessing: "昨夜替你在窗台边压好了一张绯樱护符。题目看似棘手，拆开来看其实都有迹可循。",
    hint: "先啃下最拿手的题型，手感稳住后再回来看难点。",
  },
  {
    id: "study-02",
    category: "study",
    categoryLabel: "考学精进",
    rank: "霜晴",
    title: "雪霁明心符",
    blessing: "铃音落定，杂念也随霜雪沉下去了。此刻适合把凌乱的笔记一页页理成线。",
    hint: "合上资料默背三行主干，记得比盯书一整晚更牢。",
  },
  {
    id: "study-03",
    category: "study",
    categoryLabel: "考学精进",
    rank: "中吉",
    title: "竹简凝露符",
    blessing: "积跬步本就胜过急行。不必一口气吞完整本讲义，今天吃透眼前这一章便已足够。",
    hint: "把最容易混淆的两处概念并排抄在便签角上。",
  },
  {
    id: "study-04",
    category: "study",
    categoryLabel: "考学精进",
    rank: "霜晴",
    title: "岁主借光符",
    blessing: "「未来之什一」告诉我，三天后的你会很庆幸今天没有跳过这道复盘题。",
    hint: "错题旁边写清错因，比只抄一遍正确答案有用得多。",
  },
  {
    id: "study-05",
    category: "study",
    categoryLabel: "考学精进",
    rank: "小吉",
    title: "墨砚温茶符",
    blessing: "笔尖发涩时别硬憋，喝一口温水重新审题，答案往往就藏在题干第二句里。",
    hint: "每专注四十分钟便起身眺望窗外十秒。",
  },

  // 事务安稳 (work)
  {
    id: "work-01",
    category: "work",
    categoryLabel: "事务安稳",
    rank: "大吉",
    title: "凝霜利刃符",
    blessing: "一式出鞘，讲究先断最难缠的那一节。今天手头压着的琐事，会比预想中更快收尾。",
    hint: "先花二十分钟处理最不想打开的那件正事。",
  },
  {
    id: "work-02",
    category: "work",
    categoryLabel: "事务安稳",
    rank: "霜晴",
    title: "白虎巡哨符",
    blessing: "折纸白虎替你在案头守着进度——它真的不是会飞的白猫。重要节点我都看着，只管放手去做。",
    hint: "发送重要消息前多扫一眼附件与收件人。",
  },
  {
    id: "work-03",
    category: "work",
    categoryLabel: "事务安稳",
    rank: "中吉",
    title: "红绳束卷符",
    blessing: "千头万绪最怕同时摊开。先用一根红绳把同类待办捆成一摞，按轻重依次推进。",
    hint: "桌面与标签页关掉一半，专注度会立刻回来。",
  },
  {
    id: "work-04",
    category: "work",
    categoryLabel: "事务安稳",
    rank: "霜晴",
    title: "冬夜热汤符",
    blessing: "哪怕遇上像能量凝胶一样枯燥难啃的差事，稳稳收工之后也值得吃一顿热乎饭。",
    hint: "做到阶段性收尾就顺手存个档，别等临下班再补。",
  },
  {
    id: "work-05",
    category: "work",
    categoryLabel: "事务安稳",
    rank: "小吉",
    title: "绯樱压镇符",
    blessing: "突发插曲未必是坏事。先把急件稳妥挡下，原有的节奏并不会被打乱。",
    hint: "给临时任务留十五分钟缓冲，少一点慌张。",
  },

  // 灵光乍现 (inspiration)
  {
    id: "insp-01",
    category: "inspiration",
    categoryLabel: "灵光乍现",
    rank: "大吉",
    title: "纸鸟衔风符",
    blessing: "刚折好的白纸鸟飞过窗檐时带回半缕奇思，今天不妨顺着那股直觉往下写。",
    hint: "先记下零碎点子，别急着用挑剔的眼光删改。",
  },
  {
    id: "insp-02",
    category: "inspiration",
    categoryLabel: "灵光乍现",
    rank: "霜晴",
    title: "刻刀试锋符",
    blessing: "雕琢木偶最重第一刀的干脆。方案卡壳时换个角度下笔，轮廓很快就会亮出来。",
    hint: "用最简短的一句话概括你想做的东西。",
  },
  {
    id: "insp-03",
    category: "inspiration",
    categoryLabel: "灵光乍现",
    rank: "中吉",
    title: "黑胶转韵符",
    blessing: "深夜听摇滚黑胶时会突然听出隐藏的鼓点；今天在日常细节里也能撞见新灵感。",
    hint: "换一首平时不常听的歌单作背景，脑子会醒过来。",
  },
  {
    id: "insp-04",
    category: "inspiration",
    categoryLabel: "灵光乍现",
    rank: "霜晴",
    title: "星舰余音符",
    blessing: "循环「雪绒舰队」的旋律时总觉得步调轻快了些。好点子喜欢在放松的间隙冒头。",
    hint: "把屏幕亮度调柔和些，盯着发呆一分钟试试。",
  },
  {
    id: "insp-05",
    category: "inspiration",
    categoryLabel: "灵光乍现",
    rank: "小吉",
    title: "落雪留痕符",
    blessing: "看似不相关的两个念头，拼在一起说不定刚好严丝合缝。",
    hint: "翻翻上周留下的草稿或随手记，答案或许早写过。",
  },

  // 玉露安神 (rest)
  {
    id: "rest-01",
    category: "rest",
    categoryLabel: "玉露安神",
    rank: "大吉",
    title: "芦之原玉露符",
    blessing: "刚温好一壶芦之原的玉露茶，茶汤清冽回甘。忙完这一阵，请留十分钟给自己的呼吸。",
    hint: "去接一杯温茶或白水，肩颈也顺便松开。",
  },
  {
    id: "rest-02",
    category: "rest",
    categoryLabel: "玉露安神",
    rank: "霜晴",
    title: "绯樱暖灶符",
    blessing: "风雪再冷，炉上总有一锅热气腾腾的饭菜。今天别拿凑合的一餐打发自己。",
    hint: "好好吃顿热食，胃暖了心也就安稳了。",
  },
  {
    id: "rest-03",
    category: "rest",
    categoryLabel: "玉露安神",
    rank: "中吉",
    title: "归鞘安眠符",
    blessing: "连右腕的「铃」都安静下来了。未竟之事交给明天的自己，今晚适合早早收工。",
    hint: "睡前半小时少刷消息，让眼睛歇一会儿。",
  },
  {
    id: "rest-04",
    category: "rest",
    categoryLabel: "玉露安神",
    rank: "霜晴",
    title: "檐下避雪符",
    blessing: "不必时时刻刻绷紧神经。靠在角落慢半拍喘口气，也不算偷懒。",
    hint: "闭眼深呼吸三次，再决定下一步先做什么。",
  },
  {
    id: "rest-05",
    category: "rest",
    categoryLabel: "玉露安神",
    rank: "小吉",
    title: "春信微温符",
    blessing: "《不见春》的冬日虽长，檐角的冰凌总会听见微风。把紧皱的眉头放平吧。",
    hint: "去窗边活动一下手腕和背部，晒一晒自然光。",
  },
];

/** 格式化本地日期键（YYYY-MM-DD） */
export function formatLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 规范化祈福类别（非法值安全回退 "all"） */
export function normalizeFrostBellCategory(raw: unknown): FrostBellCategory {
  if (raw === "study" || raw === "work" || raw === "inspiration" || raw === "rest") {
    return raw;
  }
  return "all";
}

/** 按侧重类别抽取一张祈福护符（尽量避开上一张签文） */
export function pickFrostBellTalisman(
  category: FrostBellCategory = "all",
  excludeId?: string | null,
  rng: () => number = Math.random
): FrostBellTalisman {
  const byCategory =
    category === "all"
      ? FROST_BELL_TALISMANS
      : FROST_BELL_TALISMANS.filter((item) => item.category === category);
  const candidates = byCategory.length > 0 ? byCategory : FROST_BELL_TALISMANS;
  const filtered =
    candidates.length > 1 && excludeId
      ? candidates.filter((item) => item.id !== excludeId)
      : candidates;
  const pool = filtered.length > 0 ? filtered : candidates;
  const rawIndex = Math.floor(rng() * pool.length);
  const index = Math.max(0, Math.min(pool.length - 1, rawIndex));
  return pool[index];
}

/** 构造桌面台词气泡展示文案 */
export function formatTalismanBubbleText(
  talisman: FrostBellTalisman,
  focusCompleted = false
): string {
  const prefix = focusCompleted
    ? "凝霜守望已完成，请收下这枚护符：\n"
    : "";
  return `${prefix}「${talisman.rank} · ${talisman.title}」\n${talisman.blessing}`;
}

/** 格式化 MM:SS 倒计时文本 */
export function formatCountdownClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function isValidTalismanObject(value: unknown): value is FrostBellTalisman {
  if (!value || typeof value !== "object") {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    typeof obj.category === "string" &&
    typeof obj.categoryLabel === "string" &&
    typeof obj.rank === "string" &&
    typeof obj.title === "string" &&
    typeof obj.blessing === "string" &&
    typeof obj.hint === "string"
  );
}

/** 从本地存储读取当日祈福护符记录（跨日或结构损坏自动视作空） */
export function loadDailyTalismanRecord(
  petId: PetId,
  now: Date = new Date()
): FrostBellDailyRecord | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(`${DAILY_TALISMAN_STORAGE_PREFIX}${petId}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const todayKey = formatLocalDateKey(now);
    if (
      parsed.dateKey !== todayKey ||
      !isValidTalismanObject(parsed.talisman) ||
      typeof parsed.drawnAt !== "number" ||
      typeof parsed.drawCount !== "number"
    ) {
      return null;
    }
    return {
      dateKey: todayKey,
      talisman: parsed.talisman,
      drawnAt: parsed.drawnAt,
      drawCount: Math.max(1, Math.floor(parsed.drawCount)),
    };
  } catch {
    return null;
  }
}

/** 持久化当日祈福护符记录 */
export function saveDailyTalismanRecord(
  petId: PetId,
  record: FrostBellDailyRecord
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      `${DAILY_TALISMAN_STORAGE_PREFIX}${petId}`,
      JSON.stringify(record)
    );
  } catch {
    // 忽略受限环境写入失败，不影响桌面气泡与状态流转
  }
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window & { webkitAudioContext?: AudioContextCtor };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * 合成清冽古雅的神铃清音（纯 Web Audio API，无外置音频依赖）
 *
 * 音色取金属泛音比（1 : 2.756 : 5.4），低增益短衰，不刺耳；
 * 传入 `volumePercent` 时以全局音效总音量为上限缩放响度，兼容全屏游戏静音。
 */
export function playFrostBellChime(
  mode: "ring" | "focusStart" | "focusComplete",
  options?: { volumePercent?: number; muted?: boolean }
): void {
  if (options?.muted) {
    return;
  }
  const volumeScale =
    options?.volumePercent === undefined
      ? 1
      : Math.min(1, Math.max(0, Number.isFinite(options.volumePercent) ? options.volumePercent / 100 : 1));
  if (volumeScale <= 0) {
    return;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    return;
  }
  try {
    const ctx = new Ctor();
    const now = ctx.currentTime;

    const strike = (startOffset: number, baseFreq: number, duration: number, peakGain: number) => {
      const scaledPeak = Math.max(0.0002, peakGain * volumeScale);
      const partials: Array<[number, number]> = [
        [1, 1.0],
        [2.756, 0.36],
        [5.404, 0.14],
      ];
      for (const [ratio, weight] of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(baseFreq * ratio, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(scaledPeak * weight, now + startOffset + 0.015);
        gain.gain.exponentialRampToValueAtTime(
          0.0001,
          now + startOffset + duration / Math.max(1, ratio * 0.55)
        );
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.05);
      }
    };

    if (mode === "ring") {
      strike(0.0, 1046.5, 1.15, 0.085); // C6
      strike(0.24, 1567.98, 1.25, 0.065); // G6
    } else if (mode === "focusStart") {
      strike(0.0, 880.0, 0.95, 0.07); // A5
      strike(0.18, 1318.51, 1.05, 0.055); // E6
    } else {
      strike(0.0, 1046.5, 0.95, 0.075); // C6
      strike(0.22, 1318.51, 0.95, 0.07); // E6
      strike(0.46, 1567.98, 1.45, 0.085); // G6
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 2_200);
  } catch {
    // 忽略音频设备受限环境下的播放异常
  }
}

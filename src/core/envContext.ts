import type {
  ForegroundCategory,
  MediaPlaybackSnapshot,
  PetFormPhase,
  PetId,
  PetState,
} from "./types";

/** 前景应用分类的中文显示名 */
export const FOREGROUND_CATEGORY_LABELS: Record<ForegroundCategory, string> = {
  coding: "编程开发",
  office: "办公文档",
  creative: "创作设计",
  media: "影音浏览",
};

/** 两次开播/切歌角色点评之间的最短冷静期（毫秒） */
export const MUSIC_COMMENT_COOLDOWN_MS = 45_000;
/** 切歌或刚开播后的防抖延时（毫秒），避免快速连切歌刷屏 */
export const MUSIC_TRACK_DEBOUNCE_MS = 2_500;
/** 停播超过该时长后重置已点评曲目记忆，重新播放同一首歌时会再次问候 */
export const MUSIC_STOP_RESET_MS = 60_000;
/** 前景场景短暂切走或系统弹窗超过该时长才清空连续停留计数（毫秒） */
export const FOREGROUND_GAP_RESET_MS = 60_000;

/** 前景场景停留状态追踪器 */
export interface ForegroundSceneTracker {
  activeCategory: ForegroundCategory | null;
  enteredAt: number;
  lastSeenAt: number;
  triggeredForStay: boolean;
}

/** 构造曲目去重键（播放中但无标题时返回 `__playing__` 以区别于未播放） */
export function buildTrackKey(media: MediaPlaybackSnapshot): string {
  if (!media.playing) {
    return "";
  }
  const title = media.title.trim();
  const artist = media.artist.trim();
  if (!title && !artist) {
    return "__playing__";
  }
  return `${title}::${artist}`;
}

/** 判断主窗口此刻是否应该叠加音乐律动与漂浮音符 */
export function shouldShowMusicRhythm(params: {
  musicRhythmEnabled: boolean;
  playing: boolean;
  state: PetState;
  formPhase: PetFormPhase;
  gameCompatActive: boolean;
  petHidden: boolean;
  frostFocusActive: boolean;
}): boolean {
  if (
    !params.musicRhythmEnabled ||
    !params.playing ||
    params.gameCompatActive ||
    params.petHidden ||
    params.frostFocusActive
  ) {
    return false;
  }
  // 仅在安静待机且未处于形态过渡期间展示音符律动，不干扰打盹、拖拽、生气、停靠与飞行姿态
  return params.state === "idle" && params.formPhase === "none";
}

/** 判断当前曲目变化是否满足触发一条角色点评气泡的条件 */
export function shouldTriggerMusicComment(params: {
  musicRhythmEnabled: boolean;
  musicCommentEnabled: boolean;
  playing: boolean;
  trackKey: string;
  lastCommentedTrackKey: string;
  lastCommentAt: number;
  now: number;
  cooldownMs?: number;
  dndActive: boolean;
}): boolean {
  if (
    !params.musicRhythmEnabled ||
    !params.musicCommentEnabled ||
    !params.playing ||
    !params.trackKey ||
    params.dndActive
  ) {
    return false;
  }
  if (params.trackKey === params.lastCommentedTrackKey) {
    return false;
  }
  const cooldownMs = params.cooldownMs ?? MUSIC_COMMENT_COOLDOWN_MS;
  if (params.lastCommentAt > 0 && params.now - params.lastCommentAt < cooldownMs) {
    return false;
  }
  return true;
}

function pickDistinctLine(candidates: readonly string[], lastLine: string | null): string {
  if (candidates.length === 0) {
    return "";
  }
  if (candidates.length === 1 || !lastLine) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  const filtered = candidates.filter((line) => line !== lastLine);
  const pool = filtered.length > 0 ? filtered : candidates;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** 按角色人设生成放歌轻点评台词 */
export function pickMusicCommentLine(
  petId: PetId,
  media: MediaPlaybackSnapshot,
  lastLine: string | null
): string {
  const title = media.title.trim();
  const artist = media.artist.trim();
  const trackLabel = title ? (artist ? `《${title}》（${artist}）` : `《${title}》`) : "";

  if (trackLabel) {
    const withTrackMap: Record<string, string[]> = {
      hutao: [
        `呀！放起${trackLabel}啦，本堂主跟着节拍写一首新打油诗～`,
        `这首${trackLabel}听着可真提神！要不要也一起晃一晃？`,
        `${trackLabel}的调子好欢快呀，今天心情一定不错吧！`,
      ],
      odette: [
        `${trackLabel}流淌在桌畔时，连风里的节拍都变得温柔了。`,
        `这曲${trackLabel}的韵律很适合静静伴舞呢。`,
        `听着${trackLabel}处理手头的事，步调似乎也从容了许多。`,
      ],
      aemeath: [
        `捕获到${trackLabel}的旋律信号！全频段共鸣上线，我来给你伴奏啦～`,
        `${trackLabel}切歌完成～这个节奏感，工作效率要拉满了吧！`,
        `戴上星屑耳机一起听${trackLabel}，这一轨我也超喜欢的！`,
      ],
      hiyuki: [
        `${trackLabel}的乐声响起时，檐下霜风都似缓了半拍。`,
        `此曲${trackLabel}颇得清雅之意，安心忙你的，我在这里候着。`,
        `伴着${trackLabel}落雪听风，今日亦是难得的闲雅时刻。`,
      ],
    };
    const candidates = withTrackMap[petId] ?? [
      `正在播放${trackLabel}，跟着轻松的节拍慢慢来吧。`,
    ];
    return pickDistinctLine(candidates, lastLine);
  }

  const genericMap: Record<string, string[]> = {
    hutao: [
      "哎呀，音乐响起来了！本堂主先踩着拍子转个圈～",
      "有好听的BGM陪着，坐着发呆也变得有意思多啦！",
      "嗯哼哼～跟着旋律晃一晃，灵感马上就来找你啦！",
    ],
    odette: [
      "乐声轻起时，桌前的空气都泛起了优雅的涟漪呢。",
      "听着喜欢的曲子放松一下肩颈吧，我会安静守在旁边。",
      "真是动人的旋律呀，让人忍不住想起月光下的圆舞曲。",
    ],
    aemeath: [
      "背景音乐启动！声浪频道同步中，一起进入专注节拍～",
      "捕捉到轻快节拍！让我用小音符陪你把进度条拉满吧！",
      "BGM 已就绪，今天的工作配乐由我来应援！",
    ],
    hiyuki: [
      "丝竹清音缓缓流转，听曲时别忘了给自己留口喘息。",
      "既响起了乐声，我便随旋律轻轻摇铃，伴你片刻安宁。",
      "曲调恰到好处，若觉得疲惫，合眼听一段也无妨。",
    ],
  };
  const candidates = genericMap[petId] ?? ["好听的旋律响起来啦，陪你一起慢慢听～"];
  return pickDistinctLine(candidates, lastLine);
}

/** 创建空的前景场景停留追踪器 */
export function createForegroundTracker(): ForegroundSceneTracker {
  return {
    activeCategory: null,
    enteredAt: 0,
    lastSeenAt: 0,
    triggeredForStay: false,
  };
}

/**
 * 按最新识别到的前景场景类别推进持续停留计时
 *
 * - 短暂切换到桌面、任务栏或未收录弹窗（`category === null` 且未超出 `gapResetMs`）
 *   不打断已累计的停留时长，防止 Alt+Tab 一瞬清空进度；
 * - 真正离开超过 `gapResetMs` 或切换到另一个已收录场景时重新计时。
 */
export function advanceForegroundTracker(
  tracker: ForegroundSceneTracker,
  category: ForegroundCategory | null,
  now: number,
  gapResetMs = FOREGROUND_GAP_RESET_MS
): ForegroundSceneTracker {
  if (!Number.isFinite(now)) {
    return tracker;
  }
  if (!category) {
    if (
      tracker.activeCategory !== null &&
      now - tracker.lastSeenAt >= Math.max(0, gapResetMs)
    ) {
      return createForegroundTracker();
    }
    return tracker;
  }

  if (tracker.activeCategory === category) {
    return {
      ...tracker,
      lastSeenAt: now,
    };
  }

  return {
    activeCategory: category,
    enteredAt: now,
    lastSeenAt: now,
    triggeredForStay: false,
  };
}

/** 判断当前停留的前景场景是否已达到一次轻关怀触发阈值 */
export function isForegroundSceneReady(
  tracker: ForegroundSceneTracker,
  thresholdMinutes: number,
  now: number
): boolean {
  if (!tracker.activeCategory || tracker.triggeredForStay || !Number.isFinite(now)) {
    return false;
  }
  const safeMinutes = Number.isFinite(thresholdMinutes)
    ? Math.min(60, Math.max(5, Math.round(thresholdMinutes)))
    : 15;
  return now - tracker.enteredAt >= safeMinutes * 60_000;
}

/** 标记本次前景场景停留已完成关怀提醒，同一轮停留不再重复刷屏 */
export function markForegroundSceneTriggered(
  tracker: ForegroundSceneTracker
): ForegroundSceneTracker {
  if (!tracker.activeCategory) {
    return tracker;
  }
  return {
    ...tracker,
    triggeredForStay: true,
  };
}

const FOREGROUND_CARE_LINES: Record<string, Record<ForegroundCategory, string[]>> = {
  hutao: {
    coding: [
      "敲了这么久代码呀？再盯屏幕本堂主可要给你开一帖「明目清心符」喽～",
      "虫子抓完没有呀！先起身伸个大懒腰，不然灵感都要睡着啦。",
      "指尖飞舞这么久，别忘了喝口水，往生堂可不收加班费哦～",
    ],
    office: [
      "写了这么多文档辛苦啦！眨眨眼睛，让本堂主看看是不是又要定稿啦？",
      "案头忙得不可开交呢，停十秒喘口气，效率说不定更快哟～",
      "字里行间跑得飞快！去倒杯温水再回来接着冲吧！",
    ],
    creative: [
      "又在琢磨什么惊天大作呢？隔远一点瞄一眼，色彩说不定更顺眼哟！",
      "灵感涌来的时候最宝贵啦～不过肩膀可别跟着一起僵硬呀。",
      "图层叠这么多层，本堂主都要看花眼啦！闭眼休息两分钟吧～",
    ],
    media: [
      "逛这么久发现什么有趣的新鲜事啦？给本堂主也讲讲呗！",
      "看片逛网页虽然惬意，坐太久还是记得活动一下脚踝哟～",
      "嘿嘿，放松时光也要注意护眼，换个坐姿更舒服！",
    ],
  },
  odette: {
    coding: [
      "在代码的世界里专注了这么久呢，也请让双眸离开屏幕歇息片刻吧。",
      "逻辑精密得像一场古典变奏曲，但再优秀的舞者也需要幕间小憩哦。",
      "坐姿一直保持得很端正呢，轻轻转动一下肩颈如何？",
    ],
    office: [
      "伏案整理文稿许久了，先饮一口清茶润润嗓子再继续吧。",
      "忙碌之中仍能保持条理真令人佩服，稍稍眺望远方舒缓一下视线吧。",
      "这一页写完之后，不妨起身走几步舒展肩背，我会在这里等你的。",
    ],
    creative: [
      "在光影与线条之间推敲许久了吧，适时歇息能让审美的直觉更敏锐呢。",
      "每一次微调都倾注了心血呢，休息片刻后再看，也许会收获新的惊喜。",
      "别让疲惫追上灵感，轻轻活动一下握笔的手腕吧。",
    ],
    media: [
      "难得能悠闲地浏览与放松呢，看累了记得望望窗外远景哦。",
      "这段影音时光看起来很惬意呀，顺手喝口水照顾好自己吧。",
      "屏幕光线柔和归柔和，隔段时间眨眨眼睛总是好的。",
    ],
  },
  aemeath: {
    coding: [
      "持续高能输出这么久啦！CPU 都要过热了，快起来接杯水散热冷却一下～",
      "编译进度条和你的专注度一样稳！不过久坐警报响起，扭扭脖子动起来！",
      "检测到连续编写模式～暂时切去远眺 20 秒，回来灵感直接超频！",
    ],
    office: [
      "文字与表格处理辛苦啦～我已经替你把加油波形调到满格了，歇一口气再战！",
      "忙着沟通和整理资料时也别忘了补水呀，保持状态才能稳稳收尾！",
      "敲键盘敲得超认真！现在给你发送 1 分钟「放松肩膀指令」～",
    ],
    creative: [
      "创作能量持续释放中！去窗边看一眼远方，把疲劳值清空再回来精修吧～",
      "作品正在一点点成型呢，先活动一下手指和腕关节，好状态留给细节！",
      "画面越来越有质感啦！喝口温水，继续保持这份炽热灵感～",
    ],
    media: [
      "刷视频看内容的时候好轻松呀，记得不要离屏幕太近、坐久了站一站～",
      "休闲充能时间！别忘记眨眼睛和补充水分哦，我在这陪你看呢。",
      "逛到喜欢的内容了嘛？休息够了咱们再切回下一段元气任务！",
    ],
  },
  hiyuki: {
    coding: [
      "案牍代码耗时耗神，既专注至此，亦当起身饮盏热茶暖暖手指。",
      "屏幕寒光久映眼眸总归伤神，暂且停笔，看一眼远处的天光或绿意罢。",
      "思绪如丝缕织成阵法，越是紧要处，越需缓步换气以保清明。",
    ],
    office: [
      "文书往来繁琐，已忙了许久，且松一松双肩再行梳理。",
      "伏案过久易生倦意，可先闭目养神十数息，我以霜铃护你片刻安静。",
      "事务再多也当劳逸有度，饮口温水，莫要熬干了精神。",
    ],
    creative: [
      "雕琢画卷乐音之时，最宜静心观照；退半步歇息片刻，意境自现。",
      "执笔运鼠许久，腕间寒气渐重，活动掌指再续妙思吧。",
      "细微之处见真章，歇歇眼睛后再归来审视，或有别样所得。",
    ],
    media: [
      "闲暇观览虽可解乏，亦忌久坐忘时，莫令肩背受凉僵硬。",
      "茶烟袅袅，看一会屏幕便合眼歇片刻，方能长久惬意。",
      "难得偷闲，记得多眨目、少低头，我就静静陪在你桌边。",
    ],
  },
};

/** 按角色与当前前景分类挑一条情境关怀台词（避免短时重复） */
export function pickForegroundCareLine(
  petId: PetId,
  category: ForegroundCategory,
  lastLine: string | null
): string {
  const byCategory = FOREGROUND_CARE_LINES[petId] ?? {
    coding: ["写代码专注这么久了，站起来活动一下、看看远处休息眼睛吧～"],
    office: ["处理文档辛苦啦，喝口水喘口气再继续吧～"],
    creative: ["创作这么久很费神呀，稍微活动一下肩颈和手腕吧～"],
    media: ["浏览放松时也要留意坐姿和护眼时间哦～"],
  };
  return pickDistinctLine(byCategory[category], lastLine);
}

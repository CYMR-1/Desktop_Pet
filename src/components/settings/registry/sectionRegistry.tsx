import type { ReactNode } from "react";
import {
  getFeatureIdFromSection,
  type PetFeatureDescriptor,
} from "../../../core/petFeatures";
import type { StudioSectionId } from "../../../core/types";
import { AboutPanel } from "../panels/AboutPanel";
import { AppearancePanel } from "../panels/AppearancePanel";
import { BehaviorPanel } from "../panels/BehaviorPanel";
import { CompanionPanel } from "../panels/CompanionPanel";
import { GeneralPanel } from "../panels/GeneralPanel";
import { LlmPanel } from "../panels/LlmPanel";
import { PetFeaturePanel } from "../panels/PetFeaturePanel";
import { PetsPanel } from "../panels/PetsPanel";
import { RemindersPanel } from "../panels/RemindersPanel";
import { ShortcutsPanel } from "../panels/ShortcutsPanel";

export interface SettingsSearchEntry {
  id: string;
  section: StudioSectionId;
  sectionLabel: string;
  settingId: string;
  focusGroup?: string;
  /** 仅当该专属功能对当前角色可见时出现在搜索结果中 */
  featureId?: string;
  label: string;
  description: string;
  keywords: string[];
}

/** 覆盖全部分区设置项的中英文同义检索索引 */
export const SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  {
    id: "pet-selection",
    section: "pets",
    sectionLabel: "角色库",
    settingId: "pet-selection",
    label: "切换桌面角色",
    description: "浏览、筛选并切换桌面陪伴角色",
    keywords: ["pet", "character", "switch", "gallery", "宠物", "角色", "切换", "标签", "隐藏角色", "收起分类", "分类", "排序", "正序", "倒序", "爱弥斯", "绯雪", "胡桃", "奥黛塔"],
  },
  {
    id: "companion-bond-context",
    section: "companion",
    sectionLabel: "陪伴档案",
    settingId: "companion-bond-context",
    label: "AI 对话融入亲密语境",
    description: "在 AI 对话请求中附带当前角色的相伴天数与亲密阶段参考",
    keywords: ["companion", "bond", "intimacy", "context", "陪伴", "亲密", "默契", "语境", "档案"],
  },
  {
    id: "companion-milestones",
    section: "companion",
    sectionLabel: "陪伴档案",
    settingId: "companion-milestones",
    label: "成长里程碑",
    description: "查看相伴天数、摸头、对话与专注等 8 项徽章进度",
    keywords: ["milestone", "badge", "achievement", "里程碑", "徽章", "成长", "天数"],
  },
  {
    id: "companion-bonus-lines",
    section: "companion",
    sectionLabel: "陪伴档案",
    settingId: "companion-bonus-lines",
    label: "专属彩蛋台词册",
    description: "随亲密等级解锁角色专属彩蛋台词",
    keywords: ["bonus", "lines", "unlock", "彩蛋", "台词", "解锁"],
  },
  {
    id: "companion-reset",
    section: "companion",
    sectionLabel: "陪伴档案",
    settingId: "companion-reset",
    label: "清空陪伴档案",
    description: "单独清空当前角色或全部角色的相伴统计数据",
    keywords: ["companion", "reset", "clear", "清空档案", "重置陪伴"],
  },
  {
    id: "feature-pixel-autoTransform",
    section: "feature:pixel-form",
    sectionLabel: "像素形态",
    settingId: "feature-pixel-form-autoTransform",
    featureId: "pixel-form",
    label: "自动切换像素形态",
    description: "待机后自动切换为像素形态并恢复人形",
    keywords: ["pixel", "transform", "auto", "像素", "变身", "形态"],
  },
  {
    id: "feature-pixel-autoFly",
    section: "feature:pixel-form",
    sectionLabel: "像素形态",
    settingId: "feature-pixel-form-autoFly",
    featureId: "pixel-form",
    label: "像素形态自动起飞",
    description: "像素形态待机一段时间后自动起飞漫游",
    keywords: ["pixel", "fly", "flight", "飞行", "起飞", "巡航"],
  },
  {
    id: "feature-pixel-manualForm",
    section: "feature:pixel-form",
    sectionLabel: "像素形态",
    settingId: "pixel-manual-form",
    featureId: "pixel-form",
    label: "手动切换形态",
    description: "在人形与像素形态之间手动切换",
    keywords: ["pixel", "manual", "form", "切换形态", "人形", "像素小人"],
  },
  {
    id: "feature-pixel-manualFlight",
    section: "feature:pixel-form",
    sectionLabel: "像素形态",
    settingId: "pixel-manual-flight",
    featureId: "pixel-form",
    label: "手动控制飞行",
    description: "在像素形态下手动起飞或降落",
    keywords: ["pixel", "fly", "land", "起飞", "降落", "飞行"],
  },
  {
    id: "feature-frost-bell-sound",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "feature-frost-bell-bellSoundEnabled",
    featureId: "frost-bell",
    label: "摇铃清音提示",
    description: "求符摇铃及凝霜守望开始/结束时奏响清脆神铃余韵",
    keywords: ["bell", "sound", "chime", "铃音", "清音", "音效", "铃"],
  },
  {
    id: "feature-frost-bell-aura",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "feature-frost-bell-frostAuraEnabled",
    featureId: "frost-bell",
    label: "凝霜绯樱光效",
    description: "摇铃祈福与凝霜守望期间在绯雪身畔飘落霜晶与绯樱花瓣",
    keywords: ["frost", "sakura", "aura", "effect", "凝霜", "绯樱", "光效"],
  },
  {
    id: "feature-frost-bell-category",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "feature-frost-bell-blessingCategory",
    featureId: "frost-bell",
    label: "祈福护符侧重",
    description: "决定「未来之什一」摇铃求符时优先抽取的祈福方向",
    keywords: ["talisman", "blessing", "fortune", "护符", "祈福", "抽签", "未来之什一"],
  },
  {
    id: "feature-frost-bell-focusMinutes",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "feature-frost-bell-focusMinutes",
    featureId: "frost-bell",
    label: "凝霜守望时长",
    description: "单轮凝霜守望专注或茶歇倒计时时长（5–90 分钟）",
    keywords: ["focus", "pomodoro", "timer", "tea", "守望", "专注", "倒计时", "茶歇"],
  },
  {
    id: "feature-frost-bell-quiet",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "feature-frost-bell-quietDuringFocus",
    featureId: "frost-bell",
    label: "守望期间静心勿扰",
    description: "开启凝霜守望期间暂停自主漫步、自动打盹与主动搭话",
    keywords: ["quiet", "dnd", "focus", "静心", "勿扰", "守望"],
  },
  {
    id: "feature-frost-bell-manualRing",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "frost-bell-manual-ring",
    featureId: "frost-bell",
    label: "摇铃求取护符",
    description: "手动摇动岁主遗物「铃」抽取今日祈福护符",
    keywords: ["bell", "talisman", "draw", "摇铃", "护符", "求符"],
  },
  {
    id: "feature-frost-bell-manualFocus",
    section: "feature:frost-bell",
    sectionLabel: "铃音祈福",
    settingId: "frost-bell-manual-focus",
    featureId: "frost-bell",
    label: "凝霜守望计时",
    description: "手动开启或结束绯雪凝霜守望专注倒计时",
    keywords: ["focus", "timer", "守望", "专注", "计时"],
  },
  {
    id: "settings-theme",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "settings-theme",
    label: "设置界面主题",
    description: "切换设置窗口为跟随系统、深色或浅色主题",
    keywords: ["theme", "dark", "light", "system", "appearance", "主题", "深色", "浅色", "跟随系统", "外观"],
  },
  {
    id: "pet-scale",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "pet-scale",
    label: "宠物大小",
    description: "按比例缩放宠物大小（20%–180%）",
    keywords: ["scale", "size", "zoom", "resize", "大小", "尺寸", "缩放", "比例"],
  },
  {
    id: "pet-opacity",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "pet-opacity",
    label: "宠物透明度",
    description: "调整宠物本体透明度（40%–100%）",
    keywords: ["opacity", "alpha", "transparent", "透明度", "半透明"],
  },
  {
    id: "pet-flip",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "pet-flip",
    label: "默认水平镜像翻转",
    description: "左右翻转待机与互动时的宠物朝向",
    keywords: ["flip", "mirror", "direction", "镜像", "翻转", "朝向"],
  },
  {
    id: "always-on-top",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "always-on-top",
    focusGroup: "window",
    label: "窗口置顶",
    description: "保持宠物窗口悬浮在其他常规窗口之上",
    keywords: ["top", "alwaysOnTop", "pin", "置顶", "最前", "悬浮"],
  },
  {
    id: "passthrough-locked",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "passthrough-locked",
    focusGroup: "window",
    label: "锁定鼠标穿透",
    description: "鼠标点击穿透宠物，可从托盘或快捷键恢复",
    keywords: ["passthrough", "click-through", "ignore", "穿透", "鼠标穿透", "忽略点击"],
  },
  {
    id: "lock-position",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "lock-position",
    focusGroup: "window",
    label: "锁定桌面位置",
    description: "禁止拖拽移动并暂停漫步，避免误拖宠物",
    keywords: ["lock", "position", "drag", "锁定位置", "禁止拖拽", "固定位置"],
  },
  {
    id: "game-compat-mode",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "game-compat-mode",
    label: "游戏兼容模式",
    description: "在无边框全屏或窗口化游戏上方保持置顶且防抢焦点",
    keywords: ["game", "fullscreen", "noactivate", "focus", "游戏", "全屏", "防抢焦点"],
  },
  {
    id: "game-compat-behavior",
    section: "appearance",
    sectionLabel: "外观与窗口",
    settingId: "game-compat-behavior",
    label: "全屏游戏触发策略",
    description: "检测到全屏游戏时选择置顶穿透、取消置顶或自动隐藏",
    keywords: ["game", "overlay", "passthrough", "hide", "全屏策略", "隐藏", "穿透"],
  },
  {
    id: "auto-walk",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "auto-walk",
    label: "桌面自主漫步",
    description: "待机时在当前桌面偶尔走动",
    keywords: ["walk", "roam", "patrol", "漫步", "散步", "走动"],
  },
  {
    id: "walk-speed",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "walk-speed",
    label: "漫步移动速度",
    description: "调节漫步移动快慢",
    keywords: ["speed", "slow", "normal", "fast", "速度", "步伐"],
  },
  {
    id: "edge-behavior",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "edge-behavior",
    label: "屏幕边缘行为",
    description: "选择反弹继续走、贴边停靠或随机触发",
    keywords: ["edge", "bounce", "dock", "random", "撞边", "贴边", "停靠", "反弹", "随机", "随机触发", "屏幕边缘"],
  },
  {
    id: "show-speech-bubble",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "show-speech-bubble",
    label: "显示互动台词气泡",
    description: "触发互动时弹出台词气泡",
    keywords: ["bubble", "speech", "quote", "气泡", "台词", "对话气泡"],
  },
  {
    id: "bubble-duration",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "bubble-duration",
    label: "台词气泡显示时长",
    description: "气泡自动隐藏前的停留时间",
    keywords: ["bubble", "duration", "timeout", "气泡时长", "停留时间"],
  },
  {
    id: "enable-angry-reaction",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "enable-angry-reaction",
    label: "连续点击触发「生气」反应",
    description: "3 秒内连点 4 次以上触发生气反应",
    keywords: ["angry", "click", "reaction", "生气", "连点", "互动"],
  },
  {
    id: "idle-sleep",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "idle-sleep",
    label: "无操作自动打盹",
    description: "超过设定时长无互动自动犯困休息",
    keywords: ["sleep", "idle", "nap", "打盹", "睡觉", "休眠"],
  },
  {
    id: "proactive-chat",
    section: "behavior",
    sectionLabel: "行为与互动",
    settingId: "proactive-chat",
    label: "空闲定时主动搭话",
    description: "超过设定分钟数未互动时轻声提醒（1–60 分钟）",
    keywords: ["proactive", "reminder", "chat", "主动搭话", "久坐提醒", "问候"],
  },
  {
    id: "sound-enabled",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "sound-enabled",
    label: "启用桌面音效",
    description: "开启纯 Web Audio 合成的轻量互动与提醒提示音",
    keywords: ["sound", "audio", "mute", "音效", "声音", "静音"],
  },
  {
    id: "sound-volume",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "sound-volume",
    label: "音效总音量与试听",
    description: "调整合成提示音音量（同时作为绯雪神铃音量上限）",
    keywords: ["volume", "sound", "test", "音量", "试听", "声音大小"],
  },
  {
    id: "sound-interaction",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "sound-interaction",
    label: "互动动作轻音",
    description: "点击、摸头、起飞与靠边停靠时播放简短轻音",
    keywords: ["sound", "click", "pat", "互动音效", "摸头音效"],
  },
  {
    id: "sound-reminder",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "sound-reminder",
    label: "提醒与里程碑提示音",
    description: "日常提醒到期与里程碑解锁时播放提示铃音",
    keywords: ["sound", "reminder", "milestone", "提醒音", "里程碑音效"],
  },
  {
    id: "reminder-countdown",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "reminder-countdown",
    label: "桌面倒计时",
    description: "快捷开启 5/15/25 分钟或自定义分钟与备注的桌面倒计时",
    keywords: ["countdown", "timer", "pomodoro", "倒计时", "计时器", "番茄"],
  },
  {
    id: "reminder-water",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "reminder-water",
    label: "喝水提醒",
    description: "定时用当前角色口吻提醒起身补水",
    keywords: ["water", "drink", "reminder", "喝水", "饮水", "提醒"],
  },
  {
    id: "reminder-eye-rest",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "reminder-eye-rest",
    label: "护眼远眺提醒",
    description: "连续看屏一段时间后提醒远眺放松双眼",
    keywords: ["eye", "rest", "vision", "护眼", "远眺", "休息眼睛"],
  },
  {
    id: "reminder-hourly",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "reminder-hourly",
    label: "整点报时",
    description: "每逢整点轻声报时（受夜间静音时段保护）",
    keywords: ["hourly", "chime", "clock", "整点", "报时"],
  },
  {
    id: "reminder-quiet-hours",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "reminder-quiet-hours",
    label: "夜间静音时段",
    description: "在指定夜间时间段自动暂停循环提醒与整点报时",
    keywords: ["quiet", "night", "dnd", "静音时段", "夜间免打扰"],
  },
  {
    id: "context-music-rhythm",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "context-music-rhythm",
    label: "播放音乐律动（SMTC）",
    description: "读取系统媒体播放状态并在待机时叠加音符律动",
    keywords: ["smtc", "music", "rhythm", "note", "音乐", "律动", "音符", "放歌"],
  },
  {
    id: "context-music-comment",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "context-music-comment",
    label: "开播与切歌曲目点评",
    description: "放歌开始或切歌稳定后发出一句角色口吻点评",
    keywords: ["music", "track", "comment", "切歌", "歌名", "曲目点评"],
  },
  {
    id: "context-foreground-awareness",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "context-foreground-awareness",
    label: "前景应用情境感知",
    description: "仅本地读取进程基名并映射场景，不读标题、不落盘、不发 AI",
    keywords: ["foreground", "app", "coding", "office", "前景", "应用", "编程", "办公"],
  },
  {
    id: "context-foreground-threshold",
    section: "reminders",
    sectionLabel: "提醒与联动",
    settingId: "context-foreground-threshold",
    label: "情境关怀触发时长",
    description: "连续停留同一场景达到设定时长后触发一句轻关怀",
    keywords: ["foreground", "threshold", "minute", "场景时长", "关怀阈值"],
  },
  {
    id: "llm-enabled",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-enabled",
    label: "启用 AI 对话",
    description: "开启独立对话窗与桌面气泡 AI 聊天",
    keywords: ["ai", "llm", "chat", "enable", "openai", "大模型", "对话"],
  },
  {
    id: "llm-base-url",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-base-url",
    label: "API Base URL",
    description: "兼容 OpenAI 协议的接口地址前缀",
    keywords: ["api", "url", "endpoint", "baseUrl", "openai", "接口地址"],
  },
  {
    id: "llm-model",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-model",
    label: "模型名称",
    description: "填写服务端提供的模型标识",
    keywords: ["model", "gpt", "deepseek", "claude", "gemini", "模型"],
  },
  {
    id: "llm-api-key",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-api-key",
    label: "API Key",
    description: "在本机 %APPDATA% 密文保存或清除接口密钥",
    keywords: ["key", "token", "secret", "apiKey", "密钥"],
  },
  {
    id: "llm-screen-view",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-screen-view",
    label: "允许宠物查看屏幕",
    description: "默认关闭；授权后按明确指令临时截屏供模型解读",
    keywords: ["screen", "capture", "vision", "multimodal", "看屏", "截图", "屏幕权限"],
  },
  {
    id: "llm-system-prompt",
    section: "llm",
    sectionLabel: "AI 与人设",
    settingId: "llm-system-prompt",
    label: "角色系统提示词",
    description: "按角色独立自定义性格、语气与回复风格",
    keywords: ["prompt", "persona", "systemPrompt", "人设", "提示词", "性格"],
  },
  {
    id: "shortcuts-enabled",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcuts-enabled",
    label: "启用全局快捷键",
    description: "在任意窗口按下组合键快速控制宠物或打开对话",
    keywords: ["shortcut", "hotkey", "global", "快捷键", "热键", "总开关"],
  },
  {
    id: "shortcut-toggleVisibility",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-toggleVisibility",
    label: "显示 / 隐藏宠物快捷键",
    description: "录制显示或隐藏桌面宠物的快捷键",
    keywords: ["shortcut", "hide", "show", "visibility", "显示隐藏", "快捷键"],
  },
  {
    id: "shortcut-togglePassthrough",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-togglePassthrough",
    label: "锁定鼠标穿透快捷键",
    description: "录制切换鼠标穿透锁定的快捷键",
    keywords: ["shortcut", "passthrough", "穿透快捷键"],
  },
  {
    id: "shortcut-toggleAlwaysOnTop",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-toggleAlwaysOnTop",
    label: "窗口置顶快捷键",
    description: "录制切换宠物窗口置顶的快捷键",
    keywords: ["shortcut", "alwaysOnTop", "置顶快捷键"],
  },
  {
    id: "shortcut-toggleAutoWalk",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-toggleAutoWalk",
    label: "桌面自主漫步快捷键",
    description: "录制开关桌面自主漫步的快捷键",
    keywords: ["shortcut", "walk", "漫步快捷键"],
  },
  {
    id: "shortcut-openChat",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-openChat",
    label: "AI 对话快捷键",
    description: "录制呼出独立 AI 对话窗口的快捷键",
    keywords: ["shortcut", "chat", "对话快捷键"],
  },
  {
    id: "shortcut-openSettings",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-openSettings",
    label: "打开设置快捷键",
    description: "录制呼出设置窗口的快捷键",
    keywords: ["shortcut", "settings", "设置快捷键"],
  },
  {
    id: "shortcut-togglePixelForm",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-togglePixelForm",
    featureId: "pixel-form",
    label: "手动切换形态快捷键",
    description: "录制切换人形与像素形态的快捷键",
    keywords: ["shortcut", "pixel", "form", "morph", "切换形态快捷键", "像素形态"],
  },
  {
    id: "shortcut-togglePixelFlight",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-togglePixelFlight",
    featureId: "pixel-form",
    label: "手动控制飞行快捷键",
    description: "录制像素形态下起飞或降落的快捷键",
    keywords: ["shortcut", "pixel", "flight", "fly", "飞行快捷键", "像素飞行"],
  },
  {
    id: "shortcut-ringFrostBell",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-ringFrostBell",
    featureId: "frost-bell",
    label: "摇铃求取护符快捷键",
    description: "录制摇动岁主遗物「铃」求取今日祈福护符的快捷键",
    keywords: ["shortcut", "bell", "talisman", "摇铃快捷键", "祈福快捷键"],
  },
  {
    id: "shortcut-toggleFrostFocus",
    section: "shortcuts",
    sectionLabel: "快捷键",
    settingId: "shortcut-toggleFrostFocus",
    featureId: "frost-bell",
    label: "开关凝霜守望快捷键",
    description: "录制开启或结束凝霜守望倒计时的快捷键",
    keywords: ["shortcut", "focus", "timer", "守望快捷键", "专注快捷键"],
  },
  {
    id: "auto-start",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "auto-start",
    label: "开机自动启动",
    description: "登录 Windows 时自动运行 Desktop Pet",
    keywords: ["autostart", "startup", "boot", "开机启动", "自启"],
  },
  {
    id: "start-minimized",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "start-minimized",
    label: "启动时隐藏到系统托盘",
    description: "启动后默认隐藏至系统托盘",
    keywords: ["tray", "minimized", "silent", "托盘", "静默启动"],
  },
  {
    id: "remember-position",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "remember-position",
    label: "记住上次桌面位置",
    description: "下次启动时恢复上次桌面位置",
    keywords: ["remember", "position", "memory", "位置记忆", "坐标"],
  },
  {
    id: "quick-window-actions",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "quick-window-actions",
    label: "快捷控制（显示/隐藏、重置到右下角）",
    description: "快速显示/隐藏宠物或重置回右下角",
    keywords: ["hide", "show", "reset position", "右下角", "归位"],
  },
  {
    id: "config-path",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "config-path",
    focusGroup: "maintenance",
    label: "本机配置文件路径",
    description: "复制或打开 settings.json 与 chat_history/ 所在目录",
    keywords: ["config", "path", "appdata", "folder", "配置路径", "打开目录"],
  },
  {
    id: "reset-all-settings",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "reset-all-settings",
    label: "恢复默认设置",
    description: "将所有设置还原为默认值",
    keywords: ["reset", "restore", "defaults", "恢复默认", "重置"],
  },
  {
    id: "exit-app",
    section: "general",
    sectionLabel: "通用与维护",
    settingId: "exit-app",
    label: "退出程序",
    description: "关闭全部窗口并完全退出 Desktop Pet",
    keywords: ["exit", "quit", "close", "退出程序", "关闭应用"],
  },
  {
    id: "app-info",
    section: "about",
    sectionLabel: "关于",
    settingId: "app-info",
    label: "应用名称与当前版本",
    description: "查看 Desktop Pet 当前版本与应用信息",
    keywords: ["about", "version", "desktop pet", "版本", "关于"],
  },
  {
    id: "about-check-update",
    section: "about",
    sectionLabel: "关于",
    settingId: "about-check-update",
    label: "检查更新",
    description: "立即查询 GitHub Releases 最新正式版本",
    keywords: ["update", "release", "latest", "version", "检查更新", "版本更新", "新版本"],
  },
  {
    id: "about-auto-download-updates",
    section: "about",
    sectionLabel: "关于",
    settingId: "about-auto-download-updates",
    label: "自动下载更新",
    description: "启动程序时在后台静默检查并在发现新版本时自动下载安装包到本地（不自动强制安装）",
    keywords: [
      "auto",
      "update",
      "download",
      "background",
      "自动更新",
      "自动下载更新",
      "下载更新",
      "后台下载",
      "后台更新",
      "更新安装包",
    ],
  },
  {
    id: "project-repo",
    section: "about",
    sectionLabel: "关于",
    settingId: "about-links",
    label: "项目主页与使用指南",
    description: "打开 GitHub 项目主页、完整更新日志、使用指南或去点 Star",
    keywords: [
      "github",
      "repo",
      "repository",
      "homepage",
      "guide",
      "star",
      "changelog",
      "git",
      "source",
      "开源",
      "仓库",
      "源码",
      "主页",
      "指南",
    ],
  },
  {
    id: "about-recent-updates",
    section: "about",
    sectionLabel: "关于",
    settingId: "about-links",
    label: "近期更新",
    description: "在应用内查看近期已发布版本的更新记录",
    keywords: ["changelog", "recent", "updates", "release notes", "近期更新", "更新日志", "版本记录"],
  },
];

function parseHexChannel(hexPair: string): number {
  return Number.parseInt(hexPair, 16) / 255;
}

function linearizeSrgb(channel: number): number {
  return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

/** 根据角色强调色按 WCAG 相对亮度自计算高对比文字与开关拇指色 */
export function computeAccentThemeVars(accent: string): {
  "--accent-contrast": string;
  "--switch-thumb": string;
} {
  const normalized = accent.trim().replace(/^#/, "");
  let r = 0.48;
  let g = 0.54;
  let b = 0.65;

  if (/^[0-9a-fA-F]{6}$/.test(normalized)) {
    r = parseHexChannel(normalized.slice(0, 2));
    g = parseHexChannel(normalized.slice(2, 4));
    b = parseHexChannel(normalized.slice(4, 6));
  } else if (/^[0-9a-fA-F]{3}$/.test(normalized)) {
    r = parseHexChannel(normalized[0] + normalized[0]);
    g = parseHexChannel(normalized[1] + normalized[1]);
    b = parseHexChannel(normalized[2] + normalized[2]);
  }

  const luminance =
    0.2126 * linearizeSrgb(r) +
    0.7152 * linearizeSrgb(g) +
    0.0722 * linearizeSrgb(b);

  // 按 WCAG 相对亮度比对深文字 (#12141a) 与纯白 (#ffffff, L=1) 在强调色表面上的对比度
  const darkLum =
    0.2126 * linearizeSrgb(0x12 / 255) +
    0.7152 * linearizeSrgb(0x14 / 255) +
    0.0722 * linearizeSrgb(0x1a / 255);
  const contrastWithWhite = (1 + 0.05) / (luminance + 0.05);
  const contrastWithDark = (luminance + 0.05) / (darkLum + 0.05);

  const contrast = contrastWithDark >= contrastWithWhite ? "#12141a" : "#ffffff";
  return {
    "--accent-contrast": contrast,
    "--switch-thumb": contrast,
  };
}

/** 侧栏分区轻量矢量图标 */
export function SectionIcon({ section }: { section: StudioSectionId }) {
  switch (section) {
    case "pets":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3.25" y="3.25" width="5.75" height="5.75" rx="1.4" stroke="currentColor" strokeWidth="1.6" />
          <rect x="11" y="3.25" width="5.75" height="5.75" rx="1.4" stroke="currentColor" strokeWidth="1.6" />
          <rect x="3.25" y="11" width="5.75" height="5.75" rx="1.4" stroke="currentColor" strokeWidth="1.6" />
          <rect x="11" y="11" width="5.75" height="5.75" rx="1.4" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case "companion":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 16.2s-5.75-3.45-5.75-7.65a3.35 3.35 0 0 1 5.75-2.3 3.35 3.35 0 0 1 5.75 2.3c0 4.2-5.75 7.65-5.75 7.65Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "appearance":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 3.25a6.75 6.75 0 1 0 0 13.5h1.15a1.85 1.85 0 0 0 1.4-3.05 1.45 1.45 0 0 1 1.1-2.4h1.1A2 2 0 0 0 16.75 9.3 6.05 6.05 0 0 0 10 3.25Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <circle cx="7.25" cy="8.25" r="0.95" fill="currentColor" />
          <circle cx="10.25" cy="6.65" r="0.95" fill="currentColor" />
          <circle cx="13.05" cy="8.15" r="0.95" fill="currentColor" />
        </svg>
      );
    case "behavior":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M3.25 10.5h2.9l1.6-4.4 2.75 7.8 2-3.4h4.25"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "reminders":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10.5" r="6.25" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M10 7.25v3.5l2.25 1.5M7.25 2.75h5.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "llm":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M4.5 5.25h11a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H9.2l-3.45 2.4a.5.5 0 0 1-.78-.41v-1.99H4.5a1.5 1.5 0 0 1-1.5-1.5v-6.5a1.5 1.5 0 0 1 1.5-1.5Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <circle cx="7.5" cy="10" r="0.85" fill="currentColor" />
          <circle cx="10" cy="10" r="0.85" fill="currentColor" />
          <circle cx="12.5" cy="10" r="0.85" fill="currentColor" />
        </svg>
      );
    case "shortcuts":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="2.5" y="4.75" width="15" height="10.5" rx="2" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M5.5 8.25h1.5M9.25 8.25h1.5M13 8.25h1.5M6.5 11.75h7"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "general":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M4 5.5h12M4 10h12M4 14.5h12"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="7" cy="5.5" r="1.35" fill="currentColor" />
          <circle cx="13" cy="10" r="1.35" fill="currentColor" />
          <circle cx="8.5" cy="14.5" r="1.35" fill="currentColor" />
        </svg>
      );
    case "about":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="6.75" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M10 9.25v4.25"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="10" cy="6.65" r="0.95" fill="currentColor" />
        </svg>
      );
    case "feature:frost-bell":
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 3.2v1.2m0 0a4.2 4.2 0 0 1 4.2 4.2v2.9c0 .9.45 1.75 1.2 2.25l.45.3H4.15l.45-.3c.75-.5 1.2-1.35 1.2-2.25V8.6A4.2 4.2 0 0 1 10 4.4Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M8.35 15.6a1.75 1.75 0 0 0 3.3 0"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return (
        <svg className="settings-nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 3.25 11.8 7.6l4.45.45-3.35 3.05.95 4.4L10 13.15l-3.85 2.35.95-4.4-3.35-3.05 4.45-.45L10 3.25Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

export interface RenderSectionOptions {
  section: StudioSectionId;
  focusGroup?: string;
  highlightedSettingId?: string | null;
  visibleFeatureDescriptors: readonly PetFeatureDescriptor[];
}

/** 根据当前工作区标识分发渲染对应面板 */
export function renderSectionContent({
  section,
  focusGroup,
  highlightedSettingId = null,
  visibleFeatureDescriptors,
}: RenderSectionOptions): ReactNode {
  switch (section) {
    case "pets":
      return <PetsPanel />;
    case "companion":
      return <CompanionPanel highlightedSettingId={highlightedSettingId} />;
    case "appearance":
      return (
        <AppearancePanel
          focusGroup={focusGroup}
          highlightedSettingId={highlightedSettingId}
        />
      );
    case "behavior":
      return <BehaviorPanel highlightedSettingId={highlightedSettingId} />;
    case "reminders":
      return <RemindersPanel highlightedSettingId={highlightedSettingId} />;
    case "llm":
      return <LlmPanel highlightedSettingId={highlightedSettingId} />;
    case "shortcuts":
      return <ShortcutsPanel highlightedSettingId={highlightedSettingId} />;
    case "general":
      return (
        <GeneralPanel
          focusGroup={focusGroup}
          highlightedSettingId={highlightedSettingId}
        />
      );
    case "about":
      return <AboutPanel highlightedSettingId={highlightedSettingId} />;
    default: {
      const featureId = getFeatureIdFromSection(section);
      const descriptor = featureId
        ? visibleFeatureDescriptors.find((item) => item.id === featureId) ?? null
        : null;
      if (!descriptor) {
        return null;
      }
      return (
        <PetFeaturePanel
          descriptor={descriptor}
          highlightedSettingId={highlightedSettingId}
        />
      );
    }
  }
}

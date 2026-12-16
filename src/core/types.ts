import rawCatalog from "./petCatalog.json";
import type { MenuPanelSide } from "./menuLayout";

/** 宠物唯一标识（支持后续目录与自定义角色扩展） */
export type PetId = string;

/** 宠物所属系列/分类标识 */
export type PetCategoryId = "genshin" | "hsr" | "zzz" | "wuwa" | "other" | (string & {});

/** 宠物渲染器类型（预留序列帧与 Live2D 扩展） */
export type PetRendererKind = "image" | "spritesheet" | "live2d";

/**
 * 设置窗口一级导航分区标识
 *
 * 前八个是所有角色共享的公共分区；`feature:<id>` 是按角色功能动态生成的专属分区，
 * 只有声明了该功能的角色才会看到（见 `src/core/petFeatures.ts`）。
 */
export type SettingsSection =
  | "general"
  | "pets"
  | "companion"
  | "appearance"
  | "window"
  | "behavior"
  | "reminders"
  | "shortcuts"
  | "llm"
  | "about"
  | `feature:${string}`;

/** 新版 Studio 设置页侧边栏分组标识 */
export type StudioNavGroupId = "character" | "workspace" | "system";

/** 新版 Studio 设置页一级工作区标识（9 个公共工作区 + 动态专属功能区） */
export type StudioSectionId =
  | "pets"
  | "companion"
  | "appearance"
  | "behavior"
  | "reminders"
  | "llm"
  | "shortcuts"
  | "general"
  | "about"
  | `feature:${string}`;

/** 设置工作台外观主题模式 */
export type SettingsTheme = "system" | "dark" | "light";

/** 关于页允许打开的安全外部链接目标 */
export type AboutLinkTarget =
  | "homepage"
  | "repository"
  | "releases"
  | "changelog"
  | "guide"
  | "star"
  | "issues";

/** 应用更新检查结果 */
export interface AppUpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  publishedAt: string | null;
  releaseName: string | null;
  downloadUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  downloadedPath: string | null;
  previewMode?: boolean;
}

/** 触发应用更新安装包下载请求 */
export interface AppUpdateDownloadRequest {
  version: string;
  downloadUrl: string;
  assetName: string;
  expectedSize?: number | null;
}

/** 更新安装包下载实时进度事件载荷 */
export interface AppUpdateDownloadProgress {
  version: string;
  assetName: string;
  downloadedBytes: number;
  totalBytes: number | null;
  status: "downloading" | "completed" | "error";
  filePath: string | null;
  error: string | null;
}

/** 更新安装包下载完成结果 */
export interface AppUpdateDownloadResult {
  version: string;
  assetName: string;
  filePath: string;
  sizeBytes: number;
  alreadyExisted: boolean;
}

/** 更新检查与下载触发来源（后台静默或用户手动） */
export type AppUpdateTrigger = "background" | "manual";

/** 应用更新全生命周期状态快照（供设置页挂载水合与实时状态同步） */
export interface AppUpdateStateSnapshot {
  checking: boolean;
  checkResult: AppUpdateCheckResult | null;
  checkError: string | null;
  downloading: boolean;
  downloadProgress: AppUpdateDownloadProgress | null;
  downloadedPath: string | null;
  downloadedAssetName: string | null;
  downloadError: string | null;
  trigger: AppUpdateTrigger | null;
}

/** 全屏/无边框游戏兼容模式触发策略 */
export type GameCompatBehavior = "overlay" | "passthrough" | "hide";

/** 游戏兼容模式运行态变化事件载荷 */
export interface GameCompatChangedEvent {
  active: boolean;
  behavior: GameCompatBehavior;
}

/** 全局快捷键动作唯一标识 */
export type ShortcutActionId =
  | "toggleVisibility"
  | "togglePassthrough"
  | "toggleAlwaysOnTop"
  | "toggleAutoWalk"
  | "openChat"
  | "openSettings"
  | "togglePixelForm"
  | "togglePixelFlight"
  | "ringFrostBell"
  | "toggleFrostFocus";

/** 全局快捷键动作绑定映射 */
export interface ShortcutBindings {
  toggleVisibility: string;
  togglePassthrough: string;
  toggleAlwaysOnTop: string;
  toggleAutoWalk: string;
  openChat: string;
  openSettings: string;
  togglePixelForm: string;
  togglePixelFlight: string;
  ringFrostBell: string;
  toggleFrostFocus: string;
}

/** 全局快捷键持久化配置 */
export interface ShortcutSettings {
  enabled: boolean;
  bindings: ShortcutBindings;
}

/** 单项全局快捷键的运行时注册状态 */
export interface ShortcutStatusItem {
  action: ShortcutActionId;
  accelerator: string;
  registered: boolean;
  error: string | null;
}

/** AI 对话消息角色 */
export type ChatRole = "user" | "assistant";

/** 本地持久化的单条 AI 对话消息 */
export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: number;
}

/** 跨窗口 AI 对话历史变更事件载荷 */
export interface ChatHistoryChangedEvent {
  petId: PetId;
  /**
   * 后端提交修订号：同一角色单调递增。
   * 前端据此丢弃乱序到达的旧广播，避免两个窗口并发写入时画面回退。
   */
  revision: number;
  /** 清空代次：每次执行清空历史后递增，用于拦截清空前发起的迟到追加 */
  clearGeneration?: number;
  messages: ChatMessage[];
}

/** 后端「追加 / 迁移消息」结果：合并去重裁剪后的完整记录、提交修订号与清空代次 */
export interface ChatHistoryAppendResult {
  messages: ChatMessage[];
  revision: number;
  clearGeneration?: number;
  /** 若携带的 expectedClearGeneration 落后于当前代次，后端会丢弃本次过期写入并置 true */
  discardedStale?: boolean;
}

/** 后端「清空对话历史」结果：本次提交后的修订号与清空代次 */
export interface ChatHistoryClearResult {
  revision: number;
  clearGeneration: number;
}

/** 发送给后端大模型接口的消息体 */
export interface ChatRequestMessage {
  role: ChatRole;
  content: string;
  /** 可选的图片负载（仅最后一条用户消息携带，用于宠物「查看屏幕」多模态问答） */
  images?: ChatImagePayload[];
}

/** 大模型流式响应增量事件载荷 */
export interface ChatDeltaEvent {
  requestId: string;
  delta: string;
  done: boolean;
  error: string | null;
}

/** 主宠物气泡回复联动事件载荷 */
export interface ChatReplyBubbleEvent {
  petId: string;
  requestId: string;
  preview: string;
}

/**
 * 光标视线跟随事件载荷（`pet:cursor-look`）
 * Rust 后台热区轮询在光标靠近宠物窗口时按窗口内逻辑像素坐标推送，用于驱动视线微动
 */
export interface CursorLookEvent {
  /** 光标相对窗口左上角的横坐标（逻辑像素） */
  x: number;
  /** 光标相对窗口左上角的纵坐标（逻辑像素） */
  y: number;
  /** 光标是否处于窗口附近（离开时推送一次 false 以便复位视线） */
  active: boolean;
}

/**
 * 主宠物气泡实时镜像事件载荷（`pet:chat-bubble-stream`）
 * 当独立对话窗口发起对话时，把流式增量同步给桌面气泡，保证两端显示一致
 */
export interface ChatBubbleStreamEvent {
  petId: string;
  requestId: string;
  delta: string;
  done: boolean;
  error: string | null;
}

/** 大模型连通性测试结果 */
export interface LlmTestResult {
  ok: boolean;
  latencyMs: number;
  replyPreview: string;
}

/**
 * 宠物行为状态（与渲染层解耦，便于后续切换序列帧或 Live2D）
 *
 * - 核心状态（所有角色都必须登记贴图与台词）：`idle`、`walk`、`drag`、`happy`、`sleep`、`angry`、`pat`、`dock`
 * - 共享待机微动作：`yawn`（打哈欠）、`stretch`（伸懒腰）、`look`（张望）
 * - 角色专属彩蛋状态：`cool`（得意 / 耍帅）、`surprised`（惊讶）、`snowman`（堆雪人）
 *   —— 这些是**角色特有的状态**，只由拥有对应贴图的角色声明；状态机抽微动作时按
 *   `profile.assets` 过滤，未登记的角色绝不会被抽中，也不会出现「同一张 idle 换台词」。
 * - 像素形态的动作：`pixelIdle`（像素待机）、`pixelFly`（像素飞行）。
 *   它们**只在 `form === "pixel"` 时出现**，与形态（`PetForm`）分开建模：
 *   形态决定用哪套美术与行为，状态只描述当前在做什么。
 */
export type PetState =
  | "idle"
  | "walk"
  | "drag"
  | "happy"
  | "sleep"
  | "angry"
  | "yawn"
  | "stretch"
  | "look"
  | "cool"
  | "surprised"
  | "snowman"
  | "bell"
  | "pat"
  | "dock"
  | "pixelIdle"
  | "pixelFly";

/** 角色形态：人形 / 像素形态（与具体动作分开建模） */
export type PetForm = "human" | "pixel";

/**
 * 形态切换的过渡阶段
 *
 * - `none`：不在过渡中，按 `form` + `state` 正常渲染；
 * - `toPixel`：正在单次播放「人形 → 像素」过渡视频；
 * - `toHuman`：正在单次播放「像素 → 人形」过渡视频。
 */
export type PetFormPhase = "none" | "toPixel" | "toHuman";

/** 主窗口向设置窗口同步的像素形态实时运行状态 */
export interface PixelFormRuntimeState {
  petId: PetId;
  form: PetForm;
  formPhase: PetFormPhase;
  flying: boolean;
}

/** 设置窗口发往主窗口的像素形态手动控制动作 */
export type PixelFormCommandAction = "toggleForm" | "toggleFlight";

/** 绯雪专属「铃音祈福」祈福侧重分类 */
export type FrostBellCategory = "all" | "study" | "work" | "inspiration" | "rest";

/** 绯雪专属祈福护符吉运等级 */
export type FrostBellRank = "大吉" | "霜晴" | "中吉" | "小吉";

/** 单张祈福护符签文 */
export interface FrostBellTalisman {
  id: string;
  category: Exclude<FrostBellCategory, "all">;
  categoryLabel: string;
  rank: FrostBellRank;
  title: string;
  blessing: string;
  hint: string;
}

/** 当日抽签缓存记录（按角色与本地日期隔离） */
export interface FrostBellDailyRecord {
  dateKey: string;
  talisman: FrostBellTalisman;
  drawnAt: number;
  drawCount: number;
}

/** 设置窗口发往主窗口的「铃音祈福」手动控制动作 */
export type FrostBellCommandAction = "ringBell" | "toggleFocus";

/** 主窗口向设置窗口同步的「铃音祈福」实时运行状态 */
export interface FrostBellRuntimeState {
  petId: PetId;
  ritualActive: boolean;
  focusActive: boolean;
  focusTotalSeconds: number;
  focusRemainingSeconds: number;
  todayRecord: FrostBellDailyRecord | null;
  completedFocusCount: number;
}

/** 自主漫步撞到屏幕工作区边缘后的行为 */
export type EdgeBehavior = "bounce" | "dock" | "random";

/** 自主漫步速度档位 */
export type WalkSpeed = "slow" | "normal" | "fast";

/** 贴图素材的原生水平朝向 */
export type HorizontalFacing = "left" | "right";

/**
 * 贴边停靠的播放阶段
 *
 * - `appear`：从屏幕边缘探出（单次播放，播完转常驻）
 * - `stay`：常驻停靠姿态（静态或循环素材，停留期间一直展示）
 * - `blink`：常驻期间的偶发眨眼（单次播放，播完回常驻）
 * - `vanish`：缩回屏幕边缘（单次播放，播完离开停靠状态）
 */
export type PetDockPhase = "appear" | "stay" | "blink" | "vanish";

/** 单个状态的贴图资源配置 */
export interface PetAssetConfig {
  src: string;
  alt: string;
  /** 待机微动作 / 停靠单次片段 / 形态过渡片段完整播放一轮所需的时间（毫秒） */
  durationMs?: number;
  /**
   * 停靠姿态素材贴的是画布哪一侧边缘（仅贴边停靠相关素材使用）
   *
   * 贴边停靠时角色要「贴住屏幕边缘」，因此镜像与否只取决于停在哪一侧，
   * 与漫步方向无关。素材按左侧边缘绘制时声明 `"left"`，停右侧屏幕边缘就会自动镜像。
   * 未声明的素材（文字占位等）沿用旧的按漫步方向判定。
   */
  edgeAnchor?: "left" | "right";
  /**
   * 单次播放：视频播放到结尾后停在末帧，由状态机在 `ended` 事件里推进下一步
   *
   * 用于形态过渡和单次播放的待机微动作，配置的时长用于事件缺失时兜底。
   */
  singleShot?: boolean;
  /** 像素形态素材的显示标定（统一可见尺寸 + 颈部锚点对位） */
  display?: PetPixelDisplay;
  /**
   * 角色本体（不含尾迹粒子等零散装饰）在素材画布中的归一化包围盒 `[l, t, r, b]`
   *
   * 飞行素材四周有散落星光粒子，alpha 包络比角色本体大一圈。碰撞与工作区夹紧
   * 必须按本体计算，否则角色会停在离屏幕边缘还有一段距离的地方。
   */
  bodyBox?: [number, number, number, number];
  /** 素材原生朝向（像素飞行素材为朝右，向左飞时由渲染层水平镜像） */
  facing?: HorizontalFacing;
}

/**
 * 像素形态素材的显示标定
 *
 * 像素待机（768×880）与像素飞行（1024×1024）的画布与角色可见尺寸都不同。
 * 这里声明「角色本体可见高度占画布高度的比例」与「颈部锚点」，渲染层据此
 * 把两者统一到同一可见尺寸、并按颈部对位，避免起飞 / 转向 / 回到待机时跳位或变大。
 */
export interface PetPixelDisplay {
  /** 素材画布尺寸（像素） */
  canvas: [number, number];
  /** 角色本体可见高度占画布高度的比例（0–1） */
  bodyHeight: number;
  /** 颈部锚点在画布中的归一化坐标（0–1） */
  neck: [number, number];
}

/** 形态切换过渡素材（仅支持像素形态的角色登记） */
export interface PetFormAssets {
  /** 人形 → 像素（单次播放，播完进入像素待机） */
  toPixel?: PetAssetConfig;
  /** 像素 → 人形（单次播放，播完回到人形待机） */
  toHuman?: PetAssetConfig;
}

/**
 * 贴边停靠分段素材
 *
 * 角色可以把停靠动作拆成「出现 / 常驻 / 眨眼 / 消失」四段交替播放：
 * 进入停靠播出现段，停留时常驻段并随机穿插眨眼段，离开停靠前播消失段。
 * 缺失的阶段按「常驻 → dock 状态素材 → idle」逐级回退，因此只登记一张
 * 停靠贴图的角色与旧行为完全一致。
 */
export type PetDockSegments = Partial<Record<PetDockPhase, PetAssetConfig>>;

/** 多模态对话消息中的图片负载（base64 PNG，不含 data URI 前缀） */
export interface ChatImagePayload {
  mimeType: string;
  dataBase64: string;
}

/** 角色专属主题强调色令牌 */
export interface PetThemeTokens {
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentBorder: string;
}

/** 宠物分类元数据 */
export interface PetCategory {
  id: PetCategoryId;
  name: string;
  description: string;
  order: number;
}

/** 按时间段划分的主动搭话台词（缺省时回退到 idle 台词） */
export interface PetProactiveLines {
  /** 清晨问候（05:00–10:59） */
  morning: string[];
  /** 白天久坐提醒（11:00–22:59） */
  day: string[];
  /** 深夜劝睡（23:00–04:59） */
  night: string[];
}

/** 角色台词表：`idle` 必填，其余状态缺省时由 `pickPetLine` 回退到 idle 台词 */
export type PetLines = Partial<Record<PetState, string[]>> & {
  idle: string[];
};

/** 单个角色的贴图资源与台词包（与目录元数据分离） */
export interface PetAssetBundle {
  assets: Partial<Record<PetState, PetAssetConfig>> & {
    idle: PetAssetConfig;
  };
  /** 可选：贴边停靠的分段素材（出现 / 常驻 / 眨眼 / 消失） */
  dockSegments?: PetDockSegments;
  /** 可选：形态切换过渡素材；与 `pixelIdle` / `pixelFly` 齐备时才启用像素形态 */
  formAssets?: PetFormAssets;
  lines: PetLines;
  /** 可选：按时间段划分的主动搭话台词，未配置时回退到 idle 台词 */
  proactiveLines?: PetProactiveLines;
}

/** 单个宠物角色的完整档案与互动台词 */
export interface PetProfile {
  id: PetId;
  name: string;
  categoryId: PetCategoryId;
  tagline: string;
  tags: string[];
  /** 行走动画素材的原生朝向，用于计算实际位移时的镜像翻转 */
  walkNaturalFacing: HorizontalFacing;
  renderer: PetRendererKind;
  theme: PetThemeTokens;
  defaultSystemPrompt: string;
  assets: PetAssetBundle["assets"];
  /** 贴边停靠分段素材（未配置时整段停靠沿用 `assets.dock`） */
  dockSegments: PetDockSegments;
  /** 形态切换过渡素材（未配置时该角色不支持像素形态） */
  formAssets: PetFormAssets;
  /** 是否支持像素形态（过渡素材与像素待机 / 飞行素材齐备） */
  supportsPixelForm: boolean;
  /**
   * 该角色在目录里声明的专属功能标识
   *
   * 这里只反映「目录声明」，是否真正可用还要看前端注册表登记与运行时素材齐备，
   * 判断请用 `getPetFeatureDescriptors()`，不要直接读本字段做界面显隐。
   */
  featureIds: string[];
  lines: PetAssetBundle["lines"];
  /** 按时间段划分的主动搭话台词（可能为空数组，调用方需回退到 idle 台词） */
  proactiveLines: PetProactiveLines;
}

/**
 * 右键菜单展开布局（浏览器预览降级路径使用）
 *
 * 桌面真机环境下右键菜单已拆分为独立透明弹窗，主窗口不再扩宽让位；
 * 仅浏览器预览降级保留内联让位布局。
 */
export interface ContextMenuLayout {
  side: MenuPanelSide;
  /** 为菜单展开的横向净空（逻辑像素，`none` 时为 0） */
  panelWidth: number;
}

/** 独立菜单窗口角色主题色令牌 */
export interface ContextMenuTheme {
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentBorder: string;
}

/** 主窗口同步给独立菜单窗口的只读状态快照 */
export interface ContextMenuSnapshot {
  currentPetId: PetId;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  lockPosition: boolean;
  autoWalkEnabled: boolean;
  llmEnabled: boolean;
  supportsPixelForm: boolean;
  pixelForm: PetForm;
  pixelFormPhase: PetFormPhase;
  pixelFlying: boolean;
  supportsFrostBell: boolean;
  frostRitualActive: boolean;
  frostFocusActive: boolean;
  frostFocusMinutes: number;
  frostFocusRemainingText: string;
  countdownActive: boolean;
  countdownRemainingText: string;
  countdownNote: string;
  theme: ContextMenuTheme;
}

/** 独立菜单窗口完整展示态（水合与实时同步共用） */
export interface ContextMenuPopupState {
  open: boolean;
  side: MenuPanelSide;
  cursorY: number;
  requestSeq: number;
  snapshot: ContextMenuSnapshot;
}

/** 主窗口发起打开独立菜单弹窗的请求载荷 */
export interface OpenContextMenuRequest {
  petRect: InteractiveRect | null;
  cursorX: number;
  cursorY: number;
  requestSeq: number;
  snapshot: ContextMenuSnapshot;
}

/** 独立菜单窗口发回主窗口执行的封闭动作枚举 */
export type ContextMenuAction =
  | { type: "togglePixelForm" }
  | { type: "togglePixelFlight" }
  | { type: "ringFrostBell" }
  | { type: "toggleFrostFocus" }
  | { type: "startCountdown"; minutes: number }
  | { type: "cancelCountdown" }
  | { type: "openRemindersSettings" }
  | { type: "switchPet"; petId: PetId }
  | { type: "toggleAlwaysOnTop" }
  | { type: "togglePassthrough" }
  | { type: "toggleLockPosition" }
  | { type: "toggleAutoWalk" }
  | { type: "resetPosition" }
  | { type: "openChat" }
  | { type: "openBubbleChat" }
  | { type: "openPetLibrary" }
  | { type: "openSettings" }
  | { type: "hidePet" }
  | { type: "exitApp" };

/** 逻辑视口尺寸（用于校验上报轮廓是否与后端窗口同步） */
export interface ViewportSize {
  width: number;
  height: number;
}

/** 上报给 Rust 后端的交互热区（窗口内逻辑像素坐标） */
export interface InteractiveRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 自主漫步单步执行结果 */
export interface WalkStepResult {
  moved: boolean;
  hitEdge: boolean;
  direction: number;
}

/**
 * 二维步进单步结果（像素形态自主飞行）
 *
 * Rust 端在物理像素空间按「角色轮廓」夹紧工作区，并回传轮廓中心与可用范围，
 * 前端据此选取航点、判断撞边与是否被临时状态挡住。
 */
export interface MoveStepOutcome {
  moved: boolean;
  /** 横向撞到工作区边界 */
  hitX: boolean;
  /** 纵向撞到工作区边界 */
  hitY: boolean;
  /** 被临时状态（菜单 / 气泡聊天 / 锁定位置 / 拖拽 / 隐藏）挡住 */
  blocked: boolean;
  /** 角色轮廓中心（逻辑像素，屏幕坐标） */
  centerX: number;
  centerY: number;
  /** 轮廓中心可用的取值范围（逻辑像素，已按轮廓尺寸内缩工作区） */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 贴边停靠落位结果（按角色轮廓直接算出的落点） */
export interface DockSnapOutcome {
  /** 是否真的移动了窗口 */
  moved: boolean;
  /** 目标侧是否已贴住工作区边缘（轮廓尺寸不可用时为 false） */
  snapped: boolean;
  /** 落位后的窗口外框左上角（物理像素） */
  x: number;
  y: number;
}

/** 屏幕采集结果（base64 PNG + 采集目标显示器元信息） */
export interface ScreenCaptureResult {
  /** 采集目标显示器 ID 标识（用于同一显示器内的连续追问复用） */
  displayId: string;
  /** 采集目标显示器名称（如 `\\.\DISPLAY1`） */
  displayName: string;
  /** 采集画面 PNG 的 base64 编码（不含 data URI 前缀） */
  imageBase64: string;
  /** 采集画面物理像素宽度 */
  width: number;
  /** 采集画面物理像素高度 */
  height: number;
  /** 采集发生时的 Unix 毫秒时间戳 */
  capturedAt: number;
}

/** 轻量互动音效配置 */
export interface SoundSettings {
  /** 全局音效总开关（默认关闭） */
  enabled: boolean;
  /** 总音量（0–100，兼作绯雪神铃音量上限） */
  volume: number;
  /** 互动动作轻音开关 */
  interactionSounds: boolean;
  /** 日常提醒、倒计时与里程碑提示音开关 */
  reminderSounds: boolean;
}

/** 日常陪伴提醒与倒计时配置 */
export interface ReminderSettings {
  waterEnabled: boolean;
  waterIntervalMinutes: number;
  eyeRestEnabled: boolean;
  eyeRestIntervalMinutes: number;
  hourlyChimeEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  defaultCountdownMinutes: number;
  defaultCountdownNote: string;
}

/** 陪伴档案配置 */
export interface CompanionSettings {
  /** 是否将当前角色的相伴天数与亲密阶段融入 AI 系统提示词 */
  aiBondContextEnabled: boolean;
}

/** 单个角色的陪伴统计档案 */
export interface PetCompanionStats {
  activeDates: string[];
  interactionCount: number;
  patCount: number;
  chatTurns: number;
  focusCompletedCount: number;
  totalCompanionMinutes: number;
  lastActiveAt: number | null;
}

/** 全部角色的陪伴档案根节点 */
export interface CompanionProfile {
  schemaVersion: number;
  pets: Record<PetId, PetCompanionStats>;
}

/** 陪伴档案快照 */
export interface CompanionProfileSnapshot {
  profile: CompanionProfile;
  revision: number;
}

/** 陪伴事件类型 */
export type CompanionEventKind =
  | "touchToday"
  | "interaction"
  | "headPat"
  | "chatTurn"
  | "focusCompleted"
  | "companionMinutes";

/** 记录陪伴事件请求 */
export interface RecordCompanionEventRequest {
  petId: PetId;
  event: CompanionEventKind;
  amount?: number;
  dateKey?: string;
}

/** 日常提醒种类 */
export type ReminderKind = "water" | "eyeRest" | "hourly" | "countdown";

/** 正在桌面气泡展示的提醒条目 */
export interface ActiveReminderNotice {
  id: string;
  kind: ReminderKind;
  title: string;
  line: string;
  note?: string;
  durationMinutes?: number;
  triggeredAt: number;
}

/** 通用单一活跃自定义倒计时运行态 */
export interface CustomCountdownState {
  active: boolean;
  totalSeconds: number;
  remainingSeconds: number;
  note: string;
  endAt: number | null;
}

/** 设置窗口发往主窗口的倒计时控制指令 */
export type CountdownCommand =
  | { action: "start"; minutes: number; note?: string }
  | { action: "cancel" };

/** 前景应用识别分类（仅内置 4 类本地陪伴场景，绝不含进程名或窗口标题） */
export type ForegroundCategory = "coding" | "office" | "creative" | "media";

/** 本机媒体播放快照（SMTC，纯内存） */
export interface MediaPlaybackSnapshot {
  playing: boolean;
  title: string;
  artist: string;
}

/** 后端推送的系统环境联动快照（纯内存） */
export interface EnvContextSnapshot {
  media: MediaPlaybackSnapshot;
  foregroundCategory: ForegroundCategory | null;
}

/** 系统环境联动配置（第二阶段，默认均关闭） */
export interface ContextSettings {
  musicRhythmEnabled: boolean;
  musicCommentEnabled: boolean;
  foregroundAwarenessEnabled: boolean;
  foregroundThresholdMinutes: number;
}

/** 对外脱敏后的大模型对话配置（绝不包含明文 apiKey） */
export interface PublicLlmSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  systemPrompt: string;
  /** 是否允许宠物在对话中按用户指令查看当前屏幕（默认关闭，需显式开启） */
  screenViewEnabled: boolean;
}

/** 兼容引用的脱敏大模型配置类型别名 */
export type LlmSettings = PublicLlmSettings;

/** 桌面宠物持久化配置（对外返回与广播结构） */
export interface AppSettings {
  schemaVersion: number;
  revision: number;
  petId: PetId;
  settingsTheme: SettingsTheme;
  scale: number;
  opacity: number;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  gameCompatMode: boolean;
  gameCompatBehavior: GameCompatBehavior;
  showSpeechBubble: boolean;
  idleSleepSeconds: number;
  autoStart: boolean;
  startMinimized: boolean;
  rememberPosition: boolean;
  autoDownloadUpdates: boolean;
  lastX: number | null;
  lastY: number | null;
  lockPosition: boolean;
  flipHorizontal: boolean;
  autoWalkEnabled: boolean;
  walkSpeed: WalkSpeed;
  bubbleDurationSeconds: number;
  enableAngryReaction: boolean;
  /** 撞到屏幕工作区边缘后的行为：反弹（默认）或贴边停靠 */
  edgeBehavior: EdgeBehavior;
  /** 空闲多少秒后主动搭话一次（0 表示关闭，默认关闭以免打扰） */
  proactiveChatSeconds: number;
  shortcuts: ShortcutSettings;
  sound: SoundSettings;
  reminders: ReminderSettings;
  companion: CompanionSettings;
  context: ContextSettings;
  llm: PublicLlmSettings;
  /**
   * 当前角色专属功能的生效设置：`featureId → 字段表`
   *
   * 后端只投影**当前角色**的切片，所以这里永远不含其它角色的配置；
   * 切换角色后事件广播会带上新角色的切片。
   */
  petFeatures: Record<string, Record<string, unknown>>;
  /** 当前角色声明且已注册的专属功能标识（目录与实现都到位才会出现在这里） */
  availableFeatures: string[];
}

/**
 * 角色专属功能设置的提交载荷
 *
 * `ownerPetId` 必须在**编辑发起时**捕获：提交时才读「当前角色」的话，
 * 「编辑 A → 托盘切到 B → 补丁到达」就会把 A 的设置写进 B 名下。
 */
export interface PetFeatureSettingsUpdate {
  ownerPetId: PetId;
  featureId: string;
  patch: Record<string, unknown>;
}

/** 非 LLM 字段的增量补丁结构 */
export interface AppSettingsPatch {
  petId?: PetId;
  settingsTheme?: SettingsTheme;
  scale?: number;
  opacity?: number;
  alwaysOnTop?: boolean;
  passthroughLocked?: boolean;
  gameCompatMode?: boolean;
  gameCompatBehavior?: GameCompatBehavior;
  showSpeechBubble?: boolean;
  idleSleepSeconds?: number;
  autoStart?: boolean;
  startMinimized?: boolean;
  rememberPosition?: boolean;
  autoDownloadUpdates?: boolean;
  lockPosition?: boolean;
  flipHorizontal?: boolean;
  autoWalkEnabled?: boolean;
  walkSpeed?: WalkSpeed;
  bubbleDurationSeconds?: number;
  enableAngryReaction?: boolean;
  edgeBehavior?: EdgeBehavior;
  proactiveChatSeconds?: number;
  shortcuts?: ShortcutSettings;
  sound?: Partial<SoundSettings>;
  reminders?: Partial<ReminderSettings>;
  companion?: Partial<CompanionSettings>;
  context?: Partial<ContextSettings>;
}

/** 大模型配置独立保存载荷 */
export interface LlmSettingsUpdate {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyUpdate?: string | null;
  systemPrompt: string;
  systemPromptTouched: boolean;
  /** 是否允许宠物查看屏幕；缺省表示沿用当前配置 */
  screenViewEnabled?: boolean;
  expectedPetId?: PetId | null;
}

/** 设置界面加载返回的完整载荷 */
export interface SettingsPayload {
  settings: AppSettings;
  appVersion: string;
  configPath: string;
  loadWarning?: string | null;
}

const defaultCatalogPet =
  rawCatalog.pets.find((pet) => pet.id === rawCatalog.defaultPetId) ?? rawCatalog.pets[0];

/** 从角色目录动态读取默认角色 ID，避免硬编码角色标识 */
const DEFAULT_CATALOG_PET_ID: PetId = defaultCatalogPet?.id ?? rawCatalog.defaultPetId;

/** 从角色目录动态读取默认角色官方人设提示词 */
const DEFAULT_CATALOG_SYSTEM_PROMPT: string = defaultCatalogPet?.defaultSystemPrompt ?? "";

/** 默认应用配置 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 3,
  revision: 0,
  petId: DEFAULT_CATALOG_PET_ID,
  settingsTheme: "system",
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  passthroughLocked: false,
  gameCompatMode: true,
  gameCompatBehavior: "overlay",
  showSpeechBubble: true,
  idleSleepSeconds: 45,
  autoStart: false,
  startMinimized: false,
  rememberPosition: true,
  autoDownloadUpdates: false,
  lastX: null,
  lastY: null,
  lockPosition: false,
  flipHorizontal: false,
  autoWalkEnabled: true,
  walkSpeed: "normal",
  bubbleDurationSeconds: 3,
  enableAngryReaction: true,
  edgeBehavior: "bounce",
  proactiveChatSeconds: 0,
  shortcuts: {
    enabled: true,
    bindings: {
      toggleVisibility: "Alt+Shift+H",
      togglePassthrough: "Alt+Shift+P",
      toggleAlwaysOnTop: "Alt+Shift+T",
      toggleAutoWalk: "Alt+Shift+W",
      openChat: "Alt+Shift+C",
      openSettings: "Alt+Shift+S",
      togglePixelForm: "Alt+Shift+M",
      togglePixelFlight: "Alt+Shift+F",
      ringFrostBell: "Alt+Shift+B",
      toggleFrostFocus: "Alt+Shift+G",
    },
  },
  sound: {
    enabled: false,
    volume: 45,
    interactionSounds: true,
    reminderSounds: true,
  },
  reminders: {
    waterEnabled: false,
    waterIntervalMinutes: 60,
    eyeRestEnabled: false,
    eyeRestIntervalMinutes: 45,
    hourlyChimeEnabled: false,
    quietHoursEnabled: true,
    quietStartHour: 23,
    quietEndHour: 8,
    defaultCountdownMinutes: 15,
    defaultCountdownNote: "",
  },
  companion: {
    aiBondContextEnabled: false,
  },
  context: {
    musicRhythmEnabled: false,
    musicCommentEnabled: true,
    foregroundAwarenessEnabled: false,
    foregroundThresholdMinutes: 15,
  },
  llm: {
    enabled: false,
    baseUrl: "",
    model: "",
    hasApiKey: false,
    systemPrompt: DEFAULT_CATALOG_SYSTEM_PROMPT,
    screenViewEnabled: false,
  },
  // 预览模式没有后端投影，这里的空集合由 petFeatures.ts 的默认值兜底
  petFeatures: {},
  availableFeatures: [],
};

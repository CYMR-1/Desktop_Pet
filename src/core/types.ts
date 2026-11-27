/** 内置宠物唯一标识 */
export type BuiltinPetId = "hutao" | "odette";

/** 宠物唯一标识（支持后续目录与自定义角色扩展） */
export type PetId = string;

/** 宠物所属系列/分类标识 */
export type PetCategoryId = "genshin" | "hsr" | "zzz" | "other" | (string & {});

/** 宠物渲染器类型（预留序列帧与 Live2D 扩展） */
export type PetRendererKind = "image" | "spritesheet" | "live2d";

/** 设置窗口一级导航分区标识 */
export type SettingsSection =
  | "general"
  | "pets"
  | "appearance"
  | "behavior"
  | "llm"
  | "about";

/** 宠物行为状态（与渲染层解耦，便于后续切换序列帧或 Live2D） */
export type PetState = "idle" | "walk" | "drag" | "happy" | "sleep" | "angry";

/** 自主漫步速度档位 */
export type WalkSpeed = "slow" | "normal" | "fast";

/** 贴图素材的原生水平朝向 */
export type HorizontalFacing = "left" | "right";

/** 单个状态的贴图资源配置 */
export interface PetAssetConfig {
  src: string;
  alt: string;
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

/** 单个角色的贴图资源与台词包（与目录元数据分离） */
export interface PetAssetBundle {
  assets: Partial<Record<PetState, PetAssetConfig>> & {
    idle: PetAssetConfig;
  };
  lines: Record<PetState, string[]>;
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
  lines: PetAssetBundle["lines"];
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

/** 预留的大模型对话配置（仅保存在本机用户配置目录） */
export interface LlmSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
}

/** 桌面宠物持久化配置 */
export interface AppSettings {
  schemaVersion: number;
  petId: PetId;
  scale: number;
  opacity: number;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  showSpeechBubble: boolean;
  idleSleepSeconds: number;
  autoStart: boolean;
  startMinimized: boolean;
  rememberPosition: boolean;
  lastX: number | null;
  lastY: number | null;
  lockPosition: boolean;
  flipHorizontal: boolean;
  autoWalkEnabled: boolean;
  walkSpeed: WalkSpeed;
  bubbleDurationSeconds: number;
  enableAngryReaction: boolean;
  llm: LlmSettings;
}

/** 设置界面加载返回的完整载荷 */
export interface SettingsPayload {
  settings: AppSettings;
  appVersion: string;
  configPath: string;
}

/** 默认应用配置 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 1,
  petId: "hutao",
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  passthroughLocked: false,
  showSpeechBubble: true,
  idleSleepSeconds: 45,
  autoStart: false,
  startMinimized: false,
  rememberPosition: true,
  lastX: null,
  lastY: null,
  lockPosition: false,
  flipHorizontal: false,
  autoWalkEnabled: true,
  walkSpeed: "normal",
  bubbleDurationSeconds: 3,
  enableAngryReaction: true,
  llm: {
    enabled: false,
    baseUrl: "",
    model: "",
    apiKey: "",
    systemPrompt: "",
  },
};

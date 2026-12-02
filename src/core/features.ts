import type { SettingsSection, StudioNavGroupId, StudioSectionId } from "./types";

/** 设置窗口侧边栏导航项配置（旧版 8 分区兼容保留，供过渡期使用） */
export interface SettingsNavItem {
  id: SettingsSection;
  label: string;
  subtitle: string;
}

/** 新版 Studio 设置窗口导航分组元数据 */
export interface StudioNavGroup {
  id: StudioNavGroupId;
  label: string;
}

/** 新版 Studio 设置窗口一级工作区导航项配置 */
export interface StudioNavItem {
  id: StudioSectionId;
  group: StudioNavGroupId;
  label: string;
  subtitle: string;
}

/** 扩展能力模块状态描述 */
export interface FeatureModuleDescriptor {
  id: string;
  name: string;
  status: "active" | "preview" | "planned";
  description: string;
  settingsSection?: SettingsSection;
}

/** 新版 Studio 设置窗口侧边栏分组清单（顺序固定） */
export const STUDIO_NAV_GROUPS: StudioNavGroup[] = [
  { id: "character", label: "当前角色" },
  { id: "workspace", label: "陪伴体验" },
  { id: "system", label: "系统" },
];

/**
 * 新版 Studio 设置窗口一级工作区清单（6 个紧凑工作区；专属功能动态插在角色库后）
 */
export const STUDIO_NAV_ITEMS: StudioNavItem[] = [
  {
    id: "pets",
    group: "character",
    label: "角色库",
    subtitle: "按作品系列浏览、检索并切换当前桌面陪伴角色",
  },
  {
    id: "appearance",
    group: "workspace",
    label: "外观与窗口",
    subtitle: "调节当前角色的缩放与透明度，管理置顶、鼠标穿透、游戏兼容与位置锁定",
  },
  {
    id: "behavior",
    group: "workspace",
    label: "行为与互动",
    subtitle: "配置桌面自主漫步、台词气泡、自动打盹、触碰反馈与空闲主动搭话",
  },
  {
    id: "llm",
    group: "workspace",
    label: "AI 与人设",
    subtitle: "配置大模型接口参数、查看屏幕权限、测试连通性与管理按角色隔离的人设",
  },
  {
    id: "shortcuts",
    group: "workspace",
    label: "快捷键",
    subtitle: "自定义全局快捷键，随时唤出宠物、开关穿透或打开 AI 对话",
  },
  {
    id: "general",
    group: "system",
    label: "通用与维护",
    subtitle: "管理开机启动、静默启动、位置记忆、版本与配置路径，以及恢复默认与安全退出",
  },
];

/** 设置窗口一级导航清单（顺序固定） */
export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  {
    id: "general",
    label: "常规",
    subtitle: "管理开机启动、托盘行为、桌面位置记忆与快捷控制",
  },
  {
    id: "pets",
    label: "角色库",
    subtitle: "按作品系列浏览、检索并切换当前桌面陪伴角色",
  },
  {
    id: "appearance",
    label: "外观",
    subtitle: "调节当前角色的桌面缩放尺寸、透明度与朝向表现",
  },
  {
    id: "window",
    label: "窗口",
    subtitle: "管理窗口置顶、鼠标穿透、游戏兼容模式与防抢焦点策略",
  },
  {
    id: "behavior",
    label: "行为与互动",
    subtitle: "配置桌面自主漫步、台词气泡停留时长、自动打盹、触碰反馈与空闲主动搭话",
  },
  {
    id: "shortcuts",
    label: "快捷键",
    subtitle: "自定义全局快捷键，随时唤出宠物、开关穿透或打开 AI 对话",
  },
  {
    id: "llm",
    label: "AI 对话",
    subtitle: "配置大模型接口参数、测试连通性与管理当前角色人设",
  },
  {
    id: "about",
    label: "关于与维护",
    subtitle: "查看版本信息、本机配置文件路径及恢复默认设置",
  },
];

/** 平台能力与可扩展模块注册清单 */
export const FEATURE_MODULES: FeatureModuleDescriptor[] = [
  {
    id: "pet-catalog",
    name: "多角色分类角色库",
    status: "active",
    description: "基于目录清单与独立角色资源包驱动角色切换、分类筛选与关键词搜索。",
    settingsSection: "pets",
  },
  {
    id: "auto-walk",
    name: "桌面自主漫步",
    status: "active",
    description: "支持工作区边界识别、自动转向镜像及与打盹状态机协同调度。",
    settingsSection: "behavior",
  },
  {
    id: "llm-companion",
    name: "AI 大模型对话配置",
    status: "active",
    description: "已接入流式 AI 对话独立窗口、接口连通性测试，以及按角色隔离的对话历史与人设管理。",
    settingsSection: "llm",
  },
  {
    id: "advanced-renderers",
    name: "序列帧 / Live2D 扩展槽位",
    status: "planned",
    description: "已预留 renderer 渲染分发与状态机解耦接口，后续可无缝接入序列帧或 Live2D 模型。",
    settingsSection: "appearance",
  },
];

// 分区合法性校验下放到 `petFeatures.ts`：那里同时掌握公共分区与
// 按角色动态生成的 `feature:<id>` 分区，避免同一套规则在多个文件里各写一遍。

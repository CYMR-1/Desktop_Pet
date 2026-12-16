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
 * 新版 Studio 设置窗口一级工作区清单（9 个工作区；专属功能动态插在陪伴档案后）
 */
export const STUDIO_NAV_ITEMS: StudioNavItem[] = [
  {
    id: "pets",
    group: "character",
    label: "角色库",
    subtitle: "浏览、筛选并切换桌面陪伴角色",
  },
  {
    id: "companion",
    group: "character",
    label: "陪伴档案",
    subtitle: "查看相伴历程、亲密阶段、成长徽章与解锁彩蛋台词",
  },
  {
    id: "appearance",
    group: "workspace",
    label: "外观与窗口",
    subtitle: "调节主题、缩放、透明度、窗口置顶、穿透与游戏兼容",
  },
  {
    id: "behavior",
    group: "workspace",
    label: "行为与互动",
    subtitle: "配置桌面漫步、台词气泡、打盹与互动反馈",
  },
  {
    id: "reminders",
    group: "workspace",
    label: "提醒与联动",
    subtitle: "管理轻量互动音效、日常陪伴提醒、桌面倒计时与后续联动",
  },
  {
    id: "llm",
    group: "workspace",
    label: "AI 与人设",
    subtitle: "配置大模型接口、看屏权限与角色专属人设",
  },
  {
    id: "shortcuts",
    group: "workspace",
    label: "快捷键",
    subtitle: "自定义全局快捷键以快速控制宠物或对话",
  },
  {
    id: "general",
    group: "system",
    label: "通用与维护",
    subtitle: "管理启动项、位置记忆、配置路径与维护操作",
  },
  {
    id: "about",
    group: "system",
    label: "关于",
    subtitle: "查看应用版本、检查更新与项目链接",
  },
];

/** 设置窗口一级导航清单（顺序固定） */
export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  {
    id: "general",
    label: "常规",
    subtitle: "管理开机启动、托盘行为与桌面位置记忆",
  },
  {
    id: "pets",
    label: "角色库",
    subtitle: "浏览、筛选并切换桌面陪伴角色",
  },
  {
    id: "companion",
    label: "陪伴档案",
    subtitle: "查看相伴历程、亲密阶段与成长里程碑",
  },
  {
    id: "appearance",
    label: "外观",
    subtitle: "调节桌面缩放尺寸、透明度与朝向表现",
  },
  {
    id: "window",
    label: "窗口",
    subtitle: "管理窗口置顶、鼠标穿透与游戏兼容模式",
  },
  {
    id: "behavior",
    label: "行为与互动",
    subtitle: "配置桌面漫步、台词气泡、打盹与互动反馈",
  },
  {
    id: "reminders",
    label: "提醒与联动",
    subtitle: "管理轻量互动音效、日常提醒与桌面倒计时",
  },
  {
    id: "shortcuts",
    label: "快捷键",
    subtitle: "自定义全局快捷键以快速控制宠物或对话",
  },
  {
    id: "llm",
    label: "AI 对话",
    subtitle: "配置大模型接口参数、测试连通性与角色人设",
  },
  {
    id: "about",
    label: "关于与维护",
    subtitle: "查看版本、配置文件路径及恢复默认设置",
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

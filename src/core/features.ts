import type { SettingsSection } from "./types";

/** 设置窗口侧边栏导航项配置 */
export interface SettingsNavItem {
  id: SettingsSection;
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

const VALID_SETTINGS_SECTION_SET = new Set<SettingsSection>(
  SETTINGS_NAV_ITEMS.map((item) => item.id)
);

/** 校验给定字符串是否为合法设置分区标识 */
export function isValidSettingsSection(
  value: string | null | undefined
): value is SettingsSection {
  return typeof value === "string" && VALID_SETTINGS_SECTION_SET.has(value as SettingsSection);
}

import type { ShortcutActionId } from "../../core/types";

/** 单个全局快捷键动作的展示元数据 */
export interface ShortcutItemMeta {
  action: ShortcutActionId;
  label: string;
  description: string;
}

/** 全部快捷键动作（顺序即设置页渲染顺序） */
export const SHORTCUT_ITEMS: ShortcutItemMeta[] = [
  {
    action: "toggleVisibility",
    label: "显示 / 隐藏宠物",
    description: "快速显示桌面宠物或将其隐藏到系统托盘",
  },
  {
    action: "togglePassthrough",
    label: "锁定鼠标穿透",
    description: "切换宠物窗口是否忽略鼠标点击（穿透期间仍可用快捷键还原）",
  },
  {
    action: "toggleAlwaysOnTop",
    label: "窗口置顶",
    description: "切换宠物窗口是否始终悬浮在其它窗口之上",
  },
  {
    action: "toggleAutoWalk",
    label: "桌面自主漫步",
    description: "开关宠物的自主漫步行为",
  },
  {
    action: "openChat",
    label: "AI 对话",
    description: "呼出独立 AI 对话窗口",
  },
  {
    action: "openSettings",
    label: "打开设置",
    description: "呼出设置窗口",
  },
];
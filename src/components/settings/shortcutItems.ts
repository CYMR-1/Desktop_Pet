import type { ShortcutActionId, ShortcutStatusItem } from "../../core/types";

/** 单个全局快捷键动作的展示元数据 */
export interface ShortcutItemMeta {
  action: ShortcutActionId;
  label: string;
  description: string;
  /** 所属角色专属功能 ID；缺省表示所有角色共享的公共快捷键 */
  featureId?: string;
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
  {
    action: "togglePixelForm",
    label: "手动切换形态",
    description: "在人形与像素小人形态之间立即切换（仅支持像素形态的角色生效）",
    featureId: "pixel-form",
  },
  {
    action: "togglePixelFlight",
    label: "手动控制飞行",
    description: "在像素形态下手动触发起飞巡航或降落回待机（仅支持像素形态的角色生效）",
    featureId: "pixel-form",
  },
];

/** 按当前角色激活的功能列表筛选生效中的快捷键项 */
export function getActiveShortcutItems(
  activeFeatureIds?: readonly string[]
): ShortcutItemMeta[] {
  if (activeFeatureIds === undefined) {
    return SHORTCUT_ITEMS;
  }
  const activeSet = new Set(activeFeatureIds);
  return SHORTCUT_ITEMS.filter(
    (item) => !item.featureId || activeSet.has(item.featureId)
  );
}

/** 计算单项快捷键行尾的状态徽章文案与样式 */
export function getShortcutStatusBadge(params: {
  enabled: boolean;
  binding: string;
  statusItem?: ShortcutStatusItem;
  conflictLabel?: string | null;
  paused: boolean;
}): { text: string; className: string } {
  const { enabled, binding, statusItem, conflictLabel, paused } = params;
  if (!enabled) {
    return { text: "总开关已关闭", className: "shortcut-status-badge" };
  }
  if (conflictLabel) {
    return { text: "存在冲突", className: "shortcut-status-badge is-error" };
  }
  if (!binding.trim()) {
    return { text: "未设置", className: "shortcut-status-badge" };
  }
  if (statusItem?.registered) {
    return { text: "已生效", className: "shortcut-status-badge is-ok" };
  }
  if (statusItem?.error) {
    return { text: "注册失败", className: "shortcut-status-badge is-error" };
  }
  if (statusItem || paused) {
    return { text: "已暂停", className: "shortcut-status-badge" };
  }
  return { text: "未设置", className: "shortcut-status-badge" };
}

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
    description: "显示或隐藏桌面宠物",
  },
  {
    action: "togglePassthrough",
    label: "锁定鼠标穿透",
    description: "切换鼠标穿透锁定（穿透期间可用快捷键还原）",
  },
  {
    action: "toggleAlwaysOnTop",
    label: "窗口置顶",
    description: "切换宠物窗口是否置顶显示",
  },
  {
    action: "toggleAutoWalk",
    label: "桌面自主漫步",
    description: "开关桌面自主漫步",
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
    description: "立即在人形与像素形态间切换",
    featureId: "pixel-form",
  },
  {
    action: "togglePixelFlight",
    label: "手动控制飞行",
    description: "在像素形态下手动起飞或降落",
    featureId: "pixel-form",
  },
  {
    action: "ringFrostBell",
    label: "摇铃求取护符",
    description: "摇动岁主遗物「铃」求取今日祈福护符",
    featureId: "frost-bell",
  },
  {
    action: "toggleFrostFocus",
    label: "开关凝霜守望",
    description: "开始或结束当前角色的「凝霜守望」倒计时",
    featureId: "frost-bell",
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

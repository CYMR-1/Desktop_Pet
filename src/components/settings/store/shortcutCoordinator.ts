import {
  SHORTCUT_ITEMS,
  getActiveShortcutItems,
  type ShortcutItemMeta,
} from "../shortcutItems";
import type {
  ShortcutActionId,
  ShortcutBindings,
  ShortcutStatusItem,
} from "../../../core/types";

function canonicalModifierName(token: string): string | null {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
      return "Ctrl";
    case "alt":
    case "option":
      return "Alt";
    case "shift":
      return "Shift";
    case "super":
    case "meta":
    case "win":
    case "cmd":
    case "command":
      return "Super";
    default:
      return null;
  }
}

/** 将快捷键字符串规范化为统一的 `Ctrl+Alt+Shift+Super+Key` 形式用于冲突比对 */
export function normalizeShortcutForConflict(accelerator: string): string {
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return "";
  }

  const modifierSet = new Set<string>();
  const primaryKeys: string[] = [];

  for (const part of parts) {
    const canonicalMod = canonicalModifierName(part);
    if (canonicalMod) {
      modifierSet.add(canonicalMod);
    } else {
      primaryKeys.push(part.toUpperCase());
    }
  }

  const orderedModifiers = ["Ctrl", "Alt", "Shift", "Super"].filter((mod) =>
    modifierSet.has(mod)
  );
  return [...orderedModifiers, ...primaryKeys].join("+");
}

/** 检测快捷键映射表中的跨动作重复绑定（仅比对当前角色生效的动作） */
export function findDuplicateShortcutConflicts(
  bindings: ShortcutBindings,
  activeFeatureIds?: readonly string[]
): Partial<Record<ShortcutActionId, string>> {
  const activeItems = getActiveShortcutItems(activeFeatureIds);
  const conflicts: Partial<Record<ShortcutActionId, string>> = {};
  for (const item of activeItems) {
    const current = normalizeShortcutForConflict(bindings[item.action] ?? "");
    if (!current) {
      continue;
    }
    const conflictOther = activeItems.find(
      (other) =>
        other.action !== item.action &&
        normalizeShortcutForConflict(bindings[other.action] ?? "") === current
    );
    if (conflictOther) {
      conflicts[item.action] = conflictOther.label;
    }
  }
  return conflicts;
}

/** 检查单个动作的新组合键是否与其他当前生效动作冲突 */
export function findShortcutConflict(
  action: ShortcutActionId,
  candidate: string,
  bindings: ShortcutBindings,
  activeFeatureIds?: readonly string[]
): ShortcutItemMeta | null {
  const normalized = normalizeShortcutForConflict(candidate.trim());
  if (!normalized) {
    return null;
  }
  const activeItems = getActiveShortcutItems(activeFeatureIds);
  return (
    activeItems.find(
      (item) =>
        item.action !== action &&
        normalizeShortcutForConflict(bindings[item.action] ?? "") === normalized
    ) ?? null
  );
}

/** 校验并生成保留原始大小写的单条快捷键绑定更新结果 */
export function resolveShortcutBindingUpdate(
  action: ShortcutActionId,
  nextValue: string,
  bindings: ShortcutBindings,
  activeFeatureIds?: readonly string[]
):
  | { ok: true; value: string; nextBindings: ShortcutBindings }
  | { ok: false; conflictLabel: string } {
  const trimmed = nextValue.trim();
  const conflictItem = findShortcutConflict(
    action,
    trimmed,
    bindings,
    activeFeatureIds
  );
  if (conflictItem) {
    return { ok: false, conflictLabel: conflictItem.label };
  }
  return {
    ok: true,
    value: trimmed,
    nextBindings: {
      ...bindings,
      [action]: trimmed,
    },
  };
}

/** 按 `action + combo + generation` 索引的快捷键运行时状态记录 */
export interface ShortcutStatusRecord {
  action: ShortcutActionId;
  normalizedCombo: string;
  generation: number;
  item: ShortcutStatusItem;
}

export interface ShortcutCoordinatorTransport {
  getShortcutStatuses: () => Promise<ShortcutStatusItem[]>;
  setShortcutsPaused: (paused: boolean) => Promise<ShortcutStatusItem[]>;
}

export interface ShortcutCoordinatorState {
  paused: boolean;
  resumeFailed: boolean;
  pauseError: string | null;
  generation: number;
  recordingActions: ShortcutActionId[];
  statusRecords: Partial<Record<ShortcutActionId, ShortcutStatusRecord>>;
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return fallback;
}

/**
 * 纯 TS 快捷键串行暂停/恢复协调器
 *
 * - 串行执行 `setShortcutsPaused(true/false)`，消除快速开始/失焦取消时的乱序竞争；
 * - 恢复失败时保留 `resumeFailed: true` 可重试态，避免界面与底层热键状态失步；
 * - 状态表按 `action + combo + generation` 匹配，避免旧组合键状态污染新绑定的徽章。
 */
export class ShortcutPauseCoordinator {
  private readonly transport: ShortcutCoordinatorTransport;
  private readonly activeRecording = new Set<ShortcutActionId>();
  private paused = false;
  private resumeFailed = false;
  private pauseError: string | null = null;
  private generation = 1;
  private statusRecords: Partial<Record<ShortcutActionId, ShortcutStatusRecord>> = {};
  private serialQueue: Promise<void> = Promise.resolve();
  private disposed = false;
  private mountToken = 0;
  private readonly listeners = new Set<() => void>();
  private cachedState: ShortcutCoordinatorState;

  constructor(transport: ShortcutCoordinatorTransport) {
    this.transport = transport;
    this.cachedState = this.buildState();
  }

  getState = (): ShortcutCoordinatorState => {
    return this.cachedState;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 标记协调器重新进入活跃挂载态（兼容 React StrictMode 重挂载），返回本轮挂载令牌 */
  revive(): number {
    this.mountToken += 1;
    this.disposed = false;
    return this.mountToken;
  }

  /** 释放协调器；若传入挂载令牌，仅当仍匹配当前最新挂载周期时才执行置位 */
  dispose(token?: number): void {
    if (token !== undefined && token !== this.mountToken) {
      return;
    }
    this.disposed = true;
    this.activeRecording.clear();
  }

  /** 绑定或总开关变更时递增代数，令在途的旧状态查询结果失效 */
  bumpGeneration(): void {
    this.generation += 1;
    this.emitChange();
  }

  /** 按 `action + combo + generation` 从记录表中匹配当前绑定对应的状态 */
  matchStatuses(
    bindings: ShortcutBindings
  ): Partial<Record<ShortcutActionId, ShortcutStatusItem>> {
    const matched: Partial<Record<ShortcutActionId, ShortcutStatusItem>> = {};
    for (const item of SHORTCUT_ITEMS) {
      const record = this.statusRecords[item.action];
      if (!record) {
        continue;
      }
      const currentCombo = normalizeShortcutForConflict(bindings[item.action] ?? "");
      if (record.normalizedCombo === currentCombo && record.generation <= this.generation) {
        matched[item.action] = record.item;
      }
    }
    return matched;
  }

  /** 刷新全部快捷键注册状态（按代次防覆盖） */
  async refreshStatuses(): Promise<void> {
    const reqGen = this.generation;
    try {
      const list = await this.transport.getShortcutStatuses();
      if (this.disposed || reqGen !== this.generation) {
        return;
      }
      this.applyStatusList(list, reqGen);
      this.emitChange();
    } catch {
      // 忽略查询失败，保留上次已知状态
    }
  }

  /** 进入或退出某个动作的快捷键录制（串行调用 `setShortcutsPaused`） */
  setRecording(action: ShortcutActionId, recording: boolean): Promise<boolean> {
    if (recording) {
      this.activeRecording.add(action);
    } else {
      this.activeRecording.delete(action);
    }
    this.generation += 1;
    const targetGen = this.generation;
    this.emitChange();

    return this.enqueueReconcile(action, recording, targetGen);
  }

  /** 切离快捷键分区或窗口卸载时恢复监听（失败保留 `resumeFailed` 可重试态） */
  restoreIfPaused(): Promise<boolean> {
    this.activeRecording.clear();
    if (!this.paused && !this.resumeFailed) {
      this.emitChange();
      return Promise.resolve(true);
    }
    this.generation += 1;
    const targetGen = this.generation;
    this.emitChange();
    return this.enqueueReconcile(null, false, targetGen);
  }

  /** 重试恢复全局快捷键监听 */
  retryResume(): Promise<boolean> {
    this.generation += 1;
    const targetGen = this.generation;
    this.emitChange();
    return this.enqueueReconcile(null, false, targetGen);
  }

  private enqueueReconcile(
    triggerAction: ShortcutActionId | null,
    wasStarting: boolean,
    targetGen: number
  ): Promise<boolean> {
    const task = this.serialQueue.then(async (): Promise<boolean> => {
      if (this.disposed) {
        return false;
      }
      const desiredPaused = this.activeRecording.size > 0;
      if (desiredPaused === this.paused && !this.resumeFailed) {
        return true;
      }

      try {
        const list = await this.transport.setShortcutsPaused(desiredPaused);
        this.paused = desiredPaused;
        this.resumeFailed = false;
        this.pauseError = null;
        this.applyStatusList(list, Math.max(targetGen, this.generation));
        this.emitChange();
        return true;
      } catch (error) {
        if (wasStarting && triggerAction !== null) {
          this.activeRecording.delete(triggerAction);
        }
        const fallback = desiredPaused
          ? "暂停全局快捷键失败，请重试"
          : "恢复全局快捷键失败，请重试";
        this.pauseError = toErrorMessage(error, fallback);
        if (!desiredPaused) {
          this.resumeFailed = true;
        }
        this.emitChange();
        return false;
      }
    });

    this.serialQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private applyStatusList(list: ShortcutStatusItem[], gen: number): void {
    const nextRecords: Partial<Record<ShortcutActionId, ShortcutStatusRecord>> = {
      ...this.statusRecords,
    };
    for (const item of list) {
      nextRecords[item.action] = {
        action: item.action,
        normalizedCombo: normalizeShortcutForConflict(item.accelerator ?? ""),
        generation: gen,
        item,
      };
    }
    this.statusRecords = nextRecords;
  }

  private buildState(): ShortcutCoordinatorState {
    return {
      paused: this.paused,
      resumeFailed: this.resumeFailed,
      pauseError: this.pauseError,
      generation: this.generation,
      recordingActions: Array.from(this.activeRecording),
      statusRecords: this.statusRecords,
    };
  }

  private emitChange(): void {
    this.cachedState = this.buildState();
    for (const listener of this.listeners) {
      listener();
    }
  }
}

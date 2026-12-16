import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AppSettingsPatch,
  type PetFeatureSettingsUpdate,
  type PetId,
  type SettingsPayload,
} from "../../../core/types";

/** 保存状态机可观测状态 */
export type SettingsSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

/** 串行即时通道中的操作类型 */
export type ImmediateOpKind =
  | { type: "setCurrentPet"; petId: PetId }
  | { type: "patchAutoStart"; enabled: boolean }
  | {
      type: "patchPetFeature";
      ownerPetId: PetId;
      featureId: string;
      patch: Record<string, unknown>;
    };

/** 串行即时通道排队项 */
export interface PendingImmediateOp {
  id: number;
  generation: number;
  status: "queued" | "inFlight";
  kind: ImmediateOpKind;
}

/** 可重试的最近一次失败操作 */
export type RetryableFailedOp =
  | { type: "debounced"; patch: AppSettingsPatch }
  | ImmediateOpKind;

/** 传输层依赖注入接口（便于单测使用假 Promise 与假时钟覆盖并发时序） */
export interface SettingsSaveEngineTransport {
  fetchInitial: () => Promise<SettingsPayload>;
  patchSettings: (patch: AppSettingsPatch) => Promise<AppSettings>;
  setCurrentPet: (petId: PetId) => Promise<AppSettings>;
  patchAutoStart?: (enabled: boolean) => Promise<AppSettings>;
  patchPetFeature: (update: PetFeatureSettingsUpdate) => Promise<AppSettings>;
  resetSettings: () => Promise<AppSettings>;
  subscribeSettingsChanged: (
    onChange: (settings: AppSettings) => void
  ) => Promise<() => void> | (() => void);
  exitApp: () => Promise<void>;
}

/** 保存引擎构造选项 */
export interface SettingsSaveEngineOptions {
  debounceMs?: number;
  savedIndicatorMs?: number;
  initialSettings?: AppSettings;
  defaultAppVersion?: string;
}

/** 对外投影的设置会话快照 */
export interface SettingsEngineState {
  /** 合成了在途补丁与排队补丁的视图设置（UI 唯一消费源） */
  settings: AppSettings;
  /** 最近一次经 revision 校验确认的服务端快照 */
  serverSettings: AppSettings;
  appVersion: string;
  configPath: string;
  loadWarning: string | null;
  saveStatus: SettingsSaveStatus;
  lastError: string | null;
  canRetry: boolean;
  initialized: boolean;
  hasServerSnapshot: boolean;
}

type FeatureMap = Record<string, Record<string, unknown>>;

function cloneFeatureMap(source: FeatureMap | undefined): FeatureMap {
  if (!source) {
    return {};
  }
  const cloned: FeatureMap = {};
  for (const [featureId, fields] of Object.entries(source)) {
    cloned[featureId] = { ...fields };
  }
  return cloned;
}

function mergeNestedSlice<T extends object>(
  older: Partial<T> | undefined,
  newer: Partial<T> | undefined
): Partial<T> | undefined {
  if (older && newer) {
    return { ...older, ...newer };
  }
  if (newer) {
    return { ...newer };
  }
  if (older) {
    return { ...older };
  }
  return undefined;
}

function mergeAppSettingsPatch(
  base: AppSettings,
  patch: AppSettingsPatch | null | undefined
): AppSettings {
  if (!patch) {
    return base;
  }
  return {
    ...base,
    ...patch,
    shortcuts: patch.shortcuts
      ? {
          ...base.shortcuts,
          ...patch.shortcuts,
          bindings: {
            ...base.shortcuts.bindings,
            ...(patch.shortcuts.bindings ?? {}),
          },
        }
      : base.shortcuts,
    sound: patch.sound
      ? {
          ...base.sound,
          ...patch.sound,
        }
      : base.sound,
    reminders: patch.reminders
      ? {
          ...base.reminders,
          ...patch.reminders,
        }
      : base.reminders,
    companion: patch.companion
      ? {
          ...base.companion,
          ...patch.companion,
        }
      : base.companion,
    context: patch.context
      ? {
          ...base.context,
          ...patch.context,
        }
      : base.context,
  };
}

function mergeDebouncedPatches(
  older: AppSettingsPatch | null,
  newer: AppSettingsPatch
): AppSettingsPatch {
  if (!older) {
    return {
      ...newer,
      ...(newer.shortcuts
        ? {
            shortcuts: {
              ...newer.shortcuts,
              bindings: { ...newer.shortcuts.bindings },
            },
          }
        : {}),
      ...(newer.sound ? { sound: { ...newer.sound } } : {}),
      ...(newer.reminders ? { reminders: { ...newer.reminders } } : {}),
      ...(newer.companion ? { companion: { ...newer.companion } } : {}),
    };
  }
  const mergedShortcuts =
    newer.shortcuts && older.shortcuts
      ? {
          enabled: newer.shortcuts.enabled,
          bindings: {
            ...older.shortcuts.bindings,
            ...newer.shortcuts.bindings,
          },
        }
      : newer.shortcuts
        ? {
            enabled: newer.shortcuts.enabled,
            bindings: { ...newer.shortcuts.bindings },
          }
        : older.shortcuts
          ? {
              enabled: older.shortcuts.enabled,
              bindings: { ...older.shortcuts.bindings },
            }
          : undefined;
  const mergedSound = mergeNestedSlice(older.sound, newer.sound);
  const mergedReminders = mergeNestedSlice(older.reminders, newer.reminders);
  const mergedCompanion = mergeNestedSlice(older.companion, newer.companion);
  const mergedContext = mergeNestedSlice(older.context, newer.context);
  return {
    ...older,
    ...newer,
    ...(mergedShortcuts ? { shortcuts: mergedShortcuts } : {}),
    ...(mergedSound ? { sound: mergedSound } : {}),
    ...(mergedReminders ? { reminders: mergedReminders } : {}),
    ...(mergedCompanion ? { companion: mergedCompanion } : {}),
    ...(mergedContext ? { context: mergedContext } : {}),
  };
}

function hasPatchKeys(patch: AppSettingsPatch | null): patch is AppSettingsPatch {
  return patch !== null && Object.keys(patch).length > 0;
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
 * 纯函数视图投影：将服务端快照、在途补丁、排队补丁与串行即时操作合成为唯一 UI 视图
 *
 * 合并顺序严格遵循时序：
 * `serverSnapshot -> inFlightPatch -> queuedPatch -> pendingImmediateOps`
 * 从而彻底消除在途期间收到旧版或局部广播（如位置落盘）时的滑块回跳闪烁。
 */
export function projectViewSettings(
  serverSnapshot: AppSettings,
  queuedPatch: AppSettingsPatch | null,
  inFlightPatch: AppSettingsPatch | null,
  pendingImmediateOps: readonly PendingImmediateOp[],
  featurePreviewCache: Record<PetId, FeatureMap> = {}
): AppSettings {
  let view = mergeAppSettingsPatch(serverSnapshot, inFlightPatch);
  view = mergeAppSettingsPatch(view, queuedPatch);

  for (const op of pendingImmediateOps) {
    if (op.kind.type === "setCurrentPet") {
      const nextPetId = op.kind.petId;
      if (view.petId !== nextPetId) {
        view = {
          ...view,
          petId: nextPetId,
          // 切角瞬间按目标角色缓存切换专属功能切片，防止旧角色数据短暂闪现
          petFeatures: cloneFeatureMap(featurePreviewCache[nextPetId]),
        };
      }
    } else if (op.kind.type === "patchAutoStart") {
      view = {
        ...view,
        autoStart: op.kind.enabled,
      };
    } else if (op.kind.type === "patchPetFeature") {
      if (view.petId === op.kind.ownerPetId) {
        const nextFeatures = cloneFeatureMap(view.petFeatures);
        nextFeatures[op.kind.featureId] = {
          ...(nextFeatures[op.kind.featureId] ?? {}),
          ...op.kind.patch,
        };
        view = {
          ...view,
          petFeatures: nextFeatures,
        };
      }
    }
  }

  return view;
}

/**
 * 纯 TypeScript 并发设置会话与三通道保存引擎
 *
 * 通道 1（防抖增量）：双缓冲 `queuedPatch` + `inFlightPatch`，默认 120ms 合并提交；
 * 通道 2（串行即时）：`setCurrentPet`、`patchAutoStart`、`patchPetFeature` 严格串行；
 * 通道 3（事务草稿）：由 `useLlmDraftController` 独立管理，回执经 `applyServerSnapshot` 汇入。
 */
export class SettingsSaveEngine {
  private readonly transport: SettingsSaveEngineTransport;
  private readonly debounceMs: number;
  private readonly savedIndicatorMs: number;

  private serverSnapshot: AppSettings;
  private queuedPatch: AppSettingsPatch | null = null;
  private inFlightPatch: AppSettingsPatch | null = null;
  private pendingImmediateOps: PendingImmediateOp[] = [];
  private featurePreviewCache: Record<PetId, FeatureMap> = {};

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private savedTimer: ReturnType<typeof setTimeout> | null = null;
  private debouncedPromise: Promise<void> | null = null;
  private serialPromise: Promise<void> | null = null;

  private nextOpId = 1;
  private sessionGeneration = 1;
  private disposed = false;
  private resetting = false;
  private justSaved = false;

  private appVersion: string;
  private configPath = "";
  private loadWarning: string | null = null;
  private lastError: string | null = null;
  private lastFailedOp: RetryableFailedOp | null = null;
  private initialized = false;
  private hasServerSnapshot = false;

  private unlistenSettingsChanged: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private cachedState: SettingsEngineState;

  constructor(
    transport: SettingsSaveEngineTransport,
    options: SettingsSaveEngineOptions = {}
  ) {
    this.transport = transport;
    this.debounceMs = options.debounceMs ?? 120;
    this.savedIndicatorMs = options.savedIndicatorMs ?? 1800;
    this.serverSnapshot = options.initialSettings ?? DEFAULT_APP_SETTINGS;
    this.appVersion = options.defaultAppVersion ?? "0.20.0";
    this.featurePreviewCache[this.serverSnapshot.petId] = cloneFeatureMap(
      this.serverSnapshot.petFeatures
    );
    this.cachedState = this.buildState();
  }

  /** 读取当前不可变会话快照（可直接用于 `useSyncExternalStore`） */
  getState = (): SettingsEngineState => {
    return this.cachedState;
  };

  /** 订阅状态变更 */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 初始化加载配置并订阅后端广播（支持 React StrictMode 卸载后重新挂载复用） */
  async initialize(): Promise<void> {
    this.disposed = false;
    this.sessionGeneration += 1;
    const gen = this.sessionGeneration;
    try {
      const unlisten = await this.transport.subscribeSettingsChanged((incoming) => {
        if (!this.disposed) {
          this.applyServerSnapshot(incoming);
        }
      });
      if (this.disposed) {
        unlisten();
      } else {
        this.unlistenSettingsChanged?.();
        this.unlistenSettingsChanged = unlisten;
      }
    } catch {
      // 监听注册失败时不阻断初始配置读取
    }

    try {
      const payload = await this.transport.fetchInitial();
      if (this.disposed || gen !== this.sessionGeneration) {
        return;
      }
      this.appVersion = payload.appVersion;
      this.configPath = payload.configPath;
      this.loadWarning = payload.loadWarning ?? null;
      this.initialized = true;
      this.hasServerSnapshot = true;
      this.applyServerSnapshot(payload.settings);
    } catch (error) {
      if (this.disposed) {
        return;
      }
      const reason = toErrorMessage(error, "未知错误");
      this.loadWarning = `读取本机配置失败，界面当前展示的是默认值：${reason}`;
      this.initialized = true;
      this.emitChange();
    }
  }

  /** 释放定时器与事件订阅 */
  dispose(): void {
    this.disposed = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.clearSavedTimer();
    this.unlistenSettingsChanged?.();
    this.unlistenSettingsChanged = null;
  }

  /**
   * 唯一的服务端快照汇入口
   *
   * 仅当 `snapshot.revision >= serverSnapshot.revision` 时接受更新，
   * 随后重新合成视图并通知订阅方。
   */
  applyServerSnapshot(snapshot: AppSettings): boolean {
    if (snapshot.revision < this.serverSnapshot.revision) {
      return false;
    }
    this.serverSnapshot = snapshot;
    this.hasServerSnapshot = true;
    this.featurePreviewCache[snapshot.petId] = cloneFeatureMap(snapshot.petFeatures);
    this.emitChange();
    return true;
  }

  /** 清除顶部加载告警 */
  dismissLoadWarning(): void {
    if (this.loadWarning === null) {
      return;
    }
    this.loadWarning = null;
    this.emitChange();
  }

  /**
   * 智能分发增量设置补丁：
   * `petId` 与 `autoStart` 自动分流至串行即时通道，其余字段进入 120ms 防抖通道。
   */
  updateSettings(patch: AppSettingsPatch): void {
    const { petId, autoStart, ...debouncedFields } = patch;

    if (hasPatchKeys(debouncedFields)) {
      this.patchDebounced(debouncedFields);
    }
    if (petId !== undefined) {
      void this.setCurrentPet(petId);
    }
    if (autoStart !== undefined) {
      void this.patchAutoStart(autoStart);
    }
  }

  /** 通道 1：向 120ms 防抖增量通道写入普通字段 */
  patchDebounced(patch: AppSettingsPatch): void {
    if (!hasPatchKeys(patch)) {
      return;
    }
    this.clearSavedTimer();
    this.justSaved = false;
    this.lastError = null;
    this.queuedPatch = mergeDebouncedPatches(this.queuedPatch, patch);

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.drainDebounced();
    }, this.debounceMs);

    this.emitChange();
  }

  /** 通道 1（即时刷盘）：写入补丁并立即跳过防抖等待，确保快捷键等改动即刻提交落盘 */
  patchImmediate(patch: AppSettingsPatch): Promise<void> {
    if (!hasPatchKeys(patch)) {
      return Promise.resolve();
    }
    this.patchDebounced(patch);
    return this.flush();
  }

  /** 通道 2：串行即时切换当前宠物角色 */
  setCurrentPet(petId: PetId): Promise<void> {
    if (this.cachedState.settings.petId === petId && !this.hasPendingPetSwitch()) {
      return Promise.resolve();
    }
    return this.enqueueImmediate({ type: "setCurrentPet", petId });
  }

  /** 通道 2：串行即时切换开机自启（失败时不连带回滚防抖通道中的外观/行为设置） */
  patchAutoStart(enabled: boolean): Promise<void> {
    return this.enqueueImmediate({ type: "patchAutoStart", enabled });
  }

  /**
   * 通道 2：串行即时提交角色专属功能补丁
   *
   * 调用方在交互瞬间捕获 `ownerPetId`；引擎据此在视图中做安全乐观更新，
   * 失败时仅撤销该笔操作并保留其余通道改动。
   */
  patchPetFeature(
    ownerPetId: PetId,
    featureId: string,
    patch: Record<string, unknown>
  ): Promise<void> {
    return this.enqueueImmediate({
      type: "patchPetFeature",
      ownerPetId,
      featureId,
      patch: { ...patch },
    });
  }

  /**
   * 立即刷盘并等待当前所有防抖（排队与在途）及串行即时写入全部落盘
   *
   * 供退出程序或关闭设置窗口前调用。
   */
  async flush(): Promise<void> {
    let firstError: unknown = null;
    // 循环等待直到双缓冲防抖队列与串行队列全部排空（期间新入队的也一并等待）
    while (
      hasPatchKeys(this.queuedPatch) ||
      this.debouncedPromise !== null ||
      this.serialPromise !== null ||
      this.pendingImmediateOps.length > 0
    ) {
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      const tasks: Promise<void>[] = [];
      if (hasPatchKeys(this.queuedPatch) && this.debouncedPromise === null) {
        tasks.push(this.drainDebounced());
      } else if (this.debouncedPromise !== null) {
        tasks.push(this.debouncedPromise);
      }
      if (this.serialPromise !== null) {
        tasks.push(this.serialPromise);
      }
      if (tasks.length === 0) {
        break;
      }
      const results = await Promise.allSettled(tasks);
      for (const result of results) {
        if (result.status === "rejected" && firstError === null) {
          firstError = result.reason;
        }
      }
    }

    if (firstError !== null) {
      throw firstError;
    }
  }

  /**
   * 队列屏障：清空尚未发出的防抖与串行排队项，并推进会话代次使在途旧请求过期失效
   */
  abortQueued(): void {
    this.sessionGeneration += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.clearSavedTimer();
    this.queuedPatch = null;
    this.inFlightPatch = null;
    this.pendingImmediateOps = [];
    this.justSaved = false;
    this.lastError = null;
    this.lastFailedOp = null;
    this.emitChange();
  }

  /** 恢复默认设置（先建立队列屏障，再调用后端重置并清理角色预览缓存） */
  async resetSettings(): Promise<AppSettings> {
    this.abortQueued();
    const gen = this.sessionGeneration;
    this.resetting = true;
    this.emitChange();

    try {
      const defaults = await this.transport.resetSettings();
      if (gen !== this.sessionGeneration) {
        return defaults;
      }
      this.serverSnapshot = defaults;
      this.hasServerSnapshot = true;
      this.featurePreviewCache = {
        [defaults.petId]: cloneFeatureMap(defaults.petFeatures),
      };
      this.loadWarning = null;
      this.lastError = null;
      this.lastFailedOp = null;
      this.markJustSaved();
      this.emitChange();
      return defaults;
    } catch (error) {
      if (gen === this.sessionGeneration) {
        this.lastError = toErrorMessage(error, "恢复默认设置失败");
        this.emitChange();
      }
      throw error;
    } finally {
      if (gen === this.sessionGeneration) {
        this.resetting = false;
        this.emitChange();
      }
    }
  }

  /** 重试最近一次失败的写入操作 */
  async retryLastFailed(): Promise<void> {
    const failed = this.lastFailedOp;
    if (!failed) {
      return;
    }
    this.lastFailedOp = null;
    this.lastError = null;
    if (failed.type === "debounced") {
      this.queuedPatch = mergeDebouncedPatches(this.queuedPatch, failed.patch);
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.emitChange();
      await this.drainDebounced();
      return;
    }
    await this.enqueueImmediate(failed);
  }

  /** 刷新全部待落盘写入后安全退出应用 */
  async exitApp(): Promise<void> {
    try {
      await this.flush();
    } catch {
      // 退出流程不能被单次保存失败永久阻塞
    }
    await this.transport.exitApp();
  }

  private hasPendingPetSwitch(): boolean {
    return this.pendingImmediateOps.some((op) => op.kind.type === "setCurrentPet");
  }

  private drainDebounced(): Promise<void> {
    if (this.debouncedPromise !== null) {
      return this.debouncedPromise;
    }
    if (!hasPatchKeys(this.queuedPatch)) {
      return Promise.resolve();
    }

    const run = async (): Promise<void> => {
      while (hasPatchKeys(this.queuedPatch) && this.debounceTimer === null) {
        const gen = this.sessionGeneration;
        const patchToSend = this.queuedPatch;
        this.queuedPatch = null;
        this.inFlightPatch = patchToSend;
        this.justSaved = false;
        this.emitChange();

        try {
          const saved = await this.transport.patchSettings(patchToSend);
          if (gen !== this.sessionGeneration) {
            return;
          }
          this.inFlightPatch = null;
          this.lastError = null;
          if (this.lastFailedOp?.type === "debounced") {
            this.lastFailedOp = null;
          }
          this.applyServerSnapshot(saved);
          if (!hasPatchKeys(this.queuedPatch) && this.pendingImmediateOps.length === 0) {
            this.markJustSaved();
            this.emitChange();
          }
        } catch (error) {
          if (gen !== this.sessionGeneration) {
            return;
          }
          this.inFlightPatch = null;
          this.lastError = toErrorMessage(error, "保存设置失败，请重试");
          this.lastFailedOp = { type: "debounced", patch: patchToSend };
          this.emitChange();
          throw error;
        }
      }
    };

    const promise = run().finally(() => {
      if (this.debouncedPromise === promise) {
        this.debouncedPromise = null;
      }
    });
    this.debouncedPromise = promise;
    return promise;
  }

  private enqueueImmediate(kind: ImmediateOpKind): Promise<void> {
    this.clearSavedTimer();
    this.justSaved = false;
    this.lastError = null;

    const op: PendingImmediateOp = {
      id: this.nextOpId++,
      generation: this.sessionGeneration,
      status: "queued",
      kind,
    };
    this.pendingImmediateOps = [...this.pendingImmediateOps, op];
    this.emitChange();

    const runTask = (): Promise<void> => this.executeImmediateOp(op);
    const currentTask =
      this.serialPromise === null
        ? runTask()
        : this.serialPromise
            .catch(() => {
              // 前序串行任务失败不影响后续排队任务继续执行
            })
            .then(runTask);

    const trackedSerial = currentTask
      .catch(() => {
        // serialPromise 仅用于排队串行与 flush 同步，具体错误由 currentTask 返回给调用方
      })
      .finally(() => {
        if (this.serialPromise === trackedSerial) {
          this.serialPromise = null;
        }
      });

    this.serialPromise = trackedSerial;
    return currentTask;
  }

  private async executeImmediateOp(op: PendingImmediateOp): Promise<void> {
    if (op.generation !== this.sessionGeneration || this.disposed) {
      this.removeImmediateOp(op.id);
      return;
    }

    this.pendingImmediateOps = this.pendingImmediateOps.map((item) =>
      item.id === op.id ? { ...item, status: "inFlight" } : item
    );
    this.emitChange();

    try {
      let saved: AppSettings;
      if (op.kind.type === "setCurrentPet") {
        saved = await this.transport.setCurrentPet(op.kind.petId);
      } else if (op.kind.type === "patchAutoStart") {
        saved = this.transport.patchAutoStart
          ? await this.transport.patchAutoStart(op.kind.enabled)
          : await this.transport.patchSettings({ autoStart: op.kind.enabled });
      } else {
        saved = await this.transport.patchPetFeature({
          ownerPetId: op.kind.ownerPetId,
          featureId: op.kind.featureId,
          patch: op.kind.patch,
        });
      }

      if (op.generation !== this.sessionGeneration || this.disposed) {
        return;
      }

      if (op.kind.type === "patchPetFeature") {
        // 先将已确认的补丁写入所属角色缓存，防止期间已切角导致缓存丢失
        const ownerSlice = cloneFeatureMap(this.featurePreviewCache[op.kind.ownerPetId]);
        ownerSlice[op.kind.featureId] = {
          ...(ownerSlice[op.kind.featureId] ?? {}),
          ...op.kind.patch,
        };
        this.featurePreviewCache[op.kind.ownerPetId] = ownerSlice;
      }

      this.removeImmediateOp(op.id, { skipEmit: true });
      this.lastError = null;
      this.lastFailedOp = null;
      this.applyServerSnapshot(saved);
      if (
        !hasPatchKeys(this.queuedPatch) &&
        this.inFlightPatch === null &&
        this.pendingImmediateOps.length === 0
      ) {
        this.markJustSaved();
        this.emitChange();
      }
    } catch (error) {
      if (op.generation !== this.sessionGeneration || this.disposed) {
        return;
      }
      // 仅撤销当前失败的串行操作，绝不连带回滚防抖通道中的未提交修改
      this.removeImmediateOp(op.id, { skipEmit: true });
      this.lastError = toErrorMessage(error, "保存设置失败，请重试");
      this.lastFailedOp = op.kind;
      this.emitChange();
      throw error;
    }
  }

  private removeImmediateOp(id: number, options?: { skipEmit?: boolean }): void {
    const next = this.pendingImmediateOps.filter((item) => item.id !== id);
    if (next.length === this.pendingImmediateOps.length) {
      return;
    }
    this.pendingImmediateOps = next;
    if (!options?.skipEmit) {
      this.emitChange();
    }
  }

  private markJustSaved(): void {
    this.clearSavedTimer();
    this.justSaved = true;
    this.savedTimer = setTimeout(() => {
      this.savedTimer = null;
      if (!this.disposed && this.justSaved) {
        this.justSaved = false;
        this.emitChange();
      }
    }, this.savedIndicatorMs);
  }

  private clearSavedTimer(): void {
    if (this.savedTimer !== null) {
      clearTimeout(this.savedTimer);
      this.savedTimer = null;
    }
  }

  private computeSaveStatus(): SettingsSaveStatus {
    const hasInFlightImmediate = this.pendingImmediateOps.some(
      (op) => op.status === "inFlight"
    );
    if (this.resetting || this.inFlightPatch !== null || hasInFlightImmediate) {
      return "saving";
    }
    if (hasPatchKeys(this.queuedPatch) || this.pendingImmediateOps.length > 0) {
      return "pending";
    }
    if (this.lastError !== null) {
      return "error";
    }
    if (this.justSaved) {
      return "saved";
    }
    return "idle";
  }

  private buildState(): SettingsEngineState {
    const settings = projectViewSettings(
      this.serverSnapshot,
      this.queuedPatch,
      this.inFlightPatch,
      this.pendingImmediateOps,
      this.featurePreviewCache
    );
    return {
      settings,
      serverSettings: this.serverSnapshot,
      appVersion: this.appVersion,
      configPath: this.configPath,
      loadWarning: this.loadWarning,
      saveStatus: this.computeSaveStatus(),
      lastError: this.lastError,
      canRetry: this.lastFailedOp !== null,
      initialized: this.initialized,
      hasServerSnapshot: this.hasServerSnapshot,
    };
  }

  private emitChange(): void {
    this.cachedState = this.buildState();
    for (const listener of this.listeners) {
      listener();
    }
  }
}

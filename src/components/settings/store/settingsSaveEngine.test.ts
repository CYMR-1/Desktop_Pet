import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AppSettingsPatch,
  type PetFeatureSettingsUpdate,
  type ShortcutStatusItem,
} from "../../../core/types";
import {
  SettingsSaveEngine,
  type SettingsSaveEngineTransport,
} from "./settingsSaveEngine";
import {
  ShortcutPauseCoordinator,
  findDuplicateShortcutConflicts,
  normalizeShortcutForConflict,
  resolveShortcutBindingUpdate,
} from "./shortcutCoordinator";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS,
    revision: 1,
    petId: "aemeath",
    petFeatures: {
      "pixel-form": { autoTransform: true, autoFly: true },
    },
    availableFeatures: ["pixel-form"],
    ...overrides,
  };
}

function createMockEnv(initial: AppSettings = makeSettings()) {
  let serverState = initial;
  let broadcastListener: ((settings: AppSettings) => void) | null = null;

  const patchDeferreds: Array<{
    patch: AppSettingsPatch;
    deferred: ReturnType<typeof createDeferred<AppSettings>>;
  }> = [];
  const autoStartDeferreds: Array<{
    enabled: boolean;
    deferred: ReturnType<typeof createDeferred<AppSettings>>;
  }> = [];
  const featureDeferreds: Array<{
    update: PetFeatureSettingsUpdate;
    deferred: ReturnType<typeof createDeferred<AppSettings>>;
  }> = [];
  const setPetDeferreds: Array<{
    petId: string;
    deferred: ReturnType<typeof createDeferred<AppSettings>>;
  }> = [];

  const transport: SettingsSaveEngineTransport = {
    fetchInitial: vi.fn(async () => ({
      settings: serverState,
      appVersion: "0.19.3",
      configPath: "C:\\mock\\settings.json",
      loadWarning: null,
    })),
    patchSettings: vi.fn((patch: AppSettingsPatch) => {
      const deferred = createDeferred<AppSettings>();
      patchDeferreds.push({ patch, deferred });
      return deferred.promise;
    }),
    setCurrentPet: vi.fn((petId: string) => {
      const deferred = createDeferred<AppSettings>();
      setPetDeferreds.push({ petId, deferred });
      return deferred.promise;
    }),
    patchAutoStart: vi.fn((enabled: boolean) => {
      const deferred = createDeferred<AppSettings>();
      autoStartDeferreds.push({ enabled, deferred });
      return deferred.promise;
    }),
    patchPetFeature: vi.fn((update: PetFeatureSettingsUpdate) => {
      const deferred = createDeferred<AppSettings>();
      featureDeferreds.push({ update, deferred });
      return deferred.promise;
    }),
    resetSettings: vi.fn(async () => {
      serverState = makeSettings({ revision: serverState.revision + 1 });
      return serverState;
    }),
    subscribeSettingsChanged: vi.fn((onChange) => {
      broadcastListener = onChange;
      return () => {
        broadcastListener = null;
      };
    }),
    exitApp: vi.fn(async () => {}),
  };

  return {
    transport,
    patchDeferreds,
    autoStartDeferreds,
    featureDeferreds,
    setPetDeferreds,
    emitBroadcast: (incoming: AppSettings) => {
      broadcastListener?.(incoming);
    },
  };
}

describe("SettingsSaveEngine 并发设置会话与三通道保存引擎", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("1) 防抖补丁在途（inFlightPatch）期间收到低/同 revision 及位置广播不会回跳", async () => {
    const initial = makeSettings({ revision: 5, scale: 1.0, lastX: 100, lastY: 200 });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    // 拖动缩放到 1.5，120ms 后进入 inFlightPatch
    engine.patchDebounced({ scale: 1.5 });
    expect(engine.getState().saveStatus).toBe("pending");
    expect(engine.getState().settings.scale).toBe(1.5);

    vi.advanceTimersByTime(120);
    expect(env.patchDeferreds).toHaveLength(1);
    expect(engine.getState().saveStatus).toBe("saving");
    expect(engine.getState().settings.scale).toBe(1.5);

    // 场景 A：inFlight 期间收到同 revision / 低 revision 的旧位置广播（scale 仍为 1.0）
    env.emitBroadcast(makeSettings({ revision: 5, scale: 1.0, lastX: 300, lastY: 400 }));
    expect(engine.getState().settings.scale).toBe(1.5);
    expect(engine.getState().settings.lastX).toBe(300);

    // 更低 revision 的乱序广播直接被丢弃
    env.emitBroadcast(makeSettings({ revision: 4, scale: 0.8, lastX: 50, lastY: 50 }));
    expect(engine.getState().settings.lastX).toBe(300);
    expect(engine.getState().settings.scale).toBe(1.5);

    // 场景 B：inFlight 期间主窗口拖拽落盘推送更高 revision 的位置广播（scale 仍为旧值 1.0）
    env.emitBroadcast(makeSettings({ revision: 6, scale: 1.0, lastX: 520, lastY: 620 }));
    expect(engine.getState().settings.lastX).toBe(520);
    expect(engine.getState().settings.scale).toBe(1.5);

    // 在途补丁落盘完成
    env.patchDeferreds[0].deferred.resolve(
      makeSettings({ revision: 7, scale: 1.5, lastX: 520, lastY: 620 })
    );
    await vi.runAllTimersAsync();

    expect(engine.getState().settings.scale).toBe(1.5);
    expect(engine.getState().settings.lastX).toBe(520);
    expect(engine.getState().saveStatus).toBe("idle");

    engine.dispose();
  });

  it("2) 串行通道 autoStart 失败不连带回滚防抖通道中的 scale 与 opacity", async () => {
    const initial = makeSettings({ revision: 1, scale: 1.0, opacity: 1.0, autoStart: false });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    // 用户先调滑块（进入防抖队列），紧接着点开「开机自启」（走串行即时通道）
    engine.patchDebounced({ scale: 1.4, opacity: 0.75 });
    const autoStartPromise = engine.patchAutoStart(true).catch((err) => err);

    expect(engine.getState().settings.scale).toBe(1.4);
    expect(engine.getState().settings.opacity).toBe(0.75);
    expect(engine.getState().settings.autoStart).toBe(true);
    expect(env.autoStartDeferreds).toHaveLength(1);

    // 模拟 Windows 注册表写开机自启失败
    env.autoStartDeferreds[0].deferred.reject(new Error("注册表拒绝访问"));
    await autoStartPromise;

    // autoStart 应仅回滚自身，scale 与 opacity 仍保持在待保存队列中不被冲掉
    expect(engine.getState().settings.autoStart).toBe(false);
    expect(engine.getState().settings.scale).toBe(1.4);
    expect(engine.getState().settings.opacity).toBe(0.75);
    expect(engine.getState().lastError).toBe("注册表拒绝访问");
    expect(engine.getState().canRetry).toBe(true);

    // 防抖通道在 120ms 到期后仍正常把 scale/opacity 提交落盘
    vi.advanceTimersByTime(120);
    expect(env.patchDeferreds).toHaveLength(1);
    expect(env.patchDeferreds[0].patch).toEqual({ scale: 1.4, opacity: 0.75 });

    env.patchDeferreds[0].deferred.resolve(
      makeSettings({ revision: 2, scale: 1.4, opacity: 0.75, autoStart: false })
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(engine.getState().settings.scale).toBe(1.4);
    expect(engine.getState().settings.opacity).toBe(0.75);
    expect(engine.getState().saveStatus).toBe("saved");

    engine.dispose();
  });

  it("3) patchPetFeature 锁定发起时 ownerPetId（期间切角不串写），失败仅撤销该操作", async () => {
    const initial = makeSettings({
      revision: 1,
      petId: "aemeath",
      petFeatures: { "pixel-form": { autoTransform: true, autoFly: true } },
    });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    // 在爱弥斯下发起关闭 autoFly（捕获 ownerPetId = "aemeath"）
    const featureReq1 = engine
      .patchPetFeature("aemeath", "pixel-form", { autoFly: false })
      .catch((err) => err);
    expect(engine.getState().settings.petFeatures["pixel-form"]?.autoFly).toBe(false);

    // 紧接着切到胡桃（串行队列排在后面，乐观切角时不得残留爱弥斯的 pixel-form 切片）
    const switchReq = engine.setCurrentPet("hutao");
    expect(engine.getState().settings.petId).toBe("hutao");
    expect(engine.getState().settings.petFeatures).toEqual({});

    // 第 1 笔 patchPetFeature 校验它的载荷必须锁定 aemeath，然后模拟它失败
    expect(env.featureDeferreds).toHaveLength(1);
    expect(env.featureDeferreds[0].update).toEqual({
      ownerPetId: "aemeath",
      featureId: "pixel-form",
      patch: { autoFly: false },
    });
    env.featureDeferreds[0].deferred.reject(new Error("写入专属功能失败"));
    await featureReq1;
    await flushMicrotasks();

    // 串行队列继续执行第 2 笔切角到 hutao
    expect(env.setPetDeferreds).toHaveLength(1);
    env.setPetDeferreds[0].deferred.resolve(
      makeSettings({
        revision: 2,
        petId: "hutao",
        petFeatures: {},
        availableFeatures: [],
      })
    );
    await switchReq;

    // 切回爱弥斯，确认之前失败的 autoFly: false 已被撤销（仍为 true）
    const switchBackReq = engine.setCurrentPet("aemeath");
    expect(engine.getState().settings.petFeatures["pixel-form"]?.autoFly).toBe(true);
    await flushMicrotasks();
    expect(env.setPetDeferreds).toHaveLength(2);
    env.setPetDeferreds[1].deferred.resolve(
      makeSettings({
        revision: 3,
        petId: "aemeath",
        petFeatures: { "pixel-form": { autoTransform: true, autoFly: true } },
        availableFeatures: ["pixel-form"],
      })
    );
    await switchBackReq;
    expect(engine.getState().settings.petFeatures["pixel-form"]?.autoFly).toBe(true);

    engine.dispose();
  });

  it("5) retryLastFailed 与 resetSettings 队列屏障正确工作", async () => {
    const initial = makeSettings({ revision: 1, scale: 1.0, autoStart: false });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    const failedReq = engine.patchAutoStart(true).catch((e) => e);
    env.autoStartDeferreds[0].deferred.reject(new Error("权限不足"));
    await failedReq;
    expect(engine.getState().saveStatus).toBe("error");
    expect(engine.getState().canRetry).toBe(true);

    const retryReq = engine.retryLastFailed();
    expect(env.autoStartDeferreds).toHaveLength(2);
    env.autoStartDeferreds[1].deferred.resolve(makeSettings({ revision: 2, autoStart: true }));
    await retryReq;
    expect(engine.getState().settings.autoStart).toBe(true);
    expect(engine.getState().canRetry).toBe(false);

    // 排队防抖补丁时触发 resetSettings，应清空未发出的防抖队列
    engine.patchDebounced({ scale: 1.7 });
    const defaults = await engine.resetSettings();
    vi.advanceTimersByTime(120);
    expect(env.patchDeferreds).toHaveLength(0);
    expect(engine.getState().settings.scale).toBe(defaults.scale);

    // 模拟 React StrictMode：dispose 后再次 initialize 必须恢复活跃并正常读写
    engine.dispose();
    await engine.initialize();
    const afterStrictRemount = engine.setCurrentPet("hutao");
    expect(env.setPetDeferreds).toHaveLength(1);
    env.setPetDeferreds[0].deferred.resolve(makeSettings({ revision: 3, petId: "hutao" }));
    await afterStrictRemount;
    expect(engine.getState().settings.petId).toBe("hutao");

    engine.dispose();
  });

  it("4) flush() 等待在途与排队补丁全部落盘后才 resolve", async () => {
    const initial = makeSettings({ revision: 1, scale: 1.0, opacity: 1.0 });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    // 第 1 批进入 inFlight
    engine.patchDebounced({ scale: 1.25 });
    vi.advanceTimersByTime(120);
    expect(env.patchDeferreds).toHaveLength(1);

    // 第 2 批在 queuedPatch 中等待防抖计时器
    engine.patchDebounced({ opacity: 0.6 });

    let flushed = false;
    const flushPromise = engine.flush().then(() => {
      flushed = true;
    });

    // 在途第 1 批尚未返回，flush 不能提前 resolve
    await Promise.resolve();
    expect(flushed).toBe(false);

    // 第 1 批返回后，flush 会立即触发排队中的第 2 批，仍需等待第 2 批落盘
    env.patchDeferreds[0].deferred.resolve(
      makeSettings({ revision: 2, scale: 1.25, opacity: 1.0 })
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(env.patchDeferreds).toHaveLength(2);
    expect(env.patchDeferreds[1].patch).toEqual({ opacity: 0.6 });
    expect(flushed).toBe(false);

    // 第 2 批落盘后 flush 才正式 resolve
    env.patchDeferreds[1].deferred.resolve(
      makeSettings({ revision: 3, scale: 1.25, opacity: 0.6 })
    );
    await flushPromise;
    expect(flushed).toBe(true);
    expect(engine.getState().settings.scale).toBe(1.25);
    expect(engine.getState().settings.opacity).toBe(0.6);

    engine.dispose();
  });

  it("6) patchImmediate() 跳过防抖等待立即提交快捷键补丁", async () => {
    const initial = makeSettings({ revision: 1 });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    const nextBindings = {
      ...DEFAULT_APP_SETTINGS.shortcuts.bindings,
      toggleVisibility: "Alt+ArrowUp",
    };
    const immediateReq = engine.patchImmediate({
      shortcuts: {
        enabled: true,
        bindings: nextBindings,
      },
    });

    // 不推进防抖计时器，patchSettings 也应立即发出
    expect(env.patchDeferreds).toHaveLength(1);
    expect(env.patchDeferreds[0].patch.shortcuts?.bindings.toggleVisibility).toBe(
      "Alt+ArrowUp"
    );

    env.patchDeferreds[0].deferred.resolve(
      makeSettings({
        revision: 2,
        shortcuts: { enabled: true, bindings: nextBindings },
      })
    );
    await immediateReq;
    expect(engine.getState().serverSettings.shortcuts.bindings.toggleVisibility).toBe(
      "Alt+ArrowUp"
    );

    engine.dispose();
  });

  it("7) 连续防抖合并 sound、reminders、companion 与 context 局部补丁时不丢失同组字段", async () => {
    const initial = makeSettings({ revision: 1 });
    const env = createMockEnv(initial);
    const engine = new SettingsSaveEngine(env.transport, { debounceMs: 120 });
    await engine.initialize();

    engine.patchDebounced({ sound: { enabled: true } });
    engine.patchDebounced({ sound: { volume: 72 } });
    engine.patchDebounced({ reminders: { waterEnabled: true } });
    engine.patchDebounced({ reminders: { waterIntervalMinutes: 90 } });
    engine.patchDebounced({ companion: { aiBondContextEnabled: true } });
    engine.patchDebounced({ context: { musicRhythmEnabled: true } });
    engine.patchDebounced({ context: { foregroundThresholdMinutes: 30 } });

    const view = engine.getState().settings;
    expect(view.sound).toEqual({
      enabled: true,
      volume: 72,
      interactionSounds: true,
      reminderSounds: true,
    });
    expect(view.reminders.waterEnabled).toBe(true);
    expect(view.reminders.waterIntervalMinutes).toBe(90);
    expect(view.reminders.quietHoursEnabled).toBe(true);
    expect(view.companion.aiBondContextEnabled).toBe(true);
    expect(view.context).toEqual({
      musicRhythmEnabled: true,
      musicCommentEnabled: true,
      foregroundAwarenessEnabled: false,
      foregroundThresholdMinutes: 30,
    });

    vi.advanceTimersByTime(120);
    expect(env.patchDeferreds).toHaveLength(1);
    expect(env.patchDeferreds[0].patch).toEqual({
      sound: { enabled: true, volume: 72 },
      reminders: { waterEnabled: true, waterIntervalMinutes: 90 },
      companion: { aiBondContextEnabled: true },
      context: { musicRhythmEnabled: true, foregroundThresholdMinutes: 30 },
    });

    env.patchDeferreds[0].deferred.resolve(
      makeSettings({
        revision: 2,
        sound: view.sound,
        reminders: view.reminders,
        companion: view.companion,
        context: view.context,
      })
    );
    await flushMicrotasks();
    engine.dispose();
  });
});

describe("ShortcutPauseCoordinator 串行暂停恢复与状态匹配", () => {
  it("串行协调暂停/恢复、恢复失败保留可重试态，并按 action+combo+generation 匹配状态", async () => {
    const pauseDeferreds: Array<{
      paused: boolean;
      deferred: ReturnType<typeof createDeferred<ShortcutStatusItem[]>>;
    }> = [];

    const coordinator = new ShortcutPauseCoordinator({
      getShortcutStatuses: vi.fn(async (): Promise<ShortcutStatusItem[]> => [
        {
          action: "openChat",
          accelerator: "Ctrl+Shift+C",
          registered: true,
          error: null,
        },
      ]),
      setShortcutsPaused: vi.fn((paused: boolean) => {
        const deferred = createDeferred<ShortcutStatusItem[]>();
        pauseDeferreds.push({ paused, deferred });
        return deferred.promise;
      }),
    });

    // 规范化冲突检测
    expect(normalizeShortcutForConflict("shift + Control + c")).toBe("Ctrl+Shift+C");
    const conflicts = findDuplicateShortcutConflicts({
      ...DEFAULT_APP_SETTINGS.shortcuts.bindings,
      openChat: "shift+alt+h",
    });
    expect(conflicts.openChat).toBe("显示 / 隐藏宠物");
    expect(conflicts.toggleVisibility).toBe("AI 对话");

    // 触发开始录制进入在途，随后在途期间失焦触发取消录制：必须串行先暂停后恢复
    const startReq = coordinator.setRecording("openChat", true);
    await Promise.resolve();
    expect(pauseDeferreds).toHaveLength(1);
    expect(pauseDeferreds[0].paused).toBe(true);

    const stopReq = coordinator.setRecording("openChat", false);
    pauseDeferreds[0].deferred.resolve([]);
    expect(await startReq).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(pauseDeferreds).toHaveLength(2);
    expect(pauseDeferreds[1].paused).toBe(false);

    // 模拟恢复失败：保留 resumeFailed 可重试态
    pauseDeferreds[1].deferred.reject(new Error("热键恢复失败"));
    expect(await stopReq).toBe(false);
    expect(coordinator.getState().resumeFailed).toBe(true);
    expect(coordinator.getState().paused).toBe(true);

    // 重试恢复成功，并按 combo 匹配状态
    const retryReq = coordinator.retryResume();
    await flushMicrotasks();
    expect(pauseDeferreds).toHaveLength(3);
    pauseDeferreds[2].deferred.resolve([
      {
        action: "openChat",
        accelerator: "Ctrl+Shift+C",
        registered: true,
        error: null,
      },
    ]);
    expect(await retryReq).toBe(true);
    expect(coordinator.getState().resumeFailed).toBe(false);
    expect(coordinator.getState().paused).toBe(false);

    // 匹配新组合键 Ctrl+Shift+C（同义写法匹配），不匹配旧 Alt+Shift+C
    const matched = coordinator.matchStatuses({
      ...DEFAULT_APP_SETTINGS.shortcuts.bindings,
      openChat: "Shift+Ctrl+C",
    });
    expect(matched.openChat?.registered).toBe(true);

    const mismatched = coordinator.matchStatuses(DEFAULT_APP_SETTINGS.shortcuts.bindings);
    expect(mismatched.openChat).toBeUndefined();

    coordinator.dispose();
  });

  it("StrictMode 重挂载期间旧 mountToken 异步 dispose 不破坏新挂载的 setRecording", async () => {
    const coordinator = new ShortcutPauseCoordinator({
      getShortcutStatuses: vi.fn(async () => []),
      setShortcutsPaused: vi.fn(async () => []),
    });

    // 模拟 React StrictMode：首次挂载 -> 卸载安排异步 dispose(token1) -> 二次挂载 revive()
    const token1 = coordinator.revive();
    const pendingCleanup = coordinator.restoreIfPaused().finally(() => {
      coordinator.dispose(token1);
    });
    const token2 = coordinator.revive();
    expect(token2).toBeGreaterThan(token1);

    // 首次卸载的异步 cleanup 落盘后，不得把二次挂载的协调器置为 disposed
    await pendingCleanup;
    expect(await coordinator.setRecording("openChat", true)).toBe(true);
    expect(coordinator.getState().paused).toBe(true);
    expect(await coordinator.setRecording("openChat", false)).toBe(true);
    expect(coordinator.getState().paused).toBe(false);

    // 使用当前最新 token2 释放后，才真正进入 disposed 态
    coordinator.dispose(token2);
    expect(await coordinator.setRecording("openChat", true)).toBe(false);
  });

  it("保留 Alt+ArrowUp 等功能键大小写，并按 activeFeatureIds 精确隔离专属热键冲突", () => {
    // 写入绑定保留原始大小写（不得写入全大写 ALT+ARROWUP）
    const updated = resolveShortcutBindingUpdate(
      "toggleVisibility",
      "  Alt+ArrowUp  ",
      DEFAULT_APP_SETTINGS.shortcuts.bindings,
      []
    );
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value).toBe("Alt+ArrowUp");
      expect(updated.nextBindings.toggleVisibility).toBe("Alt+ArrowUp");
    }

    // 非像素角色（activeFeatureIds=[]）占用 Alt+Shift+M 时不得与像素专属热键误报冲突
    const noFeatureConflict = resolveShortcutBindingUpdate(
      "openChat",
      "Alt+Shift+M",
      DEFAULT_APP_SETTINGS.shortcuts.bindings,
      []
    );
    expect(noFeatureConflict.ok).toBe(true);

    const noFeatureDuplicates = findDuplicateShortcutConflicts(
      {
        ...DEFAULT_APP_SETTINGS.shortcuts.bindings,
        openChat: "Alt+Shift+M",
      },
      []
    );
    expect(noFeatureDuplicates.openChat).toBeUndefined();

    // 具备 pixel-form 的角色启用同一组合键时应精确提示冲突
    const withFeatureConflict = resolveShortcutBindingUpdate(
      "openChat",
      "alt+shift+m",
      DEFAULT_APP_SETTINGS.shortcuts.bindings,
      ["pixel-form"]
    );
    expect(withFeatureConflict).toEqual({
      ok: false,
      conflictLabel: "手动切换形态",
    });

    const withFeatureDuplicates = findDuplicateShortcutConflicts(
      {
        ...DEFAULT_APP_SETTINGS.shortcuts.bindings,
        openChat: "Alt+Shift+F",
      },
      ["pixel-form"]
    );
    expect(withFeatureDuplicates.openChat).toBe("手动控制飞行");
    expect(withFeatureDuplicates.togglePixelFlight).toBe("AI 对话");
  });
});

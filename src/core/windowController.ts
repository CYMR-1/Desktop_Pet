import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntimeEnv, resolvePetAssetUrl } from "./assetUrl";
import { isValidSettingsSection, setCatalogConsistent } from "./petFeatures";
import { CATALOG_VERSION, getPetProfile, isValidPetId, resolvePetId } from "./petRegistry";
import { sanitizeSettingsTheme } from "./settingsTheme";
import {
  DEFAULT_APP_SETTINGS,
  type AboutLinkTarget,
  type AppSettings,
  type AppSettingsPatch,
  type AppUpdateCheckResult,
  type AppUpdateDownloadProgress,
  type AppUpdateDownloadRequest,
  type AppUpdateDownloadResult,
  type AppUpdateStateSnapshot,
  type ChatBubbleStreamEvent,
  type ChatDeltaEvent,
  type ChatHistoryAppendResult,
  type ChatHistoryChangedEvent,
  type ChatHistoryClearResult,
  type ChatMessage,
  type ChatReplyBubbleEvent,
  type ChatRequestMessage,
  type CompanionProfile,
  type CompanionProfileSnapshot,
  type CompanionSettings,
  type ContextMenuAction,
  type ContextMenuPopupState,
  type ContextMenuSnapshot,
  type ContextSettings,
  type CountdownCommand,
  type CursorLookEvent,
  type CustomCountdownState,
  type DockSnapOutcome,
  type EnvContextSnapshot,
  type ForegroundCategory,
  type FrostBellCommandAction,
  type FrostBellRuntimeState,
  type GameCompatBehavior,
  type GameCompatChangedEvent,
  type InteractiveRect,
  type LlmSettingsUpdate,
  type LlmTestResult,
  type OpenContextMenuRequest,
  type PetFeatureSettingsUpdate,
  type MoveStepOutcome,
  type PetId,
  type PixelFormCommandAction,
  type PixelFormRuntimeState,
  type PublicLlmSettings,
  type RecordCompanionEventRequest,
  type ReminderSettings,
  type ScreenCaptureResult,
  type SettingsPayload,
  type SettingsSection,
  type ShortcutActionId,
  type ShortcutStatusItem,
  type SoundSettings,
  type ViewportSize,
  type WalkStepResult,
} from "./types";

export { resolvePetAssetUrl };

const LOCAL_PREVIEW_STORAGE_KEY = "desktop-pet.preview-settings";

/**
 * 注册一次性事件监听并吞掉注册失败
 *
 * `listen` 在窗口尚未就绪或权限异常时会 reject，而订阅方都是 `void subscribeX().then(...)`，
 * 一旦失败就会产生未处理的 Promise 拒绝并让该通道永久静默失效。这里统一降级为空解绑函数。
 */
async function safeListen<T>(
  event: string,
  handler: (event: { payload: T }) => void
): Promise<UnlistenFn> {
  try {
    return await listen<T>(event, handler);
  } catch {
    return () => {};
  }
}

/** 判断当前是否运行在 Tauri 2 桌面容器环境中 */
export function isTauriRuntime(): boolean {
  return isTauriRuntimeEnv();
}

function sanitizePreviewLlmSettings(
  rawLlm: Partial<PublicLlmSettings> | undefined
): PublicLlmSettings {
  return {
    enabled: Boolean(rawLlm?.enabled ?? DEFAULT_APP_SETTINGS.llm.enabled),
    baseUrl:
      typeof rawLlm?.baseUrl === "string"
        ? rawLlm.baseUrl
        : DEFAULT_APP_SETTINGS.llm.baseUrl,
    model:
      typeof rawLlm?.model === "string" ? rawLlm.model : DEFAULT_APP_SETTINGS.llm.model,
    hasApiKey: Boolean(rawLlm?.hasApiKey),
    systemPrompt:
      typeof rawLlm?.systemPrompt === "string" && rawLlm.systemPrompt.trim().length > 0
        ? rawLlm.systemPrompt
        : DEFAULT_APP_SETTINGS.llm.systemPrompt,
    screenViewEnabled: Boolean(rawLlm?.screenViewEnabled),
  };
}

function sanitizePreviewGameCompatBehavior(raw: unknown): GameCompatBehavior {
  if (raw === "passthrough" || raw === "hide") {
    return raw;
  }
  return "overlay";
}

function sanitizePreviewShortcutBindings(
  rawBindings: Partial<AppSettings["shortcuts"]["bindings"]> | undefined
): AppSettings["shortcuts"]["bindings"] {
  const defaults = DEFAULT_APP_SETTINGS.shortcuts.bindings;
  return {
    toggleVisibility:
      typeof rawBindings?.toggleVisibility === "string"
        ? rawBindings.toggleVisibility
        : defaults.toggleVisibility,
    togglePassthrough:
      typeof rawBindings?.togglePassthrough === "string"
        ? rawBindings.togglePassthrough
        : defaults.togglePassthrough,
    toggleAlwaysOnTop:
      typeof rawBindings?.toggleAlwaysOnTop === "string"
        ? rawBindings.toggleAlwaysOnTop
        : defaults.toggleAlwaysOnTop,
    toggleAutoWalk:
      typeof rawBindings?.toggleAutoWalk === "string"
        ? rawBindings.toggleAutoWalk
        : defaults.toggleAutoWalk,
    openChat:
      typeof rawBindings?.openChat === "string"
        ? rawBindings.openChat
        : defaults.openChat,
    openSettings:
      typeof rawBindings?.openSettings === "string"
        ? rawBindings.openSettings
        : defaults.openSettings,
    togglePixelForm:
      typeof rawBindings?.togglePixelForm === "string"
        ? rawBindings.togglePixelForm
        : defaults.togglePixelForm,
    togglePixelFlight:
      typeof rawBindings?.togglePixelFlight === "string"
        ? rawBindings.togglePixelFlight
        : defaults.togglePixelFlight,
    ringFrostBell:
      typeof rawBindings?.ringFrostBell === "string"
        ? rawBindings.ringFrostBell
        : defaults.ringFrostBell,
    toggleFrostFocus:
      typeof rawBindings?.toggleFrostFocus === "string"
        ? rawBindings.toggleFrostFocus
        : defaults.toggleFrostFocus,
  };
}

function clampPreviewInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function sanitizePreviewSoundSettings(
  rawSound: Partial<SoundSettings> | undefined
): SoundSettings {
  const defaults = DEFAULT_APP_SETTINGS.sound;
  return {
    enabled: Boolean(rawSound?.enabled ?? defaults.enabled),
    volume: clampPreviewInt(rawSound?.volume, 0, 100, defaults.volume),
    interactionSounds: Boolean(rawSound?.interactionSounds ?? defaults.interactionSounds),
    reminderSounds: Boolean(rawSound?.reminderSounds ?? defaults.reminderSounds),
  };
}

function sanitizePreviewReminderSettings(
  rawReminders: Partial<ReminderSettings> | undefined
): ReminderSettings {
  const defaults = DEFAULT_APP_SETTINGS.reminders;
  return {
    waterEnabled: Boolean(rawReminders?.waterEnabled ?? defaults.waterEnabled),
    waterIntervalMinutes: clampPreviewInt(
      rawReminders?.waterIntervalMinutes,
      15,
      240,
      defaults.waterIntervalMinutes
    ),
    eyeRestEnabled: Boolean(rawReminders?.eyeRestEnabled ?? defaults.eyeRestEnabled),
    eyeRestIntervalMinutes: clampPreviewInt(
      rawReminders?.eyeRestIntervalMinutes,
      15,
      180,
      defaults.eyeRestIntervalMinutes
    ),
    hourlyChimeEnabled: Boolean(
      rawReminders?.hourlyChimeEnabled ?? defaults.hourlyChimeEnabled
    ),
    quietHoursEnabled: Boolean(rawReminders?.quietHoursEnabled ?? defaults.quietHoursEnabled),
    quietStartHour: clampPreviewInt(rawReminders?.quietStartHour, 0, 23, defaults.quietStartHour),
    quietEndHour: clampPreviewInt(rawReminders?.quietEndHour, 0, 23, defaults.quietEndHour),
    defaultCountdownMinutes: clampPreviewInt(
      rawReminders?.defaultCountdownMinutes,
      1,
      180,
      defaults.defaultCountdownMinutes
    ),
    defaultCountdownNote:
      typeof rawReminders?.defaultCountdownNote === "string"
        ? rawReminders.defaultCountdownNote.trim().slice(0, 40)
        : defaults.defaultCountdownNote,
  };
}

function sanitizePreviewCompanionSettings(
  rawCompanion: Partial<CompanionSettings> | undefined
): CompanionSettings {
  const defaults = DEFAULT_APP_SETTINGS.companion;
  return {
    aiBondContextEnabled: Boolean(
      rawCompanion?.aiBondContextEnabled ?? defaults.aiBondContextEnabled
    ),
  };
}

function sanitizePreviewContextSettings(
  rawContext: Partial<ContextSettings> | undefined
): ContextSettings {
  const defaults = DEFAULT_APP_SETTINGS.context;
  return {
    musicRhythmEnabled: Boolean(
      rawContext?.musicRhythmEnabled ?? defaults.musicRhythmEnabled
    ),
    musicCommentEnabled: Boolean(
      rawContext?.musicCommentEnabled ?? defaults.musicCommentEnabled
    ),
    foregroundAwarenessEnabled: Boolean(
      rawContext?.foregroundAwarenessEnabled ?? defaults.foregroundAwarenessEnabled
    ),
    foregroundThresholdMinutes: clampPreviewInt(
      rawContext?.foregroundThresholdMinutes,
      5,
      60,
      defaults.foregroundThresholdMinutes
    ),
  };
}

/**
 * 浏览器预览的「按角色嵌套」存储：`petId → featureId → 字段表`
 *
 * 真机的角色专属设置由后端持久化，`to_public` 只投影**当前角色**的扁平切片。
 * 预览要同时做到两件事：①界面读到的形状与真机一致（扁平切片）；②切换角色时
 * 各自的设置不互相覆盖（必须按角色分开存）。因此持久化用嵌套结构，读的时候再投影。
 */
type PreviewPetFeaturesByPet = Record<string, Record<string, Record<string, unknown>>>;
type PreviewPetSystemPromptsByPet = Record<string, string>;

/** 预览存储里嵌套结构所在键（与 AppSettings 契约分开，避免污染设置形状） */
const PREVIEW_PET_FEATURES_KEY = "petFeaturesByPet";
/** 预览存储里按角色隔离的 AI 人设提示词映射表（对齐后端 schemaVersion=3 语义） */
const PREVIEW_PET_SYSTEM_PROMPTS_KEY = "petSystemPromptsByPet";

function readPreviewPetFeaturesByPet(): PreviewPetFeaturesByPet {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const stored = parsed[PREVIEW_PET_FEATURES_KEY];
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return stored as PreviewPetFeaturesByPet;
    }
    return {};
  } catch {
    return {};
  }
}

function readPreviewPetSystemPromptsByPet(): PreviewPetSystemPromptsByPet {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const stored = parsed[PREVIEW_PET_SYSTEM_PROMPTS_KEY];
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      const result: PreviewPetSystemPromptsByPet = {};
      for (const [key, value] of Object.entries(stored)) {
        if (typeof value === "string" && value.trim().length > 0) {
          result[key] = value;
        }
      }
      return result;
    }
    // 兼容历史预览数据：尚未建立映射表时，从旧 llm.systemPrompt 迁移到当时选中的角色
    const legacyPetId = resolvePetId(typeof parsed.petId === "string" ? parsed.petId : undefined);
    const legacyPrompt = (parsed.llm as Partial<PublicLlmSettings> | undefined)?.systemPrompt;
    if (typeof legacyPrompt === "string" && legacyPrompt.trim().length > 0) {
      return { [legacyPetId]: legacyPrompt };
    }
    return {};
  } catch {
    return {};
  }
}

/** 投影指定角色的人设提示词（缺失时回退到该角色的官方人设） */
function projectPreviewSystemPrompt(
  byPetPrompts: PreviewPetSystemPromptsByPet,
  petId: string | undefined
): string {
  const resolvedPetId = resolvePetId(petId);
  const custom = byPetPrompts[resolvedPetId];
  if (typeof custom === "string" && custom.trim().length > 0) {
    return custom;
  }
  return getPetProfile(resolvedPetId).defaultSystemPrompt;
}

/** 把嵌套存储投影成后端 `to_public` 的形状：只给当前角色那一片 */
function projectPreviewPetFeatures(
  byPet: PreviewPetFeaturesByPet,
  petId: string | undefined
): Record<string, Record<string, unknown>> {
  if (!petId) {
    return {};
  }
  const slice = byPet[petId];
  if (!slice || typeof slice !== "object") {
    return {};
  }
  return slice;
}

/** 把某个角色的功能设置写进嵌套存储（返回新对象，不改原对象） */
function withPreviewPetFeature(
  byPet: PreviewPetFeaturesByPet,
  petId: string,
  featureId: string,
  patch: Record<string, unknown>
): PreviewPetFeaturesByPet {
  const next: PreviewPetFeaturesByPet = { ...byPet };
  const petSlice = { ...(next[petId] ?? {}) };
  petSlice[featureId] = { ...(petSlice[featureId] ?? {}), ...patch };
  next[petId] = petSlice;
  return next;
}
function readLocalPreviewSettings(): AppSettings {
  if (typeof window === "undefined") {
    return DEFAULT_APP_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APP_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const resolvedPetId = resolvePetId(parsed.petId);
    const byPetPrompts = readPreviewPetSystemPromptsByPet();
    const sanitizedLlm = sanitizePreviewLlmSettings(parsed.llm);
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      petId: resolvedPetId,
      settingsTheme: sanitizeSettingsTheme(parsed.settingsTheme),
      // 嵌套存储负责「按角色分开存」，投影负责「让界面看到与真机一致的扁平切片」
      petFeatures: projectPreviewPetFeatures(readPreviewPetFeaturesByPet(), resolvedPetId),
      revision:
        typeof parsed.revision === "number" && Number.isFinite(parsed.revision)
          ? Math.max(0, Math.floor(parsed.revision))
          : 0,
      autoDownloadUpdates: Boolean(
        parsed.autoDownloadUpdates ?? DEFAULT_APP_SETTINGS.autoDownloadUpdates
      ),
      gameCompatMode: Boolean(
        parsed.gameCompatMode ?? DEFAULT_APP_SETTINGS.gameCompatMode
      ),
      gameCompatBehavior: sanitizePreviewGameCompatBehavior(parsed.gameCompatBehavior),
      shortcuts: {
        ...DEFAULT_APP_SETTINGS.shortcuts,
        ...(parsed.shortcuts ?? {}),
        bindings: sanitizePreviewShortcutBindings(parsed.shortcuts?.bindings),
      },
      sound: sanitizePreviewSoundSettings(parsed.sound),
      reminders: sanitizePreviewReminderSettings(parsed.reminders),
      companion: sanitizePreviewCompanionSettings(parsed.companion),
      context: sanitizePreviewContextSettings(parsed.context),
      llm: {
        ...sanitizedLlm,
        systemPrompt: projectPreviewSystemPrompt(byPetPrompts, resolvedPetId),
      },
    };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function persistPreviewSettings(
  settings: AppSettings,
  byPetFeatures: PreviewPetFeaturesByPet,
  byPetPrompts: PreviewPetSystemPromptsByPet
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const resolvedPetId = resolvePetId(settings.petId);
    const sanitized: AppSettings = {
      ...settings,
      petId: resolvedPetId,
      settingsTheme: sanitizeSettingsTheme(settings.settingsTheme),
      // 界面上承载的永远是当前角色的扁平切片，嵌套结构单独存
      petFeatures: projectPreviewPetFeatures(byPetFeatures, resolvedPetId),
      autoDownloadUpdates: Boolean(
        settings.autoDownloadUpdates ?? DEFAULT_APP_SETTINGS.autoDownloadUpdates
      ),
      gameCompatMode: Boolean(settings.gameCompatMode),
      gameCompatBehavior: sanitizePreviewGameCompatBehavior(settings.gameCompatBehavior),
      sound: sanitizePreviewSoundSettings(settings.sound),
      reminders: sanitizePreviewReminderSettings(settings.reminders),
      companion: sanitizePreviewCompanionSettings(settings.companion),
      context: sanitizePreviewContextSettings(settings.context),
      llm: {
        ...sanitizePreviewLlmSettings(settings.llm),
        systemPrompt: projectPreviewSystemPrompt(byPetPrompts, resolvedPetId),
      },
    };
    window.localStorage.setItem(
      LOCAL_PREVIEW_STORAGE_KEY,
      JSON.stringify({
        ...sanitized,
        [PREVIEW_PET_FEATURES_KEY]: byPetFeatures,
        [PREVIEW_PET_SYSTEM_PROMPTS_KEY]: byPetPrompts,
      })
    );
  } catch {
    // 浏览器预览环境忽略存储受限错误
  }
}
/** 启动原生无边框窗口拖拽 */
export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await getCurrentWindow().startDragging();
}

/** 上报当前界面中需要拦截鼠标事件的矩形热区 */
export async function updateInteractiveRects(rects: InteractiveRect[]): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("update_interactive_rects", { rects });
}

/**
 * 上报角色实际轮廓在窗口内的逻辑区域
 *
 * 后端用它作为漫步触边与贴边夹紧的基准，避免宠物停在贴图透明留白处；
 * 传入 `null` 表示回退到整窗可见内容尺寸（视频渲染或遮罩不可用时）；
 * 携带 `viewport` 供后端校验是否属于当前窗口布局，过期坐标将被丢弃。
 */
export async function updatePetVisualBounds(
  bounds: InteractiveRect | null,
  viewport?: ViewportSize
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("update_pet_visual_bounds", {
    bounds,
    viewportWidth: viewport?.width ?? null,
    viewportHeight: viewport?.height ?? null,
  });
}

/**
 * 上报当前可见内容并集（角色 + 气泡聊天界面）
 *
 * 窗口夹紧以该并集为基准：贴边允许窗口透明留白越界，但气泡聊天
 * 必须完整留在工作区内；若前端视口与后端窗口尺寸尚未同步，后端返回 `false` 拒绝写入。
 */
export async function updateWindowContentBounds(
  bounds: InteractiveRect | null,
  viewport?: ViewportSize
): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("update_window_content_bounds", {
    bounds,
    viewportWidth: viewport?.width ?? null,
    viewportHeight: viewport?.height ?? null,
  });
}

/** 同步拖拽状态给 Rust 后端，防止拖拽过程中切换鼠标穿透 */
export async function setDraggingState(dragging: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_dragging_state", { dragging });
}

/** 打开或原地刷新独立右键菜单弹窗（全程不改动主窗口尺寸与坐标） */
export async function openContextMenuWindow(request: OpenContextMenuRequest): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("open_context_menu_window", { request });
}

/** 菜单打开期间将主窗口最新状态快照同步给独立菜单弹窗 */
export async function updateContextMenuState(snapshot: ContextMenuSnapshot): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("update_context_menu_state", { snapshot });
}

/** 显式关闭独立右键菜单弹窗（主窗口与菜单窗口均可调用） */
export async function closeContextMenuWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("close_context_menu_window");
}

/** 独立菜单弹窗首次挂载时主动拉取最新菜单状态快照 */
export async function getContextMenuState(): Promise<ContextMenuPopupState | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<ContextMenuPopupState | null>("get_context_menu_state");
}

/** 由独立菜单弹窗把用户选择的操作回传给主窗口执行 */
export async function dispatchContextMenuAction(action: ContextMenuAction): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("dispatch_context_menu_action", { action });
}

/** 将窗口位置约束到当前显示器工作区内，防止越界 */
export async function clampWindowPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("clamp_window_position");
}

/** 保存主宠物窗口当前桌面坐标（供下次启动恢复） */
export async function saveCurrentPetPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("save_current_pet_position");
}

/** 执行一次自主漫步位移（自动限制在当前显示器工作区内） */
export async function stepPetWalk(
  direction: number,
  stepLogicalPx: number
): Promise<WalkStepResult> {
  if (!isTauriRuntime()) {
    return { moved: false, hitEdge: false, direction };
  }
  return invoke<WalkStepResult>("step_pet_walk", { direction, stepLogicalPx });
}

/**
 * 执行一次二维步进（像素形态自主飞行）
 *
 * 后端按角色轮廓夹紧当前显示器工作区，并回传轮廓中心与「中心可用范围」，
 * 前端据此选取航点、判断撞边与是否被临时状态（菜单 / 聊天 / 锁定 / 拖拽）挡住。
 * 传入 `(0, 0)` 时窗口不动，但仍会返回当前几何，可用于起飞前取一次基准位置。
 */
export async function stepPetMove(
  dxLogicalPx: number,
  dyLogicalPx: number
): Promise<MoveStepOutcome> {
  const blocked: MoveStepOutcome = {
    moved: false,
    hitX: false,
    hitY: false,
    blocked: true,
    centerX: 0,
    centerY: 0,
    minX: 0,
    minY: 0,
    maxX: 0,
    maxY: 0,
  };
  if (!isTauriRuntime()) {
    return blocked;
  }
  return invoke<MoveStepOutcome>("step_pet_move", {
    dxLogical: dxLogicalPx,
    dyLogical: dyLogicalPx,
  });
}

/**
 * 执行一次贴边停靠落位
 *
 * 传入的 `bounds` 必须是**停靠贴图**的 alpha 轮廓（逻辑像素）：
 * 停靠贴图与漫步贴图的宽高比不同，用漫步态轮廓会把角色停在离边缘还有一段空隙的地方。
 */
export async function dockPetToEdge(
  side: "left" | "right",
  bounds: InteractiveRect
): Promise<DockSnapOutcome> {
  if (!isTauriRuntime()) {
    return { moved: false, snapped: false, x: 0, y: 0 };
  }
  return invoke<DockSnapOutcome>("dock_pet_to_edge", { side, bounds });
}

/**
 * 查询宠物当前是否接近工作区左/右边缘（用于多种触发场景下的贴边停靠判定）
 *
 * 非 Tauri 预览环境或查询失败时返回 `null`。
 */
export async function getPetEdgeProximity(
  thresholdLogicalPx?: number
): Promise<"left" | "right" | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const side = await invoke<string | null>("get_pet_edge_proximity", {
      thresholdLogicalPx,
    });
    return side === "left" || side === "right" ? side : null;
  } catch {
    return null;
  }
}

/** 将宠物窗口重置到工作区右下角 */
export async function resetPetPosition(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("reset_pet_position");
}

/** 切换主宠物窗口显示或隐藏，返回切换后的可见状态 */
export async function togglePetVisibility(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("toggle_pet_visibility");
}

/** 查询后端当前生效的角色目录版本号（失败返回 null，调用方据此跳过一致性校验） */
export async function getPetCatalogVersion(): Promise<number | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const version = await invoke<number>("get_pet_catalog_version");
    return typeof version === "number" && Number.isFinite(version) ? version : null;
  } catch {
    return null;
  }
}

/** 校验并同步当前窗口的角色目录一致性状态（供主窗口与设置窗口各自调用） */
export async function verifyCatalogConsistency(): Promise<{
  consistent: boolean;
  remoteVersion: number | null;
  localVersion: number;
}> {
  const remoteVersion = await getPetCatalogVersion();
  const consistent = remoteVersion === null || remoteVersion === CATALOG_VERSION;
  setCatalogConsistent(consistent);
  return { consistent, remoteVersion, localVersion: CATALOG_VERSION };
}

/**
 * 采集宠物当前所在显示器画面（主窗口与独立对话窗口均可调用）
 * 返回 base64 编码的 PNG 与画面尺寸，用于驱动 AI「查看屏幕」多模态问答
 */
export async function capturePetScreen(requestText: string): Promise<ScreenCaptureResult> {
  if (!isTauriRuntime()) {
    throw new Error("当前处于浏览器预览模式，无法查看屏幕");
  }
  // 把本轮用户消息原文一并交给后端：授权判定由 Rust 复核，不依赖前端自觉
  return invoke<ScreenCaptureResult>("capture_pet_screen", { requestText });
}

/**
 * 查询宠物当前所在显示器的标识（不做任何画面采集）
 *
 * 复用缓存的屏幕画面之前必须先确认宠物仍在同一块屏幕：
 * 只按时间判断会把 A 屏的旧画面直接当成 B 屏的实时内容发给模型。
 * 查询失败返回 null，调用方据此放弃复用缓存并重新采集。
 *
 * 与采集一样需要传入本轮用户消息：后端据此确认「这一轮确实要求看屏幕」。
 */
export async function getPetDisplayId(requestText: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const displayId = await invoke<string>("get_pet_display_id", { requestText });
    const trimmed = typeof displayId === "string" ? displayId.trim() : "";
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * 查询鼠标左键是否仍处于按下状态
 *
 * 原生窗口拖拽期间若用户停顿，前端收不到 `moved` 事件，仅靠静默超时会误判拖拽已结束，
 * 因此落位判定前需要查询真实按键状态；查询失败按「已松开」处理，保持原有行为。
 */
export async function isPrimaryMouseButtonDown(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }
  try {
    return await invoke<boolean>("is_primary_mouse_button_down");
  } catch {
    return false;
  }
}

/**
 * 读取 Windows 系统双击时限（毫秒）
 *
 * 双击判定必须跟随系统设置：系统默认约 500ms 且允许用户调高，
 * 若写死更短的窗口会把慢速双击误判成两次单击。非桌面环境或查询失败时回退 500ms。
 */
export async function getSystemDoubleClickMs(): Promise<number> {
  if (!isTauriRuntime()) {
    return 500;
  }
  try {
    const value = await invoke<number>("get_double_click_time");
    return Number.isFinite(value) && value > 0 ? value : 500;
  } catch {
    return 500;
  }
}

/** 查询主宠物窗口当前是否可见 */
export async function getPetVisibility(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("get_pet_visibility");
}

/** 查询当前窗口是否置顶 */
export async function getAlwaysOnTop(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return getCurrentWindow().isAlwaysOnTop();
}

/** 设置窗口置顶并同步系统托盘勾选状态 */
export async function setAlwaysOnTopEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_always_on_top_enabled", { enabled });
}

/** 设置锁定鼠标穿透并同步系统托盘勾选状态 */
export async function setPassthroughLocked(locked: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_passthrough_locked", { locked });
}

/** 设置锁定桌面位置并同步系统托盘勾选状态 */
export async function setLockPosition(locked: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_lock_position", { locked });
}

/** 设置自主漫步开关并同步系统托盘勾选状态 */
export async function setAutoWalkEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_auto_walk_enabled", { enabled });
}

/** 项目 GitHub 开源仓库地址 */
export const PROJECT_REPOSITORY_URL = "https://github.com/CYMR-1/Desktop_Pet";

const PREVIEW_APP_VERSION = "0.19.3";

/** 关于页允许打开的固定外部链接地址映射 */
export const ABOUT_LINK_URLS: Record<AboutLinkTarget, string> = {
  homepage: PROJECT_REPOSITORY_URL,
  repository: PROJECT_REPOSITORY_URL,
  star: PROJECT_REPOSITORY_URL,
  releases: `${PROJECT_REPOSITORY_URL}/releases`,
  changelog: `${PROJECT_REPOSITORY_URL}/releases/tag/v${PREVIEW_APP_VERSION}`,
  guide: `${PROJECT_REPOSITORY_URL}#readme`,
  issues: `${PROJECT_REPOSITORY_URL}/issues`,
};

/** 在 Windows 资源管理器中打开配置文件所在目录 */
export async function openConfigDir(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("open_config_dir");
}

/** 在系统默认浏览器中打开项目开源仓库主页 */
export async function openProjectRepository(): Promise<void> {
  if (!isTauriRuntime()) {
    if (typeof window !== "undefined") {
      window.open(PROJECT_REPOSITORY_URL, "_blank", "noopener,noreferrer");
    }
    return;
  }
  await invoke("open_project_repository");
}

/** 在系统默认浏览器中安全打开关于页白名单外部链接 */
export async function openAboutLink(target: AboutLinkTarget): Promise<void> {
  if (!isTauriRuntime()) {
    if (typeof window !== "undefined") {
      window.open(ABOUT_LINK_URLS[target], "_blank", "noopener,noreferrer");
    }
    return;
  }
  await invoke("open_about_link", { target });
}

const PREVIEW_MOCK_UPDATE_KEY = "desktop-pet.preview-mock-update";

/** 构造初始应用更新状态快照（浏览器预览模式初始值） */
function createEmptyAppUpdateState(): AppUpdateStateSnapshot {
  return {
    checking: false,
    checkResult: null,
    checkError: null,
    downloading: false,
    downloadProgress: null,
    downloadedPath: null,
    downloadedAssetName: null,
    downloadError: null,
    trigger: null,
  };
}

/** 复制更新状态快照，避免外部读取或监听回调意外修改预览内存状态 */
function cloneAppUpdateState(state: AppUpdateStateSnapshot): AppUpdateStateSnapshot {
  return {
    ...state,
    checkResult: state.checkResult ? { ...state.checkResult } : null,
    downloadProgress: state.downloadProgress ? { ...state.downloadProgress } : null,
  };
}

let previewUpdateState: AppUpdateStateSnapshot = createEmptyAppUpdateState();
let previewUpdateStateEpoch = 0;
const previewUpdateStateListeners = new Set<(state: AppUpdateStateSnapshot) => void>();

/** 更新预览模式内存更新状态并广播给所有订阅者 */
function setPreviewAppUpdateState(nextState: AppUpdateStateSnapshot): void {
  previewUpdateState = cloneAppUpdateState(nextState);
  for (const listener of [...previewUpdateStateListeners]) {
    listener(cloneAppUpdateState(previewUpdateState));
  }
}

/** 重置浏览器预览模式下的内存更新状态与监听集合（供 Vitest 单测隔离用例使用） */
export function resetPreviewAppUpdateState(): void {
  previewUpdateStateEpoch += 1;
  previewUpdateState = createEmptyAppUpdateState();
  previewUpdateStateListeners.clear();
}

/** 获取当前应用更新全生命周期状态快照（用于设置页挂载水合） */
export async function getAppUpdateState(): Promise<AppUpdateStateSnapshot> {
  if (!isTauriRuntime()) {
    return cloneAppUpdateState(previewUpdateState);
  }
  return invoke<AppUpdateStateSnapshot>("get_app_update_state");
}

/**
 * 合并初始水合快照与挂载期间提前到达的下载进度事件
 *
 * 打开设置页时，节流推送的 `about:update-download-progress` 可能先于 `get_app_update_state`
 * 的异步回包到达；此处确保水合 `updateResult` / `downloading` / `trigger` 的同时，
 * 不会把已收到的更大下载进度或终态向旧快照回退。
 */
export function mergeUpdateSnapshotWithLiveProgress(
  snapshot: AppUpdateStateSnapshot,
  liveProgress: AppUpdateDownloadProgress | null
): AppUpdateStateSnapshot {
  if (!liveProgress || !snapshot.downloading) {
    return snapshot;
  }
  const snapAssetName =
    snapshot.downloadProgress?.assetName ?? snapshot.checkResult?.assetName ?? null;
  const snapVersion =
    snapshot.downloadProgress?.version ?? snapshot.checkResult?.latestVersion ?? null;
  const sameAsset =
    snapAssetName === liveProgress.assetName &&
    (snapVersion === null || snapVersion === liveProgress.version);
  if (!sameAsset) {
    return snapshot;
  }
  if (liveProgress.status === "completed" && liveProgress.filePath) {
    return {
      ...snapshot,
      checkResult: snapshot.checkResult
        ? { ...snapshot.checkResult, downloadedPath: liveProgress.filePath }
        : null,
      downloading: false,
      downloadProgress: liveProgress,
      downloadedPath: liveProgress.filePath,
      downloadedAssetName: liveProgress.assetName,
      downloadError: null,
    };
  }
  if (liveProgress.status === "error" && liveProgress.error) {
    return {
      ...snapshot,
      downloading: false,
      downloadProgress: liveProgress,
      downloadError: liveProgress.error,
    };
  }
  if (
    liveProgress.status === "downloading" &&
    liveProgress.downloadedBytes > (snapshot.downloadProgress?.downloadedBytes ?? 0)
  ) {
    return {
      ...snapshot,
      downloadProgress: liveProgress,
    };
  }
  return snapshot;
}

/** 订阅后端推送的应用更新状态快照变更事件 */
export async function listenAppUpdateState(
  handler: (state: AppUpdateStateSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewUpdateStateListeners.add(handler);
    return () => {
      previewUpdateStateListeners.delete(handler);
    };
  }
  return safeListen<AppUpdateStateSnapshot>("about:update-state-changed", (event) => {
    handler(event.payload);
  });
}

/** 检查 GitHub Releases 最新正式版本（浏览器预览模式默认返回无更新，或读取调试模拟版本） */
export async function checkAppUpdate(): Promise<AppUpdateCheckResult> {
  if (!isTauriRuntime()) {
    const epoch = previewUpdateStateEpoch;
    setPreviewAppUpdateState({
      ...previewUpdateState,
      checking: true,
      checkError: null,
      trigger: "manual",
    });

    let mockVersion: string | null = null;
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(PREVIEW_MOCK_UPDATE_KEY)?.trim() ?? "";
        if (raw) {
          mockVersion = raw.replace(/^[vV]/, "");
        }
      } catch {
        mockVersion = null;
      }
    }
    const result: AppUpdateCheckResult = mockVersion
      ? (() => {
          const assetName = `DesktopPet_${mockVersion}_x64-setup.exe`;
          return {
            currentVersion: PREVIEW_APP_VERSION,
            latestVersion: mockVersion,
            hasUpdate: true,
            releaseUrl: `${ABOUT_LINK_URLS.releases}/tag/v${mockVersion}`,
            publishedAt: "2026-12-13T10:00:00Z",
            releaseName: `Desktop Pet v${mockVersion}`,
            downloadUrl: `${ABOUT_LINK_URLS.releases}/download/v${mockVersion}/${assetName}`,
            assetName,
            assetSize: 33_554_432,
            downloadedPath: null,
            previewMode: true,
          };
        })()
      : {
          currentVersion: PREVIEW_APP_VERSION,
          latestVersion: PREVIEW_APP_VERSION,
          hasUpdate: false,
          releaseUrl: ABOUT_LINK_URLS.releases,
          publishedAt: null,
          releaseName: null,
          downloadUrl: null,
          assetName: null,
          assetSize: null,
          downloadedPath: null,
          previewMode: true,
        };

    if (epoch === previewUpdateStateEpoch) {
      setPreviewAppUpdateState({
        checking: false,
        checkResult: result,
        checkError: null,
        downloading: false,
        downloadProgress: null,
        downloadedPath: null,
        downloadedAssetName: null,
        downloadError: null,
        trigger: "manual",
      });
    }
    return result;
  }
  return invoke<AppUpdateCheckResult>("check_app_update");
}

/** 订阅安装包下载实时进度事件（浏览器预览模式为空实现） */
export async function listenUpdateDownloadProgress(
  handler: (progress: AppUpdateDownloadProgress) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<AppUpdateDownloadProgress>("about:update-download-progress", (event) => {
    handler(event.payload);
  });
}

/** 下载更新安装包至本地更新目录（浏览器预览模式模拟平滑下载进度并同步预览更新状态） */
export async function downloadAppUpdate(
  request: AppUpdateDownloadRequest,
  onPreviewProgress?: (progress: AppUpdateDownloadProgress) => void
): Promise<AppUpdateDownloadResult> {
  if (!isTauriRuntime()) {
    const epoch = previewUpdateStateEpoch;
    const totalBytes =
      request.expectedSize && request.expectedSize > 0
        ? request.expectedSize
        : 33_554_432;
    const mockPath = `C:\\Users\\Preview\\AppData\\Roaming\\com.cymr.desktop-pet\\updates\\${request.assetName}`;
    const initialProgress: AppUpdateDownloadProgress = {
      version: request.version,
      assetName: request.assetName,
      downloadedBytes: 0,
      totalBytes,
      status: "downloading",
      filePath: null,
      error: null,
    };

    if (epoch === previewUpdateStateEpoch) {
      setPreviewAppUpdateState({
        ...previewUpdateState,
        downloading: true,
        downloadProgress: initialProgress,
        downloadError: null,
        trigger: "manual",
      });
    }

    for (const ratio of [0.25, 0.7, 1]) {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const downloadedBytes = Math.round(totalBytes * ratio);
      const completed = ratio >= 1;
      const progress: AppUpdateDownloadProgress = {
        version: request.version,
        assetName: request.assetName,
        downloadedBytes,
        totalBytes,
        status: completed ? "completed" : "downloading",
        filePath: completed ? mockPath : null,
        error: null,
      };
      onPreviewProgress?.(progress);
      if (epoch === previewUpdateStateEpoch) {
        if (completed) {
          setPreviewAppUpdateState({
            ...previewUpdateState,
            checkResult: previewUpdateState.checkResult
              ? {
                  ...previewUpdateState.checkResult,
                  downloadedPath: mockPath,
                }
              : null,
            downloading: false,
            downloadProgress: progress,
            downloadedPath: mockPath,
            downloadedAssetName: request.assetName,
            downloadError: null,
            trigger: "manual",
          });
        } else {
          setPreviewAppUpdateState({
            ...previewUpdateState,
            downloading: true,
            downloadProgress: progress,
            downloadError: null,
            trigger: "manual",
          });
        }
      }
    }
    return {
      version: request.version,
      assetName: request.assetName,
      filePath: mockPath,
      sizeBytes: totalBytes,
      alreadyExisted: false,
    };
  }
  return invoke<AppUpdateDownloadResult>("download_app_update", { request });
}

/** 启动已下载的更新安装程序或打开所在目录 */
export async function launchDownloadedUpdate(
  assetName: string,
  revealOnly = false
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("launch_downloaded_update", { assetName, revealOnly });
}

/** 切换并持久化当前宠物角色 */
export async function setCurrentPet(petId: PetId): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const current = readLocalPreviewSettings();
    const resolvedPetId = resolvePetId(petId);
    const byPetFeatures = readPreviewPetFeaturesByPet();
    const byPetPrompts = readPreviewPetSystemPromptsByPet();
    const next: AppSettings = {
      ...current,
      petId: resolvedPetId,
      petFeatures: projectPreviewPetFeatures(byPetFeatures, resolvedPetId),
      llm: {
        ...current.llm,
        systemPrompt: projectPreviewSystemPrompt(byPetPrompts, resolvedPetId),
      },
      revision: current.revision + 1,
    };
    persistPreviewSettings(next, byPetFeatures, byPetPrompts);
    return next;
  }
  return invoke<AppSettings>("set_current_pet", { petId });
}

/** 打开或聚焦独立设置窗口，并支持直达指定分区 */
export async function openSettingsWindow(section?: SettingsSection): Promise<void> {
  if (!isTauriRuntime()) {
    const targetUrl = section
      ? `?window=settings&section=${encodeURIComponent(section)}`
      : "?window=settings";
    window.open(targetUrl, "desktop-pet-settings", "width=960,height=620");
    return;
  }
  await invoke("open_settings_window", { section: section ?? null });
}

/** 最小化当前设置窗口（浏览器预览模式下安全降级为空操作） */
export async function minimizeSettingsWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await getCurrentWindow().minimize();
  } catch {
    // 忽略预览或窗口权限受限时的最小化异常
  }
}

/** 切换设置窗口最大化状态并返回切换后的布尔结果 */
export async function toggleMaximizeSettingsWindow(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }
  try {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return await win.isMaximized();
  } catch {
    return false;
  }
}

/** 查询设置窗口当前是否处于最大化状态 */
export async function isSettingsWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

/** 启动无边框设置窗口拖拽（浏览器预览模式下安全降级为空操作） */
export async function startSettingsWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // 忽略拖拽未命中标题栏或窗口状态异常时的拒绝
  }
}

/** 消费建窗期间缓存的目标设置分区（防止事件早于前端订阅发出而丢失） */
export async function consumePendingSettingsSection(): Promise<SettingsSection | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const section = await invoke<string | null>("consume_pending_settings_section");
  return isValidSettingsSection(section) ? section : null;
}

/** 安全关闭（隐藏）独立设置窗口 */
export async function closeSettingsWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("close_settings_window");
}

/** 打开或聚焦 AI 对话独立窗口 */
export async function openChatWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.open("?window=chat", "desktop-pet-chat", "width=420,height=580");
    return;
  }
  await invoke("open_chat_window");
}

/** 同步主窗口气泡聊天展开状态（由 Rust 后端扩展尺寸并保持底部中心稳定） */
export async function setBubbleChatOpen(open: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("set_bubble_chat_open", { open });
}

/** 安全关闭（隐藏）AI 对话独立窗口 */
export async function closeChatWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("close_chat_window");
}

/** 发送一轮 AI 对话请求，返回完整回复文本（流式增量同步经事件推送） */
export async function sendLlmChat(params: {
  requestId: string;
  petId: PetId;
  expectedRevision?: number | null;
  messages: ChatRequestMessage[];
}): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("当前处于浏览器预览模式，请在桌面端使用 AI 对话功能");
  }
  return invoke<string>("send_llm_chat", {
    requestId: params.requestId,
    petId: params.petId,
    expectedRevision: params.expectedRevision ?? null,
    messages: params.messages,
  });
}

/** 取消指定 requestId 的进行中 AI 对话请求 */
export async function cancelLlmChat(requestId: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke("cancel_llm_chat", { requestId });
}

/** 测试当前配置的大模型接口连通性（apiKey 为空值时复用后端已存密钥） */
export async function testLlmConnection(params: {
  baseUrl: string;
  model: string;
  apiKey?: string | null;
}): Promise<LlmTestResult> {
  if (!isTauriRuntime()) {
    throw new Error("当前处于浏览器预览模式，请在桌面端运行连通性测试");
  }
  return invoke<LlmTestResult>("test_llm_connection", {
    baseUrl: params.baseUrl,
    model: params.model,
    apiKey: params.apiKey ?? null,
  });
}

function buildPreviewShortcutStatuses(settings: AppSettings): ShortcutStatusItem[] {
  const actions: ShortcutActionId[] = [
    "toggleVisibility",
    "togglePassthrough",
    "toggleAlwaysOnTop",
    "toggleAutoWalk",
    "openChat",
    "openSettings",
    "togglePixelForm",
    "togglePixelFlight",
    "ringFrostBell",
    "toggleFrostFocus",
  ];
  return actions.map((action) => ({
    action,
    accelerator: settings.shortcuts.bindings[action] ?? "",
    registered: false,
    error: null,
  }));
}

/** 查询当前全局快捷键注册状态列表 */
export async function getShortcutStatuses(): Promise<ShortcutStatusItem[]> {
  if (!isTauriRuntime()) {
    return buildPreviewShortcutStatuses(readLocalPreviewSettings());
  }
  return invoke<ShortcutStatusItem[]>("get_shortcut_statuses");
}

/** 暂停或恢复全局快捷键响应，并返回最新注册状态列表 */
export async function setShortcutsPaused(paused: boolean): Promise<ShortcutStatusItem[]> {
  if (!isTauriRuntime()) {
    return buildPreviewShortcutStatuses(readLocalPreviewSettings());
  }
  return invoke<ShortcutStatusItem[]>("set_shortcuts_paused", { paused });
}

/** 安全退出整个 Desktop Pet 应用程序 */
export async function exitApp(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("exit_app");
}

/** 获取当前配置与版本、配置路径元信息 */
export async function getSettings(): Promise<SettingsPayload> {
  if (!isTauriRuntime()) {
    return {
      settings: readLocalPreviewSettings(),
      appVersion: PREVIEW_APP_VERSION,
      configPath: "浏览器本地预览（localStorage）",
      loadWarning: null,
    };
  }
  return invoke<SettingsPayload>("get_settings");
}

/** 增量更新非 LLM 应用设置并立即生效 */
export async function patchSettings(patch: AppSettingsPatch): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const current = readLocalPreviewSettings();
    const nextPetId = patch.petId === undefined ? current.petId : resolvePetId(patch.petId);
    const byPetFeatures = readPreviewPetFeaturesByPet();
    const byPetPrompts = readPreviewPetSystemPromptsByPet();
    const next: AppSettings = {
      ...current,
      ...patch,
      petId: nextPetId,
      settingsTheme:
        patch.settingsTheme === undefined
          ? current.settingsTheme
          : sanitizeSettingsTheme(patch.settingsTheme),
      // 切角后必须按新角色重新投影：`current.petFeatures` / `current.llm.systemPrompt`
      // 仍是上一个角色的切片，直接沿用会让界面显示成「别人的设置」
      petFeatures:
        patch.petId === undefined
          ? current.petFeatures
          : projectPreviewPetFeatures(byPetFeatures, nextPetId),
      llm:
        patch.petId === undefined
          ? current.llm
          : {
              ...current.llm,
              systemPrompt: projectPreviewSystemPrompt(byPetPrompts, nextPetId),
            },
      shortcuts: patch.shortcuts
        ? {
            enabled: patch.shortcuts.enabled,
            bindings: sanitizePreviewShortcutBindings(patch.shortcuts.bindings),
          }
        : current.shortcuts,
      sound: patch.sound
        ? sanitizePreviewSoundSettings({ ...current.sound, ...patch.sound })
        : current.sound,
      reminders: patch.reminders
        ? sanitizePreviewReminderSettings({ ...current.reminders, ...patch.reminders })
        : current.reminders,
      companion: patch.companion
        ? sanitizePreviewCompanionSettings({ ...current.companion, ...patch.companion })
        : current.companion,
      context: patch.context
        ? sanitizePreviewContextSettings({ ...current.context, ...patch.context })
        : current.context,
      revision: current.revision + 1,
    };
    persistPreviewSettings(next, byPetFeatures, byPetPrompts);
    return next;
  }
  return invoke<AppSettings>("patch_settings", { patch });
}

/**
 * 提交某角色专属功能的设置补丁
 *
 * `ownerPetId` 由调用方在编辑发起时捕获，后端据此校验归属；
 * 浏览器预览下按同样的「角色 → 功能」层级写回，保证两种运行环境语义一致。
 */
export async function patchPetFeatureSettings(
  update: PetFeatureSettingsUpdate
): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const current = readLocalPreviewSettings();
    // 归属由 ownerPetId 明确指定（与后端一致）：写进嵌套存储，再投影当前角色的切片
    const byPet = withPreviewPetFeature(
      readPreviewPetFeaturesByPet(),
      update.ownerPetId,
      update.featureId,
      update.patch
    );
    const byPetPrompts = readPreviewPetSystemPromptsByPet();
    const next: AppSettings = {
      ...current,
      petFeatures: projectPreviewPetFeatures(byPet, current.petId),
      revision: current.revision + 1,
    };
    persistPreviewSettings(next, byPet, byPetPrompts);
    return next;
  }
  return invoke<AppSettings>("patch_pet_feature_settings", { update });
}

/** 独立保存大模型配置与角色人设 */
export async function saveLlmSettings(update: LlmSettingsUpdate): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const current = readLocalPreviewSettings();
    const byPetFeatures = readPreviewPetFeaturesByPet();
    const byPetPrompts = { ...readPreviewPetSystemPromptsByPet() };
    const targetPetId = resolvePetId(update.expectedPetId ?? current.petId);
    if (update.systemPromptTouched) {
      if (update.systemPrompt.trim().length > 0) {
        byPetPrompts[targetPetId] = update.systemPrompt;
      } else {
        delete byPetPrompts[targetPetId];
      }
    }
    const nextHasApiKey =
      update.apiKeyUpdate === ""
        ? false
        : typeof update.apiKeyUpdate === "string" && update.apiKeyUpdate.length > 0
          ? true
          : current.llm.hasApiKey;
    const next: AppSettings = {
      ...current,
      revision: current.revision + 1,
      llm: {
        enabled: update.enabled,
        baseUrl: update.baseUrl,
        model: update.model,
        hasApiKey: nextHasApiKey,
        systemPrompt: projectPreviewSystemPrompt(byPetPrompts, current.petId),
        screenViewEnabled:
          update.screenViewEnabled ?? current.llm.screenViewEnabled ?? false,
      },
    };
    persistPreviewSettings(next, byPetFeatures, byPetPrompts);
    return next;
  }
  return invoke<AppSettings>("save_llm_settings", { update });
}

/** 恢复默认设置 */
export async function resetSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const current = readLocalPreviewSettings();
    const next: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      revision: current.revision + 1,
    };
    // 重置时同步清空所有角色专属配置与自定义人设，避免恢复默认后残留旧角色数据
    persistPreviewSettings(next, {}, {});
    return next;
  }
  return invoke<AppSettings>("reset_settings");
}

/** 订阅窗口移动事件（用于拖拽结束后边界校正） */
export async function subscribeWindowMoved(onMoved: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return getCurrentWindow().onMoved(() => {
    onMoved();
  });
}

/** 订阅来自 Rust 后端的配置变更广播 */
export async function subscribeSettingsChanged(
  onChange: (settings: AppSettings) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<AppSettings>("pet:settings-changed", (event) => {
    onChange(event.payload);
  });
}

/** 订阅主宠物窗口可见状态变化事件 */
export async function subscribePetVisibilityChanged(
  onChange: (visible: boolean) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<boolean>("pet:visibility-changed", (event) => {
    onChange(Boolean(event.payload));
  });
}

/** 订阅来自 Rust 后端的设置窗口分区跳转事件 */
export async function subscribeSettingsNavigate(
  onNavigate: (section: SettingsSection) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<string>("pet:settings-navigate", (event) => {
    if (isValidSettingsSection(event.payload)) {
      onNavigate(event.payload);
    }
  });
}

/** 订阅独立菜单弹窗实时展示状态（仅 `menu` 窗口使用） */
export async function subscribeContextMenuState(
  onState: (state: ContextMenuPopupState) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ContextMenuPopupState>("pet:menu-state", (event) => {
    if (event.payload) {
      onState(event.payload);
    }
  });
}

/** 订阅来自独立菜单弹窗的用户动作指令（仅 `main` 窗口使用） */
export async function subscribeContextMenuAction(
  onAction: (action: ContextMenuAction) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ContextMenuAction>("pet:menu-action", (event) => {
    if (event.payload && typeof event.payload.type === "string") {
      onAction(event.payload);
    }
  });
}

/** 订阅后端主动收起独立菜单弹窗的通知（例如 `menu` 失焦或游戏隐藏），回传被关闭会话的 requestSeq */
export async function subscribeContextMenuClosed(
  onClosed: (requestSeq: number | null) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<{ requestSeq?: number | null }>("pet:menu-closed", (event) => {
    onClosed(event.payload?.requestSeq ?? null);
  });
}

/** 订阅主宠物窗口失焦事件（用于点击窗口外部时自动关闭右键菜单） */
export async function subscribeWindowBlurred(onBlur: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen("pet:window-blurred", () => {
    onBlur();
  });
}

/** 订阅后端主动收起气泡聊天通知（例如游戏兼容隐藏触发气泡收缩时同步通知前端） */
export async function subscribeBubbleChatClosed(onClosed: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen("pet:bubble-chat-closed", () => {
    onClosed();
  });
}

/** 订阅主窗口尺寸调整完成事件（用于缩扩后按新视口重算交互热区） */
export async function subscribeMainWindowResized(onResized: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen("pet:main-window-resized", () => {
    onResized();
  });
}

/** 光标视线跟随事件名（与 `src-tauri/src/lib.rs` 的 `pet:cursor-look` 广播保持一致） */
export const PET_CURSOR_LOOK_EVENT = "pet:cursor-look";

/**
 * 订阅光标视线跟随事件
 *
 * Rust 后台热区轮询每 60ms 持有全局光标坐标，光标靠近宠物窗口时推送窗口内逻辑坐标，
 * 前端据此计算视线偏移；光标离开窗口范围时推送一次 `active: false` 用于复位。
 */
export async function subscribeCursorLook(
  onLook: (event: CursorLookEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<CursorLookEvent>(PET_CURSOR_LOOK_EVENT, (event) => {
    const payload = event.payload;
    // 脏数据（NaN / 缺字段）会让后续 translate 计算得到非法值，这里直接丢弃
    if (!payload || !Number.isFinite(payload.x) || !Number.isFinite(payload.y)) {
      return;
    }
    onLook({ x: payload.x, y: payload.y, active: payload.active === true });
  });
}

/** 订阅来自 Rust 后端的 AI 对话流式增量事件 */
export async function subscribeChatDelta(
  onDelta: (event: ChatDeltaEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ChatDeltaEvent>("pet:chat-delta", (event) => {
    onDelta(event.payload);
  });
}

/** 订阅来自 Rust 后端的主宠物回复气泡摘要事件 */
export async function subscribeChatReplyBubble(
  onReply: (event: ChatReplyBubbleEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ChatReplyBubbleEvent>("pet:chat-reply-bubble", (event) => {
    onReply(event.payload);
  });
}

/**
 * 订阅独立对话窗口的实时流式镜像事件（仅在 `chat` 窗口发起对话时广播）
 * 用于让桌面气泡与对话窗口显示同一轮内容，避免两端不同步
 */
export async function subscribeChatBubbleStream(
  onStream: (event: ChatBubbleStreamEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ChatBubbleStreamEvent>("pet:chat-bubble-stream", (event) => {
    onStream(event.payload);
  });
}

/** 从本机配置目录读取指定角色的 AI 会话历史 */
export async function getChatHistoryRemote(petId: PetId): Promise<ChatMessage[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<ChatMessage[]>("get_chat_history", { petId });
}

/** 将指定角色的 AI 会话历史原子保存至本机配置目录并广播同步 */
export async function saveChatHistoryRemote(
  petId: PetId,
  messages: ChatMessage[]
): Promise<ChatMessage[]> {
  if (!isTauriRuntime()) {
    return messages;
  }
  return invoke<ChatMessage[]>("save_chat_history", { petId, messages });
}

/**
 * 把新消息追加到指定角色的会话历史
 *
 * 追加、按 id 去重与裁剪全部在后端同一临界区内完成，
 * 因此气泡窗口与独立对话窗口并发发送时不会互相覆盖。
 */
export async function appendChatMessagesRemote(
  petId: PetId,
  messages: ChatMessage[],
  expectedClearGeneration?: number | null
): Promise<ChatHistoryAppendResult> {
  if (!isTauriRuntime()) {
    return { messages, revision: 0 };
  }
  return invoke<ChatHistoryAppendResult>("append_chat_messages", {
    petId,
    messages,
    expectedClearGeneration: expectedClearGeneration ?? null,
  });
}

/**
 * 原子迁移旧版 localStorage 对话历史到后端持久层
 *
 * 后端在同一临界区内读取当前记录并按 id 去重合并，保留并发窗口已写入的新消息；
 * 浏览器预览模式则走本地按 id 合并并写回 localStorage。
 */
export async function migrateChatHistoryRemote(
  petId: PetId,
  legacyMessages: ChatMessage[]
): Promise<ChatHistoryAppendResult> {
  if (!isTauriRuntime()) {
    const storageKey = `desktop-pet.chat-history.${petId}`;
    let existing: ChatMessage[] = [];
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            existing = parsed as ChatMessage[];
          }
        }
      } catch {
        existing = [];
      }
    }
    const merged: ChatMessage[] = [];
    const seen = new Set<string>();
    for (const item of [...existing, ...legacyMessages]) {
      if (!item || typeof item.id !== "string" || seen.has(item.id)) {
        continue;
      }
      seen.add(item.id);
      merged.push(item);
    }
    const trimmed = merged.slice(-60);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(trimmed));
      } catch {
        // 忽略浏览器预览存储空间受限异常
      }
    }
    return { messages: trimmed, revision: 0 };
  }
  return invoke<ChatHistoryAppendResult>("migrate_chat_history", {
    petId,
    legacyMessages,
  });
}

/** 清空本机配置目录中指定角色的 AI 会话历史，并返回新的修订号与清空代次 */
export async function clearChatHistoryRemote(petId: PetId): Promise<ChatHistoryClearResult> {
  if (!isTauriRuntime()) {
    return { revision: 0, clearGeneration: 0 };
  }
  return invoke<ChatHistoryClearResult>("clear_chat_history", { petId });
}

/** 订阅跨窗口 AI 会话历史变更事件 */
export async function subscribeChatHistoryChanged(
  onChange: (event: ChatHistoryChangedEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<ChatHistoryChangedEvent>("pet:chat-history-changed", (event) => {
    onChange(event.payload);
  });
}

/** 订阅 Windows 游戏兼容模式全屏检测状态变化事件 */
export async function subscribeGameCompatChanged(
  onChange: (event: GameCompatChangedEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<GameCompatChangedEvent>("pet:game-compat-changed", (event) => {
    onChange(event.payload);
  });
}

export interface TrayEventHandlers {
  onSwitchPet: (petId: PetId) => void;
  onPassthroughChanged: (locked: boolean) => void;
  onAlwaysOnTopChanged: (enabled: boolean) => void;
}

/** 订阅来自 Rust 系统托盘的控制事件 */
export async function subscribeTrayEvents(handlers: TrayEventHandlers): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const unlistenSwitch = await safeListen<string>("pet:switch", (event) => {
    if (isValidPetId(event.payload)) {
      handlers.onSwitchPet(event.payload);
    }
  });

  const unlistenPassthrough = await safeListen<boolean>("pet:passthrough-changed", (event) => {
    handlers.onPassthroughChanged(Boolean(event.payload));
  });

  const unlistenAlwaysOnTop = await safeListen<boolean>("pet:always-on-top-changed", (event) => {
    handlers.onAlwaysOnTopChanged(Boolean(event.payload));
  });

  return () => {
    unlistenSwitch();
    unlistenPassthrough();
    unlistenAlwaysOnTop();
  };
}

/** 向主窗口发送像素形态手动控制指令（设置窗口调用） */
export async function emitPixelFormCommand(action: PixelFormCommandAction): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }
  try {
    await emitTo("main", "pet:pixel-form-command", action);
    return true;
  } catch {
    return false;
  }
}

/** 订阅来自设置窗口的像素形态手动控制指令（主窗口调用） */
export async function subscribePixelFormCommand(
  onCommand: (action: PixelFormCommandAction) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<PixelFormCommandAction>("pet:pixel-form-command", (event) => {
    if (event.payload === "toggleForm" || event.payload === "toggleFlight") {
      onCommand(event.payload);
    }
  });
}

/** 广播主窗口当前的像素形态与飞行状态，供设置窗口按钮实时同步 */
export async function emitPixelFormRuntimeState(state: PixelFormRuntimeState): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await emit("pet:pixel-form-state", state);
  } catch {
    // 同步失败不影响主窗口状态机运行
  }
}

/** 订阅主窗口广播的像素形态与飞行实时状态（设置窗口调用） */
export async function subscribePixelFormRuntimeState(
  onState: (state: PixelFormRuntimeState) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<PixelFormRuntimeState>("pet:pixel-form-state", (event) => {
    if (event.payload && typeof event.payload.petId === "string") {
      onState(event.payload);
    }
  });
}

/** 请求主窗口立即上报一次当前像素形态实时状态（设置窗口打开/切换角色时调用） */
export async function requestPixelFormRuntimeState(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await emitTo("main", "pet:pixel-form-state-request", null);
  } catch {
    // 主窗口未就绪时忽略，待主窗口后续状态变化自动同步
  }
}

/** 订阅设置窗口发出的像素形态状态查询请求（主窗口调用） */
export async function subscribePixelFormStateRequest(
  onRequest: () => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen("pet:pixel-form-state-request", () => {
    onRequest();
  });
}

/** 向主窗口发送绯雪「铃音祈福」手动控制指令（设置窗口调用） */
export async function emitFrostBellCommand(action: FrostBellCommandAction): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }
  try {
    await emitTo("main", "pet:frost-bell-command", action);
    return true;
  } catch {
    return false;
  }
}

/** 订阅来自设置窗口或全局快捷键的「铃音祈福」控制指令（主窗口调用） */
export async function subscribeFrostBellCommand(
  onCommand: (action: FrostBellCommandAction) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<FrostBellCommandAction>("pet:frost-bell-command", (event) => {
    if (event.payload === "ringBell" || event.payload === "toggleFocus") {
      onCommand(event.payload);
    }
  });
}

/** 广播主窗口当前的「铃音祈福」运行态（当日护符与凝霜守望倒计时） */
export async function emitFrostBellRuntimeState(state: FrostBellRuntimeState): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await emit("pet:frost-bell-state", state);
  } catch {
    // 同步失败不影响主窗口状态运行
  }
}

/** 订阅主窗口广播的「铃音祈福」实时运行态（设置窗口调用） */
export async function subscribeFrostBellRuntimeState(
  onState: (state: FrostBellRuntimeState) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<FrostBellRuntimeState>("pet:frost-bell-state", (event) => {
    if (event.payload && typeof event.payload.petId === "string") {
      onState(event.payload);
    }
  });
}

/** 请求主窗口立即上报一次「铃音祈福」运行态（设置窗口打开或切换角色时调用） */
export async function requestFrostBellRuntimeState(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await emitTo("main", "pet:frost-bell-state-request", null);
  } catch {
    // 主窗口未就绪时忽略，待后续状态变化自动同步
  }
}

/** 订阅设置窗口发出的「铃音祈福」运行态查询请求（主窗口调用） */
export async function subscribeFrostBellStateRequest(
  onRequest: () => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen("pet:frost-bell-state-request", () => {
    onRequest();
  });
}

const PREVIEW_COMPANION_STORAGE_KEY = "desktop-pet.preview-companion-profile";
let previewCompanionRevision = 0;
const previewCompanionListeners = new Set<(snapshot: CompanionProfileSnapshot) => void>();

function readPreviewCompanionProfile(): CompanionProfile {
  const empty: CompanionProfile = { schemaVersion: 1, pets: {} };
  if (typeof window === "undefined") {
    return empty;
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_COMPANION_STORAGE_KEY);
    if (!raw) {
      return empty;
    }
    const parsed = JSON.parse(raw) as Partial<CompanionProfile>;
    if (!parsed || typeof parsed.pets !== "object" || parsed.pets === null) {
      return empty;
    }
    return {
      schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1,
      pets: { ...parsed.pets },
    };
  } catch {
    return empty;
  }
}

function writePreviewCompanionProfile(profile: CompanionProfile): CompanionProfileSnapshot {
  previewCompanionRevision += 1;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PREVIEW_COMPANION_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // 忽略浏览器预览存储受限异常
    }
  }
  const snapshot: CompanionProfileSnapshot = {
    profile,
    revision: previewCompanionRevision,
  };
  for (const listener of [...previewCompanionListeners]) {
    listener(snapshot);
  }
  return snapshot;
}

function resolvePreviewLocalDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;
}

/** 读取全部角色的陪伴档案快照 */
export async function getCompanionProfile(): Promise<CompanionProfileSnapshot> {
  if (!isTauriRuntime()) {
    return {
      profile: readPreviewCompanionProfile(),
      revision: previewCompanionRevision,
    };
  }
  return invoke<CompanionProfileSnapshot>("get_companion_profile");
}

/** 记录一条角色陪伴事件并返回最新陪伴档案快照 */
export async function recordCompanionEvent(
  request: RecordCompanionEventRequest
): Promise<CompanionProfileSnapshot> {
  if (!isTauriRuntime()) {
    const profile = readPreviewCompanionProfile();
    const targetPetId = resolvePetId(request.petId);
    const prev = profile.pets[targetPetId] ?? {
      activeDates: [],
      interactionCount: 0,
      patCount: 0,
      chatTurns: 0,
      focusCompletedCount: 0,
      totalCompanionMinutes: 0,
      lastActiveAt: null,
    };
    const dateKey = request.dateKey ?? resolvePreviewLocalDateKey();
    const activeDates = prev.activeDates.includes(dateKey)
      ? [...prev.activeDates]
      : [...prev.activeDates, dateKey].sort();
    const nextStats = {
      ...prev,
      activeDates,
      lastActiveAt: Date.now(),
    };
    if (request.event === "interaction") {
      nextStats.interactionCount += Math.min(50, Math.max(1, Math.round(request.amount ?? 1)));
    } else if (request.event === "headPat") {
      nextStats.patCount += 1;
    } else if (request.event === "chatTurn") {
      nextStats.chatTurns += 1;
    } else if (request.event === "focusCompleted") {
      nextStats.focusCompletedCount += 1;
    } else if (request.event === "companionMinutes") {
      nextStats.totalCompanionMinutes += Math.min(
        60,
        Math.max(1, Math.round(request.amount ?? 1))
      );
    }
    return writePreviewCompanionProfile({
      ...profile,
      pets: {
        ...profile.pets,
        [targetPetId]: nextStats,
      },
    });
  }
  return invoke<CompanionProfileSnapshot>("record_companion_event", { request });
}

/** 清空指定角色或全部角色的陪伴档案（独立于恢复默认设置） */
export async function resetCompanionProfile(
  petId?: PetId | null
): Promise<CompanionProfileSnapshot> {
  if (!isTauriRuntime()) {
    const profile = readPreviewCompanionProfile();
    if (petId && petId.trim().length > 0) {
      const nextPets = { ...profile.pets };
      delete nextPets[petId];
      return writePreviewCompanionProfile({
        ...profile,
        pets: nextPets,
      });
    }
    return writePreviewCompanionProfile({
      schemaVersion: 1,
      pets: {},
    });
  }
  return invoke<CompanionProfileSnapshot>("reset_companion_profile", {
    petId: petId ?? null,
  });
}

/** 订阅跨窗口陪伴档案更新事件 */
export async function subscribeCompanionProfileChanged(
  onChange: (snapshot: CompanionProfileSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewCompanionListeners.add(onChange);
    return () => {
      previewCompanionListeners.delete(onChange);
    };
  }
  return safeListen<CompanionProfileSnapshot>("pet:companion-profile-changed", (event) => {
    onChange(event.payload);
  });
}

const previewCountdownCmdListeners = new Set<(command: CountdownCommand) => void>();
const previewCountdownStateListeners = new Set<(state: CustomCountdownState) => void>();
const previewCountdownReqListeners = new Set<() => void>();

/** 向主窗口发送通用桌面倒计时控制指令（设置窗口调用） */
export async function emitCountdownCommand(command: CountdownCommand): Promise<boolean> {
  if (!isTauriRuntime()) {
    for (const listener of [...previewCountdownCmdListeners]) {
      listener(command);
    }
    return true;
  }
  try {
    await emitTo("main", "pet:countdown-command", command);
    return true;
  } catch {
    return false;
  }
}

/** 订阅来自设置窗口的通用桌面倒计时控制指令（主窗口调用） */
export async function subscribeCountdownCommand(
  onCommand: (command: CountdownCommand) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewCountdownCmdListeners.add(onCommand);
    return () => {
      previewCountdownCmdListeners.delete(onCommand);
    };
  }
  return safeListen<CountdownCommand>("pet:countdown-command", (event) => {
    if (event.payload && (event.payload.action === "start" || event.payload.action === "cancel")) {
      onCommand(event.payload);
    }
  });
}

/** 广播主窗口当前通用桌面倒计时运行态（主窗口调用） */
export async function emitCountdownState(state: CustomCountdownState): Promise<void> {
  if (!isTauriRuntime()) {
    for (const listener of [...previewCountdownStateListeners]) {
      listener(state);
    }
    return;
  }
  try {
    await emit("pet:countdown-state", state);
  } catch {
    // 同步失败不影响主窗口计时运行
  }
}

/** 订阅通用桌面倒计时实时状态（设置窗口调用） */
export async function subscribeCountdownState(
  onState: (state: CustomCountdownState) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewCountdownStateListeners.add(onState);
    return () => {
      previewCountdownStateListeners.delete(onState);
    };
  }
  return safeListen<CustomCountdownState>("pet:countdown-state", (event) => {
    if (event.payload && typeof event.payload.active === "boolean") {
      onState(event.payload);
    }
  });
}

/** 请求主窗口立即上报一次当前倒计时运行态 */
export async function requestCountdownState(): Promise<void> {
  if (!isTauriRuntime()) {
    for (const listener of [...previewCountdownReqListeners]) {
      listener();
    }
    return;
  }
  try {
    await emitTo("main", "pet:countdown-state-request", null);
  } catch {
    // 忽略主窗口未就绪异常
  }
}

/** 订阅设置窗口发出的倒计时状态查询请求 */
export async function subscribeCountdownStateRequest(
  onRequest: () => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewCountdownReqListeners.add(onRequest);
    return () => {
      previewCountdownReqListeners.delete(onRequest);
    };
  }
  return safeListen("pet:countdown-state-request", () => {
    onRequest();
  });
}

const EMPTY_ENV_CONTEXT_SNAPSHOT: EnvContextSnapshot = {
  media: { playing: false, title: "", artist: "" },
  foregroundCategory: null,
};

function sanitizeForegroundCategory(raw: unknown): ForegroundCategory | null {
  if (raw === "coding" || raw === "office" || raw === "creative" || raw === "media") {
    return raw;
  }
  return null;
}

function sanitizeEnvContextSnapshot(
  raw: Partial<EnvContextSnapshot> | null | undefined
): EnvContextSnapshot {
  if (!raw || typeof raw !== "object") {
    return EMPTY_ENV_CONTEXT_SNAPSHOT;
  }
  const playing = Boolean(raw.media?.playing);
  return {
    media: {
      playing,
      title: playing && typeof raw.media?.title === "string" ? raw.media.title : "",
      artist: playing && typeof raw.media?.artist === "string" ? raw.media.artist : "",
    },
    foregroundCategory: sanitizeForegroundCategory(raw.foregroundCategory),
  };
}

/** 查询当前内存中的系统环境联动快照（SMTC 播放态与前景应用类别；预览模式返回空快照） */
export async function getEnvContextSnapshot(): Promise<EnvContextSnapshot> {
  if (!isTauriRuntime()) {
    return EMPTY_ENV_CONTEXT_SNAPSHOT;
  }
  const snapshot = await invoke<EnvContextSnapshot>("get_env_context_snapshot");
  return sanitizeEnvContextSnapshot(snapshot);
}

/** 订阅后端推送的系统环境联动变化通知（仅 main 与 settings 窗口消费） */
export async function subscribeEnvContextChanged(
  onSnapshot: (snapshot: EnvContextSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return safeListen<EnvContextSnapshot>("pet:env-context-changed", (event) => {
    onSnapshot(sanitizeEnvContextSnapshot(event.payload));
  });
}

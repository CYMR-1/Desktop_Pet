import { getPetProfile } from "../../../core/petRegistry";
import type {
  AppSettings,
  LlmSettingsUpdate,
  LlmTestResult,
  PetId,
  PublicLlmSettings,
} from "../../../core/types";

/** LLM 表单受追踪字段 */
export type LlmTrackedField =
  | "enabled"
  | "baseUrl"
  | "model"
  | "screenViewEnabled"
  | "apiKey"
  | "systemPrompt";

/** 全局连接字段（非人设、非密钥） */
export type LlmGlobalField = "enabled" | "baseUrl" | "model" | "screenViewEnabled";

/** 全局连接字段值映射（与 `PublicLlmSettings` 对应字段同构） */
export type LlmGlobalFieldValues = Pick<PublicLlmSettings, LlmGlobalField>;

/** 密钥编辑意图 */
export type LlmApiKeyMode = "keep" | "replace" | "clear";

/** 操作反馈状态 */
export interface LlmFeedback {
  kind: "idle" | "success" | "error";
  message: string;
}

/** 前端字段级校验错误 */
export interface LlmFieldErrors {
  baseUrl?: string;
  model?: string;
}

/** 人设编辑归属与当前桌面角色不一致提示 */
export interface LlmOwnerMismatch {
  editingPetId: PetId;
  activePetId: PetId;
}

/** 纯 TS LLM 与人设草稿状态 */
export interface LlmDraftState {
  // 全局连接草稿
  enabled: boolean;
  baseUrl: string;
  model: string;
  screenViewEnabled: boolean;
  apiKeyMode: LlmApiKeyMode;
  apiKeyInput: string;

  // 按角色隔离的人设草稿
  personaOwnerPetId: PetId;
  systemPrompt: string;
  systemPromptTouched: boolean;

  // 服务端基线与版本代数
  activePetId: PetId;
  savedPetId: PetId;
  savedLlm: PublicLlmSettings;
  editGeneration: number;
  fieldEditGen: Record<LlmTrackedField, number>;
  dirtyFields: Record<LlmTrackedField, boolean>;
  discardGeneration: number;

  // 异步执行态与结果
  saving: boolean;
  resettingPersona: boolean;
  testing: boolean;
  activeTestToken: number;
  feedback: LlmFeedback;
  testResult: LlmTestResult | null;
}

/** 发起保存时捕获的代次与载荷快照 */
export interface LlmSaveSubmission {
  submittedFieldGen: Record<LlmTrackedField, number>;
  submittedOwnerPetId: PetId;
  payload: LlmSettingsUpdate;
}

/** 发起连通性测试时绑定的参数指纹 */
export interface LlmTestSubmission {
  token: number;
  baseUrl: string;
  model: string;
  apiKeyMode: LlmApiKeyMode;
  apiKeyInput: string;
  savedBaseUrl: string;
  savedHasApiKey: boolean;
  discardGeneration: number;
  apiKeyParam: string | null;
}

/** 发起异步重置人设时捕获的快照 */
export interface LlmResetPersonaSubmission {
  submittedFieldGen: Record<LlmTrackedField, number>;
  targetPetId: PetId;
  payload: LlmSettingsUpdate;
}

const ALL_TRACKED_FIELDS: LlmTrackedField[] = [
  "enabled",
  "baseUrl",
  "model",
  "screenViewEnabled",
  "apiKey",
  "systemPrompt",
];

function createEmptyFieldGen(): Record<LlmTrackedField, number> {
  return {
    enabled: 0,
    baseUrl: 0,
    model: 0,
    screenViewEnabled: 0,
    apiKey: 0,
    systemPrompt: 0,
  };
}

function createEmptyDirtyFields(): Record<LlmTrackedField, boolean> {
  return {
    enabled: false,
    baseUrl: false,
    model: false,
    screenViewEnabled: false,
    apiKey: false,
    systemPrompt: false,
  };
}

function resolveEffectivePrompt(rawPrompt: string, petId: PetId): string {
  return rawPrompt.trim() ? rawPrompt : getPetProfile(petId).defaultSystemPrompt;
}

/**
 * 校验 AI 接口地址（与后端 `llm::normalize_chat_completions_url` 规则完全对齐）
 */
export function validateLlmBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "请填写 API Base URL";
  }
  if (trimmed.includes("#")) {
    return "API Base URL 不能包含 # 片段标识";
  }

  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd > 0) {
    const authority = trimmed.slice(schemeEnd + 3).split(/[/?#]/)[0] ?? "";
    if (authority.includes("@")) {
      return "API Base URL 不能包含用户名或密码信息";
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "API Base URL 格式无效，请填写完整的 https:// 地址";
  }

  if (parsed.username || parsed.password) {
    return "API Base URL 不能包含用户名或密码信息";
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    return "API Base URL 仅支持 https://（本机调试允许 http://localhost 或 127.0.0.1）";
  }

  if (protocol === "http:") {
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1";
    if (!isLoopback) {
      return "远程 API Base URL 必须使用 https://，仅 localhost / 127.0.0.1 / [::1] 允许 http://";
    }
  }

  return null;
}

/**
 * 前端字段级校验（与后端 `save_llm_settings` 语义对齐）
 *
 * - 只要 `enabled || baseUrl.trim() !== ""` 就校验 `http/https` URL 合法性；
 * - `enabled` 时校验 `model` 非空。
 */
export function validateLlmDraft(
  draft: Pick<LlmDraftState, "enabled" | "baseUrl" | "model">
): LlmFieldErrors {
  const errors: LlmFieldErrors = {};
  if (draft.enabled || draft.baseUrl.trim() !== "") {
    const urlError = validateLlmBaseUrl(draft.baseUrl);
    if (urlError) {
      errors.baseUrl = urlError;
    }
  }
  if (draft.enabled && draft.model.trim() === "") {
    errors.model = "启用 AI 对话时请填写模型名称";
  }
  return errors;
}

/** 连通性测试前置参数校验（始终要求合法 URL 与非空模型名） */
export function validateLlmTestParams(
  draft: Pick<LlmDraftState, "baseUrl" | "model">
): LlmFieldErrors {
  const errors: LlmFieldErrors = {};
  const urlError = validateLlmBaseUrl(draft.baseUrl);
  if (urlError) {
    errors.baseUrl = urlError;
  }
  if (draft.model.trim() === "") {
    errors.model = "测试连接前请填写模型名称";
  }
  return errors;
}

/** 创建初始 LLM 与人设草稿状态 */
export function createInitialLlmDraftState(
  llm: PublicLlmSettings,
  petId: PetId
): LlmDraftState {
  const effectivePrompt = resolveEffectivePrompt(llm.systemPrompt, petId);
  return {
    enabled: llm.enabled,
    baseUrl: llm.baseUrl,
    model: llm.model,
    screenViewEnabled: llm.screenViewEnabled,
    apiKeyMode: "keep",
    apiKeyInput: "",
    personaOwnerPetId: petId,
    systemPrompt: effectivePrompt,
    systemPromptTouched: false,
    activePetId: petId,
    savedPetId: petId,
    savedLlm: { ...llm },
    editGeneration: 0,
    fieldEditGen: createEmptyFieldGen(),
    dirtyFields: createEmptyDirtyFields(),
    discardGeneration: 0,
    saving: false,
    resettingPersona: false,
    testing: false,
    activeTestToken: 0,
    feedback: { kind: "idle", message: "" },
    testResult: null,
  };
}

/** 计算当前草稿是否存在任意未保存修改 */
export function isLlmDraftDirty(state: LlmDraftState): boolean {
  return ALL_TRACKED_FIELDS.some((field) => state.dirtyFields[field]);
}

/** 若人设已被触碰或正在重置且编辑归属角色不同于当前桌面角色，返回错位提示 */
export function getLlmOwnerMismatch(state: LlmDraftState): LlmOwnerMismatch | null {
  if (
    (state.systemPromptTouched || state.resettingPersona) &&
    state.personaOwnerPetId !== state.activePetId
  ) {
    return {
      editingPetId: state.personaOwnerPetId,
      activePetId: state.activePetId,
    };
  }
  return null;
}

/** 更新全局连接字段（递增单调 `editGeneration`） */
export function updateLlmGlobalField<K extends LlmGlobalField>(
  state: LlmDraftState,
  field: K,
  value: PublicLlmSettings[K]
): LlmDraftState {
  const nextGen = state.editGeneration + 1;
  const isConnectionParam = field === "baseUrl" || field === "model";
  return {
    ...state,
    [field]: value,
    editGeneration: nextGen,
    fieldEditGen: {
      ...state.fieldEditGen,
      [field]: nextGen,
    },
    dirtyFields: {
      ...state.dirtyFields,
      [field]: value !== state.savedLlm[field],
    },
    feedback: state.feedback.kind === "idle" ? state.feedback : { kind: "idle", message: "" },
    testResult: isConnectionParam ? null : state.testResult,
  };
}

/** 更新 API Key 输入框（非空即切到 `replace`，清空退回 `keep`） */
export function setLlmApiKeyInput(state: LlmDraftState, nextInput: string): LlmDraftState {
  const nextGen = state.editGeneration + 1;
  const hasInput = nextInput.trim().length > 0;
  const nextMode: LlmApiKeyMode = hasInput
    ? "replace"
    : state.apiKeyMode === "clear"
      ? "clear"
      : "keep";

  return {
    ...state,
    apiKeyMode: nextMode,
    apiKeyInput: nextInput,
    editGeneration: nextGen,
    fieldEditGen: {
      ...state.fieldEditGen,
      apiKey: nextGen,
    },
    dirtyFields: {
      ...state.dirtyFields,
      apiKey: nextMode !== "keep",
    },
    feedback: state.feedback.kind === "idle" ? state.feedback : { kind: "idle", message: "" },
    testResult: null,
  };
}

/** 切换「清除已存密钥」标记 */
export function toggleLlmClearApiKey(state: LlmDraftState): LlmDraftState {
  const nextGen = state.editGeneration + 1;
  const nextMode: LlmApiKeyMode = state.apiKeyMode === "clear" ? "keep" : "clear";
  return {
    ...state,
    apiKeyMode: nextMode,
    apiKeyInput: nextMode === "clear" ? "" : state.apiKeyInput,
    editGeneration: nextGen,
    fieldEditGen: {
      ...state.fieldEditGen,
      apiKey: nextGen,
    },
    dirtyFields: {
      ...state.dirtyFields,
      apiKey: nextMode !== "keep",
    },
    feedback: state.feedback.kind === "idle" ? state.feedback : { kind: "idle", message: "" },
    testResult: null,
  };
}

/** 编辑角色人设提示词（首次触碰即锁定当前 `personaOwnerPetId`） */
export function updateLlmSystemPrompt(
  state: LlmDraftState,
  systemPrompt: string
): LlmDraftState {
  const nextGen = state.editGeneration + 1;
  return {
    ...state,
    systemPrompt,
    systemPromptTouched: true,
    editGeneration: nextGen,
    fieldEditGen: {
      ...state.fieldEditGen,
      systemPrompt: nextGen,
    },
    dirtyFields: {
      ...state.dirtyFields,
      systemPrompt: true,
    },
    feedback: state.feedback.kind === "idle" ? state.feedback : { kind: "idle", message: "" },
  };
}

/**
 * 将当前人设草稿恢复为归属角色的官方默认提示词（标记 `systemPromptTouched`）
 */
export function resetLlmPersonaDraft(state: LlmDraftState): LlmDraftState {
  const nextGen = state.editGeneration + 1;
  const ownerProfile = getPetProfile(state.personaOwnerPetId);
  return {
    ...state,
    systemPrompt: ownerProfile.defaultSystemPrompt,
    systemPromptTouched: true,
    editGeneration: nextGen,
    fieldEditGen: {
      ...state.fieldEditGen,
      systemPrompt: nextGen,
    },
    dirtyFields: {
      ...state.dirtyFields,
      systemPrompt: true,
    },
    feedback: state.feedback.kind === "idle" ? state.feedback : { kind: "idle", message: "" },
  };
}

/**
 * 同步来自后端的新快照与最新 `activePetId`
 *
 * - 全局字段仅更新未处于脏态的字段；
 * - 人设未触碰且未处于重置中时，`personaOwnerPetId` 始终跟随最新 `activePetId`；
 * - 人设已触碰或正在重置时保持原 `personaOwnerPetId` 不变，暴露 `ownerMismatch`。
 */
export function applyIncomingLlmSettings(
  state: LlmDraftState,
  incomingLlm: PublicLlmSettings,
  incomingPetId: PetId
): LlmDraftState {
  const effectivePrompt = resolveEffectivePrompt(incomingLlm.systemPrompt, incomingPetId);
  const keepPersonaLocked = state.systemPromptTouched || state.resettingPersona;

  return {
    ...state,
    activePetId: incomingPetId,
    savedPetId: incomingPetId,
    savedLlm: { ...incomingLlm },
    enabled: state.dirtyFields.enabled ? state.enabled : incomingLlm.enabled,
    baseUrl: state.dirtyFields.baseUrl ? state.baseUrl : incomingLlm.baseUrl,
    model: state.dirtyFields.model ? state.model : incomingLlm.model,
    screenViewEnabled: state.dirtyFields.screenViewEnabled
      ? state.screenViewEnabled
      : incomingLlm.screenViewEnabled,
    personaOwnerPetId: keepPersonaLocked ? state.personaOwnerPetId : incomingPetId,
    systemPrompt: keepPersonaLocked ? state.systemPrompt : effectivePrompt,
  };
}

/**
 * 同步更新当前激活角色（当尚未从后端收到新快照时仍可追踪 `activePetId`）
 */
export function syncActivePetId(state: LlmDraftState, activePetId: PetId): LlmDraftState {
  if (state.activePetId === activePetId) {
    return state;
  }
  const keepPersonaLocked = state.systemPromptTouched || state.resettingPersona;
  return {
    ...state,
    activePetId,
    personaOwnerPetId: keepPersonaLocked ? state.personaOwnerPetId : activePetId,
  };
}

/** 构造本次保存提交载荷，并快照各字段当前的 `fieldEditGen` */
export function beginLlmSave(state: LlmDraftState): {
  state: LlmDraftState;
  submission: LlmSaveSubmission;
} {
  const apiKeyUpdate: string | null =
    state.apiKeyMode === "replace"
      ? state.apiKeyInput.trim()
      : state.apiKeyMode === "clear"
        ? ""
        : null;

  const submission: LlmSaveSubmission = {
    submittedFieldGen: { ...state.fieldEditGen },
    submittedOwnerPetId: state.personaOwnerPetId,
    payload: {
      enabled: state.enabled,
      baseUrl: state.baseUrl.trim(),
      model: state.model.trim(),
      apiKeyUpdate,
      systemPrompt: state.systemPrompt,
      systemPromptTouched: state.systemPromptTouched,
      screenViewEnabled: state.screenViewEnabled,
      expectedPetId: state.personaOwnerPetId,
    },
  };

  return {
    state: {
      ...state,
      saving: true,
      feedback: { kind: "idle", message: "" },
    },
    submission,
  };
}

/**
 * 保存成功回执处理
 *
 * 严格按字段比对 `fieldEditGen[f] <= submittedFieldGen[f]`：
 * - 未被后续编辑覆盖的字段清除脏态并同步服务端回执；
 * - 保存期间用户继续编辑的字段（如 `model` 或 `apiKeyInput`）原样保留且维持脏态；
 * - 人设未在保存期间继续编辑时，强制将 `personaOwnerPetId` 对齐到最新 `activePetId`。
 */
export function finishLlmSaveSuccess(
  state: LlmDraftState,
  saved: AppSettings,
  submission: LlmSaveSubmission
): LlmDraftState {
  const latestPetId = saved.petId;
  const savedLlm: PublicLlmSettings = { ...saved.llm };

  const resolveGlobal = <K extends LlmGlobalField>(
    field: K
  ): { value: LlmGlobalFieldValues[K]; dirty: boolean } => {
    if (state.fieldEditGen[field] <= submission.submittedFieldGen[field]) {
      return { value: savedLlm[field], dirty: false };
    }
    const currentValue: LlmGlobalFieldValues[K] = state[field];
    return { value: currentValue, dirty: currentValue !== savedLlm[field] };
  };

  const nextEnabled = resolveGlobal("enabled");
  const nextBaseUrl = resolveGlobal("baseUrl");
  const nextModel = resolveGlobal("model");
  const nextScreenView = resolveGlobal("screenViewEnabled");

  const apiKeyUnchangedSinceSubmit =
    state.fieldEditGen.apiKey <= submission.submittedFieldGen.apiKey;
  const nextApiKeyMode: LlmApiKeyMode = apiKeyUnchangedSinceSubmit ? "keep" : state.apiKeyMode;
  const nextApiKeyInput = apiKeyUnchangedSinceSubmit ? "" : state.apiKeyInput;
  const nextApiKeyDirty = apiKeyUnchangedSinceSubmit ? false : nextApiKeyMode !== "keep";

  const promptUnchangedSinceSubmit =
    state.fieldEditGen.systemPrompt <= submission.submittedFieldGen.systemPrompt;
  const nextOwnerPetId = promptUnchangedSinceSubmit ? latestPetId : state.personaOwnerPetId;
  const nextPromptTouched = promptUnchangedSinceSubmit ? false : state.systemPromptTouched;
  const nextPrompt = promptUnchangedSinceSubmit
    ? resolveEffectivePrompt(savedLlm.systemPrompt, latestPetId)
    : state.systemPrompt;
  const nextPromptDirty = promptUnchangedSinceSubmit ? false : state.dirtyFields.systemPrompt;

  return {
    ...state,
    saving: false,
    activePetId: latestPetId,
    savedPetId: latestPetId,
    savedLlm,
    enabled: nextEnabled.value,
    baseUrl: nextBaseUrl.value,
    model: nextModel.value,
    screenViewEnabled: nextScreenView.value,
    apiKeyMode: nextApiKeyMode,
    apiKeyInput: nextApiKeyInput,
    personaOwnerPetId: nextOwnerPetId,
    systemPrompt: nextPrompt,
    systemPromptTouched: nextPromptTouched,
    dirtyFields: {
      enabled: nextEnabled.dirty,
      baseUrl: nextBaseUrl.dirty,
      model: nextModel.dirty,
      screenViewEnabled: nextScreenView.dirty,
      apiKey: nextApiKeyDirty,
      systemPrompt: nextPromptDirty,
    },
    feedback: {
      kind: "success",
      message: "AI 配置已保存并立即生效。",
    },
  };
}

/** 保存失败处理（保留所有用户草稿与脏态） */
export function finishLlmSaveError(state: LlmDraftState, errorMessage: string): LlmDraftState {
  return {
    ...state,
    saving: false,
    feedback: {
      kind: "error",
      message: `保存失败：${errorMessage}`,
    },
  };
}

/** 放弃未保存修改并强制将 `personaOwnerPetId` 对齐到最新 `activePetId` */
export function discardLlmDraft(state: LlmDraftState): LlmDraftState {
  const targetPetId = state.activePetId;
  const savedPrompt =
    targetPetId === state.savedPetId
      ? resolveEffectivePrompt(state.savedLlm.systemPrompt, targetPetId)
      : getPetProfile(targetPetId).defaultSystemPrompt;

  return {
    ...state,
    enabled: state.savedLlm.enabled,
    baseUrl: state.savedLlm.baseUrl,
    model: state.savedLlm.model,
    screenViewEnabled: state.savedLlm.screenViewEnabled,
    apiKeyMode: "keep",
    apiKeyInput: "",
    personaOwnerPetId: targetPetId,
    systemPrompt: savedPrompt,
    systemPromptTouched: false,
    dirtyFields: createEmptyDirtyFields(),
    discardGeneration: state.discardGeneration + 1,
    feedback: { kind: "idle", message: "" },
    testResult: null,
  };
}

/** 发起异步重置并持久化指定角色人设（期间锁定 `personaOwnerPetId`） */
export function beginResetLlmPersona(state: LlmDraftState): {
  state: LlmDraftState;
  submission: LlmResetPersonaSubmission;
} {
  const targetPetId = state.personaOwnerPetId;
  const defaultPrompt = getPetProfile(targetPetId).defaultSystemPrompt;
  const nextGen = state.editGeneration + 1;
  const submittedFieldGen: Record<LlmTrackedField, number> = {
    ...state.fieldEditGen,
    systemPrompt: nextGen,
  };

  const submission: LlmResetPersonaSubmission = {
    submittedFieldGen,
    targetPetId,
    payload: {
      enabled: state.savedLlm.enabled,
      baseUrl: state.savedLlm.baseUrl,
      model: state.savedLlm.model,
      apiKeyUpdate: null,
      systemPrompt: defaultPrompt,
      systemPromptTouched: true,
      screenViewEnabled: state.savedLlm.screenViewEnabled,
      expectedPetId: targetPetId,
    },
  };

  return {
    state: {
      ...state,
      resettingPersona: true,
      systemPrompt: defaultPrompt,
      systemPromptTouched: true,
      editGeneration: nextGen,
      fieldEditGen: submittedFieldGen,
      dirtyFields: {
        ...state.dirtyFields,
        systemPrompt: true,
      },
      feedback: { kind: "idle", message: "" },
    },
    submission,
  };
}

/** 异步重置人设成功后对齐 `personaOwnerPetId` 到最新 `activePetId` */
export function finishResetLlmPersonaSuccess(
  state: LlmDraftState,
  saved: AppSettings,
  submission: LlmResetPersonaSubmission
): LlmDraftState {
  const latestPetId = saved.petId;
  const promptUnchangedSinceSubmit =
    state.fieldEditGen.systemPrompt <= submission.submittedFieldGen.systemPrompt;
  const ownerProfile = getPetProfile(submission.targetPetId);

  return {
    ...state,
    resettingPersona: false,
    activePetId: latestPetId,
    savedPetId: latestPetId,
    savedLlm: { ...saved.llm },
    personaOwnerPetId: promptUnchangedSinceSubmit ? latestPetId : state.personaOwnerPetId,
    systemPrompt: promptUnchangedSinceSubmit
      ? resolveEffectivePrompt(saved.llm.systemPrompt, latestPetId)
      : state.systemPrompt,
    systemPromptTouched: promptUnchangedSinceSubmit ? false : state.systemPromptTouched,
    dirtyFields: {
      ...state.dirtyFields,
      systemPrompt: promptUnchangedSinceSubmit ? false : state.dirtyFields.systemPrompt,
    },
    feedback: {
      kind: "success",
      message: `已重置并保存为${ownerProfile.name}官方人设。`,
    },
  };
}

/** 异步重置人设失败处理 */
export function finishResetLlmPersonaError(
  state: LlmDraftState,
  errorMessage: string
): LlmDraftState {
  return {
    ...state,
    resettingPersona: false,
    feedback: {
      kind: "error",
      message: `重置人设失败：${errorMessage}`,
    },
  };
}

/** 发起连通性测试并绑定参数指纹 */
export function beginLlmTest(state: LlmDraftState): {
  state: LlmDraftState;
  submission: LlmTestSubmission;
} {
  const token = state.activeTestToken + 1;
  const trimmedKey = state.apiKeyInput.trim();
  const apiKeyParam: string | null =
    state.apiKeyMode === "replace"
      ? trimmedKey
      : state.apiKeyMode === "clear"
        ? ""
        : null;

  const submission: LlmTestSubmission = {
    token,
    baseUrl: state.baseUrl.trim(),
    model: state.model.trim(),
    apiKeyMode: state.apiKeyMode,
    apiKeyInput: trimmedKey,
    savedBaseUrl: state.savedLlm.baseUrl,
    savedHasApiKey: state.savedLlm.hasApiKey,
    discardGeneration: state.discardGeneration,
    apiKeyParam,
  };

  return {
    state: {
      ...state,
      testing: true,
      activeTestToken: token,
      feedback: { kind: "idle", message: "" },
      testResult: null,
    },
    submission,
  };
}

/** 判断测试连接回执是否仍与当前表单参数一致 */
export function isLlmTestSubmissionCurrent(
  state: LlmDraftState,
  submission: LlmTestSubmission
): boolean {
  return (
    state.activeTestToken === submission.token &&
    state.discardGeneration === submission.discardGeneration &&
    state.baseUrl.trim() === submission.baseUrl &&
    state.model.trim() === submission.model &&
    state.apiKeyMode === submission.apiKeyMode &&
    state.apiKeyInput.trim() === submission.apiKeyInput &&
    state.savedLlm.baseUrl === submission.savedBaseUrl &&
    state.savedLlm.hasApiKey === submission.savedHasApiKey
  );
}

/** 连通性测试返回成功/未通过结果（参数已变更则静默丢弃过期结果） */
export function finishLlmTestResult(
  state: LlmDraftState,
  result: LlmTestResult,
  submission: LlmTestSubmission
): LlmDraftState {
  const nextTesting = state.activeTestToken === submission.token ? false : state.testing;
  if (!isLlmTestSubmissionCurrent(state, submission)) {
    return {
      ...state,
      testing: nextTesting,
    };
  }

  const preview = result.replyPreview.trim();
  const feedback: LlmFeedback = result.ok
    ? {
        kind: "success",
        message: preview
          ? `连接成功（耗时 ${result.latencyMs} ms），回复预览：${preview}`
          : `连接成功（耗时 ${result.latencyMs} ms）`,
      }
    : {
        kind: "error",
        message: preview || "连接测试未通过，请检查接口地址与密钥",
      };

  return {
    ...state,
    testing: nextTesting,
    testResult: result,
    feedback,
  };
}

/** 连通性测试异常返回（参数已变更则静默丢弃过期错误） */
export function finishLlmTestError(
  state: LlmDraftState,
  errorMessage: string,
  submission: LlmTestSubmission
): LlmDraftState {
  const nextTesting = state.activeTestToken === submission.token ? false : state.testing;
  if (!isLlmTestSubmissionCurrent(state, submission)) {
    return {
      ...state,
      testing: nextTesting,
    };
  }

  return {
    ...state,
    testing: nextTesting,
    testResult: null,
    feedback: {
      kind: "error",
      message: `连接失败：${errorMessage}`,
    },
  };
}

/** 全部设置恢复默认后重置草稿与归属 */
export function resetLlmDraftAfterSettingsReset(
  defaults: AppSettings
): LlmDraftState {
  return createInitialLlmDraftState(defaults.llm, defaults.petId);
}

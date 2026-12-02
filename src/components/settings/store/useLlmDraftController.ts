import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getPetProfile } from "../../../core/petRegistry";
import type {
  AppSettings,
  LlmSettingsUpdate,
  LlmTestResult,
  PetId,
  PublicLlmSettings,
} from "../../../core/types";
import { saveLlmSettings, testLlmConnection } from "../../../core/windowController";
import {
  applyIncomingLlmSettings,
  beginLlmSave,
  beginLlmTest,
  beginResetLlmPersona,
  createInitialLlmDraftState,
  discardLlmDraft,
  finishLlmSaveError,
  finishLlmSaveSuccess,
  finishLlmTestError,
  finishLlmTestResult,
  finishResetLlmPersonaError,
  finishResetLlmPersonaSuccess,
  getLlmOwnerMismatch,
  isLlmDraftDirty,
  resetLlmDraftAfterSettingsReset,
  resetLlmPersonaDraft,
  setLlmApiKeyInput,
  syncActivePetId,
  toggleLlmClearApiKey,
  updateLlmGlobalField,
  updateLlmSystemPrompt,
  validateLlmDraft,
  validateLlmTestParams,
  type LlmApiKeyMode,
  type LlmDraftState,
  type LlmFeedback,
  type LlmFieldErrors,
  type LlmGlobalField,
  type LlmOwnerMismatch,
  type LlmTrackedField,
} from "./llmDraftState";

export interface UseLlmDraftControllerOptions {
  serverLlm: PublicLlmSettings;
  activePetId: PetId;
  onCommitSaved?: (saved: AppSettings) => void;
  onNotify?: (message: string) => void;
  saveLlmSettingsFn?: (update: LlmSettingsUpdate) => Promise<AppSettings>;
  testLlmConnectionFn?: (params: {
    baseUrl: string;
    model: string;
    apiKey?: string | null;
  }) => Promise<LlmTestResult>;
}

export interface LlmDraftController {
  state: LlmDraftState;
  enabled: boolean;
  baseUrl: string;
  model: string;
  screenViewEnabled: boolean;
  apiKeyMode: LlmApiKeyMode;
  apiKeyInput: string;
  hasApiKey: boolean;
  personaOwnerPetId: PetId;
  activePetId: PetId;
  systemPrompt: string;
  systemPromptTouched: boolean;
  dirty: boolean;
  dirtyFields: Record<LlmTrackedField, boolean>;
  saving: boolean;
  resettingPersona: boolean;
  testing: boolean;
  feedback: LlmFeedback;
  testResult: LlmTestResult | null;
  fieldErrors: LlmFieldErrors;
  ownerMismatch: LlmOwnerMismatch | null;
  updateGlobalField: <K extends LlmGlobalField>(
    field: K,
    value: PublicLlmSettings[K]
  ) => void;
  setApiKeyInput: (value: string) => void;
  toggleClearApiKey: () => void;
  updateSystemPrompt: (value: string) => void;
  resetPersonaDraft: () => void;
  resetPersonaAndSave: () => Promise<boolean>;
  save: () => Promise<boolean>;
  discard: () => void;
  testConnection: () => Promise<LlmTestResult | null>;
  syncAfterSettingsReset: (defaults: AppSettings) => void;
  clearFeedback: () => void;
}

/**
 * React Hook 包装层：组合纯 TS `llmDraftState` 与异步保存/测试传输
 *
 * 所有状态转移均经 `stateRef.current` 同步推进，确保异步回执返回时
 * 严格与最新输入代数（`fieldEditGen`）比对，避免覆盖保存期间的新输入。
 */
export function useLlmDraftController(
  options: UseLlmDraftControllerOptions
): LlmDraftController {
  const {
    serverLlm,
    activePetId,
    onCommitSaved,
    onNotify,
    saveLlmSettingsFn = saveLlmSettings,
    testLlmConnectionFn = testLlmConnection,
  } = options;

  const [state, setState] = useState<LlmDraftState>(() =>
    createInitialLlmDraftState(serverLlm, activePetId)
  );

  const stateRef = useRef<LlmDraftState>(state);
  const onCommitSavedRef = useRef(onCommitSaved);
  const onNotifyRef = useRef(onNotify);
  const saveFnRef = useRef(saveLlmSettingsFn);
  const testFnRef = useRef(testLlmConnectionFn);

  onCommitSavedRef.current = onCommitSaved;
  onNotifyRef.current = onNotify;
  saveFnRef.current = saveLlmSettingsFn;
  testFnRef.current = testLlmConnectionFn;

  const applyTransition = useCallback(
    (updater: (prev: LlmDraftState) => LlmDraftState): LlmDraftState => {
      const next = updater(stateRef.current);
      stateRef.current = next;
      setState(next);
      return next;
    },
    []
  );

  // 监听服务端 LLM 配置或当前激活角色变化（忽略脏字段与已锁定人设）
  useEffect(() => {
    applyTransition((prev) => applyIncomingLlmSettings(prev, serverLlm, activePetId));
  }, [serverLlm, activePetId, applyTransition]);

  useEffect(() => {
    applyTransition((prev) => syncActivePetId(prev, activePetId));
  }, [activePetId, applyTransition]);

  const updateGlobalField = useCallback(
    <K extends LlmGlobalField>(field: K, value: PublicLlmSettings[K]) => {
      applyTransition((prev) => updateLlmGlobalField(prev, field, value));
    },
    [applyTransition]
  );

  const handleSetApiKeyInput = useCallback(
    (value: string) => {
      applyTransition((prev) => setLlmApiKeyInput(prev, value));
    },
    [applyTransition]
  );

  const handleToggleClearApiKey = useCallback(() => {
    applyTransition((prev) => toggleLlmClearApiKey(prev));
  }, [applyTransition]);

  const handleUpdateSystemPrompt = useCallback(
    (value: string) => {
      applyTransition((prev) => updateLlmSystemPrompt(prev, value));
    },
    [applyTransition]
  );

  const handleResetPersonaDraft = useCallback(() => {
    const next = applyTransition((prev) => resetLlmPersonaDraft(prev));
    const ownerProfile = getPetProfile(next.personaOwnerPetId);
    onNotifyRef.current?.(`已重置为${ownerProfile.name}官方人设`);
  }, [applyTransition]);

  const handleResetPersonaAndSave = useCallback(async (): Promise<boolean> => {
    if (stateRef.current.resettingPersona || stateRef.current.saving) {
      return false;
    }
    const { submission } = (() => {
      let captured!: ReturnType<typeof beginResetLlmPersona>["submission"];
      applyTransition((prev) => {
        const res = beginResetLlmPersona(prev);
        captured = res.submission;
        return res.state;
      });
      return { submission: captured };
    })();

    try {
      const saved = await saveFnRef.current(submission.payload);
      onCommitSavedRef.current?.(saved);
      applyTransition((prev) => finishResetLlmPersonaSuccess(prev, saved, submission));
      const ownerProfile = getPetProfile(submission.targetPetId);
      onNotifyRef.current?.(`已重置并保存${ownerProfile.name}官方人设`);
      return true;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      applyTransition((prev) => finishResetLlmPersonaError(prev, reason || "未知错误"));
      return false;
    }
  }, [applyTransition]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    const current = stateRef.current;
    if (current.saving) {
      return false;
    }

    const errors = validateLlmDraft(current);
    const firstError = errors.baseUrl ?? errors.model;
    if (firstError) {
      applyTransition((prev) => ({
        ...prev,
        feedback: { kind: "error", message: firstError },
      }));
      return false;
    }

    let submission!: ReturnType<typeof beginLlmSave>["submission"];
    applyTransition((prev) => {
      const res = beginLlmSave(prev);
      submission = res.submission;
      return res.state;
    });

    try {
      const saved = await saveFnRef.current(submission.payload);
      onCommitSavedRef.current?.(saved);
      applyTransition((prev) => finishLlmSaveSuccess(prev, saved, submission));
      onNotifyRef.current?.("AI 配置已保存");
      return true;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      applyTransition((prev) => finishLlmSaveError(prev, reason || "未知错误"));
      return false;
    }
  }, [applyTransition]);

  const handleDiscard = useCallback(() => {
    applyTransition((prev) => discardLlmDraft(prev));
  }, [applyTransition]);

  const handleTestConnection = useCallback(async (): Promise<LlmTestResult | null> => {
    const current = stateRef.current;
    if (current.testing) {
      return null;
    }

    const errors = validateLlmTestParams(current);
    const firstError = errors.baseUrl ?? errors.model;
    if (firstError) {
      applyTransition((prev) => ({
        ...prev,
        feedback: { kind: "error", message: firstError },
      }));
      return null;
    }

    let submission!: ReturnType<typeof beginLlmTest>["submission"];
    applyTransition((prev) => {
      const res = beginLlmTest(prev);
      submission = res.submission;
      return res.state;
    });

    try {
      const result = await testFnRef.current({
        baseUrl: submission.baseUrl,
        model: submission.model,
        apiKey: submission.apiKeyParam,
      });
      const next = applyTransition((prev) => finishLlmTestResult(prev, result, submission));
      if (next.testResult?.ok) {
        onNotifyRef.current?.("AI 连接测试成功");
      }
      return next.testResult;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      applyTransition((prev) =>
        finishLlmTestError(prev, reason || "未知错误", submission)
      );
      return null;
    }
  }, [applyTransition]);

  const syncAfterSettingsReset = useCallback(
    (defaults: AppSettings) => {
      applyTransition(() => resetLlmDraftAfterSettingsReset(defaults));
    },
    [applyTransition]
  );

  const clearFeedback = useCallback(() => {
    applyTransition((prev) =>
      prev.feedback.kind === "idle" ? prev : { ...prev, feedback: { kind: "idle", message: "" } }
    );
  }, [applyTransition]);

  const dirty = useMemo(() => isLlmDraftDirty(state), [state]);
  const fieldErrors = useMemo(() => validateLlmDraft(state), [state]);
  const ownerMismatch = useMemo(() => getLlmOwnerMismatch(state), [state]);

  return {
    state,
    enabled: state.enabled,
    baseUrl: state.baseUrl,
    model: state.model,
    screenViewEnabled: state.screenViewEnabled,
    apiKeyMode: state.apiKeyMode,
    apiKeyInput: state.apiKeyInput,
    hasApiKey: state.savedLlm.hasApiKey,
    personaOwnerPetId: state.personaOwnerPetId,
    activePetId: state.activePetId,
    systemPrompt: state.systemPrompt,
    systemPromptTouched: state.systemPromptTouched,
    dirty,
    dirtyFields: state.dirtyFields,
    saving: state.saving,
    resettingPersona: state.resettingPersona,
    testing: state.testing,
    feedback: state.feedback,
    testResult: state.testResult,
    fieldErrors,
    ownerMismatch,
    updateGlobalField,
    setApiKeyInput: handleSetApiKeyInput,
    toggleClearApiKey: handleToggleClearApiKey,
    updateSystemPrompt: handleUpdateSystemPrompt,
    resetPersonaDraft: handleResetPersonaDraft,
    resetPersonaAndSave: handleResetPersonaAndSave,
    save: handleSave,
    discard: handleDiscard,
    testConnection: handleTestConnection,
    syncAfterSettingsReset,
    clearFeedback,
  };
}

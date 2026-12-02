import { describe, expect, it } from "vitest";
import { getPetProfile } from "../../../core/petRegistry";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type PublicLlmSettings,
} from "../../../core/types";
import {
  applyIncomingLlmSettings,
  beginLlmSave,
  beginLlmTest,
  beginResetLlmPersona,
  createInitialLlmDraftState,
  discardLlmDraft,
  finishLlmSaveSuccess,
  finishLlmTestResult,
  finishResetLlmPersonaSuccess,
  getLlmOwnerMismatch,
  isLlmDraftDirty,
  resetLlmPersonaDraft,
  setLlmApiKeyInput,
  updateLlmGlobalField,
  updateLlmSystemPrompt,
  validateLlmDraft,
} from "./llmDraftState";

function makePublicLlm(overrides: Partial<PublicLlmSettings> = {}): PublicLlmSettings {
  return {
    enabled: true,
    baseUrl: "https://api.example.com/v1",
    model: "gpt-4o",
    hasApiKey: true,
    systemPrompt: "默认提示词",
    screenViewEnabled: false,
    ...overrides,
  };
}

function makeSavedSettings(
  petId: string,
  llmOverrides: Partial<PublicLlmSettings> = {},
  revision = 2
): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS,
    revision,
    petId,
    llm: makePublicLlm(llmOverrides),
  };
}

describe("llmDraftState 纯逻辑并发与人设归属状态机", () => {
  it("1) 编辑 A 人设 → 切到 B → 点「放弃修改」→ 再编辑 B 保存，owner 必须为 B（不写入 A）", () => {
    const petA = "aemeath";
    const petB = "hutao";
    const promptA = getPetProfile(petA).defaultSystemPrompt;
    const promptB = getPetProfile(petB).defaultSystemPrompt;

    let state = createInitialLlmDraftState(
      makePublicLlm({ systemPrompt: promptA }),
      petA
    );
    expect(state.personaOwnerPetId).toBe(petA);

    // 1. 编辑 A 人设，归属锁定在 A
    state = updateLlmSystemPrompt(state, "A 的自定义人设");
    expect(state.personaOwnerPetId).toBe(petA);
    expect(state.systemPromptTouched).toBe(true);

    // 2. 托盘把桌面切到 B：暴露 ownerMismatch，但绝不把 A 的草稿归属到 B
    state = applyIncomingLlmSettings(
      state,
      makePublicLlm({ systemPrompt: promptB }),
      petB
    );
    expect(state.activePetId).toBe(petB);
    expect(state.personaOwnerPetId).toBe(petA);
    expect(getLlmOwnerMismatch(state)).toEqual({
      editingPetId: petA,
      activePetId: petB,
    });

    // 3. 点击「放弃修改」：强制将 personaOwnerPetId 对齐到最新 activePetId（B）并还原 B 的人设
    state = discardLlmDraft(state);
    expect(state.personaOwnerPetId).toBe(petB);
    expect(state.systemPrompt).toBe(promptB);
    expect(state.systemPromptTouched).toBe(false);
    expect(getLlmOwnerMismatch(state)).toBeNull();

    // 4. 再编辑 B 并提交保存：expectedPetId 必须为 B，绝不写入 A
    state = updateLlmSystemPrompt(state, "B 的自定义人设");
    const { submission } = beginLlmSave(state);
    expect(submission.payload.expectedPetId).toBe(petB);
    expect(submission.payload.systemPrompt).toBe("B 的自定义人设");
    expect(submission.payload.systemPromptTouched).toBe(true);
  });

  it("2) 编辑 A 人设 → 切到 B → 点「保存」→ 再点「重置人设」，第二次必须作用于 B", () => {
    const petA = "aemeath";
    const petB = "hutao";
    const promptA = getPetProfile(petA).defaultSystemPrompt;
    const promptB = getPetProfile(petB).defaultSystemPrompt;

    let state = createInitialLlmDraftState(
      makePublicLlm({ systemPrompt: promptA }),
      petA
    );

    // 编辑 A 人设后，托盘切到 B
    state = updateLlmSystemPrompt(state, "A 的专属人设");
    state = applyIncomingLlmSettings(
      state,
      makePublicLlm({ systemPrompt: "B 的历史自定义人设" }),
      petB
    );
    expect(getLlmOwnerMismatch(state)).toEqual({
      editingPetId: petA,
      activePetId: petB,
    });

    // 第一次保存：把 A 的人设写进 A，后端返回当前桌面角色 B 的快照
    const saveStep = beginLlmSave(state);
    state = saveStep.state;
    expect(saveStep.submission.payload.expectedPetId).toBe(petA);

    state = finishLlmSaveSuccess(
      state,
      makeSavedSettings(petB, { systemPrompt: "B 的历史自定义人设" }),
      saveStep.submission
    );

    // 保存完成后必须强制将 personaOwnerPetId 对齐到最新 activePetId（B）
    expect(state.personaOwnerPetId).toBe(petB);
    expect(state.systemPrompt).toBe("B 的历史自定义人设");
    expect(state.systemPromptTouched).toBe(false);
    expect(getLlmOwnerMismatch(state)).toBeNull();

    // 2A：草稿模式点击「重置人设」必须恢复为 B 的官方人设并归属 B
    const draftResetState = resetLlmPersonaDraft(state);
    expect(draftResetState.personaOwnerPetId).toBe(petB);
    expect(draftResetState.systemPrompt).toBe(promptB);
    expect(beginLlmSave(draftResetState).submission.payload.expectedPetId).toBe(petB);

    // 2B：异步立即重置人设也必须作用于 B，并在完成后继续对齐最新 activePetId
    const asyncReset = beginResetLlmPersona(state);
    expect(asyncReset.submission.targetPetId).toBe(petB);
    expect(asyncReset.submission.payload.expectedPetId).toBe(petB);
    expect(asyncReset.submission.payload.systemPrompt).toBe(promptB);

    const afterAsyncReset = finishResetLlmPersonaSuccess(
      asyncReset.state,
      makeSavedSettings(petB, { systemPrompt: promptB }, 3),
      asyncReset.submission
    );
    expect(afterAsyncReset.personaOwnerPetId).toBe(petB);
    expect(afterAsyncReset.systemPrompt).toBe(promptB);
    expect(afterAsyncReset.systemPromptTouched).toBe(false);
  });

  it("3) 保存提交期间继续修改 model 或输入 apiKey，保存回执返回后新输入仍然保留且维持脏态", () => {
    let state = createInitialLlmDraftState(
      makePublicLlm({ model: "gpt-4o", baseUrl: "https://api.example.com/v1" }),
      "aemeath"
    );

    // 提交前修改 model 为 gpt-4.1 并点保存
    state = updateLlmGlobalField(state, "model", "gpt-4.1");
    state = updateLlmGlobalField(state, "screenViewEnabled", true);
    const saveStep = beginLlmSave(state);
    state = saveStep.state;

    // 保存尚未返回期间，用户继续修改 model 与 apiKeyInput
    state = updateLlmGlobalField(state, "model", "deepseek-chat");
    state = setLlmApiKeyInput(state, "sk-new-midflight");

    // 旧的保存回执返回（携带提交时的 gpt-4.1 与 screenViewEnabled: true）
    state = finishLlmSaveSuccess(
      state,
      makeSavedSettings("aemeath", {
        model: "gpt-4.1",
        screenViewEnabled: true,
        hasApiKey: true,
      }),
      saveStep.submission
    );

    // 保存期间未再动过的 screenViewEnabled 已清理脏态；
    // 而保存期间继续修改的 model 与 apiKeyInput 必须完整保留且维持脏态！
    expect(state.dirtyFields.screenViewEnabled).toBe(false);
    expect(state.screenViewEnabled).toBe(true);

    expect(state.model).toBe("deepseek-chat");
    expect(state.dirtyFields.model).toBe(true);
    expect(state.apiKeyMode).toBe("replace");
    expect(state.apiKeyInput).toBe("sk-new-midflight");
    expect(state.dirtyFields.apiKey).toBe(true);
    expect(isLlmDraftDirty(state)).toBe(true);
  });

  it("4) testConnection 发起后参数变化，旧测试结果被丢弃", () => {
    let state = createInitialLlmDraftState(
      makePublicLlm({ baseUrl: "https://api.example.com/v1", model: "gpt-4o" }),
      "aemeath"
    );

    const testStep = beginLlmTest(state);
    state = testStep.state;
    expect(state.testing).toBe(true);

    // 测试在途时用户修改了 model
    state = updateLlmGlobalField(state, "model", "gpt-4o-mini");

    // 过期测试结果返回，必须被静默丢弃
    state = finishLlmTestResult(
      state,
      { ok: true, latencyMs: 180, replyPreview: "你好！" },
      testStep.submission
    );

    expect(state.testing).toBe(false);
    expect(state.testResult).toBeNull();
    expect(state.feedback).toEqual({ kind: "idle", message: "" });
  });

  it("字段级校验与后端 save_llm_settings 规则对齐", () => {
    // 禁用状态但填写了非环回 http URL 时依然校验报错
    expect(
      validateLlmDraft({
        enabled: false,
        baseUrl: "http://api.openai.com/v1",
        model: "",
      })
    ).toEqual({
      baseUrl: "远程 API Base URL 必须使用 https://，仅 localhost / 127.0.0.1 / [::1] 允许 http://",
    });

    // 禁用且 URL 为空时不报错（允许保留空草稿）
    expect(
      validateLlmDraft({
        enabled: false,
        baseUrl: "",
        model: "",
      })
    ).toEqual({});

    // 启用时校验 URL 与 model 非空
    expect(
      validateLlmDraft({
        enabled: true,
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "",
      })
    ).toEqual({
      model: "启用 AI 对话时请填写模型名称",
    });
  });
});

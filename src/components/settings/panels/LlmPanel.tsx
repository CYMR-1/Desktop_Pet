import { useRef, useState, type FormEvent } from "react";
import { getPetProfile } from "../../../core/petRegistry";
import { LlmDirtyBar } from "../chrome/LlmDirtyBar";
import {
  ResizableTextarea,
  SettingField,
  SettingGroup,
  SettingRow,
  SettingSwitch,
} from "../primitives";
import { useLlmDraft, useSettingsActions } from "../store/SettingsContext";

export interface LlmPanelProps {
  highlightedSettingId?: string | null;
}

/** 「AI 与人设」工作区面板（全局开关与接口、查看屏幕权限、按角色隔离的人设） */
export function LlmPanel({ highlightedSettingId = null }: LlmPanelProps) {
  const llm = useLlmDraft();
  const { openChatWindow } = useSettingsActions();

  const [showApiKey, setShowApiKey] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);

  const baseUrlInputRef = useRef<HTMLInputElement | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);

  const ownerProfile = getPetProfile(llm.personaOwnerPetId);
  const mismatchEditingProfile = llm.ownerMismatch
    ? getPetProfile(llm.ownerMismatch.editingPetId)
    : null;
  const mismatchActiveProfile = llm.ownerMismatch
    ? getPetProfile(llm.ownerMismatch.activePetId)
    : null;

  const focusFirstInvalidField = (): boolean => {
    if (llm.fieldErrors.baseUrl) {
      baseUrlInputRef.current?.focus();
      return true;
    }
    if (llm.fieldErrors.model) {
      modelInputRef.current?.focus();
      return true;
    }
    return false;
  };

  const handleSaveAttempt = async () => {
    setValidationAttempted(true);
    const ok = await llm.save();
    if (!ok) {
      focusFirstInvalidField();
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void handleSaveAttempt();
  };

  const handleTestConnection = async () => {
    setValidationAttempted(true);
    if (llm.fieldErrors.baseUrl || llm.fieldErrors.model || !llm.baseUrl.trim() || !llm.model.trim()) {
      await llm.testConnection();
      if (!focusFirstInvalidField()) {
        if (!llm.baseUrl.trim()) {
          baseUrlInputRef.current?.focus();
        } else if (!llm.model.trim()) {
          modelInputRef.current?.focus();
        }
      }
      return;
    }
    await llm.testConnection();
  };

  const showFieldError = validationAttempted || llm.dirty;
  const baseUrlError = showFieldError ? llm.fieldErrors.baseUrl : undefined;
  const modelError = showFieldError ? llm.fieldErrors.model : undefined;
  const isClearingKey = llm.apiKeyMode === "clear";

  return (
    <form className="settings-section" onSubmit={handleSubmit} noValidate>
      {llm.ownerMismatch && mismatchEditingProfile && mismatchActiveProfile && (
        <div className="settings-owner-mismatch-banner" role="status">
          <div>
            当前正在编辑「<strong>{mismatchEditingProfile.name}</strong>」的人设草稿，
            但桌面当前角色已切换为「<strong>{mismatchActiveProfile.name}</strong>」。
            此时保存人设仍会归属到「{mismatchEditingProfile.name}」名下。
          </div>
          <div className="settings-owner-mismatch-actions">
            <button
              type="button"
              className="settings-btn settings-btn-ghost settings-btn-compact"
              disabled={llm.saving || llm.resettingPersona}
              onClick={llm.discard}
            >
              放弃并切到当前角色
            </button>
            <button
              type="button"
              className="settings-btn settings-btn-primary settings-btn-compact"
              disabled={llm.saving || llm.resettingPersona}
              onClick={() => {
                void handleSaveAttempt();
              }}
            >
              先保存「{mismatchEditingProfile.name}」
            </button>
          </div>
        </div>
      )}

      <SettingGroup title="全局开关与接口">
        <SettingRow
          settingId="llm-enabled"
          label="启用 AI 对话"
          description="开启后支持通过独立对话窗口或宠物桌面气泡直接聊天，也可从托盘、右键菜单与快捷键呼出，所有配置仅保存在本机"
          highlighted={highlightedSettingId === "llm-enabled"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="启用 AI 对话"
              checked={llm.enabled}
              describedBy={descId}
              onChange={(next) => llm.updateGlobalField("enabled", next)}
            />
          )}
        </SettingRow>

        <SettingField
          id="llm-base-url"
          settingId="llm-base-url"
          label="API Base URL"
          description="兼容 OpenAI 协议的接口地址前缀（远程须使用 https://，本机调试允许 http://localhost）"
          error={baseUrlError}
          highlighted={highlightedSettingId === "llm-base-url"}
        >
          {({ inputId, describedBy, invalid }) => (
            <input
              ref={baseUrlInputRef}
              id={inputId}
              type="text"
              inputMode="url"
              className="settings-input"
              placeholder="例如：https://api.openai.com/v1"
              value={llm.baseUrl}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy}
              onChange={(event) => llm.updateGlobalField("baseUrl", event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </SettingField>

        <SettingField
          id="llm-model"
          settingId="llm-model"
          label="模型名称"
          description="填写服务端提供的模型标识"
          error={modelError}
          highlighted={highlightedSettingId === "llm-model"}
        >
          {({ inputId, describedBy, invalid }) => (
            <input
              ref={modelInputRef}
              id={inputId}
              type="text"
              className="settings-input"
              placeholder="例如：gpt-4o-mini / deepseek-chat"
              value={llm.model}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy}
              onChange={(event) => llm.updateGlobalField("model", event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </SettingField>

        <SettingField
          id="llm-api-key"
          settingId="llm-api-key"
          label="API Key"
          description="密钥仅存于本机 %APPDATA% 用户配置目录中，保存后不再向前端回显明文"
          highlighted={highlightedSettingId === "llm-api-key"}
          badge={
            isClearingKey ? (
              <span className="settings-badge is-warning">已标记清除</span>
            ) : llm.hasApiKey ? (
              <span className="settings-badge is-success">已配置</span>
            ) : undefined
          }
        >
          {({ inputId, describedBy }) => (
            <div className="settings-secret-group">
              <input
                id={inputId}
                type={showApiKey ? "text" : "password"}
                className="settings-input"
                placeholder={
                  isClearingKey
                    ? "保存后将清除已存密钥，或直接输入新密钥"
                    : llm.hasApiKey
                      ? "已配置密钥（留空保持当前密钥，输入新值可覆盖）"
                      : "输入你的接口密钥"
                }
                value={llm.apiKeyInput}
                aria-describedby={describedBy}
                onChange={(event) => llm.setApiKeyInput(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                onClick={() => setShowApiKey((prev) => !prev)}
              >
                {showApiKey ? "隐藏" : "显示"}
              </button>
              {(llm.hasApiKey || isClearingKey) && (
                <button
                  type="button"
                  className={`settings-btn ${
                    isClearingKey ? "settings-btn-ghost" : "settings-btn-danger"
                  }`}
                  onClick={llm.toggleClearApiKey}
                >
                  {isClearingKey ? "取消清除" : "清除密钥"}
                </button>
              )}
            </div>
          )}
        </SettingField>

        <div className="settings-form-actions">
          <button
            type="submit"
            className="settings-btn settings-btn-primary"
            disabled={llm.saving}
          >
            {llm.saving ? "正在保存..." : "保存 AI 配置"}
          </button>
          <button
            type="button"
            className="settings-btn"
            disabled={llm.saving || llm.testing}
            onClick={() => {
              void handleTestConnection();
            }}
          >
            {llm.testing ? "正在测试..." : "测试连接"}
          </button>
          <button
            type="button"
            className="settings-btn"
            onClick={() => {
              void openChatWindow();
            }}
          >
            打开对话窗口
          </button>
        </div>

        {(llm.feedback.kind !== "idle" || llm.testResult) && (
          <div
            className={`settings-status-card ${
              llm.feedback.kind === "success"
                ? "is-success"
                : llm.feedback.kind === "error"
                  ? "is-error"
                  : llm.testResult?.ok
                    ? "is-success"
                    : "is-error"
            }`}
            role={llm.feedback.kind === "error" ? "alert" : "status"}
          >
            <div>
              {llm.feedback.message ||
                (llm.testResult?.ok
                  ? `连接成功（耗时 ${llm.testResult.latencyMs} ms）`
                  : llm.testResult?.replyPreview || "连接测试未通过")}
            </div>
            {llm.testResult && (
              <div className="settings-status-meta">
                延迟 {llm.testResult.latencyMs} ms · 当前表单参数已通过指纹匹配
              </div>
            )}
          </div>
        )}
      </SettingGroup>

      <SettingGroup title="查看屏幕权限">
        <SettingRow
          settingId="llm-screen-view"
          label="允许宠物查看屏幕"
          description="开启后可在对话中说「看看我的屏幕」类指令，宠物会截取当前显示器画面并交由多模态模型解读，默认关闭"
          highlighted={highlightedSettingId === "llm-screen-view"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="允许宠物查看屏幕"
              checked={llm.screenViewEnabled}
              describedBy={descId}
              onChange={(next) => llm.updateGlobalField("screenViewEnabled", next)}
            />
          )}
        </SettingRow>
        <div className="settings-privacy-note">
          隐私约束：屏幕画面仅在收到明确看屏指令时采集并于本机内存中临时编码，不会写入本机磁盘，也不会发送到上述已配置接口之外的任何第三方服务器。
        </div>
      </SettingGroup>

      <SettingGroup
        title="当前角色人设"
        description="人设提示词按角色独立隔离保存，切换角色后互不覆盖。"
        action={<span className="settings-badge is-accent">归属：{ownerProfile.name}</span>}
      >
        <SettingField
          id="llm-system-prompt"
          settingId="llm-system-prompt"
          label="角色系统提示词"
          description="默认自动填入对应角色的官方人设，支持自由修改；点击「重置为官方人设」仅修改草稿，或直接「重置并保存」。"
          highlighted={highlightedSettingId === "llm-system-prompt"}
          action={
            <div className="settings-row-control">
              <button
                type="button"
                className="settings-btn settings-btn-ghost settings-btn-compact"
                disabled={llm.saving || llm.resettingPersona}
                onClick={llm.resetPersonaDraft}
              >
                重置为官方人设
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-compact"
                disabled={llm.saving || llm.resettingPersona}
                onClick={() => {
                  void llm.resetPersonaAndSave();
                }}
              >
                {llm.resettingPersona ? "重置中..." : "重置并保存"}
              </button>
            </div>
          }
        >
          {({ inputId, describedBy }) => (
            <ResizableTextarea
              id={inputId}
              defaultHeight={220}
              minHeight={140}
              maxHeight={520}
              placeholder="为桌面宠物设定语气、性格与回复风格（可选）"
              value={llm.systemPrompt}
              aria-describedby={describedBy}
              onChange={(event) => llm.updateSystemPrompt(event.target.value)}
            />
          )}
        </SettingField>
      </SettingGroup>

      <LlmDirtyBar onSaveAttempt={handleSaveAttempt} />
    </form>
  );
}

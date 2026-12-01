/**
 * 「AI 对话」分区
 *
 * 大模型接口参数、密钥、按角色隔离的人设与「查看屏幕」开关。
 * 表单草稿、脏字段集合与保存/测试状态都由 SettingsWindow 持有，本面板只渲染并转发操作。
 * 注意人设归属由父组件的「草稿归属角色」决定，这里不做任何按角色推断。
 */
import type { FormEvent } from "react";

import type { AppSettings } from "../../core/types";
import type { LlmFeedback, LlmFormDraft } from "./llmFormTypes";

export interface LlmPanelProps {
  settings: AppSettings;
  llmDraft: LlmFormDraft;
  llmFeedback: LlmFeedback;
  llmDirty: boolean;
  savingLlm: boolean;
  testingLlm: boolean;
  showApiKey: boolean;
  apiKeyDraft: string;
  clearApiKey: boolean;
  onUpdateLlmField: <K extends keyof LlmFormDraft>(key: K, value: LlmFormDraft[K]) => void;
  onApiKeyDraftChange: (nextValue: string) => void;
  onToggleClearApiKey: () => void;
  onToggleShowApiKey: () => void;
  onResetPersona: () => void;
  onSave: (event: FormEvent) => void;
  onTestConnection: () => void;
  onOpenChatWindow: () => void;
  onDiscard: () => void;
}

export function LlmPanel({
  settings,
  llmDraft,
  llmFeedback,
  llmDirty,
  savingLlm,
  testingLlm,
  showApiKey,
  apiKeyDraft,
  clearApiKey,
  onUpdateLlmField,
  onApiKeyDraftChange,
  onToggleClearApiKey,
  onToggleShowApiKey,
  onResetPersona,
  onSave,
  onTestConnection,
  onOpenChatWindow,
  onDiscard,
}: LlmPanelProps) {
  return (
          <form className="settings-section" onSubmit={onSave}>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">启用 AI 对话</div>
                <div className="settings-desc">
                  开启后支持通过独立对话窗口或宠物桌面气泡直接聊天，也可从托盘、右键菜单与快捷键呼出，所有配置仅保存在本机
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={llmDraft.enabled}
                  aria-label="启用 AI 对话"
                  className={`settings-switch ${llmDraft.enabled ? "is-checked" : ""}`}
                  onClick={() => onUpdateLlmField("enabled", !llmDraft.enabled)}
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">允许宠物查看屏幕</div>
                <div className="settings-desc">
                  开启后可在对话中说「看看我的屏幕」类指令，宠物会截取当前显示器画面并交由多模态模型解读；画面仅在本机内存中处理，不会写入磁盘或上传到除已配置接口以外的任何位置，默认关闭
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={llmDraft.screenViewEnabled}
                  aria-label="允许宠物查看屏幕"
                  className={`settings-switch ${llmDraft.screenViewEnabled ? "is-checked" : ""}`}
                  onClick={() =>
                    onUpdateLlmField("screenViewEnabled", !llmDraft.screenViewEnabled)
                  }
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="settings-field-row">
              <label className="settings-label" htmlFor="llm-base-url">
                API Base URL
              </label>
              <input
                id="llm-base-url"
                type="text"
                inputMode="url"
                className="settings-input"
                placeholder="例如：https://api.openai.com/v1"
                value={llmDraft.baseUrl}
                onChange={(event) => onUpdateLlmField("baseUrl", event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="settings-desc">兼容 OpenAI 协议的接口地址前缀</div>
            </div>

            <div className="settings-field-row">
              <label className="settings-label" htmlFor="llm-model">
                模型名称
              </label>
              <input
                id="llm-model"
                type="text"
                className="settings-input"
                placeholder="例如：gpt-4o-mini / deepseek-chat"
                value={llmDraft.model}
                onChange={(event) => onUpdateLlmField("model", event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div className="settings-field-row">
              <div className="settings-label-row">
                <label className="settings-label" htmlFor="llm-api-key">
                  API Key
                </label>
                {settings.llm.hasApiKey && !clearApiKey && (
                  <span className="settings-key-badge is-configured">已配置</span>
                )}
                {clearApiKey && (
                  <span className="settings-key-badge is-clearing">已标记清除</span>
                )}
              </div>
              <div className="settings-secret-group">
                <input
                  id="llm-api-key"
                  type={showApiKey ? "text" : "password"}
                  className="settings-input"
                  placeholder={
                    clearApiKey
                      ? "保存后将清除已存密钥，或直接输入新密钥"
                      : settings.llm.hasApiKey
                        ? "已配置密钥（留空保持当前密钥，输入新值可覆盖）"
                        : "输入你的接口密钥"
                  }
                  value={apiKeyDraft}
                  onChange={(event) => onApiKeyDraftChange(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost"
                  onClick={onToggleShowApiKey}
                >
                  {showApiKey ? "隐藏" : "显示"}
                </button>
                {(settings.llm.hasApiKey || clearApiKey) && (
                  <button
                    type="button"
                    className={`settings-btn ${clearApiKey ? "settings-btn-ghost" : "settings-btn-danger"}`}
                    onClick={onToggleClearApiKey}
                  >
                    {clearApiKey ? "取消清除" : "清除密钥"}
                  </button>
                )}
              </div>
              <div className="settings-desc">
                密钥仅存于本机 %APPDATA% 用户配置目录中，保存后不再向前端回显明文
              </div>
            </div>

            <div className="settings-field-row">
              <div className="settings-label-row">
                <label className="settings-label" htmlFor="llm-system-prompt">
                  角色系统提示词
                </label>
                <button
                  type="button"
                  className="settings-btn settings-btn-ghost settings-btn-compact"
                  onClick={onResetPersona}
                >
                  重置人设
                </button>
              </div>
              <textarea
                id="llm-system-prompt"
                className="settings-textarea"
                rows={4}
                placeholder="为桌面宠物设定语气、性格与回复风格（可选）"
                value={llmDraft.systemPrompt}
                onChange={(event) => onUpdateLlmField("systemPrompt", event.target.value)}
              />
              <div className="settings-desc">
                默认自动填入当前角色官方人设，支持自由修改，点击「重置人设」可随时恢复。
              </div>
            </div>

            <div className="settings-form-actions">
              <button
                type="submit"
                className="settings-btn settings-btn-primary"
                disabled={savingLlm}
              >
                {savingLlm ? "正在保存..." : "保存 AI 配置"}
              </button>
              <button
                type="button"
                className="settings-btn"
                disabled={savingLlm || testingLlm}
                onClick={() => {
                  void onTestConnection();
                }}
              >
                {testingLlm ? "正在测试..." : "测试连接"}
              </button>
              <button
                type="button"
                className="settings-btn"
                onClick={() => {
                  void onOpenChatWindow();
                }}
              >
                打开对话窗口
              </button>
              {llmDirty && (
                <>
                  <button
                    type="button"
                    className="settings-btn settings-btn-ghost"
                    disabled={savingLlm}
                    onClick={onDiscard}
                  >
                    放弃修改
                  </button>
                  <span className="settings-draft-hint">存在未保存的编辑内容</span>
                </>
              )}
            </div>
            {llmFeedback.kind !== "idle" && (
              <div className="settings-form-feedback">
                <span
                  className={`settings-status-text ${
                    llmFeedback.kind === "success" ? "is-success" : "is-error"
                  }`}
                >
                  {llmFeedback.message}
                </span>
              </div>
            )}
          </form>
  );
}

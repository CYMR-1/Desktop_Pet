import { getPetProfile } from "../../../core/petRegistry";
import { useLlmDraft } from "../store/SettingsContext";

export interface LlmDirtyBarProps {
  /** 保存前校验失败时用于聚焦首个错误字段的回调 */
  onSaveAttempt?: () => Promise<void> | void;
}

/** AI 与人设草稿底部悬浮保存/放弃控制栏 */
export function LlmDirtyBar({ onSaveAttempt }: LlmDirtyBarProps) {
  const llm = useLlmDraft();

  if (!llm.dirty && !llm.saving) {
    return null;
  }

  const ownerProfile = getPetProfile(llm.personaOwnerPetId);

  return (
    <div className="settings-llm-dirty-bar" role="region" aria-label="未保存的 AI 配置更改">
      <div className="settings-llm-dirty-bar-text">
        存在未保存的 AI 配置修改
        {llm.dirtyFields.systemPrompt && `（含「${ownerProfile.name}」人设）`}
      </div>
      <div className="settings-llm-dirty-bar-actions">
        <button
          type="button"
          className="settings-btn settings-btn-ghost"
          disabled={llm.saving}
          onClick={llm.discard}
        >
          放弃修改
        </button>
        <button
          type="button"
          className="settings-btn settings-btn-primary"
          disabled={llm.saving}
          onClick={() => {
            if (onSaveAttempt) {
              void onSaveAttempt();
            } else {
              void llm.save();
            }
          }}
        >
          {llm.saving ? "正在保存..." : "保存 AI 配置"}
        </button>
      </div>
    </div>
  );
}

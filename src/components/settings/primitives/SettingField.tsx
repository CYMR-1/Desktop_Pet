import { useId, type ReactNode } from "react";

export interface SettingFieldRenderContext {
  inputId: string;
  descId?: string;
  errorId?: string;
  describedBy?: string;
  invalid: boolean;
}

export interface SettingFieldProps {
  /** 可选自定义控件 ID */
  id?: string;
  /** 用于全局搜索直达定位与高亮的唯一设置项标识 */
  settingId?: string;
  /** 字段标题 */
  label: string;
  /** 字段说明文案 */
  description?: ReactNode;
  /** 字段级错误提示（存在时自动绑定 `aria-invalid` 与 `errorId`） */
  error?: string | null;
  /** 标题旁的状态徽章 */
  badge?: ReactNode;
  /** 标题行右侧快捷动作 */
  action?: ReactNode;
  /** 是否触发搜索高亮闪烁 */
  highlighted?: boolean;
  children: (context: SettingFieldRenderContext) => ReactNode;
}

/** 纵向表单输入字段容器（支持 `aria-invalid` 与 `errorId` 自动关联） */
export function SettingField({
  id,
  settingId,
  label,
  description,
  error,
  badge,
  action,
  highlighted = false,
  children,
}: SettingFieldProps) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const descId = description ? `${autoId}-desc` : undefined;
  const trimmedError = error?.trim() ? error.trim() : null;
  const errorId = trimmedError ? `${autoId}-error` : undefined;
  const describedBy = [errorId, descId].filter(Boolean).join(" ") || undefined;

  return (
    <div
      className="settings-field-row"
      data-setting-id={settingId}
      data-setting-highlight={highlighted ? "true" : undefined}
    >
      <div className="settings-label-row">
        <div className="settings-label-meta">
          <label className="settings-label" htmlFor={inputId}>
            {label}
          </label>
          {badge}
        </div>
        {action}
      </div>

      {children({
        inputId,
        descId,
        errorId,
        describedBy,
        invalid: Boolean(trimmedError),
      })}

      {trimmedError && (
        <div id={errorId} className="settings-field-error" role="alert">
          {trimmedError}
        </div>
      )}

      {description && (
        <div id={descId} className="settings-desc">
          {description}
        </div>
      )}
    </div>
  );
}

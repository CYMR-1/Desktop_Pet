import { useId, type ReactNode } from "react";

export interface SettingRowRenderContext {
  labelId: string;
  descId?: string;
}

export interface SettingRowProps {
  /** 用于全局搜索直达定位与高亮的唯一设置项标识 */
  settingId?: string;
  /** 设置项标题 */
  label: string;
  /** 设置项说明文案（自动生成 `descId` 供控件 `aria-describedby` 关联） */
  description?: ReactNode;
  /** 若右侧为原生可关联表单控件，可传入控件 `id` */
  htmlFor?: string;
  /** 可选状态徽章 */
  badge?: ReactNode;
  /** 是否高亮当前设置行（搜索直达 1.5s 闪烁） */
  highlighted?: boolean;
  /** 是否为危险操作行 */
  danger?: boolean;
  /** 是否处于视觉禁用态 */
  disabled?: boolean;
  children: ReactNode | ((context: SettingRowRenderContext) => ReactNode);
}

/** 单条水平设置项容器（自动管理 `labelId` / `descId` 与 `data-setting-id` 锚点） */
export function SettingRow({
  settingId,
  label,
  description,
  htmlFor,
  badge,
  highlighted = false,
  danger = false,
  disabled = false,
  children,
}: SettingRowProps) {
  const autoId = useId();
  const labelId = `${autoId}-label`;
  const descId = description ? `${autoId}-desc` : undefined;

  const rowClassName = [
    "settings-row",
    danger ? "settings-row-danger" : "",
    disabled ? "is-disabled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const renderedChildren =
    typeof children === "function" ? children({ labelId, descId }) : children;

  return (
    <div
      className={rowClassName}
      data-setting-id={settingId}
      data-setting-highlight={highlighted ? "true" : undefined}
    >
      <div className="settings-row-info">
        <div className="shortcut-row-head">
          {htmlFor ? (
            <label
              id={labelId}
              className="settings-label"
              htmlFor={htmlFor}
              title={label}
            >
              {label}
            </label>
          ) : (
            <div id={labelId} className="settings-label" title={label}>
              {label}
            </div>
          )}
          {badge}
        </div>
        {description && (
          <div
            id={descId}
            className="settings-desc"
            title={typeof description === "string" ? description : undefined}
          >
            {description}
          </div>
        )}
      </div>
      <div className="settings-row-control">{renderedChildren}</div>
    </div>
  );
}

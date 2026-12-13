import type { ReactNode } from "react";

export interface SettingGroupProps {
  /** 分组标题 */
  title: string;
  /** 可选分组说明 */
  description?: ReactNode;
  /** 右侧操作区 */
  action?: ReactNode;
  /** 用于跨区直达聚焦高亮的分组标识（`data-focus-group`） */
  focusGroup?: string;
  /** 是否触发聚焦高亮态 */
  highlighted?: boolean;
  /** 是否为危险操作分组 */
  danger?: boolean;
  children: ReactNode;
}

/** Studio 设置分组卡片容器 */
export function SettingGroup({
  title,
  description,
  action,
  focusGroup,
  highlighted = false,
  danger = false,
  children,
}: SettingGroupProps) {
  const className = ["settings-group", danger ? "is-danger" : ""].filter(Boolean).join(" ");

  return (
    <section
      className={className}
      data-focus-group={focusGroup}
      data-focus-highlight={highlighted ? "true" : undefined}
    >
      <header className="settings-group-header">
        <div>
          <h2 className="settings-group-title" title={title}>
            {title}
          </h2>
          {description && (
            <p
              className="settings-group-desc"
              title={typeof description === "string" ? description : undefined}
            >
              {description}
            </p>
          )}
        </div>
        {action && <div className="settings-row-control">{action}</div>}
      </header>
      <div className="settings-group-body">{children}</div>
    </section>
  );
}

export interface SettingSwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  describedBy?: string;
  onChange: (nextChecked: boolean) => void;
}

/** 高对比无障碍拨动开关（保留 `.settings-switch` 语义锚点） */
export function SettingSwitch({
  id,
  checked,
  disabled = false,
  label,
  describedBy,
  onChange,
}: SettingSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className={`settings-switch ${checked ? "is-checked" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="settings-switch-thumb" aria-hidden="true" />
    </button>
  );
}

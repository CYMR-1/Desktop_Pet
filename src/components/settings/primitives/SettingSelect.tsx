export interface SelectOption {
  value: string | number;
  label: string;
}

export interface SettingSelectProps {
  id?: string;
  label: string;
  value: string | number;
  options: readonly SelectOption[];
  disabled?: boolean;
  describedBy?: string;
  onChange: (nextValue: string) => void;
}

/** 统一样式的原生下拉选择器 */
export function SettingSelect({
  id,
  label,
  value,
  options,
  disabled = false,
  describedBy,
  onChange,
}: SettingSelectProps) {
  return (
    <select
      id={id}
      className="settings-select"
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={String(option.value)} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

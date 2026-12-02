import { useId } from "react";

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
}

export interface SettingSegmentedProps<T extends string | number> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  disabled?: boolean;
  describedBy?: string;
  onChange: (nextValue: T) => void;
}

/** 基于原生单选输入（visually hidden）的键盘可达分段选择器 */
export function SettingSegmented<T extends string | number>({
  label,
  value,
  options,
  disabled = false,
  describedBy,
  onChange,
}: SettingSegmentedProps<T>) {
  const groupName = useId();

  return (
    <div
      className={`settings-segmented ${disabled ? "is-disabled" : ""}`}
      role="radiogroup"
      aria-label={label}
      aria-describedby={describedBy}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <label
            key={String(option.value)}
            className={`settings-segment-option ${active ? "is-active" : ""}`}
          >
            <input
              type="radio"
              className="sr-only"
              name={groupName}
              value={String(option.value)}
              checked={active}
              disabled={disabled}
              onChange={() => {
                if (!active) {
                  onChange(option.value);
                }
              }}
            />
            <span>{option.label}</span>
          </label>
        );
      })}
    </div>
  );
}

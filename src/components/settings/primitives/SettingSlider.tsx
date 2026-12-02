export interface SettingSliderProps {
  id?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defaultValue?: number;
  disabled?: boolean;
  describedBy?: string;
  onChange: (nextValue: number) => void;
}

/** 带等宽数字读数与一键恢复默认值的滑块控件 */
export function SettingSlider({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  defaultValue,
  disabled = false,
  describedBy,
  onChange,
}: SettingSliderProps) {
  const showReset = defaultValue !== undefined;

  return (
    <div className="settings-row-control settings-slider-control">
      <input
        id={id}
        type="range"
        className="settings-range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-describedby={describedBy}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="settings-metric">
        {value}
        {unit}
      </span>
      {showReset && (
        <button
          type="button"
          className="settings-btn settings-btn-ghost settings-btn-compact"
          disabled={disabled || value === defaultValue}
          onClick={() => onChange(defaultValue)}
        >
          恢复 {defaultValue}
          {unit}
        </button>
      )}
    </div>
  );
}

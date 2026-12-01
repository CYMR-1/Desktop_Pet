import type { PetFeatureDescriptor } from "../../core/petFeatures";
import { getPetFeatureValues } from "../../core/petFeatures";
import type { AppSettings } from "../../core/types";

/**
 * 角色专属功能分区
 *
 * 这个分区的内容完全由 `PET_FEATURE_DESCRIPTORS` 与当前角色的设置切片驱动：
 * 新增角色专属功能不需要改本文件，只改注册表。
 */
export interface PetFeaturePanelProps {
  descriptor: PetFeatureDescriptor;
  /** 当前角色名，用于文案说明「这些设置属于谁」 */
  petName: string;
  settings: Pick<AppSettings, "petFeatures">;
  onToggle: (featureId: string, key: string, nextValue: boolean) => void;
}

export function PetFeaturePanel({
  descriptor,
  petName,
  settings,
  onToggle,
}: PetFeaturePanelProps) {
  const values = getPetFeatureValues(settings, descriptor.id);

  return (
    <div className="settings-section">
      <div className="settings-feature-banner" role="note">
        「{descriptor.label}」是 {petName} 独有的功能，
        相关设置只保存在该角色名下；切换到其它角色时此分区会自动隐藏。
      </div>
      {descriptor.items.map((item) => {
        const checked = values[item.key] === true;
        return (
          <div className="settings-row" key={item.key}>
            <div className="settings-row-info">
              <div className="settings-label">{item.label}</div>
              <div className="settings-desc">{item.description}</div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={item.label}
                className={`settings-switch ${checked ? "is-checked" : ""}`}
                onClick={() => {
                  onToggle(descriptor.id, item.key, !checked);
                }}
              >
                <span className="settings-switch-thumb" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
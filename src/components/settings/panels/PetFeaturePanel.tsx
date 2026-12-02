import { useEffect, useState } from "react";
import {
  getPetFeatureValues,
  type PetFeatureDescriptor,
  type PetFeatureTextSettingItem,
} from "../../../core/petFeatures";
import type { PetId } from "../../../core/types";
import {
  SettingField,
  SettingGroup,
  SettingRow,
  SettingSelect,
  SettingSlider,
  SettingSwitch,
} from "../primitives";
import { getFeatureExtension } from "../registry/featureExtensions";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

export interface PetFeaturePanelProps {
  descriptor: PetFeatureDescriptor;
  highlightedSettingId?: string | null;
}

interface FeatureTextInputRowProps {
  item: PetFeatureTextSettingItem;
  settingId: string;
  value: string;
  highlighted: boolean;
  onCommit: (nextValue: string) => void;
}

/** 专属功能文本项受控输入（支持失焦 / 回车提交并与外部值同步） */
function FeatureTextInputRow({
  item,
  settingId,
  value,
  highlighted,
  onCommit,
}: FeatureTextInputRowProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commitIfChanged = () => {
    if (draft !== value) {
      onCommit(draft);
    }
  };

  return (
    <SettingField
      settingId={settingId}
      label={item.label}
      description={item.description}
      highlighted={highlighted}
    >
      {({ inputId, describedBy }) => (
        <input
          id={inputId}
          type="text"
          className="settings-input"
          value={draft}
          maxLength={item.maxChars}
          placeholder={item.placeholder}
          aria-describedby={describedBy}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitIfChanged}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
        />
      )}
    </SettingField>
  );
}

/**
 * 通用角色专属功能面板
 *
 * 按描述符元数据自动渲染 `bool | number | text | enum` 四类字段，
 * 并通过 `featureExtensions.tsx` 注册表按需挂载对应扩展运行卡，不包含任何特判分支。
 */
export function PetFeaturePanel({
  descriptor,
  highlightedSettingId = null,
}: PetFeaturePanelProps) {
  const { settings, currentPetProfile, isPreviewMode } = useSettingsState();
  const { patchPetFeature, showToast } = useSettingsActions();

  const ownerPetId: PetId = currentPetProfile.id;
  const values = getPetFeatureValues(settings, descriptor.id);
  const ExtensionComponent = getFeatureExtension(descriptor.id);

  const commitField = (key: string, nextValue: unknown) => {
    // 捕获交互瞬间的 ownerPetId，防止切角并发导致补丁写错角色
    void patchPetFeature(ownerPetId, descriptor.id, { [key]: nextValue });
  };

  return (
    <div className="settings-section">
      <div className="settings-feature-banner" role="note">
        「{descriptor.label}」是 {currentPetProfile.name} 独有的功能，
        相关设置只保存在该角色名下；切换到其它角色时此分区会自动隐藏。
      </div>

      <SettingGroup title="功能设置">
        {descriptor.items.map((item) => {
          const settingId = `feature-${descriptor.id}-${item.key}`;
          const highlighted = highlightedSettingId === settingId;
          const rawValue = values[item.key];

          if (item.kind === "number") {
            const numericValue =
              typeof rawValue === "number" && Number.isFinite(rawValue)
                ? rawValue
                : (item.defaultValue ?? item.min);
            return (
              <SettingRow
                key={item.key}
                settingId={settingId}
                label={item.label}
                description={item.description}
                highlighted={highlighted}
              >
                {({ descId }) => (
                  <SettingSlider
                    label={item.label}
                    value={numericValue}
                    min={item.min}
                    max={item.max}
                    step={item.step}
                    unit={item.unit}
                    defaultValue={item.defaultValue}
                    describedBy={descId}
                    onChange={(nextValue) => commitField(item.key, nextValue)}
                  />
                )}
              </SettingRow>
            );
          }

          if (item.kind === "text") {
            const textValue =
              typeof rawValue === "string" ? rawValue : (item.defaultValue ?? "");
            return (
              <FeatureTextInputRow
                key={item.key}
                item={item}
                settingId={settingId}
                value={textValue}
                highlighted={highlighted}
                onCommit={(nextValue) => commitField(item.key, nextValue)}
              />
            );
          }

          if (item.kind === "enum") {
            const fallbackOption = item.defaultValue ?? item.options[0]?.value ?? "";
            const enumValue = typeof rawValue === "string" ? rawValue : fallbackOption;
            return (
              <SettingRow
                key={item.key}
                settingId={settingId}
                label={item.label}
                description={item.description}
                highlighted={highlighted}
              >
                {({ descId }) => (
                  <SettingSelect
                    label={item.label}
                    value={enumValue}
                    options={item.options}
                    describedBy={descId}
                    onChange={(nextValue) => commitField(item.key, nextValue)}
                  />
                )}
              </SettingRow>
            );
          }

          const checked =
            typeof rawValue === "boolean" ? rawValue : (item.defaultValue ?? false);
          return (
            <SettingRow
              key={item.key}
              settingId={settingId}
              label={item.label}
              description={item.description}
              highlighted={highlighted}
            >
              {({ descId }) => (
                <SettingSwitch
                  label={item.label}
                  checked={checked}
                  describedBy={descId}
                  onChange={(nextValue) => commitField(item.key, nextValue)}
                />
              )}
            </SettingRow>
          );
        })}
      </SettingGroup>

      {ExtensionComponent && (
        <ExtensionComponent
          descriptor={descriptor}
          petId={currentPetProfile.id}
          petName={currentPetProfile.name}
          lockPosition={settings.lockPosition}
          isPreviewMode={isPreviewMode}
          highlightedSettingId={highlightedSettingId}
          onNotify={showToast}
        />
      )}
    </div>
  );
}

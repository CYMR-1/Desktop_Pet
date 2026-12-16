import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import { PET_FEATURE_DESCRIPTORS, type PetFeatureDescriptor } from "../../../core/petFeatures";
import { AboutPanel } from "../panels/AboutPanel";
import { CompanionPanel } from "../panels/CompanionPanel";
import { PetFeaturePanel } from "../panels/PetFeaturePanel";
import { RemindersPanel } from "../panels/RemindersPanel";
import { SEARCH_INDEX, renderSectionContent } from "./sectionRegistry";

describe("renderSectionContent", () => {
  it("将 feature:frost-bell 分发到 PetFeaturePanel 而非图标分支", () => {
    const element = renderSectionContent({
      section: "feature:frost-bell",
      highlightedSettingId: "feature-frost-bell-focusMinutes",
      visibleFeatureDescriptors: PET_FEATURE_DESCRIPTORS,
    });

    expect(isValidElement(element)).toBe(true);
    if (!isValidElement<{ descriptor: PetFeatureDescriptor; highlightedSettingId?: string | null }>(element)) {
      return;
    }
    expect(element.type).toBe(PetFeaturePanel);
    expect(element.props.descriptor.id).toBe("frost-bell");
    expect(element.props.highlightedSettingId).toBe("feature-frost-bell-focusMinutes");
  });

  it("将 feature:pixel-form 分发到 PetFeaturePanel", () => {
    const element = renderSectionContent({
      section: "feature:pixel-form",
      visibleFeatureDescriptors: PET_FEATURE_DESCRIPTORS,
    });

    expect(isValidElement(element)).toBe(true);
    if (!isValidElement<{ descriptor: PetFeatureDescriptor }>(element)) {
      return;
    }
    expect(element.type).toBe(PetFeaturePanel);
    expect(element.props.descriptor.id).toBe("pixel-form");
  });

  it("当 visibleFeatureDescriptors 不包含目标专属功能时返回 null", () => {
    const onlyPixel = PET_FEATURE_DESCRIPTORS.filter((item) => item.id === "pixel-form");
    const element = renderSectionContent({
      section: "feature:frost-bell",
      visibleFeatureDescriptors: onlyPixel,
    });

    expect(element).toBeNull();
  });

  it("将 about 分发到 AboutPanel 并透传 highlightedSettingId", () => {
    const element = renderSectionContent({
      section: "about",
      highlightedSettingId: "about-auto-check-updates",
      visibleFeatureDescriptors: PET_FEATURE_DESCRIPTORS,
    });

    expect(isValidElement(element)).toBe(true);
    if (!isValidElement<{ highlightedSettingId?: string | null }>(element)) {
      return;
    }
    expect(element.type).toBe(AboutPanel);
    expect(element.props.highlightedSettingId).toBe("about-auto-check-updates");
  });

  it("将 companion 与 reminders 分发到对应工作区面板并透传 highlightedSettingId", () => {
    const companionEl = renderSectionContent({
      section: "companion",
      highlightedSettingId: "companion-milestones",
      visibleFeatureDescriptors: PET_FEATURE_DESCRIPTORS,
    });
    expect(isValidElement(companionEl)).toBe(true);
    if (isValidElement<{ highlightedSettingId?: string | null }>(companionEl)) {
      expect(companionEl.type).toBe(CompanionPanel);
      expect(companionEl.props.highlightedSettingId).toBe("companion-milestones");
    }

    const remindersEl = renderSectionContent({
      section: "reminders",
      highlightedSettingId: "reminder-water",
      visibleFeatureDescriptors: PET_FEATURE_DESCRIPTORS,
    });
    expect(isValidElement(remindersEl)).toBe(true);
    if (isValidElement<{ highlightedSettingId?: string | null }>(remindersEl)) {
      expect(remindersEl.type).toBe(RemindersPanel);
      expect(remindersEl.props.highlightedSettingId).toBe("reminder-water");
    }

    const contextIds = [
      "context-music-rhythm",
      "context-music-comment",
      "context-foreground-awareness",
      "context-foreground-threshold",
    ];
    for (const id of contextIds) {
      const entry = SEARCH_INDEX.find((item) => item.settingId === id && item.section === "reminders");
      expect(entry).toBeDefined();
    }
  });
});

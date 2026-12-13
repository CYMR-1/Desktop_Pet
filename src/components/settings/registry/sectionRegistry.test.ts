import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import { PET_FEATURE_DESCRIPTORS, type PetFeatureDescriptor } from "../../../core/petFeatures";
import { AboutPanel } from "../panels/AboutPanel";
import { PetFeaturePanel } from "../panels/PetFeaturePanel";
import { renderSectionContent } from "./sectionRegistry";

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
});

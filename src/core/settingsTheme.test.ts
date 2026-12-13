import { describe, expect, it } from "vitest";
import {
  resolveEffectiveSettingsTheme,
  sanitizeSettingsTheme,
} from "./settingsTheme";
import type { SettingsTheme } from "./types";

describe("sanitizeSettingsTheme", () => {
  it("保留合法的主题配置值", () => {
    expect(sanitizeSettingsTheme("system")).toBe("system");
    expect(sanitizeSettingsTheme("dark")).toBe("dark");
    expect(sanitizeSettingsTheme("light")).toBe("light");
  });

  it("将非法、空白或非字符串值安全回退为 system", () => {
    const invalidInputs: unknown[] = [
      undefined,
      null,
      "",
      "   ",
      "DARK",
      "Light",
      " dark ",
      "auto",
      "sepia",
      0,
      1,
      true,
      false,
      {},
      ["dark"],
    ];

    for (const input of invalidInputs) {
      expect(sanitizeSettingsTheme(input)).toBe("system");
    }
  });
});

describe("resolveEffectiveSettingsTheme", () => {
  it("在 system 模式下严格跟随系统深浅色状态", () => {
    expect(resolveEffectiveSettingsTheme("system", true)).toBe("dark");
    expect(resolveEffectiveSettingsTheme("system", false)).toBe("light");
  });

  it("在显式 dark / light 模式下忽略系统深浅色状态", () => {
    expect(resolveEffectiveSettingsTheme("dark", false)).toBe("dark");
    expect(resolveEffectiveSettingsTheme("dark", true)).toBe("dark");
    expect(resolveEffectiveSettingsTheme("light", true)).toBe("light");
    expect(resolveEffectiveSettingsTheme("light", false)).toBe("light");
  });

  it("运行期遇到脏值时回退到系统深浅色判断", () => {
    expect(resolveEffectiveSettingsTheme("unexpected" as SettingsTheme, true)).toBe("dark");
    expect(resolveEffectiveSettingsTheme("unexpected" as SettingsTheme, false)).toBe("light");
  });
});

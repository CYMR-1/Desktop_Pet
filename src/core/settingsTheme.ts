import type { SettingsTheme } from "./types";

/** 设置工作台实际生效的渲染主题（仅含具体的明暗配色） */
export type ResolvedSettingsTheme = "dark" | "light";

/** 清洗设置工作台主题模式，非法或缺失值统一回退为跟随系统 */
export function sanitizeSettingsTheme(raw: unknown): SettingsTheme {
  if (raw === "dark" || raw === "light" || raw === "system") {
    return raw;
  }
  return "system";
}

/** 结合用户偏好与系统深浅色状态，解析最终生效的主题 */
export function resolveEffectiveSettingsTheme(
  mode: SettingsTheme,
  systemPrefersDark: boolean
): ResolvedSettingsTheme {
  if (mode === "dark" || mode === "light") {
    return mode;
  }
  return systemPrefersDark ? "dark" : "light";
}

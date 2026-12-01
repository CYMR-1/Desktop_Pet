/** 大模型设置表单里可被判脏的字段 */
export type LlmDirtyField =
  | "enabled"
  | "baseUrl"
  | "model"
  | "apiKey"
  | "systemPrompt"
  | "screenViewEnabled";

/** 大模型设置表单草稿 */
export interface LlmFormDraft {
  enabled: boolean;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  /** 是否允许宠物在对话中按用户指令查看屏幕（敏感权限，默认关闭） */
  screenViewEnabled: boolean;
}

/** 保存 / 测试的即时反馈 */
export interface LlmFeedback {
  kind: "idle" | "success" | "error";
  message: string;
}
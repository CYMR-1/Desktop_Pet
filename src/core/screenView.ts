/**
 * 「查看屏幕」对话指令识别与权限开关模块。
 *
 * 设计要点：
 * - 屏幕采集属于敏感能力，必须由用户在设置中显式开启（默认关闭）；
 * - 只有用户在**本轮消息里明确提出「看一眼当前屏幕」**时才允许采集或复用画面，
 *   其余消息（否定、引用别处内容、分析已粘贴的代码/报错/截图）都不构成授权；
 * - 识别为纯关键词规则，不依赖大模型，避免每轮对话都产生额外请求且结果可预期。
 */

/** 屏幕画面缓存建议复用时长：超过该时长后再次请求会重新采集 */
export const SCREEN_CAPTURE_REUSE_MS = 90_000;

/**
 * 用户当前所在显示器的指代（必须是真实屏幕本体）。
 *
 * 刻意**不包含**「代码 / 报错 / 文档 / 截图 / 页面 / 界面」这类对象：
 * 它们通常指用户粘贴进对话的内容，分析它们不代表允许截取当前屏幕。
 */
const SCREEN_OBJECT_PATTERN = /(屏幕|显示器|桌面|全屏)/;

/** 自带请求语气的查看动词，命中即视为「明确请求查看」 */
const VIEW_VERB_PATTERN =
  /(看看|看一下|看下|看一眼|瞄一眼|瞧一眼|瞧瞧|瞅瞅|查看|检查一下|核对一下|截屏|截个图|截图|识别)/;

/** 单独出现的「看」只有在带祈使/询问语境时才算请求（「你能看我的屏幕吗」） */
const BARE_LOOK_PATTERN = /看/;
const REQUEST_MARKER_PATTERN =
  /(帮我|帮忙|拜托|请|麻烦|能否|能不能|可不可以|可以|能|要不要|允许|让你|想让你|现在)/;

/** 否定词：出现在动词之前即视为明确拒绝（「不要查看我的屏幕」） */
const NEGATION_PATTERN =
  /(不要|不用|不需要|不必|没必要|别|甭|无需|勿|禁止|不能|不可以|不准|不想|没让你|不用你)/;

/** 询问/选择类短语本身含「不要」，比较否定时先全量剔除，避免把「是不是要不要看看」误判为拒绝 */
const QUESTION_TOKEN_PATTERN = /(要不要|是不是|可不可以|能不能|用不用|该不该)/g;

/** 过去时/回顾语气：说明用户是在陈述已经看过，而不是请求现在截图 */
const PAST_TENSE_PATTERN =
  /(已经|刚才|刚刚|昨天|前天|上次|之前|以前)[^，。！？!?\n]{0,6}(看看|看一下|看下|看一眼|查看|瞧瞧|瞅瞅)/;

/** 配置类意图：用户在开关该能力本身，而不是要求现在看一眼屏幕 */
const DISABLE_INTENT_PATTERN =
  /(关闭|关掉|禁用|取消|停用|开启|打开|修改|设置)[^，。！？!?\n]{0,6}(查看屏幕|截屏|截图|屏幕)/;

/** 分句分隔符：逐句判断，避免「不要看报错，帮我看屏幕」被整句否定掉 */
const CLAUSE_SEPARATOR_PATTERN = /[。！？!?；;，,、\n\r]+/;

/**
 * 判断消息本身是否是「引用/粘贴内容」。
 *
 * 代码块与引用块说明用户正在讨论贴进来的内容，即使句中出现「屏幕」字样，
 * 也不能据此认为用户授权截取当前屏幕。
 */
function looksLikeQuotedContent(text: string): boolean {
  if (text.includes("```")) {
    return true;
  }
  return text.split(/\r?\n/).some((line) => line.trimStart().startsWith(">"));
}

/** 分句内查找「查看动作」的起始下标，找不到返回 -1 */
function findViewVerbIndex(clause: string): number {
  const explicit = clause.search(VIEW_VERB_PATTERN);
  if (explicit >= 0) {
    return explicit;
  }
  // 只出现「看」时必须有祈使/询问语境，否则会把陈述句当成请求
  if (BARE_LOOK_PATTERN.test(clause) && REQUEST_MARKER_PATTERN.test(clause)) {
    return clause.search(BARE_LOOK_PATTERN);
  }
  return -1;
}

/** 判断动词之前是否出现否定词（「不要查看屏幕」中的「不要」） */
function isNegatedClause(clause: string, verbIndex: number): boolean {
  const prefix = clause.slice(0, verbIndex).replace(QUESTION_TOKEN_PATTERN, "");
  return NEGATION_PATTERN.test(prefix);
}

/**
 * 判断单条用户消息是否属于「查看屏幕」类请求。
 *
 * 只有同时满足以下条件才算命中，宁可漏判也不误采集：
 * 1. 消息里出现明确的屏幕指代（屏幕 / 显示器 / 桌面 / 全屏）；
 * 2. 同一分句（或整句兜底）出现明确的查看动作；
 * 3. 动作前没有否定词；
 * 4. 消息本身不是代码块 / 引用块，也不是在陈述过去已经看过。
 */
export function isScreenViewRequest(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) {
    return false;
  }
  if (looksLikeQuotedContent(normalized)) {
    return false;
  }
  if (PAST_TENSE_PATTERN.test(normalized)) {
    return false;
  }
  if (DISABLE_INTENT_PATTERN.test(normalized)) {
    return false;
  }

  for (const rawClause of normalized.split(CLAUSE_SEPARATOR_PATTERN)) {
    const clause = rawClause.trim();
    if (!clause || !SCREEN_OBJECT_PATTERN.test(clause)) {
      continue;
    }
    const verbIndex = findViewVerbIndex(clause);
    if (verbIndex < 0 || isNegatedClause(clause, verbIndex)) {
      continue;
    }
    return true;
  }

  // 兜底：屏幕指代与显式动词分处不同分句（例：「屏幕上那个报错，帮我看一下」）
  if (!SCREEN_OBJECT_PATTERN.test(normalized)) {
    return false;
  }
  const wholeVerbIndex = normalized.search(VIEW_VERB_PATTERN);
  if (wholeVerbIndex < 0 || isNegatedClause(normalized, wholeVerbIndex)) {
    return false;
  }
  return true;
}

/** 已缓存的屏幕画面（用于后续追问复用，避免每轮重复采集） */
export interface ScreenFrameCache {
  /** 采集归属角色 ID，防止切角后复用上一个角色的缓存画面 */
  petId?: string;
  displayId: string;
  imageBase64: string;
  width: number;
  height: number;
  capturedAt: number;
}

/** 判断缓存画面是否仍可复用：角色一致、显示器一致、未出现时钟回拨且未超过有效期 */
export function isScreenFrameReusable(
  cache: ScreenFrameCache | null,
  displayId: string,
  now: number = Date.now(),
  petId?: string
): boolean {
  if (!cache) {
    return false;
  }
  if (petId !== undefined && cache.petId !== petId) {
    return false;
  }
  // 显示器标识必须真实一致：仅凭时间无法保证缓存画面仍属于宠物当前所在屏幕
  if (!displayId || cache.displayId !== displayId) {
    return false;
  }
  const ageMs = now - cache.capturedAt;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= SCREEN_CAPTURE_REUSE_MS;
}

/** 按时间与角色归属判断缓存画面是否仍在建议有效期内（年龄 < 0 视作时钟回拨直接判过期） */
export function isScreenFrameFresh(
  cache: ScreenFrameCache | null,
  now: number = Date.now(),
  petId?: string
): boolean {
  if (!cache) {
    return false;
  }
  if (petId !== undefined && cache.petId !== petId) {
    return false;
  }
  const ageMs = now - cache.capturedAt;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= SCREEN_CAPTURE_REUSE_MS;
}

/** 组装喂给多模态模型的数据 URI（前端只做拼接，不解析图像像素） */
export function toImageDataUri(imageBase64: string): string {
  return `data:image/png;base64,${imageBase64}`;
}
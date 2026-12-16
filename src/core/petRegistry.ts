import { PET_ASSET_BUNDLES } from "./pets";
import rawCatalog from "./petCatalog.json";
import type {
  HorizontalFacing,
  PetAssetConfig,
  PetCategory,
  PetDockPhase,
  PetDockSegments,
  PetForm,
  PetFormAssets,
  PetFormPhase,
  PetId,
  PetPixelDisplay,
  PetProfile,
  PetProactiveLines,
  PetRendererKind,
  PetState,
  PetThemeTokens,
} from "./types";

interface RawPetCatalogEntry {
  id: string;
  name: string;
  categoryId: string;
  tagline: string;
  tags: string[];
  walkNaturalFacing: string;
  renderer: string;
  theme: PetThemeTokens;
  defaultSystemPrompt: string;
  /** 该角色声明的专属功能（可缺省；缺省即没有专属功能） */
  features?: string[];
}

interface RawPetCatalog {
  catalogVersion: number;
  defaultPetId: string;
  categories: PetCategory[];
  pets: RawPetCatalogEntry[];
}

const catalog = rawCatalog as RawPetCatalog;

/** 编译进包的角色目录版本号（与后端运行期目录比对用） */
export const CATALOG_VERSION: number = catalog.catalogVersion;

/** 按 order 升序排列的宠物分类列表 */
export const PET_CATEGORIES: PetCategory[] = [...catalog.categories].sort(
  (a, b) => a.order - b.order
);

/** 按分类 ID 索引的分类元数据映射表 */
export const PET_CATEGORY_MAP: Record<string, PetCategory> = Object.fromEntries(
  PET_CATEGORIES.map((category) => [category.id, category])
);

const FALLBACK_CATEGORY: PetCategory = PET_CATEGORY_MAP.other ??
  PET_CATEGORIES[0] ?? {
    id: "other",
    name: "其他",
    description: "原创、联动与自定义扩展角色",
    order: 99,
  };

function normalizeFacing(value: string): HorizontalFacing {
  return value === "left" ? "left" : "right";
}

function normalizeRenderer(value: string): PetRendererKind {
  if (value === "spritesheet" || value === "live2d") {
    return value;
  }
  return "image";
}

/** 空的时间段台词集合，供未配置主动搭话的角色回退使用 */
const EMPTY_PROACTIVE_LINES: PetProactiveLines = {
  morning: [],
  day: [],
  night: [],
};

/** 合并目录元信息与角色贴图/台词包，构建完整档案列表 */
export const PET_LIST: PetProfile[] = catalog.pets.map((entry) => {
  const bundle = PET_ASSET_BUNDLES[entry.id];
  if (!bundle) {
    throw new Error(`未找到角色 "${entry.id}" 对应的贴图与台词资源包`);
  }

  const formAssets: PetFormAssets = bundle.formAssets ?? {};
  return {
    id: entry.id,
    name: entry.name,
    categoryId: entry.categoryId,
    tagline: entry.tagline,
    tags: [...entry.tags],
    walkNaturalFacing: normalizeFacing(entry.walkNaturalFacing),
    renderer: normalizeRenderer(entry.renderer),
    theme: { ...entry.theme },
    defaultSystemPrompt: entry.defaultSystemPrompt,
    assets: bundle.assets,
    dockSegments: bundle.dockSegments ?? {},
    formAssets,
    // 像素形态要求「两段过渡 + 待机 + 飞行」四样齐备，缺任何一项都视为不支持，
    // 避免出现「切过去却没有素材」的半残状态
    supportsPixelForm: Boolean(
      formAssets.toPixel && formAssets.toHuman && bundle.assets.pixelIdle && bundle.assets.pixelFly
    ),
    // 目录声明的专属功能原样带上，界面可见性由 petFeatures.ts 结合实现与素材判定
    featureIds: [...(entry.features ?? [])],
    lines: bundle.lines,
    proactiveLines: bundle.proactiveLines ?? EMPTY_PROACTIVE_LINES,
  };
});

/** 宠物档案注册表（按角色 ID 索引） */
export const PET_REGISTRY: Record<string, PetProfile> = Object.fromEntries(
  PET_LIST.map((profile) => [profile.id, profile])
);

if (PET_LIST.length === 0) {
  throw new Error("petCatalog.json 中未配置任何宠物角色");
}

if (!Object.prototype.hasOwnProperty.call(PET_REGISTRY, catalog.defaultPetId)) {
  throw new Error(
    `petCatalog.json 中的 defaultPetId "${catalog.defaultPetId}" 未在 pets 列表中注册`
  );
}

/** 默认宠物 ID（直接取自目录声明，不再使用角色字面量兜底） */
export const DEFAULT_PET_ID: PetId = catalog.defaultPetId;

/** 判断给定 ID 是否为目录中已注册的有效宠物 */
export function isValidPetId(petId: string): boolean {
  return Object.prototype.hasOwnProperty.call(PET_REGISTRY, petId);
}

/** 将任意输入的角色 ID 安全规范化为有效宠物 ID */
export function resolvePetId(petId: string | null | undefined): PetId {
  if (petId && isValidPetId(petId)) {
    return petId;
  }
  return DEFAULT_PET_ID;
}

/** 安全获取宠物档案，无效 ID 自动回退至默认角色 */
export function getPetProfile(petId: string): PetProfile {
  return PET_REGISTRY[resolvePetId(petId)];
}

/** 获取指定分类元数据，未知分类时回退至默认兜底分类 */
export function getPetCategory(categoryId: string): PetCategory {
  return PET_CATEGORY_MAP[categoryId] ?? FALLBACK_CATEGORY;
}

/** 按分类过滤宠物列表；未传或传入 "all" 时返回全部角色 */
export function getPetsByCategory(categoryId?: string): PetProfile[] {
  if (!categoryId || categoryId === "all") {
    return PET_LIST;
  }
  return PET_LIST.filter((pet) => pet.categoryId === categoryId);
}

/** 分类排序方向（按首字母正序或倒序） */
export type CategorySortOrder = "asc" | "desc";

const PINYIN_COLLATOR = new Intl.Collator("zh-Hans-CN-u-co-pinyin", {
  sensitivity: "base",
  numeric: true,
});

/** 汉字拼音首字母分段起始字符表（排除不作声母的 I/U/V） */
const PINYIN_INITIAL_BOUNDARIES: ReadonlyArray<readonly [string, string]> = [
  ["A", "吖"],
  ["B", "八"],
  ["C", "嚓"],
  ["D", "咑"],
  ["E", "妸"],
  ["F", "发"],
  ["G", "旮"],
  ["H", "哈"],
  ["J", "丌"],
  ["K", "咔"],
  ["L", "垃"],
  ["M", "呣"],
  ["N", "拏"],
  ["O", "喔"],
  ["P", "妑"],
  ["Q", "七"],
  ["R", "蚺"],
  ["S", "仨"],
  ["T", "他"],
  ["W", "屲"],
  ["X", "夕"],
  ["Y", "丫"],
  ["Z", "帀"],
];

/** 提取分类名称用于分组与排序的首字母（英文取首字母大写，中文按拼音首字母） */
export function getCategoryInitialLetter(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "";
  }
  const first = Array.from(trimmed)[0];
  if (!first) {
    return "";
  }
  if (/^[A-Za-z]$/.test(first)) {
    return first.toUpperCase();
  }
  if (/^[0-9]$/.test(first)) {
    return first;
  }
  if (/\p{Script=Han}/u.test(first)) {
    for (let index = PINYIN_INITIAL_BOUNDARIES.length - 1; index >= 0; index -= 1) {
      const [letter, boundaryChar] = PINYIN_INITIAL_BOUNDARIES[index];
      if (PINYIN_COLLATOR.compare(first, boundaryChar) >= 0) {
        return letter;
      }
    }
    return "A";
  }
  return first.toUpperCase();
}

/** 按分类名称首字母排序（支持正序 A–Z 与倒序 Z–A），不修改原数组 */
export function sortCategoriesByInitial(
  categories: readonly PetCategory[],
  order: CategorySortOrder = "asc"
): PetCategory[] {
  const direction = order === "desc" ? -1 : 1;
  return [...categories].sort((a, b) => {
    const aIsOther = a.id === "other";
    const bIsOther = b.id === "other";
    if (aIsOther !== bIsOther) {
      return aIsOther ? 1 : -1;
    }

    const initialA = getCategoryInitialLetter(a.name);
    const initialB = getCategoryInitialLetter(b.name);
    let cmp = initialA < initialB ? -1 : initialA > initialB ? 1 : 0;
    if (cmp === 0) {
      cmp = PINYIN_COLLATOR.compare(a.name, b.name);
    }
    if (cmp === 0) {
      cmp = a.order - b.order;
    }
    if (cmp === 0) {
      cmp = a.id.localeCompare(b.id);
    }
    return cmp * direction;
  });
}

/** 统计全部及各分类下的角色数量（用于角色库分类标签角标） */
export function getCategoryCounts(): Record<string, number> {
  const counts: Record<string, number> = {
    all: PET_LIST.length,
  };

  for (const category of PET_CATEGORIES) {
    counts[category.id] = 0;
  }

  for (const pet of PET_LIST) {
    counts[pet.categoryId] = (counts[pet.categoryId] ?? 0) + 1;
  }

  return counts;
}

/** 按关键词与可选分类模糊检索角色（匹配名称、简介、标签与所属分类名） */
export function searchPets(query: string, categoryId?: string): PetProfile[] {
  const scopedPets = getPetsByCategory(categoryId);
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return scopedPets;
  }

  return scopedPets.filter((pet) => {
    const categoryName = getPetCategory(pet.categoryId).name.toLowerCase();
    return (
      pet.name.toLowerCase().includes(normalizedQuery) ||
      pet.tagline.toLowerCase().includes(normalizedQuery) ||
      categoryName.includes(normalizedQuery) ||
      pet.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery))
    );
  });
}

/** 根据状态获取对应贴图，若某角色缺少特定状态则安全回退到 idle */
export function getPetAsset(profile: PetProfile, state: PetState): PetAssetConfig {
  return profile.assets[state] ?? profile.assets.idle;
}

/** 贴边停靠单次片段（出现 / 眨眼 / 消失）在素材未声明时长时的兜底时长（毫秒） */
const DEFAULT_DOCK_PHASE_MS: Record<PetDockPhase, number> = {
  appear: 1_200,
  stay: 0,
  blink: 600,
  vanish: 1_200,
};

/**
 * 判断角色是否登记了某个贴边停靠阶段
 *
 * 只有真正登记了该阶段素材的角色才会播放对应片段：其余角色（例如只放了一张
 * `dock.webp` 的胡桃 / 奥黛塔）保持「一进停靠就一直停靠」的旧行为，不会白白
 * 等一段没有画面的出现 / 消失时序。
 */
export function hasDockSegment(profile: PetProfile, phase: PetDockPhase): boolean {
  return Boolean(profile.dockSegments[phase]);
}

/**
 * 取得贴边停靠某个阶段该用的素材
 *
 * 回退顺序：当前阶段 → 常驻段 → `assets.dock` → `idle`。因此把停靠动作拆成
 * 四段只是「可选增强」，只登记了 `stay` 或只放了一张 `dock` 贴图的角色行为不变。
 */
export function getDockSegmentAsset(profile: PetProfile, phase: PetDockPhase): PetAssetConfig {
  const segments: PetDockSegments = profile.dockSegments;
  return segments[phase] ?? segments.stay ?? profile.assets.dock ?? profile.assets.idle;
}

/** 贴边停靠某阶段单次片段的时长（毫秒）；常驻段不参与计时，恒为 0 */
export function getDockPhaseDurationMs(profile: PetProfile, phase: PetDockPhase): number {
  if (phase === "stay") {
    return 0;
  }
  const declared = getDockSegmentAsset(profile, phase).durationMs;
  return Math.max(120, declared ?? DEFAULT_DOCK_PHASE_MS[phase]);
}

/** 渲染某状态该用的贴图：停靠状态按当前停靠阶段取分段素材，其余状态按状态取值 */
export function getPetRenderAsset(
  profile: PetProfile,
  state: PetState,
  dockPhase: PetDockPhase
): PetAssetConfig {
  return state === "dock" ? getDockSegmentAsset(profile, dockPhase) : getPetAsset(profile, state);
}

/**
 * 贴边停靠素材贴着的是画布哪一侧边缘
 *
 * 四段停靠素材共用同一张画布，因此取常驻段（缺省回退到 `assets.dock`）的声明即可；
 * 镜像只由「停在哪一侧屏幕边缘」决定，与漫步方向无关。
 */
export function getDockEdgeAnchor(profile: PetProfile): "left" | "right" | undefined {
  return profile.dockSegments.stay?.edgeAnchor ?? profile.assets.dock?.edgeAnchor;
}

/**
 * 形态切换过渡素材
 *
 * `phase === "none"` 或角色未登记该方向的过渡素材时返回 `null`，
 * 调用方据此判断「这次换形态根本没法播」，不会把状态卡在过渡中。
 */
export function getFormTransitionAsset(
  profile: PetProfile,
  phase: PetFormPhase
): PetAssetConfig | null {
  if (phase === "toPixel") {
    return profile.formAssets.toPixel ?? null;
  }
  if (phase === "toHuman") {
    return profile.formAssets.toHuman ?? null;
  }
  return null;
}

/**
 * 渲染层最终该用哪张素材
 *
 * 优先级：形态过渡片段 → 像素形态保底（拖拽等非像素专属状态统一使用 `pixelIdle`）→ 停靠当前阶段 → 状态贴图。
 * App 与 `PetSprite` 共用本函数，保证「mask 采样用的地址」与「实际渲染的地址」永远一致。
 */
export function resolveRenderAsset(
  profile: PetProfile,
  state: PetState,
  dockPhase: PetDockPhase,
  formPhase: PetFormPhase,
  form: PetForm = "human"
): PetAssetConfig {
  const transitionAsset = getFormTransitionAsset(profile, formPhase);
  if (transitionAsset) {
    return transitionAsset;
  }
  if (form === "pixel" && state !== "pixelIdle" && state !== "pixelFly") {
    return profile.assets.pixelIdle ?? profile.assets.idle;
  }
  return getPetRenderAsset(profile, state, dockPhase);
}

/**
 * 像素形态的显示标定参考（以像素待机素材为准）
 *
 * 待机素材的画布与角色尺寸同时也定义了「过渡片段结束时角色应该出现在哪里」，
 * 因此它天然就是飞行素材对齐的基准。
 */
export function getPixelDisplayReference(profile: PetProfile): PetPixelDisplay | null {
  return profile.assets.pixelIdle?.display ?? null;
}

/** 从指定状态台词列表中随机选取一条（可融合陪伴等级解锁的彩蛋台词） */
export function pickPetLine(
  profile: PetProfile,
  state: PetState,
  extraCandidates?: readonly string[]
): string {
  const baseCandidates = profile.lines[state];
  const primary =
    baseCandidates && baseCandidates.length > 0 ? baseCandidates : profile.lines.idle;
  const extras = extraCandidates?.filter((line) => line.trim().length > 0) ?? [];
  const merged = extras.length > 0 ? [...primary, ...extras] : primary;
  if (merged.length === 0) {
    return profile.name;
  }
  const index = Math.floor(Math.random() * merged.length);
  return merged[index];
}

/** 根据漫步位移方向与素材原生朝向，计算是否需要水平镜像翻转 */
export function shouldFlipForWalk(
  direction: number,
  naturalFacing: HorizontalFacing
): boolean {
  const movingLeft = direction < 0;
  return naturalFacing === "right" ? movingLeft : !movingLeft;
}

/**
 * 贴边停靠时的镜像判定
 *
 * 停靠素材是「贴着画布某一侧边缘」绘制的（例如爱弥斯的探头动画贴在画布左边）。
 * 因此是否镜像只取决于**停在哪一侧屏幕边缘**：停在素材绘制侧的边缘不镜像，
 * 停在另一侧则镜像，这样角色的裁剪边始终落在屏幕边缘上。
 * 素材未声明 `edgeAnchor`（文字占位等）时沿用调用方给的兜底判定。
 */
export function shouldFlipForDock(
  dockEdge: "left" | "right" | null,
  edgeAnchor: "left" | "right" | undefined,
  fallbackFlipped: boolean
): boolean {
  if (!dockEdge || !edgeAnchor) {
    return fallbackFlipped;
  }
  return dockEdge !== edgeAnchor;
}

/** 时间段划分：清晨问候 / 白天提醒 / 深夜劝睡 */
export type ProactivePeriod = "morning" | "day" | "night";

/** 按小时数判定主动搭话所属时间段 */
export function resolveProactivePeriod(hour: number): ProactivePeriod {
  if (hour >= 5 && hour < 11) {
    return "morning";
  }
  if (hour >= 23 || hour < 5) {
    return "night";
  }
  return "day";
}

/**
 * 按当前时间段挑选一条主动搭话台词
 * 角色未配置对应时间段台词时回退到 idle 台词，保证任何角色都能说话
 *
 * @param excludeText 上一轮已说过的台词，尽量避开以免短时间重复
 */
export function pickProactiveLine(
  profile: PetProfile,
  now: Date = new Date(),
  excludeText?: string | null,
  extraCandidates?: readonly string[]
): { period: ProactivePeriod; text: string } {
  const period = resolveProactivePeriod(now.getHours());
  const baseCandidates = profile.proactiveLines[period];
  const extras = extraCandidates?.filter((line) => line.trim().length > 0) ?? [];
  const candidates =
    baseCandidates.length > 0
      ? [...baseCandidates, ...extras]
      : [...profile.lines.idle, ...extras];
  if (candidates.length === 0) {
    return { period, text: pickPetLine(profile, "idle", extraCandidates) };
  }
  const pool =
    candidates.length > 1 && excludeText
      ? candidates.filter((line) => line !== excludeText)
      : candidates;
  const usable = pool.length > 0 ? pool : candidates;
  return { period, text: usable[Math.floor(Math.random() * usable.length)] };
}

import { PET_ASSET_BUNDLES } from "./pets";
import rawCatalog from "./petCatalog.json";
import type {
  HorizontalFacing,
  PetAssetConfig,
  PetCategory,
  PetId,
  PetProfile,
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
}

interface RawPetCatalog {
  catalogVersion: number;
  defaultPetId: string;
  categories: PetCategory[];
  pets: RawPetCatalogEntry[];
}

const catalog = rawCatalog as RawPetCatalog;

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

/** 合并目录元信息与角色贴图/台词包，构建完整档案列表 */
export const PET_LIST: PetProfile[] = catalog.pets.map((entry) => {
  const bundle = PET_ASSET_BUNDLES[entry.id];
  if (!bundle) {
    throw new Error(`未找到角色 "${entry.id}" 对应的贴图与台词资源包`);
  }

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
    lines: bundle.lines,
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

/** 从指定状态台词列表中随机选取一条 */
export function pickPetLine(profile: PetProfile, state: PetState): string {
  const candidates = profile.lines[state];
  if (!candidates || candidates.length === 0) {
    return profile.lines.idle[0] ?? profile.name;
  }
  const index = Math.floor(Math.random() * candidates.length);
  return candidates[index];
}

/** 根据漫步位移方向与素材原生朝向，计算是否需要水平镜像翻转 */
export function shouldFlipForWalk(
  direction: number,
  naturalFacing: HorizontalFacing
): boolean {
  const movingLeft = direction < 0;
  return naturalFacing === "right" ? movingLeft : !movingLeft;
}

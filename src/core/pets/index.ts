import type { PetAssetBundle } from "../types";
import { AEMEATH_ASSET_BUNDLE } from "./aemeath";
import { HIYUKI_ASSET_BUNDLE } from "./hiyuki";
import { HUTAO_ASSET_BUNDLE } from "./hutao";
import { ODETTE_ASSET_BUNDLE } from "./odette";

/** 内置宠物资源与台词包总索引（按角色 ID 映射） */
export const PET_ASSET_BUNDLES: Record<string, PetAssetBundle> = {
  hutao: HUTAO_ASSET_BUNDLE,
  odette: ODETTE_ASSET_BUNDLE,
  aemeath: AEMEATH_ASSET_BUNDLE,
  hiyuki: HIYUKI_ASSET_BUNDLE,
};

import hutaoAngry from "../assets/pets/hutao/angry.png";
import hutaoDrag from "../assets/pets/hutao/drag.png";
import hutaoHappy from "../assets/pets/hutao/happy.png";
import hutaoIdle from "../assets/pets/hutao/idle.png";
import hutaoSleep from "../assets/pets/hutao/sleep.png";
import hutaoWalk from "../assets/pets/hutao/walk.gif";

import odetteDrag from "../assets/pets/odette/drag.png";
import odetteHappy from "../assets/pets/odette/happy.png";
import odetteIdle from "../assets/pets/odette/idle.png";
import odetteWalk from "../assets/pets/odette/walk.gif";

import type {
  HorizontalFacing,
  PetAssetConfig,
  PetId,
  PetProfile,
  PetState,
} from "./types";

/** 首版内置宠物档案注册表 */
export const PET_REGISTRY: Record<PetId, PetProfile> = {
  hutao: {
    id: "hutao",
    name: "胡桃",
    walkNaturalFacing: "right",
    assets: {
      idle: { src: hutaoIdle, alt: "胡桃待机" },
      walk: { src: hutaoWalk, alt: "胡桃漫步" },
      drag: { src: hutaoDrag, alt: "胡桃被拎起" },
      happy: { src: hutaoHappy, alt: "胡桃开心" },
      sleep: { src: hutaoSleep, alt: "胡桃犯困" },
      angry: { src: hutaoAngry, alt: "胡桃生气" },
    },
    lines: {
      idle: ["太阳出来喽，今天也要精神满满！", "需要本堂主帮忙看看桌面吗？"],
      walk: ["在路上了在路上了，别催嘛～"],
      drag: ["哎呀呀，飞起来啦！", "轻点拎，帽子要掉啦！"],
      happy: ["哼哼，这下可热闹啦！", "好耶！今天也是顺顺利利的一天～", "往生堂特别好评！"],
      sleep: ["唔……有点迷糊了，先眯一小会儿……", "太阳晒得暖洋洋的，打个盹……"],
      angry: ["喂！再戳本堂主可要收双倍费用啦！", "不许一直戳来戳去！"],
    },
  },
  odette: {
    id: "odette",
    name: "奥黛塔",
    walkNaturalFacing: "right",
    assets: {
      idle: { src: odetteIdle, alt: "奥黛塔待机" },
      walk: { src: odetteWalk, alt: "奥黛塔漫步" },
      drag: { src: odetteDrag, alt: "奥黛塔被拎起" },
      happy: { src: odetteHappy, alt: "奥黛塔谢幕" },
    },
    lines: {
      idle: ["清淡饮食，保持优雅的日常作息。", "今天也要注意休息与饮水哦。"],
      walk: ["冰雪与星光都在安静地陪伴着你。"],
      drag: ["……请问这样挪动我有经过同意吗？", "请动作轻柔一些。"],
      happy: ["感谢你的关注，献上一场完美的谢幕。", "今天的心情也像晴空一样澄澈呢。"],
      sleep: ["夜深时分，记得让眼睛休息一下……"],
      angry: ["连续点击可不是优雅的礼仪哦。"],
    },
  },
};

/** 可供切换的宠物列表 */
export const PET_LIST: PetProfile[] = [PET_REGISTRY.hutao, PET_REGISTRY.odette];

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

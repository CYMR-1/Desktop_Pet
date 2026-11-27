import odetteDrag from "../../assets/pets/odette/drag.png";
import odetteHappy from "../../assets/pets/odette/happy.png";
import odetteIdle from "../../assets/pets/odette/idle.png";
import odetteWalk from "../../assets/pets/odette/walk.gif";
import type { PetAssetBundle } from "../types";

/** 奥黛塔贴图资源与台词包 */
export const ODETTE_ASSET_BUNDLE: PetAssetBundle = {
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
};

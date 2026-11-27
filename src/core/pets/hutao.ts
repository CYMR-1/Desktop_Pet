import hutaoAngry from "../../assets/pets/hutao/angry.png";
import hutaoDrag from "../../assets/pets/hutao/drag.png";
import hutaoHappy from "../../assets/pets/hutao/happy.png";
import hutaoIdle from "../../assets/pets/hutao/idle.png";
import hutaoSleep from "../../assets/pets/hutao/sleep.png";
import hutaoWalk from "../../assets/pets/hutao/walk.gif";
import type { PetAssetBundle } from "../types";

/** 胡桃贴图资源与台词包 */
export const HUTAO_ASSET_BUNDLE: PetAssetBundle = {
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
};

import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 爱弥斯贴图资源与台词包（外置资源路径按需加载） */
export const AEMEATH_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/aemeath/idle.png"), alt: "爱弥斯待机" },
    walk: { src: resolvePetAssetUrl("pets/aemeath/walk.gif"), alt: "爱弥斯漫步" },
    drag: { src: resolvePetAssetUrl("pets/aemeath/drag.png"), alt: "爱弥斯被拎起" },
    happy: { src: resolvePetAssetUrl("pets/aemeath/happy.png"), alt: "爱弥斯开心" },
    sleep: { src: resolvePetAssetUrl("pets/aemeath/sleep.png"), alt: "爱弥斯犯困" },
    angry: { src: resolvePetAssetUrl("pets/aemeath/angry.png"), alt: "爱弥斯生气" },
  },
  lines: {
    idle: [
      "幽灵来到你，身，边～",
      "长航的星辉，今天也在为你亮着哦！",
      "漂泊者，屏幕这边的信号随时都为你接通～",
    ],
    walk: [
      "顺着数据流去巡逻一圈，马上回来找你！",
      "飞行雪绒，桌面频道漫步巡航中～",
    ],
    drag: [
      "哇啊！电子幽灵也是会被拎起来的吗？！",
      "轻、轻一点啦，星辉天线要晃晕了～",
    ],
    happy: [
      "但愿我会让你感到骄傲，但愿我没有让你失望。",
      "哼哼♪ 想听飞行雪绒给你唱一首新歌吗？",
      "只要你回头看，我一直都在你的身边哦！",
    ],
    sleep: [
      "呼……星辉进入低功耗待机模式，晚安，漂泊者……",
      "稍微充一下电，睡醒就继续陪你聊天……",
    ],
    angry: [
      "喂！再一直戳屏幕，电子幽灵可要偷偷改掉你的壁纸了哦！",
      "不许欺负信号源！再点我要闹小脾气啦～",
    ],
  },
};

import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 胡桃贴图资源与台词包（外置资源路径按需加载，统一使用 WebP） */
export const HUTAO_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/hutao/idle.webp"), alt: "胡桃待机" },
    walk: { src: resolvePetAssetUrl("pets/hutao/walk.webp"), alt: "胡桃漫步" },
    drag: { src: resolvePetAssetUrl("pets/hutao/drag.webp"), alt: "胡桃被拎起" },
    happy: { src: resolvePetAssetUrl("pets/hutao/happy.webp"), alt: "胡桃开心" },
    sleep: { src: resolvePetAssetUrl("pets/hutao/sleep.webp"), alt: "胡桃犯困" },
    angry: { src: resolvePetAssetUrl("pets/hutao/angry.webp"), alt: "胡桃生气" },
    // 待机微动作占位图（文字占位：后续用同名文件覆盖即可，无需改代码）
    yawn: { src: resolvePetAssetUrl("pets/hutao/yawn.webp"), alt: "胡桃打哈欠（占位图）" },
    stretch: { src: resolvePetAssetUrl("pets/hutao/stretch.webp"), alt: "胡桃伸懒腰（占位图）",},
    look: { src: resolvePetAssetUrl("pets/hutao/look.webp"), alt: "胡桃张望（占位图）" },
    // 角色专属彩蛋表情：待机时按概率随机穿插（见 usePetStateMachine 的微动作池）
    cool: { src: resolvePetAssetUrl("pets/hutao/cool.webp"), alt: "胡桃戴墨镜得意" },
    surprised: { src: resolvePetAssetUrl("pets/hutao/surprised.webp"), alt: "胡桃惊讶" },
    // 摸头暂以开心表情作占位（后续可替换为专属 pat.webp，无需改代码）
    pat: { src: resolvePetAssetUrl("pets/hutao/happy.webp"), alt: "胡桃被摸头" },
    // 贴边停靠占位图（由用户提供的文字占位素材转换而来）
    dock: { src: resolvePetAssetUrl("pets/hutao/dock.webp"), alt: "胡桃贴边停靠" },
  },
  lines: {
    idle: ["太阳出来喽，今天也要精神满满！", "需要本堂主帮忙看看桌面吗？"],
    walk: ["在路上了在路上了，别催嘛～"],
    drag: ["哎呀呀，飞起来啦！", "轻点拎，帽子要掉啦！"],
    happy: ["哼哼，这下可热闹啦！", "好耶！今天也是顺顺利利的一天～", "往生堂特别好评！"],
    sleep: ["唔……有点迷糊了，先眯一小会儿……", "太阳晒得暖洋洋的，打个盹……"],
    angry: ["喂！再戳本堂主可要收双倍费用啦！", "不许一直戳来戳去！"],
    yawn: ["唔……哈欠——本堂主也是会困的好吗。", "啊……再打个哈欠，精神精神。"],
    stretch: ["伸个懒腰，筋骨都松快啦！", "活动活动，待会儿干活才有劲嘛。"],
    look: ["嗯？那边好像有什么有趣的东西。", "本堂主在认真观察你的桌面哦。"],
    cool: ["哼哼，这副墨镜配上本堂主，是不是很有品味？", "别看了，帅是当然的嘛。"],
    surprised: ["哇——！你什么时候冒出来的？！", "欸？！这也太突然了吧，本堂主都被吓到了！"],
    pat: ["诶嘿～摸头可以，收费就免了哦。", "唔……手法还不错嘛，继续保持！"],
    dock: ["靠着边歇会儿，本堂主也是有累的时候嘛。", "就趴这儿看看风景，挺好。"],
  },
  proactiveLines: {
    morning: [
      "早呀！太阳都晒到往生堂门口啦～",
      "清晨的空气最舒服，要不要一起伸个懒腰？",
      "晨练时间到！本堂主陪你出门转转？",
    ],
    day: [
      "已经坐了好一会儿啦，起来动动手脚吧？",
      "本堂主提醒你：喝水、远眺、活动肩膀！",
      "本堂主掐指一算：你已经坐了挺久啦！",
    ],
    night: [
      "都这么晚啦？再熬下去，本堂主可要给你记账了。",
      "夜里的生意交给本堂主，你先去睡吧～",
      "这个点还不睡？往生堂可不想太早见到你哦。",
    ],
  },
};
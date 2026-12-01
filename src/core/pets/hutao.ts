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
    idle: [
      "太阳出来我晒太阳～月亮出来我晒月亮咯～",
      "哟，找本堂主有什么贵干呀？",
      "不如……去往生堂喝杯茶？嘿嘿～",
    ],
    walk: [
      "一个客户，两个客户，三个客户……",
      "走喽走喽，本堂主四处转转，找点写诗的灵感！",
    ],
    drag: [
      "哇呀！帽子都要吹飞啦——轻点拎呀！",
      "哎呀呀，飞起来啦！这下真像火蝴蝶一样喽～",
    ],
    happy: [
      "变个戏法给你看，瞧好咯……火！芜湖～火蝴蝶，飞吧！",
      "嘿嘿，小巷派暗黑打油诗人，今天心情大好！",
      "啦啦啦啦～待会儿去吃水煮鱼配虾饺啦～",
    ],
    sleep: [
      "唔……太阳晒得暖洋洋的，本堂主先打个盹……",
      "大丘丘病了，二丘丘瞧……呼……剩下的醒了再念……",
    ],
    angry: [
      "喂！再一直戳本堂主，可要给你推销往生堂第二碑半价喽！",
      "哼！不许戳来戳去，当心本堂主给你写首打油诗传遍璃月港！",
    ],
    yawn: [
      "唔啊——哈欠……夜里出工太多，白天果然有点犯困。",
      "呼……连钟离那个老古董都没这么早起吧……",
    ],
    stretch: [
      "伸个懒腰，筋骨都松快啦！生老病死，天地万象，精神满满！",
      "活动活动，待会儿不管写诗还是谈业务才有劲嘛～",
    ],
    look: [
      "嗯？那边有什么好玩的，该不会又有新客户上门了吧？",
      "嘿嘿，本堂主随便瞅瞅，可不是在偷看你干活哦～",
    ],
    cool: [
      "哼哼，胡桃的胡是胡吃海喝的胡，帅起来连客卿都要甘拜下风！",
      "小巷派暗黑打油诗人闪亮登场——这副墨镜，是不是很有派头？",
    ],
    surprised: [
      "哇——！什么动静？！差点以为七七主动找上门来啦！",
      "哎呀！吓本堂主一跳，差点把刚想好的打油诗忘光了！",
    ],
    pat: [
      "诶嘿～轻点摸呀，帽子歪了本堂主可不依哦！",
      "唔……手法还挺顺手嘛，那就免你一次往生堂茶水费啦～",
    ],
    dock: [
      "就靠在这儿晒会儿太阳，顺便数数路过的蝴蝶。",
      "本堂主先贴着边歇会儿，有乐子记得喊我一声呀～",
    ],
  },
  proactiveLines: {
    morning: [
      "嗯～早起身体好，晚睡人会飘！早安呀～",
      "哟！太阳出来啦，要不要跟本堂主一起出门晒晒太阳？",
      "清晨的璃月港最热闹，快醒醒神，今天也去整点好玩的！",
    ],
    day: [
      "哟！忙了好久啦，吃了嘛？记得喝水，别光坐着不动呀～",
      "坐这么久筋骨都要僵啦，起来走两步，不然本堂主可要给你算一卦喽！",
      "休息一下嘛～工作哪有水煮鱼配虾饺香，活动活动肩膀吧！",
    ],
    night: [
      "嘿嘿嘿，月亮出来咯，咱也出来了——不过你该去睡啦！",
      "喔，都这么晚了还不睡？早起身体好，晚睡人会飘哦～",
      "困了就好好休息吧，夜里四处转转的事交给本堂主就好。",
    ],
  },
};
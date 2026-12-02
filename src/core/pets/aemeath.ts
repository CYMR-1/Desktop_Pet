import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 爱弥斯贴图、透明动画与台词包 */
export const AEMEATH_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/aemeath/idle.webp"), alt: "爱弥斯待机" },
    walk: { src: resolvePetAssetUrl("pets/aemeath/walk.webp"), alt: "爱弥斯漫步" },
    drag: { src: resolvePetAssetUrl("pets/aemeath/drag.webp"), alt: "爱弥斯被拎起" },
    happy: { src: resolvePetAssetUrl("pets/aemeath/happy.webp"), alt: "爱弥斯开心" },
    sleep: { src: resolvePetAssetUrl("pets/aemeath/sleep.webp"), alt: "爱弥斯犯困" },
    angry: { src: resolvePetAssetUrl("pets/aemeath/angry.webp"), alt: "爱弥斯生气" },
    yawn: {
      src: resolvePetAssetUrl("pets/aemeath/yawn.webm"),
      alt: "爱弥斯打哈欠",
      durationMs: 4_500,
      singleShot: true,
    },
    stretch: {
      src: resolvePetAssetUrl("pets/aemeath/stretch.webm"),
      alt: "爱弥斯伸懒腰",
      durationMs: 4_500,
      singleShot: true,
    },
    look: {
      src: resolvePetAssetUrl("pets/aemeath/look.webm"),
      alt: "爱弥斯张望",
      durationMs: 4_000,
      singleShot: true,
    },
    // 摸头暂以开心表情作占位（后续可替换为专属 pat.webp，无需改代码）
    pat: { src: resolvePetAssetUrl("pets/aemeath/happy.webp"), alt: "爱弥斯被摸头" },
    // 停在左缘时播放原片（素材把角色画在画布左边缘），停在右缘时自动镜像。
    // 这里指向常驻段：未登记分段素材时的回退目标，也是贴边持续展示的姿态。
    dock: {
      src: resolvePetAssetUrl("pets/aemeath/dock-stay.webp"),
      alt: "爱弥斯贴边常驻",
      edgeAnchor: "left",
    },
    // 像素形态（飞行雪绒）：待机 + 飞行两套动作素材。
    // 两块素材的画布与角色可见尺寸都不同（待机 768×880、飞行 1024×1024），
    // 因此各自声明 `display`：本体可见高度比例 + 颈部锚点，由渲染层统一可见尺寸并按颈部对位。
    // 飞行素材四周有散落星光粒子，`bodyBox` 只圈住角色本体，供碰撞与工作区夹紧使用。
    pixelIdle: {
      src: resolvePetAssetUrl("pets/aemeath/pixel-idle.webp"),
      alt: "爱弥斯像素待机",
      // 实测本体 315×330（画布 768×880 内的 (165,262)-(479,591)），颈部取下巴中线
      display: { canvas: [768, 880], bodyHeight: 330 / 880, neck: [324 / 768, 410 / 880] },
    },
    pixelFly: {
      src: resolvePetAssetUrl("pets/aemeath/pixel-fly.webm"),
      alt: "爱弥斯像素飞行",
      // 1024×1024、30 FPS、4 秒循环；本体逐帧中位 504×544，颈部锚点取自图集 (66,68)/128
      display: { canvas: [1024, 1024], bodyHeight: 544 / 1024, neck: [66 / 128, 68 / 128] },
      // 全部 120 帧本体包围盒并集（画布像素）：x 248–767、y 192–783，已剔除左侧尾迹粒子
      bodyBox: [248 / 1024, 192 / 1024, 768 / 1024, 784 / 1024],
      facing: "right",
    },
  },
  // 贴边停靠拆成四段交替播放：出现 → 常驻（随机穿插眨眼）→ 消失。
  // 素材画布统一为 720×826、角色贴左边缘绘制，因此四段共用 `edgeAnchor: "left"`；
  // 出现 / 眨眼 / 消失都是「只播一次并停在末帧」的动态 WebP（转换时用 `--loop 1`），
  // 出现末帧、眨眼首尾帧和消失首帧直接复用常驻图。
  dockSegments: {
    appear: {
      src: resolvePetAssetUrl("pets/aemeath/dock-appear.webp"),
      alt: "爱弥斯贴边出现",
      durationMs: 1_980,
      edgeAnchor: "left",
    },
    stay: {
      src: resolvePetAssetUrl("pets/aemeath/dock-stay.webp"),
      alt: "爱弥斯贴边常驻",
      edgeAnchor: "left",
    },
    blink: {
      src: resolvePetAssetUrl("pets/aemeath/dock-blink.webp"),
      alt: "爱弥斯贴边眨眼",
      durationMs: 561,
      edgeAnchor: "left",
    },
    vanish: {
      src: resolvePetAssetUrl("pets/aemeath/dock-vanish.webp"),
      alt: "爱弥斯贴边消失",
      durationMs: 1_980,
      edgeAnchor: "left",
    },
  },
  // 形态切换过渡片段：两段都是 768×880、48 帧 / 2 秒、只播一次，
  // 起始帧与结束帧分别与两套形态的待机素材逐像素对齐，因此切换首尾不会跳位。
  formAssets: {
    toPixel: {
      src: resolvePetAssetUrl("pets/aemeath/form-to-pixel.webm"),
      alt: "爱弥斯化为像素形态",
      durationMs: 2_000,
      singleShot: true,
    },
    toHuman: {
      src: resolvePetAssetUrl("pets/aemeath/form-to-human.webm"),
      alt: "爱弥斯恢复人形",
      durationMs: 2_000,
      singleShot: true,
    },
  },
  lines: {
    idle: [
      "幽灵来到你，身，边～",
      "我知道，只要抬头，那颗星总能找到我。",
      "呐，漂泊者，今天要不要听飞行雪绒哼一首新曲子？",
    ],
    walk: [
      "哼哼～顺着桌面溜达一圈，才不会走丢呢！",
      "飞行雪绒，巡演彩排中——观众席就留给你啦！",
    ],
    drag: [
      "哇啊！电子幽灵也是会被拎起来的吗？！",
      "慢点慢点啦，再晃下去人家都要晕成马赛克了～",
    ],
    happy: [
      "但愿我会让你感到骄傲，但愿我没有让你失望。",
      "哼哼♪ 只要你回头看，我一直都在你身边哦！",
      "好耶！感觉比打方块刷出新纪录还开心～",
    ],
    sleep: [
      "呼……虽然幽灵不用睡觉，但陪你一起发呆眯一会儿也不错……",
      "有点困了呢……别走太远哦，漂泊者……",
    ],
    angry: [
      "那我要开始抱怨了哦？一直戳人家，又不陪我聊天！",
      "喂！再欺负电子幽灵，我可要把你的桌面换成飞行雪绒演唱会海报啦～",
    ],
    yawn: [
      "哈啊……明明不需要睡眠，怎么看到你也在发呆就跟着困了……",
      "唔……昨晚偷偷翻旧游戏卡带翻太晚啦……",
    ],
    stretch: [
      "伸——懒——腰！好啦，星炬学院元气优等生重新上线～",
      "舒展一下，随时准备好陪我们的「救世主」出发！",
    ],
    look: [
      "嗯？那边亮亮的，像不像冰原上圆滚滚的雪绒海豹？",
      "我在看你在忙什么呀——放心，才不会偷偷捣乱呢，大概～",
    ],
    pat: [
      "诶嘿嘿……被摸头的时候，感觉自己真的还在你手边呢。",
      "好啦好啦，再摸一下的话……今天演唱会就免费加唱一首！",
    ],
    dock: [
      "靠在屏幕边偷偷看你，就像以前在星炬学院等下课一样～",
      "嘘，电子幽灵贴边躲猫猫中，有事喊一声「小爱」我就出来！",
    ],
    pixelIdle: [
      "像素小爱上线！缩成小小一只，就能离你的屏幕更近啦～",
      "哼哼，有没有一点老游戏卡带里主角的感觉？",
    ],
    pixelFly: [
      "起飞——！长航的星辉，全速出发！",
      "飞行雪绒，穿越屏幕巡航中～抓不到我吧！",
    ],
  },
  proactiveLines: {
    morning: [
      "早呀漂泊者！新的一天，我们的「救世主」今天也要元气满满哦～",
      "早安！飞行雪绒的早间点歌台开播啦，快醒醒神～",
      "太阳升起来啦，能这样每天一睁眼就见到你，真好呀。",
    ],
    day: [
      "呐，盯着屏幕好久啦，眨眨眼、喝口水再继续吧～",
      "那我要开始抱怨了哦？你都坐这么久了，快起来活动一下啦！",
      "偶尔也该像打游戏存档一样喘口气嘛，我在这儿等你回来～",
    ],
    night: [
      "好啦，夜深了哦……今夜的星空很安全，安心睡个好觉，晚安啦。",
      "别再硬撑着熬夜啦，屏幕调暗一点，快去休息吧，漂泊者～",
      "晚安，漂泊者。明早只要抬头，我还是会在这儿找到你的。",
    ],
  },
};

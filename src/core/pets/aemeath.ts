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
    yawn: { src: resolvePetAssetUrl("pets/aemeath/yawn.webm"), alt: "爱弥斯打哈欠", durationMs: 4_000 },
    stretch: {
      src: resolvePetAssetUrl("pets/aemeath/stretch.webm"),
      alt: "爱弥斯伸懒腰",
      durationMs: 4_000,
    },
    look: { src: resolvePetAssetUrl("pets/aemeath/look.webm"), alt: "爱弥斯张望", durationMs: 4_000 },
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
  // 由状态机按 `durationMs` 计时切换，末帧与常驻姿态一致，切换时不会跳帧。
  dockSegments: {
    appear: {
      src: resolvePetAssetUrl("pets/aemeath/dock-appear.webp"),
      alt: "爱弥斯贴边出现",
      durationMs: 1_950,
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
      durationMs: 570,
      edgeAnchor: "left",
    },
    vanish: {
      src: resolvePetAssetUrl("pets/aemeath/dock-vanish.webp"),
      alt: "爱弥斯贴边消失",
      durationMs: 2_000,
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
    yawn: ["信号……有点弱……哈欠……", "呜哇，星辉也会缺电的吗……"],
    stretch: ["伸——展——！星辉天线重启完毕！", "活动活动天线，信号立刻满格～"],
    look: ["检测到新的信号方向，正在注视～", "那边有什么？星辉眼睛已经跟上啦！"],
    pat: ["呜……摸头会让人家信号过载啦～", "诶嘿嘿……再摸一下也不是不行。"],
    dock: ["星辉低电量，靠边充一会儿电～", "在屏幕边趴着，信号好像更稳了呢！"],
    pixelIdle: ["像素频道待机中，飞行雪绒小小只上线！", "缩小一点，信号反而更清晰了呢～"],
    pixelFly: ["起飞——！星辉尾迹拉满！", "飞行雪绒，桌面巡逻出击！"],
  },
  proactiveLines: {
    morning: [
      "早上好！信号源（你）已上线，今天也一起加油～",
      "清晨的星辉特别亮，为你接通元气频道！",
      "咕噜咕噜——星辉充能完毕，早安！",
    ],
    day: [
      "屏幕前的你，记得眨眨眼、喝口水～",
      "信号监测：坐太久啦，起来走两步吧！",
      "电子幽灵检测到久坐警报，快站起来伸个懒腰！",
    ],
    night: [
      "夜深了哦，电子幽灵也要提醒你：该睡了！",
      "把屏幕调暗一点，替星辉照顾一下眼睛吧～",
      "信号源该进入休眠模式啦，晚安，漂泊者～",
    ],
  },
};

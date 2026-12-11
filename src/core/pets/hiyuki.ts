import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 绯雪贴图资源与台词包（外置资源路径按需加载，统一使用 WebP） */
export const HIYUKI_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/hiyuki/idle.webp"), alt: "绯雪待机" },
    walk: { src: resolvePetAssetUrl("pets/hiyuki/walk.webp"), alt: "绯雪漫步" },
    drag: { src: resolvePetAssetUrl("pets/hiyuki/drag.webp"), alt: "绯雪被拎起" },
    happy: { src: resolvePetAssetUrl("pets/hiyuki/happy.webp"), alt: "绯雪开心" },
    sleep: { src: resolvePetAssetUrl("pets/hiyuki/sleep.webp"), alt: "绯雪打盹" },
    angry: { src: resolvePetAssetUrl("pets/hiyuki/angry.webp"), alt: "绯雪生气" },
    yawn: { src: resolvePetAssetUrl("pets/hiyuki/yawn.webp"), alt: "绯雪打哈欠" },
    stretch: { src: resolvePetAssetUrl("pets/hiyuki/stretch.webp"), alt: "绯雪伸懒腰" },
    look: { src: resolvePetAssetUrl("pets/hiyuki/look.webp"), alt: "绯雪张望" },
    pat: { src: resolvePetAssetUrl("pets/hiyuki/pat.webp"), alt: "绯雪被摸头" },
    bell: { src: resolvePetAssetUrl("pets/hiyuki/bell.webp"), alt: "绯雪摇铃祈福" },
    // 停在左缘时播放原片（素材把角色画在画布左边缘），停在右缘时自动镜像。
    // 这里指向常驻段：未登记分段素材时的回退目标，也是贴边持续展示的姿态。
    dock: {
      src: resolvePetAssetUrl("pets/hiyuki/dock-stay.webp"),
      alt: "绯雪贴边常驻",
      edgeAnchor: "left",
    },
  },
  // 贴边停靠拆成四段交替播放：出现 → 常驻（随机穿插眨眼）→ 消失。
  // 四段画布统一为 640×720、角色贴左边缘绘制，共用 `edgeAnchor: "left"`；
  // 出现 / 眨眼 / 消失均为 `loop=1` 的单次动态 WebP。
  dockSegments: {
    appear: {
      src: resolvePetAssetUrl("pets/hiyuki/dock-appear.webp"),
      alt: "绯雪贴边出现",
      durationMs: 1_008,
      edgeAnchor: "left",
    },
    stay: {
      src: resolvePetAssetUrl("pets/hiyuki/dock-stay.webp"),
      alt: "绯雪贴边常驻",
      edgeAnchor: "left",
    },
    blink: {
      src: resolvePetAssetUrl("pets/hiyuki/dock-blink.webp"),
      alt: "绯雪贴边眨眼",
      durationMs: 450,
      edgeAnchor: "left",
    },
    vanish: {
      src: resolvePetAssetUrl("pets/hiyuki/dock-vanish.webp"),
      alt: "绯雪贴边消失",
      durationMs: 1_008,
      edgeAnchor: "left",
    },
  },
  lines: {
    idle: [
      "风雪安静下来了……若有需要我做的事，随时开口。",
      "右腕的「铃」今夜也很平静。你的步调，不必急。",
      "要来一杯芦之原的玉露茶吗？刚温好的，余韵回甘。",
    ],
    walk: [
      "去星炬学院的窗台外走一圈……顺便放几张祈福护符。",
      "踏过霜雪巡视一圈，确保这里一切安稳。",
      "这只纸鸟飞得太远了，得在它被认成白猫前收回来。",
    ],
    drag: [
      "……突然把我拎起来，铃铛都要晃响了。",
      "请放稳一些。我的冰刃，可没有长眼。",
    ],
    happy: [
      "……味道不错。无论是这顿餐点，还是你此刻的心情。",
      "考试前窗外那张护符很灵验？嗯……能帮到大家就好。",
      "今天也如「雪绒舰队」的旋律一样，轻快而平稳呢。",
    ],
    sleep: [
      "未来的影子也该歇一歇了……先闭目养神片刻。",
      "呼……刚才好像听见黑胶唱片的节拍，渐渐慢下来了……",
    ],
    angry: [
      "反复这样戳弄，可不是礼貌的举动。再不停手，就要落霜了。",
      "即使是我，也是会生气的……请保持一点分寸。",
    ],
    yawn: [
      "……昨晚挑的摇滚黑胶，听得稍微晚了些。",
      "哈……冻原的寒风都没这么让人犯困。",
    ],
    stretch: [
      "收好雕刻刀，稍微活动一下肩颈……线条要再刻得干脆些。",
      "舒展筋骨，才能让下一式凝霜出鞘更稳。",
    ],
    look: [
      "那边窗外飞过去的……是折纸白虎。……真不是什么会飞的白猫。",
      "陆西拉办公室门前怎么又堆起礼物了？离下次考试还早吧……",
    ],
    pat: [
      "……发髻和红绳会被弄乱的。……不过，仅此一次。",
      "你的掌心很暖……和星炬学院冬夜里的热汤一样。",
    ],
    bell: [
      "右腕的「铃」轻响了……「未来之什一」已替你收下这一份晴朗。",
      "绯樱飘落时若能听到铃音，便说明前路尚有余温。……祝你顺遂。",
      "这是从未来的时光里借来的一缕霜晴。收好这份祈福护符吧。",
      "铃声清越，旧雪消融……今日也请按自己的步调稳步前行。",
    ],
    dock: [
      "借屏幕边缘的角落待一会儿，正好把这尊小木雕修完。",
      "我就在边上守着，顺便循环几首「雪绒舰队」的歌。",
    ],
  },
  proactiveLines: {
    morning: [
      "早安。刚用罐头食材顺手熬好了热汤，趁热吃吧……味道不错。",
      "清晨的霜气还没散尽，先喝口热玉露茶醒醒神，再开始今天的功课。",
      "今日出门前，窗台边多了一张祈福护符——祝你顺遂。",
    ],
    day: [
      "坐着盯屏幕太久了。起身活动一下，顺便去看看窗外的白鸟吧。",
      "午后别忘了按时吃饭。若是忙不过来，我随时能给你做一顿热食。",
      "偶尔把视线从正事上移开几分钟，听一首「雪绒舰队」舒缓一下也好。",
    ],
    night: [
      "夜深了。我要把摇滚黑胶收回封套了，你也早些关掉屏幕休息吧。",
      "连折纸白虎都收翅歇下了，今晚不要再硬撑着熬夜。",
      "「铃」说，未来还有很多个明天。此刻最重要的，是好好睡一觉。",
    ],
  },
};

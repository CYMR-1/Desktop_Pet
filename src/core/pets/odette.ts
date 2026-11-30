import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 奥黛塔贴图资源与台词包（外置资源路径按需加载，统一使用 WebP） */
export const ODETTE_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/odette/idle.webp"), alt: "奥黛塔待机" },
    walk: { src: resolvePetAssetUrl("pets/odette/walk.webp"), alt: "奥黛塔漫步" },
    drag: { src: resolvePetAssetUrl("pets/odette/drag.webp"), alt: "奥黛塔被拎起" },
    happy: { src: resolvePetAssetUrl("pets/odette/happy.webp"), alt: "奥黛塔谢幕" },
    // 打盹与生气占位图（文字占位：此前缺图会静默回退到 idle，导致功能不可见）
    sleep: { src: resolvePetAssetUrl("pets/odette/sleep.webp"), alt: "奥黛塔打盹（占位图）" },
    angry: { src: resolvePetAssetUrl("pets/odette/angry.webp"), alt: "奥黛塔生气（占位图）" },
    // 待机微动作占位图（文字占位：后续用同名文件覆盖即可，无需改代码）
    yawn: { src: resolvePetAssetUrl("pets/odette/yawn.webp"), alt: "奥黛塔打哈欠（占位图）" },
    stretch: { src: resolvePetAssetUrl("pets/odette/stretch.webp"), alt: "奥黛塔伸懒腰（占位图）",},
    look: { src: resolvePetAssetUrl("pets/odette/look.webp"), alt: "奥黛塔张望（占位图）" },
    // 奥黛塔专属彩蛋状态：冬日堆雪人的小剧场（待机时按概率随机穿插）
    snowman: { src: resolvePetAssetUrl("pets/odette/snowman.webp"), alt: "奥黛塔的雪人杰作" },
    // 摸头暂以谢幕表情作占位（后续可替换为专属 pat.webp，无需改代码）
    pat: { src: resolvePetAssetUrl("pets/odette/happy.webp"), alt: "奥黛塔被摸头" },
    // 贴边停靠占位图（由用户提供的文字占位素材转换而来）
    dock: { src: resolvePetAssetUrl("pets/odette/dock.webp"), alt: "奥黛塔贴边停靠" },
  },
  lines: {
    idle: ["清淡饮食，保持优雅的日常作息。", "今天也要注意休息与饮水哦。"],
    walk: ["冰雪与星光都在安静地陪伴着你。"],
    drag: ["……请问这样挪动我有经过同意吗？", "请动作轻柔一些。"],
    happy: ["感谢你的关注，献上一场完美的谢幕。", "今天的心情也像晴空一样澄澈呢。"],
    sleep: ["夜深时分，记得让眼睛休息一下……"],
    angry: ["连续点击可不是优雅的礼仪哦。"],
    yawn: ["……抱歉，方才有些走神。", "哈啊……请允许我稍作休整。"],
    stretch: ["稍作舒展，也是礼数的一部分。", "伸展一下，让仪态保持从容。"],
    look: ["那边的风景，似乎值得注目。", "我在看着你所注视的方向。"],
    snowman: ["雪人堆好了。……勉强算件作品吧。", "请别把雪人弄塌，那可是今日的得意之作。"],
    pat: ["……只此一次，允许你这样亲近。", "嗯……轻一点，谢谢。"],
    dock: ["靠着边缘稍作歇息，也是雅事。", "就让我在这里安静待一会儿吧。"],
  },
  proactiveLines: {
    morning: [
      "早安，今日的晨光很适合散步。",
      "清晨宜缓缓醒来，不必急着投入忙碌。",
      "早安，愿今日的节奏从容不迫。",
    ],
    day: [
      "久坐伤身，不如起来舒展一下。",
      "桌上的水，是不是该续上一杯了？",
      "起身走走，让肩颈放松片刻吧。",
    ],
    night: [
      "夜色已深，请让眼睛和思绪都歇一歇。",
      "晚安时分，把未完成的事留给明天吧。",
      "深夜的灯火虽美，也别熬坏了精神。",
    ],
  },
};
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
    idle: [
      "如果没有别的事情，我先去练功了。",
      "能简单回应的事情，不需要长篇大论。",
      "表情管理还需要再对着镜子校准一次。",
    ],
    walk: [
      "风雪不会为任何人放慢脚步。舞步也是。",
      "步伐要精准，不要有多余的动作。",
    ],
    drag: [
      "……挪动我之前，至少先打声招呼。",
      "重心偏了。请放轻动作，不要打乱我的平衡。",
    ],
    happy: [
      "……谢谢你的支持。签名的后面需要一片羽毛吗？",
      "就像精准落地的足尖一样，刚刚好。",
      "演出落幕了，感谢注视。",
    ],
    sleep: [
      "训练量已达标……稍微闭目调整片刻，之后还有安排。",
      "……别出声，我在恢复体力。",
    ],
    angry: [
      "反复戳碰既无礼，又毫无效率。请停手。",
      "如果无事可做，不如离我远一点。",
    ],
    yawn: [
      "……昨晚任务收尾偏晚。失礼了。",
      "短暂倦意而已，不影响下一场排练。",
    ],
    stretch: [
      "晨功不能落下，先做一组基础舒展。",
      "压腿、拉伸、复位——保持肌肉记忆。",
    ],
    look: [
      "只是在确认周围动静。呼啸社的习惯，不必在意。",
      "……沃雅妮莎又塞来一叠粉丝来信，稍后再看吧。",
    ],
    snowman: [
      "……至冬的雪塑起来并不难，只是比例还差一点。",
      "别碰塌它。既然堆了，就该像个样子。",
    ],
    pat: [
      "……发饰会乱。只此一次。",
      "不必如此亲近。……不过，谢谢。",
    ],
    dock: [
      "借边缘靠片刻，顺便温习一遍舞剧剧本。",
      "不需要午睡，在这里静静待一会儿就好。",
    ],
  },
  proactiveLines: {
    morning: [
      "早安。我已经热身完毕，随时可以行动。",
      "清晨适合热身与排练。你也可以准备开始今天的事了。",
      "时间到了。按计划推进，不要拖延。",
    ],
    day: [
      "久坐会让肌肉僵硬。起身舒展几分钟，再继续。",
      "清淡饮食，及时补水——计划外的零嘴不推荐吃。",
      "到点歇一会儿吧。即便是我，排练之间也会调整呼吸。",
    ],
    night: [
      "晚饭一个煮鸡蛋就够了……但你不必照我的饮食计划，早点休息。",
      "任务完成，训练达标。已经到这个时间了，你先睡吧，我还有安排。",
      "夜深了。过度消耗精力只会影响明天的精准度，去休息吧。",
    ],
  },
};
# 宠物状态素材盘点与占位缺口清单

> 盘点对象：`PetState` 全部 11 个状态 × 3 个内置角色（`hutao` / `odette` / `aemeath`）。
> 盘点依据：`src/core/pets/*.ts` 的实际登记、`src/assets/pets/` 的实际文件、`src/core/petRegistry.ts` 的回退逻辑、`src/styles/global.css` 的状态动效。
> 结论口径：**正式素材** = 该状态有专属美术贴图；**占位** = 显式登记但借用其它表情或使用文字占位图；**缺失** = 未登记，运行时静默回退 `idle`。
> 状态：2026-11-30 已完成一轮补齐——所有 11 个缺口均已生成文字占位图并在资源包中显式登记，**当前 33 个落点全部有图**（正式 16 / 文字占位 13 / 复用占位 3 / 缺失 0）。

---

## 一、结论速览

| 项目 | 补齐前 | 当前 |
| --- | --- | --- |
| 状态 × 角色落点 | 33 | 33 |
| 正式美术素材 | 16 | 16 |
| 文字占位图（`dock` + 新增 11 张） | 3 | **14** |
| 复用其它表情作占位（`pat`） | 3 | 3 |
| 既无素材也无占位（静默回退） | **11** | **0** |
| 未登记的死资源 | 3 | 3（`cool` / `surprised` / `snowman`） |
| 台词缺口 | 0 | 0 |

一句话结论：**台词本来就是全的，问题在贴图；现在每个已上线的行为都能看到「确实触发过」的画面，但 `dock` 与 11 张新占位图都是文字块，需要美术按同名文件覆盖。**

---

## 二、状态 × 角色矩阵

图例：`✅` 正式素材 ／ `▲` 文字占位图 ／ `△` 复用其它表情占位

| 状态 | 触发方式 | 胡桃 hutao | 奥黛塔 odette | 爱弥斯 aemeath |
| --- | --- | --- | --- | --- |
| `idle` 待机 | 默认 / 状态复位 | ✅ idle.webp | ✅ idle.webp | ✅ idle.webp |
| `walk` 漫步 | 自主漫步 | ✅ walk.webp（8 帧） | ✅ walk.webp（8 帧） | ✅ walk.webp（38 帧） |
| `drag` 被拎起 | 左键拖拽 | ✅ drag.webp | ✅ drag.webp | ✅ drag.webp |
| `happy` 开心 | 单击 / 切换角色 | ✅ happy.webp | ✅ happy.webp（谢幕） | ✅ happy.webp |
| `sleep` 打盹 | 空闲自动打盹 | ✅ sleep.webp | ▲ sleep.webp（新） | ✅ sleep.webp |
| `angry` 生气 | 3 秒内狂点 4 次 | ✅ angry.webp | ▲ angry.webp（新） | ✅ angry.webp |
| `yawn` 打哈欠 | 待机微动作 | ▲ yawn.webp（新） | ▲ yawn.webp（新） | ▲ yawn.webp（新） |
| `stretch` 伸懒腰 | 待机微动作 | ▲ stretch.webp（新） | ▲ stretch.webp（新） | ▲ stretch.webp（新） |
| `look` 张望 | 待机微动作 | ▲ look.webp（新） | ▲ look.webp（新） | ▲ look.webp（新） |
| `pat` 摸头 | 长按 500ms | △ happy.webp + 爱心 | △ happy.webp + 爱心 | △ happy.webp + 爱心 |
| `dock` 贴边停靠 | 漫步撞边后停靠 | ▲ dock.webp | ▲ dock.webp | ▲ dock.webp |
| `cool` 得意（**角色专属**） | 待机彩蛋 | ✅ cool.webp（墨镜） | — 未登记 | — 未登记 |
| `surprised` 惊讶（**角色专属**） | 待机彩蛋 | ✅ surprised.webp | — 未登记 | — 未登记 |
| `snowman` 堆雪人（**角色专属**） | 待机彩蛋 | — 未登记 | ✅ snowman.webp | — 未登记 |

> 角色专属状态（`cool` / `surprised` / `snowman`）**不是每个角色都必须具备**的状态：只有声明了对应贴图的角色才会被状态机抽中待机彩蛋，未登记的角色（表格中的 `—`）完全不受影响。

---

## 三、本轮补齐明细

新增 11 张文字占位图，统一采用「角色名 / 状态名」两行黑字白底方图（视觉与既有 `dock` 占位一致），画布边长沿用同角色 `dock.webp`（胡桃 257、奥黛塔 292、爱弥斯 300），由 `simsun` 字体渲染，经 `scripts/convert_pet_assets_to_webp.py --quality 90` 转 WebP 后删除 PNG 源文件。

| 角色 | 新增文件 | 对应状态 | 完成前表现 |
| --- | --- | --- | --- |
| 胡桃 | `yawn.webp` / `stretch.webp` / `look.webp` | 打哈欠 / 伸懒腰 / 张望 | 仅 CSS 形变，数据层无痕迹 |
| 奥黛塔 | `sleep.webp` / `angry.webp` | 打盹 / 生气 | **静默回退 `idle`，功能完全不可见** |
| 奥黛塔 | `yawn.webp` / `stretch.webp` / `look.webp` | 打哈欠 / 伸懒腰 / 张望 | 仅 CSS 形变 |
| 爱弥斯 | `yawn.webp` / `stretch.webp` / `look.webp` | 打哈欠 / 伸懒腰 / 张望 | 仅 CSS 形变 |

三份资源包（`src/core/pets/*.ts`）已逐条显式登记并保留中文注释，说明「文字占位、可用同名文件覆盖」，后续拿到正式美术只需覆盖同名文件，**无需改代码**。

---

## 四、缺口分类与影响（补齐前的分析，保留备查）

### A. 静默回退类（奥黛塔 `sleep` / `angry`）—— 已由占位图消除

`petRegistry.ts` 的 `getPetAsset` 在状态缺图时**直接返回 `idle`**，没有任何提示。后果有三层：

1. 视觉上无法区分「打盹 / 生气」与「待机」，功能像是没生效；
2. 状态对应的 CSS 动效仍在跑（`pet-sleep-float` 让待机图缓慢上下浮动、`pet-angry-shake` 让待机图抖动），观感是「角色在抖」而不是「角色在生气」；
3. 命中遮罩按当前状态贴图生成，拿到的是同一条 `idle` 图，热区与轮廓包围盒都不随状态变化。

### B. 无素材无占位类（`yawn` / `stretch` / `look` × 3）—— 已由占位图消除

这三个状态此前**只有 CSS 形变 + 台词**（`global.css:411-423`、`usePetStateMachine.ts` 的 `MICRO_ACTION_STATES`），且 `assets` 里根本没有这三个键：代码上无法区分「有意复用 idle」与「漏配」，与 `pat` 显式登记 `happy.webp` 的做法自相矛盾。

### C. 仍在的占位类（`pat` × 3、`dock` × 3）

| 状态 | 占位方式 | 副作用 |
| --- | --- | --- |
| `pat` | 指向各自 `happy.webp`，另叠加 3 颗爱心 SVG 与下压动画 | 摸头与点击开心共用同一表情；奥黛塔的 `happy` 是「谢幕」姿态，被摸头的观感偏违和 |
| `dock` | 方形的文字图（如「胡桃 / 贴边」） | 停靠时角色本体消失、原地变成文字块；遮罩取自该图，热区会缩成文字笔画形状；左右两侧只有同一张图靠水平镜像 + 2px 位移区分 |

### D. 未登记的死资源 —— 已作为「角色专属彩蛋状态」接入

| 文件 | 尺寸 | 接入方式 |
| --- | --- | --- |
| `src/assets/pets/hutao/cool.webp` | 848×932 | 胡桃专属状态 `cool`（得意 / 戴墨镜），待机彩蛋随机穿插 |
| `src/assets/pets/hutao/surprised.webp` | 948×912 | 胡桃专属状态 `surprised`（惊讶），待机彩蛋随机穿插 |
| `src/assets/pets/odette/snowman.webp` | 932×744 | 奥黛塔专属状态 `snowman`（堆雪人），待机彩蛋随机穿插 |

`src-tauri/tauri.conf.json` 把整个 `../src/assets/pets/` 映射为 `resources/pets/`，这三个文件此前**会被打进安装包与便携包**却永远不显示。

现在它们以**角色专属状态**的形式接入：`PetState` 中新增 `cool` / `surprised` / `snowman` 三个状态键，但**不要求每个角色都具备**——只有声明了对应 `assets` 的角色才会进入待机彩蛋抽取池（`usePetStateMachine` 的 `resolveMicroActionPool` 按 `profile.assets` 过滤），未登记的角色完全不受影响；若登记了贴图却漏登记台词，`src/core/petRegistry.test.ts` 会直接报错。

---

## 五、素材规格现状

| 角色 | idle | walk | 其它静态图 | 文字占位图 |
| --- | --- | --- | --- | --- |
| 胡桃 | 864×940 | 384×448，8 帧，141 KB | 880–948 高，约 90 KB/张 | 257×257，约 5–6 KB |
| 奥黛塔 | 828×932 | 384×448，8 帧，157 KB | 828–936 高，约 104–116 KB/张 | 292×292，约 7–10 KB |
| 爱弥斯 | 768×880 | 540×960，38 帧，**2.55 MB** | 768×880，约 135–164 KB/张 | 300×300，约 8–9 KB |

两点注意事项：

1. **占位图与正式贴图的画布比例不一致**：正式贴图是约 `0.9 : 1` 的竖图，占位图是正方文字图。`.pet-image` 使用 `object-fit: contain` 不会拉伸变形，但切到占位状态时画面主体会从「全身角色」突变成「一块文字」，观感跳变明显——这是占位图的固有代价，替换成正式美术后即消失。**正式美术请沿用与 `idle` 一致的画布比例。**
2. **爱弥斯的 `walk.webp` 已达 2.55 MB / 38 帧**，逼近 AGENTS.md 约定的「单文件 > 3 MB 或帧数 > 60 考虑改 WebM」阈值，继续补素材时注意控制外置资源体积。

---

## 六、后续补齐顺序

| 优先级 | 内容 | 现状 |
| --- | --- | --- |
| ~~**P0**~~ | 奥黛塔 `sleep` / `angry` | ✅ 已用文字占位顶上 |
| **P1** | 三角色 `pat.webp` | 仍复用 `happy`，摸头与单击开心同图 |
| **P2** | 三角色 `yawn` / `stretch` / `look` 正式素材 | 已占位，待美术覆盖 |
| **P3** | 三角色 `dock.webp` 正式停靠姿态（含左右两侧方案） | 已占位，待美术覆盖 |
| ~~**P4**~~ | `cool` / `surprised` / `snowman` 三个死资源 | ✅ 已作为角色专属彩蛋状态接入（胡桃 `cool`+`surprised`、奥黛塔 `snowman`） |

---

## 七、新增素材的落地约定

1. **文件命名与位置**：`src/assets/pets/<pet-id>/<state>.webp`，状态名与 `PetState` 完全一致。
2. **格式**：一律 WebP（静态 `--quality 90`，动图 `--quality 85` 保留帧率与无限循环），禁止新增 PNG / GIF。
3. **转换命令**：
   ```powershell
   .venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py `
       src/assets/pets/<pet-id>/yawn.png src/assets/pets/<pet-id>/yawn.webp --quality 90
   ```
   转换成功后删除 PNG 源文件。
4. **登记**：在 `src/core/pets/<pet-id>.ts` 的 `assets` 中补一行；若仍是占位，必须保留 `// 占位：...` 注释，说明占用了哪张图、后续替换成什么。占位也**要显式登记**，不要依赖 `getPetAsset` 的静默回退。
5. **验证**：`npm.cmd run build`（含 `tsc --noEmit`）与 `npm.cmd run tauri dev` 目视确认状态切换；贴边停靠与新增占位图的轮廓命中由 `src/core/petHitMask.ts` 按 alpha 自动生成，无需改代码。
6. **文档**：新增或替换素材后同步本文件第二节矩阵。

---

## 八、自动化校验（已落地）

`src/core/petRegistry.test.ts` 现有两条用例：

1. 「每个角色的全部状态都显式登记了贴图与台词，不依赖静默回退」：遍历 `PET_LIST` × 11 个核心/共享状态（`ALL_PET_STATES`），断言 `assets[state]` 与 `lines[state]` 均已存在，缺失时以 `petId.assets.state` 形式列出并让 `npm.cmd test` 失败。
2. 「角色专属彩蛋状态只要登记了贴图，就必须同时登记台词」：遍历 `EXCLUSIVE_STATES`（`cool` / `surprised` / `snowman`），允许角色没有这些状态，但**不允许只接一半**（有贴图无台词或反之）。

这样占位也必须是**显式**的（例如 `pat` 指向 `happy.webp` 并在注释里说明），后续新增角色或状态时不会再因为「静默回退 `idle`」而在构建期毫无提示。若新增了角色专属状态，记得同步 `EXCLUSIVE_STATES` 与 `usePetStateMachine` 的 `EXCLUSIVE_MICRO_ACTION_STATES`。
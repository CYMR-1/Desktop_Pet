# 宠物状态素材盘点与占位缺口清单

> 盘点对象：`PetState` 全部 11 个状态 × 3 个内置角色（`hutao` / `odette` / `aemeath`）。
> 盘点依据：`src/core/pets/*.ts` 的实际登记、`src/assets/pets/` 的实际文件、`src/core/petRegistry.ts` 的回退逻辑、`src/styles/global.css` 的状态动效。
> 结论口径：**正式素材** = 该状态有专属贴图；**占位** = 状态显式登记但借用其它表情或使用文字占位图；**缺失** = 未登记，运行时静默回退。

---

## 一、结论速览

| 项目 | 数量 | 说明 |
| --- | --- | --- |
| 状态 × 角色落点 | 33 | 11 个 `PetState` × 3 个角色 |
| 正式美术素材 | 16 | 含 3 个步行动图（`.webp` 多帧） |
| 复用其它表情作占位 | 3 | `pat` 全部指向各自的 `happy.webp` |
| 文字占位图 | 3 | `dock` 全部为「角色名 + 贴边」文字图 |
| 既无素材也无占位 | **11** | 奥黛塔 `sleep` / `angry` + 三角色 `yawn` / `stretch` / `look` |
| 未登记的死资源 | 3 | 随安装包外置分发但代码从不引用 |
| 台词缺口 | 0 | 三角色 `lines` 均已覆盖 11 个状态 |

一句话结论：**台词是全的，贴图不全；缺口集中在「奥黛塔的睡眠/生气」和「三个待机微动作」；`pat` 与 `dock` 目前都是占位而非正式素材。**

---

## 二、状态 × 角色矩阵

图例：`✅` 正式素材 ／ `△` 占位（借用其它图） ／ `✗` 未登记（静默回退 `idle`）

| 状态 | 触发方式 | 胡桃 hutao | 奥黛塔 odette | 爱弥斯 aemeath |
| --- | --- | --- | --- | --- |
| `idle` 待机 | 默认 / 状态复位 | ✅ idle.webp | ✅ idle.webp | ✅ idle.webp |
| `walk` 漫步 | 自主漫步 | ✅ walk.webp（8 帧） | ✅ walk.webp（8 帧） | ✅ walk.webp（38 帧） |
| `drag` 被拎起 | 左键拖拽 | ✅ drag.webp | ✅ drag.webp | ✅ drag.webp |
| `happy` 开心 | 单击 / 切换角色 | ✅ happy.webp | ✅ happy.webp（谢幕） | ✅ happy.webp |
| `sleep` 打盹 | 空闲自动打盹 | ✅ sleep.webp | ✗ **缺失** | ✅ sleep.webp |
| `angry` 生气 | 3 秒内狂点 4 次 | ✅ angry.webp | ✗ **缺失** | ✅ angry.webp |
| `yawn` 打哈欠 | 待机微动作 | ✗ **缺失** | ✗ **缺失** | ✗ **缺失** |
| `stretch` 伸懒腰 | 待机微动作 | ✗ **缺失** | ✗ **缺失** | ✗ **缺失** |
| `look` 张望 | 待机微动作 | ✗ **缺失** | ✗ **缺失** | ✗ **缺失** |
| `pat` 摸头 | 长按 500ms | △ happy.webp + 爱心 | △ happy.webp + 爱心 | △ happy.webp + 爱心 |
| `dock` 贴边停靠 | 漫步撞边后停靠 | △ 文字占位图 | △ 文字占位图 | △ 文字占位图 |

---

## 三、逐角色缺口清单

### 1. 胡桃 `hutao`

已有：`idle` / `walk` / `drag` / `happy` / `sleep` / `angry` 六态正式素材，另有 `dock` 文字占位与 `pat` 复用 `happy`。

| 需补素材 | 建议文件 | 现状 |
| --- | --- | --- |
| 打哈欠 | `src/assets/pets/hutao/yawn.webp` | 无素材、无占位，仅 `.pet-state-yawn` 的 CSS 形变 |
| 伸懒腰 | `src/assets/pets/hutao/stretch.webp` | 同上 |
| 张望 | `src/assets/pets/hutao/look.webp` | 同上 |
| 摸头 | `src/assets/pets/hutao/pat.webp` | 现复用 `happy.webp`（代码注释已标注「后续可替换」） |
| 贴边停靠 | 覆盖 `src/assets/pets/hutao/dock.webp` | 现为文字占位图，同名覆盖即可 |

### 2. 奥黛塔 `odette`（缺口最多）

已有：`idle` / `walk` / `drag` / `happy` 四态正式素材。

| 需补素材 | 建议文件 | 现状 |
| --- | --- | --- |
| 打盹 | `src/assets/pets/odette/sleep.webp` | **无素材、无占位** → `getPetAsset` 回退 `idle`，打盹功能视觉上完全不可见 |
| 生气 | `src/assets/pets/odette/angry.webp` | **无素材、无占位** → 狂点生气功能视觉上退回待机 |
| 打哈欠 / 伸懒腰 / 张望 | `yawn.webp` / `stretch.webp` / `look.webp` | 无素材、无占位 |
| 摸头 | `pat.webp` | 现复用 `happy.webp`（谢幕表情） |
| 贴边停靠 | 覆盖 `dock.webp` | 文字占位图 |

> 影响：奥黛塔是三角色里唯一「睡眠 / 生气」两个已上线功能完全没有视觉表现的，用户只会看到角色原地待机，容易误判为功能失效。

### 3. 爱弥斯 `aemeath`

已有：`idle` / `walk` / `drag` / `happy` / `sleep` / `angry` 六态正式素材（状态覆盖与胡桃一致）。

| 需补素材 | 建议文件 | 现状 |
| --- | --- | --- |
| 打哈欠 / 伸懒腰 / 张望 | `yawn.webp` / `stretch.webp` / `look.webp` | 无素材、无占位 |
| 摸头 | `pat.webp` | 现复用 `happy.webp` |
| 贴边停靠 | 覆盖 `dock.webp` | 文字占位图 |

---

## 四、缺口分类与影响

### A. 静默回退类（奥黛塔 `sleep` / `angry`）

`petRegistry.ts` 的 `getPetAsset` 在状态缺图时**直接返回 `idle`**，没有任何提示。后果有三层：

1. 视觉上无法区分「打盹 / 生气」与「待机」，功能像是没生效；
2. 状态对应的 CSS 动效仍在跑（`pet-sleep-float` 让待机图缓慢上下浮动、`pet-angry-shake` 让待机图抖动），观感是「角色在抖」而不是「角色在生气」；
3. 命中遮罩按当前状态贴图生成，因为拿到的是同一条 `idle` 图，热区不会出问题，但**轮廓包围盒也随之不变**，贴边停靠后与 `idle` 完全同形。

### B. 无素材无占位类（`yawn` / `stretch` / `look` × 3）

这三个状态目前**只有 CSS 形变 + 台词**（`global.css:411-423`，`usePetStateMachine.ts` 的 `MICRO_ACTION_STATES`），属于有意设计的「复用 idle 叠加形变」，但：

- 代码里没有任何「占位」登记，`assets` 中根本没有这三个键，后续要接素材只能改代码；
- 与 `pat`（显式登记 `happy.webp` 作为占位）的处理方式不一致，维护者无法从数据层看出「这是占位还是遗漏」。

### C. 占位替代类（`pat` × 3、`dock` × 3）

| 状态 | 占位方式 | 副作用 |
| --- | --- | --- |
| `pat` | 指向各自 `happy.webp`，另叠加 3 颗爱心 SVG 与下压动画 | 摸头与点击开心共用同一表情，只有爱心能区分；奥黛塔的 `happy` 是「谢幕」姿态，被摸头的观感偏违和 |
| `dock` | `dock.webp` 为 257–300px 方形的**文字图**（如「胡桃贴边」） | 停靠时角色本体消失、原地变成一张文字块；因为遮罩取自这张图，热区会缩成文字笔画形状；左右两侧只有同一张图靠水平镜像 + 2px 位移区分 |

其中 `dock` 的占位是**已经上线**的状态（CHANGELOG `[Unreleased]` 有记录），属于「功能已发、美术未到」的典型。

### D. 未登记的死资源

| 文件 | 尺寸 | 情况 |
| --- | --- | --- |
| `src/assets/pets/hutao/cool.webp` | 848×932 | 从未被任何资源包引用 |
| `src/assets/pets/hutao/surprised.webp` | 948×912 | 同上 |
| `src/assets/pets/odette/snowman.webp` | 932×744 | 同上 |

`src-tauri/tauri.conf.json` 把整个 `../src/assets/pets/` 映射为 `resources/pets/`，所以这三个文件**会被打进安装包与便携包**却永远不显示，纯属体积浪费。它们可以作为「官方表情」的候选素材（`cool` ≈ 得意 / `surprised` ≈ 惊讶 / `snowman` ≈ 玩雪），但当前状态机没有对应状态，直接改名接入会破坏语义。

---

## 五、素材规格现状

| 角色 | idle | walk | 其它静态图 | dock 占位 |
| --- | --- | --- | --- | --- |
| 胡桃 | 864×940 | 384×448，8 帧，141 KB | 880–948 高，约 90 KB/张 | **257×257**，5 KB |
| 奥黛塔 | 828×932 | 384×448，8 帧，157 KB | 828–936 高，约 104–116 KB/张 | **292×292**，8 KB |
| 爱弥斯 | 768×880 | 540×960，38 帧，**2.55 MB** | 768×880，约 135–164 KB/张 | **300×300**，8 KB |

需要注意的两点：

1. **占位图与正式贴图的画布比例不一致**：正式贴图是约 `0.9 : 1` 的竖图（角色全身），`dock` 占位是正方的文字图。`.pet-image` 使用 `object-fit: contain`，不会拉伸变形，但切到 `dock` 时画面主体会从「全身角色」突变成「一块文字」，观感跳变明显。新增任何占位图都建议沿用与 `idle` 相同的画布比例。
2. **爱弥斯的 `walk.webp` 已达 2.55 MB / 38 帧**，逼近 AGENTS.md 约定的「单文件 > 3 MB 或帧数 > 60 考虑改 WebM」阈值，补齐其余状态素材时注意别让外置资源继续膨胀。

---

## 六、建议补齐顺序

| 优先级 | 内容 | 理由 |
| --- | --- | --- |
| **P0** | 奥黛塔 `sleep.webp`、`angry.webp` | 已上线功能无任何视觉表现，属于功能可用性缺口 |
| **P1** | 三角色 `pat.webp` | 摸头是高频互动，现与单击开心完全同图 |
| **P2** | 三角色 `yawn` / `stretch` / `look` | 待机微动作目前只有形变，补齐后「打哈欠」才名副其实 |
| **P3** | 三角色 `dock.webp` 正式姿态（含左右两侧或左右镜像方案） | 现为文字占位，且左右共用一张图 |
| **P4** | 清理 `cool` / `surprised` / `snowman` 三个死资源，或为其规划新状态 | 减少无效打包体积 |

若暂时没有美术产能，**P0 / P1 可以先用文字占位图顶上**（沿用 `dock.webp` 的做法），代价是停靠/打盹时角色被文字块替代；至少能让「功能确实触发过」变得可验证。

---

## 七、新增素材的落地约定

1. **文件命名与位置**：`src/assets/pets/<pet-id>/<state>.webp`，状态名与 `PetState` 完全一致。
2. **格式**：一律 WebP（静态 `--quality 90`，动图 `--quality 85` 保留帧率与无限循环），禁止新增 PNG / GIF。
3. **转换命令**：
   ```powershell
   .venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py `
       src/assets/pets/<pet-id>/yawn.png src/assets/pets/<pet-id>/yawn.webp --quality 90
   ```
4. **登记**：在 `src/core/pets/<pet-id>.ts` 的 `assets` 中补一行；若仍是占位，必须保留 `// 占位：...` 注释，说明占用了哪张图、后续替换成什么。占位也**要显式登记**，不要依赖 `getPetAsset` 的静默回退。
5. **验证**：`npm.cmd run build`（含 `tsc --noEmit`）与 `npm.cmd run tauri dev` 目视确认状态切换；贴边停靠的素材还要确认轮廓命中跟随新图（`src/core/petHitMask.ts` 按 alpha 自动生成，无需改代码）。
6. **文档**：新增或替换素材后同步本文件第二节矩阵与 `docs/EXTENDING.md`。

---

## 八、可选的自动化校验（建议）

目前「某角色缺某个状态贴图」只在运行时静默回退，没有任何构建期提示。建议补一个轻量校验（Vitest 用例或 `scripts/` 下的 Node 脚本），遍历 `PET_LIST` × `PetState`：

- 输出 3×11 覆盖矩阵，列出「未登记」与「借用了其它状态图」的落点；
- 允许白名单声明「本状态暂时复用 X，理由 Y」，让占位变成显式选择；
- 在 `npm.cmd test` 中失败，避免后续新增角色时再次漏配。
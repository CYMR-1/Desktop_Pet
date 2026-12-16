# Desktop Pet 扩展开发指南

本文档面向希望为 **Desktop Pet** 新增宠物角色、作品分类、自定义渲染器、行为状态或设置面板功能的开发者，所有路径与符号均与当前源码实现保持一致。

---

## 一、可扩展架构概览

项目采用 **「单一目录数据源 + 前后端模块化分离」** 的架构设计，新增角色或调整分类时无需在 Rust 后端或 UI 菜单中手写分支逻辑：

- **单一数据源**：`src/core/petCatalog.json`
  - 统一声明 `catalogVersion`、`defaultPetId`、作品分类 `categories` 与角色元信息 `pets`。`defaultPetId` 决定**全新安装首次启动**的默认角色（当前为 `aemeath` 爱弥斯）；已有配置的用户不受影响，沿用其 `settings.json` 里的 `petId`。
  - **前端**在 `src/core/petRegistry.ts` 中直接导入该 JSON，并与 `src/core/pets/` 下的贴图 URL 映射和台词资源包合并为完整 `PetProfile`；宠物贴图通过 `src/core/assetUrl.ts`（`resolvePetAssetUrl`）在 Tauri 桌面端走 `http://petasset.localhost/` 外置加载，不内联进前端产物与 `.exe`。
  - **Rust 后端**在 `src-tauri/src/catalog.rs` 中通过 `init_catalog_from_app` 于运行期优先读取外置 `resources/petCatalog.json`（开发态回退 `src/core/petCatalog.json`，缺失或损坏时回退编译期内置 JSON），自动驱动配置合法性校验、系统托盘分类子菜单生成与托盘悬浮提示。
- **前端核心与界面分层**：
  - `src/core/types.ts`：定义 `PetProfile`、`PetCategory`、`PetAssetBundle`、`PetDockPhase`、`PetDockSegments`、`PetForm`、`PetFormPhase`、`PetPixelDisplay`、`PetFormAssets`、`PetRendererKind`、`PetState`、`SettingsSection`、`StudioNavGroupId`、`StudioSectionId`、`GameCompatBehavior`、`GameCompatChangedEvent`、`ShortcutSettings`、`ShortcutStatusItem`、`PublicLlmSettings`、`AppSettingsPatch`、`LlmSettingsUpdate`、`ChatMessage`、`ChatHistoryChangedEvent`、`ChatDeltaEvent`、`ChatReplyBubbleEvent`、`MoveStepOutcome`、`LlmTestResult` 等共享类型契约，并从 `petCatalog.json` 动态读取默认角色与官方人设作为 `DEFAULT_APP_SETTINGS` 初始值。
  - `src/core/assetUrl.ts`：对外提供 `resolvePetAssetUrl`，在桌面端走 `petasset` 协议读取外置 `resources/`，在 Vite 预览阶段走 `/__pet_assets__/`。
  - `src/assets/pets/`：按角色 ID 存放正式美术资源（统一为 **WebP**：静态图与动态图均用 `.webp`；超大循环动画可选用带 alpha 的 `.webm`），已内置 `hutao/`、`odette/`、`aemeath/`、`hiyuki/`，发布时外置到 `resources/pets/`。
  - `src/core/pets/`：按角色拆分贴图路径配置与台词包（已内置 `hutao.ts`、`odette.ts`、`aemeath.ts`、`hiyuki.ts`），并在 `index.ts` 中汇总导出 `PET_ASSET_BUNDLES`。
  - `src/core/petRegistry.ts`：对外提供 `PET_CATEGORIES`、`PET_LIST`、`PET_REGISTRY`、`getPetProfile`、`getPetCategory`、`getPetsByCategory`、`getCategoryCounts`、`searchPets` 等查询与校验能力，以及贴边分段素材解析（`getPetRenderAsset`、`getDockSegmentAsset`、`getDockPhaseDurationMs`、`getDockEdgeAnchor`、`hasDockSegment`）与形态相关解析（`getFormTransitionAsset`、`resolveRenderAsset`、`getPixelDisplayReference`）。
- `src/core/pixelFormLayout.ts`：像素形态素材的显示标定换算（`containBox`、`resolvePixelMediaBox`、`resolveBodyBoxPx`），把画布尺寸不同的像素待机 / 飞行素材统一成同一可见尺寸并按颈部锚点对位。
- `src/core/flightController.ts`：像素形态自主飞行的运动规划纯函数（`pickFlightTarget`、`planFlightStep`），负责选点、加速 / 到站减速、朝向滞回与撞边改点，不碰 DOM 与窗口。
  - `src/core/overlayLayout.ts`：悬浮层布局盒换算纯函数（`measureLayoutBox`、`resolveAssetVisualBounds`、`layoutBoxToInteractiveRect`、`unionRects`、`extractLatestTurnPreview`）。命中热区、角色轮廓与窗口夹紧共用同一套「布局盒」口径，**禁止**在组件里另用 `getBoundingClientRect` 重新算一遍。
  - `src/core/petTiming.ts`：主窗口时序与手势参数（拖拽阈值 / 结算防抖、双击与长按时限、漫步三档步进、飞行节拍与会话时长、各类保护窗口）。用户可配置的时长（打盹、气泡停留、主动搭话间隔、像素形态会话）**不在这里**，它们来自设置。
  - `src/core/useCursorLook.ts`：视线跟随 Hook。桌面端消费 Rust 热区轮询推送的光标位置，浏览器预览退化为 `pointermove`；偏移经 rAF 合并写入 `--gaze-x/y`，拖拽与打盹期间只记录不应用。
  - `src/core/useProactiveChat.ts`：空闲主动搭话 Hook。交互计时、窗口隐藏补偿、打扰场景跳过（拖拽 / 菜单 / 聊天 / 隐藏）与台词去重都在这里，阈值非法或为 0 时整体关闭。
  - `src/components/settings/`：按职责拆分为 6 个子目录的 Studio 设置工作台：
    - `store/`：`SettingsContext.tsx`（按状态 / 动作 / LLM 草稿 / 快捷键 / 目录一致性拆分的 Context Hook）、`settingsSaveEngine.ts`（三通道并发保存引擎：120ms 防抖增量 / 串行即时 / LLM 事务草稿）、`llmDraftState.ts`、`useLlmDraftController.ts`、`shortcutCoordinator.ts`、`useShortcutController.ts`、`useCatalogConsistency.ts`；
    - `primitives/`：`SettingGroup`、`SettingRow`、`SettingField`、`SettingSwitch`、`SettingSlider`、`SettingSelect`、`SettingSegmented`、`InlineConfirmButton`、`ResizableTextarea`（`src/components/settings/primitives/ResizableTextarea.tsx`，默认高度 `220px`，支持鼠标顶部/底部双边手柄拖拽调节与双击复位）等基础表单原语；
    - `chrome/`：`SettingsSidebar`（角色名片 + 折叠收起开关 + 搜索入口 + 分组导航 + 实时保存胶囊）、`SettingsHeader`、`SettingsSearchModal`（`Ctrl+K` 全局检索弹窗）、`LlmDirtyBar`；
    - `registry/`：`sectionRegistry.tsx`（中英文同义检索索引 `SEARCH_INDEX`、WCAG 对比度计算 `computeAccentThemeVars`、`SectionIcon`、`renderSectionContent`）与 `featureExtensions.tsx`（角色专属功能运行时交互扩展卡注册表）；
    - `panels/`：9 个 Studio 公共工作区面板（`PetsPanel`、`CompanionPanel`、`AppearancePanel`、`BehaviorPanel`、`RemindersPanel`、`LlmPanel`、`ShortcutsPanel`、`GeneralPanel`、`AboutPanel`）与通用专属功能面板 `PetFeaturePanel`（按元数据自动渲染 `bool / number / text / enum` 并挂载扩展运行卡）；
    - `styles/`：`tokens.css`、`layout.css`、`controls.css`、`gallery.css`、`companion.css`、`shortcuts.css`、`about.css`、`index.css`（及快捷键元数据 `shortcutItems.ts`）。
  - `src/core/features.ts`：集中维护新版 Studio 导航分组 `STUDIO_NAV_GROUPS`（`当前角色` / `陪伴体验` / `系统`）、9 个工作区导航 `STUDIO_NAV_ITEMS`、兼容旧壳的 `SETTINGS_NAV_ITEMS` 与平台能力清单 `FEATURE_MODULES`。
  - `src/core/petFeatures.ts`：角色专属功能前端注册表 `PET_FEATURE_DESCRIPTORS`（支持 `bool / number / text / enum` 四类 `PetFeatureSettingItem`）、目录一致性状态闸门（`setCatalogConsistent` / `useCatalogConsistent`）、Studio 导航裁剪（`getVisibleStudioNavItems` / `getVisibleStudioNavGroups`）与统一路由解析 `resolveSettingsRoute`（`"about"` 直接路由至 `"about"` 关于页，旧 `"window"` 别名映射到 `"appearance"` 的 `window` 子分组）。
  - `src/core/petAudio.ts`：纯 Web Audio 合成轻量互动/提醒/里程碑音效与试听，遵循全屏游戏自动静音及主音量上限控制。
  - `src/core/companion.ts`：前端陪伴成长与里程碑纯函数、5 阶亲密阶段、8 项里程碑及各角色 32 条解锁专属彩蛋台词库。
  - `src/core/reminders.ts` & `src/core/useReminders.ts`：日常陪伴提醒（喝水/护眼/整点含夜间免打扰）、单实例自定义倒计时、全屏/拖拽/气泡聊天免打扰顺延与跨窗口同步。
  - `src/core/envContext.ts` & `src/core/useEnvContext.ts`：第二阶段系统环境联动纯函数与主窗 Hook（SMTC 曲目点评防抖/冷静期、待机音符律动判定、前景应用 4 类场景连续停留关怀与 4 角色台词库）。
  - `src/core/aboutChangelog.ts`：解析 `CHANGELOG.md` 近期正式版本记录（`parseChangelogReleases`、`RECENT_CHANGELOG_RELEASES`），供关于页「近期更新」弹窗展示。
  - `src/core/usePetStateMachine.ts`：独立于 UI 与渲染层的行为状态机 Hook（提供 `sayLine` 支持外部台词气泡联动；待机微动作可用 `enableMicroActions` 关闭；`sayAmbientLine` 用于空闲主动搭话）。
  - `src/core/petGesture.ts`：点击手势的纯函数判定（单击 / 双击 / 狂点），供主窗口事件处理与单元测试复用。
  - `src/core/petHitMask.ts`：按贴图 alpha 计算命中遮罩、角色轮廓包围盒与热区矩形（含镜像与单元测试），驱动像素级鼠标穿透与轮廓碰撞。
  - `src/core/proactive.ts`：空闲主动搭话的纯函数判定（空闲阈值、打扰场景、气泡停留时长），并集中防御 NaN 等脏数据。
  - `src/core/*.test.ts`：Vitest 单元测试（`npm.cmd test`），覆盖点击手势、主动搭话判定与时间段划分。
  - `src/core/chatHistory.ts`：按角色隔离的异步会话历史管理层，在桌面端通过后端 `chat_history` 命令读写 `%APPDATA%/chat_history/<petId>.json` 并订阅 `pet:chat-history-changed` 跨窗口同步（首次读取支持从旧 `localStorage` 自动一次性迁移并清理），浏览器预览模式保留 `localStorage` 降级。
  - `src/core/windowController.ts`：封装 Tauri 2 窗口控制、气泡聊天窗口尺寸联动（`setBubbleChatOpen`）、右键菜单净空联动（`setContextMenuOpen`，返回菜单该放在角色哪一侧）、AI 对话与历史/测试命令、全局快捷键状态控制、`pet:game-compat-changed` 等事件订阅及浏览器预览降级逻辑。
  - `src/core/menuLayout.ts`：右键菜单定位的纯几何逻辑（面板侧定位、视口夹紧、垂直夹紧），由 `menuLayout.test.ts` 覆盖。
  - `src/components/SpeechBubble.tsx` & `src/styles/global.css`：主宠物互动台词气泡与深色圆角胶囊风格的桌面气泡直接聊天双模式组件。
  - `src/components/MenuWindow.tsx` & `src/components/PetContextMenu.tsx`：桌面端独立右键菜单弹窗（`?window=menu`）与主菜单/切换角色/快捷倒计时三视图，由后端定位并在关闭时隐藏复用；浏览器预览自动降级为内联菜单。
  - `src/components/ChatWindow.tsx` & `src/styles/chat.css`：独立 AI 对话窗口，支持流式 SSE 实时输出、中断生成、失败重试、与桌面气泡共用本机 `chat_history/<petId>.json` 会话历史及动态角色主题色。
  - `src/components/ShortcutRecorder.tsx`：基于 `event.code` 的组合键录制控件，支持录制期暂停全局热键、清除与冲突/错误提示。
- **Rust 后端分层**：
  - `src-tauri/src/assets.rs`：`petasset` 自定义协议处理、URI 解码、路径安全校验与外置资源文件读取。
  - `src-tauri/src/catalog.rs`：运行期外置目录加载与内置兜底、默认角色及官方人设回退、按分类分组与托盘提示文本生成。
  - `src-tauri/src/chat_history.rs`：按角色隔离的 AI 聊天记录持久化（`<app_config_dir>/chat_history/<pet_id>.json`），支持路径防穿越、原子落盘与损坏备份。
  - `src-tauri/src/game_compat.rs`：Windows 全屏 / 无边框全屏游戏检测（`SHQueryUserNotificationState` + 前景窗口几何/样式判定）、`WS_EX_NOACTIVATE` 防抢焦点样式切换与 `HWND_TOPMOST` 游戏上方显示保活。
  - `src-tauri/src/llm.rs`：OpenAI 兼容接口流式 SSE（跨块 UTF-8 与 `\r\n` 处理）及非流式 JSON 对话请求、取消令牌管理、连通性测试与主宠物气泡摘要广播。
  - `src-tauri/src/settings.rs`：配置结构（含 `game_compat_mode`、`game_compat_behavior`、`ShortcutSettings`、`LlmSettings`）、参数归一化（含空人设自动补全官方人设）与 `%APPDATA%` 本地磁盘持久化。
  - `src-tauri/src/shortcuts.rs`：基于 `tauri-plugin-global-shortcut` 的 6 项公共快捷键 + 按角色专属功能条件注册的像素形态（`togglePixelForm` / `togglePixelFlight`）与铃音祈福（`ringFrostBell` / `toggleFrostFocus`）快捷键共 10 项同步注册、重复冲突检测、录制期暂停与动作分发。
  - `src-tauri/src/window_math.rs`：鼠标穿透热区命中检测、工作区边界夹紧、漫步步进与尺寸变化的窗口定位计算（`compute_anchored_resize_position` 底部中心锚点、`compute_menu_resize_position` 右键菜单面板锚点）。
  - `src-tauri/src/lib.rs`：组合根——应用状态定义、窗口来源校验、设置分区归一化、`run()` 装配与单元测试；其余职责已按域拆出：`about.rs`（关于链接 / 版本检查 / 后台自动更新与安装包下载）、`motion.rs`（漫步 / 飞行 / 贴边 / 落位重置）、`position.rs`（布局像素 ↔ 屏幕物理像素换算与工作区夹紧）、`window_size.rs`（尺寸与缩放）、`settings_commit.rs`（写锁 / 原子落盘 / 自启补偿 / 位置记忆）、`settings_commands.rs`（设置读写命令）、`window_lifecycle.rs`（设置与对话窗口生命周期及 `open_project_repository` 打开 `https://github.com/CYMR-1/Desktop_Pet`）、`hit_test.rs`（穿透轮询与游戏兼容检测）、`menu_panel.rs`（右键菜单净空）、`rects.rs`（热区上报）、`interaction_commands.rs`（可见性 / 鼠标 / 屏幕采集）、`tray.rs`（系统托盘）、`pet_features.rs`（角色专属功能注册表）。

---

## 二、3 步新增一个宠物角色

以下以新增一个名为 `example_pet` 的角色为例，介绍完整接入流程。

### 第 1 步：准备透明贴图资源

在 `src/assets/pets/<pet-id>/` 下新建角色资源目录（例如 `src/assets/pets/example_pet/`），放入透明背景的 **WebP** 文件（静态图与动图统一 `.webp`；超大循环动画可选用带 alpha 通道的 `.webm`，由 `<video>` 播放）：

```text
src/assets/pets/example_pet/
├── idle.webp    # 必填：待机贴图（其余状态缺省时自动回退到此图）
├── walk.webp    # 可选：自主漫步动画（静态 WebP 或动态 WebP）
├── drag.webp    # 可选：左键拖拽拎起贴图
├── happy.webp   # 可选：点击互动开心贴图
├── sleep.webp   # 可选：无操作自动打盹贴图
├── angry.webp   # 可选：连续点击触发的生气贴图
├── yawn.webp    # 可选：待机微动作 · 打哈欠
├── stretch.webp # 可选：待机微动作 · 伸懒腰
├── look.webp    # 可选：待机微动作 · 张望
├── cool.webp    # 可选：角色专属彩蛋状态 · 得意 / 耍帅
├── surprised.webp # 可选：角色专属彩蛋状态 · 惊讶
├── snowman.webp # 可选：角色专属彩蛋状态 · 堆雪人（示例：奥黛塔）
├── pat.webp     # 可选：长按摸头（缺省复用 happy）
├── dock.webp    # 可选：贴边停靠姿态（缺省回退 idle）
├── dock-appear.webp # 可选：贴边 · 出现（自屏幕边缘探出，只播一次）
├── dock-stay.webp   # 可选：贴边 · 常驻（停留期间展示的姿态）
├── dock-blink.webp  # 可选：贴边 · 常驻眨眼（只播一次，播完回常驻）
├── dock-vanish.webp # 可选：贴边 · 消失（缩回屏幕边缘，只播一次）
├── pixel-idle.webp  # 可选：像素形态待机（循环）
├── pixel-fly.webm   # 可选：像素形态飞行姿势（原地循环，位移由窗口负责）
├── form-to-pixel.webm # 可选：人形 → 像素 过渡片段（只播一次）
└── form-to-human.webm # 可选：像素 → 人形 过渡片段（只播一次）
```

> `cool` / `surprised` / `snowman` 属于**角色专属彩蛋状态**——不是每个角色都有的状态，只由拥有对应贴图的角色自己声明（例如胡桃有 `cool` + `surprised`，奥黛塔有 `snowman`，爱弥斯两者皆无）。状态机抽待机彩蛋时会用 `resolveMicroActionPool` 按 `profile.assets` 过滤，没有素材的角色绝不会被抽中，不会出现「同一张 idle 换台词」的观感。若为某角色登记了其中任一贴图，就必须同时登记同状态台词（`src/core/petRegistry.test.ts` 会校验这一约束）。

> 没有美术产能时可以先放**文字占位图**（黑字白底、角色名 + 状态名两行，与内置角色同款），但**必须在资源包里显式登记**并在注释里写明「占位」——不要依赖 `getPetAsset` 对缺失状态静默回退 `idle`，否则功能触发时看起来毫无反应。

> 各内置角色当前的素材到位情况以 `src/core/pets/<pet-id>.ts` 里的显式登记为准：每个已上线状态都必须登记 `assets` 与 `lines`（`src/core/petRegistry.test.ts` 会校验），角色专属状态（`cool` / `surprised` / `snowman`）则只要求「贴图与台词成对出现」。
>
> **素材格式约定**：界面用图统一使用 WebP，禁止新增 PNG / GIF 贴图（Tauri 打包必需的 `src-tauri/icons/` 图标除外）。手头只有 PNG / GIF 时，用项目脚本转换（`.venv` 需安装 Pillow）：
>
> ```powershell
> .venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py `
>     src/assets/pets/example_pet/idle.png src/assets/pets/example_pet/idle.webp --quality 90
> .venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py `
>     src/assets/pets/example_pet/walk.gif src/assets/pets/example_pet/walk.webp --quality 85
> ```
>
> 静态图用 `--quality 90`（透明通道默认 100），动图用 `--quality 85` 并保留原帧率与无限循环；转换后删除原 PNG / GIF。帧数极多、体积仍偏大的循环动画可改用带 alpha 通道的 WebM（VP9 + `yuva420p`，由 `<video autoplay loop muted playsinline>` 播放，`PetSprite` 会按 `.webm` 扩展名自动切换渲染分支）。

打哈欠、伸懒腰和张望等长版微动作可在角色资源包的对应条目填写 `durationMs`。透明 WebM 可同时设置 `singleShot: true`，视频加载时显示待机图，播完后由 `ended` 事件切回待机。媒体报错时立即复位，事件未到达时按 `durationMs` 加 1 秒兜底。爱弥斯的三个动作均为 24 FPS，首尾与待机图对齐，打哈欠和伸懒腰各 4.5 秒，张望 4 秒。

#### 贴边停靠的四段动作（可选增强）

`dock` 停靠动作可以拆成四段交替播放（`PetAssetBundle.dockSegments`），爱弥斯与绯雪已按此接入（下表时长以爱弥斯为例，绯雪为出现 `1008 ms` / 眨眼 `450 ms` / 消失 `1008 ms`）：

| 阶段 | 素材字段 | 播放时机 | 时长 |
| --- | --- | --- | --- |
| `appear` | `dockSegments.appear` | 漫步撞到边缘、刚进入停靠 | `durationMs`（1980 ms） |
| `stay` | `dockSegments.stay` | 出现播完后的常驻姿态，停留期间一直展示 | 不计时 |
| `blink` | `dockSegments.blink` | 常驻期间随机 4–9 秒穿插一次眨眼 | `durationMs`（561 ms） |
| `vanish` | `dockSegments.vanish` | 离开停靠（继续漫步）前缩回屏幕边缘 | `durationMs`（1980 ms） |

实现约定：

- 三段一次性片段使用**只播一次并停在末帧**的动态 WebP（转换脚本加 `--loop 1`）。`<img>` 由状态机按 `durationMs` 计时切换。出现末帧、眨眼首尾帧和消失首帧与 `stay` 对齐，出现首帧和消失末帧对应完全退到屏幕外的姿态。
- 源素材若没有逐帧时长（ANMF 里 `duration=0` 时浏览器会按 100 ms/帧兜底，动作被拉长近三倍），转换时用 `--fps 30` 按原帧率重排：

  ```powershell
  .venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py `
      "素材/dock出现.webp" src/assets/pets/aemeath/dock-appear.webp --quality 85 --fps 30 --loop 1
  ```

- 四段必须共用同一张画布尺寸与角色绘制位置（爱弥斯均为 720×826、绯雪均为 640×720，角色均贴左边缘）。贴边落位使用**常驻段**的 alpha 轮廓，分段模式关闭常驻摆动以保持交接位置一致。出现和消失的过渡帧可能只露出角色的一小部分。
- 缺省回退顺序为「当前阶段 → 常驻段 → `assets.dock` → `idle`」，并且**没有登记某段就不播该段**：只放一张 `dock.webp` 的胡桃 / 奥黛塔直接进入常驻、离场也不播消失，行为与拆分前完全一致。
- 镜像是 `edgeAnchor`：四段共用画布，只需在 `stay`（或 `assets.dock`）声明一次，由 `getDockEdgeAnchor` 读取；停左缘不镜像、停右缘镜像。

#### 像素形态与自主飞行（可选增强）

角色的**形态**（`PetForm`：`human` / `pixel`）与**动作**（`PetState`）分开建模：形态决定用哪套美术与哪些行为，
状态只描述当前在做什么。像素形态的动作是 `pixelIdle`（待机）与 `pixelFly`（飞行），人形继续使用
`idle` / `walk` / `dock` 等既有状态。登记齐「两段过渡 + 待机 + 飞行」四样素材后
`profile.supportsPixelForm` 才为真，缺任何一项该角色都完全不受影响。

| 素材字段 | 文件 | 作用 |
| --- | --- | --- |
| `assets.pixelIdle` | `pixel-idle.webp` | 像素待机（循环动态 WebP） |
| `assets.pixelFly` | `pixel-fly.webm` | 飞行姿势（原地循环 WebM，位移由窗口负责） |
| `formAssets.toPixel` | `form-to-pixel.webm` | 人形 → 像素过渡，`singleShot: true` |
| `formAssets.toHuman` | `form-to-human.webm` | 像素 → 人形过渡，`singleShot: true` |

实现约定：

- **过渡片段必须真正播完**：两段过渡素材标 `singleShot: true`，`PetSprite` 用 `loop={false}` 播放并在
  `ended` 事件里回调；状态机用「令牌 + 时长兜底」收尾——每次开始过渡自增令牌，旧片段迟到的
  `ended` / `error` 因令牌不匹配被丢弃，绝不会把已经换过角色 / 又被拖拽打断的状态改回去。
  加载失败（`onMediaError`）一律退回人形，并在本次运行内不再反复尝试像素形态。
- **切形态前先停控制器**：状态机只判断「该不该切」（`requestFormSwitch`），真正动手由 App 的
  `onFormSwitchRequest` 回调先停漫步 / 结束贴边 / 清理挂起步进，再调 `beginFormTransition` 播放片段；
  过渡期间状态置为待机，漫步与飞行控制器都不会启动。
- **显示标定 `display`**：像素待机（768×880）与飞行（1024×1024）画布和角色可见尺寸都不同。
  素材声明 `{ canvas, bodyHeight, neck }`——本体可见高度占画布的比例 + 颈部锚点，
  `pixelFormLayout` 据此把飞行素材缩到与待机相同的可见尺寸、并按颈部对位，
  起飞 / 转向 / 落地不会突然跳位或变大。像素待机本身保持自然 `contain` 布局，
  这样过渡片段（同一 768×880 画布，末帧逐像素等于待机姿态）结束时与待机无缝衔接。
  缩放与偏移写进**布局尺寸**（`width/height` + `relative left/top`），不能用 `transform`：
  命中热区与碰撞边界都按贴图元素的布局盒换算 alpha 轮廓。
- **本体盒 `bodyBox`**：飞行素材四周有散落星光粒子，alpha 包络比角色本体大一圈。
  碰撞、贴边与工作区夹紧按 `bodyBox`（画布归一化坐标）计算，命中热区仍按真实 alpha 轮廓。
  `bodyBox` 应取全帧本体的并集（稳定、不随帧抖动）。
- **飞行位移由 Rust 执行**：新增 `step_pet_move(dxLogical, dyLogical)` 命令（`window_math::compute_move_step`
  + `compute_content_center_range`），复用当前显示器工作区、DPI 与角色轮廓夹紧，逐轴返回撞边标记，
  并回传轮廓中心与「中心可用范围」；前一帧的 `(0,0)` 调用只探几何不移动窗口。
  前端 `flightController` 只做选点与速度规划（加速 / 到站减速 / 朝向滞回）。
- **朝向**：飞行素材原生朝右（`facing: "right"`），水平速度明显向左时镜像、明显向右时恢复，
  近乎垂直时保持上一次朝向；镜像只影响 `scaleX(-1)`，不影响布局盒与轮廓换算。
- **同一时刻只有一个控制器写窗口位置**：漫步 effect 在像素形态 / 过渡期间整体停表，飞行 effect 只在
  `form === "pixel" && state === "pixelFly"` 运行；拖拽、锁定位置、隐藏窗口、换角色都会终止飞行并
  清空挂起步进，打开菜单 / 展开气泡聊天则暂停（后端 `step_pet_move` 同样会拒绝移动）。
- **随机自主切换**：人形安静待机 45–110 秒后自行变像素形态，像素待机 8–20 秒后自行起飞，
  一次像素形态会话持续 70–150 秒后无论是否在飞都恢复人形。倒计时用「截止时间 + 轮询」而不是一次性
  定时器：自主漫步穿插不会重置倒计时，否则人形永远等不到安静 45 秒、形态根本切不过去。

> 提示：请确认行走素材（`walk`）的**原生朝向**（人物默认面向左还是面向右），后续需在目录的 `walkNaturalFacing` 中准确填写 `"left"` 或 `"right"`，以便自主漫步时由 `shouldFlipForWalk` 自动计算水平镜像翻转。

### 第 2 步：在 `src/core/petCatalog.json` 注册角色元信息

打开 `src/core/petCatalog.json`，在 `pets` 数组中追加一条角色配置；如需新增作品系列分类，可先在 `categories` 中补充对应分类项（预置分类为 `genshin` 原神、`hsr` 崩坏：星穹铁道、`zzz` 绝区零、`wuwa` 鸣潮、`other` 其他；已内置角色为 `hutao` 胡桃、`odette` 奥黛塔、`aemeath` 爱弥斯、`hiyuki` 绯雪）：

```json
{
  "id": "example_pet",
  "name": "示例角色",
  "categoryId": "hsr",
  "tagline": "星穹列车乘员 · 简短一句话介绍",
  "tags": ["漫步动画", "多表情", "语音台词"],
  "walkNaturalFacing": "right",
  "renderer": "image",
  "theme": {
    "accent": "#6fa8dc",
    "accentHover": "#81b6e6",
    "accentSoft": "rgba(111, 168, 220, 0.16)",
    "accentBorder": "rgba(111, 168, 220, 0.5)"
  },
  "defaultSystemPrompt": "你是示例角色，回答简短友好。"
}
```

字段说明：

- `id`：全局唯一标识，须与贴图目录名及 `PET_ASSET_BUNDLES` 的键名保持一致。
- `name`：显示在角色库、右键菜单、系统托盘子菜单与设置侧边栏的角色名称。
- `categoryId`：所属分类 ID，对应 `categories[].id`。若分类为新系列，需在 `categories` 中同时定义 `{ "id", "name", "description", "order" }`（按 `order` 升序展示）。
- `tagline` / `tags`：展示于设置窗口「角色库」卡片与顶部「当前陪伴」概览条，其中 `tags`、`name`、`tagline` 与分类名均参与实时关键词搜索（`searchPets`）。
- `walkNaturalFacing`：`"left"` 或 `"right"`，决定自主漫步时的镜像翻转方向。
- `renderer`：当前填 `"image"`（后续可扩展 `"spritesheet"` 或 `"live2d"`）。
- `theme`：角色专属强调色令牌（`accent`、`accentHover`、`accentSoft`、`accentBorder`），切换角色时会自动注入到设置窗口、角色库卡片与 AI 对话窗口样式中。
- `defaultSystemPrompt`：当前角色的官方默认人设；初始化、置空或未自定义人设时切换角色均会自动填入该提示词，在设置窗口「AI 对话」页点击「重置人设」可随时恢复。

### 第 3 步：创建角色资源包并在 `src/core/pets/index.ts` 注册

1. 新建 `src/core/pets/example_pet.ts`，通过 `resolvePetAssetUrl` 指定外置贴图相对路径并导出符合 `PetAssetBundle` 类型的对象（参考 `src/core/pets/hutao.ts`、`src/core/pets/odette.ts`、`src/core/pets/aemeath.ts` 与 `src/core/pets/hiyuki.ts`）：

```ts
import { resolvePetAssetUrl } from "../assetUrl";
import type { PetAssetBundle } from "../types";

/** 示例角色贴图资源与台词包（外置资源路径按需加载） */
export const EXAMPLE_PET_ASSET_BUNDLE: PetAssetBundle = {
  assets: {
    idle: { src: resolvePetAssetUrl("pets/example_pet/idle.webp"), alt: "示例角色待机" },
    walk: { src: resolvePetAssetUrl("pets/example_pet/walk.webp"), alt: "示例角色漫步" },
  },
  lines: {
    idle: ["今天也要元气满满哦。"],
    walk: ["散步时间到～"],
    drag: ["哎呀，被拎起来了！"],
    happy: ["很高兴见到你！"],
    sleep: ["稍微休息一下……"],
    angry: ["不要一直戳我啦！"],
    yawn: ["唔……打个哈欠……"],
    stretch: ["伸个懒腰～"],
    look: ["那边有什么好玩的吗？"],
    cool: ["这个姿势，是不是很帅？"],
    surprised: ["哇，吓我一跳！"],
    snowman: ["雪人堆好了，来看看？"],
    pat: ["摸头……也不是不可以。"],
  },
  // 可选：按时间段划分的主动搭话台词，缺省时回退到 idle 台词
  proactiveLines: {
    morning: ["早上好，今天也要加油哦。"],
    day: ["久坐记得起来走两步～"],
    night: ["夜深了，早点休息吧。"],
  },
};
```

> 说明：`lines` 的类型为 `PetLines`（`Partial<Record<PetState, string[]>> & { idle: string[] }`），因此只有 `idle` 必填，其余状态（`walk` / `drag` / `happy` / `sleep` / `angry` / `yawn` / `stretch` / `look` / `cool` / `surprised` / `snowman` / `pat` / `dock`）缺省时由 `pickPetLine` 自动回退到 idle 台词。`assets` 中的状态贴图为可选项，未配置时 `getPetAsset` 会自动回退到 `idle`，因此扩展新状态无需先准备美术资源；摸头 `pat` 目前复用角色开心表情并叠加 CSS 反馈，后续放入 `pets/<id>/pat.webp` 后只需在 `assets.pat` 指向它即可。

2. 在 `src/core/pets/index.ts` 的 `PET_ASSET_BUNDLES` 中完成注册：

```ts
import type { PetAssetBundle } from "../types";
import { EXAMPLE_PET_ASSET_BUNDLE } from "./example_pet";
import { HUTAO_ASSET_BUNDLE } from "./hutao";
import { ODETTE_ASSET_BUNDLE } from "./odette";

/** 内置宠物资源与台词包总索引（按角色 ID 映射） */
export const PET_ASSET_BUNDLES: Record<string, PetAssetBundle> = {
  hutao: HUTAO_ASSET_BUNDLE,
  odette: ODETTE_ASSET_BUNDLE,
  example_pet: EXAMPLE_PET_ASSET_BUNDLE,
};
```

完成以上 3 步后，**Rust 后端（`catalog.rs` / `settings.rs` / `lib.rs`）、系统托盘分类子菜单、主窗口右键「更换角色」菜单与设置窗口「角色库」页面均无需手改任何代码即可自动生效**（重新运行 `npm.cmd run build` / `npm.cmd run tauri dev` 打包前端资源并编译嵌入 JSON 即可）。

> 注意：`src/core/petRegistry.ts` 启动时会校验 `petCatalog.json` 中的每个角色是否在 `PET_ASSET_BUNDLES` 中存在对应资源包；若缺少注册会抛出显式错误提示，方便在开发构建阶段及时发现遗漏。

---

## 三、后续功能扩展预留接入点

### 1. 渲染器扩展（`PetRendererKind` 与 `PetSprite.tsx`）

- 类型定义位于 `src/core/types.ts`：
  ```ts
  export type PetRendererKind = "image" | "spritesheet" | "live2d";
  ```
- `src/core/petRegistry.ts` 中的 `normalizeRenderer` 会读取目录中的 `renderer` 字段并交给 `src/components/PetSprite.tsx`。
- `src/components/PetSprite.tsx` 的 `renderPetVisual(profile, state, flipped)` 已按 `profile.renderer` 拆分为 `switch` 分发结构：
  - `"image"`：调用 `renderImagePet`，渲染 WebP 静态图 / 动态 WebP；`.webm` 资产自动切换为 `<video>` 播放。
  - `"spritesheet"`：预留序列帧精灵图播放器接入点（可在此接入 Canvas 或 CSS `steps()` 帧动画组件）。
  - `"live2d"`：预留 Live2D 模型渲染接入点（可在此挂载 WebGL / Live2D Cubism 视图组件）。
- **注意事项**：新增渲染器视图仍应挂载在 `PetSprite` 的 `.pet-hit-area` 容器内，以复用 `petRef` 热区上报、键盘焦点激活与指针拖拽交互。

### 2. 状态机行为扩展（`PetState` 与 `usePetStateMachine.ts`）

- 状态枚举位于 `src/core/types.ts`：
  ```ts
  export type PetState =
    | "idle"
    | "walk"
    | "drag"
    | "happy"
    | "sleep"
    | "angry"
    | "yawn"
    | "stretch"
    | "look"
    | "cool"
    | "surprised"
    | "snowman"
    | "bell"
    | "pat"
    | "dock"
    | "pixelIdle"
    | "pixelFly";
  ```
- 状态调度位于 `src/core/usePetStateMachine.ts` 中的 `usePetStateMachine`：
  - 状态机通过 `resolvePetId`、`getPetProfile` 与 `pickPetLine` 读取当前角色数据，完全不依赖具体 DOM 结构或贴图类型。
  - 待机微动作：候选池由 `SHARED_MICRO_ACTION_STATES`（`yawn` / `stretch` / `look`）与 `EXCLUSIVE_MICRO_ACTION_STATES`（`cool` / `surprised` / `snowman`，角色专属）组成，`resolveMicroActionPool` 会按当前角色**实际拥有的 `assets`** 过滤后才参与抽取——因此只登记了部分彩蛋素材的角色（奥黛塔只有 `snowman`、爱弥斯两者皆无）不会被抽到没有贴图的状态。抽中后宠物会在 `idle` 时按 7–16 秒的随机间隔穿插一次 1.6–2.4 秒的短动作，30% 概率配一句低声台词；微动作不重置自动打盹计时，进入漫步 / 拖拽 / 睡眠 / 互动时立即停表。可通过 `usePetStateMachine({ enableMicroActions })` 关闭。
  - 长按摸头：`triggerHeadPat()` 切入 `pat` 状态并展示角色 `lines.pat` 台词，2.6 秒后自动回到待机。
  - 空闲主动搭话：`sayAmbientLine(text, durationMs?)` 只弹台词气泡、不改变表情状态；若宠物正处于 `sleep`，会先唤醒到 `idle` 并按正常打盹时长重新计时，避免「睡着说久坐提醒」。App 侧根据 `settings.proactiveChatSeconds`（默认 0 关闭，可配置 1–60 分钟）与用户最近操作时间定时调用，并用 `pickProactiveLine` 按时间段选取台词（可传入 `excludeText` 避开上一条）。
- 若需新增行为状态（例如 `"chat"` 对话思考态或 `"music"` 互动状态）：
  1. 在 `src/core/types.ts` 的 `PetState` 中追加新状态；
  2. 在 `src/core/pets/*.ts` 为各角色补充对应 `lines`（`PetLines` 仅强制 `idle`，其余状态缺省时自动回退 idle 台词；`assets` 未配置时 `getPetAsset` 会自动回退到 `idle`）；
  3. 在 `usePetStateMachine` 中增加对应的状态转换方法与计时器清理逻辑；
  4. 若需样式配合，可在 `src/styles/global.css` 为 `.pet-state-<state>` 补充动画效果。
- 视线跟随：`src-tauri/src/hit_test.rs` 的热区轮询（60ms）在光标靠近主窗口时广播 `pet:cursor-look`（`{ x, y, active }`，窗口内逻辑像素坐标，离开范围时补发一次 `active: false`）；`src/App.tsx` 订阅后以宠物头部为锚点归一化到 `-1 ~ 1`，写入 `.pet-hit-area` 的 `--gaze-x` / `--gaze-y`，最终由 `.pet-image` 的 `translate` 属性生效（与镜像翻转的 `transform` 互不覆盖）。浏览器预览模式没有后台轮询，自动退化为窗口内 `pointermove` 监听。
- 像素级命中与轮廓碰撞：`src/core/petHitMask.ts` 加载当前状态贴图（`crossOrigin="anonymous"`，依赖 `petasset` 响应里的 `Access-Control-Allow-Origin`），读取 alpha 生成归一化网格，输出「命中矩形」与「内容包围盒」；`App.tsx` 通过 `update_interactive_rects` 上报只覆盖角色实体的热区，通过 `update_pet_visual_bounds` 上报轮廓矩形，Rust 端据此执行漫步触边、拖拽夹紧与归位（贴图留白允许越界）。贴图镜像显示时遮罩与包围盒同步水平翻转；WebM 播放时从解码帧读取 alpha 并同步命中区域。图片遮罩读取失败时使用既有布局回退，视频帧尚未就绪时暂不建立宠物热区。
- 边缘行为与贴边停靠：设置项 `edgeBehavior`（`bounce` 反弹 / `dock` 贴边停靠 / `random` 随机决定）决定角色靠近或撞到屏幕工作区边缘时的行为（详见 `src/core/edgeDocking.ts` 与 `src-tauri/src/motion.rs` 的 `get_pet_edge_proximity`）。停靠触发入口涵盖五类场景：漫步撞边（`walkHit`）、拖拽落位夹紧后（`dragDrop`，约 180ms 延时）、漫步自然停止（`walkStop`）、像素形态切回人形（`formReturn`）以及独立待机边缘检查（`idle`，12–22s 随机间隔）；即使关闭「桌面自主漫步」，靠近边缘仍可触发贴边停靠。其中 `walkHit` 与 `dragDrop` 跳过冷却，其余入口在退出停靠后受 20s 冷却（`EDGE_DOCK_COOLDOWN_MS`）约束，阈值默认为 36 逻辑像素（`EDGE_PROXIMITY_THRESHOLD_LOGICAL_PX`）。停靠台词通过 `lines.dock` 配置（缺省回退 idle），并有 3 分钟冷却。停靠内部按 `dockPhase`（`appear` / `stay` / `blink` / `vanish`）分阶段播放：进入时先播出现段，播完转常驻并随机穿插眨眼，下次漫步到点后先播消失段再起步（`beginDockExit()` 接管离场，播完通过 `onDockExitComplete` 通知 App 继续起步；点击 / 拖拽 / 打开菜单这类交互及切到 `bounce` / 非人形等不允许状态时走 `clearDock()` 立即退出，不播消失；仅关闭漫步或切到 `random` 不强清当前停靠态）。
- 右键菜单净空（避免菜单遮挡角色，且位置绝对稳定）：打开菜单分三步，顺序不可调换——
  1. `get_context_menu_placement`（纯查询，不改窗口）按当前显示器工作区可用空间选一个能放下 `MENU_PANEL_WIDTH`（192 逻辑像素）的一侧（右侧优先），同时返回未展开时的窗口宽度 `nominalWidth`；
  2. 前端把让位内边距**同步**写进舞台内联样式：`padding = calc(12px + max(0px, 100vw - var(--pet-region-width)))`。此刻窗口还没变宽，内边距仍为 0，角色不动；等 `set_context_menu_open` 扩窗时，浏览器会在**同一次布局**里按新视口宽度补齐内边距，与窗口位移互相抵消；
  3. `set_context_menu_open` 用 `compute_menu_resize_position` 固定对侧边缘与底边，并通过 `game_compat::set_window_bounds_atomic`（单次 `SetWindowPos`）同时下发位置与尺寸，避免「先尺寸后位置」留下的中间帧；命令返回 `{ side, panelWidth }` 后前端才渲染菜单，菜单按 `core/menuLayout.ts` 紧贴角色轮廓（`MENU_PET_GAP = 6px`）摆放。
  两侧都放不下时返回 `side: "none"` 退回「按光标位置显示」。关闭（含失焦 / 游戏兼容隐藏等被动路径）统一走 `collapse_menu_panel`：**先清空面板宽度、保留面板侧**，让窗口按常态尺寸原子收缩（角色不横向跳动），再清侧面状态；菜单展开期间不落盘窗口坐标。
- 位置与夹紧不变量（改动窗口行为前务必遵守）：
  1. 命中矩形、角色轮廓、可见内容并集一律用 **布局盒**（`measureLayoutBox`，基于 `offsetLeft/offsetTop/offsetWidth/offsetHeight`），**禁止**用 `getBoundingClientRect()`——它会把状态动画与视线位移算进去，导致几何每帧抖动、反复触发夹紧。
  2. 夹紧只允许叠加「越界位移量」，不得重算绝对坐标；内容在工作区内时修正量必须为 `(0, 0)`。
  3. `update_pet_visual_bounds` / `update_window_content_bounds` 上报的坐标与窗口尺寸绑定，窗口尺寸变化后旧数据立即作废，前端需在 `pet:main-window-resized` 后强制重报。
  4. 位置落盘与启动恢复都要过 `is_restorable_position()`，拒绝最小化占位坐标与屏幕外坐标。
  5. 除拖拽、漫步、像素飞行、重置位置、尺寸变化保持底部中心外，任何逻辑都不得移动窗口；排查现场时用 `PET_POS_TRACE`（指向日志文件）环境变量打开坐标追踪（`[walk]` / `[flight]` / `[dock]` / `[clamp]` 四种标签）。

### 3. 设置分区与功能模块扩展（`features.ts`、`petFeatures.ts`、`sectionRegistry.tsx` 与 `normalize_settings_section`）

设置分区分为两类：**公共工作区**（所有角色都有，Studio 版为 7 个分组工作区）与**角色专属分区**（只有声明了对应功能的角色才有，在 Studio 侧栏中自动插在「角色库」之后）。

#### 3.1 新增一个公共分区

当需要为独立设置窗口增加一个所有角色共享的一级工作区（例如「AI 聊天历史」）时：

1. **前端类型与清单**：
   - 在 `src/core/types.ts` 的 `SettingsSection` 与 `StudioSectionId` 联合类型中追加新分区 ID；
   - 在 `src/core/features.ts` 的 `STUDIO_NAV_ITEMS`（归入 `STUDIO_NAV_GROUPS` 之一）与 `SETTINGS_NAV_ITEMS` 中添加对应的导航项（`id`、`group`、`label`、`subtitle`），必要时补充 `FEATURE_MODULES` 能力说明。
2. **注册表与搜索索引（无需改 `SettingsWindow.tsx`）**：
   - 在 `src/components/settings/panels/` 下新增对应面板组件；
   - 在 `src/components/settings/registry/sectionRegistry.tsx` 的 `SectionIcon` 中补充 SVG 图标分支、在 `renderSectionContent` 中增加分发分支，并在 `SEARCH_INDEX` 中补充中英文搜索条目；
   - 外部通过 `openSettingsWindow("<new-section>")`（`src/core/windowController.ts`）唤起或聚焦设置窗口并直达该分区（新建窗口走 `?window=settings&section=...`，已存在窗口走 `subscribeSettingsNavigate` 监听 `pet:settings-navigate`，内部统一经 `resolveSettingsRoute` 解析并支持 `focusGroup` 聚焦滚动）。
3. **Rust 后端分区白名单同步（关键）**：
   - 更新 `src-tauri/src/lib.rs` 的 `normalize_settings_section(section: Option<&str>) -> Option<String>`，把新分区 ID 加入匹配分支（当前接受 `general | pets | companion | appearance | window | behavior | reminders | shortcuts | llm | about` 以及 `feature:<id>` 形态，其中 `"about"` 直接路由至 `"about"` 关于页，旧 `"window"` 别名由前端 `resolveSettingsRoute` 自动映射到 `"appearance"` 的对应子分组），否则后端视为非法参数并回退默认分区。

> 分区合法性与路由映射只有一处入口：`src/core/petFeatures.ts` 的 `isValidSettingsSection` / `resolveSettingsRoute`（前端）与 `normalize_settings_section`（后端）。不要再在别处各写一份白名单——这是「直达链接能进但内容不渲染」这类 bug 的常见来源。

#### 3.2 新增一个角色专属功能与专属设置

**目标**：让某个角色拥有别人没有的功能，并且它的设置项只出现在该角色的设置页、只保存在该角色名下。整条链路有四个必须同时到位的环节（带运行时控制面板的功能额外加一步扩展卡注册）：

| 环节 | 位置 | 缺失后果 |
| --- | --- | --- |
| 归属声明 | `src/core/petCatalog.json` 里该角色的 `features` 数组 | 角色不被认为拥有该功能，设置页无入口、后端拒绝写入 |
| 字段契约 | `src-tauri/src/pet_features.rs` 的 `PET_FEATURE_SPECS` | 写入一律被拒绝（未知功能 / 未知字段） |
| 界面描述 | `src/core/petFeatures.ts` 的 `PET_FEATURE_DESCRIPTORS` | 设置页没有对应分区 |
| 运行时扩展卡（可选） | `src/components/settings/registry/featureExtensions.tsx` | 只有数据项表单，无实时状态同步/手动动作按钮 |
| 运行时行为 | 状态机 / 组件里读取 `getPetFeatureBoolean(...)` 等 | 开关能存但不生效 |

具体步骤：

1. **在 `PET_FEATURE_SPECS` 注册功能与字段**（`src-tauri/src/pet_features.rs`）：
   ```rust
   PetFeatureSpec {
       id: "pixel-form",
       section: "feature:pixel-form",   // 必须与前端 descriptor.section 完全一致
       defaults: pixel_form_defaults,   // 返回 Map<String, Value>
       fields: &[
           FeatureFieldSpec { key: "autoTransform", kind: FieldKind::Bool },
           FeatureFieldSpec { key: "autoFly", kind: FieldKind::Bool },
       ],
   }
   ```
   字段类型支持 `Bool` / `Number { min, max }` / `Text { max_chars }` / `Enum(&[...])`。新增字段时**同步**更新 `defaults()` 与前端 `PET_FEATURE_DEFAULT_VALUES`，两边取值必须一致。

2. **在角色目录里声明归属**（`src/core/petCatalog.json`）：
   ```json
   { "id": "aemeath", "features": ["pixel-form"] }
   ```
   `catalog.rs` 的 `pet_feature_ids()` 会过滤掉「目录写了但没注册」的功能，因此写错 ID 不会让界面出现一个空分区。

3. **在 `PET_FEATURE_DESCRIPTORS` 添加界面描述**（`src/core/petFeatures.ts`）：
   填写 `id`、`section`、`label`、`subtitle`、`items`（每项 `key` 必须与 Rust 的 `FeatureFieldSpec.key` 一致）以及 `isRuntimeReady`（素材齐备性判定）。`PetFeatureSettingItem` 支持 `bool`（可省略 `kind` 兼容旧定义）/ `number` / `text` / `enum` 四类字段，`PetFeaturePanel.tsx` 会按描述符元数据自动渲染对应表单控件（开关、滑块、文本输入或下拉选择）。设置窗口会自动把专属分区插入「角色库」之后（`getVisibleStudioNavItems`），并在 `SEARCH_INDEX` 中按 `featureId` 控制搜索可见性，**无需改动 `SettingsWindow.tsx` 与 `PetFeaturePanel.tsx`**。

4. **（可选）注册运行时交互扩展卡**（`src/components/settings/registry/featureExtensions.tsx`）：
   若该功能除静态设置项外还需要与主窗口实时通信（例如显示实时状态徽章、手动触发动作按钮），在 `featureExtensions.tsx` 中实现 `FeatureExtensionProps` 组件并登记到 `FEATURE_EXTENSIONS[featureId]` 即可。`PetFeaturePanel.tsx` 会按 `descriptor.id` 自动查询 `getFeatureExtension(descriptor.id)` 并挂载，无需修改 `SettingsWindow.tsx` 或 `PetFeaturePanel.tsx`。

5. **在运行时消费设置**：用 `getPetFeatureBoolean(settings, "<featureId>", "<key>")` 等读取（目录一致性校验未通过时统一安全停用）。约定俗成的分界：
   - **用户偏好**（本功能的开关）走 `petFeatures`；
   - **运行期时机约束**（菜单展开、气泡聊天、游戏兼容时不抢跑）仍由调用方计算后作为独立参数传入，例如 `enableFormAutonomy`。
   两者不要合并：否则「用户关掉自动变身」和「此刻不方便变身」会互相覆盖。

6. **写入一律走带 owner 的补丁命令**：
   ```ts
   await patchPetFeatureSettings({ ownerPetId, featureId, patch: { autoFly: false } });
   ```
   `ownerPetId` 必须在**编辑发起时**捕获，不要提交时才读「当前角色」——否则「编辑 A → 从托盘切到 B → 补丁到达」会把 A 的设置写进 B 名下。后端会在写锁内校验「角色存在 + 角色声明了该功能 + 字段与值合法」，任何一步失败整单拒绝。

7. **验证清单**（缺一不可）：
   - A 角色修改 → 切到 B：B 的设置页看不到该分区，且行为不受 A 的取值影响；
   - 切回 A：分区回来，取值仍然是刚才改的值；
   - 重启应用：A 的取值仍然保留；
   - 直达链接 `openSettingsWindow("feature:<id>")` 在 B 身上经 `resolveSettingsRoute` 回落到「行为与互动」；
   - `settings.json` 里该设置位于 `petFeatures.<petId>.<featureId>` 下，没有落到顶层。

**不要做的事**：为每个角色复制一整套全局设置；用 JSON 描述任意状态图或表单；运行时加载第三方插件。当前规模下，随应用编译的静态注册表足够，上述四环节已经能把「公共功能 / 角色专属功能」彻底分开。

#### 3.3 人设提示词的角色隔离（v3 起）

- 人设按角色保存在 `settings.json` 的 `petSystemPrompts.<petId>`，缺省表示使用目录里的官方人设；
- 旧版唯一的全局 `llm.systemPrompt` 在 `schemaVersion < 3` 时迁移：只有「与当前角色官方人设不同」的自定义内容会迁到该角色名下，迁移后该字段被清空且不再参与解析；
- 读取生效人设统一用 `AppSettings::system_prompt_for(pet_id)`（Rust）与 `settings.llm.systemPrompt`（前端拿到的永远是当前角色的生效值）；
- 保存人设时前端必须带 `expectedPetId`，后端据此把内容写到**编辑发起时的那个角色**名下。

### 4. 「查看屏幕」多模态扩展（`screen_capture.rs` 与 `screenView.ts`）

宠物可在对话中按用户指令读取当前显示器画面并交由多模态模型解读。链路与扩展点如下：

1. **能力开关（默认关闭）**：设置窗口「AI 对话」分区新增「允许宠物查看屏幕」开关，持久化字段为 `settings.json` 中的 `llm.screenViewEnabled`。后端 `capture_pet_screen` 命令会再次校验该开关，前端无法绕过。
2. **指令识别（每轮授权判定，后端为准）**：判定规则在前后端各有一份且必须同源同效——`src-tauri/src/screen_view.rs` 的 `is_screen_view_request`（**权威**）与 `src/core/screenView.ts` 的 `isScreenViewRequest`（用于提前告知用户）。两边按分句判定，必须同时满足「明确的屏幕指代（屏幕 / 显示器 / 桌面 / 全屏）」+「明确的查看动作」+「动作前没有否定词」，并排除代码块 / 引用块、过去时陈述（「我刚才看了一下屏幕」）与开关该能力本身的配置意图（「关闭查看屏幕功能」）。**分析已粘贴的内容不构成授权**：`代码 / 报错 / 文档 / 截图 / 页面` 这类对象不在屏幕指代范围内，因此「帮我分析下面粘贴的代码」不会触发截屏。扩展识别范围时直接调整该文件的正则即可，但不得放宽到「动词 + 宽泛对象」。
3. **采集与复用**：`src/core/screenViewRelay.ts` 的 `attachScreenFrameForLatestUserMessage` 在命中指令时就地为最新一条用户消息注入 `images` 负载，并要求待注入的消息与被识别的用户消息内容一致。复用缓存前必须先调用 `get_pet_display_id` 核验宠物当前所在显示器（`isScreenFrameReusable` 同时校验显示器标识与 90 秒有效期）：换屏、过期或查询失败一律重新采集，**不得只按时间复用**。采集是异步的，注入前会用 `isScreenViewEnabled` 再次确认授权——期间用户关闭该功能时本轮画面作废（`revoked`）、缓存置空并给出提示。采集失败只做轻提示，不阻断普通文字对话。
4. **关闭即作废 + 三重发送边界校验**：设置广播（`applySettings` / `syncPetContext`）在 `llm.screenViewEnabled` 变为 `false` 时立即清空前端画面缓存；发送边界 `send_llm_chat` 调用 `enforce_screen_view_authorization` 做三重校验——①开关仍开启；②**末条用户消息本身**是明确的查看请求；③图片只能挂在末条用户消息上。因此「采集完成后关掉功能」「历史某轮开过权限就把画面捎带出去」「旧消息上残留截图」都会被拦下。采集入口 `capture_pet_screen` / `get_pet_display_id` 也必须携带本轮用户消息原文（`requestText`），由后端 `screen_view::is_screen_view_request` 复核——**只靠前端把关不足以保护敏感能力**：只要 IPC 可达，绕过界面就能触发采集。
5. **后端实现**：`src-tauri/src/screen_capture.rs` 基于 Windows GDI（`GetDC` / `BitBlt` / `GetDIBits`）截取宠物所在显示器，帧尺寸受 `MAX_CAPTURE_PIXELS`（约 4K）保护，输出 base64 PNG；PNG 编码后若超出 `MAX_CAPTURE_PNG_BYTES`（3 MB，base64 约 4 MB）会按 80% 逐档等比降采样（不低于 `MIN_CAPTURE_EDGE` 640），因此 `ScreenCaptureResult.width/height` 返回的是**实际编码尺寸**而非显示器物理分辨率。整个采集在阻塞线程池执行，画面仅在内存中流转，**不写入磁盘**，也不会被写入 `<app_config_dir>`。
6. **请求转换与安全约束**：`src-tauri/src/llm.rs` 的 `build_single_message_value` 将携带图片的用户消息转换为 OpenAI 兼容的 `content` 数组（`text` + `image_url` 的 data URI）。仅允许 `image/png`、仅允许用户角色携带、单条最多 1 张、base64 需通过 `is_plain_base64` 字符集校验；图片字节不占用 64 KB 文本预算而受独立上限约束。携带图片时系统提示词会追加 `SCREEN_VIEW_INSTRUCTION`，约束模型只依据当前画面作答。新增图片格式或改变数量上限时，务必同步调整上述常量与校验。

### 5. Rust 后端模块职责与 Tauri 2 权限提醒

#### Rust 各模块职责

| 模块文件 | 核心职责 | 关键导出符号 |
| --- | --- | --- |
| `src-tauri/src/about.rs` | 关于页白名单外部链接跳转、GitHub 最新版本检查、启动后台静默自动下载与安装包本地落盘/拉起（SemVer 比较、Release URL/重定向白名单、256 MB 体积上限与单飞行状态机） | `resolve_about_link_url`、`open_about_link`、`is_newer_version`、`sanitize_release_url`、`AppUpdateCheckResult`、`AppUpdateState`、`AppUpdateStateSnapshot`、`get_app_update_state`、`check_app_update`、`download_app_update`、`launch_downloaded_update` |
| `src-tauri/src/assets.rs` | `petasset` 协议处理、URI 解码、路径防穿越与外置文件读取 | `decode_uri_path`、`sanitize_relative_asset_path`、`mime_type_for_path`、`resolve_external_file`、`handle_petasset_protocol` |
| `src-tauri/src/catalog.rs` | 运行期优先读取外置 `resources/petCatalog.json`（内置 JSON 兜底）并缓存；解析角色声明的专属功能归属 | `PetCatalog`、`PetCatalogEntry`、`PetCategoryEntry`、`PetThemeCatalog`、`init_catalog_from_app`、`pet_catalog`、`default_pet_id`、`is_valid_pet_id`、`resolve_pet_id`、`find_pet`、`pet_declares_feature`、`pet_feature_ids`、`default_system_prompt_for_pet`、`tray_tooltip_for_pet`、`pets_grouped_by_category` |
| `src-tauri/src/pet_features.rs` | 角色专属功能的静态注册表：功能标识、设置分区、字段类型与取值范围、默认值、补丁校验与合并策略 | `FieldKind`、`FeatureFieldSpec`、`PetFeatureSpec`、`PET_FEATURE_SPECS`、`find_feature`、`feature_ids`、`validate_patch`、`sanitize_values`、`merge_patch`、`default_values`、`resolved_values`、`resolved_for_pet` |
| `src-tauri/src/chat_history.rs` | 按角色隔离的 AI 聊天记录持久化（`<app_config_dir>/chat_history/<pet_id>.json`）：追加去重裁剪在同一临界区完成、原子写入、广播单调递增修订号；读取区分「文件不存在 / 读取失败 / 内容损坏」 | `ChatMessage`、`ChatHistoryChangedEvent`、`ChatHistoryAppendResult`、`ChatHistoryState`、`sanitize_pet_id`、`load_chat_history`、`save_chat_history`、`append_chat_messages`、`clear_chat_history` |
| `src-tauri/src/companion.rs` | 按角色隔离的陪伴档案与里程碑持久化（`<app_config_dir>/companion_profile.json`）：本地日期统计、好感成长与 5 阶等级/8 项里程碑、单调修订号广播、对话回合并发安全记账 | `CompanionState`、`CompanionProfileSnapshot`、`CompanionEventInput`、`get_companion_profile`、`record_companion_event`、`reset_companion_profile`、`record_chat_turn_internal` |
| `src-tauri/src/env_context.rs` | 系统环境联动（第二阶段）：独立 1.5s 后台线程读取 Windows 原生 SMTC 播放态与前景进程基名（不读窗口标题、不落盘、不发 AI；全屏游戏或开关关闭时零调用/静默），并按变更推送 `pet:env-context-changed` | `EnvContextSnapshot`、`MediaPlaybackSnapshot`、`EnvContextState`、`extract_process_basename`、`classify_foreground_process`、`compute_effective_snapshot`、`get_env_context_snapshot` |
| `src-tauri/src/game_compat.rs` | Windows 全屏/无边框游戏检测、`WS_EX_NOACTIVATE` 防抢焦点与游戏上方保活控制 | `is_borderless_fullscreen_rect`、`is_system_overlay_class`、`detect_fullscreen_game`、`set_window_no_activate`、`ensure_window_above_foreground` |
| `src-tauri/src/llm.rs` | OpenAI 兼容接口流式 SSE / 非流式 JSON 对话、多模态图片负载、请求取消、连通性测试与气泡摘要广播 | `ChatRequestMessage`、`ChatImagePayload`、`ChatDeltaEvent`、`LlmTestResult`、`LlmChatState`、`normalize_chat_completions_url`、`sanitize_error_message`、`summarize_reply_for_bubble`、`build_single_message_value`、`is_plain_base64`、`compose_screen_view_system_prompt`、`SCREEN_VIEW_INSTRUCTION`、`enforce_screen_view_authorization`、`send_llm_chat`、`cancel_llm_chat`、`test_llm_connection` |
| `src-tauri/src/screen_capture.rs` | 「查看屏幕」能力：Windows GDI 截取宠物所在显示器画面并编码为 base64 PNG（本机内存处理，不落盘；按字节预算自动降采样）；提供不采集画面的显示器标识查询供缓存校验 | `ScreenCaptureResult`、`CaptureError`、`MAX_CAPTURE_PIXELS`、`MAX_CAPTURE_PNG_BYTES`、`is_capture_size_allowed`、`format_display_id`、`current_display_id`、`base64_encode`、`capture_screen` |
| `src-tauri/src/secret.rs` | 敏感配置静态加密与脱敏：API Key 经 Windows DPAPI 以当前用户凭据加解密（加密失败拒绝落盘、不回退明文），损坏配置备份前剥离密钥字段 | `encrypt_secret`、`decrypt_secret`、`serialize_api_key`、`deserialize_api_key`、`redact_secret_fields` |
| `src-tauri/src/settings.rs` | 配置结构定义（含按角色隔离的 `petFeatures` / `petSystemPrompts` 与未知字段原样保留）、对外脱敏转换、增量补丁、结构迁移、参数归一化与原子落盘读写 | `SETTINGS_FILE_NAME`、`CURRENT_SCHEMA_VERSION`、`ShortcutBindings`、`ShortcutSettings`、`LlmSettings`、`PublicLlmSettings`、`AppSettings`、`PublicAppSettings`、`AppSettingsPatch`、`LlmSettingsUpdate`、`PetFeatureSettingsUpdate`、`SettingsPayload`、`resolve_persisted_position`、`resolve_settings_path`、`load_settings_from_disk`、`save_settings_to_disk` |
| `src-tauri/src/shortcuts.rs` | 基于 `tauri-plugin-global-shortcut` 的 6 项公共快捷键 + 按角色专属功能条件注册的像素形态（`togglePixelForm` / `togglePixelFlight`）与铃音祈福（`ringFrostBell` / `toggleFrostFocus`）快捷键共 10 项同步注册、冲突检测、暂停与动作分发 | `ShortcutStatusItem`、`ShortcutRuntimeState`、`sync_shortcuts`、`handle_shortcut_triggered`、`get_shortcut_statuses`、`set_shortcuts_paused` |
| `src-tauri/src/window_lifecycle.rs` | 设置与独立 AI 对话窗口异步创建、隐藏复用与直达导航，以及 `open_project_repository` 安全打开开源仓库（`https://github.com/CYMR-1/Desktop_Pet`） | `PROJECT_REPOSITORY_URL`、`open_project_repository`、`create_or_focus_settings_window`、`create_or_focus_chat_window` |
| `src-tauri/src/window_math.rs` | 无副作用几何算法：热区命中、多屏工作区夹紧、漫步步进、二维飞行步进、边缘接近判定、按轮廓贴边的停靠落位、锚定与菜单扩窗定位与贴边抖动抑制 | `InteractiveRect`、`PhysicalBounds`、`is_point_in_rects`、`visual_rect_physical`、`clamp_position_to_work_area`、`compute_walk_step`、`DockSide`、`DockSnapResult`、`compute_dock_snap`、`detect_near_edge`、`compute_walk_step_by_window`、`MoveStepResult`、`compute_move_step`、`compute_content_center_range`、`compute_anchored_resize_position`、`EDGE_SNAP_TOLERANCE_PX`、`MenuPanelSide`、`compute_menu_resize_position`、`should_apply_position_change`、`is_correction_sane`、`visual_correction_to_work_area` |
| `src-tauri/src/lib.rs` | 组合根：应用状态、窗口来源校验、设置分区归一化、命令注册与测试（生命周期→`window_lifecycle.rs`、运动→`motion.rs`、位置→`position.rs`、尺寸→`window_size.rs`、设置提交→`settings_commit.rs`、设置命令→`settings_commands.rs`、交互命令→`interaction_commands.rs`、热区轮询→`hit_test.rs`、托盘→`tray.rs`） | `PetWindowState`、`WalkStepResult`、`ensure_window_label`、`normalize_settings_section`、`resolve_settings_section_for_pet`、`reconcile_game_compat_state`、`compute_main_window_logical_size`、`run`；具体命令实现分属子模块（`motion::*`、`settings_commands::*`、`interaction_commands::*`、`menu_panel::*`、`rects::*`、`window_lifecycle::*`、`about::*`） |

#### Tauri 2 规范与安全策略提醒

- **按窗口拆分最小权限**：已按窗口职责将 capability 拆分为 `src-tauri/capabilities/main.json`（主宠物窗口，含拖拽与置顶查询）、`settings.json`（设置窗口）、`chat.json`（AI 对话窗口）与 `menu.json`（独立右键菜单弹窗）。后续若新增窗口操作、全局快捷键、文件读写或网络能力，必须按 **Tauri 2** 规范优先使用官方插件（`@tauri-apps/plugin-*`），在 `src-tauri/src/lib.rs` 注册插件与窗口来源校验，并在对应窗口的 capability 文件中声明最小权限。
- **生产 CSP 与严禁 Tauri v1 用法**：`src-tauri/tauri.conf.json` 已启用严格的 `app.security.csp` 策略（放行 `petasset` / `ipc` 等必需协议并禁用内联脚本与外域连接）；禁止使用 Tauri v1 `allowlist` 或导入 `appWindow`，窗口操作统一使用 `@tauri-apps/api/window` 的 `getCurrentWindow()`。
- **流式对话的收尾必须双通道**：`chat` 窗口发起的对话会同时向请求窗口（`pet:chat-delta`）与桌面气泡（`pet:chat-bubble-stream`）推送内容。**任何**终止路径（正常结束、读取断流、SSE 解析失败、接口返回错误、180 秒总超时、用户取消）都必须给两个通道各发一次 `done=true`（可带 `error`），且同一 `request_id` 只发一次终止事件。后端统一用 `finish_chat_stream_once` 收尾，前端气泡用 `src/core/bubbleMirror.ts` 的 `reduceBubbleMirror` 纯函数管理状态转移，避免气泡卡在「正在生成」。新增流式分支时不要只调 `emit_chat_delta`。
- **会话历史的并发提交**：气泡窗口与独立对话窗口共用同一份角色历史，**禁止**再「前端读取整份 → 追加 → 提交整份快照」（两端读到同一快照时最后一次保存会覆盖另一端消息）。统一调用 `append_chat_messages` 命令：后端在**同一临界区**内完成「读当前文件 → 按消息 id 去重 → 裁剪到 60 条/1 MB → 原子写盘 → 递增 revision → 广播完整记录」。广播事件带 `revision`（进程内按角色单调递增），两端口径一致并以修订号丢弃乱序到达的旧广播；清空同样在同一临界区内完成，因此排队中的迟到写入只会写入自身消息，不会复活已清空的记录。注意 revision 是进程内状态，重启后从 1 重新计数，前端不要跨进程比较大小。
- **聊天记录读取的三种结果必须区分**：`load_chat_history_from_path` 现在返回 `Result`——文件不存在 → `Ok(空)`（首次使用，正常）；IO/权限/被占用 → `Err(可读原因)`，前端要提示「读取失败」而**不能**当成空历史渲染；内容损坏 → 先备份为 `<pet_id>.json.corrupt`，**确认备份文件存在且长度一致后**才删除原文件，再按空记录继续；备份失败则保留原文件并返回错误。发送/回复落盘失败时必须保留用户输入草稿并显示原因。
- **用户数据本机目录持久化与密钥安全**：所有敏感配置（如 `apiKey`）与用户个人数据（AI 聊天记录 `chat_history/<petId>.json`、自定义资源等）一律保存在本机 `%APPDATA%` 下的应用目录，严禁写入项目目录或仅依赖易失的 WebView2 `localStorage`；`apiKey` 落盘前经 `src-tauri/src/secret.rs` 使用 Windows DPAPI（`CryptProtectData`，当前用户凭据）加密为 `dpapi:v1:<base64>`，读取时自动解密并兼容历史明文配置，配置损坏需要保留备份时先剥离密钥字段；后端对外仅返回脱敏后的 `PublicLlmSettings`（`hasApiKey`）且不向前端回传明文密钥；大模型远程接口强制要求 `https://`（仅本机环回地址允许 `http://`），严禁将密钥硬编码到仓库代码中。

### 6. 设置提交顺序与系统副作用补偿（开机自启）

设置写盘不是单一动作，`mutate_and_commit_settings`（`src-tauri/src/settings_commit.rs`）里同时有「改 Windows 注册表自启项」与「原子写 `settings.json`」两个副作用。**顺序与补偿规则**：

1. 先执行系统自启切换（`set_autostart_enabled`）；
2. 再原子落盘配置（`save_settings_to_disk`）；
3. 落盘失败时把系统自启**补偿回原值**，并返回可读错误说明「已恢复原状态」；
4. 补偿也失败时**回读** Windows 实际自启状态并把实际值写进错误文案（`未知（读取失败）` 也如实呈现），绝不能宣称已恢复；
5. 系统自启切换本身失败时**一律不落盘**，避免内存/磁盘/系统三者不一致。

这套编排被抽成纯函数 `commit_autostart_then_save`（闭包参数化），因此「配置写入失败」的启用与禁用两个方向都能用单测覆盖，不需要真的破坏本机注册表。后续若新增其它系统副作用（托盘、快捷键、计划任务），请沿用同一模式：先做可回滚副作用、失败后补偿、补偿失败则回读并如实报告。

### 7. 角色轮廓（alpha 遮罩）的采样与缺失处理

命中与碰撞的基准是**角色当前可见帧**的 alpha 轮廓，任何回退到「贴图矩形 / 整块窗口」的做法都会把透明留白当成实体（看不见的地方也能点、贴边停在留白上）。

1. **按动静区分的可见帧采样**：`src/core/petHitMask.ts` 的 `watchPetImageAlphaMask` 通过 `animated` 参数区分静态图与动态图——**静态 WebP / PNG**（`animated: false`）在图片就绪后仅采样**一次**即止、不挂任何轮询定时器；**动态 WebP**（`animated: true`）将采样边长上限降至 `DYNAMIC_SAMPLE_EDGE`（168px），并以 `IMAGE_MASK_SAMPLE_MS`（150ms）节流定时器持续跟随当前帧（替代全量固定高频轮询），配合 `isSameAlphaMask` 去重，帧间边界不变时不上报（实测动态 WebP 逐帧边界确实会变化，如胡桃 `walk.webp` 左边界在 27–68 像素间浮动）。`.webm` 仍由 `watchPetVideoAlphaMask` 随 `requestVideoFrameCallback` 解码帧采样。
2. **贴图元素必须按 CORS 方式加载（关键）**：`petasset` 是独立源，`PetSprite` 里的 `<img>` / `<video>` **都必须**写 `crossOrigin="anonymous"`（且 `crossOrigin` 要排在 `src` 之前，浏览器才会按 CORS 模式请求；协议侧已返回 `Access-Control-Allow-Origin: *`）。缺少该属性时贴图会污染画布，`getImageData` 抛错 → alpha 轮廓永远采样失败，表现为**行走时角色原地踏步、点击与撞边全部失效**（曾真实发生）。
3. **失败不缓存、允许重试**：采样失败（画布未就绪、临时解码失败）返回 `null`，调用方**不得把 `null` 写进轮廓缓存**；监视器会在下一帧继续重试，恢复后自动重新上报。切图时还会用 `loadPetAlphaMask`（自建 crossOrigin 图片，已知可用）先取一份静态轮廓兜底，避免逐帧采样还没出结果时完全没有轮廓。
4. **缺失时只暂停「依赖轮廓的动作」，不冻结移动**：轮廓缺失时前端上报 `update_pet_visual_bounds(null)` 作废后端缓存、且不把贴图矩形当热区；后端 `step_pet_walk` 仍按 `compute_walk_step_by_window` **继续移动**（整窗外框夹紧工作区，`hit_edge` 恒为 false），撞边判定与停靠贴边这类轮廓级动作暂停。**禁止**用客户区或贴图矩形代替轮廓做撞边判定，也**禁止**让缺轮廓直接停掉漫步（会表现为宠物永远不动）。

### 8. 端到端验证（无头浏览器与真机）

`scripts/verify/cdp-e2e.mjs` 是一个**零第三方依赖**的 CDP 客户端（只用 Node 内置 `WebSocket` 与 `fetch`），
支持三种场景，用于在没有单元测试覆盖的地方做真实验证：

| 场景 | 运行方式 | 覆盖内容 |
| --- | --- | --- |
| `settings-preview` | `npm.cmd run dev` 后连 headless Edge/Chrome | Studio 9+1 分区渲染（9 公共工作区 + 专属功能）、侧栏折叠收起/展开与图标尺寸检查、关于页与近期更新弹窗、全局快速搜索定位、旧深链别名兼容（`window`）与 `about` 直达、窄屏 `660×480` 展开与收起态侧边栏独立滚动不裁切、开关写入 `localStorage` 的两层结构 |
| `feature-isolation` | 同上 | **角色专属设置的隔离闭环**：改 → 切角色分区消失且配置保留 → 切回恢复且取值保留 |
| `pet-preview` | 同上 | 浏览器预览模式下主窗口 `data-window="pet"` 与宠物贴图元素渲染 |
| `real-runtime` | release 构建 + WebView2 远程调试 | 真实 IPC：配置迁移、目录版本、查看屏幕三重授权、窗口来源校验、当前角色投影与 Studio 设置页导航 |

```powershell
# 1) 无头浏览器（先起 Vite，再用 headless Edge 开 CDP）
npm.cmd run dev
& "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new `
    --remote-debugging-port=9222 --user-data-dir="$env:TEMP\cdp-profile" about:blank
node scripts\verify\cdp-e2e.mjs --scenario feature-isolation --reset `
    --url "http://localhost:1420/?window=settings" --port 9222

# 2) 真机：release 构建 + WebView2 远程调试
npm.cmd run tauri -- build --no-bundle
$env:DESKTOP_PET_WEBVIEW_ARGS = "--remote-debugging-port=9333"
node scripts\verify\cdp-e2e.mjs --scenario real-runtime --port 9333
```

**必须知道的两条限制**（都是 WebView2 自身的约束，不是应用缺陷）：

1. wry 在未显式配置时会写入自己的默认 `additional browser arguments`，**会屏蔽**
   `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 环境变量。因此真机验证走
   `app.windows[].additionalBrowserArgs`（临时改配置）+ `DESKTOP_PET_WEBVIEW_ARGS`
   （代码内两个窗口读取同一环境变量，默认关闭），两者必须逐字一致。
2. WebView2 要求**同一进程内所有 WebView 的 environment options 完全一致**，否则第二个
   WebView 会以 `HRESULT(0x8007139F)` 失败。开启远程调试后 Tauri 创建的设置/对话窗口
   可能因此无法创建，脚本会把相关断言标记为 `SKIP`，这部分改用 Rust 单测覆盖
   （`pet_feature_patch_*`、`screen_view::tests`）。
3. **真机验证会写入用户真实配置**：跑之前务必备份
   `%APPDATA%\<identifier>\settings.json`，跑完恢复；脚本里的合法写入断言会真实落盘。

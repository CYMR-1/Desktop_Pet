# AGENTS.md

## 1. Project Overview
这是一个基于 **Tauri 2** 构建的 **Windows 轻量级桌面宠物（Desktop Pet）** 应用。
核心特性：无边框透明置顶窗口、像素级 Alpha 轮廓命中与鼠标穿透、多形态与解耦状态机、Windows 游戏兼容保活、系统托盘与全局快捷键、Studio 7+1 独立设置工作台，以及支持流式响应与授权「查看屏幕」的多模态 AI 对话。

## 2. Tech Stack
- **桌面端框架**: Tauri 2.x（Rust 后端：`tauri` 2 + `tray-icon` / `image-png`；官方插件 `autostart` / `global-shortcut` / `single-instance`；`reqwest` 0.13 固定使用 Windows 原生 `native-tls` Schannel）
- **前端框架**: React 19 + TypeScript + Vite 8 + Vitest 5
- **目标平台**: Windows 桌面端为主目标（原生依赖 Win32 GDI 截屏、DPAPI 加密、`WS_EX_NOACTIVATE` 与 `HWND_TOPMOST` 游戏兼容等）
- **美术资源格式**: 外置化 **WebP**（静态图与动态 WebP）+ 可选带 alpha 通道的 **WebM**（VP9 + `yuva420p` 长循环或形态过渡），桌面端通过 `petasset://` 自定义协议（`http://petasset.localhost/`）按需加载

## 3. Strict Tauri 2 Rules (CRITICAL)
在生成或修改代码时，**必须严格遵守当前项目的 Tauri 2 规范，严禁混用 Tauri v1 语法**：
- **按窗口最小权限声明**: 权限按窗口拆分为 `src-tauri/capabilities/main.json`、`settings.json`、`chat.json`（**本项目不存在 `default.json`，严禁使用 Tauri v1 `allowlist`**）。其中无边框 `settings` 窗口额外声明了 `core:window:allow-start-dragging`、`core:window:allow-minimize`、`core:window:allow-toggle-maximize` 与 `core:window:allow-is-maximized`。新增窗口命令或插件能力时，须同步在对应窗口的 capability 文件声明最小权限，并在 Rust 命令入口通过 `ensure_window_label` 校验调用窗口。
- **窗口 API**: 前端控制窗口必须从 `@tauri-apps/api/window` 导入 `getCurrentWindow()`（严禁使用 v1 `appWindow`），并统一经 `src/core/windowController.ts` 封装与浏览器预览降级。
- **配置文件**: `src-tauri/tauri.conf.json` 遵循 Tauri 2 Schema（`$schema: "https://schema.tauri.app/config/2"`，主窗口配置位于 `app.windows`，CSP 位于 `app.security.csp`，外置目录位于 `bundle.resources`）。
- **插件与平台特性**: 官方插件（`tauri-plugin-autostart`、`tauri-plugin-global-shortcut`、`tauri-plugin-single-instance`）须在 `src-tauri/src/lib.rs` 注册。当前主目标为 Windows，未启用 `macos-private-api`（若未来扩展 macOS 透明窗口，再在 `tauri.conf.json` 开启 `app.macOSPrivateApi` 并在 `Cargo.toml` 启用 `macos-private-api` feature）。
- **外置资源与自定义协议**: `src-tauri/src/assets.rs` 注册 `petasset` 协议，生产态读取 `<exe_dir>/resources/`（由 `bundle.resources` 外置 `petCatalog.json` 与 `pets/`），开发态回退 `src/assets/`；Vite dev/preview 由 `vite.config.ts` 中间件 `/__pet_assets__/` 代理。`petasset` 响应须带 `Access-Control-Allow-Origin: *`，以允许 canvas 跨域采样 alpha。

## 4. Desktop Pet Architecture & Invariants
开发与重构时必须守住以下核心架构与不变量（细则见 `docs/EXTENDING.md`）：

- **单一目录数据源与一致性校验**:
  - `src/core/petCatalog.json` 为前后端唯一目录数据源，统一声明 `catalogVersion`、`defaultPetId`、分类与角色元信息（含 `features` 归属、`theme`、`walkNaturalFacing`、`defaultSystemPrompt`）。
  - 前端 `src/core/petRegistry.ts` 合并 `src/core/pets/*.ts`；后端 `src-tauri/src/catalog.rs` 运行期优先读取外置 `resources/petCatalog.json`（开发态回退 `src/core/petCatalog.json`，兜底内置 JSON）。
  - 启动通过 `get_pet_catalog_version` 校验前后端目录版本一致；若不一致，`src/core/petFeatures.ts`（`setCatalogConsistent`）会停用角色专属功能。
- **Alpha 命中检测与单布局盒不变量**:
  - `src/core/petHitMask.ts` 负责提取当前可见帧 alpha 网格（静态图单次采样，动态 WebP 按 150ms 节流采样，`.webm` 随 `requestVideoFrameCallback` 采样）。`PetSprite.tsx` 中 `<img>` / `<video>` **必须**设置 `crossOrigin="anonymous"` 且位于 `src` 之前。
  - **单布局盒规则**：`src/core/overlayLayout.ts`（`measureLayoutBox` 基于 `offsetLeft/Top/Width/Height`）是计算命中热区（`update_interactive_rects`）、角色轮廓（`update_pet_visual_bounds`）与可见内容并集（`update_window_content_bounds`）的唯一坐标口径；**禁止**在组件内用 `getBoundingClientRect()` 另算一遍（会把呼吸/弹跳/视线 `--gaze-x/y` 等 CSS 变换算入，引起每帧抖动和漂移）。
  - 坐标夹紧由 `window_math.rs` / `position.rs` / `motion.rs` 仅叠加越界位移量完成；窗口尺寸或 DPI 变更后通过 `LayoutKey` 作废旧坐标等待重报；同一时刻只允许一个控制器（拖拽 / 漫步 / 像素飞行）修改窗口坐标；右键菜单通过 `menu_panel.rs` + `menuLayout.ts` 仅水平原子扩窗（`set_window_bounds_atomic`），绝不改变窗口高度。
- **解耦行为状态机与形态系统**:
  - `src/core/usePetStateMachine.ts` 与渲染层 `src/components/PetSprite.tsx` 完全解耦：
    - 基础状态：`idle`、`walk`、`drag`、`happy`、`sleep`、`angry`；
    - 待机微动作与交互：`yawn`、`stretch`、`look`、长按 500ms 摸头 `pat`；
    - 角色专属彩蛋态：胡桃 `cool` / `surprised`、奥黛塔 `snowman`（通过 `resolveMicroActionPool` 按角色实际 `assets` 过滤，缺素材绝不抽中）；绯雪专属仪式态 `bell`（由「铃音祈福」触发，`triggerBellRitual`）；
    - 四段贴边停靠：`dock`（`edgeDocking.ts` 支持 `bounce` / `dock` / `random`；`dockSegments` 支持 `appear → stay → blink → vanish` 交替播放）；
    - 形态、飞行与角色专属功能：`PetForm`（`human` / `pixel`）与 `PetState` 解耦建模（如爱弥斯 `pixel-form`），含单次过渡片段（`singleShot: true`）、`pixelFormLayout.ts` 布局尺寸标定（按 `bodyHeight` 与 `neck` 对位，禁用 `transform` 缩放）、`bodyBox` 本体盒及 `flightController.ts` + `step_pet_move` 飞行；绯雪专属「铃音祈福 · 未来之什一」（`frost-bell`，`frostBell.ts` + `useFrostBell.ts`，含 `bell.webp` 摇铃仪式、20 签每日护符、凝霜守望专注计时与霜樱光效）。
- **多窗口架构与样式隔离**:
  - `src/main.tsx` 按 `?window=settings` / `?window=chat` 路由懒加载三窗口并注入 `html[data-window="pet" | "settings" | "chat"]` 样式作用域。
  - `main`（`pet`）：默认 `decorations: false`、`transparent: true`、`alwaysOnTop: true`、`skipTaskbar: true`、`shadow: false`，`global.css` 保持透明基底与 `overflow: hidden`；承载主宠物、`PetContextMenu.tsx` 及桌面胶囊气泡直聊（`SpeechBubble.tsx` + `bubbleMirror.ts` / `useBubbleChatMirror.ts`）。
  - `settings`：无边框 Studio 7+1 独立设置工作台（默认 `decorations: false`、`960×620`、`min_inner_size 920×540`；`pets`、`appearance`、`behavior`、`llm`、`shortcuts`、`general`、`about` 7 大公共工作区 + 按角色动态插入 `feature:<id>` 专属分区）。`SettingsHeader.tsx` 与 `SettingsSidebar.tsx` 支持背景拖拽、双击最大化及最小化/最大化/关闭自绘窗口按钮；支持 `settingsTheme`（`"system" | "dark" | "light"`，经 `src/core/settingsTheme.ts` 解析并同步 `html[data-theme]` 与 `.settings-shell[data-theme]`，由 `tokens.css` 语义变量驱动双色主题）、顶部居中浮动保存状态浮层（`.settings-top-toast-stack` 内的 `.settings-save-popup` 与 `.settings-toast`）、可折叠侧边导航轨、放大分区图标、`Ctrl+K` 全局搜索与三通道保存引擎 `settingsSaveEngine.ts`；新增专属功能需同步 `petCatalog.json`、`pet_features.rs`、`petFeatures.ts` 及可选 `featureExtensions.tsx`。
  - `chat`：独立 AI 对话窗口（`ChatWindow.tsx` + `chat.css`），与桌面气泡直聊共用 `chat_history/<petId>.json` 实时双向同步。
  - `window_lifecycle.rs` 规定 `settings` / `chat` 必须经 `spawn_blocking` 异步互斥创建，关闭按钮仅执行 `hide()` 复用，规避 Windows WebView2 同步死锁与销毁卡死。
- **Windows 游戏兼容与全局快捷键**:
  - `game_compat.rs` + `hit_test.rs`（60ms 热区轮询 + 900ms 全屏检测 + 480ms 置顶保活）维护 `WS_EX_NOACTIVATE` 防抢焦点（仅菜单或气泡聊天展开时临时取消），支持 `overlay`（`HWND_TOPMOST` + 全穿透 + 1.5s 节流保活）、`passthrough`、`hide` 三种策略并联动暂停漫步/自主形态切换。
  - `shortcuts.rs` 基于 `tauri-plugin-global-shortcut` 注册 6 项公共快捷键与按当前角色专属功能条件注册的专属快捷键（像素形态 `togglePixelForm` / `togglePixelFlight`，铃音祈福 `ringFrostBell` / `toggleFrostFocus`）。
- **配置安全、DPAPI 加密与「查看屏幕」授权边界**:
  - 本地配置（`settings.json`，当前 `schemaVersion = 3`，含按角色隔离的 `petFeatures` 与 `petSystemPrompts`）与对话历史（`chat_history/<petId>.json`，`append_chat_messages` 临界区去重合并）均原子落盘于 `%APPDATA%\com.cymr.desktop-pet\`，严禁写入仓库目录或仅靠易失 `localStorage`。
  - `src-tauri/src/secret.rs` 使用 Windows DPAPI（`CryptProtectData`）将 `llm.apiKey` 加密为 `dpapi:v1:<base64>`；加密失败拒绝落盘，损坏备份先剥离密钥，对外仅返回脱敏 `PublicLlmSettings.hasApiKey`；远程 LLM 地址强制 `https://`（仅本机环回允许 `http://`）。
  - 「查看屏幕」默认关闭（`llm.screenViewEnabled = false`）；`src-tauri/src/screen_view.rs`（权威）与 `src/core/screenView.ts` 保持同源分句判定（必须同时含明确屏幕指代与查看动作且无否定词，排除代码块/引用块/过去时/开关意图）；`capture_pet_screen` 与 `get_pet_display_id`（仅限 `main` / `chat`）须携 `requestText` 由后端复核，`llm.rs` 在发送边界做三重校验；`screen_capture.rs` 通过 Windows GDI 内存采集编码 base64 PNG（不落盘），前端缓存 90 秒且复用前必须核验显示器 ID 与当前角色一致。
- **美术资源与素材规范**:
  - **正式资源强制 WebP / WebM**：凡项目实际运行、前端引用或随包发布的所有图片与视频资源（包括但不限于 `src/assets/pets/<pet-id>/` 及其他界面/角色媒体资源），**图片与动图一律使用 `.webp`**（静态图与动态 WebP），**视频与长循环透明动画一律使用 `.webm`**（带 alpha 通道采用 VP9 + `yuva420p`）；**严禁**将 PNG / JPG / JPEG / GIF / BMP / MP4 / MOV 等其他格式直接作为项目运行时资源入库或被代码引用（仅 Tauri 打包与应用/托盘必需的 `src-tauri/icons/` 图标例外）。
  - **格式转换工具**：PNG / GIF 转 WebP 统一使用 `.venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py`；长循环透明视频统一转为 VP9 + `yuva420p` `.webm`。
  - **暂存素材隔离**：根目录 `素材/` 已通过 `.gitignore` 排除，仅用于本地原始素材收集与参考（可保留原始格式），不得提交入库，也不得被项目代码直接引用；接入项目正式使用前必须先转换为 `.webp` 或 `.webm` 并迁入正式资源目录。

## 5. Project Structure
- `src/` — 前端源码
  - `src/main.tsx` / `src/App.tsx` — 多窗口懒加载路由（`?window=settings` / `?window=chat`）与桌面宠物主舞台
  - `src/components/` — `PetSprite.tsx`、`SpeechBubble.tsx`、`PetContextMenu.tsx`、`PetGallery.tsx`、`SettingsWindow.tsx`、`ChatWindow.tsx`、`ShortcutRecorder.tsx`
  - `src/components/settings/` — Studio 设置工作台（`store/`、`primitives/`、`chrome/`、`registry/`、`panels/` 含 `AboutPanel.tsx`、`styles/` 含 `about.css`、`shortcutItems.ts`）
  - `src/core/` — 核心模块与 Vitest 单测（`*.test.ts`）
    - 目录与资源：`petCatalog.json`、`pets/`（`hutao.ts` / `odette.ts` / `aemeath.ts` / `hiyuki.ts` / `index.ts`）、`petRegistry.ts`、`assetUrl.ts`、`types.ts`
    - 状态与运动：`usePetStateMachine.ts`、`petTiming.ts`、`petGesture.ts`、`edgeDocking.ts`、`flightController.ts`、`pixelFormLayout.ts`、`useCursorLook.ts`、`proactive.ts`、`useProactiveChat.ts`、`frostBell.ts`、`useFrostBell.ts`
    - 布局与通信：`petHitMask.ts`、`overlayLayout.ts`、`menuLayout.ts`、`windowController.ts`、`settingsTheme.ts`、`features.ts`、`petFeatures.ts`、`aboutChangelog.ts`
    - 对话与看屏：`chatHistory.ts`、`bubbleMirror.ts`、`useBubbleChatMirror.ts`、`screenView.ts`、`screenViewRelay.ts`
  - `src/assets/pets/` — 角色外置美术资源（`aemeath/`、`hiyuki/`、`hutao/`、`odette/`）
  - `src/styles/` — `global.css`（主窗口透明基底与桌面气泡）、`chat.css`（AI 对话窗口）
- `src-tauri/` — Rust 后端与打包配置
  - `src-tauri/src/` — `main.rs`、`lib.rs`（组合根与插件/协议/命令注册）、`assets.rs`、`catalog.rs`、`pet_features.rs`、`settings.rs`、`settings_commands.rs`、`settings_commit.rs`、`secret.rs`、`chat_history.rs`、`llm.rs`、`screen_capture.rs`、`screen_view.rs`、`game_compat.rs`、`hit_test.rs`、`rects.rs`、`menu_panel.rs`、`motion.rs`、`position.rs`、`window_math.rs`、`window_size.rs`、`window_lifecycle.rs`、`about.rs`、`shortcuts.rs`、`tray.rs`、`interaction_commands.rs`
  - `src-tauri/capabilities/` — 按窗口拆分的最小权限：`main.json`、`settings.json`、`chat.json`
  - `src-tauri/icons/` — Windows 应用与托盘图标
  - `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json` — Rust 依赖与 Tauri 2 配置
- `scripts/` — 构建、素材与验证脚本
  - `scripts/assemble-portable.mjs` — 多文件便携目录与 ZIP 压缩包组装
  - `scripts/convert_pet_assets_to_webp.py` — PNG / GIF → WebP 转换脚本（`.venv` + Pillow）
  - `scripts/verify/cdp-e2e.mjs` — 零依赖 CDP 端到端验证脚本（`settings-preview` / `feature-isolation` / `pet-preview` / `real-runtime`）
- `docs/` — `docs/EXTENDING.md`（扩展开发指南）
- `.github/` — `.github/workflows/release.yml`（Windows 发版门禁与打包流程）及 `.github/scripts/extract-release-notes.mjs`
- `AGENTS.md` — 项目开发架构、规范与发版约定文档（纳入 Git 版本管理，随架构与流程变更同步维护）
- `CHANGELOG.md` — 按 SemVer 维护的版本变更日志（`extract-release-notes.mjs` 提取源）
- `素材/` — 本地临时素材投放目录（`.gitignore` 排除，不入库）

## 6. Common Commands & Verification Gates
Windows PowerShell 下推荐使用 `npm.cmd`；`.github/workflows/release.yml` 发版门禁会顺序执行构建、Vitest、Clippy 与 Cargo 测试：

```powershell
# 安装前端依赖（首次拉取或缺少 node_modules 时必跑，否则 tauri 命令不可用）
npm.cmd install

# 启动桌面端开发模式（Vite 端口 1420 + Tauri 热更新）
npm.cmd run tauri dev

# 前端类型检查与生产构建（tsc --noEmit && vite build）
npm.cmd run build

# 前端单元测试（Vitest 发布门禁）
npm.cmd test

# Rust 静态检查（零告警门禁）
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 打包 Windows NSIS 安装程序（输出至 src-tauri/target/release/bundle/nsis/）
npm.cmd run build:win

# 组装多文件便携目录与 ZIP（依赖已产出的 Release 可执行文件）
npm.cmd run build:portable

# 素材转换：PNG / GIF → WebP（单次动画加 --loop 1，缺失帧时长加 --fps 30）
.venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py <输入> <输出>.webp --quality 90

# CDP 端到端验证（headless Edge/Chrome 预览 或 真机 WebView2）
node scripts/verify/cdp-e2e.mjs --scenario feature-isolation --reset --url "http://127.0.0.1:1420/?window=settings" --port 9222
```

> 运行 `cdp-e2e.mjs --scenario real-runtime` 前请先备份 `%APPDATA%\com.cymr.desktop-pet\settings.json`，该场景会真实读写用户配置。

## 7. GitHub Release Workflow

### 7.1 版本号规则 (SemVer)
- 遵循语义化版本规范 `vMAJOR.MINOR.PATCH`（如 `v0.17.1` / `v1.2.3`）：
  - `patch`：修复 Bug、微小调整、文档更新。
  - `minor`：向下兼容的新功能。
  - `major`：破坏性变更或不兼容的架构调整。
- 若用户未明确指定升级类型，先根据当前 `git diff` / 最近 commit 判断并给出建议，确认后再修改。

### 7.2 需要同步更新版本号的文件
所有版本声明必须保持一致，且与目标标签去掉 `v` 前缀后完全相同（CI 会强制校验 `package.json` 的 `version` 与目标标签一致，不一致直接失败）：
- **配置文件与锁文件**：`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。
- **代码中的默认/回退版本常量与单测**：`src/core/windowController.ts`（`PREVIEW_APP_VERSION` / 浏览器预览降级 `appVersion`）、`src/components/settings/store/settingsSaveEngine.ts`（`defaultAppVersion` 默认值）及对应单测 `src/components/settings/store/settingsSaveEngine.test.ts`、`src/core/aboutChangelog.test.ts`。
- **变更日志**：`CHANGELOG.md`（在顶部补充 `## [vX.Y.Z] - YYYY-MM-DD` 章节，按 `Added`（新增）/ `Changed`（变更）/ `Fixed`（修复）分类记录本次更新；`.github/scripts/extract-release-notes.mjs <tag> [output-file]` 会精准提取该章节并追加与上一 `v*` 标签的 compare 链接，缺失对应章节时回退读取 git 非合并提交日志）。

### 7.3 标准发布步骤
1. **安全检查**：运行 `git status` 和 `git diff`，确认工作区干净（保留用户无关未提交内容），且没有 `.env`、API Key / 密钥、本地临时目录（如 `素材/`）或大体积构建产物被纳入提交。
2. **更新版本与日志**：同步修改 7.2 所列版本号文件，更新 `CHANGELOG.md` 及相关项目文档（如 `README.md`、`docs/EXTENDING.md`、`AGENTS.md`）。
3. **本地发版门禁检查（与 CI 一致）**：顺序运行 `npm.cmd run build`、`npm.cmd test`、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`、`cargo test --manifest-path src-tauri/Cargo.toml`（可选运行 `node .github/scripts/extract-release-notes.mjs vX.Y.Z` 预览发布说明）；任一测试或构建失败立即中止发布流程并向用户报告错误。
4. **提交变更**：使用中文提交信息，格式为 `chore(release): 发布 vX.Y.Z`。
5. **创建标签**：使用附注标签（Annotated Tag），命令为 `git tag -a vX.Y.Z -m "发布 vX.Y.Z"`。
6. **推送前确认**：展示即将推送的**目标分支、commit 列表、新版本号及 Tag 名称**，等待用户明确回复确认。
7. **执行推送**：获得确认后，运行 `git push origin <branch> --follow-tags`（自动触发 GitHub Actions 发版工作流）。

### 7.4 GitHub Actions 自动发版流水线（`.github/workflows/release.yml`）
- Workflow 名 `Release Windows Installer`，共用单个 `release-windows` job（`windows-latest`、Node 24、Rust `stable` + `clippy`、`permissions: contents: write`）。
- **两种触发入口**：
  - **推送 `v*` 标签**：自动执行门禁、打包并发布 GitHub Release。
  - **手动 `workflow_dispatch`**：填写已有 `tag` 时检出该标签、校验版本号并上传产物至对应 Release；留空 `tag` 时仅跑门禁与打包并上传为 7 天保留期 Workflow Artifact（`desktop-pet-windows-nsis`），不创建或修改 Release。
- **流水线步骤与交付产物**：`actions/checkout@v6`（`fetch-depth: 0`）→ 版本与标签一致性校验（仅标签触发或填写 `tag` 时）→ 安装 Node 24（`actions/setup-node@v6`）与 Rust 工具链/缓存（`dtolnay/rust-toolchain@stable`、`swatinem/rust-cache@v2`）→ `npm ci` → `npm run build` → `npm run test` → `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → `cargo test --manifest-path src-tauri/Cargo.toml` → `npm run build:win`（`src-tauri/target/release/bundle/nsis/*-setup.exe`）→ `npm run build:portable`（`src-tauri/target/release/DesktopPet-<version>-win-x64.zip`）→ `actions/upload-artifact@v6`（`desktop-pet-windows-nsis`，保留 7 天，`if-no-files-found: error`）→ 提取发布说明（`node .github/scripts/extract-release-notes.mjs "$env:TARGET_TAG" "release-notes.md"`）→ `softprops/action-gh-release@v2`（仅标签触发或填写 `tag` 时；`name: Desktop Pet <tag>`，`generate_release_notes: false`，`fail_on_unmatched_files: true`）。

### 7.5 安全红线（禁止事项）
- **禁止**在未经用户明确确认的情况下直接执行 `git push`（或擅自打标签、触发远端发版）。
- **禁止**使用 `git push --force` 或覆盖已发布的远程 Tag。
- 测试或构建失败时，**立即中止**发布流程并向用户报告错误。

## 8. Agent Workflow Rules
1. **门禁先行、分步推进**: 每次修改独立模块后，至少确认 `npm.cmd run build`、`npm.cmd test`、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` 与 `cargo test --manifest-path src-tauri/Cargo.toml` 全部通过后再进入下一步。
2. **严守最小改动与几何不变量**: 修改透明窗口、拖拽、漫步、飞行或菜单展开时，必须复用 `overlayLayout.ts`（`measureLayoutBox`）与 `window_math.rs` / `position.rs` 的夹紧与原子扩缩逻辑，不得破坏已有窗口行为。
3. **多端契约与权限同步**:
   - 新增 npm / Rust 依赖或原生能力时，同步在 `src-tauri/capabilities/<window>.json` 声明最小权限并更新窗口来源白名单。
   - 新增宠物角色、专属功能、设置分区或看屏规则时，严格遵循 `docs/EXTENDING.md` 同步前后端单一数据源与校验表（`petCatalog.json`、`pet_features.rs`、`petFeatures.ts`、`screen_view.rs` / `screenView.ts`、`normalize_settings_section`）。
4. **安全与隐私红线**: 严禁硬编码 API Key；严禁绕过 DPAPI 加密、远程 `https://` 校验或「查看屏幕」后端授权与窗口白名单。
5. **正式图片与视频资源格式约定（WebP / WebM）**: 项目真正使用的所有图片/动图资源必须为 `.webp`，视频/长循环动画资源必须为 `.webm`（透明动画使用 VP9 + `yuva420p`）；除 Tauri 打包必需的 `src-tauri/icons/` 图标外，严禁在正式资源目录新增或直接引用 PNG / JPG / GIF / MP4 等其他格式，原始素材须先转换后再接入项目。
6. **同步维护 AGENTS.md**：AGENTS.md 已纳入 Git 版本库管理；涉及架构不变量、窗口权限、目录结构、验证门禁或发版流程变更时，须同步更新 AGENTS.md，避免文档与实现漂移。

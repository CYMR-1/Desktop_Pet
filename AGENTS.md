# AGENTS.md

> 本文件仅声明 **Desktop Pet** 项目级约束；通用安全红线、Python `.venv`、Git 隔离及通用发版流程遵循全局 `AGENTS.md` 与 `semver-release` Skill。详细目录结构、状态机与扩展步骤见 `docs/EXTENDING.md`。

## 1. 项目概览与技术栈
- **形态**：基于 **Tauri 2** 的 Windows 轻量级桌面宠物（无边框透明置顶、像素级 Alpha 穿透、多形态状态机、游戏兼容保活、Studio 9+1 设置工作台、轻量交互音效与陪伴提醒/档案、系统环境联动、流式多模态 AI 对话与授权看屏）。
- **技术栈**：Rust（`tauri` 2、`autostart` / `global-shortcut` / `single-instance`、`reqwest` 0.13 固定 Windows 原生 `native-tls` Schannel）+ React 19 + TypeScript + Vite 8 + Vitest 5。

## 2. Tauri 2 与多窗口红线
- **严禁混用 Tauri v1 语法**：无 `default.json`、`allowlist`、`appWindow`；窗口控制一律使用 `@tauri-apps/api/window` 的 `getCurrentWindow()` 并经 `src/core/windowController.ts` 封装与浏览器预览降级；`src-tauri/tauri.conf.json` 保持 Tauri 2 Schema。
- **按窗口最小权限**：能力拆分为 `src-tauri/capabilities/{main,settings,chat,menu}.json`；新增命令或窗口能力须同步声明最小权限，并在 Rust 命令入口以 `ensure_window_label` 校验调用窗口。
- **四窗口隔离与生命周期**：`src/main.tsx` 按 `?window=settings|chat|menu` 懒加载并注入 `html[data-window]` 作用域；`settings`（无边框 `960×620`、最小 `920×540`）、`chat`（经 `window_lifecycle.rs`）与独立右键菜单弹窗 `menu`（经 `menu_panel.rs`）均须经 `spawn_blocking` 异步互斥创建，关闭仅执行 `hide()` 复用以规避 WebView2 死锁。
- **外置资源协议**：`src-tauri/src/assets.rs` 注册 `petasset://`（须带 `Access-Control-Allow-Origin: *` 供 canvas 采样 alpha），生产读 `<exe_dir>/resources/`、开发回退 `src/assets/`；Vite 预览由 `/__pet_assets__/` 代理。

## 3. 核心架构不变量与安全边界
- **单一目录源**：`src/core/petCatalog.json` 为前后端唯一目录数据源，启动经 `get_pet_catalog_version` 校验一致（不一致则 `petFeatures.ts` 停用角色专属功能）；新增角色、专属功能、设置分区或看屏规则须按 `docs/EXTENDING.md` 同步前后端校验表。
- **Alpha 命中与单布局盒**：`PetSprite.tsx` 的 `<img>` / `<video>` 必须先写 `crossOrigin="anonymous"` 再写 `src`；命中热区、轮廓与内容并集唯一坐标口径为 `src/core/overlayLayout.ts`（`measureLayoutBox`），**禁止**另用 `getBoundingClientRect()` 另算；夹紧与菜单独立弹窗定位复用 `window_math.rs` / `position.rs` / `menu_panel.rs`（菜单开合不改变 `main` 窗口尺寸），`rects.rs` 校验视口一致性且停靠态/空并集不触发整窗夹紧；同一时刻仅允许一个控制器（拖拽 / 漫步 / 飞行）修改窗口坐标。
- **配置持久化与密钥安全**：`settings.json`（`schemaVersion = 3`）、`companion_profile.json` 与 `chat_history/<petId>.json` 均原子落盘于 `%APPDATA%\com.cymr.desktop-pet\`，禁止写入仓库或仅依赖 `localStorage`；`llm.apiKey` 经 `src-tauri/src/secret.rs` Windows DPAPI 加密，加密失败拒绝落盘，对外仅暴露 `hasApiKey`；远程 LLM 地址强制 `https://`（仅本机环回允许 `http://`）。
- **「查看屏幕」与更新下载边界**：看屏默认关闭，前后端同源分句判定以 `src-tauri/src/screen_view.rs` 为权威并在 `llm.rs` 发送边界复核，GDI 截图内存编码不落盘；关于页更新检查与流式下载（`src-tauri/src/about.rs`，仅 `settings` 窗口）严格限定本仓库 HTTPS 与 GitHub 对象存储重定向白名单，安装包落盘于 `%APPDATA%\com.cymr.desktop-pet\updates\`。
- **系统环境联动隐私红线**：SMTC 放歌律动与前景应用识别（`src-tauri/src/env_context.rs`，独立 1.5s 线程，双开关均关闭时零系统调用）均默认关闭且全屏游戏自动静默；前景识别仅读取进程基名并映射到内置 4 类场景（`coding` / `office` / `creative` / `media`），**绝不**读取窗口标题（禁 `GetWindowTextW`）、不落盘、不发给 AI。
- **正式美术资源规范（WebP / WebM）**：除 Tauri 打包必需的 `src-tauri/icons/` 外，所有正式图片/动图一律 `.webp`（PNG/GIF 统一用 `.venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py` 转换），长循环透明动画一律 VP9 + `yuva420p` `.webm`；根目录 `素材/` 仅作本地暂存（已 `.gitignore`），严禁入库或被代码引用。

## 4. 常用命令与必过门禁
Windows PowerShell 下使用 `npm.cmd`；每次独立模块改动后须通过以下 4 项与 CI 一致的门禁：

```powershell
npm.cmd run tauri dev                                                            # 桌面开发模式（Vite 1420 + Tauri）
npm.cmd run build                                                                # 门禁 1：tsc --noEmit && vite build
npm.cmd test                                                                     # 门禁 2：Vitest 单测
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings   # 门禁 3：Rust 零告警
cargo test --manifest-path src-tauri/Cargo.toml                                  # 门禁 4：Rust 单测
npm.cmd run build:win                                                            # 打包 Windows NSIS 安装程序
npm.cmd run build:portable                                                       # 组装多文件便携版 ZIP
node scripts/verify/cdp-e2e.mjs --scenario settings-preview --reset --url "http://127.0.0.1:1421/?window=settings" --port 9222
```

> 运行 `cdp-e2e.mjs --scenario real-runtime` 前须先备份 `%APPDATA%\com.cymr.desktop-pet\settings.json`。

## 5. 项目发版补充清单（配合 `semver-release` Skill）
- **须同步版本号的文件**（与目标标签去掉 `v` 前缀完全一致，CI 强制校验）：
  - 配置与锁文件：`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。
  - 代码常量与单测：`src/core/windowController.ts`（`PREVIEW_APP_VERSION`）、`src/components/settings/store/settingsSaveEngine.ts`（`defaultAppVersion`）、`src/components/settings/store/settingsSaveEngine.test.ts`、`src/core/aboutChangelog.test.ts`。
  - 变更日志：`CHANGELOG.md`（顶部按 `Added / Changed / Fixed` 分类；`.github/scripts/extract-release-notes.mjs <tag>` 为 Release Notes 提取源）。
- **发版流水线**：通过上方 4 项本地门禁并经用户确认后，执行 `git push origin <branch> --follow-tags` 触发 `.github/workflows/release.yml` 自动打包 NSIS 安装程序与便携版 ZIP 并发布 GitHub Release。
- **文档同步**：`AGENTS.md` 纳入 Git 管理，涉及架构不变量、窗口权限、必过门禁或版本清单变更时同步精简维护。

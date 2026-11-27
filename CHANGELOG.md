# 变更日志 (Changelog)

本项目遵循[语义化版本规范 (SemVer)](https://semver.org/lang/zh-CN/)。

## [v0.1.2] - 2026-11-27

### Changed
- 限定项目为 Windows 专属桌面宠物应用：移除 `macOSPrivateApi`、`macos-private-api`、移动端入口宏、`staticlib`/`cdylib` 及非 Windows（macOS / iOS / Android）图标资源，将打包目标固定为 Windows NSIS（`bundle.targets: ["nsis"]`）。
- 升级 `.github/workflows/release.yml` 中官方 GitHub Actions（`checkout` / `setup-node` / `upload-artifact`）至 `@v6` 并将 Node.js 版本对齐为 `24`，消除 Node.js 20 弃用警告。
- 同步更新 `README.md` 为 Windows 专属说明与打包命令。

## [v0.1.1] - 2026-11-27

### Added
- 配置 Windows NSIS 单文件安装程序打包能力（`npm run build:win`），支持当前用户免提权安装、简体中文/英文安装向导、WebView2 引导检查与图形化卸载向导。
- 新增 GitHub Actions 自动发版工作流（`.github/workflows/release.yml`），推送 `v*` 标签或手动触发后自动构建并上传 Windows 安装程序至 GitHub Release。

### Changed
- 更新 `README.md`，补充 Windows NSIS 安装包构建命令与自动发版说明。

## [v0.1.0] - 2026-11-27

### Added
- 初始化基于 Tauri 2 + React 19 + TypeScript + Vite 的跨平台桌面宠物项目骨架与最小权限配置（`src-tauri/capabilities/default.json`）。
- 实现无边框、透明背景、默认置顶、隐藏任务栏图标的桌面宠物主窗口（启用 `macOSPrivateApi` 兼容支持）。
- 实现基于 Rust 后台热区命中检测的透明区域自动鼠标穿透与交互区自动恢复机制，支持手动锁定全局穿透。
- 实现与渲染层解耦的宠物行为状态机（`idle` / `walk` / `drag` / `happy` / `sleep` / `angry`）、左键点击互动（含连点生气与闲置入睡）、互动台词气泡、左键拖拽与多屏 DPI 工作区边界保护。
- 实现系统托盘菜单与自定义右键菜单（显示/隐藏、窗口置顶、锁定穿透、切换角色、重置位置、退出）。
- 接入首版内置宠物「胡桃（`hutao`）」与「奥黛塔（`odette`）」正式贴图与透明步行动画资源（`src/assets/pets/`）。

### Changed
- 更新胡桃与奥黛塔 12 张高清透明 PNG 贴图，并同步刷新 `src-tauri/icons/` 跨平台应用图标。

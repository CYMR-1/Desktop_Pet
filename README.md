# Desktop Pet

基于 **Tauri 2 + React + TypeScript + Vite** 构建的 **Windows** 轻量级桌面宠物应用。

## 核心特性

- **透明无边框置顶窗口**：隐藏系统标题栏与任务栏图标，默认置顶显示在桌面右下角。
- **智能鼠标穿透**：Rust 后台热区命中检测自动放行透明背景点击，鼠标悬停在宠物本体、台词气泡或右键菜单上时即时恢复交互，并支持手动锁定全局穿透。
- **解耦行为状态机**：独立的状态机管理 `idle`、`walk`、`drag`、`happy`、`sleep`、`angry` 状态与角色台词，支持随时切换角色或扩展序列帧 / Live2D / LLM 对话气泡。
- **拖拽与边界保护**：左键拖拽宠物自由移动桌面位置，松手后按显示器工作区与 DPI 缩放比自动校正边界，防止宠物移出屏幕。
- **系统托盘与右键菜单**：支持显示/隐藏宠物、窗口置顶开关、锁定鼠标穿透、切换角色（胡桃 / 奥黛塔）、重置位置到右下角、打开独立设置窗口与退出应用。
- **独立设置界面与本地持久化**：内置独立 Tauri 2 设置窗口，支持外观缩放（70%–130%）、宠物本体透明度（40%–100%）、窗口置顶、锁定穿透、台词气泡开关、自动打盹时长配置以及预留的 AI 对话接口参数配置；所有设置自动持久化至 Windows 本机 `%APPDATA%` 配置目录并在多窗口间实时同步。

## 技术栈

- **桌面端容器**：Tauri 2.x（Rust）
- **前端界面**：React 19 + TypeScript + Vite

## 目录结构

```text
Desktop_Pet/
├── src/
│   ├── assets/pets/           # 正式宠物美术资源（按角色 ID 分目录存放）
│   │   ├── hutao/             # 胡桃状态贴图
│   │   └── odette/            # 奥黛塔状态贴图
│   ├── components/            # 宠物精灵、台词气泡、右键菜单与独立设置窗口组件
│   ├── core/                  # 状态机、角色注册表、配置同步与 Tauri 2 窗口控制封装
│   └── styles/                # 主窗口透明样式（global.css）与独立设置窗口样式（settings.css）
├── src-tauri/
│   ├── capabilities/          # Tauri 2 主窗口与设置窗口最小权限声明
│   ├── icons/                 # Windows 应用与托盘图标
│   ├── src/                   # Rust 后端命令、系统托盘、本地配置持久化与热区穿透控制
│   ├── Cargo.toml             # Rust 依赖配置
│   └── tauri.conf.json        # Tauri 2 应用与窗口配置
├── index.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

> 说明：根目录 `素材/`（若存在）仅作为本地临时素材投放目录，不作为项目组成部分且已通过 `.gitignore` 排除。

## 交互说明

- **左键点击宠物**：触发开心动画并随机展示角色台词；3 秒内连续点击多次会进入“生气”反应。
- **左键按住拖拽**：移动宠物窗口，松手后自动限制在当前显示器工作区内。
- **长时间无操作**：默认 45 秒后宠物进入犯困待机状态（可在设置窗口自定义为关闭或 30–300 秒），点击或右键即可唤醒。
- **右键点击宠物 / 系统托盘菜单**：可切换宠物角色（胡桃 / 奥黛塔）、切换窗口置顶、锁定鼠标穿透、重置位置到屏幕右下角，或点击「设置」/「设置...」打开独立设置窗口。
- **独立设置窗口**：
  - **外观与角色**：双栏立绘切换胡桃 / 奥黛塔，调节宠物大小与本体透明度（不影响右键菜单清晰度），修改后自动保存并即时生效。
  - **行为与窗口**：管理窗口置顶、锁定鼠标穿透、台词气泡显示、无操作自动打盹时长与一键重置宠物位置到右下角。
  - **AI 对话**：预留启用开关、API Base URL、模型名称、API Key 与角色系统提示词配置；所有配置与密钥仅保存在本机 `%APPDATA%` 配置文件中，不写入工程目录。
  - **关于与维护**：展示应用版本号、本机配置文件路径（支持一键复制）以及带二次确认的「恢复默认设置」。

## 常用命令

Windows PowerShell 下推荐使用 `npm.cmd`：

```powershell
# 安装前端依赖
npm.cmd install

# 启动开发模式（热更新预览桌面宠物）
npm.cmd run tauri dev

# 前端类型检查与生产构建
npm.cmd run build

# Rust 静态检查（零告警门禁）
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 打包 Windows NSIS 安装程序（输出至 src-tauri/target/release/bundle/nsis/，与 tauri build 等效）
npm.cmd run build:win
```

## 发布与安装程序

- Windows 安装程序采用 NSIS 单文件安装向导（`*-setup.exe`），默认面向当前用户免管理员权限安装，并内建 WebView2 引导检查。
- 仓库已配置 GitHub Actions 自动发版工作流（`.github/workflows/release.yml`）：推送 `v*` 版本标签（或在 GitHub Actions 页面手动触发并指定标签）后，会自动执行前端构建、`cargo clippy`、`cargo test` 与 Windows NSIS 打包，并将 `*-setup.exe` 上传至对应 GitHub Release。

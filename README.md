# Desktop Pet

基于 **Tauri 2 + React 19 + TypeScript + Vite 8** 构建的 **Windows** 轻量级透明置顶桌面宠物应用（当前版本 **v0.20.0**）。

- **轻巧透明、不挡操作**：无边框置顶窗口隐藏任务栏图标，按角色实体像素实时计算命中热区，透明留白自动穿透回桌面。
- **多角色与专属玩法**：内置 4 位角色及独立人设与台词，支持像素形态自主飞行、每日摇铃祈福与专注倒计时，并可按目录架构扩展新角色。
- **AI 对话与授权看屏**：支持桌面气泡原地直聊与独立对话窗口，兼容 OpenAI 接口流式输出，支持按角色隔离会话历史与默认关闭的授权「查看屏幕」。
- **游戏兼容与 Studio 工作台**：支持 `WS_EX_NOACTIVATE` 防抢焦点及全屏游戏策略；配备 Studio 9+1 设置工作台（含陪伴档案、轻量音效、日常提醒与系统环境联动）、全局快捷键、系统托盘与后台静默更新检查下载。

---

## 下载与安装

前往项目的 [GitHub Releases](https://github.com/CYMR-1/Desktop_Pet/releases) 下载对应版本产物：

| 分发形式 | 文件命名格式 | 适用场景与说明 |
| :--- | :--- | :--- |
| **NSIS 安装版** | `DesktopPet_<version>_x64-setup.exe` | 面向当前用户免管理员权限安装，内建 WebView2 引导检查，提供开始菜单与卸载入口 |
| **免安装便携版** | `DesktopPet-<version>-win-x64.zip` | 解压即用，包含 `DesktopPet.exe` 与同级 `resources/` 外置资源目录，适合随身携带或免安装运行 |

### 运行环境要求

- **操作系统**：Windows 10 / Windows 11（64 位）。
- **运行时依赖**：Microsoft Edge WebView2 Runtime（Windows 11 通常已内置；若缺失，NSIS 安装向导会自动引导下载）。

### 本机配置与数据目录

应用的所有配置、密钥、对话记录与更新安装包均保存在当前 Windows 用户的本地应用数据目录中，不会写入程序目录或代码仓库：

```text
%APPDATA%\com.cymr.desktop-pet\
├── settings.json               # 应用设置、快捷键、DPAPI 加密的 API Key、按角色隔离人设与专属配置（schemaVersion = 3）
├── companion_profile.json      # 按角色隔离的相伴档案、亲密等级、里程碑与解锁统计
├── chat_history\
│   └── <petId>.json            # 按角色隔离的 AI 对话记录（每角色最多保留最近 60 条）
└── updates\                    # 关于页手动或后台自动下载的更新安装包（下载中为 .part 临时文件）
```

---

## 内置角色与专属能力

前后端共用单一目录清单 `src/core/petCatalog.json`（首次启动默认角色为 **爱弥斯**）。目前内置 4 位角色，并预留「崩坏：星穹铁道」「绝区零」「其他」扩展分类：

| 角色 | ID | 所属分类 | 简介 | 专属能力与动画表现 |
| :--- | :--- | :--- | :--- | :--- |
| **爱弥斯**（默认） | `aemeath` | 鸣潮 | 星炬学院电子幽灵 · 飞行雪绒 | **像素形态与自主飞行**（`pixel-form`：人形 / 像素形态过渡、工作区内平滑飞行）；打哈欠 / 伸懒腰 / 张望为 4–4.5 秒透明 WebM 动画；四段左缘贴边停靠动画（出现 → 常驻 → 眨眼 → 消失） |
| **绯雪** | `hiyuki` | 鸣潮 | 芦之原永恒绯樱巫女 · 凝霜守望 | **铃音祈福 · 未来之什一**（`frost-bell`：摇铃抽取 20 签每日护符 + 凝霜守望 5–90 分钟专注计时）；四段左缘贴边停靠动画（出现 → 常驻 → 眨眼 → 消失） |
| **胡桃** | `hutao` | 原神 | 往生堂第七十七代堂主 · 暗黑打油诗人 | 桌面漫步与角色专属彩蛋动作（`cool` 戴墨镜得意 / `surprised` 惊讶） |
| **奥黛塔** | `odette` | 原神 | 至冬首席芭蕾舞者 · 翾风回雪 | 桌面漫步与角色专属彩蛋动作（`snowman` 堆雪人） |

---

## 核心功能

### 1. 桌面陪伴与拟真互动

- **透明置顶与像素级穿透**：后台热区轮询配合前端 Alpha 轮廓采样，鼠标落在实体像素上才拦截点击，空白透明区域直接穿透；也可手动开启「锁定鼠标穿透」彻底防误触。
- **全屏范围光标视线跟随**：Rust 热区轮询持续向前端推送全局光标坐标，光标靠近时宠物会朝对应方向轻微偏头或移眼（拖拽与打盹期间自动停用）。
- **多层次点击手势**：单击触发开心动画与随机台词（点击台词气泡可即时收起）；在 Windows 系统双击时限内双击直接展开气泡聊天；长按 `500ms` 触发摸头反馈；3 秒内连点 4 次以上触发生气反应（可在「行为与互动」关闭）。
- **自主漫步、全屏边缘贴边与打盹**：
  - 开启「桌面自主漫步」后，宠物会在当前显示器工作区内散步并自动水平翻转朝向，支持「慢速 / 适中 / 轻快」三档速度。
  - 「屏幕边缘行为」支持三选一：**反弹继续走** / **贴边停靠** / **随机触发**。除漫步撞边外，拖拽松手到边缘、漫步停步、形态恢复人形及边缘待机均有机会触发靠近贴边；爱弥斯与绯雪停靠时播放四段贴边动画并偶尔眨眼，起步前先播消失段缩回边缘。
  - 默认无操作 45 秒后进入打盹（支持关闭或 `30 / 45 / 60 / 120 / 300` 秒预设档位）；打盹期间待机微动作自动停用，点击或右键即可唤醒。
- **空闲定时主动搭话（默认关闭）**：开启后可在 `1–60` 分钟间自定义提醒间隔，按清晨 / 白天 / 深夜切换问候与劝睡台词，并避开上一条重复台词；拖拽、右键菜单、气泡聊天、独立对话窗口活跃或窗口隐藏时均不打扰。

### 2. 角色专属玩法

- **像素形态与自主飞行（爱弥斯）**：支持「自动切换像素形态」与「像素形态自动起飞」独立开关；过渡片段单次播放到位后进入像素待机，飞行时自动按颈部锚点对位与实体碰撞盒夹紧，在工作区内平滑加减速移动并按水平方向镜像。支持右键菜单、设置页实时控制卡、全局快捷键及桌面快捷手势（中键 / `Alt + 左键`）手动切形态或起降。
- **铃音祈福与凝霜守望（绯雪）**：
  - **摇铃求符**：通过右键菜单、中键 / `Alt + 左键`、全局快捷键或设置页控制卡摇动「铃」，从 4 大类别共 20 签的护符库中抽取今日护符（支持「综合顺遂」「考学精进」「事务安稳」「灵光乍现」「玉露安神」侧重选择），可独立开关 Web Audio 神铃清音与霜晶绯樱光效。
  - **凝霜守望**：提供 `5–90` 分钟（默认 `25` 分钟，步进 `5` 分钟）专注 / 茶歇倒计时，进行中会在宠物旁显示迷你计时胶囊，可开启「守望期间静心勿扰」暂停漫步、打盹与主动搭话，倒计时结束自动摇铃送出祈福护符。

### 3. AI 流式对话与授权「查看屏幕」

- **双模式聊天**：支持点击台词气泡右侧 `💬`（或右键「气泡聊天」）在桌面宠物头顶原地直聊，也支持 `420×580` 独立 AI 对话窗口；气泡右上角 `↗` 可随时展开到完整窗口，两端通过本机文件实时双向同步，独立窗口回复完成后会自动向主宠物气泡推送单行摘要。
- **OpenAI 兼容接口**：兼容 OpenAI Chat Completions 协议，支持流式 SSE 实时打字与非流式 JSON 响应、生成中一键停止、失败重试、接口连通性测试与开场白快捷发送。
- **按角色隔离历史与人设**：每个角色的人设提示词独立保存在 `petSystemPrompts`（自动填充目录官方人设，支持编辑中切角防串写提醒与一键重置），会话历史独立保存在 `chat_history/<petId>.json`（每角色最多保留最近 60 条，单次请求携带最近 20 条上下文）。
- **授权「查看屏幕」（默认关闭）**：需在设置「AI 与人设」显式开启「允许宠物查看屏幕」。仅当用户末条消息经分句规则明确要求看屏（如「帮我看看当前屏幕」）时触发；否定句、过去时陈述、开关功能本身及代码块 / 引用块粘贴内容均不会触发。截图全程经 Windows GDI 在内存采集并编码 PNG（超宽屏自动安全降采样），绝不落盘；同一显示器 90 秒内连续追问可复用缓存，换屏或关闭开关即失效。

### 4. 游戏兼容模式、系统托盘与单实例

- **游戏兼容模式（默认开启）**：为主宠物窗口设置 `WS_EX_NOACTIVATE` 防止点击抢占焦点；检测到全屏或无边框全屏游戏时自动暂停自主漫步，并提供三种策略：**游戏上方显示（推荐）**（动态维持 `HWND_TOPMOST` 并开启全穿透防误触）、**取消置顶并穿透**、**全屏时自动隐藏**，退出游戏后自动恢复。
- **分类右键菜单与系统托盘**：桌面右键菜单在宠物左/右侧水平扩出净空（不遮挡角色，且不改变窗口高度导致上下闪烁），内含「更换角色」紧凑分类切换视图与「打开角色库...」入口；系统托盘依据 `petCatalog.json` 按作品分类生成「切换宠物」子菜单，实时同步置顶、穿透、锁位、漫步状态与托盘悬浮提示，左键点击托盘图标可快速显示 / 隐藏宠物。
- **单实例与窗口复用**：内置单实例校验防止重复启动（再次启动会自动唤醒主窗口）；支持开机自启（无需管理员权限）、启动隐藏到托盘、记住上次位置；设置与对话窗口关闭时仅执行 `hide()` 隐藏复用，避免销毁阻塞。

### 5. Studio 9+1 设置工作台与自动更新

- **Studio 9+1 架构**：无边框设置窗口（默认 `960×620`，最小 `920×540`），采用自绘可拖拽 / 双击最大化标题栏；固定提供 9 个公共工作区（`角色库`、`陪伴档案`、`外观与窗口`、`行为与互动`、`提醒与联动`、`AI 与人设`、`快捷键`、`通用与维护`、`关于`），并在「陪伴档案」后按当前角色动态插入专属功能区。启动时会核验前后端目录版本一致性，不一致时自动停用专属功能写入并给出提示。
- **主题与检索体验**：支持「跟随系统 / 深色 / 浅色」三态主题切换（`settingsTheme`）并依据当前角色主题色动态计算 WCAG 对比度令牌；左侧边栏支持折叠收起；支持 `Ctrl + K` 全局中英文关键词搜索直达设置项并高亮定位；后台采用三通道并发保存引擎与顶部浮动状态提示。
- **角色库工具**：顶部「当前陪伴」概览条展示当前立绘与标签；工具栏支持分类横向筛选、分类首字母 `A-Z / Z-A` 排序（「其他」始终置尾）、图标展开式搜索框；各分类支持独立「隐藏 / 展开」折叠并记住状态；卡片标签支持横向滚动，悬停或聚焦卡片弹出自适应位置的完整简介浮层。
- **关于页与自动更新**：独立「关于」页提供版本号展示、应用内「近期更新」弹窗（解析最近 6 个版本记录）、项目主页 / 更新日志 / 使用指南链接与手动「检查更新」。检测到新版后支持带进度条流式下载至 `updates/` 并一键「立即安装」或「打开目录」；开启「自动下载更新」（`autoDownloadUpdates`）后，程序启动延时 3 秒在后台静默检查并自动下载安装包（关闭开关会立即中止后台下载并清理 `.part` 文件），所有更新均**不会自动强制安装**。

---

## 快捷操作与默认快捷键

### 桌面鼠标与键盘交互

| 操作 | 触发对象 | 效果说明 |
| :--- | :--- | :--- |
| 左键单击 | 宠物实体 | 触发开心反馈与随机台词（点击已展开的台词气泡可即时收起） |
| 左键双击 | 宠物实体 | 打开桌面头顶气泡聊天（双击判定时限跟随 Windows 系统鼠标设置） |
| 左键长按（500 ms） | 宠物实体 | 触发摸头动画与专属反馈台词 |
| 左键连续快点（3 秒内 4 次以上） | 宠物实体 | 触发「生气」反应（可在「行为与互动」关闭） |
| 左键按住拖拽 | 宠物实体 | 自由移动桌面位置，松手后自动限制在显示器工作区内（锁位后禁用） |
| 右键单击 | 宠物实体 | 在角色一侧展开控制菜单（更换角色、专属玩法、AI 对话、设置等） |
| 鼠标中键 或 `Alt + 左键` | 爱弥斯 / 绯雪实体 | 爱弥斯：手动切换人形 / 像素形态；绯雪：摇铃求取今日祈福护符 |
| `Enter` / `Space` | 聚焦宠物窗口时 | 触发与左键单击相同的互动反馈 |
| `Esc` | 菜单或气泡聊天展开时 | 关闭右键菜单或收起气泡聊天 |
| 左键单击托盘图标 | 系统托盘图标 | 快速显示 / 隐藏桌面宠物 |

### 全局与界面快捷键

全局快捷键基于 `tauri-plugin-global-shortcut` 注册；专属快捷键仅在当前角色具备对应功能时生效与注册，切角自动注销并保留用户配置。可在设置「快捷键」页可视化录制修改（录制期间会自动暂停热键防止拦截）、检测冲突或一键恢复默认。

| 默认快捷键 | 作用域 | 对应功能 | 说明 |
| :--- | :--- | :--- | :--- |
| `Alt + Shift + H` | 全局 | 显示 / 隐藏宠物 | 公共快捷键 |
| `Alt + Shift + P` | 全局 | 锁定鼠标穿透 | 公共快捷键（锁定穿透期间可用热键恢复） |
| `Alt + Shift + T` | 全局 | 窗口置顶 | 公共快捷键 |
| `Alt + Shift + W` | 全局 | 桌面自主漫步 | 公共快捷键 |
| `Alt + Shift + C` | 全局 | AI 对话 | 公共快捷键（呼出或聚焦独立 AI 对话窗口） |
| `Alt + Shift + S` | 全局 | 打开设置 | 公共快捷键（呼出或聚焦 Studio 设置窗口） |
| `Alt + Shift + M` | 全局（爱弥斯） | 手动切换形态 | 专属快捷键（人形 ↔ 像素形态切换，仅 `pixel-form` 角色注册） |
| `Alt + Shift + F` | 全局（爱弥斯） | 手动控制飞行 | 专属快捷键（像素形态下手动起飞 / 降落，仅 `pixel-form` 角色注册） |
| `Alt + Shift + B` | 全局（绯雪） | 摇铃求取护符 | 专属快捷键（摇动「铃」求取今日护符，仅 `frost-bell` 角色注册） |
| `Alt + Shift + G` | 全局（绯雪） | 开关凝霜守望 | 专属快捷键（开始 / 结束凝霜守望计时，仅 `frost-bell` 角色注册） |
| `Ctrl + K` | 设置窗口内 | 全局设置搜索 | 搜索中英文设置项、分区与关键词并滚动高亮定位（Mac 风格兼容 `Cmd + K`） |

---

## 隐私与安全边界

- **本地密钥加密与脱敏**：`llm.apiKey` 落盘 `settings.json` 前经 Windows DPAPI（当前用户凭据）加密；若系统 DPAPI 不可用则拒绝写入以防止明文落盘；配置损坏自动生成的 `settings.json.corrupt` 备份会剥离密钥字段。后端对外仅暴露布尔字段 `hasApiKey`，前端不持有也不回显已保存的明文密钥。
- **大模型通信约束**：远程接口 Base URL 强制使用 `https://`（仅 `localhost`、`127.0.0.1`、`[::1]` 本机环回地址允许 `http://`），禁止跨主机重定向与 HTTPS 降级为 HTTP；报错信息自动脱敏接口地址与 Bearer Token / 密钥。
- **「查看屏幕」双重授权与零落盘**：功能默认关闭；前端识别规则与后端 `src-tauri/src/screen_view.rs` 同步校验，并在 `llm.rs` 发送边界复核「开关开启 + 末条用户消息明确要求 + 图片仅限末条用户消息」。截图在内存采集、编码与传输，不写入磁盘，关闭功能立即作废缓存。
- **更新检查与下载白名单**：版本检查仅请求 `https://api.github.com/repos/CYMR-1/Desktop_Pet/releases/latest`；下载仅放行本仓库 HTTPS `/releases/download/` 地址，重定向白名单严格限定为 `github.com` 与 `githubusercontent.com`（含子域）HTTPS，单包体积上限 256 MB，先写 `.part` 临时文件再原子重命名；后台自动下载完成后仅提示安装，不自动强制执行。
- **窗口能力隔离**：Tauri 2 权限按窗口拆分为 `src-tauri/capabilities/{main,settings,chat}.json`，敏感 Rust 命令在入口通过 `ensure_window_label` 校验调用窗口。

---

## 本地开发、测试与打包

### 开发环境要求

- Windows 10 / 11 x64
- **Node.js 24+** 与 `npm.cmd`
- **Rust stable** 工具链（含 `clippy`）及 Visual Studio C++ 构建工具（供 Tauri 2 Windows 构建使用）
- **Python 3**（可选，仅转换美术资源时在项目根目录 `.venv` 中使用 Pillow）

### 目录结构

```text
Desktop_Pet/
├── .github/
│   ├── scripts/extract-release-notes.mjs  # Release Notes 提取脚本（读取 CHANGELOG.md）
│   └── workflows/release.yml              # Windows 自动验证、打包与 GitHub Release 工作流
├── docs/
│   └── EXTENDING.md                       # 架构深入说明与扩展开发指南
├── scripts/
│   ├── assemble-portable.mjs              # 多文件便携目录与 ZIP 压缩包组装脚本
│   ├── convert_pet_assets_to_webp.py      # PNG / GIF → WebP 美术资源转换脚本（.venv + Pillow）
│   ├── ensure-win-integrity.mjs           # 启动 / 打包前自动修复 Windows 低完整性标签脚本
│   └── verify/cdp-e2e.mjs                 # 零依赖 CDP 端到端验证脚本（预览 + 真机 WebView2）
├── src/
│   ├── assets/pets/                       # 正式角色美术资源（WebP / 透明 WebM，打包外置到 resources/pets/）
│   │   ├── aemeath/                       # 爱弥斯贴图、透明 WebM 微动作、四段贴边与像素形态资源
│   │   ├── hiyuki/                        # 绯雪贴图、四段贴边与摇铃祈福资源（WebP）
│   │   ├── hutao/                         # 胡桃贴图与彩蛋表情（WebP）
│   │   └── odette/                        # 奥黛塔贴图与彩蛋表情（WebP）
│   ├── components/
│   │   ├── settings/                      # Studio 设置工作台（chrome / panels / primitives / registry / store / styles / shortcutItems.ts）
│   │   ├── ChatWindow.tsx                 # 独立 AI 对话窗口
│   │   ├── PetContextMenu.tsx             # 宠物右键控制菜单与紧凑角色切换视图
│   │   ├── MenuWindow.tsx                 # 独立透明置顶右键菜单弹窗入口（?window=menu）
│   │   ├── PetGallery.tsx                 # 角色库筛选、排序、折叠、搜索与卡片悬停简介
│   │   ├── PetSprite.tsx                  # 宠物视觉渲染、颈部锚点对位与焦点/光效层
│   │   ├── SettingsWindow.tsx             # Studio 设置工作台外壳与主题/Ctrl+K 协调
│   │   ├── ShortcutRecorder.tsx           # 组合键录制控件
│   │   └── SpeechBubble.tsx               # 台词气泡与桌面胶囊聊天界面
│   ├── core/
│   │   ├── pets/                          # 分角色资源路径与台词包（aemeath.ts / hiyuki.ts / hutao.ts / odette.ts / index.ts）
│   │   ├── aboutChangelog.ts              # 近期版本变更解析（供「关于」页弹窗使用）
│   │   ├── assetUrl.ts                    # petasset:// 与 Vite 开发代理资源路径解析
│   │   ├── bubbleMirror.ts                # 气泡聊天与对话窗增量镜像辅助
│   │   ├── chatHistory.ts                 # 按角色隔离会话历史文件读写与跨窗口同步
│   │   ├── edgeDocking.ts                 # 全屏幕边缘贴边概率与冷却调度
│   │   ├── features.ts                    # Studio 9 个公共工作区与分组清单
│   │   ├── flightController.ts            # 像素形态自主飞行运动规划
│   │   ├── frostBell.ts                   # 绯雪 20 签护符抽取与凝霜守望核心逻辑
│   │   ├── menuLayout.ts                  # 右键菜单几何定位与夹紧
│   │   ├── overlayLayout.ts               # 单一布局盒换算（命中热区 / 轮廓 / 夹紧共用）
│   │   ├── petCatalog.json                # 前后端唯一角色与分类目录数据源（外置至 resources/）
│   │   ├── petFeatures.ts                 # 角色专属功能前端注册表、目录一致性闸门与路由映射
│   │   ├── petGesture.ts                  # 单击 / 双击 / 狂点 / 快捷手势判定
│   │   ├── petHitMask.ts                  # Alpha 通道命中遮罩与实体轮廓计算
│   │   ├── petRegistry.ts                 # 目录与资源包合并注册表、排序与检索
│   │   ├── petTiming.ts                   # 主窗口手势、漫步、飞行与保护窗口时序常量
│   │   ├── pixelFormLayout.ts             # 像素形态不同画布尺寸的显示标定换算
│   │   ├── proactive.ts                   # 空闲主动搭话条件与间隔约束
│   │   ├── screenView.ts                  # 「查看屏幕」分句授权判定与 90s 缓存策略
│   │   ├── screenViewRelay.ts             # 「查看屏幕」采集与消息图片负载组装
│   │   ├── settingsTheme.ts               # 三态主题解析与系统配色适配
│   │   ├── types.ts                       # 前后端共享类型契约与默认配置
│   │   ├── useBubbleChatMirror.ts         # 主窗口气泡流式同步 Hook
│   │   ├── useCursorLook.ts               # 全局光标视线跟随 Hook
│   │   ├── useFrostBell.ts                # 绯雪铃音祈福与守望计时运行态 Hook
│   │   ├── usePetStateMachine.ts          # 宠物行为与形态状态机 Hook
│   │   ├── useProactiveChat.ts            # 空闲主动搭话调度 Hook
│   │   ├── windowController.ts            # Tauri 2 命令封装、事件订阅与浏览器预览降级
│   │   └── *.test.ts                      # Vitest 单元测试套件（与对应模块同目录存放）
│   ├── styles/                            # 主窗口样式（global.css）与独立对话窗口样式（chat.css）
│   ├── App.tsx                            # 主宠物窗口组合根
│   └── main.tsx                           # 四窗口路由（main / settings / chat / menu）按需懒加载入口
├── src-tauri/
│   ├── capabilities/                      # Tauri 2 按窗口最小权限声明（main.json / settings.json / chat.json / menu.json）
│   ├── icons/                             # Windows 应用图标（含 icon.svg 与 icon.ico）
│   ├── src/
│   │   ├── about.rs                       # 更新检查、白名单流式下载与后台自动下载状态机
│   │   ├── assets.rs                      # petasset:// 自定义协议与外置资源安全读取
│   │   ├── catalog.rs                     # 运行期加载外置 petCatalog.json（内置兜底）
│   │   ├── chat_history.rs                # chat_history/<petId>.json 原子持久化
│   │   ├── companion.rs                   # companion_profile.json 陪伴档案与里程碑持久化
│   │   ├── env_context.rs                 # Windows 原生 SMTC 播放与前景进程基名低频采样（纯内存）
│   │   ├── game_compat.rs                 # Windows 全屏游戏检测、WS_EX_NOACTIVATE 与置顶保活
│   │   ├── hit_test.rs                    # 后台光标命中轮询与游戏兼容轮询调度
│   │   ├── interaction_commands.rs        # 显隐、拖拽态、置顶、穿透与截屏等交互命令
│   │   ├── lib.rs                         # 组合根、setup 初始化、窗口鉴权与命令装配
│   │   ├── llm.rs                         # OpenAI 兼容 SSE / JSON 对话、多模态校验与连通性测试
│   │   ├── main.rs                        # Windows 桌面端启动入口
│   │   ├── menu_panel.rs                  # 独立右键菜单弹窗生命周期、屏幕定位与动作转发
│   │   ├── motion.rs                      # 漫步步进、飞行步进、边缘靠近检测与归位
│   │   ├── pet_features.rs                # 角色专属功能静态注册表与字段校验
│   │   ├── position.rs                    # 物理 / 逻辑坐标换算与工作区边界夹紧
│   │   ├── rects.rs                       # 前端热区 / 轮廓 / 内容矩形上报
│   │   ├── screen_capture.rs              # Windows GDI 内存截图与 PNG 编码
│   │   ├── screen_view.rs                 # 「查看屏幕」后端同源分句授权规则
│   │   ├── secret.rs                      # Windows DPAPI 密钥加解密与损坏备份脱敏
│   │   ├── settings.rs                    # 设置结构（schemaVersion 3）、迁移与原子落盘
│   │   ├── settings_commands.rs           # 设置读取、补丁提交与专属设置命令
│   │   ├── settings_commit.rs             # 写锁提交、自启回滚补偿与副作用分发
│   │   ├── shortcuts.rs                   # 全局快捷键动态注册、冲突检测与录制期暂停
│   │   ├── tray.rs                        # 系统托盘与分类子菜单构建及双向同步
│   │   ├── window_lifecycle.rs            # settings / chat 窗口异步互斥创建与隐藏复用
│   │   ├── window_math.rs                 # 热区命中、工作区夹紧与窗口锚点几何计算
│   │   └── window_size.rs                 # 主窗口缩放、气泡扩窗与菜单净空尺寸计算
│   ├── Cargo.toml                         # Rust 依赖（native-tls Schannel 等）与 Release 配置
│   └── tauri.conf.json                    # Tauri 2 窗口、CSP、外置 resources 与 NSIS 配置
├── AGENTS.md                              # 项目架构不变量、安全边界与发版规范
├── CHANGELOG.md                           # 语义化版本变更日志
├── index.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

> 注：仓库根目录若存在 `素材/`，仅为本地临时素材暂存目录（已通过 `.gitignore` 排除），不参与构建或打包。

### 常用命令与 CI 必过门禁

Windows PowerShell 下请使用 `npm.cmd`。每次代码改动合并前需通过以下 4 项与 CI 一致的门禁：

```powershell
# 安装前端依赖
npm.cmd install

# 启动桌面开发模式（Vite 1420 + Tauri，运行前自动检查并修复低完整性标签）
npm.cmd run tauri dev

# 门禁 1：前端 TypeScript 类型检查与 Vite 生产构建
npm.cmd run build

# 门禁 2：前端单元测试（Vitest）
npm.cmd test

# 门禁 3：Rust 静态检查（零告警门禁）
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 门禁 4：Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 打包 Windows NSIS 安装程序（输出至 src-tauri/target/release/bundle/nsis/）
npm.cmd run build:win

# 组装多文件便携目录与 ZIP 压缩包（输出至 src-tauri/target/release/DesktopPet-win-x64/ 与 .zip）
npm.cmd run build:portable

# 无头浏览器预览端到端验证（先在另一终端启动 Vite 1421 或对应预览地址）
node scripts/verify/cdp-e2e.mjs --scenario settings-preview --reset --url "http://127.0.0.1:1421/?window=settings" --port 9222

# 美术素材转换（PNG / GIF → WebP，需项目根目录 .venv 已安装 Pillow）
.venv\Scripts\python.exe scripts\convert_pet_assets_to_webp.py <输入>.png <输出>.webp --quality 90
```

> 说明：`npm.cmd run tauri` 与 `npm.cmd run build:win` 均会先调用 `scripts/ensure-win-integrity.mjs`，自动检测并恢复可能因沙箱环境导致的目录低完整性标签，防止 WebView2 启动时因权限隔离报错（`0x800700AA`）。

### 外置资源结构与自动发版流水线

- **外置多文件结构**：除 `src-tauri/icons/` 中的应用图标外，正式角色静态图与动图统一采用 `.webp`，超长循环透明动画采用 VP9 + `yuva420p` 透明通道 `.webm`。打包后以 `DesktopPet.exe` + `resources/petCatalog.json` + `resources/pets/<pet-id>/` 的形式分发，运行时通过 `petasset://` 协议按需加载。
- **GitHub Actions 自动发版（`.github/workflows/release.yml`）**：推送 `v*` 标签或手动触发 `workflow_dispatch` 并指定标签后，流水线会校对 `package.json` 版本号与标签一致，依次运行上述 4 项门禁、NSIS 打包与多文件便携版组装，并通过 `.github/scripts/extract-release-notes.mjs` 从 `CHANGELOG.md` 提取对应版本说明后自动上传产物至 GitHub Release。

---

## 更多文档

- 扩展开发、状态机细节与新增角色指南：[docs/EXTENDING.md](docs/EXTENDING.md)
- 完整版本变更记录：[CHANGELOG.md](CHANGELOG.md)

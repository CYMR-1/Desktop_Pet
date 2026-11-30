# 变更日志 (Changelog)

本项目遵循[语义化版本规范 (SemVer)](https://semver.org/lang/zh-CN/)。

## [v0.9.0] - 2026-11-30

### Added
- 新增「贴边停靠」撞边行为：设置「行为与互动」可选择「反弹继续走」或「贴边停靠」；停靠时宠物进入 `dock` 状态、靠住一侧轻微起伏休息，下一次漫步自动朝屏幕内侧出发，停靠台词有 3 分钟冷却。
- 新增角色轮廓命中：前端按贴图 alpha 生成命中遮罩并合并为热区矩形，只有点在角色实体像素上才触发点击 / 长按 / 拖拽 / 右键菜单，贴图透明留白直接穿透到桌面（镜像显示时遮罩同步翻转）。
- 贴边停靠使用角色专属 `dock` 占位图（`pets/<id>/dock.webp`，由提供的文字占位素材转换），后续替换真实停靠姿态只需覆盖同名文件。
- 补齐状态素材缺口：为奥黛塔新增 `sleep` / `angry` 占位图（此前缺图会静默回退 `idle`，打盹与狂点生气在视觉上完全不可见），并为三个角色补齐 `yawn` / `stretch` / `look` 待机微动作占位图，共 11 张文字占位图；三份资源包均显式登记并标注「占位、可用同名文件覆盖」，状态覆盖矩阵见 `docs/ASSET_AUDIT.md`。
- 碰撞与贴边改用角色实际轮廓：新增 `update_pet_visual_bounds` 命令，漫步触边、拖拽落位夹紧与「归位右下角」均以角色边缘为准，窗口透明留白允许越界，角色可以真正贴住屏幕边缘。

### Fixed
- 修复角色「自行朝左上角漂移 / 瞬移」的位置异常：命中与夹紧几何改用不含 CSS 变换的布局盒（`measureLayoutBox`），避免呼吸/弹跳/贴边等状态动画与视线位移让轮廓每帧抖动、反复触发夹紧；夹紧改为只叠加「越界位移量」而不再用两次独立读窗位置反推绝对坐标；轮廓与内容并集上报时绑定窗口尺寸，尺寸不匹配即作废，防止缩放/气泡展开后用旧布局夹紧；位置落盘与启动恢复新增可见性校验（拒绝最小化 `-32000` 占位坐标与屏幕外坐标）；移除凭空扣减 8px 的 `BORDERLESS_SHADOW_MARGIN`，统一以 `inner_size()` 为准。补充位置数学单测，排查过程与验收对照见 `docs/POSITION_DRIFT_AUDIT.md`。
- 修复贴边角色在启动恢复位置或窗口缩放后被「整窗尺寸夹紧」拽向左上角、且不会再回到边缘的问题：启动恢复位置时不再按整窗尺寸夹紧；窗口尺寸变化后由前端按新布局重新上报再夹紧；窗口夹紧改用「角色 + 气泡聊天界面 / 右键菜单」可见内容并集（普通台词浮层不计入，避免贴边说话被推离边缘），既允许角色贴边，又保证聊天界面与菜单不被屏幕边缘裁切。

### Changed
- `petasset` 资源响应增加 `Access-Control-Allow-Origin`，允许前端通过 canvas 读取贴图 alpha；新增 `src/core/petHitMask.ts`（遮罩计算、轮廓矩形和命中判定）与对应单测。
- 设置新增 `edgeBehavior`（`bounce` / `dock`，默认 `bounce`，脏值回退），`PetState` 增加 `dock` 状态并为各角色补充停靠台词；窗口尺寸变化时清空旧轮廓坐标，待前端重新上报后再精调夹紧。

## [v0.8.0] - 2026-11-30

### Fixed
- 双击判定改为读取 Windows 系统双击时限（`GetDoubleClickTime`，默认约 500ms，前端夹紧到 300–900ms），修复原先写死 260ms 导致慢速双击被误判为两次单击的问题。
- 双击结算补齐运行态守卫：拖拽、右键菜单、穿透锁定或聊天已打开时不再打开气泡聊天；新增「聊天刚打开 300ms 内忽略宠物点击」保护，避免双击后习惯性连点导致聊天闪开闪关。
- 视线位移与摸头爱心改为随宠物缩放同步（`--pet-scale`），修复 20% 缩放下爱心比头还大、位移过冲的问题；爱心由字符改为内联 SVG，颜色可正确跟随角色主题色。
- 微动作动画时长压缩到 1.6 秒以内，避免状态复位早于动画结束造成中途截断的抽动观感。
- 主动搭话补 NaN 防御（避免阈值异常时每 5 秒触发）；窗口隐藏时长不再计入空闲；独立对话窗口的回复与会话落盘计入用户活跃；打盹中的宠物被提醒时先短暂醒来，避免「睡着说久坐提醒」。
- 右键菜单打开时暂停待机微动作；长按摸头在窗口失焦（Alt-Tab）时取消；拖拽结束或睡醒后按最近一次光标位置立即恢复视线。
- `pet:cursor-look` 事件载荷增加有限性与布尔校验，丢弃异常坐标；Rust 热区轮询将缩放因子与窗口逻辑尺寸改为每 5 个周期缓存刷新，减少重复窗口查询。

### Changed
- 「空闲定时主动搭话」支持自定义时长：设置窗口由固定档位下拉改为「开关 + 分钟输入」，可在 1–60 分钟内任意设置（与 Rust 端 3600 秒上限对齐），输入越界或留空时自动回退到合法值；关闭后输入框保留本次会话内的分钟数，重新开启即可沿用。
- 界面素材统一改为 WebP：全部宠物贴图（13 张静态图 + 3 个行走动图）由 PNG / GIF 转换为 WebP，静态图 `--quality 90`、动图 `--quality 85`，素材目录体积由约 19.75 MB 降至约 4.59 MB；动态 WebP 由 `<img>` 原生逐帧播放，替换 GIF 的逐帧解码开销。
- 新增 `scripts/convert_pet_assets_to_webp.py` 素材转换脚本（`.venv` + Pillow），并在 `AGENTS.md`、`README.md`、`docs/EXTENDING.md` 中固化「界面用图统一 WebP、超大循环动画可用带 alpha 的 WebM」约定。
- `PetSprite` 增加 `.webm` 视频渲染分支（`<video autoplay loop muted playsinline>`）；`petasset` 协议与 Vite 预览补 `video/webm` MIME，CSP 增加 `media-src` 放行外置视频。
- 新增 `src/core/petGesture.ts`（单击 / 双击 / 狂点纯函数判定）与 `src/core/proactive.ts`（主动搭话判定、气泡时长与自定义分钟规整），并引入 Vitest 单元测试（`npm.cmd test`，19 个用例）。
- `proactiveChatSeconds` 默认值由 600 改为 0（默认关闭，避免升级用户被动接受周期提醒）；配置 `schemaVersion` 升至 2，旧配置里仍是历史默认值 600 的会一次性迁移为关闭，用户显式改过的其它间隔保持不变；设置项文案、README 与文档同步说明。
- 台词类型由 `Record<PetState, string[]>` 放宽为 `PetLines`（仅强制 `idle`），降低新增状态与角色时的维护成本；`pickProactiveLine` 支持避开上一条台词，并扩充每个时间段的台词数量。
- 同步补充原生 API 兜底说明：`get_double_click_time` 命令在非 Windows 或读取失败时返回 500ms。

## [v0.7.0] - 2026-11-30

### Added
- 新增「视线跟随」：Rust 热区轮询在光标靠近宠物窗口时广播 `pet:cursor-look`（窗口内逻辑坐标），前端以头部为锚点归一化后写入 CSS 变量，由 `.pet-image` 的 `translate` 让宠物朝光标方向轻微偏头；浏览器预览模式回退为窗口内 `pointermove`。不依赖新素材。
- 状态机新增 `yawn`（打哈欠）、`stretch`（伸懒腰）、`look`（张望）三个待机微动作，待机时按 7–16 秒随机间隔穿插 1.6–2.4 秒短动作，30% 概率配一句低声台词；微动作不重置自动打盹计时，进入漫步 / 拖拽 / 睡眠 / 互动时自动停表。
- 交互分级：单击开心（原有），双击打开气泡聊天，长按 500ms 播放 `pat` 摸头反馈与角色专属台词（爱心特效，素材暂复用角色开心表情）；狂点仍保持「3 秒 4 次生气」的反馈，不会被误判为双击。
- 新增空闲主动搭话：默认空闲 10 分钟后轻声提醒一句，台词典按清晨问候（05:00–10:59）/ 白天久坐提醒 / 深夜劝睡（23:00–04:59）分组；拖拽、菜单、气泡聊天与窗口隐藏期间不打扰，可在设置「行为与互动」中改为 5 / 20 / 30 分钟或完全关闭（`proactiveChatSeconds`，0 为关闭）。

### Changed
- 三名角色台词包补齐 `yawn` / `stretch` / `look` / `pat` 台词与按时间段的 `proactiveLines`；`PetState` 由 6 态扩展为 10 态，`docs/EXTENDING.md` 同步补充扩展说明。
- 设置窗口「行为与互动」新增「空闲定时主动搭话」下拉项；`AppSettings` / `AppSettingsPatch` 与 Rust `settings.rs` 同步新增并归一化 `proactiveChatSeconds`（上限 3600 秒，旧配置文件缺省自动补 600）。

## [v0.6.1] - 2026-11-29

### Fixed
- 重绘爱弥斯（`aemeath`）步行动画（`walk.gif`），修正步态与循环衔接，提升行走动作的流畅度与辨识度。

## [v0.6.0] - 2026-11-29

### Changed
- 对话窗口消息时间改为按系统时间分级的相对显示：当日仅显示 `hh:mm`，前一天显示 `昨天 hh:mm`，同年更早显示 `m月d日 hh:mm`，跨年显示 `y年m月d日 hh:mm`，便于快速区分消息所属日期；比较基准统一裁剪到「当天零点」，避免夏令时/闰秒造成的跨日误判。

### Fixed
- 修复 `npm run build:portable` 在受限执行策略下无法压缩的问题：`Compress-Archive` 依赖的 `Microsoft.PowerShell.Archive` 模块在子进程（`-NoProfile`）中偶发无法自动加载，且系统执行策略为 `RemoteSigned`/`Restricted` 时会拒绝加载其 `.psm1` 脚本。现改为显式 `Import-Module` 并仅对该一次性子进程附加 `-ExecutionPolicy Bypass`，不修改系统全局设置。

## [v0.5.1] - 2026-11-29

### Added
- 新增 `src-tauri/src/secret.rs`：大模型 API Key 落盘前经 Windows DPAPI（`CryptProtectData`，当前用户凭据）加密为 `dpapi:v1:<base64>`，读取时自动解密；兼容历史明文配置并在下次保存时自动迁移，加密不可用时自动回退明文以确保配置可用性优先。

### Changed
- 配置损坏备份改为先剥离 `apiKey` 字段再写入 `settings.json.corrupt`，避免明文密钥随备份副本长期残留；API Key 无法解密（配置文件来自其它 Windows 用户或其它电脑）时，配置加载会给出明确提示而不是静默丢失。
- 「查看屏幕」采集在 PNG 编码后按 `MAX_CAPTURE_PNG_BYTES`（3 MB，base64 约 4 MB）自动等比降采样（不低于 640 长边），`ScreenCaptureResult.width/height` 改为返回实际编码尺寸；像素打包改按行 `as_chunks` 拷贝，整体采集移入阻塞线程池执行。
- 聊天历史读写改异步并在阻塞线程池执行（落盘含 `sync_all`），并新增单条消息 128 KB、单角色 1 MB、文件 8 MB 三级上限；热区改 `Arc` 持有避免 60 ms 轮询堆分配；游戏兼容 overlay 模式的重新置顶增加 1.5 s 节流。
- 前端热区上报改为同一帧合并，收敛 `ResizeObserver` 依赖，流式输出期间不再逐 chunk 重建观察器与重复 IPC；自主漫步落点记忆改为 30 s 节流并在被打断时补一次落盘。

### Fixed
- 修复独立 AI 对话窗口「查看屏幕」必然失败的问题：`capture_pet_screen` 的窗口白名单此前仅放行 `main`，而对话窗口（`chat`）同样会发起采集请求，现已同时放行。
- 修复流式回复被整段丢弃的两类场景：OpenAI 兼容网关在正文发完后直接断连（既不发送 `[DONE]` 也不带 `finish_reason`）时按成功收尾；单次回复超过 128 KB 上限时改为「已收到正文 + 截断提示」返回，并同步补发桌面气泡结束事件，避免镜像态卡在「正在思考」。
- 修复回复落盘失败会吞掉整段回复的问题：气泡与独立对话窗口均改为「先回显已收到的完整回复，再写入本地历史」，落盘失败只提示不丢内容；同时修复成功分支置空 `ref` 后 catch 守卫短路、异常被静默吞掉的缺陷。
- 修复原生拖拽中停顿被误判为拖拽结束的问题：新增 `is_primary_mouse_button_down` 命令查询真实左键状态，仍按下时继续等待，避免提前夹紧与记忆中间落点导致窗口停在屏幕外。
- 修复无操作打盹可能把漫步中的宠物直接切成睡眠贴图的问题；自主漫步步进补充失败捕获、连续失败熔断与 `catch`，避免后端不可用时每秒刷出未处理拒绝。
- 修复桌面气泡与 AI 对话窗口内容不同步的问题：气泡此前只在对话结束后才读取历史，流式输出期间始终停留在「正在思考」，而对话窗口已显示大量文字。现在新增 `pet:chat-bubble-stream` 实时镜像事件，`chat` 窗口每产出一段增量就同步给主宠物气泡，两端逐字保持一致；同时修复独立对话窗口回复时因 `bubbleChatOpen` 为真而完全跳过联动、以及气泡流式态未复位导致内容被永久遮挡的问题。反向场景（气泡发起对话、对话窗口打开）也补齐了流式态复位与历史同步，两端均可实时互见。
- 前端事件订阅统一走 `safeListen` 并补齐异常兜底，注册失败时不再产生未处理的 Promise 拒绝；设置窗口初始化读取失败会给出提示而不是静默展示默认值。
- 测试临时目录由系统 `%TEMP%` 改为 `src-tauri/target/test-tmp`，修复受限环境下 `assets` / `settings` / `chat_history` 三类落盘测试长期假失败的问题。

## [v0.5.0] - 2026-11-29

### Added
- 新增宠物「查看屏幕」能力：在 AI 对话中说出「看看我的屏幕上是什么」这类指令即可让宠物截取当前显示器画面并交由多模态模型解读，支持气泡聊天与独立对话窗口双入口；同一显示器内的追问复用 90 秒内已采集画面，避免重复截屏与重复计费。该能力默认关闭，需在设置窗口「AI 对话」分区显式开启（`llm.screenViewEnabled`），后端 `capture_pet_screen` 命令会二次校验开关。
- 新增 `src-tauri/src/screen_capture.rs`：基于 Windows GDI（`GetDC` / `BitBlt` / `GetDIBits`）采集宠物所在显示器画面并编码为 base64 PNG，帧尺寸受约 4K 面积上限保护，画面仅在内存中流转、不写入磁盘。
- 新增 `src/core/screenView.ts`（指令识别与画面缓存策略）与 `src/core/screenViewRelay.ts`（采集编排与图片负载注入）两个可复用的前端扩展点。

### Changed
- 大模型请求支持多模态图片负载：`ChatRequestMessage` 增加可选 `images` 字段，`build_single_message_value` 将携带图片的用户消息转换为 OpenAI 兼容的 `content` 数组（`text` + `image_url` data URI），并强制校验「仅用户角色 / 仅 PNG / 单条最多 1 张 / base64 字符集」；携带图片时系统提示词追加屏幕解读约束（`SCREEN_VIEW_INSTRUCTION`），图片字节不占用 64 KB 文本预算。
- 桌面气泡聊天展开期间新增整窗「收起层」（`.pet-dismiss-layer`），使原本鼠标穿透的透明区域可被点击命中。
- **构建链路改用 Windows 原生 TLS**：`reqwest` 由默认 `rustls` 改为 `default-features = false` + `native-tls`（系统 Schannel）。原链路会连带编译 `aws-lc-rs` / `aws-lc-sys`（大量 C 源码与 NASM 汇编），在本机 MSVC `cl.exe` 下因超长命令行报 `D8050/D8000` 而无法构建；改用原生 TLS 后完全移除该 C 工具链依赖，`Cargo.lock` 减少约 250 行依赖项，同时缩短构建时间并减小产物体积（本项目仅面向 Windows，无需跨平台 TLS 实现）。

### Fixed
- 修复点击聊天气泡外部无法关闭气泡聊天的问题：气泡展开时透明空白区域会拦截点击并关闭气泡，宠物右键菜单与宠物本体点击同样会先收起聊天态；收起层坐标一并上报为交互热区，确保不再穿透到桌面。
- 修复将宠物拖到屏幕边界（与边缘重合）时位置反复闪烁的问题：`clamp_window_position_inner`、`step_pet_walk` 与 `reset_pet_position_inner` 统一改用可见内容尺寸（`visible_content_size`）作为夹紧基准，消除「按外框夹紧」与「按可见边界判定」两套坐标系互相拉扯；同时引入 `EDGE_SNAP_TOLERANCE_PX` 吸附容差（`should_apply_position_change`），抑制贴边时 1~2px 的微抖重复写坐标。
- 修复拖拽落位期间系统 `moved` 事件与边界夹紧互相触发导致贴边位置被反复改写的问题：新增落位夹紧期守卫，夹紧进行中忽略新一批 `moved` 事件，并在夹紧完成后留一个消抖窗口。

## [v0.4.2] - 2026-11-28

### Added
- 设置窗口新增独立「窗口」分区与默认开启的 Windows「游戏兼容模式」（启用 `WS_EX_NOACTIVATE` 防抢焦点与 `HWND_TOPMOST` 动态层级保活），默认采用「游戏上方显示（推荐）」在无边框全屏/窗口化游戏上方稳定置顶并自动穿透点击，同时支持「取消置顶并穿透」与「全屏时自动隐藏」策略。
- 新增按角色隔离的本机文件 AI 聊天记录持久化（`<app_config_dir>/chat_history/<pet_id>.json`，与 `settings.json` 同处 Windows `%APPDATA%` 用户目录），支持原子写入、损坏自动备份 `.corrupt`、跨窗口事件同步（`pet:chat-history-changed`）及旧 `localStorage` 历史自动迁移。

### Changed
- 重构桌面 AI 气泡回复与输入框为统一深色半透明圆角胶囊气泡风格，移除冗余标题栏与方形边框，保持流式输出、快捷重试/展开独立对话窗口及关闭后热区穿透恢复。

### Fixed
- 从头重绘并优化爱弥斯步行动画（`walk.gif`），修正行走姿态并加强双手前后反向摆臂动态。
- 修复胡桃与奥黛塔步行动画左右腿交替及步态相位问题，并将三角色步行动画统一为 `384×448`、`90 ms × 8` 帧一致步速。

## [v0.4.1] - 2026-11-28

### Fixed
- 修复关闭桌面气泡聊天窗口后无法点击桌宠的问题：将鼠标穿透缓存迁入共享窗口状态，在主窗口尺寸还原时清空过期热区、广播 `pet:main-window-resized` 并联合 `ResizeObserver` / `resize` / 延时兜底即时重算交互区域。

## [v0.4.0] - 2026-11-28

### Added
- 完整接入 OpenAI 兼容协议 AI 对话能力：新增独立流式对话窗口（`ChatWindow`）与桌面「气泡聊天」双模式（支持在宠物台词气泡直接发消息、中文输入法防误发送、底部锚定扩窗、流式增量输出、中止生成、失败重试、连通性测试及按角色隔离且跨窗口同步的本地历史）。
- 设置窗口新增独立「快捷键」分区，基于 `tauri-plugin-global-shortcut` 支持 6 项全局热键（显示/隐藏宠物、锁定鼠标穿透、窗口置顶、桌面自主漫步、打开 AI 对话、打开设置窗口）的组合键录制、清除、规范化冲突检测、注册状态反馈与一键恢复默认。
- 新增《鸣潮（`wuwa`）》作品分类与内置角色「爱弥斯（`aemeath`）」，配套 6 套透明桌宠贴图/8 帧交替步行动画、粉色专属主题色、官方默认人设与互动台词包。

### Changed
- 「AI 对话」页「填入当前角色默认人设」更名为「重置人设」，角色系统提示词默认自动填入当前角色官方人设，并在切换角色且未自定义人设时自动同步新角色官方人设。
- 安全与权限架构加固：拆分为 `main` / `settings` / `chat` 三份最小权限 capability 文件并启用严格生产 CSP；API Key 改为全链路脱敏（仅向前端下发 `hasApiKey`，不再广播明文密钥）；远程 LLM 接口默认强制 HTTPS（本机环回保留 HTTP）并强化流式限额与错误脱敏。

### Fixed
- 修复配置并发保存互相覆盖与磁盘非原子写入问题：引入单调递增 `revision`、局部增量更新 `patch_settings`、同目录临时文件原子落盘与损坏配置自动备份（`settings.json.corrupt`）。
- 修复 `OnceLock` 提前初始化导致外置 `resources/petCatalog.json` 启动未生效、资源协议符号链接/junction 越界校验缺失、窗口 DPI/显隐切换位置未重新夹紧、睡眠状态机与漫步定时器竞态、便携包脚本路径转义与手动发版工作流 tag 检出不一致等审计问题。
- 修复爱弥斯步行动画（`walk.gif`）左右腿区分度，优化近侧右腿与暗色远侧左腿交替步态。

## [v0.3.0] - 2026-11-27

### Added
- 独立设置窗口新增一级「角色库」页面（`PetGallery`），支持作品系列分类筛选（`全部` / `原神` / `崩坏：星穹铁道` / `绝区零` / `其他`，带角色数角标）、实时搜索、按分类分组卡片网格、空分类引导与「即将入驻系列」概览；同时在「AI 对话」页新增「填入当前角色默认人设」快捷按钮。
- 宠物右键菜单改版为「更换角色」入口按钮与菜单内紧凑分类切换子视图，并附「打开角色库...」直达入口；系统托盘「切换宠物」按作品分类动态生成子菜单并支持直达设置窗口指定分区（`?section=pets` / `pet:settings-navigate`）。
- 建立前后端共用的角色目录单一数据源 `src/core/petCatalog.json`、前端模块化角色资源包 `src/core/pets/`、功能注册表 `src/core/features.ts`、Rust 后端模块化结构（`assets.rs` / `catalog.rs` / `settings.rs` / `window_math.rs`）以及中文扩展开发指南 `docs/EXTENDING.md`。
- 新增自定义 `petasset` 资源协议与 `scripts/assemble-portable.mjs`（`npm run build:portable`），将宠物目录与贴图外置到 `resources/` 多文件目录结构，并在 GitHub Release 自动同时产出 Windows NSIS 安装程序与多文件便携压缩包（`DesktopPet-<version>-win-x64.zip`）。

### Changed
- 宠物大小缩放范围由 `70%–130%` 扩展至 `20%–180%`，主窗口逻辑最小高度调整为 `330px`（透明区域保持鼠标穿透），并为右键菜单补充深色细滚动条样式。
- 取消宠物贴图静态内联进 `dist/` 与主 `.exe`，独立设置窗口改为按需拆包加载（`React.lazy`），并启用 Cargo Release 体积优化（`opt-level = "s"`、`lto = "thin"`、`strip = true`），大幅减小主程序 `.exe` 体积。
- 设置窗口主题强调色改为由当前角色 `theme` 动态注入 CSS 变量，彻底移除硬编码角色样式与 Rust 端角色 ID 硬编码。

### Fixed
- 修复宠物右键菜单打开后点击窗口外部（桌面、任务栏、其他应用或透明穿透区）无法自动关闭的问题：打开菜单时主动聚焦主窗口，并在前端结合 `pointerdown`、`blur`、`visibilitychange` 与 Rust `WindowEvent::Focused(false)`（`pet:window-blurred`）即时关闭菜单。

## [v0.2.1] - 2026-11-27

### Added
- 系统托盘新增「锁定桌面位置」「桌面自主漫步」及「切换宠物」当前角色勾选双向同步，并支持按当前宠物动态更新托盘悬浮提示（`Desktop Pet · 胡桃` / `Desktop Pet · 奥黛塔`）。
- 宠物右键菜单新增「锁定位置」「自主漫步」「隐藏到托盘」与「退出程序」快捷操作，并根据真实 DOM 尺寸动态夹紧位置以适配 70%–130% 缩放。
- 独立设置窗口「关于与维护」新增「打开目录」快捷按钮（在 Windows 资源管理器中定位 `settings.json`），支持按 `Escape` 取消重置确认；「外观与角色」新增水平镜像实时预览与透明度一键「恢复 100%」；「AI 对话」新增启用前 `http://`/`https://` 与模型名校验及「放弃修改」按钮。
- 主舞台支持点击台词气泡即时收起，并支持宠物精灵键盘 `Enter` / `Space` 快捷互动。

### Changed
- 将名实不符且未引用的静态贴图 `src/assets/pets/odette/walk.png`（实际为堆雪人画面）重命名为 `src/assets/pets/odette/snowman.png`，奥黛塔步行动画继续使用 `walk.gif`。
- 主窗口仅在缩放比例实际变更时调整尺寸，避免修改透明度或气泡时长等无关设置时触发窗口尺寸重设；恢复默认设置时自动将宠物归位右下角并显式传播自启同步错误。

### Fixed
- 修复宠物自主漫步时行走朝向与实际移动方向相反的问题：为角色档案补充步行自然朝向元数据（`walkNaturalFacing`）并通过 `shouldFlipForWalk` 统一计算左右移动与撞边反弹时的水平翻转方向。
- 修复自主漫步反复重置闲置打盹计时器导致宠物无法自动入睡的问题，并修复点击、拖拽、右键打开菜单或进入打盹状态时残余漫步定时器未及时清理的竞态。
- 修复设置窗口保存配置时旧位置快照可能覆盖拖拽或漫步后最新桌面坐标的问题（`resolve_persisted_position`），以及设置窗口「隐藏宠物 / 显示宠物」按钮与系统托盘不同步的问题。

## [v0.2.0] - 2026-11-27

### Added
- 在右键菜单与系统托盘新增「设置」入口，并实现独立的 Windows 原生风格设置窗口（含「常规」「外观与角色」「行为与互动」「AI 对话」「关于与维护」五大分组），所有配置自动持久化至本机 `%APPDATA%` 配置目录并在多窗口间实时同步。
- 新增常规桌宠设置：开机自动启动（`tauri-plugin-autostart`）、启动时隐藏到系统托盘、记住上次桌面位置、锁定桌面位置（禁止误拖）、默认水平镜像翻转、台词气泡停留时长、连续点击触发生气反应开关，以及快捷隐藏/显示、关闭设置与退出程序控制。
- 新增桌面自主漫步功能与三档速度调节（慢速 / 适中 / 轻快），接入胡桃与奥黛塔透明步行动画（`walk.gif`）及显示器工作区左右边界自动反弹。
- 引入 `tauri-plugin-single-instance` 单实例保护，防止重复启动多个程序实例。

### Fixed
- 修复通过右键与托盘等入口可能打开多个设置窗口、打开设置窗口后无法关闭以及无法正常退出程序的问题（改为异步非主线程建窗与原子互斥锁、设置窗口关闭转隐藏复用、退出时统一中止后台轮询并安全清理全部窗口）。
- 修复 GitHub Actions 自动发版时 Release 正文描述缺失的问题：新增 `.github/scripts/extract-release-notes.mjs`，发版工作流自动从 `CHANGELOG.md` 提取对应版本说明写入 Release 正文。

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


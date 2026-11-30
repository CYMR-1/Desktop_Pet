# 角色自动漂移（窗口位置异常）排查与修复记录

> 现象：宠物窗口会自行朝屏幕左上角移动（有时一次瞬移，有时静置时缓慢移动，拖拽松手后又会被拉回左上角）。
> 本文记录位置相关逻辑的完整清单、定位到的缺陷、修复方案与逐项验证依据。

---

## 一、先说结论

位置相关代码共 5 处写入点，全部集中在 `src-tauri/src/lib.rs`。审计后确认了 **4 个会直接造成「非用户触发的位移」的缺陷**，已全部修复：

| # | 缺陷 | 后果 | 修复 |
| --- | --- | --- | --- |
| 1 | 角色轮廓/内容并集的几何数据取自 `getBoundingClientRect()`，而 `.pet-hit-area` 上挂着状态动画（呼吸 `translateY(-2px) scaleY(1.018)`、开心 `translateY(-7px) scale(1.03)`、生气 `translateX(±2px) rotate(±1.5deg)`、贴边 `translate(±2px, 2px)`）与视线 `translate` | 同一条贴图每次采样量到的矩形都不一样 → 被判为「布局变了」→ 反复触发窗口夹紧；贴边/靠边停顿时就会一点点被推走 | 新增 `measureLayoutBox()`，改用 `offsetLeft/offsetTop/offsetWidth/offsetHeight` 累加得到**不含 transform 的布局盒** |
| 2 | `clamp_window_inner` 用「读窗口位置 → 算可视矩形 → 减去偏移反推窗口坐标」的方式写回位置，其中窗口位置被**独立读取了两次**（`outer_position` 与 `inner_position`） | 两次读数之间只要窗口被系统改动（拖拽、缩放、DPI 变化），偏差就会被当成修正量写入窗口位置，形成**固定方向的小幅漂移** | 改为只计算「越界了多少」的**位移量**，再叠加到同一次读数得到的窗口位置；内容在工作区内时位移恒为 `(0, 0)` |
| 3 | 前端上报的 `visual_bounds` / `content_bounds` 没有和「测量时的窗口尺寸」绑定；窗口缩放、气泡聊天展开时 Rust 只清空一次，若前端因去重没重新上报，就会拿**旧布局坐标**去夹紧新窗口 | 一次几十到几百像素的瞬移（缩放/展开聊天后最明显） | 上报时记录 `inner_size`，尺寸不匹配一律视为「未知」；同时前端在 `pet:main-window-resized` 后清空去重缓存强制重报 |
| 4 | 位置落盘无任何校验：最小化时 Windows 会把窗口挪到 `(-32000, -32000)`，屏幕外坐标也会被照单全收 | 下次启动恢复出屏幕外坐标，再被夹紧逻辑拽到左上角 → 「开机后首次出现位置就在左上角」 | 新增 `is_restorable_position()`：拒绝最小化占位坐标，且要求窗口与某块屏幕工作区有 ≥32×32 的可见交集；落盘与启动恢复都走这道校验 |

另外删除了一个「凭空 8px」的常数：旧代码用 `BORDERLESS_SHADOW_MARGIN = 8` 把外框尺寸减去 8px 当作可见尺寸参与夹紧，而本项目的窗口是 `decorations: false` + `shadow: false`，`outer_size() == inner_size()`，这个余量并不存在，只会让每次夹紧都允许（并在贴边时要求）多缩进去 8px。现在统一用 `inner_size()`——真实的客户区尺寸。

---

## 二、位置写入点全清单

| 位置 | 触发条件 | 坐标系 | 修复前风险 |
| --- | --- | --- | --- |
| `clamp_window_position_inner`（`lib.rs`） | 前台内容变化、拖拽落位、窗口显示、DPI 变化、单实例激活 | 物理像素 | **缺陷 1/2/3 的落点**，是「自行漂移」的唯一来源 |
| `step_pet_walk`（`lib.rs`） | 自主漫步每步 | 物理像素 | 轮廓尺寸过期时会带着 y 一起被夹，产生纵向漂移 |
| `apply_main_window_scale`（`lib.rs`） | 缩放变化、气泡聊天展开/收起 | 物理 + 逻辑混合 | 尺寸变化后若未清空旧轮廓，后续夹紧会错位（配合缺陷 3） |
| `reset_pet_position_inner`（`lib.rs`） | 右键「重置位置到右下角」、恢复默认设置、首次启动 | 物理像素 | 轮廓尺寸过期时归位点会偏移 |
| 启动恢复（`run` 的 setup 中） | 应用启动时 `rememberPosition` | 物理像素 | **缺陷 4 的落点**：无条件恢复旧坐标 |

---

## 三、修复后的不变量

1. **静止即静止**：内容都在工作区内时，`clamp_window_position_inner` 计算出的修正量恒为 `(0, 0)`，`should_apply_position_change` 直接返回「不需要写入」，窗口不会被写坐标。
2. **只做位移、不重算绝对坐标**：任何夹紧都只把「越界量」加到当前窗口位置上，坐标空间换算误差没有机会被写进位置。
3. **脏数据不落位**：修正量超过窗口自身尺寸时判定为旧布局数据，直接丢弃；若此时窗口确实已完全离开工作区（拔掉副屏、改分辨率），改为执行一次显式归位到右下角，而不是静默硬拽。
4. **过期几何不参与计算**：轮廓/并集必须与当前 `inner_size` 一致才被使用。
5. **只有用户操作才会改变位置**：拖拽（系统行为）、漫步（显式指令）、重置（显式指令）、尺寸变化（保持底部中心）之外，没有其它路径会移动窗口。

以上 1/2/3 由 `src-tauri/src/window_math.rs` 的纯函数 + 单测锁定：
- `visual_correction_is_zero_when_content_inside`：内容在屏内/贴边时修正量必须为 0；
- `visual_correction_is_idempotent_after_being_applied`：修正一次后再夹紧必须为 0（杜绝「每次夹一下慢慢漂走」）；
- `oversized_correction_is_rejected`：超窗口尺寸的修正必须被拒；
- `edge_snap_tolerance_suppresses_micro_position_jitter`：1~2px 抖动不写坐标。

---

## 四、逐条触发条件对照（验收表）

| 条件 | 修复前可能的表现 | 修复后 | 依据 |
| --- | --- | --- | --- |
| 启动 / 开机首次出现位置 | 恢复到屏幕外或最小化占位坐标，随即被拽到左上角 | 只恢复「可见且落在屏幕内」的坐标；否则回退右下角默认位置 | `is_restorable_position()` + 启动恢复分支 + `persist-skipped`/`restore-skipped` 追踪 |
| 拖拽到任意位置松手 | 松手后被夹到左/上 | 位置停在松手处；仅在角色轮廓真的越界时做 ≤2px 容差外的位移修正 | 夹紧改为位移量叠加；拖拽中 `isDraggingRef` 已禁止夹紧 |
| 开 / 关「自主漫步」 | 漫步期间纵向被夹导致漂移 | 漫步只改 X；轮廓尺寸过期时退到客户区并拒绝纵向漂移 | `step_pet_walk` 尺寸校验 + `compute_walk_step` 单测 |
| 开 / 关「锁定位置」 | 切换后位置被重写 | 仅切换状态，不写坐标 | `set_lock_position` 不调用任何位置写入 |
| 切换角色 | 状态动画差异 → 轮廓抖动 → 反复夹紧 | 轮廓取自布局盒，与动画无关，重报后不再触发夹紧 | `measureLayoutBox()` |
| 打开 / 关闭设置窗口 | 设置窗口抢焦点触发夹紧 | 仅夹紧一次且为 0 位移（角色本就在工作区内） | 同上 |
| 置顶 / 透明度 / 缩放变化 | 缩放后旧轮廓参与夹紧造成瞬移 | 尺寸变化即作废旧轮廓，前端强制重报后才允许夹紧 | `invalidate_rects_on_resize()` + `snapshot_*_bounds(inner_size)` + `pet:main-window-resized` 清缓存 |
| 多显示器 / DPI / 分辨率变化 | 旧坐标跨屏后夹紧到左上角 | 尺寸或显示器工作区变化时，超限修正被拒；窗口完全越界则显式归位右下角 | `is_correction_sane()` + 越界兜底归位 |

---

## 五、如果再出现位置异常，如何取到精确坐标

后端内置了零开销的追踪开关（默认关闭，不设置环境变量时只做一次 `env::var` 查询）：

```powershell
$env:PET_POS_TRACE = "$env:TEMP\pet_pos_trace.log"
npm.cmd run tauri dev     # 或直接运行打包好的 exe
# 复现问题后查看日志
Get-Content "$env:TEMP\pet_pos_trace.log"
```

日志会逐条记录每次夹紧的完整输入输出：

```text
[clamp] outer=(899,736) outer_size=390x495 inner_size=390x495 kind=content \
        ref=(37.0,124.0 186.0x196.0) visual=(954,922 279x294) correction=(0,0) \
        area=(0,0 2560x1529) scale=1.5 -> (899,736) changed=false sane=true applied=false
[clamp-rejected] correction=(-899,-736) exceeds window size 390x495
[persist-skipped] rejected pos=(-32000,-32000)
```

判读方法：
- `changed=false` 表示「本来就不需要动」——若此时角色仍在移动，说明位移来自 `walk`（看 `[walk]` 行）或系统（拖拽）。
- 出现 `[clamp-rejected]` 说明有脏几何数据：看同一行的 `ref`/`visual` 与 `inner_size` 是否匹配。
- 出现 `[persist-skipped]` / `[restore-skipped]` 说明保存的坐标本来就不可见。
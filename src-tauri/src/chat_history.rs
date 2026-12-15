use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::ensure_window_label;

/// 单角色本地聊天记录最大保留条数
pub const MAX_CHAT_HISTORY_MESSAGES: usize = 60;
/// 单条消息内容的最大字节数（与后端单次回复上限 128 KB 对齐，避免长回复落盘时被静默截尾）
pub const MAX_CHAT_MESSAGE_BYTES: usize = 128 * 1024;
/// 单角色聊天记录文件的内容预算（超出时优先保留最新消息）
pub const MAX_CHAT_HISTORY_BYTES: usize = 1024 * 1024;
/// 读取前允许的最大磁盘文件长度，超过即视为异常文件并转存备份
const MAX_CHAT_HISTORY_FILE_BYTES: u64 = 8 * 1024 * 1024;
const CHAT_HISTORY_DIR_NAME: &str = "chat_history";
/// 跨窗口同步事件名
const CHAT_HISTORY_EVENT: &str = "pet:chat-history-changed";

static CHAT_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);
/// 记录文件级别的进程内串行锁：保证「读取当前内容 → 合并去重 → 裁剪 → 原子写盘」整体不被交错
///
/// 命令层另有 `ChatHistoryState` 的单临界区；这把锁用于兜住直接调用文件层函数的并发
/// （单元测试与未来的内部调用），两层锁的获取顺序始终是「状态锁 → 文件锁」，不会互相等待。
static CHAT_HISTORY_IO_LOCK: Mutex<()> = Mutex::new(());

/// 持久化聊天消息条目（与前端 `ChatMessage` 对齐）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
}

/// 跨窗口聊天记录同步事件载荷（事件名：`pet:chat-history-changed`）
///
/// `revision` 为该角色本次提交的单调修订号，`clear_generation` 为清空代次，前端据此丢弃迟到事件。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryChangedEvent {
    pub pet_id: String,
    pub messages: Vec<ChatMessage>,
    pub revision: u64,
    pub clear_generation: u64,
}

/// 追加/迁移消息命令的返回值：合并裁剪后的完整记录 + 本次提交修订号 + 清空代次
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryAppendResult {
    pub messages: Vec<ChatMessage>,
    pub revision: u64,
    pub clear_generation: u64,
    pub discarded_stale: bool,
}

/// 清空聊天记录命令的返回值：本次递增后的修订号与清空代次
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryClearResult {
    pub revision: u64,
    pub clear_generation: u64,
}

/// 临界区内的可变状态：每个角色最近一次提交的修订号与清空代次
#[derive(Default)]
struct ChatHistoryInner {
    revisions: HashMap<String, u64>,
    clear_generations: HashMap<String, u64>,
}

/// 聊天记录写入的单一临界区：追加、整份覆盖、清空与修订号递增都在这把锁内完成
///
/// 前端不再需要「先读整份、再提交整份」，因此不会再出现两端读到同一快照后互相覆盖、
/// 或排队中的旧快照在清空之后把历史写回（复活）的问题。
#[derive(Default)]
pub struct ChatHistoryState {
    inner: Mutex<ChatHistoryInner>,
}

impl ChatHistoryState {
    /// 在唯一临界区内执行闭包；锁中毒时沿用内部数据继续，避免一次 panic 永久拒绝写入
    fn with_lock<T>(&self, f: impl FnOnce(&mut ChatHistoryInner) -> T) -> T {
        let mut guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        f(&mut guard)
    }

    /// 递增并返回该角色的提交修订号（从 1 开始单调递增，与磁盘内容无必然关系）
    fn next_revision(inner: &mut ChatHistoryInner, pet_id: &str) -> u64 {
        let entry = inner.revisions.entry(pet_id.to_string()).or_insert(0);
        *entry += 1;
        *entry
    }

    /// 获取该角色当前的清空代次
    fn current_clear_generation(inner: &ChatHistoryInner, pet_id: &str) -> u64 {
        *inner.clear_generations.get(pet_id).unwrap_or(&0)
    }

    /// 递增并返回该角色的清空代次（用于拦截早于本次清空的过期追加）
    fn next_clear_generation(inner: &mut ChatHistoryInner, pet_id: &str) -> u64 {
        let entry = inner
            .clear_generations
            .entry(pet_id.to_string())
            .or_insert(0);
        *entry += 1;
        *entry
    }
}

/// 判断是否为 Windows 设备保留文件名（大小写不敏感）
fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// 校验并净化角色 ID，仅允许长度 `<=64` 的 ASCII 字母、数字、下划线与连字符，拦截路径遍历与 Windows 保留名
pub fn sanitize_pet_id(pet_id: &str) -> Result<String, String> {
    let trimmed = pet_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || is_windows_reserved_name(trimmed)
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("无效的角色 ID，无法定位聊天记录文件".to_string());
    }
    Ok(trimmed.to_string())
}

fn truncate_to_bytes(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_string()
}

fn sanitize_messages(messages: &[ChatMessage]) -> Vec<ChatMessage> {
    let valid: Vec<ChatMessage> = messages
        .iter()
        .filter(|msg| {
            let role = msg.role.trim();
            (role == "user" || role == "assistant") && !msg.id.trim().is_empty()
        })
        .map(|msg| ChatMessage {
            id: msg.id.clone(),
            role: msg.role.trim().to_string(),
            content: truncate_to_bytes(&msg.content, MAX_CHAT_MESSAGE_BYTES),
            created_at: msg.created_at,
        })
        .collect();

    let start = valid.len().saturating_sub(MAX_CHAT_HISTORY_MESSAGES);
    let mut kept: Vec<ChatMessage> = Vec::with_capacity(valid.len() - start);
    let mut total_bytes = 0usize;
    // 从最新一条向前累积，保证裁剪时优先丢弃最旧的上下文
    for msg in valid[start..].iter().rev() {
        let extra = msg.id.len().saturating_add(msg.content.len());
        if !kept.is_empty() && total_bytes.saturating_add(extra) > MAX_CHAT_HISTORY_BYTES {
            break;
        }
        total_bytes = total_bytes.saturating_add(extra);
        kept.push(msg.clone());
    }
    kept.reverse();
    kept
}

/// 在文件锁内执行闭包；锁中毒时沿用内部数据继续
fn with_io_lock<T>(f: impl FnOnce() -> T) -> T {
    let _guard = match CHAT_HISTORY_IO_LOCK.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    f()
}

/// 按 id 去重：同一条消息（同 id）只保留首次出现的条目，重复追加幂等
fn dedupe_by_id(messages: &[ChatMessage]) -> Vec<ChatMessage> {
    let mut seen: HashSet<&str> = HashSet::with_capacity(messages.len());
    let mut unique: Vec<ChatMessage> = Vec::with_capacity(messages.len());
    for msg in messages {
        if seen.insert(msg.id.as_str()) {
            unique.push(msg.clone());
        }
    }
    unique
}

/// 解析指定角色的本机聊天记录文件路径（位于 `<app_config_dir>/chat_history/<pet_id>.json`）
pub fn resolve_chat_history_path(app: &AppHandle, pet_id: &str) -> Result<PathBuf, String> {
    let safe_id = sanitize_pet_id(pet_id)?;
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| err.to_string())?;
    Ok(config_dir
        .join(CHAT_HISTORY_DIR_NAME)
        .join(format!("{safe_id}.json")))
}

/// 读取记录文件的实际内容（不加锁的内部实现）
///
/// 三种情形严格区分，不再混成同一个「空历史」：
/// - 文件不存在 → `Ok(vec![])`，首次使用属正常；
/// - 读取失败（IO、权限、被占用等）→ `Err(...)`，绝不静默当成空历史；
/// - 内容损坏（非法 UTF-8、JSON 解析失败、超过 8 MB 上限）→ 先备份为 `<file>.corrupt`，
///   备份成功后才按空记录继续；备份失败返回 `Err`，原文件保持原样。
fn read_messages_tolerant(path: &Path) -> Result<Vec<ChatMessage>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }

    // 超大文件按损坏处理：先备份留档，避免一次性把异常大小的内容读进内存
    let meta = fs::metadata(path).map_err(|err| format!("读取聊天记录失败：{err}"))?;
    if meta.len() > MAX_CHAT_HISTORY_FILE_BYTES {
        backup_corrupt_file(path)?;
        return Ok(Vec::new());
    }

    let raw_bytes = fs::read(path).map_err(|err| format!("读取聊天记录失败：{err}"))?;
    let Ok(raw) = String::from_utf8(raw_bytes) else {
        // 非法 UTF-8 属于内容损坏：先备份留档，再按空记录继续
        backup_corrupt_file(path)?;
        return Ok(Vec::new());
    };

    match serde_json::from_str::<Vec<ChatMessage>>(&raw) {
        Ok(list) => Ok(sanitize_messages(&list)),
        Err(_) => {
            backup_corrupt_file(path)?;
            Ok(Vec::new())
        }
    }
}

/// 从指定路径读取聊天记录
///
/// 文件不存在返回空记录；读取失败返回错误；内容损坏时自动备份为 `<pet_id>.json.corrupt`
/// 并按空记录继续（备份失败则返回错误且保留原文件）。
pub fn load_chat_history_from_path(path: &Path) -> Result<Vec<ChatMessage>, String> {
    with_io_lock(|| read_messages_tolerant(path))
}

/// 将损坏的聊天记录文件移动（失败则复制）为 `.corrupt` 备份，避免反复解析失败
///
/// 备份是删除原文件的前置条件：只有确认备份文件存在且长度与原文件一致，才允许删除原文件。
fn backup_corrupt_file(path: &Path) -> Result<(), String> {
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return Err("无法解析聊天记录文件名，尚未备份损坏文件".to_string());
    };
    let corrupt_path = path.with_file_name(format!("{file_name}.corrupt"));
    let original_len = fs::metadata(path)
        .map_err(|err| format!("无法读取损坏聊天记录的大小，已保留原文件：{err}"))?
        .len();

    // 清理上一次的备份（清理失败不必报错，交给后续 rename/copy 判定）
    let _ = fs::remove_file(&corrupt_path);

    if fs::rename(path, &corrupt_path).is_ok() {
        return Ok(());
    }

    // rename 失败时退化为复制：必须校验备份完整，未校验通过绝不删除原文件
    if let Err(err) = fs::copy(path, &corrupt_path) {
        return Err(format!("备份损坏聊天记录失败，已保留原文件：{err}"));
    }
    let copied_len = fs::metadata(&corrupt_path)
        .map_err(|err| format!("无法校验损坏聊天记录备份，已保留原文件：{err}"))?
        .len();
    if copied_len != original_len {
        return Err(format!(
            "损坏聊天记录备份不完整（原文件 {original_len} 字节，备份 {copied_len} 字节），已保留原文件"
        ));
    }
    if let Err(err) = fs::remove_file(path) {
        return Err(format!(
            "损坏聊天记录已备份到 {}，但未能移除原文件：{err}",
            corrupt_path.display()
        ));
    }
    Ok(())
}

/// 原子写盘的内部实现（不加锁，便于被保存与追加复用）：唯一临时文件 + `sync_all` + `rename`
fn write_messages_atomic(
    path: &Path,
    messages: &[ChatMessage],
) -> Result<Vec<ChatMessage>, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析聊天记录目录".to_string())?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;

    let trimmed = sanitize_messages(messages);
    let serialized = serde_json::to_string_pretty(&trimmed).map_err(|err| err.to_string())?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("history.json");
    let seq = CHAT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!("{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        file.write_all(serialized.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    Ok(trimmed)
}

/// 将聊天记录原子写入指定路径（唯一临时文件 + `sync_all` + `rename`），最多保留最近 60 条
///
/// 这是「整份覆盖」语义，仅供兼容旧调用；新代码应使用 `append_messages_to_path`。
pub fn save_chat_history_to_path(
    path: &Path,
    messages: &[ChatMessage],
) -> Result<Vec<ChatMessage>, String> {
    with_io_lock(|| write_messages_atomic(path, messages))
}

/// 在同一临界区内把 messages 追加到 path 指向的记录：先读取当前内容，跳过 id 已存在的消息，再裁剪并原子写盘
///
/// 返回值 = 追加并裁剪后的完整记录。该函数只信任磁盘上的当前内容，不依赖调用方持有的快照，
/// 因此清空之后到达的迟到写入只会写入自身消息，旧记录不会被写回（复活）。
/// 读取失败时必须报错而不是按空记录继续，否则会用新增消息覆盖掉读不出来的原记录。
pub fn append_messages_to_path(
    path: &Path,
    messages: &[ChatMessage],
) -> Result<Vec<ChatMessage>, String> {
    with_io_lock(|| {
        // 读取与写入必须在同一把锁内完成，否则两个并发追加会各自读到旧内容后互相覆盖
        let mut merged = read_messages_tolerant(path)?;
        merged.extend(messages.iter().cloned());
        let merged = dedupe_by_id(&merged);
        write_messages_atomic(path, &merged)
    })
}

/// 在同一临界区内把旧版历史记录合并迁移到当前记录文件：
/// 先读取磁盘当前内容，将未出现过的旧消息按原顺序置于并发新消息之前（保留并发新消息不被覆盖），
/// 最后裁剪并原子写盘。
pub fn migrate_messages_to_path(
    path: &Path,
    legacy_messages: &[ChatMessage],
) -> Result<Vec<ChatMessage>, String> {
    with_io_lock(|| {
        let current = read_messages_tolerant(path)?;
        let existing_ids: HashSet<&str> = current.iter().map(|msg| msg.id.as_str()).collect();
        let mut legacy_seen: HashSet<&str> = HashSet::with_capacity(legacy_messages.len());
        let mut merged: Vec<ChatMessage> =
            Vec::with_capacity(legacy_messages.len().saturating_add(current.len()));

        for msg in legacy_messages {
            if !existing_ids.contains(msg.id.as_str()) && legacy_seen.insert(msg.id.as_str()) {
                merged.push(msg.clone());
            }
        }
        merged.extend(current);
        write_messages_atomic(path, &merged)
    })
}

/// 删除指定路径的聊天记录文件
pub fn clear_chat_history_at_path(path: &Path) -> Result<(), String> {
    with_io_lock(|| match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    })
}

/// 在临界区内执行带清空代次校验的追加，并返回 `(结果, 是否需要广播变更)`
fn append_chat_messages_in_state(
    state: &ChatHistoryState,
    path: &Path,
    pet_id: &str,
    messages: &[ChatMessage],
    expected_clear_generation: Option<u64>,
) -> Result<(ChatHistoryAppendResult, bool), String> {
    state.with_lock(|inner| {
        let clear_generation = ChatHistoryState::current_clear_generation(inner, pet_id);
        if expected_clear_generation.is_some_and(|expected| expected < clear_generation) {
            let latest = load_chat_history_from_path(path)?;
            let revision = *inner.revisions.get(pet_id).unwrap_or(&0);
            return Ok((
                ChatHistoryAppendResult {
                    messages: latest,
                    revision,
                    clear_generation,
                    discarded_stale: true,
                },
                false,
            ));
        }

        let saved = append_messages_to_path(path, messages)?;
        let revision = ChatHistoryState::next_revision(inner, pet_id);
        Ok((
            ChatHistoryAppendResult {
                messages: saved,
                revision,
                clear_generation,
                discarded_stale: false,
            },
            true,
        ))
    })
}

/// 在临界区内执行旧消息迁移，并返回合并后的最新快照与修订号
fn migrate_chat_history_in_state(
    state: &ChatHistoryState,
    path: &Path,
    pet_id: &str,
    legacy_messages: &[ChatMessage],
) -> Result<ChatHistoryAppendResult, String> {
    state.with_lock(|inner| {
        let saved = migrate_messages_to_path(path, legacy_messages)?;
        let revision = ChatHistoryState::next_revision(inner, pet_id);
        let clear_generation = ChatHistoryState::current_clear_generation(inner, pet_id);
        Ok(ChatHistoryAppendResult {
            messages: saved,
            revision,
            clear_generation,
            discarded_stale: false,
        })
    })
}

/// 在临界区内清空历史文件并推进修订号与清空代次
fn clear_chat_history_in_state(
    state: &ChatHistoryState,
    path: &Path,
    pet_id: &str,
) -> Result<(u64, u64), String> {
    state.with_lock(|inner| {
        // 删除失败（非 NotFound）直接报错：不递增修订号与代次，避免前端误以为已清空
        clear_chat_history_at_path(path)?;
        let revision = ChatHistoryState::next_revision(inner, pet_id);
        let clear_generation = ChatHistoryState::next_clear_generation(inner, pet_id);
        Ok((revision, clear_generation))
    })
}

/// 读取指定角色的本机持久化聊天记录
///
/// 读取需与写入共用同一把锁，放到阻塞线程池执行，避免写入方 fsync 时阻塞 IPC 主线程。
/// 读取失败（IO、权限、被占用等）会原样透出错误，不再静默当作空历史。
#[tauri::command]
pub async fn get_chat_history(
    pet_id: String,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<ChatMessage>, String> {
    ensure_window_label(&window, &["main", "chat", "settings"])?;
    let path = resolve_chat_history_path(&app, &pet_id)?;

    let app_for_read = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_read.state::<ChatHistoryState>();
        state.with_lock(|_inner| load_chat_history_from_path(&path))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// 将前端消息追加到指定角色的聊天记录，并向所有窗口广播带修订号的完整记录
///
/// 读取、去重、裁剪、落盘与修订号递增全部发生在同一临界区内，落盘包含 `sync_all`，
/// 因此整体放到阻塞线程池执行，避免阻塞 IPC 主线程。
#[tauri::command]
pub async fn append_chat_messages(
    pet_id: String,
    messages: Vec<ChatMessage>,
    expected_clear_generation: Option<u64>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<ChatHistoryAppendResult, String> {
    ensure_window_label(&window, &["main", "chat", "settings"])?;
    let safe_id = sanitize_pet_id(&pet_id)?;
    let path = resolve_chat_history_path(&app, &safe_id)?;

    let pet_id_for_lock = safe_id.clone();
    let app_for_append = app.clone();
    let (result, should_emit) = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_append.state::<ChatHistoryState>();
        append_chat_messages_in_state(
            &state,
            &path,
            &pet_id_for_lock,
            &messages,
            expected_clear_generation,
        )
    })
    .await
    .map_err(|err| err.to_string())??;

    if should_emit {
        let _ = app.emit(
            CHAT_HISTORY_EVENT,
            ChatHistoryChangedEvent {
                pet_id: safe_id,
                messages: result.messages.clone(),
                revision: result.revision,
                clear_generation: result.clear_generation,
            },
        );
    }
    Ok(result)
}

/// 在同一临界区内迁移旧版聊天记录：按 `id` 合并去重且不覆盖并发写入的新消息（仅允许 `main`/`chat` 窗口）
#[tauri::command]
pub async fn migrate_chat_history(
    pet_id: String,
    legacy_messages: Vec<ChatMessage>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<ChatHistoryAppendResult, String> {
    ensure_window_label(&window, &["main", "chat"])?;
    let safe_id = sanitize_pet_id(&pet_id)?;
    let path = resolve_chat_history_path(&app, &safe_id)?;

    let pet_id_for_lock = safe_id.clone();
    let app_for_migrate = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_migrate.state::<ChatHistoryState>();
        migrate_chat_history_in_state(&state, &path, &pet_id_for_lock, &legacy_messages)
    })
    .await
    .map_err(|err| err.to_string())??;

    let _ = app.emit(
        CHAT_HISTORY_EVENT,
        ChatHistoryChangedEvent {
            pet_id: safe_id,
            messages: result.messages.clone(),
            revision: result.revision,
            clear_generation: result.clear_generation,
        },
    );
    Ok(result)
}

/// 保存指定角色的整份聊天记录到本地文件，并向所有窗口广播同步事件
///
/// 兼容旧的整份覆盖调用；落盘包含 `sync_all`，必须放到阻塞线程池执行，避免阻塞 IPC 主线程。
#[tauri::command]
pub async fn save_chat_history(
    pet_id: String,
    messages: Vec<ChatMessage>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<ChatMessage>, String> {
    ensure_window_label(&window, &["main", "chat", "settings"])?;
    let safe_id = sanitize_pet_id(&pet_id)?;
    let path = resolve_chat_history_path(&app, &safe_id)?;

    let pet_id_for_lock = safe_id.clone();
    let app_for_write = app.clone();
    let (saved, revision, clear_generation) = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_write.state::<ChatHistoryState>();
        state.with_lock(|inner| -> Result<(Vec<ChatMessage>, u64, u64), String> {
            let saved = save_chat_history_to_path(&path, &messages)?;
            let revision = ChatHistoryState::next_revision(inner, &pet_id_for_lock);
            let clear_generation = ChatHistoryState::current_clear_generation(inner, &pet_id_for_lock);
            Ok((saved, revision, clear_generation))
        })
    })
    .await
    .map_err(|err| err.to_string())??;

    let _ = app.emit(
        CHAT_HISTORY_EVENT,
        ChatHistoryChangedEvent {
            pet_id: safe_id,
            messages: saved.clone(),
            revision,
            clear_generation,
        },
    );
    Ok(saved)
}

/// 清空指定角色的本地聊天记录文件，并在释放状态锁后向所有窗口广播空列表事件
///
/// 删除文件、递增修订号与递增清空代次均放到阻塞线程池临界区内完成；
/// 事件广播在锁外执行，避免监听器回调重入或阻塞其它角色的历史操作。
#[tauri::command]
pub async fn clear_chat_history(
    pet_id: String,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<ChatHistoryClearResult, String> {
    ensure_window_label(&window, &["main", "chat", "settings"])?;
    let safe_id = sanitize_pet_id(&pet_id)?;
    let path = resolve_chat_history_path(&app, &safe_id)?;

    let pet_id_for_lock = safe_id.clone();
    let app_for_clear = app.clone();
    let (revision, clear_generation) = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_clear.state::<ChatHistoryState>();
        clear_chat_history_in_state(&state, &path, &pet_id_for_lock)
    })
    .await
    .map_err(|err| err.to_string())??;

    let _ = app.emit(
        CHAT_HISTORY_EVENT,
        ChatHistoryChangedEvent {
            pet_id: safe_id,
            messages: Vec::new(),
            revision,
            clear_generation,
        },
    );
    Ok(ChatHistoryClearResult {
        revision,
        clear_generation,
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        append_chat_messages_in_state, append_messages_to_path, clear_chat_history_at_path,
        clear_chat_history_in_state, load_chat_history_from_path, migrate_chat_history_in_state,
        sanitize_pet_id, save_chat_history_to_path, ChatHistoryInner, ChatHistoryState, ChatMessage,
        MAX_CHAT_HISTORY_MESSAGES,
    };

    fn make_temp_dir(tag: &str) -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        // 写入 crate 的 target 目录而非系统临时目录：避免受限环境/杀软对 %TEMP% 的写入拦截导致测试假失败
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "desktop-pet-chat-history-{tag}-{}-{stamp}",
                std::process::id()
            ))
    }

    fn make_msg(id: &str, created_at: i64) -> ChatMessage {
        ChatMessage {
            id: id.to_string(),
            role: "user".to_string(),
            content: format!("内容 {id}"),
            created_at,
        }
    }

    #[test]
    fn sanitize_pet_id_blocks_traversal_and_accepts_safe_ids() {
        assert_eq!(sanitize_pet_id("hutao").unwrap(), "hutao");
        assert_eq!(sanitize_pet_id("  aemeath_01-v2  ").unwrap(), "aemeath_01-v2");

        assert!(sanitize_pet_id("").is_err());
        assert!(sanitize_pet_id("   ").is_err());
        assert!(sanitize_pet_id("../secret").is_err());
        assert!(sanitize_pet_id("a/b").is_err());
        assert!(sanitize_pet_id("a\\b").is_err());
        assert!(sanitize_pet_id("pet.json").is_err());
        assert!(sanitize_pet_id("胡桃").is_err());

        // 长度限制 <= 64 字符
        assert_eq!(sanitize_pet_id(&"a".repeat(64)).unwrap().len(), 64);
        assert!(sanitize_pet_id(&"a".repeat(65)).is_err());

        // Windows 设备保留名（大小写不敏感）必须拦截
        for reserved in [
            "CON", "con", "Prn", "AUX", "nul", "COM1", "com9", "LPT1", "lpt9",
        ] {
            assert!(
                sanitize_pet_id(reserved).is_err(),
                "Windows 保留名 {reserved} 必须被拦截"
            );
        }
    }

    #[test]
    fn save_load_truncates_to_60_and_handles_corrupt_backup() {
        let dir = make_temp_dir("roundtrip");
        let path = dir.join("hutao.json");

        let mut msgs = Vec::new();
        for i in 0..75 {
            msgs.push(ChatMessage {
                id: format!("msg-{i}"),
                role: if i % 2 == 0 { "user" } else { "assistant" }.to_string(),
                content: format!("内容 {i}"),
                created_at: 1700000000 + i,
            });
        }

        let saved = save_chat_history_to_path(&path, &msgs).expect("原子保存聊天记录失败");
        assert_eq!(saved.len(), MAX_CHAT_HISTORY_MESSAGES);
        assert_eq!(saved.first().unwrap().id, "msg-15");
        assert_eq!(saved.last().unwrap().id, "msg-74");

        let loaded = load_chat_history_from_path(&path).expect("读取聊天记录失败");
        assert_eq!(loaded, saved);

        // 模拟文件损坏，验证自动备份为 .corrupt 并返回空数组
        fs::write(&path, "{ corrupt json").expect("写入损坏文件失败");
        let fallback = load_chat_history_from_path(&path).expect("损坏文件应备份后按空记录继续");
        assert!(fallback.is_empty());
        assert!(dir.join("hutao.json.corrupt").is_file());

        // 清空不存在或已存在文件均不应报错
        save_chat_history_to_path(&path, &msgs[..2]).expect("重新保存失败");
        assert!(path.is_file());
        clear_chat_history_at_path(&path).expect("清空聊天记录失败");
        assert!(!path.exists());
        clear_chat_history_at_path(&path).expect("重复清空应幂等成功");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 并发追加两条消息不会互相覆盖() {
        let dir = make_temp_dir("concurrent-append");
        let path = dir.join("hutao.json");

        let left_path = path.clone();
        let right_path = path.clone();
        let left = std::thread::spawn(move || {
            append_messages_to_path(&left_path, &[make_msg("msg-a", 1700000001)])
        });
        let right = std::thread::spawn(move || {
            append_messages_to_path(&right_path, &[make_msg("msg-b", 1700000002)])
        });

        left.join().expect("左侧追加线程崩溃").expect("左侧追加失败");
        right
            .join()
            .expect("右侧追加线程崩溃")
            .expect("右侧追加失败");

        let loaded = load_chat_history_from_path(&path).expect("读取聊天记录失败");
        let ids: Vec<&str> = loaded.iter().map(|msg| msg.id.as_str()).collect();
        assert_eq!(loaded.len(), 2, "两条并发追加的消息都必须落盘，实际为 {ids:?}");
        assert!(ids.contains(&"msg-a"), "缺少 msg-a，实际为 {ids:?}");
        assert!(ids.contains(&"msg-b"), "缺少 msg-b，实际为 {ids:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 重复追加同一条消息只保留一条() {
        let dir = make_temp_dir("dedupe-append");
        let path = dir.join("hutao.json");
        let msg = make_msg("msg-dup", 1700000003);

        let first = append_messages_to_path(&path, std::slice::from_ref(&msg)).expect("首次追加失败");
        assert_eq!(first.len(), 1);

        let second =
            append_messages_to_path(&path, std::slice::from_ref(&msg)).expect("重复追加失败");
        assert_eq!(second.len(), 1, "同 id 消息重复追加必须幂等");
        assert_eq!(second[0].id, "msg-dup");

        let loaded = load_chat_history_from_path(&path).expect("读取聊天记录失败");
        assert_eq!(loaded, second, "磁盘内容应与返回值一致");
        assert_eq!(loaded.len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 清空后旧快照追加不会复活历史() {
        let dir = make_temp_dir("clear-then-append");
        let path = dir.join("hutao.json");

        let old = append_messages_to_path(
            &path,
            &[make_msg("msg-old-1", 1700000004), make_msg("msg-old-2", 1700000005)],
        )
        .expect("首次追加失败");
        assert_eq!(old.len(), 2);

        clear_chat_history_at_path(&path).expect("清空聊天记录失败");
        assert!(!path.exists());

        // 模拟排队中的「旧快照」写入：追加语义只并入本次消息，不信任调用方快照
        let after = append_messages_to_path(&path, &[make_msg("msg-new-1", 1700000006)])
            .expect("清空后追加失败");
        assert_eq!(after.len(), 1, "清空后的追加不得带回旧记录");
        assert_eq!(after[0].id, "msg-new-1");

        let loaded = load_chat_history_from_path(&path).expect("读取聊天记录失败");
        assert_eq!(loaded, after);
        assert!(loaded.iter().all(|msg| msg.id == "msg-new-1"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 追加会先备份损坏文件再按空记录继续() {
        let dir = make_temp_dir("append-corrupt");
        let path = dir.join("hutao.json");
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        fs::write(&path, "{ corrupt json").expect("写入损坏文件失败");

        let appended = append_messages_to_path(&path, &[make_msg("msg-after-corrupt", 1)])
            .expect("损坏文件上的追加失败");
        assert_eq!(appended.len(), 1);
        assert_eq!(appended[0].id, "msg-after-corrupt");
        assert!(
            dir.join("hutao.json.corrupt").is_file(),
            "损坏文件必须先备份再继续"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 读取不存在的记录文件返回空且不报错() {
        let dir = make_temp_dir("load-missing");
        let path = dir.join("hutao.json");
        assert!(!path.exists(), "测试前置：记录文件不应存在");

        let loaded = load_chat_history_from_path(&path).expect("文件不存在属正常情形，不应报错");
        assert!(loaded.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 记录路径读取失败时返回错误而不是空历史() {
        let dir = make_temp_dir("load-unreadable");
        fs::create_dir_all(&dir).expect("创建测试目录失败");

        // Windows 上稳定的构造方式：把记录路径做成目录，按文件读取必定失败。
        // 相比「只读属性 / 独占打开」，这个办法不依赖进程权限与杀软行为，CI 上结果一致。
        let path = dir.join("hutao.json");
        fs::create_dir(&path).expect("创建同名目录失败");

        let err = load_chat_history_from_path(&path).expect_err("读取目录必须返回错误");
        assert!(
            err.contains("读取聊天记录失败"),
            "错误信息应可读，实际为 {err}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 损坏记录备份成功后才删除原文件() {
        let dir = make_temp_dir("corrupt-backup-ok");
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        let path = dir.join("hutao.json");
        fs::write(&path, "{ corrupt json").expect("写入损坏文件失败");

        let loaded = load_chat_history_from_path(&path).expect("损坏文件应备份后按空记录继续");
        assert!(loaded.is_empty());

        let backup = dir.join("hutao.json.corrupt");
        assert!(backup.is_file(), "损坏文件必须留档为 .corrupt");
        assert_eq!(
            fs::read_to_string(&backup).expect("读取备份失败"),
            "{ corrupt json",
            "备份内容应与原文件一致"
        );
        assert!(!path.exists(), "备份确认完整后原文件才允许移除");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 备份失败时保留原文件并返回错误() {
        let dir = make_temp_dir("corrupt-backup-fail");
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        let path = dir.join("hutao.json");
        fs::write(&path, "{ corrupt json").expect("写入损坏文件失败");

        // 用与备份文件同名的目录让 rename 与 copy 同时失败（Windows 上稳定，不依赖文件锁或权限）
        fs::create_dir(dir.join("hutao.json.corrupt")).expect("创建占位目录失败");

        let err = load_chat_history_from_path(&path).expect_err("备份失败必须返回错误");
        assert!(err.contains("备份"), "错误信息应说明备份失败，实际为 {err}");
        assert!(path.is_file(), "备份失败时绝不能删除原文件");
        assert_eq!(
            fs::read_to_string(&path).expect("读取原文件失败"),
            "{ corrupt json",
            "原文件内容必须保持原样"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 修订号按角色单调递增() {
        let mut inner = ChatHistoryInner::default();

        assert_eq!(ChatHistoryState::next_revision(&mut inner, "hutao"), 1);
        assert_eq!(ChatHistoryState::next_revision(&mut inner, "hutao"), 2);
        assert_eq!(ChatHistoryState::next_revision(&mut inner, "hutao"), 3);

        // 不同角色的修订号互相独立
        assert_eq!(ChatHistoryState::next_revision(&mut inner, "odette"), 1);
        assert_eq!(ChatHistoryState::next_revision(&mut inner, "hutao"), 4);
    }

    #[test]
    fn 清空代次拦截过期追加且不同角色互不干扰() {
        let dir = make_temp_dir("clear-generation-guard");
        let path_hutao = dir.join("hutao.json");
        let path_odette = dir.join("odette.json");
        let state = ChatHistoryState::default();

        // 1. 第 0 代正常追加
        let (first, emit_first) = append_chat_messages_in_state(
            &state,
            &path_hutao,
            "hutao",
            &[make_msg("m1", 100)],
            Some(0),
        )
        .unwrap();
        assert!(emit_first);
        assert!(!first.discarded_stale);
        assert_eq!(first.clear_generation, 0);
        assert_eq!(first.messages.len(), 1);

        // 2. 清空后，hutao 的 clear_generation 变为 1，odette 仍为 0
        let (_clear_rev, gen_after_clear) =
            clear_chat_history_in_state(&state, &path_hutao, "hutao").unwrap();
        assert_eq!(gen_after_clear, 1);

        // 3. 携带过期代次 expected_clear_generation = 0 的迟到追加必须被丢弃
        let (stale_res, emit_stale) = append_chat_messages_in_state(
            &state,
            &path_hutao,
            "hutao",
            &[make_msg("m-stale", 101)],
            Some(0),
        )
        .unwrap();
        assert!(!emit_stale);
        assert!(stale_res.discarded_stale);
        assert_eq!(stale_res.clear_generation, 1);
        assert!(stale_res.messages.is_empty());
        assert!(load_chat_history_from_path(&path_hutao).unwrap().is_empty());

        // 4. 携带最新代次 expected_clear_generation = 1 或未传（None）时正常追加
        let (fresh_res, emit_fresh) = append_chat_messages_in_state(
            &state,
            &path_hutao,
            "hutao",
            &[make_msg("m2", 102)],
            Some(1),
        )
        .unwrap();
        assert!(emit_fresh);
        assert!(!fresh_res.discarded_stale);
        assert_eq!(fresh_res.messages.len(), 1);
        assert_eq!(fresh_res.messages[0].id, "m2");

        // 5. odette 代次不受 hutao 清空影响
        let (odette_res, _) = append_chat_messages_in_state(
            &state,
            &path_odette,
            "odette",
            &[make_msg("o1", 103)],
            Some(0),
        )
        .unwrap();
        assert!(!odette_res.discarded_stale);
        assert_eq!(odette_res.clear_generation, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 迁移合并保留并发新消息且按id去重() {
        let dir = make_temp_dir("migrate-merge");
        let path = dir.join("hutao.json");
        let state = ChatHistoryState::default();

        // 模拟迁移完成前已有并发写入的新消息（含同 id 新内容）
        append_messages_to_path(
            &path,
            &[
                ChatMessage {
                    id: "shared-id".to_string(),
                    role: "user".to_string(),
                    content: "并发最新内容".to_string(),
                    created_at: 200,
                },
                make_msg("concurrent-new", 201),
            ],
        )
        .unwrap();

        let legacy = vec![
            make_msg("legacy-1", 100),
            ChatMessage {
                id: "shared-id".to_string(),
                role: "user".to_string(),
                content: "旧版过时内容".to_string(),
                created_at: 150,
            },
            make_msg("legacy-1", 100), // 旧数据内部重复
        ];

        let migrated =
            migrate_chat_history_in_state(&state, &path, "hutao", &legacy).expect("迁移应成功");
        assert_eq!(migrated.revision, 1);
        assert!(!migrated.discarded_stale);
        let ids: Vec<&str> = migrated.messages.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["legacy-1", "shared-id", "concurrent-new"]);
        assert_eq!(migrated.messages[1].content, "并发最新内容");

        let _ = fs::remove_dir_all(&dir);
    }
}
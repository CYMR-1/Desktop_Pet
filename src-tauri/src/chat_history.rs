use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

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

static CHAT_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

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
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryChangedEvent {
    pub pet_id: String,
    pub messages: Vec<ChatMessage>,
}

/// 聊天记录文件读写串行锁，防止多窗口并发写入互相覆盖
#[derive(Default)]
pub struct ChatHistoryState {
    lock: Mutex<()>,
}

/// 校验并净化角色 ID，仅允许 ASCII 字母、数字、下划线与连字符，防止路径遍历
pub fn sanitize_pet_id(pet_id: &str) -> Result<String, String> {
    let trimmed = pet_id.trim();
    if trimmed.is_empty()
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

/// 从指定路径读取聊天记录；文件损坏时自动备份为 `<pet_id>.json.corrupt` 并返回空数组
pub fn load_chat_history_from_path(path: &Path) -> Vec<ChatMessage> {
    if !path.exists() {
        return Vec::new();
    }

    // 超大文件直接按损坏处理：避免一次性把异常大小的内容读进内存
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > MAX_CHAT_HISTORY_FILE_BYTES {
            backup_corrupt_file(path);
            return Vec::new();
        }
    }

    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };

    match serde_json::from_str::<Vec<ChatMessage>>(&raw) {
        Ok(list) => sanitize_messages(&list),
        Err(_) => {
            backup_corrupt_file(path);
            Vec::new()
        }
    }
}

/// 将损坏的聊天记录文件移动（失败则复制）为 `.corrupt` 备份，避免反复解析失败
fn backup_corrupt_file(path: &Path) {
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    let corrupt_path = path.with_file_name(format!("{file_name}.corrupt"));
    let _ = fs::remove_file(&corrupt_path);
    if fs::rename(path, &corrupt_path).is_err() {
        let _ = fs::copy(path, &corrupt_path);
        let _ = fs::remove_file(path);
    }
}

/// 将聊天记录原子写入指定路径（唯一临时文件 + `sync_all` + `rename`），最多保留最近 60 条
pub fn save_chat_history_to_path(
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

/// 删除指定路径的聊天记录文件
pub fn clear_chat_history_at_path(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

/// 读取指定角色的本机持久化聊天记录
///
/// 读取需与写入共用同一把文件锁，放到阻塞线程池执行，避免写入方 fsync 时阻塞 IPC 主线程。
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
        let _guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        load_chat_history_from_path(&path)
    })
    .await
    .map_err(|err| err.to_string())
}

/// 保存指定角色的聊天记录到本地文件，并向所有窗口广播同步事件
///
/// 落盘包含 `sync_all`，必须放到阻塞线程池执行，避免阻塞 IPC 主线程。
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

    let app_for_write = app.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_write.state::<ChatHistoryState>();
        let _guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        save_chat_history_to_path(&path, &messages)
    })
    .await
    .map_err(|err| err.to_string())??;

    let _ = app.emit(
        "pet:chat-history-changed",
        ChatHistoryChangedEvent {
            pet_id: safe_id,
            messages: saved.clone(),
        },
    );
    Ok(saved)
}

/// 清空指定角色的本地聊天记录文件，并向所有窗口广播空列表事件
#[tauri::command]
pub fn clear_chat_history(
    pet_id: String,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, ChatHistoryState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["main", "chat", "settings"])?;
    let safe_id = sanitize_pet_id(&pet_id)?;
    let path = resolve_chat_history_path(&app, &safe_id)?;
    {
        let _guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        clear_chat_history_at_path(&path)?;
    }

    let _ = app.emit(
        "pet:chat-history-changed",
        ChatHistoryChangedEvent {
            pet_id: safe_id,
            messages: Vec::new(),
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        clear_chat_history_at_path, load_chat_history_from_path, sanitize_pet_id,
        save_chat_history_to_path, ChatMessage, MAX_CHAT_HISTORY_MESSAGES,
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

        let loaded = load_chat_history_from_path(&path);
        assert_eq!(loaded, saved);

        // 模拟文件损坏，验证自动备份为 .corrupt 并返回空数组
        fs::write(&path, "{ corrupt json").expect("写入损坏文件失败");
        let fallback = load_chat_history_from_path(&path);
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
}

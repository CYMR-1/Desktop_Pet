use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Notify;

use crate::{catalog, PetWindowState};

const MAX_HISTORY_MESSAGES: usize = 20;
const BUBBLE_SUMMARY_MAX_CHARS: usize = 60;
const CONNECT_TIMEOUT_SECS: u64 = 15;
const STREAM_READ_TIMEOUT_SECS: u64 = 90;
const TEST_TIMEOUT_SECS: u64 = 15;

/// 前端传入的对话消息结构
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequestMessage {
    pub role: String,
    pub content: String,
}

/// 流式输出增量事件载荷（事件名：`pet:chat-delta`）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDeltaEvent {
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    pub error: Option<String>,
}

/// 连通性测试结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub reply_preview: String,
}

#[derive(Clone)]
struct CancelToken {
    cancelled: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl CancelToken {
    fn new() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

/// 将异步 Future 与取消通知竞争执行，被取消时立即返回 None
async fn race_with_cancel<F, T>(cancel_token: &CancelToken, fut: F) -> Option<T>
where
    F: std::future::Future<Output = T>,
{
    if cancel_token.is_cancelled() {
        return None;
    }
    let mut fut = std::pin::pin!(fut);
    let mut notified = std::pin::pin!(cancel_token.notify.notified());
    std::future::poll_fn(|cx| {
        if cancel_token.is_cancelled() {
            return std::task::Poll::Ready(None);
        }
        if notified.as_mut().poll(cx).is_ready() || cancel_token.is_cancelled() {
            return std::task::Poll::Ready(None);
        }
        match fut.as_mut().poll(cx) {
            std::task::Poll::Ready(val) => std::task::Poll::Ready(Some(val)),
            std::task::Poll::Pending => std::task::Poll::Pending,
        }
    })
    .await
}

/// 维护进行中的对话取消标志
#[derive(Default)]
pub struct LlmChatState {
    requests: Mutex<HashMap<String, CancelToken>>,
}

impl LlmChatState {
    fn register(&self, request_id: &str) -> CancelToken {
        let token = CancelToken::new();
        let mut guard = match self.requests.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.insert(request_id.to_string(), token.clone());
        token
    }

    fn cancel(&self, request_id: &str) {
        let token = {
            let guard = match self.requests.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.get(request_id).cloned()
        };
        if let Some(token) = token {
            token.cancel();
        }
    }

    fn remove(&self, request_id: &str) {
        let mut guard = match self.requests.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.remove(request_id);
    }
}

struct RequestCleanupGuard<'a> {
    state: &'a LlmChatState,
    request_id: String,
}

impl Drop for RequestCleanupGuard<'_> {
    fn drop(&mut self) {
        self.state.remove(&self.request_id);
    }
}

/// 校验并归一化 OpenAI 兼容的 `/chat/completions` 接口地址
pub fn normalize_chat_completions_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err("请先在设置中填写大模型接口地址（Base URL）".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Base URL 必须以 http:// 或 https:// 开头".to_string());
    }
    let cleaned = trimmed.trim_end_matches('/');
    if cleaned.to_ascii_lowercase().ends_with("/chat/completions") {
        Ok(cleaned.to_string())
    } else {
        Ok(format!("{cleaned}/chat/completions"))
    }
}

/// 将模型回复整理为单行精简摘要（不超过指定字符数），用于主窗口气泡联动展示
pub fn summarize_reply_for_bubble(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let single_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = single_line.chars().count();
    if count <= max_chars {
        return single_line;
    }
    if max_chars == 1 {
        return "…".to_string();
    }
    let prefix: String = single_line.chars().take(max_chars - 1).collect();
    format!("{prefix}…")
}

/// SSE 单行解析结果
#[derive(Debug, PartialEq, Eq)]
enum SseLineAction {
    Ignore,
    Done,
    Delta(String),
}

/// 解析单行 SSE 文本（仅处理 `data:` 行）
fn parse_sse_line(raw_line: &str) -> SseLineAction {
    let line = raw_line.trim_end_matches('\r').trim();
    if line.is_empty() || line.starts_with(':') {
        return SseLineAction::Ignore;
    }
    let Some(payload) = line.strip_prefix("data:") else {
        return SseLineAction::Ignore;
    };
    let payload = payload.trim();
    if payload.is_empty() {
        return SseLineAction::Ignore;
    }
    if payload == "[DONE]" {
        return SseLineAction::Done;
    }
    let Ok(json_val) = serde_json::from_str::<Value>(payload) else {
        return SseLineAction::Ignore;
    };
    if let Some(delta) = extract_delta_content(&json_val) {
        if !delta.is_empty() {
            return SseLineAction::Delta(delta);
        }
    }
    SseLineAction::Ignore
}

fn extract_delta_content(val: &Value) -> Option<String> {
    let choice = val.get("choices")?.get(0)?;
    if let Some(content) = choice
        .get("delta")
        .and_then(|delta| delta.get("content"))
        .and_then(Value::as_str)
    {
        return Some(content.to_string());
    }
    if let Some(content) = choice
        .get("message")
        .and_then(|msg| msg.get("content"))
        .and_then(Value::as_str)
    {
        return Some(content.to_string());
    }
    None
}

fn extract_non_stream_content(val: &Value) -> Option<String> {
    val.get("choices")?
        .get(0)?
        .get("message")?
        .get("content")?
        .as_str()
        .map(|s| s.to_string())
}

fn extract_api_error_message(body: &str, status_code: u16) -> String {
    if let Ok(json_val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = json_val
            .get("error")
            .and_then(|err| err.get("message"))
            .and_then(Value::as_str)
        {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return format!("接口返回错误（HTTP {status_code}）：{trimmed}");
            }
        }
        if let Some(msg) = json_val.get("message").and_then(Value::as_str) {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return format!("接口返回错误（HTTP {status_code}）：{trimmed}");
            }
        }
    }
    format!("接口请求失败，HTTP 状态码 {status_code}")
}

fn emit_chat_delta(
    app: &AppHandle,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
) {
    let _ = app.emit(
        "pet:chat-delta",
        ChatDeltaEvent {
            request_id: request_id.to_string(),
            delta,
            done,
            error,
        },
    );
}

fn build_chat_payload_messages(
    system_prompt: &str,
    history: &[ChatRequestMessage],
) -> Vec<Value> {
    let mut payload = Vec::new();
    let trimmed_prompt = system_prompt.trim();
    if !trimmed_prompt.is_empty() {
        payload.push(json!({
            "role": "system",
            "content": trimmed_prompt,
        }));
    }
    let start = history.len().saturating_sub(MAX_HISTORY_MESSAGES);
    for msg in &history[start..] {
        let role = msg.role.trim();
        if role != "user" && role != "assistant" {
            continue;
        }
        if msg.content.trim().is_empty() {
            continue;
        }
        payload.push(json!({
            "role": role,
            "content": msg.content,
        }));
    }
    payload
}

/// 发起流式或非流式 AI 对话请求，实时通过 `pet:chat-delta` 推送增量内容
#[tauri::command]
pub async fn send_llm_chat(
    request_id: String,
    messages: Vec<ChatRequestMessage>,
    app: AppHandle,
    pet_state: State<'_, PetWindowState>,
    chat_state: State<'_, LlmChatState>,
) -> Result<String, String> {
    let settings = pet_state.snapshot_settings();
    if !settings.llm.enabled {
        return Err("AI 对话功能尚未启用，请先在设置中开启".to_string());
    }

    let endpoint = normalize_chat_completions_url(&settings.llm.base_url)?;
    let model = settings.llm.model.trim().to_string();
    if model.is_empty() {
        return Err("请先在设置中填写模型名称（Model）".to_string());
    }
    let api_key = settings.llm.api_key.trim().to_string();
    let system_prompt = if settings.llm.system_prompt.trim().is_empty() {
        catalog::default_system_prompt_for_pet(&settings.pet_id).to_string()
    } else {
        settings.llm.system_prompt.trim().to_string()
    };

    let payload_messages = build_chat_payload_messages(&system_prompt, &messages);
    let cancel_token = chat_state.register(&request_id);
    let _cleanup = RequestCleanupGuard {
        state: &chat_state,
        request_id: request_id.clone(),
    };

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .read_timeout(Duration::from_secs(STREAM_READ_TIMEOUT_SECS))
        .build()
        .map_err(|err| format!("初始化 HTTP 客户端失败: {err}"))?;

    let mut request = client.post(&endpoint).json(&json!({
        "model": model,
        "messages": payload_messages,
        "stream": true,
    }));
    if !api_key.is_empty() {
        request = request.bearer_auth(&api_key);
    }

    let response = match race_with_cancel(&cancel_token, request.send()).await {
        None => {
            emit_chat_delta(&app, &request_id, String::new(), true, None);
            return Ok(String::new());
        }
        Some(Ok(resp)) => resp,
        Some(Err(err)) => {
            let msg = format!("连接大模型接口失败: {err}");
            emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
            return Err(msg);
        }
    };

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let msg = extract_api_error_message(&body, status.as_u16());
        emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
        return Err(msg);
    }

    let is_sse = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|val| val.to_str().ok())
        .map(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
        .unwrap_or(false);

    let mut full_reply = String::new();

    if is_sse {
        let mut response = response;
        let mut raw_buf: Vec<u8> = Vec::new();
        let mut stream_done = false;

        while !stream_done {
            if cancel_token.is_cancelled() {
                break;
            }

            let chunk_opt = match race_with_cancel(&cancel_token, response.chunk()).await {
                None => break,
                Some(Ok(chunk)) => chunk,
                Some(Err(err)) => {
                    let msg = format!("读取流式响应失败: {err}");
                    emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
                    return Err(msg);
                }
            };

            let Some(chunk) = chunk_opt else {
                break;
            };
            raw_buf.extend_from_slice(&chunk);

            // 仅切分到最后一个换行符为止，保证跨块多字节 UTF-8 字符完整性
            if let Some(last_nl) = raw_buf.iter().rposition(|&b| b == b'\n') {
                let complete_bytes: Vec<u8> = raw_buf.drain(..=last_nl).collect();
                let text = String::from_utf8_lossy(&complete_bytes);
                for line in text.split('\n') {
                    if cancel_token.is_cancelled() {
                        stream_done = true;
                        break;
                    }
                    match parse_sse_line(line) {
                        SseLineAction::Ignore => {}
                        SseLineAction::Done => {
                            stream_done = true;
                            break;
                        }
                        SseLineAction::Delta(delta) => {
                            full_reply.push_str(&delta);
                            emit_chat_delta(&app, &request_id, delta, false, None);
                        }
                    }
                }
            }
        }

        if !stream_done && !cancel_token.is_cancelled() && !raw_buf.is_empty() {
            let text = String::from_utf8_lossy(&raw_buf);
            for line in text.split('\n') {
                match parse_sse_line(line) {
                    SseLineAction::Ignore => {}
                    SseLineAction::Done => break,
                    SseLineAction::Delta(delta) => {
                        full_reply.push_str(&delta);
                        emit_chat_delta(&app, &request_id, delta, false, None);
                    }
                }
            }
        }
    } else {
        let body = match race_with_cancel(&cancel_token, response.text()).await {
            Some(Ok(text)) => text,
            Some(Err(err)) => {
                let msg = format!("读取大模型响应失败: {err}");
                emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
                return Err(msg);
            }
            None => {
                emit_chat_delta(&app, &request_id, String::new(), true, None);
                return Ok(String::new());
            }
        };

        if !cancel_token.is_cancelled() {
            let json_val: Value = match serde_json::from_str(&body) {
                Ok(val) => val,
                Err(err) => {
                    let msg = format!("解析大模型响应 JSON 失败: {err}");
                    emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
                    return Err(msg);
                }
            };
            if let Some(err_msg) = json_val
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                let msg = format!("接口返回错误：{err_msg}");
                emit_chat_delta(&app, &request_id, String::new(), true, Some(msg.clone()));
                return Err(msg);
            }
            if let Some(content) = extract_non_stream_content(&json_val) {
                if !content.is_empty() {
                    full_reply.push_str(&content);
                    emit_chat_delta(&app, &request_id, content, false, None);
                }
            }
        }
    }

    emit_chat_delta(&app, &request_id, String::new(), true, None);

    if !cancel_token.is_cancelled() && !full_reply.trim().is_empty() {
        let summary = summarize_reply_for_bubble(&full_reply, BUBBLE_SUMMARY_MAX_CHARS);
        if !summary.is_empty() {
            let _ = app.emit("pet:chat-reply-bubble", summary);
        }
    }

    Ok(full_reply)
}

/// 取消指定 requestId 的流式对话请求
#[tauri::command]
pub fn cancel_llm_chat(request_id: String, chat_state: State<'_, LlmChatState>) {
    chat_state.cancel(&request_id);
}

/// 使用轻量非流式请求测试大模型接口连通性
#[tauri::command]
pub async fn test_llm_connection(
    base_url: String,
    model: String,
    api_key: String,
) -> Result<LlmTestResult, String> {
    let endpoint = normalize_chat_completions_url(&base_url)?;
    let model_name = model.trim().to_string();
    if model_name.is_empty() {
        return Err("请先填写模型名称（Model）".to_string());
    }
    let key = api_key.trim().to_string();

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .build()
        .map_err(|err| format!("初始化 HTTP 客户端失败: {err}"))?;

    let start = Instant::now();
    let mut request = client.post(&endpoint).json(&json!({
        "model": model_name,
        "messages": [
            {
                "role": "user",
                "content": "你好"
            }
        ],
        "max_tokens": 16,
        "stream": false,
    }));
    if !key.is_empty() {
        request = request.bearer_auth(&key);
    }

    let response = request
        .send()
        .await
        .map_err(|err| format!("连接测试失败: {err}"))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|err| format!("读取测试响应失败: {err}"))?;
    if !status.is_success() {
        return Err(extract_api_error_message(&body, status.as_u16()));
    }

    let json_val: Value =
        serde_json::from_str(&body).map_err(|err| format!("解析测试响应 JSON 失败: {err}"))?;
    if let Some(err_msg) = json_val
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
    {
        return Err(format!("接口返回错误：{err_msg}"));
    }

    let reply_raw = extract_non_stream_content(&json_val).unwrap_or_default();
    let reply_preview = if reply_raw.trim().is_empty() {
        "连接成功".to_string()
    } else {
        summarize_reply_for_bubble(&reply_raw, BUBBLE_SUMMARY_MAX_CHARS)
    };

    Ok(LlmTestResult {
        ok: true,
        latency_ms: start.elapsed().as_millis() as u64,
        reply_preview,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_chat_completions_url, parse_sse_line, summarize_reply_for_bubble, SseLineAction,
    };

    #[test]
    fn normalize_chat_completions_url_handles_schemes_and_suffixes() {
        assert_eq!(
            normalize_chat_completions_url("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("  https://api.openai.com/v1///  ").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("http://127.0.0.1:11434/v1/chat/completions/").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );

        assert!(normalize_chat_completions_url("").is_err());
        assert!(normalize_chat_completions_url("ftp://example.com/v1").is_err());
        assert!(normalize_chat_completions_url("api.openai.com/v1").is_err());
    }

    #[test]
    fn parse_sse_line_handles_crlf_data_and_done() {
        assert_eq!(parse_sse_line(""), SseLineAction::Ignore);
        assert_eq!(parse_sse_line(": keep-alive\r"), SseLineAction::Ignore);
        assert_eq!(parse_sse_line("event: message\r"), SseLineAction::Ignore);
        assert_eq!(parse_sse_line("data: [DONE]\r"), SseLineAction::Done);
        assert_eq!(
            parse_sse_line("data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\r"),
            SseLineAction::Ignore
        );
        assert_eq!(
            parse_sse_line("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r"),
            SseLineAction::Delta("你好".to_string())
        );
        assert_eq!(
            parse_sse_line("data:{\"choices\":[{\"delta\":{\"content\":\"世界\"}}]}"),
            SseLineAction::Delta("世界".to_string())
        );
    }

    #[test]
    fn summarize_reply_for_bubble_collapses_lines_and_truncates_to_limit() {
        assert_eq!(
            summarize_reply_for_bubble("第一行\n  第二行\t第三行", 60),
            "第一行 第二行 第三行"
        );

        let long_text = "一二三四五六七八九十".repeat(8);
        let summary = summarize_reply_for_bubble(&long_text, 60);
        assert_eq!(summary.chars().count(), 60);
        assert!(summary.ends_with('…'));
    }
}

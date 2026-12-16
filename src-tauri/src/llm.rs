use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State, WebviewWindow};
use tokio::sync::{Notify, Semaphore};
use url::{Host, Url};

use crate::{ensure_window_label, PetWindowState};

const MAX_CONCURRENT_CHATS: usize = 4;
const MAX_HISTORY_MESSAGES: usize = 20;
const MAX_INPUT_BYTES: usize = 64 * 1024;
const MAX_SSE_EVENT_BYTES: usize = 256 * 1024;
const MAX_STREAM_REPLY_BYTES: usize = 128 * 1024;
const MAX_NON_STREAM_BODY_BYTES: usize = 256 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 32 * 1024;
const BUBBLE_SUMMARY_MAX_CHARS: usize = 60;
const ERROR_MESSAGE_MAX_CHARS: usize = 200;
/// 单条消息允许携带的最大图片数量（「查看屏幕」一次只带一张）
const MAX_IMAGES_PER_MESSAGE: usize = 1;
/// 单张图片 base64 载荷的字节上限（约 6 MB，对应 4K PNG 编码后的保守上限）
const MAX_IMAGE_BASE64_BYTES: usize = 6 * 1024 * 1024;
const ALLOWED_IMAGE_MIME: &str = "image/png";

const CONNECT_TIMEOUT_SECS: u64 = 15;
const STREAM_READ_TIMEOUT_SECS: u64 = 90;
const TOTAL_CHAT_TIMEOUT_SECS: u64 = 180;
const TEST_TIMEOUT_SECS: u64 = 15;

const EARLY_CANCEL_TTL_SECS: u64 = 30;
const MAX_EARLY_CANCELS: usize = 64;

/// 前端传入的对话消息结构
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequestMessage {
    pub role: String,
    pub content: String,
    /// 可选的图片负载（仅最后一条用户消息携带，用于「查看屏幕」多模态问答）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ChatImagePayload>,
}

/// 多模态消息中的图片负载（base64 PNG，不含 data URI 前缀）
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatImagePayload {
    pub mime_type: String,
    pub data_base64: String,
}

/// 流式输出增量事件载荷（事件名：`pet:chat-delta`，定向发送到 `chat` 窗口）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDeltaEvent {
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    pub error: Option<String>,
}

/// 主宠物气泡联动事件载荷（事件名：`pet:chat-reply-bubble`，定向发送到 `main` 窗口）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReplyBubbleEvent {
    pub pet_id: String,
    pub request_id: String,
    pub preview: String,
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

/// 请求注册表与早到取消队列的整体状态
///
/// 两类状态必须放进**同一个临界区**：若拆成两把锁，`register` 与 `cancel` 交错时
/// 会出现「活跃请求」与「同 ID 的早到取消」同时存在——用户点了停止，HTTP 请求却照样发出。
#[derive(Default)]
struct LlmChatInner {
    /// 进行中的请求：request_id → 取消令牌
    requests: HashMap<String, Arc<CancelToken>>,
    /// 早到取消队列：（request_id, 记录时间），先进先出并按 TTL 与条数上限淘汰
    early_cancels: VecDeque<(String, Instant)>,
}

/// 对话取消状态管理器（含重复请求拦截与早到取消 TTL 缓存）
pub struct LlmChatState {
    /// 注册、取消与移除共用的唯一临界区
    inner: Mutex<LlmChatInner>,
    concurrency: Arc<Semaphore>,
}

impl Default for LlmChatState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(LlmChatInner::default()),
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_CHATS)),
        }
    }
}

enum RegisterTokenResult {
    Active(Arc<CancelToken>),
    AlreadyCancelled,
}

impl LlmChatState {
    /// 获取唯一临界区（互斥锁中毒时继续复用内部状态，避免整个对话功能瘫痪）
    fn lock_inner(inner: &Mutex<LlmChatInner>) -> std::sync::MutexGuard<'_, LlmChatInner> {
        match inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn prune_early_cancels(queue: &mut VecDeque<(String, Instant)>) {
        let ttl = Duration::from_secs(EARLY_CANCEL_TTL_SECS);
        while let Some((_, ts)) = queue.front() {
            if ts.elapsed() >= ttl {
                queue.pop_front();
            } else {
                break;
            }
        }
    }

    /// 注册进行中的请求：早到取消判定、重复请求拦截与插入在同一把锁内完成
    fn register(&self, request_id: &str) -> Result<RegisterTokenResult, String> {
        let mut inner = Self::lock_inner(&self.inner);
        Self::prune_early_cancels(&mut inner.early_cancels);

        // 早到取消优先：请求还没发出就被停止，消费该记录并让调用方直接收尾
        if let Some(pos) = inner
            .early_cancels
            .iter()
            .position(|(id, _)| id == request_id)
        {
            inner.early_cancels.remove(pos);
            return Ok(RegisterTokenResult::AlreadyCancelled);
        }

        if inner.requests.contains_key(request_id) {
            return Err("存在重复的进行中请求 ID，请稍后再试".to_string());
        }
        let token = Arc::new(CancelToken::new());
        inner.requests.insert(request_id.to_string(), token.clone());
        Ok(RegisterTokenResult::Active(token))
    }

    /// 取消请求：活跃请求直接打取消标记，未注册的记入早到取消队列（同一临界区，不会漏取消）
    fn cancel(&self, request_id: &str) {
        let mut inner = Self::lock_inner(&self.inner);

        if let Some(token) = inner.requests.get(request_id).cloned() {
            // 活跃请求优先：同一 ID 的早到取消属于历史脏数据，顺手清理后直接取消令牌
            inner.early_cancels.retain(|(id, _)| id != request_id);
            token.cancel();
            return;
        }

        // 未注册：记入早到队列，等 register 在同一把锁内消费
        Self::prune_early_cancels(&mut inner.early_cancels);
        inner.early_cancels.retain(|(id, _)| id != request_id);
        if inner.early_cancels.len() >= MAX_EARLY_CANCELS {
            inner.early_cancels.pop_front();
        }
        inner
            .early_cancels
            .push_back((request_id.to_string(), Instant::now()));
    }

    /// 请求结束时移除注册项；只有令牌仍是自己那份时才移除，避免误删同名新请求
    fn remove_if_same(&self, request_id: &str, token: &Arc<CancelToken>) {
        let mut inner = Self::lock_inner(&self.inner);
        let same = inner
            .requests
            .get(request_id)
            .map(|existing| Arc::ptr_eq(existing, token))
            .unwrap_or(false);
        if same {
            inner.requests.remove(request_id);
            // 请求已结束，同一 ID 的早到取消不得残留，否则下一轮同名请求会被「复活」的取消误伤
            inner.early_cancels.retain(|(id, _)| id != request_id);
        }
    }
}

struct RequestCleanupGuard<'a> {
    state: &'a LlmChatState,
    request_id: String,
    token: Arc<CancelToken>,
}

impl Drop for RequestCleanupGuard<'_> {
    fn drop(&mut self) {
        self.state.remove_if_same(&self.request_id, &self.token);
    }
}

/// 将异步 Future 与取消通知竞争执行，被取消时立即返回 None
async fn race_with_cancel<F, T>(cancel_token: &CancelToken, fut: F) -> Option<T>
where
    F: Future<Output = T>,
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

fn is_loopback_url_host(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(domain)) => {
            let normalized = domain.trim_end_matches('.');
            normalized.eq_ignore_ascii_case("localhost")
        }
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// 判断两个 URL 是否同源（协议、主机名与已知默认/显式端口一致）
pub fn is_same_origin(a: &Url, b: &Url) -> bool {
    let (Some(host_a), Some(host_b)) = (a.host_str(), b.host_str()) else {
        return false;
    };
    a.scheme().eq_ignore_ascii_case(b.scheme())
        && host_a.eq_ignore_ascii_case(host_b)
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 使用 `url::Url` 严格校验并归一化 OpenAI 兼容 `/chat/completions` 地址
pub fn normalize_chat_completions_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err("请先在设置中填写大模型接口地址（Base URL）".to_string());
    }

    let mut parsed =
        Url::parse(trimmed).map_err(|_| "大模型接口地址格式无效，请检查 Base URL".to_string())?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Base URL 不允许包含用户名或密码信息".to_string());
    }
    if parsed.fragment().is_some() {
        return Err("Base URL 不允许包含 # 片段标识".to_string());
    }
    if parsed.host().is_none() {
        return Err("Base URL 缺少有效的主机名".to_string());
    }

    match parsed.scheme() {
        "https" => {}
        "http" => {
            if !is_loopback_url_host(&parsed) {
                return Err(
                    "远程大模型接口必须使用 https:// 协议（仅本机 localhost / 127.0.0.1 / [::1] 允许 http://）"
                        .to_string(),
                );
            }
        }
        _ => {
            return Err("Base URL 仅支持 https:// 或本机 http:// 协议".to_string());
        }
    }

    let mut segments: Vec<String> = parsed
        .path_segments()
        .map(|iter| {
            iter.filter(|seg| !seg.is_empty())
                .map(|seg| seg.to_string())
                .collect()
        })
        .unwrap_or_default();

    let ends_with_chat_completions = segments.len() >= 2
        && segments[segments.len() - 2].eq_ignore_ascii_case("chat")
        && segments[segments.len() - 1].eq_ignore_ascii_case("completions");
    if !ends_with_chat_completions {
        segments.push("chat".to_string());
        segments.push("completions".to_string());
    }
    let next_path = format!("/{}", segments.join("/"));
    parsed.set_path(&next_path);

    Ok(parsed.to_string())
}

/// 构建防 SSRF / 防降级重定向策略：禁止跨主机携带凭据与 HTTPS 降级为 HTTP
fn build_redirect_policy(initial_url: &Url) -> reqwest::redirect::Policy {
    let initial_scheme = initial_url.scheme().to_string();
    let initial_host = initial_url.host_str().map(|h| h.to_ascii_lowercase());
    let initial_port = initial_url.port_or_known_default();

    reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("重定向次数过多");
        }
        let next = attempt.url();
        if initial_scheme == "https" && next.scheme() != "https" {
            return attempt.error("禁止从 HTTPS 重定向降级到 HTTP");
        }
        let next_host = next.host_str().map(|h| h.to_ascii_lowercase());
        let next_port = next.port_or_known_default();
        if next_host != initial_host || next_port != initial_port {
            return attempt.error("禁止跨主机重定向请求");
        }
        attempt.follow()
    })
}

/// 统一脱敏错误信息：移除 URL、遮蔽 Bearer Token 与明文密钥并限制长度
pub fn sanitize_error_message(raw: &str, api_key: &str) -> String {
    let mut cleaned = strip_http_urls(raw);
    cleaned = mask_bearer_tokens(&cleaned);

    let trimmed_key = api_key.trim();
    if !trimmed_key.is_empty() {
        cleaned = cleaned.replace(trimmed_key, "***");
    }

    let single_line = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if single_line.is_empty() {
        return "请求失败，请检查大模型接口配置".to_string();
    }
    summarize_reply_for_bubble(&single_line, ERROR_MESSAGE_MAX_CHARS)
}

fn strip_http_urls(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let next_http = lower.find("http://");
        let next_https = lower.find("https://");
        let pos = match (next_http, next_https) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some(idx) = pos else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..idx]);
        out.push_str("[接口地址]");
        let after = &rest[idx..];
        let end = after
            .find(|c: char| {
                c.is_whitespace() || matches!(c, ')' | ']' | '}' | '"' | '\'' | ',' | '，' | '。')
            })
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out
}

fn mask_bearer_tokens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let Some(idx) = lower.find("bearer ") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..idx]);
        out.push_str("Bearer ***");
        let after = &rest[idx + "bearer ".len()..];
        let after_trimmed = after.trim_start();
        let token_end = after_trimmed
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | ')'))
            .unwrap_or(after_trimmed.len());
        rest = &after_trimmed[token_end..];
    }
    out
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

/// 严格式 SSE 帧解析状态机（按空行 `\n\n` / `\r\n\r\n` 分帧，支持多行 `data:` 合并）
#[derive(Debug, Default)]
struct SseFrameDecoder {
    raw_buf: Vec<u8>,
    event_data_lines: Vec<String>,
    saw_done: bool,
    saw_finish_reason: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum SseEventOutcome {
    Delta(String),
    Done,
    Error(String),
}

impl SseFrameDecoder {
    fn push_bytes(&mut self, bytes: &[u8]) -> Result<Vec<SseEventOutcome>, String> {
        if self.raw_buf.len().saturating_add(bytes.len()) > MAX_SSE_EVENT_BYTES {
            return Err("单条流式事件数据超出 256 KB 限制".to_string());
        }
        self.raw_buf.extend_from_slice(bytes);

        let mut outcomes = Vec::new();
        while let Some(nl_pos) = self.raw_buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.raw_buf.drain(..=nl_pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            let clean = line.trim_end_matches(['\r', '\n']);

            if clean.is_empty() {
                if let Some(outcome) = self.flush_event() {
                    let is_terminal =
                        matches!(outcome, SseEventOutcome::Done | SseEventOutcome::Error(_));
                    outcomes.push(outcome);
                    if is_terminal {
                        return Ok(outcomes);
                    }
                }
            } else {
                self.consume_line(clean)?;
            }
        }
        Ok(outcomes)
    }

    fn finish_eof(&mut self) -> Result<Vec<SseEventOutcome>, String> {
        let mut outcomes = Vec::new();
        if !self.raw_buf.is_empty() {
            let tail = String::from_utf8_lossy(&self.raw_buf).into_owned();
            self.raw_buf.clear();
            let clean = tail.trim_end_matches(['\r', '\n']);
            if !clean.is_empty() {
                self.consume_line(clean)?;
            }
        }
        if let Some(outcome) = self.flush_event() {
            outcomes.push(outcome);
        }
        Ok(outcomes)
    }

    fn consume_line(&mut self, line: &str) -> Result<(), String> {
        if line.starts_with(':') {
            return Ok(());
        }
        if let Some(rest) = line.strip_prefix("data:") {
            let data = rest.strip_prefix(' ').unwrap_or(rest);
            let pending_bytes: usize = self.event_data_lines.iter().map(|s| s.len() + 1).sum();
            if pending_bytes.saturating_add(data.len()) > MAX_SSE_EVENT_BYTES {
                return Err("单条流式事件缓冲超出 256 KB 限制".to_string());
            }
            self.event_data_lines.push(data.to_string());
        }
        Ok(())
    }

    fn flush_event(&mut self) -> Option<SseEventOutcome> {
        if self.event_data_lines.is_empty() {
            return None;
        }
        let payload = self.event_data_lines.join("\n");
        self.event_data_lines.clear();

        let trimmed = payload.trim();
        if trimmed.is_empty() {
            return None;
        }
        if trimmed == "[DONE]" {
            self.saw_done = true;
            return Some(SseEventOutcome::Done);
        }

        let Ok(json_val) = serde_json::from_str::<Value>(trimmed) else {
            return None;
        };

        if let Some(err_msg) = extract_json_error_message(&json_val) {
            return Some(SseEventOutcome::Error(err_msg));
        }

        if let Some(choice) = json_val.get("choices").and_then(|c| c.get(0)) {
            if choice
                .get("finish_reason")
                .and_then(Value::as_str)
                .is_some_and(|r| !r.is_empty())
            {
                self.saw_finish_reason = true;
            }
        }

        if let Some(delta) = extract_delta_content(&json_val) {
            if !delta.is_empty() {
                return Some(SseEventOutcome::Delta(delta));
            }
        }
        None
    }
}

fn extract_json_error_message(val: &Value) -> Option<String> {
    if let Some(err_obj) = val.get("error") {
        if let Some(msg) = err_obj.get("message").and_then(Value::as_str) {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        if let Some(msg) = err_obj.as_str() {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        return Some("上游模型服务返回未知错误".to_string());
    }
    None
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

fn extract_non_stream_content(val: &Value) -> Result<String, String> {
    let choices = val
        .get("choices")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| "模型响应格式异常：缺少有效的 choices 字段".to_string())?;
    let content = choices[0]
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    Ok(content.to_string())
}

fn extract_api_error_message(body: &str, status_code: u16, api_key: &str) -> String {
    if let Ok(json_val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = extract_json_error_message(&json_val) {
            return format!(
                "接口返回错误（HTTP {status_code}）：{}",
                sanitize_error_message(&msg, api_key)
            );
        }
        if let Some(msg) = json_val.get("message").and_then(Value::as_str) {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return format!(
                    "接口返回错误（HTTP {status_code}）：{}",
                    sanitize_error_message(trimmed, api_key)
                );
            }
        }
    }
    format!("接口请求失败，HTTP 状态码 {status_code}")
}

/// 流式收尾通道计划（纯函数，便于单测）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatFinishPlan {
    /// 是否向发起请求的窗口推送终止事件（事件 `pet:chat-delta`）
    pub to_request_window: bool,
    /// 是否向桌面宠物气泡推送终止事件（事件 `pet:chat-bubble-stream`）
    pub to_bubble: bool,
}

/// 计算终止事件需要下发的通道
///
/// `chat` 窗口的流式增量会同时镜像给桌面气泡，因此收尾也必须两条通道一起发，
/// 否则气泡收到首段增量后标记的「镜像进行中」永远等不到 done；
/// `main` 自己发起的气泡对话与其它窗口只发请求窗口，重复镜像会让内容翻倍。
pub fn plan_chat_finish(target_window: &str) -> ChatFinishPlan {
    ChatFinishPlan {
        to_request_window: true,
        to_bubble: should_mirror_to_bubble(target_window),
    }
}

/// 唯一收尾入口：按 `plan_chat_finish` 同时向请求窗口与（`chat` 窗口时）桌面气泡推送同一份终止状态
fn finish_chat_stream(
    app: &AppHandle,
    target_window: &str,
    pet_id: &str,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
) {
    let plan = plan_chat_finish(target_window);
    if plan.to_request_window {
        emit_chat_delta(
            app,
            target_window,
            request_id,
            delta.clone(),
            done,
            error.clone(),
        );
    }
    if plan.to_bubble {
        emit_bubble_stream(app, pet_id, request_id, delta, done, error);
    }
}

/// 单次请求的收尾门闩：保证同一 request_id 只发出一次终止事件
///
/// 超时、取消与内部错误可能同时命中收尾，重复下发会让前端重复显示错误、状态反复切换。
#[derive(Debug, Default)]
struct ChatFinishGate {
    finished: AtomicBool,
}

impl ChatFinishGate {
    /// 抢占唯一的收尾资格：第一次返回 `true`，之后一律 `false`
    fn try_finish(&self) -> bool {
        !self.finished.swap(true, Ordering::SeqCst)
    }
}

/// 带门闩的收尾：只有首个终止事件会真正下发，做到「一次请求，一次终止」
#[allow(clippy::too_many_arguments)]
fn finish_chat_stream_once(
    app: &AppHandle,
    target_window: &str,
    pet_id: &str,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
    gate: &ChatFinishGate,
) {
    if gate.try_finish() {
        finish_chat_stream(app, target_window, pet_id, request_id, delta, done, error);
    }
}

/// 非终止的流式增量：先发请求窗口，再（`chat` 窗口时）镜像给桌面气泡
fn push_chat_delta(
    app: &AppHandle,
    target_window: &str,
    pet_id: &str,
    request_id: &str,
    delta: String,
) {
    emit_chat_delta(app, target_window, request_id, delta.clone(), false, None);
    mirror_delta_to_bubble(app, target_window, pet_id, request_id, delta, false, None);
}

fn emit_chat_delta(
    app: &AppHandle,
    target_window: &str,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
) {
    let _ = app.emit_to(
        target_window,
        "pet:chat-delta",
        ChatDeltaEvent {
            request_id: request_id.to_string(),
            delta,
            done,
            error,
        },
    );
}

/// 主宠物气泡实时镜像事件载荷（事件名：`pet:chat-bubble-stream`，仅在 `chat` 窗口发起对话时广播）
///
/// 用于让桌面气泡在独立对话窗口流式输出期间同步显示同一轮内容，
/// 避免气泡停留在「正在思考」而对话窗口已输出大量文字的两端不一致。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatBubbleStreamEvent {
    pub pet_id: String,
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    pub error: Option<String>,
}

/// 判断是否需要把流式增量实时镜像给主宠物气泡
///
/// 仅 `chat` 窗口发起的对话需要镜像；`main` 窗口自己发起的气泡对话已经在本窗口内渲染，
/// `settings` 等其它窗口不会有对话，重复镜像会造成两路增量互相污染。
fn should_mirror_to_bubble(target_window: &str) -> bool {
    target_window == "chat"
}

/// 将 `chat` 窗口的流式增量同步镜像给主宠物窗口（`main` 发起的对话无需镜像，自身已处理）
fn mirror_delta_to_bubble(
    app: &AppHandle,
    target_window: &str,
    pet_id: &str,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
) {
    if !should_mirror_to_bubble(target_window) {
        return;
    }
    emit_bubble_stream(app, pet_id, request_id, delta, done, error);
}

/// 向主宠物窗口推送单条气泡流式事件（不做窗口判断，由调用方决定是否镜像）
fn emit_bubble_stream(
    app: &AppHandle,
    pet_id: &str,
    request_id: &str,
    delta: String,
    done: bool,
    error: Option<String>,
) {
    let _ = app.emit_to(
        "main",
        "pet:chat-bubble-stream",
        ChatBubbleStreamEvent {
            pet_id: pet_id.to_string(),
            request_id: request_id.to_string(),
            delta,
            done,
            error,
        },
    );
}

/// 判断回复完成后是否需要向主宠物窗口广播气泡摘要（仅 `chat` 窗口发起的对话需要联动）
fn should_emit_reply_bubble(target_window: &str) -> bool {
    target_window == "chat"
}

enum ReadBodyOutcome {
    Completed(Vec<u8>),
    Cancelled,
}

/// 可取消且带字节上限的响应体读取器（用于错误体与非流式 JSON 正文）
async fn read_body_limited_cancellable(
    mut response: reqwest::Response,
    max_bytes: usize,
    cancel_token: Option<&CancelToken>,
    truncate_on_limit: bool,
) -> Result<ReadBodyOutcome, String> {
    let mut buf = Vec::new();
    loop {
        if let Some(token) = cancel_token {
            if token.is_cancelled() {
                return Ok(ReadBodyOutcome::Cancelled);
            }
        }

        let chunk_res = match cancel_token {
            Some(token) => match race_with_cancel(token, response.chunk()).await {
                Some(res) => res,
                None => return Ok(ReadBodyOutcome::Cancelled),
            },
            None => response.chunk().await,
        };

        let chunk_opt = chunk_res.map_err(|err| err.without_url().to_string())?;
        let Some(chunk) = chunk_opt else {
            return Ok(ReadBodyOutcome::Completed(buf));
        };

        if buf.len().saturating_add(chunk.len()) > max_bytes {
            if truncate_on_limit {
                let remain = max_bytes.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..remain]);
                return Ok(ReadBodyOutcome::Completed(buf));
            }
            return Err(format!("响应内容超出 {} KB 长度限制", max_bytes / 1024));
        }
        buf.extend_from_slice(&chunk);
    }
}

/// 携带屏幕截图时的补充系统指令：约束模型只基于当前画面作答并保持角色口吻
pub const SCREEN_VIEW_INSTRUCTION: &str = "本轮对话附带了一张用户当前显示器的实时截图。请以角色口吻，先简明描述画面中与用户问题最相关的信息，再给出结论或建议；画面中看不清的内容要如实说明，不要臆测画面之外的细节，也不要复述与本轮问题无关的隐私信息。";

/// 在原始人设后追加「查看屏幕」补充指令（人设为空时仅返回补充指令）
pub fn compose_screen_view_system_prompt(base_prompt: &str) -> String {
    let trimmed = base_prompt.trim();
    if trimmed.is_empty() {
        return SCREEN_VIEW_INSTRUCTION.to_string();
    }
    format!("{trimmed}\n\n{SCREEN_VIEW_INSTRUCTION}")
}

/// 在人设后附加当前角色的陪伴默契参考语境（为空时保持人设原样）
pub fn compose_companion_system_prompt(base_prompt: &str, bond_context: Option<&str>) -> String {
    let trimmed_base = base_prompt.trim();
    let Some(trimmed_bond) = bond_context.map(str::trim).filter(|s| !s.is_empty()) else {
        return trimmed_base.to_string();
    };
    if trimmed_base.is_empty() {
        return trimmed_bond.to_string();
    }
    format!("{trimmed_base}\n\n{trimmed_bond}")
}

/// 构造请求消息数组，限制历史最多 20 条且总输入字节不超过 64 KB
///
/// 多模态说明：仅当消息携带合法 PNG 图片时转换为 OpenAI 兼容的 `content` 数组
/// （`text` + `image_url`），图片字节不占用 64 KB 文本预算，而受独立字节上限约束。
fn build_chat_payload_messages(
    system_prompt: &str,
    history: &[ChatRequestMessage],
) -> Result<Vec<Value>, String> {
    let trimmed_prompt = system_prompt.trim();
    let mut total_bytes = trimmed_prompt.len();
    if total_bytes > MAX_INPUT_BYTES {
        return Err("角色人设内容超出 64 KB 长度限制".to_string());
    }

    let start = history.len().saturating_sub(MAX_HISTORY_MESSAGES);
    let filtered: Vec<&ChatRequestMessage> = history[start..]
        .iter()
        .filter(|msg| {
            let role = msg.role.trim();
            (role == "user" || role == "assistant") && !msg.content.trim().is_empty()
        })
        .collect();

    // 从最新消息逆序计入预算，确保单条超限直接拒绝，过长旧历史优雅裁剪
    let mut selected_rev = Vec::with_capacity(filtered.len());
    for (idx_from_end, msg) in filtered.iter().rev().enumerate() {
        let msg_bytes = msg.content.len();
        if total_bytes.saturating_add(msg_bytes) > MAX_INPUT_BYTES {
            if idx_from_end == 0 {
                return Err("单次发送的对话内容超出 64 KB 限制，请精简后再试".to_string());
            }
            break;
        }
        total_bytes += msg_bytes;
        selected_rev.push(*msg);
    }

    let mut payload = Vec::with_capacity(selected_rev.len() + 1);
    if !trimmed_prompt.is_empty() {
        payload.push(json!({
            "role": "system",
            "content": trimmed_prompt,
        }));
    }
    for msg in selected_rev.into_iter().rev() {
        payload.push(build_single_message_value(msg)?);
    }
    Ok(payload)
}

/// 构建单条请求消息；携带图片时采用 OpenAI 兼容的多段内容数组
fn build_single_message_value(msg: &ChatRequestMessage) -> Result<Value, String> {
    let role = msg.role.trim();
    if msg.images.is_empty() {
        return Ok(json!({
            "role": role,
            "content": msg.content,
        }));
    }

    // 图片只能由用户消息携带，避免助手消息伪造视觉输入
    if role != "user" {
        return Err("仅用户消息可以携带图片".to_string());
    }
    if msg.images.len() > MAX_IMAGES_PER_MESSAGE {
        return Err(format!("单条消息最多携带 {MAX_IMAGES_PER_MESSAGE} 张图片"));
    }

    let mut parts: Vec<Value> = Vec::with_capacity(msg.images.len() + 1);
    let trimmed_content = msg.content.trim();
    if !trimmed_content.is_empty() {
        parts.push(json!({
            "type": "text",
            "text": trimmed_content,
        }));
    }
    for image in &msg.images {
        let mime = image.mime_type.trim().to_ascii_lowercase();
        if mime != ALLOWED_IMAGE_MIME {
            return Err(format!("不支持的图片类型：{mime}"));
        }
        let data = image.data_base64.trim();
        if data.is_empty() {
            return Err("图片内容为空".to_string());
        }
        if data.len() > MAX_IMAGE_BASE64_BYTES {
            return Err(format!(
                "单张图片超出 {} MB 上限，请降低分辨率后重试",
                MAX_IMAGE_BASE64_BYTES / (1024 * 1024)
            ));
        }
        if !is_plain_base64(data) {
            return Err("图片数据不是合法的 base64 编码".to_string());
        }
        parts.push(json!({
            "type": "image_url",
            "image_url": { "url": format!("data:{mime};base64,{data}") },
        }));
    }

    Ok(json!({
        "role": role,
        "content": parts,
    }))
}

/// 按「查看屏幕」的授权状态收口图片负载
///
/// 这是发送边界的最后一道闸门，三条规则缺一不可：
///
/// 1. 功能开关必须仍然开启（用户可能在采集完成之后才关掉，缓存与待发附件要作废）；
/// 2. **末条用户消息本身**必须是明确的查看请求——截图只允许作为那一轮的附图，
///    不能因为「历史上某轮开过权限」就把画面捎带出去；
/// 3. 图片只能挂在末条用户消息上，其它消息的残留图片一律清掉。
///
/// 抽成纯函数便于单测，并保证判断只存在一处，避免漏改某个分支。
pub fn enforce_screen_view_authorization(
    messages: &mut [ChatRequestMessage],
    screen_view_enabled: bool,
) -> bool {
    // 与 build_chat_payload_messages 保持一致：role 先 trim 且跳过空白消息
    let last_user_index = messages
        .iter()
        .rposition(|msg| msg.role.trim() == "user" && !msg.content.trim().is_empty());
    let authorized = screen_view_enabled
        && last_user_index
            .map(|index| crate::screen_view::is_screen_view_request(&messages[index].content))
            .unwrap_or(false);

    let mut stripped = false;
    for (index, msg) in messages.iter_mut().enumerate() {
        if msg.images.is_empty() {
            continue;
        }
        // 未获授权，或图片挂在了非末条用户消息上 → 一律清除
        if !authorized || Some(index) != last_user_index {
            msg.images.clear();
            stripped = true;
        }
    }
    stripped
}

/// 生成发送边界拦截屏幕截图时的非致命提示文案
fn screen_view_stripped_notice(screen_view_enabled: bool) -> &'static str {
    if screen_view_enabled {
        "本轮未识别为查看屏幕请求（或仅历史消息附带了屏幕画面），已剥离屏幕画面仅按文字发送"
    } else {
        "已在设置中关闭「查看屏幕」，本轮不会发送屏幕画面"
    }
}

/// 严格校验 base64 字符集（仅允许标准字母表、`+`、`/` 与结尾填充 `=`）
fn is_plain_base64(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut padding = 0;
    for &byte in bytes {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'+' | b'/' => {
                if padding > 0 {
                    return false;
                }
            }
            b'=' => {
                padding += 1;
                if padding > 2 {
                    return false;
                }
            }
            _ => return false,
        }
    }
    !bytes.is_empty()
}

/// 发起流式或非流式 AI 对话请求，实时通过 `pet:chat-delta` 定向推送到发起窗口（`chat` 或 `main`）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_llm_chat(
    request_id: String,
    pet_id: String,
    expected_revision: Option<u64>,
    messages: Vec<ChatRequestMessage>,
    window: WebviewWindow,
    app: AppHandle,
    pet_state: State<'_, PetWindowState>,
    chat_state: State<'_, LlmChatState>,
    companion_state: State<'_, crate::companion::CompanionState>,
) -> Result<String, String> {
    ensure_window_label(&window, &["chat", "main"])?;
    let target_window = window.label().to_string();

    let req_id_trimmed = request_id.trim().to_string();
    if req_id_trimmed.is_empty() {
        return Err("请求 ID 不能为空".to_string());
    }

    let (settings, _current_revision, start_llm_revision) = pet_state.snapshot_with_revisions();
    if settings.pet_id != pet_id {
        return Err("当前宠物角色已切换，请刷新后重试".to_string());
    }
    if let Some(expected_rev) = expected_revision {
        if expected_rev < start_llm_revision {
            return Err("AI 对话配置已更新，请重新发送消息".to_string());
        }
    }

    if !settings.llm.enabled {
        return Err("AI 对话功能尚未启用，请先在设置中开启".to_string());
    }

    // 「查看屏幕」授权在发送边界按后端最新配置重新校验：
    // 前端可能在采集完成之后才关闭该功能，此时已附带的画面绝不能再发出去。
    let mut messages = messages;
    let screen_view_stripped =
        enforce_screen_view_authorization(&mut messages, settings.llm.screen_view_enabled);

    let endpoint = normalize_chat_completions_url(&settings.llm.base_url)?;
    let parsed_endpoint = Url::parse(&endpoint).map_err(|_| "大模型接口地址无效".to_string())?;
    let model = settings.llm.model.trim().to_string();
    if model.is_empty() {
        return Err("请先在设置中填写模型名称（Model）".to_string());
    }
    let api_key = settings.llm.api_key.trim().to_string();
    // 人设按角色隔离：直接取当前角色生效的人设（自定义优先，其次目录官方人设）
    let mut base_system_prompt = settings.system_prompt_for(&settings.pet_id);
    if settings.companion.ai_bond_context_enabled {
        let bond_context = companion_state.bond_context_for_pet(&settings.pet_id);
        base_system_prompt =
            compose_companion_system_prompt(&base_system_prompt, bond_context.as_deref());
    }

    // 仅当本轮请求确实携带图片时补充「查看屏幕」引导语，普通文字对话保持人设原样
    let carries_image = messages.iter().any(|msg| !msg.images.is_empty());
    let system_prompt = if carries_image {
        compose_screen_view_system_prompt(&base_system_prompt)
    } else {
        base_system_prompt
    };

    let payload_messages = build_chat_payload_messages(&system_prompt, &messages)?;

    let _permit = chat_state
        .concurrency
        .clone()
        .try_acquire_owned()
        .map_err(|_| "当前并发对话请求过多，请等待上一条回复完成".to_string())?;

    // 收尾门闩：本次请求的所有终止事件都必须经过它，保证「一次请求，一次终止」
    let finish_gate = ChatFinishGate::default();

    let cancel_token = match chat_state.register(&req_id_trimmed)? {
        RegisterTokenResult::Active(token) => token,
        RegisterTokenResult::AlreadyCancelled => {
            // 请求尚未发出就被用户停止：两条通道按同一状态收尾后直接返回
            finish_chat_stream_once(
                &app,
                &target_window,
                &pet_id,
                &req_id_trimmed,
                String::new(),
                true,
                None,
                &finish_gate,
            );
            return Ok(String::new());
        }
    };
    let _cleanup = RequestCleanupGuard {
        state: &chat_state,
        request_id: req_id_trimmed.clone(),
        token: cancel_token.clone(),
    };

    // 已附画面被发送边界拦下时给出**非致命**提示：本轮仍按纯文字正常回复，
    // 但必须让用户知道画面没有发出去，否则会误以为宠物「看过」了屏幕。
    if screen_view_stripped {
        emit_chat_delta(
            &app,
            &target_window,
            &req_id_trimmed,
            String::new(),
            false,
            Some(screen_view_stripped_notice(settings.llm.screen_view_enabled).to_string()),
        );
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .read_timeout(Duration::from_secs(STREAM_READ_TIMEOUT_SECS))
        .redirect(build_redirect_policy(&parsed_endpoint))
        .build()
        .map_err(|err| {
            sanitize_error_message(&format!("初始化 HTTP 客户端失败: {err}"), &api_key)
        })?;

    let chat_fut = execute_chat_request(
        &client,
        &endpoint,
        &model,
        &api_key,
        payload_messages,
        &req_id_trimmed,
        &target_window,
        &pet_id,
        &cancel_token,
        &app,
        &finish_gate,
    );

    // 超时分支：内层 Future 被丢弃时来不及自行收尾，这里补发唯一一次终止事件；
    // 若内层已经收尾过，门闩会拦住这次补发，避免前端重复显示错误或状态反复切换。
    let result =
        match tokio::time::timeout(Duration::from_secs(TOTAL_CHAT_TIMEOUT_SECS), chat_fut).await {
            Ok(res) => res,
            Err(_) => {
                let msg = "本次对话请求总耗时超过 180 秒，已自动中断".to_string();
                finish_chat_stream_once(
                    &app,
                    &target_window,
                    &pet_id,
                    &req_id_trimmed,
                    String::new(),
                    true,
                    Some(msg.clone()),
                    &finish_gate,
                );
                Err(msg)
            }
        }?;

    if !cancel_token.is_cancelled() && !result.trim().is_empty() {
        crate::companion::record_chat_turn_internal(&app, &pet_id);
    }

    if should_emit_reply_bubble(&target_window)
        && !cancel_token.is_cancelled()
        && !result.trim().is_empty()
    {
        let (latest_settings, _rev, latest_llm_rev) = pet_state.snapshot_with_revisions();
        if latest_settings.pet_id == pet_id && latest_llm_rev == start_llm_revision {
            let summary = summarize_reply_for_bubble(&result, BUBBLE_SUMMARY_MAX_CHARS);
            if !summary.is_empty() {
                let _ = app.emit_to(
                    "main",
                    "pet:chat-reply-bubble",
                    ChatReplyBubbleEvent {
                        pet_id,
                        request_id: req_id_trimmed,
                        preview: summary,
                    },
                );
            }
        }
    }

    Ok(result)
}

#[allow(clippy::too_many_arguments)]
async fn execute_chat_request(
    client: &reqwest::Client,
    endpoint: &str,
    model: &str,
    api_key: &str,
    payload_messages: Vec<Value>,
    request_id: &str,
    target_window: &str,
    pet_id: &str,
    cancel_token: &CancelToken,
    app: &AppHandle,
    finish_gate: &ChatFinishGate,
) -> Result<String, String> {
    let mut request = client.post(endpoint).json(&json!({
        "model": model,
        "messages": payload_messages,
        "stream": true,
    }));
    if !api_key.is_empty() {
        request = request.bearer_auth(api_key);
    }

    let response = match race_with_cancel(cancel_token, request.send()).await {
        None => {
            finish_chat_stream_once(
                app,
                target_window,
                pet_id,
                request_id,
                String::new(),
                true,
                None,
                finish_gate,
            );
            return Ok(String::new());
        }
        Some(Ok(resp)) => resp,
        Some(Err(err)) => {
            let msg = sanitize_error_message(
                &format!("连接大模型接口失败: {}", err.without_url()),
                api_key,
            );
            finish_chat_stream_once(
                app,
                target_window,
                pet_id,
                request_id,
                String::new(),
                true,
                Some(msg.clone()),
                finish_gate,
            );
            return Err(msg);
        }
    };

    let status = response.status();
    if !status.is_success() {
        let body_bytes = match read_body_limited_cancellable(
            response,
            MAX_ERROR_BODY_BYTES,
            Some(cancel_token),
            true,
        )
        .await
        {
            Ok(ReadBodyOutcome::Completed(bytes)) => bytes,
            Ok(ReadBodyOutcome::Cancelled) => {
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    None,
                    finish_gate,
                );
                return Ok(String::new());
            }
            Err(err) => {
                let msg = sanitize_error_message(&format!("读取错误响应失败: {err}"), api_key);
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    Some(msg.clone()),
                    finish_gate,
                );
                return Err(msg);
            }
        };
        let body_text = String::from_utf8_lossy(&body_bytes);
        let msg = extract_api_error_message(&body_text, status.as_u16(), api_key);
        finish_chat_stream_once(
            app,
            target_window,
            pet_id,
            request_id,
            String::new(),
            true,
            Some(msg.clone()),
            finish_gate,
        );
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
        let mut decoder = SseFrameDecoder::default();
        let mut stream_terminated = false;

        while !stream_terminated {
            if cancel_token.is_cancelled() {
                break;
            }

            let chunk_opt = match race_with_cancel(cancel_token, response.chunk()).await {
                None => break,
                Some(Ok(chunk)) => chunk,
                Some(Err(err)) => {
                    let msg = sanitize_error_message(
                        &format!("读取流式响应失败: {}", err.without_url()),
                        api_key,
                    );
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(msg.clone()),
                        finish_gate,
                    );
                    return Err(msg);
                }
            };

            let Some(chunk) = chunk_opt else {
                break;
            };

            let outcomes = match decoder.push_bytes(&chunk) {
                Ok(outcomes) => outcomes,
                Err(err) => {
                    let msg = sanitize_error_message(&err, api_key);
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(msg.clone()),
                        finish_gate,
                    );
                    return Err(msg);
                }
            };

            for outcome in outcomes {
                if cancel_token.is_cancelled() {
                    stream_terminated = true;
                    break;
                }
                match outcome {
                    SseEventOutcome::Done => {
                        stream_terminated = true;
                        break;
                    }
                    SseEventOutcome::Error(err_msg) => {
                        let msg = sanitize_error_message(
                            &format!("模型流式输出异常：{err_msg}"),
                            api_key,
                        );
                        finish_chat_stream_once(
                            app,
                            target_window,
                            pet_id,
                            request_id,
                            String::new(),
                            true,
                            Some(msg.clone()),
                            finish_gate,
                        );
                        return Err(msg);
                    }
                    SseEventOutcome::Delta(delta) => {
                        if full_reply.len().saturating_add(delta.len()) > MAX_STREAM_REPLY_BYTES {
                            // 超出上限时按「已收到的正文」正常收尾，避免把用户已看到的回复整段丢弃；
                            // 收尾统一走 finish_chat_stream_once，两条通道一起复位镜像态
                            let notice = "模型单次回复超出 128 KB 上限，已截断".to_string();
                            finish_chat_stream_once(
                                app,
                                target_window,
                                pet_id,
                                request_id,
                                String::new(),
                                true,
                                Some(notice),
                                finish_gate,
                            );
                            return Ok(full_reply);
                        }
                        full_reply.push_str(&delta);
                        push_chat_delta(app, target_window, pet_id, request_id, delta);
                    }
                }
            }
        }

        if !cancel_token.is_cancelled() && !stream_terminated {
            let tail_outcomes = match decoder.finish_eof() {
                Ok(outcomes) => outcomes,
                Err(err) => {
                    let msg = sanitize_error_message(&err, api_key);
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(msg.clone()),
                        finish_gate,
                    );
                    return Err(msg);
                }
            };
            for outcome in tail_outcomes {
                match outcome {
                    SseEventOutcome::Done => {
                        stream_terminated = true;
                    }
                    SseEventOutcome::Error(err_msg) => {
                        let msg = sanitize_error_message(
                            &format!("模型流式输出异常：{err_msg}"),
                            api_key,
                        );
                        finish_chat_stream_once(
                            app,
                            target_window,
                            pet_id,
                            request_id,
                            String::new(),
                            true,
                            Some(msg.clone()),
                            finish_gate,
                        );
                        return Err(msg);
                    }
                    SseEventOutcome::Delta(delta) => {
                        if full_reply.len().saturating_add(delta.len()) > MAX_STREAM_REPLY_BYTES {
                            // 超出上限时按「已收到的正文」正常收尾，避免把用户已看到的回复整段丢弃；
                            // 收尾统一走 finish_chat_stream_once，两条通道一起复位镜像态
                            let notice = "模型单次回复超出 128 KB 上限，已截断".to_string();
                            finish_chat_stream_once(
                                app,
                                target_window,
                                pet_id,
                                request_id,
                                String::new(),
                                true,
                                Some(notice),
                                finish_gate,
                            );
                            return Ok(full_reply);
                        }
                        full_reply.push_str(&delta);
                        push_chat_delta(app, target_window, pet_id, request_id, delta);
                    }
                }
            }

            if !stream_terminated && !decoder.saw_done && !decoder.saw_finish_reason {
                // 大量 OpenAI 兼容网关在正文发完后直接断开连接，既不发送 `[DONE]` 也不带 finish_reason。
                // 只要已经收到正文就按正常结束处理，避免把完整回复整段丢弃；仅在空回复时才报错。
                if full_reply.trim().is_empty() {
                    let msg = "流式响应未正常结束，连接提前中断".to_string();
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(msg.clone()),
                        finish_gate,
                    );
                    return Err(msg);
                }
            }
        }
    } else {
        let body_bytes = match read_body_limited_cancellable(
            response,
            MAX_NON_STREAM_BODY_BYTES,
            Some(cancel_token),
            false,
        )
        .await
        {
            Ok(ReadBodyOutcome::Completed(bytes)) => bytes,
            Ok(ReadBodyOutcome::Cancelled) => {
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    None,
                    finish_gate,
                );
                return Ok(String::new());
            }
            Err(err) => {
                let msg = sanitize_error_message(&format!("读取大模型响应失败: {err}"), api_key);
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    Some(msg.clone()),
                    finish_gate,
                );
                return Err(msg);
            }
        };

        if !cancel_token.is_cancelled() {
            let body = String::from_utf8_lossy(&body_bytes);
            let json_val: Value = match serde_json::from_str(&body) {
                Ok(val) => val,
                Err(err) => {
                    let msg = sanitize_error_message(
                        &format!("解析大模型响应 JSON 失败: {err}"),
                        api_key,
                    );
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(msg.clone()),
                        finish_gate,
                    );
                    return Err(msg);
                }
            };
            if let Some(err_msg) = extract_json_error_message(&json_val) {
                let msg = sanitize_error_message(&format!("接口返回错误：{err_msg}"), api_key);
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    Some(msg.clone()),
                    finish_gate,
                );
                return Err(msg);
            }
            let content = match extract_non_stream_content(&json_val) {
                Ok(c) => c,
                Err(err) => {
                    finish_chat_stream_once(
                        app,
                        target_window,
                        pet_id,
                        request_id,
                        String::new(),
                        true,
                        Some(err.clone()),
                        finish_gate,
                    );
                    return Err(err);
                }
            };
            if content.len() > MAX_STREAM_REPLY_BYTES {
                let msg = "模型单次回复超出 128 KB 上限".to_string();
                finish_chat_stream_once(
                    app,
                    target_window,
                    pet_id,
                    request_id,
                    String::new(),
                    true,
                    Some(msg.clone()),
                    finish_gate,
                );
                return Err(msg);
            }
            if !content.is_empty() {
                full_reply.push_str(&content);
                push_chat_delta(app, target_window, pet_id, request_id, content);
            }
        }
    }

    // 正常结束的唯一收尾点：请求窗口与桌面气泡按同一份终止状态一起结束
    finish_chat_stream_once(
        app,
        target_window,
        pet_id,
        request_id,
        String::new(),
        true,
        None,
        finish_gate,
    );
    Ok(full_reply)
}

/// 取消指定 requestId 的流式对话请求（仅允许 `chat` 与 `main` 窗口调用）
#[tauri::command]
pub fn cancel_llm_chat(
    request_id: String,
    window: WebviewWindow,
    chat_state: State<'_, LlmChatState>,
) -> Result<(), String> {
    ensure_window_label(&window, &["chat", "main"])?;
    let trimmed = request_id.trim();
    if !trimmed.is_empty() {
        chat_state.cancel(trimmed);
    }
    Ok(())
}

/// 解析测试连接时使用的 API Key：未显式提供密钥时，仅允许与已保存配置同源复用旧密钥
fn resolve_test_connection_api_key(
    provided_api_key: Option<&str>,
    request_endpoint: &Url,
    saved_base_url: &str,
    saved_api_key: &str,
) -> Result<String, String> {
    if let Some(raw) = provided_api_key {
        return Ok(raw.trim().to_string());
    }
    let saved_key = saved_api_key.trim();
    if saved_key.is_empty() {
        return Ok(String::new());
    }
    let saved_url = Url::parse(saved_base_url.trim()).ok();
    let same_origin = saved_url
        .as_ref()
        .is_some_and(|saved| is_same_origin(request_endpoint, saved));
    if same_origin {
        Ok(saved_key.to_string())
    } else {
        Err("当前测试地址与已保存接口地址不同源，已拒绝复用旧 API Key，请重新填写密钥".to_string())
    }
}

/// 使用轻量非流式请求测试大模型接口连通性（仅允许 `settings` 窗口调用；`apiKey` 为 `None` 时仅同源复用后端已存密钥）
#[tauri::command]
pub async fn test_llm_connection(
    base_url: String,
    model: String,
    api_key: Option<String>,
    window: WebviewWindow,
    pet_state: State<'_, PetWindowState>,
) -> Result<LlmTestResult, String> {
    ensure_window_label(&window, &["settings"])?;

    let endpoint = normalize_chat_completions_url(&base_url)?;
    let parsed_endpoint = Url::parse(&endpoint).map_err(|_| "大模型接口地址无效".to_string())?;
    let model_name = model.trim().to_string();
    if model_name.is_empty() {
        return Err("请先填写模型名称（Model）".to_string());
    }

    let saved_llm = pet_state.snapshot_settings().llm;
    let effective_key = resolve_test_connection_api_key(
        api_key.as_deref(),
        &parsed_endpoint,
        &saved_llm.base_url,
        &saved_llm.api_key,
    )?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .redirect(build_redirect_policy(&parsed_endpoint))
        .build()
        .map_err(|err| {
            sanitize_error_message(&format!("初始化 HTTP 客户端失败: {err}"), &effective_key)
        })?;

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
    if !effective_key.is_empty() {
        request = request.bearer_auth(&effective_key);
    }

    let response = request.send().await.map_err(|err| {
        sanitize_error_message(
            &format!("连接测试失败: {}", err.without_url()),
            &effective_key,
        )
    })?;

    let status = response.status();
    let body_bytes = match read_body_limited_cancellable(
        response,
        if status.is_success() {
            MAX_NON_STREAM_BODY_BYTES
        } else {
            MAX_ERROR_BODY_BYTES
        },
        None,
        !status.is_success(),
    )
    .await
    {
        Ok(ReadBodyOutcome::Completed(bytes)) => bytes,
        Ok(ReadBodyOutcome::Cancelled) => return Err("测试请求被取消".to_string()),
        Err(err) => {
            return Err(sanitize_error_message(
                &format!("读取测试响应失败: {err}"),
                &effective_key,
            ))
        }
    };
    let body = String::from_utf8_lossy(&body_bytes);

    if !status.is_success() {
        return Err(extract_api_error_message(
            &body,
            status.as_u16(),
            &effective_key,
        ));
    }

    let json_val: Value = serde_json::from_str(&body).map_err(|err| {
        sanitize_error_message(&format!("解析测试响应 JSON 失败: {err}"), &effective_key)
    })?;
    if let Some(err_msg) = extract_json_error_message(&json_val) {
        return Err(sanitize_error_message(
            &format!("接口返回错误：{err_msg}"),
            &effective_key,
        ));
    }

    let reply_raw = extract_non_stream_content(&json_val)?;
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
        build_chat_payload_messages, build_single_message_value, compose_companion_system_prompt,
        compose_screen_view_system_prompt, enforce_screen_view_authorization,
        extract_non_stream_content, is_plain_base64, is_same_origin,
        normalize_chat_completions_url, plan_chat_finish, resolve_test_connection_api_key,
        sanitize_error_message, screen_view_stripped_notice, should_emit_reply_bubble,
        should_mirror_to_bubble, summarize_reply_for_bubble, ChatFinishPlan, ChatImagePayload,
        ChatRequestMessage, LlmChatState, RegisterTokenResult, SseEventOutcome, SseFrameDecoder,
        MAX_EARLY_CANCELS, MAX_INPUT_BYTES, SCREEN_VIEW_INSTRUCTION,
    };
    use serde_json::json;
    use std::sync::{Arc, Barrier};
    use std::thread;
    use url::Url;

    #[test]
    fn normalize_chat_completions_url_enforces_https_and_loopback_http() {
        assert_eq!(
            normalize_chat_completions_url("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("  https://api.openai.com/v1/?api-version=2024  ")
                .unwrap(),
            "https://api.openai.com/v1/chat/completions?api-version=2024"
        );
        assert_eq!(
            normalize_chat_completions_url("http://localhost:11434/v1").unwrap(),
            "http://localhost:11434/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("http://127.0.0.1:11434/v1/chat/completions/").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("http://[::1]:8080/v1").unwrap(),
            "http://[::1]:8080/v1/chat/completions"
        );

        // 拒绝远程 HTTP、userinfo、fragment 与非法协议
        assert!(normalize_chat_completions_url("http://api.openai.com/v1").is_err());
        assert!(normalize_chat_completions_url("https://user:pass@api.openai.com/v1").is_err());
        assert!(normalize_chat_completions_url("https://api.openai.com/v1#frag").is_err());
        assert!(normalize_chat_completions_url("ftp://example.com/v1").is_err());
        assert!(normalize_chat_completions_url("").is_err());
    }

    #[test]
    fn sse_frame_decoder_merges_multiline_data_and_detects_errors_and_done() {
        let mut decoder = SseFrameDecoder::default();

        // 跨块发送带多行 data 的单个事件（甚至拆分 UTF-8 字节）
        let event1 =
            b"event: message\r\ndata: {\"choices\":[{\"delta\":\r\ndata: {\"content\":\"\xE4\xBD";
        let event1_rest = b"\xA0\xE5\xA5\xBD\"}}]}\r\n\r\n";
        assert!(decoder.push_bytes(event1).unwrap().is_empty());
        assert_eq!(
            decoder.push_bytes(event1_rest).unwrap(),
            vec![SseEventOutcome::Delta("你好".to_string())]
        );

        // 正常 [DONE]
        assert_eq!(
            decoder.push_bytes(b"data: [DONE]\n\n").unwrap(),
            vec![SseEventOutcome::Done]
        );
        assert!(decoder.saw_done);

        // 流内错误对象
        let mut err_decoder = SseFrameDecoder::default();
        let outcomes = err_decoder
            .push_bytes(b"data: {\"error\":{\"message\":\"rate limit\"}}\n\n")
            .unwrap();
        assert_eq!(
            outcomes,
            vec![SseEventOutcome::Error("rate limit".to_string())]
        );
    }

    #[test]
    fn compose_screen_view_system_prompt_appends_instruction_conditionally() {
        let with_persona = compose_screen_view_system_prompt("你是往生堂堂主胡桃。");
        assert!(with_persona.starts_with("你是往生堂堂主胡桃。"));
        assert!(with_persona.contains(SCREEN_VIEW_INSTRUCTION));

        let empty_persona = compose_screen_view_system_prompt("   ");
        assert_eq!(empty_persona, SCREEN_VIEW_INSTRUCTION);
    }

    #[test]
    fn compose_companion_system_prompt_appends_bond_context_when_present() {
        assert_eq!(
            compose_companion_system_prompt("你是绯雪。", None),
            "你是绯雪。"
        );
        assert_eq!(
            compose_companion_system_prompt("你是绯雪。", Some("   ")),
            "你是绯雪。"
        );
        let merged = compose_companion_system_prompt(
            "你是绯雪。",
            Some("【陪伴默契参考】用户与你已相伴 7 天，处于默契阶段。"),
        );
        assert!(merged.starts_with("你是绯雪。"));
        assert!(merged.contains("【陪伴默契参考】"));
        assert_eq!(
            compose_companion_system_prompt("  ", Some("【陪伴默契参考】只带语境")),
            "【陪伴默契参考】只带语境"
        );
    }

    #[test]
    fn build_chat_payload_messages_respects_count_and_byte_budget() {
        let huge = "a".repeat(MAX_INPUT_BYTES + 10);
        let err = build_chat_payload_messages(
            "system",
            &[ChatRequestMessage {
                role: "user".to_string(),
                content: huge,
                images: Vec::new(),
            }],
        );
        assert!(err.is_err());

        let medium = "x".repeat(20 * 1024);
        let msgs = vec![
            ChatRequestMessage {
                role: "user".to_string(),
                content: medium.clone(),
                images: Vec::new(),
            },
            ChatRequestMessage {
                role: "assistant".to_string(),
                content: medium.clone(),
                images: Vec::new(),
            },
            ChatRequestMessage {
                role: "user".to_string(),
                content: medium.clone(),
                images: Vec::new(),
            },
            ChatRequestMessage {
                role: "user".to_string(),
                content: "最新问题".to_string(),
                images: Vec::new(),
            },
        ];
        let payload = build_chat_payload_messages("系统人设", &msgs).expect("预算内应裁剪成功");
        // system + 最多 3 条（第 4 条若超 64 KB 会被裁剪）
        assert!(payload.len() >= 2 && payload.len() <= 5);
        assert_eq!(payload.last().unwrap()["content"], "最新问题");
    }

    #[test]
    fn multimodal_message_builds_text_and_image_parts_and_validates_payload() {
        let ok_message = ChatRequestMessage {
            role: "user".to_string(),
            content: "看看我的屏幕上是什么".to_string(),
            images: vec![ChatImagePayload {
                mime_type: "image/png".to_string(),
                data_base64: "iVBORw0KGgo=".to_string(),
            }],
        };
        let value = build_single_message_value(&ok_message).expect("合法图片应构建成功");
        let parts = value["content"]
            .as_array()
            .expect("图片消息 content 应为数组");
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["type"], "text");
        assert_eq!(parts[0]["text"], "看看我的屏幕上是什么");
        assert_eq!(parts[1]["type"], "image_url");
        assert_eq!(
            parts[1]["image_url"]["url"],
            "data:image/png;base64,iVBORw0KGgo="
        );

        // 仅图片、无文本时只保留图片段
        let image_only = ChatRequestMessage {
            role: "user".to_string(),
            content: "   ".to_string(),
            images: ok_message.images.clone(),
        };
        let value = build_single_message_value(&image_only).expect("纯图片消息应构建成功");
        assert_eq!(value["content"].as_array().unwrap().len(), 1);

        // 非用户消息不允许携带图片
        let assistant_with_image = ChatRequestMessage {
            role: "assistant".to_string(),
            content: "好的".to_string(),
            images: ok_message.images.clone(),
        };
        assert!(build_single_message_value(&assistant_with_image).is_err());

        // 非 PNG mime 与非法 base64 一律拒绝
        assert!(build_single_message_value(&ChatRequestMessage {
            role: "user".to_string(),
            content: "看图".to_string(),
            images: vec![ChatImagePayload {
                mime_type: "image/jpeg".to_string(),
                data_base64: "iVBORw0KGgo=".to_string(),
            }],
        })
        .is_err());
        assert!(build_single_message_value(&ChatRequestMessage {
            role: "user".to_string(),
            content: "看图".to_string(),
            images: vec![ChatImagePayload {
                mime_type: "image/png".to_string(),
                data_base64: "not base64!!".to_string(),
            }],
        })
        .is_err());
    }

    #[test]
    fn plain_base64_validator_accepts_standard_alphabet_only() {
        assert!(is_plain_base64("iVBORw0KGgo="));
        assert!(is_plain_base64("Zm9vYmFy"));
        assert!(is_plain_base64("Zg=="));
        assert!(!is_plain_base64(""));
        assert!(!is_plain_base64("data:image/png;base64,AAAA"));
        assert!(!is_plain_base64("abc def"));
        assert!(!is_plain_base64("Zg==="));
        assert!(!is_plain_base64("Zg=A"));
    }

    #[test]
    fn chat_state_handles_duplicate_active_and_early_cancels() {
        let state = LlmChatState::default();
        let tok1 = match state.register("req-1").unwrap() {
            RegisterTokenResult::Active(t) => t,
            RegisterTokenResult::AlreadyCancelled => panic!("不应命中早到取消"),
        };
        assert!(state.register("req-1").is_err());
        state.remove_if_same("req-1", &tok1);

        // 先取消后注册应立即视为已取消
        state.cancel("req-early");
        assert!(matches!(
            state.register("req-early").unwrap(),
            RegisterTokenResult::AlreadyCancelled
        ));

        // 超过上限时淘汰最旧早到取消记录
        for i in 0..(MAX_EARLY_CANCELS + 5) {
            state.cancel(&format!("early-{i}"));
        }
        assert!(matches!(
            state.register("early-0").unwrap(),
            RegisterTokenResult::Active(_)
        ));
    }

    #[test]
    fn sanitize_error_message_redacts_urls_and_secrets() {
        let raw = "error sending request for url (https://secret.example.com/v1/chat/completions): Authorization: Bearer sk-abc12345 failed";
        let sanitized = sanitize_error_message(raw, "sk-abc12345");
        assert!(!sanitized.contains("https://secret.example.com"));
        assert!(!sanitized.contains("sk-abc12345"));
        assert!(sanitized.contains("[接口地址]"));
        assert!(sanitized.contains("Bearer ***"));
    }

    #[test]
    fn extract_non_stream_content_requires_non_empty_choices() {
        assert!(extract_non_stream_content(&json!({"choices": []})).is_err());
        assert!(extract_non_stream_content(&json!({"ok": true})).is_err());
        assert_eq!(
            extract_non_stream_content(&json!({"choices": [{"message": {"content": "你好"}}]}))
                .unwrap(),
            "你好"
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

    #[test]
    fn should_emit_reply_bubble_only_for_chat_window() {
        assert!(should_emit_reply_bubble("chat"));
        assert!(!should_emit_reply_bubble("main"));
        assert!(!should_emit_reply_bubble("settings"));
    }

    #[test]
fn enforce_screen_view_authorization_requires_enabled_and_explicit_request() {
        fn img() -> ChatImagePayload {
            ChatImagePayload {
                mime_type: "image/png".to_string(),
                data_base64: "QUJD".to_string(),
            }
        }
        fn user(text: &str, with_image: bool) -> ChatRequestMessage {
            ChatRequestMessage {
                role: "user".to_string(),
                content: text.to_string(),
                images: if with_image { vec![img()] } else { Vec::new() },
            }
        }

        // 1. 开关开启 + 末条用户消息明确要求 → 保留该消息上的画面
        let mut messages = vec![user("帮我看看屏幕", true)];
        assert!(!enforce_screen_view_authorization(&mut messages, true));
        assert_eq!(messages[0].images.len(), 1);

        // 2. 采集完成后关掉开关 → 发送边界清空画面，文字保持原样
        assert!(enforce_screen_view_authorization(&mut messages, false));
        assert!(messages[0].images.is_empty());
        assert_eq!(messages[0].content, "帮我看看屏幕");
        // 本来就没有画面时不算「拦下了画面」
        assert!(!enforce_screen_view_authorization(&mut messages, false));

        // 3. 开关开着，但末条用户消息不是在要求看屏幕 → 不得捎带画面
        let mut stale = vec![user("帮我看看屏幕", true), user("纯文字追问", false)];
        assert!(enforce_screen_view_authorization(&mut stale, true));
        assert!(stale[0].images.is_empty());

        // 4. 末条用户消息明确要求，但图片挂在了更早的消息上 → 照样清掉
        let mut misplaced = vec![user("帮我看看屏幕", true), user("帮我看看桌面", false)];
        assert!(enforce_screen_view_authorization(&mut misplaced, true));
        assert!(misplaced[0].images.is_empty());

        // 5. 只有助手消息（没有用户轮次）时谈不上授权
        let mut assistant_only = vec![ChatRequestMessage {
            role: "assistant".to_string(),
            content: "帮我看看屏幕".to_string(),
            images: vec![img()],
        }];
        assert!(enforce_screen_view_authorization(&mut assistant_only, true));
        assert!(assistant_only[0].images.is_empty());

        // 6. 尾部存在空白用户消息时跳过空消息，role 带前后空白也能正确对齐 build_chat_payload_messages
        let mut trailing_empty = vec![
            ChatRequestMessage {
                role: " user ".to_string(),
                content: "帮我看看屏幕".to_string(),
                images: vec![img()],
            },
            user("   \n\t ", false),
        ];
        assert!(!enforce_screen_view_authorization(&mut trailing_empty, true));
        assert_eq!(trailing_empty[0].images.len(), 1);

        // 7. 尾部空白用户消息自己携带图片时也必须被剥离
        let mut image_on_empty = vec![user("帮我看看屏幕", false), user("   ", true)];
        assert!(enforce_screen_view_authorization(&mut image_on_empty, true));
        assert!(image_on_empty[1].images.is_empty());

        // 8. 提示文案区分「设置已关闭」与「非看屏请求/历史图片已剥离」
        let disabled_msg = screen_view_stripped_notice(false);
        let non_request_msg = screen_view_stripped_notice(true);
        assert!(disabled_msg.contains("关闭"));
        assert!(non_request_msg.contains("未识别为查看屏幕请求"));
        assert_ne!(disabled_msg, non_request_msg);
    }

    #[test]
    fn is_same_origin_checks_scheme_host_and_port() {
        let a = Url::parse("https://API.Example.com/v1/chat/completions").unwrap();
        let b = Url::parse("https://api.example.com:443/v2/models").unwrap();
        let diff_port = Url::parse("https://api.example.com:8443/v1").unwrap();
        let diff_host = Url::parse("https://evil.example.com/v1").unwrap();
        let diff_scheme = Url::parse("http://api.example.com/v1").unwrap();

        assert!(is_same_origin(&a, &b));
        assert!(!is_same_origin(&a, &diff_port));
        assert!(!is_same_origin(&a, &diff_host));
        assert!(!is_same_origin(&a, &diff_scheme));
    }

    #[test]
    fn test_connection_api_key_enforces_same_origin_when_reusing_saved_key() {
        let req_same_host = Url::parse("https://api.example.com/v2/chat/completions").unwrap();
        let req_other_host = Url::parse("https://attacker.example.com/v1/chat/completions").unwrap();
        let req_other_port = Url::parse("https://api.example.com:8443/v1/chat/completions").unwrap();

        // 同源改路径：允许复用已保存密钥
        assert_eq!(
            resolve_test_connection_api_key(
                None,
                &req_same_host,
                "https://api.example.com/v1",
                "sk-saved"
            )
            .unwrap(),
            "sk-saved"
        );

        // 跨源且已保存密钥非空：拒绝复用
        let cross_err = resolve_test_connection_api_key(
            None,
            &req_other_host,
            "https://api.example.com/v1",
            "sk-saved",
        )
        .expect_err("跨源测试必须拒绝复用已保存密钥");
        assert!(cross_err.contains("不同源"));

        // 同主机换端口：同样视为跨源拒绝复用
        let port_err = resolve_test_connection_api_key(
            None,
            &req_other_port,
            "https://api.example.com/v1",
            "sk-saved",
        )
        .expect_err("换端口必须拒绝复用已保存密钥");
        assert!(port_err.contains("不同源"));

        // 显式传入新密钥时允许测试新地址
        assert_eq!(
            resolve_test_connection_api_key(
                Some("  sk-new  "),
                &req_other_host,
                "https://api.example.com/v1",
                "sk-saved"
            )
            .unwrap(),
            "sk-new"
        );

        // 已保存密钥本为空时，切换地址不涉及密钥泄露
        assert_eq!(
            resolve_test_connection_api_key(
                None,
                &req_other_host,
                "https://api.example.com/v1",
                "   "
            )
            .unwrap(),
            ""
        );
    }

    #[test]
    fn should_mirror_to_bubble_only_for_chat_window() {
        // 仅独立对话窗口发起的对话需要把流式增量镜像给桌面气泡
        assert!(should_mirror_to_bubble("chat"));
        // main 窗口自己发起的气泡对话已在本窗口渲染，重复镜像会导致内容翻倍
        assert!(!should_mirror_to_bubble("main"));
        assert!(!should_mirror_to_bubble("settings"));
        assert!(!should_mirror_to_bubble(""));
    }

    #[test]
    fn chat_finish_plan_covers_request_window_and_bubble() {
        // chat 窗口：请求窗口与桌面气泡两条通道都必须收到收尾，否则气泡卡在「镜像进行中」
        assert_eq!(
            plan_chat_finish("chat"),
            ChatFinishPlan {
                to_request_window: true,
                to_bubble: true,
            }
        );

        // main 窗口自己发起的对话只发请求窗口，镜像会让气泡内容翻倍
        assert_eq!(
            plan_chat_finish("main"),
            ChatFinishPlan {
                to_request_window: true,
                to_bubble: false,
            }
        );

        // settings 与空串不属于对话窗口，同样只走请求窗口通道
        for label in ["settings", ""] {
            let plan = plan_chat_finish(label);
            assert!(plan.to_request_window, "{label} 仍以请求窗口作为收尾通道");
            assert!(!plan.to_bubble, "{label} 不应把收尾镜像给桌面气泡");
        }
    }

    /// 注册与取消并发竞争时不得丢失取消：对每个被取消的 ID，
    /// `register` 要么返回 `AlreadyCancelled`，要么返回的令牌已经处于取消状态。
    ///
    /// 旧实现把「查早到取消」与「插入活跃请求」拆在两把锁里，
    /// 交错执行时会同时留下活跃请求与同 ID 的早到取消，本用例会失败。
    #[test]
    fn concurrent_register_and_cancel_never_lose_cancellation() {
        const ITERATIONS: usize = 400;

        let state = Arc::new(LlmChatState::default());
        let barrier = Arc::new(Barrier::new(2));
        let mut lost_cancels = Vec::new();

        for index in 0..ITERATIONS {
            let request_id = format!("race-{index}");

            let register_state = Arc::clone(&state);
            let register_barrier = Arc::clone(&barrier);
            let register_id = request_id.clone();
            let register_handle = thread::spawn(move || {
                register_barrier.wait();
                thread::yield_now();
                register_state.register(&register_id)
            });

            let cancel_state = Arc::clone(&state);
            let cancel_barrier = Arc::clone(&barrier);
            let cancel_id = request_id.clone();
            let cancel_handle = thread::spawn(move || {
                cancel_barrier.wait();
                thread::yield_now();
                cancel_state.cancel(&cancel_id);
            });

            let register_result = register_handle
                .join()
                .expect("注册线程不应 panic")
                .expect("并发注册不应命中重复请求");
            cancel_handle.join().expect("取消线程不应 panic");

            if let RegisterTokenResult::Active(token) = register_result {
                // 取消线程此时已经返回：令牌必须已被取消，不存在「既拿到活跃令牌又漏掉取消」
                if !token.is_cancelled() {
                    lost_cancels.push(request_id.clone());
                }
                state.remove_if_same(&request_id, &token);
            }
        }

        assert!(
            lost_cancels.is_empty(),
            "以下请求 ID 拿到了活跃令牌却漏掉了取消：{lost_cancels:?}"
        );
    }

    /// 早到取消一旦被消费或在请求结束后被清理，就不能在同一 ID 的新请求上「复活」
    #[test]
    fn early_cancel_does_not_resurrect_after_remove() {
        let state = LlmChatState::default();

        // 注册 → 取消 → 移除 → 再注册同 ID：新令牌必须是干净的
        let token = match state.register("req-loop").expect("首次注册应成功") {
            RegisterTokenResult::Active(token) => token,
            RegisterTokenResult::AlreadyCancelled => panic!("首次注册不应命中早到取消"),
        };
        state.cancel("req-loop");
        assert!(token.is_cancelled(), "已注册请求应被直接取消");
        state.remove_if_same("req-loop", &token);

        match state.register("req-loop").expect("重新注册应成功") {
            RegisterTokenResult::Active(fresh) => {
                assert!(!fresh.is_cancelled(), "移除后同一 ID 不得复活旧的取消")
            }
            RegisterTokenResult::AlreadyCancelled => panic!("移除后同一 ID 不应命中早到取消"),
        }

        // 先取消后注册：早到取消只被消费一次，不影响后续同名请求
        state.cancel("req-consumed");
        assert!(matches!(
            state.register("req-consumed").expect("注册应成功"),
            RegisterTokenResult::AlreadyCancelled
        ));
        assert!(matches!(
            state.register("req-consumed").expect("注册应成功"),
            RegisterTokenResult::Active(_)
        ));
    }
}
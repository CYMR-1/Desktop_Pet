use std::cmp::Ordering;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

const GITHUB_LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/CYMR-1/Desktop_Pet/releases/latest";
const MAX_RELEASE_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_UPDATE_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;

const PROJECT_RELEASES_URL: &str = "https://github.com/CYMR-1/Desktop_Pet/releases";
const PROJECT_GUIDE_URL: &str = "https://github.com/CYMR-1/Desktop_Pet#readme";
const PROJECT_ISSUES_URL: &str = "https://github.com/CYMR-1/Desktop_Pet/issues";
const ALLOWED_RELEASE_URL_PREFIX: &str = "https://github.com/CYMR-1/Desktop_Pet/";
const ALLOWED_ASSET_DOWNLOAD_PREFIX: &str =
    "https://github.com/CYMR-1/Desktop_Pet/releases/download/";
const UPDATE_DOWNLOAD_PROGRESS_EVENT: &str = "about:update-download-progress";
const UPDATE_STATE_CHANGED_EVENT: &str = "about:update-state-changed";

/// RAII 原子标志守卫，确保检查或下载异常退出时也能释放并发锁标志
struct AtomicFlagGuard<'a>(&'a AtomicBool);

impl<'a> AtomicFlagGuard<'a> {
    fn try_acquire(flag: &'a AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, AtomicOrdering::AcqRel, AtomicOrdering::Acquire)
            .ok()
            .map(|_| Self(flag))
    }
}

impl Drop for AtomicFlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, AtomicOrdering::Release);
    }
}

/// 关于页允许打开的固定白名单外部链接映射
pub(crate) fn resolve_about_link_url(target: &str, current_version: &str) -> Result<String, String> {
    match target {
        "homepage" | "repository" | "star" => {
            Ok(crate::window_lifecycle::PROJECT_REPOSITORY_URL.to_string())
        }
        "releases" => Ok(PROJECT_RELEASES_URL.to_string()),
        "changelog" => {
            if parse_semver(current_version).is_some() {
                Ok(format!(
                    "{PROJECT_RELEASES_URL}/tag/v{}",
                    strip_version_prefix(current_version)
                ))
            } else {
                Ok(PROJECT_RELEASES_URL.to_string())
            }
        }
        "guide" => Ok(PROJECT_GUIDE_URL.to_string()),
        "issues" => Ok(PROJECT_ISSUES_URL.to_string()),
        _ => Err(format!("不支持的外部链接目标: {target}")),
    }
}

/// 在系统默认浏览器中安全打开关于页白名单外部链接（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) fn open_about_link(
    target: String,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    crate::ensure_window_label(&window, &["settings"])?;
    let current_version = app.package_info().version.to_string();
    let url = resolve_about_link_url(target.trim(), &current_version)?;
    std::process::Command::new("explorer")
        .arg(&url)
        .spawn()
        .map_err(|err| format!("打开外部链接失败: {err}"))?;
    Ok(())
}

/// 剥离版本字符串开头可选的 `v`/`V` 前缀
fn strip_version_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PrereleaseIdent {
    Numeric(String),
    AlphaNumeric(String),
}

impl Ord for PrereleaseIdent {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.len().cmp(&b.len()).then_with(|| a.cmp(b)),
            // SemVer 2.0.0：纯数字预发布标识优先级低于包含字母或连字符的标识
            (Self::Numeric(_), Self::AlphaNumeric(_)) => Ordering::Less,
            (Self::AlphaNumeric(_), Self::Numeric(_)) => Ordering::Greater,
            (Self::AlphaNumeric(a), Self::AlphaNumeric(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PrereleaseIdent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemVer {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Vec<PrereleaseIdent>,
}

impl Ord for ParsedSemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        let core_cmp = (self.major, self.minor, self.patch).cmp(&(
            other.major,
            other.minor,
            other.patch,
        ));
        if core_cmp != Ordering::Equal {
            return core_cmp;
        }

        match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
            (true, true) => Ordering::Equal,
            // SemVer 2.0.0：同核心版本号时，正式版高于预发布版
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => self.prerelease.cmp(&other.prerelease),
        }
    }
}

impl PartialOrd for ParsedSemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_core_component(part: &str) -> Option<u64> {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if part.len() > 1 && part.starts_with('0') {
        return None;
    }
    part.parse::<u64>().ok()
}

fn is_valid_semver_ident(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn parse_semver(raw: &str) -> Option<ParsedSemVer> {
    let stripped = strip_version_prefix(raw);
    if stripped.is_empty() {
        return None;
    }

    // 构建元数据（`+...`）不参与版本优先级比较，但若存在则必须格式合法
    let without_build = match stripped.split_once('+') {
        Some((before, build)) => {
            if build.is_empty() || !build.split('.').all(is_valid_semver_ident) {
                return None;
            }
            before
        }
        None => stripped,
    };

    let (core_str, pre_opt) = match without_build.split_once('-') {
        Some((core, pre)) => {
            if pre.is_empty() {
                return None;
            }
            (core, Some(pre))
        }
        None => (without_build, None),
    };

    let mut core_parts = core_str.split('.');
    let major = parse_core_component(core_parts.next()?)?;
    let minor = parse_core_component(core_parts.next()?)?;
    let patch = parse_core_component(core_parts.next()?)?;
    if core_parts.next().is_some() {
        return None;
    }

    let mut prerelease = Vec::new();
    if let Some(pre_str) = pre_opt {
        for segment in pre_str.split('.') {
            if !is_valid_semver_ident(segment) {
                return None;
            }
            if segment.bytes().all(|b| b.is_ascii_digit()) {
                let normalized = segment.trim_start_matches('0');
                let value = if normalized.is_empty() {
                    "0".to_string()
                } else {
                    normalized.to_string()
                };
                prerelease.push(PrereleaseIdent::Numeric(value));
            } else {
                prerelease.push(PrereleaseIdent::AlphaNumeric(segment.to_string()));
            }
        }
    }

    Some(ParsedSemVer {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// 比较两个 SemVer 版本号，仅当 `latest` 严格高于 `current` 时返回 `true`
///
/// 支持可选前导 `v`/`V`、预发布标识比较及正式版 > 预发布版规则；
/// 任一输入格式非法、相等或更旧时均返回 `false`。
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => cur < lat,
        _ => false,
    }
}

/// 清洗 GitHub Release 页面地址：仅放行本仓库 HTTPS 地址，否则回落到 Releases 列表页
pub(crate) fn sanitize_release_url(raw_url: Option<&str>) -> String {
    if let Some(raw) = raw_url {
        let trimmed = raw.trim();
        if trimmed.starts_with(ALLOWED_RELEASE_URL_PREFIX)
            && !trimmed.chars().any(char::is_whitespace)
        {
            return trimmed.to_string();
        }
    }
    PROJECT_RELEASES_URL.to_string()
}

/// 校验并规范化安装包文件名（仅允许扁平 ASCII 安全文件名且以 `.exe` / `.zip` 结尾）
pub(crate) fn sanitize_asset_filename(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 160 || trimmed.contains("..") {
        return None;
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".exe") || lower.ends_with(".zip") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// 校验并清洗 GitHub Release 安装包下载地址（仅放行本仓库 `/releases/download/` HTTPS 链接）
pub(crate) fn sanitize_asset_download_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed.starts_with(ALLOWED_ASSET_DOWNLOAD_PREFIX)
        || trimmed.chars().any(char::is_whitespace)
    {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !parsed
            .path()
            .starts_with("/CYMR-1/Desktop_Pet/releases/download/")
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// 校验下载重定向目标域名（仅放行 GitHub 与 GitHub 对象存储 HTTPS 域名）
pub(crate) fn is_allowed_download_redirect_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let lower = host.to_ascii_lowercase();
    lower == "github.com"
        || lower.ends_with(".github.com")
        || lower == "githubusercontent.com"
        || lower.ends_with(".githubusercontent.com")
}

/// 应用更新检查结果（返回给设置窗口）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub published_at: Option<String>,
    pub release_name: Option<String>,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
    pub downloaded_path: Option<String>,
}

/// 触发应用更新安装包下载请求
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadRequest {
    pub version: String,
    pub download_url: String,
    pub asset_name: String,
    #[serde(default)]
    pub expected_size: Option<u64>,
}

/// 更新安装包下载实时进度事件载荷
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadProgress {
    pub version: String,
    pub asset_name: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub status: &'static str,
    pub file_path: Option<String>,
    pub error: Option<String>,
}

/// 更新安装包下载完成结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadResult {
    pub version: String,
    pub asset_name: String,
    pub file_path: String,
    pub size_bytes: u64,
    pub already_existed: bool,
}

/// 更新下载触发来源
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadTrigger {
    Background,
    Manual,
}

/// 应用更新实时状态快照（供设置窗口打开时恢复与实时同步）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateStateSnapshot {
    pub checking: bool,
    pub check_result: Option<AppUpdateCheckResult>,
    pub check_error: Option<String>,
    pub downloading: bool,
    pub download_progress: Option<AppUpdateDownloadProgress>,
    pub downloaded_path: Option<String>,
    pub downloaded_asset_name: Option<String>,
    pub download_error: Option<String>,
    pub trigger: Option<DownloadTrigger>,
}

#[derive(Debug, Default)]
struct AppUpdateStateInner {
    snapshot: AppUpdateStateSnapshot,
}

/// 应用更新托管状态（协调前后台检查/下载互斥、实时快照与后台取消信号）
#[derive(Default)]
pub struct AppUpdateState {
    inner: Mutex<AppUpdateStateInner>,
    cancel_background_download: AtomicBool,
    check_in_flight: AtomicBool,
    download_in_flight: AtomicBool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DownloadAbortReason {
    AppExiting,
    BackgroundCancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum BackgroundCyclePlan {
    Skip,
    DownloadExisting(AppUpdateDownloadRequest),
    CheckThenMaybeDownload,
}

/// 判断当前下载是否需要因应用退出或关闭后台自动下载开关而中止（手动下载忽略后台取消信号）
fn check_download_abort(
    trigger: DownloadTrigger,
    cancel_background: &AtomicBool,
    app_exiting: &AtomicBool,
) -> Option<DownloadAbortReason> {
    if app_exiting.load(AtomicOrdering::SeqCst) {
        return Some(DownloadAbortReason::AppExiting);
    }
    if trigger == DownloadTrigger::Background && cancel_background.load(AtomicOrdering::Acquire) {
        return Some(DownloadAbortReason::BackgroundCancelled);
    }
    None
}

/// 根据当前更新状态与运行标志规划静默后台更新周期动作
fn plan_background_cycle(
    snapshot: &AppUpdateStateSnapshot,
    check_in_flight: bool,
    download_in_flight: bool,
    auto_download_enabled: bool,
    app_exiting: bool,
    cancel_requested: bool,
) -> BackgroundCyclePlan {
    if app_exiting
        || cancel_requested
        || !auto_download_enabled
        || check_in_flight
        || download_in_flight
        || snapshot.checking
        || snapshot.downloading
    {
        return BackgroundCyclePlan::Skip;
    }

    if snapshot.downloaded_path.is_some() {
        return BackgroundCyclePlan::Skip;
    }

    if let Some(ref cr) = snapshot.check_result {
        if cr.has_update {
            if let (Some(raw_url), Some(raw_name)) =
                (cr.download_url.as_deref(), cr.asset_name.as_deref())
            {
                if parse_semver(&cr.latest_version).is_some() {
                    if let (Some(url), Some(name)) = (
                        sanitize_asset_download_url(raw_url),
                        sanitize_asset_filename(raw_name),
                    ) {
                        return BackgroundCyclePlan::DownloadExisting(AppUpdateDownloadRequest {
                            version: cr.latest_version.clone(),
                            download_url: url,
                            asset_name: name,
                            expected_size: cr.asset_size,
                        });
                    }
                }
            }
        }
    }

    BackgroundCyclePlan::CheckThenMaybeDownload
}

impl AppUpdateState {
    fn lock_inner(&self) -> std::sync::MutexGuard<'_, AppUpdateStateInner> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// 获取当前快照并核对本地磁盘文件状态（清理失效路径或重新识别已存在的安装包）
    fn refresh_snapshot(&self, updates_dir: Option<&Path>) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;

        if let Some(path_str) = snapshot.downloaded_path.clone() {
            let valid_on_disk = fs::metadata(&path_str)
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false);
            if !valid_on_disk {
                snapshot.downloaded_path = None;
                snapshot.downloaded_asset_name = None;
                if let Some(ref mut cr) = snapshot.check_result {
                    cr.downloaded_path = None;
                }
                if !snapshot.downloading {
                    if snapshot
                        .download_progress
                        .as_ref()
                        .is_some_and(|p| p.status == "completed")
                    {
                        snapshot.download_progress = None;
                    }
                    if snapshot.download_error.is_none() {
                        snapshot.trigger = None;
                    }
                }
            }
        }

        if !snapshot.downloading && snapshot.downloaded_path.is_none() {
            if let Some(ref mut cr) = snapshot.check_result {
                if cr.has_update {
                    if let (Some(dir), Some(asset_name)) = (updates_dir, cr.asset_name.as_deref())
                    {
                        if let Some(existing) =
                            find_existing_downloaded_asset(dir, asset_name, cr.asset_size)
                        {
                            let path_str = existing.to_string_lossy().into_owned();
                            cr.downloaded_path = Some(path_str.clone());
                            snapshot.downloaded_path = Some(path_str);
                            snapshot.downloaded_asset_name = Some(asset_name.to_string());
                            snapshot.download_error = None;
                        }
                    }
                }
            }
        }

        snapshot.clone()
    }

    fn begin_check(&self, silent: bool) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        guard.snapshot.checking = true;
        if !silent {
            guard.snapshot.check_error = None;
        }
        guard.snapshot.clone()
    }

    fn finish_check_success(
        &self,
        result: &AppUpdateCheckResult,
        silent: bool,
    ) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.checking = false;

        if silent {
            // 静默后台检查未发现新版本时不覆写干净的界面状态，也不写入错误提示
            if result.has_update {
                snapshot.check_error = None;
                let mut next_result = result.clone();
                if snapshot.downloading {
                    next_result.downloaded_path = None;
                    snapshot.download_error = None;
                } else {
                    snapshot.download_error = None;
                    if result.downloaded_path.is_some() && result.asset_name.is_some() {
                        let same_downloaded = snapshot.downloaded_path == result.downloaded_path
                            && snapshot.downloaded_asset_name == result.asset_name;
                        snapshot.downloaded_path = result.downloaded_path.clone();
                        snapshot.downloaded_asset_name = result.asset_name.clone();
                        if !same_downloaded {
                            snapshot.download_progress = None;
                            snapshot.trigger = None;
                        }
                    } else {
                        snapshot.downloaded_path = None;
                        snapshot.downloaded_asset_name = None;
                        snapshot.download_progress = None;
                        snapshot.trigger = None;
                    }
                }
                snapshot.check_result = Some(next_result);
            }
            return snapshot.clone();
        }

        snapshot.check_error = None;
        let same_asset_in_flight = snapshot.downloading
            && result.has_update
            && result.asset_name.is_some()
            && snapshot.download_progress.as_ref().map(|p| &p.asset_name)
                == result.asset_name.as_ref();

        let mut next_result = result.clone();
        if same_asset_in_flight || snapshot.downloading {
            // 已有下载任务正在进行（特别是同名安装包）时，保留活跃下载进度与触发来源
            next_result.downloaded_path = None;
            snapshot.download_error = None;
        } else {
            snapshot.download_error = None;
            snapshot.download_progress = None;
            if result.has_update && result.downloaded_path.is_some() && result.asset_name.is_some()
            {
                let same_downloaded = snapshot.downloaded_path == result.downloaded_path
                    && snapshot.downloaded_asset_name == result.asset_name;
                snapshot.downloaded_path = result.downloaded_path.clone();
                snapshot.downloaded_asset_name = result.asset_name.clone();
                if !same_downloaded {
                    snapshot.trigger = None;
                }
            } else {
                snapshot.downloaded_path = None;
                snapshot.downloaded_asset_name = None;
                snapshot.trigger = None;
            }
        }
        snapshot.check_result = Some(next_result);
        snapshot.clone()
    }

    fn finish_check_error(&self, err: &str, silent: bool) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.checking = false;

        if silent {
            return snapshot.clone();
        }

        snapshot.check_error = Some(err.to_string());
        if !snapshot.downloading && snapshot.downloaded_path.is_none() {
            snapshot.check_result = None;
            snapshot.downloaded_path = None;
            snapshot.downloaded_asset_name = None;
            snapshot.download_progress = None;
            snapshot.download_error = None;
            snapshot.trigger = None;
        }
        snapshot.clone()
    }

    fn reset_check_on_unexpected_drop(&self) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        guard.snapshot.checking = false;
        guard.snapshot.clone()
    }

    fn begin_download(
        &self,
        progress: AppUpdateDownloadProgress,
        trigger: DownloadTrigger,
    ) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.downloading = true;
        snapshot.download_error = None;
        snapshot.downloaded_path = None;
        snapshot.downloaded_asset_name = None;
        snapshot.download_progress = Some(progress);
        snapshot.trigger = Some(trigger);
        if let Some(ref mut cr) = snapshot.check_result {
            cr.downloaded_path = None;
        }
        snapshot.clone()
    }

    fn update_download_progress(&self, progress: AppUpdateDownloadProgress) {
        let mut guard = self.lock_inner();
        if guard.snapshot.downloading {
            guard.snapshot.download_progress = Some(progress);
        }
    }

    fn finish_download_success(
        &self,
        progress: AppUpdateDownloadProgress,
        file_path: &str,
        asset_name: &str,
        trigger: DownloadTrigger,
    ) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.downloading = false;
        snapshot.download_progress = Some(progress);
        snapshot.downloaded_path = Some(file_path.to_string());
        snapshot.downloaded_asset_name = Some(asset_name.to_string());
        snapshot.download_error = None;
        snapshot.trigger = Some(trigger);
        if let Some(ref mut cr) = snapshot.check_result {
            if cr.asset_name.as_deref() == Some(asset_name) {
                cr.downloaded_path = Some(file_path.to_string());
            }
        }
        snapshot.clone()
    }

    fn finish_download_failure(
        &self,
        trigger: DownloadTrigger,
        err_msg: Option<&str>,
        error_progress: Option<AppUpdateDownloadProgress>,
    ) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.downloading = false;
        snapshot.downloaded_path = None;
        snapshot.downloaded_asset_name = None;

        match trigger {
            DownloadTrigger::Background => {
                // 后台下载失败或取消时保持干净状态，保留已发现的新版本信息以便手动下载
                snapshot.download_progress = None;
                snapshot.download_error = None;
                snapshot.trigger = None;
            }
            DownloadTrigger::Manual => {
                if let Some(msg) = err_msg {
                    snapshot.download_error = Some(msg.to_string());
                    snapshot.download_progress = error_progress;
                    snapshot.trigger = Some(DownloadTrigger::Manual);
                } else {
                    snapshot.download_error = None;
                    snapshot.download_progress = None;
                    snapshot.trigger = None;
                }
            }
        }
        snapshot.clone()
    }

    fn reset_download_on_unexpected_drop(&self) -> AppUpdateStateSnapshot {
        let mut guard = self.lock_inner();
        let snapshot = &mut guard.snapshot;
        snapshot.downloading = false;
        snapshot.download_progress = None;
        snapshot.trigger = None;
        snapshot.clone()
    }
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAssetPayload {
    name: Option<String>,
    browser_download_url: Option<String>,
    size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct GitHubLatestReleasePayload {
    tag_name: Option<String>,
    name: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    assets: Option<Vec<GitHubReleaseAssetPayload>>,
}

/// 从 Release 附件列表中优选下载产物（优先级：`-setup.exe` > `.exe` > `.zip`）
fn select_preferred_update_asset(
    assets: &[GitHubReleaseAssetPayload],
) -> Option<(String, String, Option<u64>)> {
    let mut best: Option<(u8, String, String, Option<u64>)> = None;

    for asset in assets {
        let Some(raw_name) = asset.name.as_deref() else {
            continue;
        };
        let Some(safe_name) = sanitize_asset_filename(raw_name) else {
            continue;
        };
        let Some(raw_url) = asset.browser_download_url.as_deref() else {
            continue;
        };
        let Some(safe_url) = sanitize_asset_download_url(raw_url) else {
            continue;
        };
        if let Some(size) = asset.size {
            if size > MAX_UPDATE_DOWNLOAD_BYTES {
                continue;
            }
        }

        let lower = safe_name.to_ascii_lowercase();
        let score = if lower.ends_with("-setup.exe") {
            3
        } else if lower.ends_with(".exe") {
            2
        } else if lower.ends_with(".zip") {
            1
        } else {
            0
        };

        if score == 0 {
            continue;
        }
        let should_replace = match &best {
            None => true,
            Some((best_score, _, _, _)) => score > *best_score,
        };
        if should_replace {
            best = Some((score, safe_url, safe_name, asset.size));
        }
    }

    best.map(|(_, url, name, size)| (url, name, size))
}

fn resolve_updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("获取本地更新目录失败: {err}"))?;
    Ok(config_dir.join("updates"))
}

/// 清理更新目录中残留的 `*.part` 临时文件（仅删普通文件，跳过符号链接、子目录与已完成安装包）
fn cleanup_stale_part_files(updates_dir: &Path) {
    let Ok(entries) = fs::read_dir(updates_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_part = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("part"));
        if !is_part {
            continue;
        }
        if fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file()) {
            let _ = fs::remove_file(&path);
        }
    }
}

fn find_existing_downloaded_asset(
    updates_dir: &Path,
    asset_name: &str,
    expected_size: Option<u64>,
) -> Option<PathBuf> {
    let safe_name = sanitize_asset_filename(asset_name)?;
    let candidate = updates_dir.join(safe_name);
    let metadata = fs::metadata(&candidate).ok()?;
    if !metadata.is_file() || metadata.len() == 0 {
        return None;
    }
    if let Some(expected) = expected_size.filter(|&size| size > 0) {
        if metadata.len() != expected {
            return None;
        }
    }
    Some(candidate)
}

fn parse_latest_release_payload(
    current_version: &str,
    body: &[u8],
) -> Result<AppUpdateCheckResult, String> {
    let payload: GitHubLatestReleasePayload =
        serde_json::from_slice(body).map_err(|err| format!("解析版本信息失败: {err}"))?;

    let raw_tag = payload
        .tag_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "GitHub 响应中缺少版本号字段".to_string())?;
    let latest_version = strip_version_prefix(raw_tag).trim().to_string();
    if latest_version.is_empty() {
        return Err("GitHub 响应中的版本号无效".to_string());
    }

    let has_update = is_newer_version(current_version, &latest_version);
    let release_url = sanitize_release_url(payload.html_url.as_deref());
    let published_at = payload
        .published_at
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let release_name = payload
        .name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let (download_url, asset_name, asset_size) = payload
        .assets
        .as_deref()
        .and_then(select_preferred_update_asset)
        .map(|(url, name, size)| (Some(url), Some(name), size))
        .unwrap_or((None, None, None));

    Ok(AppUpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        release_url,
        published_at,
        release_name,
        download_url,
        asset_name,
        asset_size,
        downloaded_path: None,
    })
}

fn emit_update_state_changed(app: &AppHandle, snapshot: AppUpdateStateSnapshot) {
    let _ = app.emit_to("settings", UPDATE_STATE_CHANGED_EVENT, snapshot);
}

fn emit_download_progress(app: &AppHandle, progress: AppUpdateDownloadProgress) {
    let _ = app.emit_to("settings", UPDATE_DOWNLOAD_PROGRESS_EVENT, progress);
}

struct CheckActiveGuard<'a> {
    app: &'a AppHandle,
    finished: bool,
}

impl Drop for CheckActiveGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            if let Some(state) = self.app.try_state::<AppUpdateState>() {
                let snapshot = state.reset_check_on_unexpected_drop();
                emit_update_state_changed(self.app, snapshot);
            }
        }
    }
}

struct DownloadActiveGuard<'a> {
    app: &'a AppHandle,
    part_path: &'a Path,
    finished: bool,
}

impl Drop for DownloadActiveGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let _ = fs::remove_file(self.part_path);
            if let Some(state) = self.app.try_state::<AppUpdateState>() {
                let snapshot = state.reset_download_on_unexpected_drop();
                emit_update_state_changed(self.app, snapshot);
            }
        }
    }
}

/// 请求 GitHub Releases 最新正式版本元数据并校验本地已下载状态
pub(crate) async fn fetch_latest_release(app: &AppHandle) -> Result<AppUpdateCheckResult, String> {
    if crate::APP_EXITING.load(AtomicOrdering::SeqCst) {
        return Err("应用正在退出，已取消检查更新".to_string());
    }

    let current_version = app.package_info().version.to_string();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(12))
        .user_agent(format!("DesktopPet/{current_version}"))
        .build()
        .map_err(|err| format!("初始化网络请求失败: {err}"))?;

    let mut response = client
        .get(GITHUB_LATEST_RELEASE_API_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|err| format!("检查更新网络请求失败: {}", err.without_url()))?;

    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err("暂未查询到已发布的正式版本".to_string());
    }
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS
    {
        return Err("GitHub 接口请求受限，请稍后再试或直接访问 Releases 页面".to_string());
    }
    if !status.is_success() {
        return Err(format!("检查更新失败（HTTP {}）", status.as_u16()));
    }

    if let Some(content_length) = response.content_length() {
        if content_length > MAX_RELEASE_RESPONSE_BYTES as u64 {
            return Err(format!(
                "版本响应体积超出 {} KB 上限，已中止读取",
                MAX_RELEASE_RESPONSE_BYTES / 1024
            ));
        }
    }

    let mut buf = Vec::new();
    loop {
        if crate::APP_EXITING.load(AtomicOrdering::SeqCst) {
            return Err("应用正在退出，已取消检查更新".to_string());
        }
        let chunk_opt = response
            .chunk()
            .await
            .map_err(|err| format!("读取更新响应失败: {}", err.without_url()))?;
        let Some(chunk) = chunk_opt else {
            break;
        };
        if buf.len().saturating_add(chunk.len()) > MAX_RELEASE_RESPONSE_BYTES {
            return Err(format!(
                "版本响应体积超出 {} KB 上限，已中止读取",
                MAX_RELEASE_RESPONSE_BYTES / 1024
            ));
        }
        buf.extend_from_slice(&chunk);
    }

    let mut result = parse_latest_release_payload(&current_version, &buf)?;
    if result.has_update {
        if let (Some(asset_name), Ok(updates_dir)) =
            (result.asset_name.as_deref(), resolve_updates_dir(app))
        {
            result.downloaded_path =
                find_existing_downloaded_asset(&updates_dir, asset_name, result.asset_size)
                    .map(|path| path.to_string_lossy().into_owned());
        }
    }
    Ok(result)
}

/// 获取当前应用更新实时状态快照（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) fn get_app_update_state(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<AppUpdateStateSnapshot, String> {
    crate::ensure_window_label(&window, &["settings"])?;
    let updates_dir = resolve_updates_dir(&app).ok();
    Ok(state.refresh_snapshot(updates_dir.as_deref()))
}

/// 检查 GitHub Releases 最新正式版本（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) async fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<AppUpdateCheckResult, String> {
    crate::ensure_window_label(&window, &["settings"])?;

    let _check_guard = AtomicFlagGuard::try_acquire(&state.check_in_flight)
        .ok_or_else(|| "正在检查更新，请稍候".to_string())?;
    let mut active_guard = CheckActiveGuard {
        app: &app,
        finished: false,
    };

    let checking_snapshot = state.begin_check(false);
    emit_update_state_changed(&app, checking_snapshot);

    let fetch_result = fetch_latest_release(&app).await;
    match fetch_result {
        Ok(result) => {
            let snapshot = state.finish_check_success(&result, false);
            active_guard.finished = true;
            emit_update_state_changed(&app, snapshot);
            Ok(result)
        }
        Err(err) => {
            let snapshot = state.finish_check_error(&err, false);
            active_guard.finished = true;
            emit_update_state_changed(&app, snapshot);
            Err(err)
        }
    }
}

/// 执行更新安装包流式下载并更新全局状态（供手动点击与后台自动下载共用）
pub(crate) async fn download_update_inner(
    app: &AppHandle,
    request: AppUpdateDownloadRequest,
    trigger: DownloadTrigger,
) -> Result<AppUpdateDownloadResult, String> {
    if parse_semver(&request.version).is_none() {
        return Err("更新版本号格式无效".to_string());
    }
    let clean_version = strip_version_prefix(&request.version).trim().to_string();
    let download_url = sanitize_asset_download_url(&request.download_url)
        .ok_or_else(|| "安装包下载地址不在受信任的 GitHub Release 白名单内".to_string())?;
    let asset_name = sanitize_asset_filename(&request.asset_name)
        .ok_or_else(|| "安装包文件名不合法".to_string())?;
    if let Some(expected) = request.expected_size {
        if expected > MAX_UPDATE_DOWNLOAD_BYTES {
            return Err(format!(
                "安装包体积超出 {} MB 上限",
                MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }
    }

    let state = app.state::<AppUpdateState>();
    if let Some(reason) = check_download_abort(
        trigger,
        &state.cancel_background_download,
        &crate::APP_EXITING,
    ) {
        return Err(match reason {
            DownloadAbortReason::AppExiting => "应用正在退出，已取消下载".to_string(),
            DownloadAbortReason::BackgroundCancelled => "已取消后台下载".to_string(),
        });
    }

    let _download_guard = AtomicFlagGuard::try_acquire(&state.download_in_flight)
        .ok_or_else(|| "已有更新正在下载中，请稍候".to_string())?;

    if let Some(reason) = check_download_abort(
        trigger,
        &state.cancel_background_download,
        &crate::APP_EXITING,
    ) {
        return Err(match reason {
            DownloadAbortReason::AppExiting => "应用正在退出，已取消下载".to_string(),
            DownloadAbortReason::BackgroundCancelled => "已取消后台下载".to_string(),
        });
    }

    let updates_dir = match resolve_updates_dir(app) {
        Ok(dir) => dir,
        Err(err) => {
            if trigger == DownloadTrigger::Manual {
                let err_progress = AppUpdateDownloadProgress {
                    version: clean_version.clone(),
                    asset_name: asset_name.clone(),
                    downloaded_bytes: 0,
                    total_bytes: request.expected_size.filter(|&s| s > 0),
                    status: "error",
                    file_path: None,
                    error: Some(err.clone()),
                };
                let snap = state.finish_download_failure(
                    DownloadTrigger::Manual,
                    Some(&err),
                    Some(err_progress.clone()),
                );
                emit_download_progress(app, err_progress);
                emit_update_state_changed(app, snap);
            }
            return Err(err);
        }
    };
    if let Err(err) = fs::create_dir_all(&updates_dir)
        .map_err(|err| format!("创建本地更新目录失败: {err}"))
    {
        if trigger == DownloadTrigger::Manual {
            let err_progress = AppUpdateDownloadProgress {
                version: clean_version.clone(),
                asset_name: asset_name.clone(),
                downloaded_bytes: 0,
                total_bytes: request.expected_size.filter(|&s| s > 0),
                status: "error",
                file_path: None,
                error: Some(err.clone()),
            };
            let snap = state.finish_download_failure(
                DownloadTrigger::Manual,
                Some(&err),
                Some(err_progress.clone()),
            );
            emit_download_progress(app, err_progress);
            emit_update_state_changed(app, snap);
        }
        return Err(err);
    }

    if let Some(existing_path) =
        find_existing_downloaded_asset(&updates_dir, &asset_name, request.expected_size)
    {
        let size_bytes = fs::metadata(&existing_path).map(|m| m.len()).unwrap_or(0);
        let file_path = existing_path.to_string_lossy().into_owned();
        let completed_progress = AppUpdateDownloadProgress {
            version: clean_version.clone(),
            asset_name: asset_name.clone(),
            downloaded_bytes: size_bytes,
            total_bytes: Some(size_bytes),
            status: "completed",
            file_path: Some(file_path.clone()),
            error: None,
        };
        let snap = state.finish_download_success(
            completed_progress.clone(),
            &file_path,
            &asset_name,
            trigger,
        );
        emit_download_progress(app, completed_progress);
        emit_update_state_changed(app, snap);
        return Ok(AppUpdateDownloadResult {
            version: clean_version,
            asset_name,
            file_path,
            size_bytes,
            already_existed: true,
        });
    }

    let target_path = updates_dir.join(&asset_name);
    let part_path = updates_dir.join(format!("{asset_name}.part"));
    // 已持有 download_in_flight 独占锁：连同旧版本残留的 *.part 临时文件一并清理
    cleanup_stale_part_files(&updates_dir);

    let mut active_guard = DownloadActiveGuard {
        app,
        part_path: &part_path,
        finished: false,
    };

    let initial_progress = AppUpdateDownloadProgress {
        version: clean_version.clone(),
        asset_name: asset_name.clone(),
        downloaded_bytes: 0,
        total_bytes: request.expected_size.filter(|&s| s > 0),
        status: "downloading",
        file_path: None,
        error: None,
    };
    let start_snapshot = state.begin_download(initial_progress.clone(), trigger);
    emit_update_state_changed(app, start_snapshot);

    let abort_with = |guard: &mut DownloadActiveGuard<'_>, reason: DownloadAbortReason| -> String {
        let _ = fs::remove_file(&part_path);
        let snap = state.finish_download_failure(trigger, None, None);
        guard.finished = true;
        emit_update_state_changed(app, snap);
        match reason {
            DownloadAbortReason::AppExiting => "应用正在退出，已取消下载".to_string(),
            DownloadAbortReason::BackgroundCancelled => "已取消后台下载".to_string(),
        }
    };

    let fail_with = |guard: &mut DownloadActiveGuard<'_>,
                     err_msg: String,
                     total_bytes: Option<u64>,
                     downloaded_bytes: u64|
     -> String {
        let _ = fs::remove_file(&part_path);
        match trigger {
            DownloadTrigger::Background => {
                let snap = state.finish_download_failure(DownloadTrigger::Background, None, None);
                guard.finished = true;
                emit_update_state_changed(app, snap);
            }
            DownloadTrigger::Manual => {
                let err_progress = AppUpdateDownloadProgress {
                    version: clean_version.clone(),
                    asset_name: asset_name.clone(),
                    downloaded_bytes,
                    total_bytes,
                    status: "error",
                    file_path: None,
                    error: Some(err_msg.clone()),
                };
                let snap = state.finish_download_failure(
                    DownloadTrigger::Manual,
                    Some(&err_msg),
                    Some(err_progress.clone()),
                );
                guard.finished = true;
                emit_download_progress(app, err_progress);
                emit_update_state_changed(app, snap);
            }
        }
        err_msg
    };

    let current_version = app.package_info().version.to_string();
    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            attempt.error("更新下载重定向次数过多")
        } else if is_allowed_download_redirect_url(attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("更新下载跳转到了未受信任的域名")
        }
    });

    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .redirect(redirect_policy)
        .user_agent(format!("DesktopPet/{current_version}"))
        .build()
    {
        Ok(client) => client,
        Err(err) => {
            return Err(fail_with(
                &mut active_guard,
                format!("初始化下载客户端失败: {err}"),
                request.expected_size,
                0,
            ));
        }
    };

    let mut response = match client.get(&download_url).send().await {
        Ok(resp) => resp,
        Err(err) => {
            if let Some(reason) = check_download_abort(
                trigger,
                &state.cancel_background_download,
                &crate::APP_EXITING,
            ) {
                return Err(abort_with(&mut active_guard, reason));
            }
            return Err(fail_with(
                &mut active_guard,
                format!("下载安装包网络请求失败: {}", err.without_url()),
                request.expected_size,
                0,
            ));
        }
    };

    if let Some(reason) = check_download_abort(
        trigger,
        &state.cancel_background_download,
        &crate::APP_EXITING,
    ) {
        return Err(abort_with(&mut active_guard, reason));
    }

    let status = response.status();
    if !status.is_success() {
        return Err(fail_with(
            &mut active_guard,
            format!("下载安装包失败（HTTP {}）", status.as_u16()),
            request.expected_size,
            0,
        ));
    }

    let content_length = response.content_length();
    let total_bytes = content_length.or_else(|| request.expected_size.filter(|&s| s > 0));
    if let Some(total) = total_bytes {
        if total > MAX_UPDATE_DOWNLOAD_BYTES {
            return Err(fail_with(
                &mut active_guard,
                format!(
                    "安装包体积超出 {} MB 上限，已中止下载",
                    MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
                ),
                Some(total),
                0,
            ));
        }
    }

    let mut file = match fs::File::create(&part_path) {
        Ok(file) => file,
        Err(err) => {
            return Err(fail_with(
                &mut active_guard,
                format!("创建临时安装包文件失败: {err}"),
                total_bytes,
                0,
            ));
        }
    };

    let response_start_progress = AppUpdateDownloadProgress {
        version: clean_version.clone(),
        asset_name: asset_name.clone(),
        downloaded_bytes: 0,
        total_bytes,
        status: "downloading",
        file_path: None,
        error: None,
    };
    state.update_download_progress(response_start_progress.clone());
    emit_download_progress(app, response_start_progress);

    let mut downloaded_bytes: u64 = 0;
    let mut last_emit = Instant::now();

    loop {
        if let Some(reason) = check_download_abort(
            trigger,
            &state.cancel_background_download,
            &crate::APP_EXITING,
        ) {
            drop(file);
            return Err(abort_with(&mut active_guard, reason));
        }

        let chunk_opt = match response.chunk().await {
            Ok(chunk) => chunk,
            Err(err) => {
                drop(file);
                if let Some(reason) = check_download_abort(
                    trigger,
                    &state.cancel_background_download,
                    &crate::APP_EXITING,
                ) {
                    return Err(abort_with(&mut active_guard, reason));
                }
                return Err(fail_with(
                    &mut active_guard,
                    format!("读取安装包数据流失败: {}", err.without_url()),
                    total_bytes,
                    downloaded_bytes,
                ));
            }
        };
        let Some(chunk) = chunk_opt else {
            break;
        };

        if let Some(reason) = check_download_abort(
            trigger,
            &state.cancel_background_download,
            &crate::APP_EXITING,
        ) {
            drop(file);
            return Err(abort_with(&mut active_guard, reason));
        }

        let next_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);
        if next_bytes > MAX_UPDATE_DOWNLOAD_BYTES {
            drop(file);
            return Err(fail_with(
                &mut active_guard,
                format!(
                    "安装包体积超出 {} MB 上限，已中止下载",
                    MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
                ),
                total_bytes,
                downloaded_bytes,
            ));
        }

        if let Err(err) = file.write_all(&chunk) {
            drop(file);
            return Err(fail_with(
                &mut active_guard,
                format!("写入安装包文件失败: {err}"),
                total_bytes,
                downloaded_bytes,
            ));
        }
        downloaded_bytes = next_bytes;

        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            let progress = AppUpdateDownloadProgress {
                version: clean_version.clone(),
                asset_name: asset_name.clone(),
                downloaded_bytes,
                total_bytes,
                status: "downloading",
                file_path: None,
                error: None,
            };
            state.update_download_progress(progress.clone());
            emit_download_progress(app, progress);
        }
    }

    if let Err(err) = file.flush() {
        drop(file);
        return Err(fail_with(
            &mut active_guard,
            format!("刷新安装包文件失败: {err}"),
            total_bytes,
            downloaded_bytes,
        ));
    }
    drop(file);

    if let Some(reason) = check_download_abort(
        trigger,
        &state.cancel_background_download,
        &crate::APP_EXITING,
    ) {
        return Err(abort_with(&mut active_guard, reason));
    }

    if downloaded_bytes == 0 {
        return Err(fail_with(
            &mut active_guard,
            "下载的安装包文件为空，已取消保存".to_string(),
            total_bytes,
            0,
        ));
    }
    if let Some(expected) = content_length.filter(|&s| s > 0) {
        if downloaded_bytes != expected {
            return Err(fail_with(
                &mut active_guard,
                format!(
                    "安装包下载不完整（预期 {expected} 字节，实际 {downloaded_bytes} 字节）"
                ),
                Some(expected),
                downloaded_bytes,
            ));
        }
    } else if let Some(expected) = request.expected_size.filter(|&s| s > 0) {
        if downloaded_bytes != expected {
            return Err(fail_with(
                &mut active_guard,
                format!(
                    "安装包校验失败（预期 {expected} 字节，实际 {downloaded_bytes} 字节）"
                ),
                Some(expected),
                downloaded_bytes,
            ));
        }
    }

    if target_path.exists() {
        let _ = fs::remove_file(&target_path);
    }
    if let Err(err) = fs::rename(&part_path, &target_path) {
        return Err(fail_with(
            &mut active_guard,
            format!("保存安装包文件失败: {err}"),
            total_bytes,
            downloaded_bytes,
        ));
    }

    let file_path = target_path.to_string_lossy().into_owned();
    let completed_progress = AppUpdateDownloadProgress {
        version: clean_version.clone(),
        asset_name: asset_name.clone(),
        downloaded_bytes,
        total_bytes: total_bytes.or(Some(downloaded_bytes)),
        status: "completed",
        file_path: Some(file_path.clone()),
        error: None,
    };
    let done_snapshot = state.finish_download_success(
        completed_progress.clone(),
        &file_path,
        &asset_name,
        trigger,
    );
    active_guard.finished = true;
    emit_download_progress(app, completed_progress);
    emit_update_state_changed(app, done_snapshot);

    Ok(AppUpdateDownloadResult {
        version: clean_version,
        asset_name,
        file_path,
        size_bytes: downloaded_bytes,
        already_existed: false,
    })
}

/// 下载指定版本更新安装包至本地更新目录（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) async fn download_app_update(
    request: AppUpdateDownloadRequest,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<AppUpdateDownloadResult, String> {
    crate::ensure_window_label(&window, &["settings"])?;
    download_update_inner(&app, request, DownloadTrigger::Manual).await
}

/// 执行一轮静默后台更新检查与自动下载（不自动启动安装程序）
async fn run_background_update_cycle(app: AppHandle) {
    let Some(state) = app.try_state::<AppUpdateState>() else {
        return;
    };
    let Some(pet_state) = app.try_state::<crate::PetWindowState>() else {
        return;
    };

    let updates_dir = resolve_updates_dir(&app).ok();
    let snapshot = state.refresh_snapshot(updates_dir.as_deref());
    let plan = plan_background_cycle(
        &snapshot,
        state.check_in_flight.load(AtomicOrdering::Acquire),
        state.download_in_flight.load(AtomicOrdering::Acquire),
        pet_state.snapshot_settings().auto_download_updates,
        crate::APP_EXITING.load(AtomicOrdering::SeqCst),
        state.cancel_background_download.load(AtomicOrdering::Acquire),
    );

    let download_request = match plan {
        BackgroundCyclePlan::Skip => return,
        BackgroundCyclePlan::DownloadExisting(req) => req,
        BackgroundCyclePlan::CheckThenMaybeDownload => {
            let Some(_check_guard) = AtomicFlagGuard::try_acquire(&state.check_in_flight) else {
                return;
            };
            let mut active_guard = CheckActiveGuard {
                app: &app,
                finished: false,
            };

            let checking_snapshot = state.begin_check(true);
            emit_update_state_changed(&app, checking_snapshot);

            let fetch_result = fetch_latest_release(&app).await;
            let next_request = match fetch_result {
                Ok(result) => {
                    let snap = state.finish_check_success(&result, true);
                    active_guard.finished = true;
                    emit_update_state_changed(&app, snap);

                    if result.has_update && result.downloaded_path.is_none() {
                        match (result.download_url, result.asset_name) {
                            (Some(url), Some(name)) => Some(AppUpdateDownloadRequest {
                                version: result.latest_version,
                                download_url: url,
                                asset_name: name,
                                expected_size: result.asset_size,
                            }),
                            _ => None,
                        }
                    } else {
                        None
                    }
                }
                Err(err) => {
                    let snap = state.finish_check_error(&err, true);
                    active_guard.finished = true;
                    emit_update_state_changed(&app, snap);
                    None
                }
            };
            drop(active_guard);
            drop(_check_guard);

            let Some(req) = next_request else {
                return;
            };
            req
        }
    };

    if crate::APP_EXITING.load(AtomicOrdering::SeqCst)
        || state.cancel_background_download.load(AtomicOrdering::Acquire)
        || !pet_state.snapshot_settings().auto_download_updates
    {
        return;
    }

    let _ = download_update_inner(&app, download_request, DownloadTrigger::Background).await;
}

/// 应用启动时延时调度一次后台自动检查与下载任务
pub(crate) fn schedule_background_update_on_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if crate::APP_EXITING.load(AtomicOrdering::SeqCst) {
            return;
        }
        // 无论是否开启自动下载更新，都在空闲启动时清扫遗留的 *.part 临时文件
        let download_busy = app
            .try_state::<AppUpdateState>()
            .is_some_and(|state| state.download_in_flight.load(AtomicOrdering::Acquire));
        if !download_busy {
            if let Ok(updates_dir) = resolve_updates_dir(&app) {
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    cleanup_stale_part_files(&updates_dir);
                })
                .await;
            }
        }
        let enabled = app
            .try_state::<crate::PetWindowState>()
            .is_some_and(|pet_state| pet_state.snapshot_settings().auto_download_updates);
        if !enabled {
            return;
        }
        run_background_update_cycle(app).await;
    });
}

/// 开启「自动下载更新」开关后立即触发一次后台更新周期
pub(crate) fn trigger_background_update_now(app: AppHandle) {
    if let Some(state) = app.try_state::<AppUpdateState>() {
        state
            .cancel_background_download
            .store(false, AtomicOrdering::Release);
    }
    tauri::async_runtime::spawn(run_background_update_cycle(app));
}

/// 关闭「自动下载更新」开关时请求中止当前后台下载（不影响手动下载）
pub(crate) fn cancel_background_download(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppUpdateState>() {
        state
            .cancel_background_download
            .store(true, AtomicOrdering::Release);
    }
}

/// 启动已下载的更新安装程序或打开所在目录（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) fn launch_downloaded_update(
    asset_name: String,
    reveal_only: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    crate::ensure_window_label(&window, &["settings"])?;

    let safe_name =
        sanitize_asset_filename(&asset_name).ok_or_else(|| "安装包文件名不合法".to_string())?;
    let updates_dir = resolve_updates_dir(&app)?;
    let file_path = updates_dir.join(&safe_name);
    let metadata = fs::metadata(&file_path)
        .map_err(|_| "未找到已下载的安装包文件，请重新下载".to_string())?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err("已下载的安装包文件无效或已损坏，请重新下载".to_string());
    }

    if reveal_only || safe_name.to_ascii_lowercase().ends_with(".zip") {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", file_path.display()))
            .spawn()
            .map_err(|err| format!("打开安装包所在目录失败: {err}"))?;
    } else {
        std::process::Command::new(&file_path)
            .spawn()
            .map_err(|err| format!("启动更新安装程序失败: {err}"))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        check_download_abort, cleanup_stale_part_files, find_existing_downloaded_asset,
        is_allowed_download_redirect_url, is_newer_version, parse_latest_release_payload,
        plan_background_cycle, resolve_about_link_url, sanitize_asset_download_url,
        sanitize_asset_filename, sanitize_release_url, select_preferred_update_asset,
        AppUpdateCheckResult, AppUpdateDownloadProgress, AppUpdateState, AppUpdateStateSnapshot,
        AtomicFlagGuard, BackgroundCyclePlan, DownloadAbortReason, DownloadTrigger,
        GitHubReleaseAssetPayload, MAX_UPDATE_DOWNLOAD_BYTES, PROJECT_RELEASES_URL,
    };
    use crate::window_lifecycle::PROJECT_REPOSITORY_URL;

    #[test]
    fn resolve_about_link_url_enforces_closed_allowlist() {
        assert_eq!(
            resolve_about_link_url("homepage", "0.18.0"),
            Ok(PROJECT_REPOSITORY_URL.to_string())
        );
        assert_eq!(
            resolve_about_link_url("repository", "0.18.0"),
            Ok(PROJECT_REPOSITORY_URL.to_string())
        );
        assert_eq!(
            resolve_about_link_url("star", "0.18.0"),
            Ok(PROJECT_REPOSITORY_URL.to_string())
        );
        assert_eq!(
            resolve_about_link_url("releases", "0.18.0"),
            Ok("https://github.com/CYMR-1/Desktop_Pet/releases".to_string())
        );
        assert_eq!(
            resolve_about_link_url("changelog", "0.17.1"),
            Ok("https://github.com/CYMR-1/Desktop_Pet/releases/tag/v0.17.1".to_string())
        );
        assert_eq!(
            resolve_about_link_url("changelog", "v0.18.0"),
            Ok("https://github.com/CYMR-1/Desktop_Pet/releases/tag/v0.18.0".to_string())
        );
        assert_eq!(
            resolve_about_link_url("changelog", ""),
            Ok(PROJECT_RELEASES_URL.to_string())
        );
        assert_eq!(
            resolve_about_link_url("changelog", "invalid"),
            Ok(PROJECT_RELEASES_URL.to_string())
        );
        assert_eq!(
            resolve_about_link_url("guide", "0.18.0"),
            Ok("https://github.com/CYMR-1/Desktop_Pet#readme".to_string())
        );
        assert_eq!(
            resolve_about_link_url("issues", "0.18.0"),
            Ok("https://github.com/CYMR-1/Desktop_Pet/issues".to_string())
        );

        for target in ["homepage", "repository", "star", "releases", "changelog", "guide", "issues"] {
            let resolved = resolve_about_link_url(target, "0.18.0").expect("白名单目标应成功解析");
            assert!(resolved.starts_with(PROJECT_REPOSITORY_URL));
        }

        assert!(resolve_about_link_url("", "0.18.0").is_err());
        assert!(resolve_about_link_url("unknown", "0.18.0").is_err());
        assert!(resolve_about_link_url("https://evil.example.com", "0.18.0").is_err());
        assert!(resolve_about_link_url("releases ", "0.18.0").is_err());
    }

    #[test]
    fn is_newer_version_compares_semver_and_prereleases_accurately() {
        assert!(is_newer_version("0.18.0", "0.18.1"));
        assert!(is_newer_version("0.18.0", "v0.19.0"));
        assert!(is_newer_version("v0.18.0", "V1.0.0"));
        assert!(is_newer_version("0.18.0", "0.18.1+build.42"));

        // 同版本号下正式版高于预发布版
        assert!(is_newer_version("0.18.0-beta.1", "v0.18.0"));
        assert!(!is_newer_version("0.18.0", "v0.18.0-beta.1"));

        // 预发布标识按 SemVer 2.0.0 规则比较
        assert!(is_newer_version("0.18.0-alpha.1", "0.18.0-alpha.2"));
        assert!(is_newer_version("0.18.0-alpha.2", "0.18.0-alpha.10"));
        assert!(is_newer_version("0.18.0-alpha.1", "0.18.0-alpha.beta"));
        assert!(is_newer_version("0.18.0-alpha", "0.18.0-alpha.1"));
        assert!(is_newer_version("0.18.0-beta.1", "0.18.0-rc.1"));
        assert!(!is_newer_version("0.18.0-rc.1", "0.18.0-beta.9"));

        // 相等或更旧版本返回 false
        assert!(!is_newer_version("0.18.0", "0.18.0"));
        assert!(!is_newer_version("v0.18.0", "V0.18.0"));
        assert!(!is_newer_version("0.18.0+1", "0.18.0+2"));
        assert!(!is_newer_version("0.18.1", "v0.18.0"));
        assert!(!is_newer_version("1.0.0", "0.99.99"));

        // 非法或残缺输入一律返回 false
        assert!(!is_newer_version("", "0.19.0"));
        assert!(!is_newer_version("0.18.0", ""));
        assert!(!is_newer_version("0.18", "0.19.0"));
        assert!(!is_newer_version("0.18.0", "0.19"));
        assert!(!is_newer_version("0.18.0", "01.0.0"));
        assert!(!is_newer_version("0.18.0", "0.19.0-"));
        assert!(!is_newer_version("0.18.0", "0.19.0+"));
        assert!(!is_newer_version("0.18.0", "vv0.19.0"));
        assert!(!is_newer_version("0.18.0", "nightly-2026"));
    }

    #[test]
    fn sanitize_release_url_accepts_only_repo_https_prefix() {
        assert_eq!(
            sanitize_release_url(Some("https://github.com/CYMR-1/Desktop_Pet/releases/tag/v0.19.0")),
            "https://github.com/CYMR-1/Desktop_Pet/releases/tag/v0.19.0"
        );
        assert_eq!(
            sanitize_release_url(Some("  https://github.com/CYMR-1/Desktop_Pet/releases/latest  ")),
            "https://github.com/CYMR-1/Desktop_Pet/releases/latest"
        );

        assert_eq!(sanitize_release_url(None), PROJECT_RELEASES_URL);
        assert_eq!(sanitize_release_url(Some("")), PROJECT_RELEASES_URL);
        assert_eq!(
            sanitize_release_url(Some("http://github.com/CYMR-1/Desktop_Pet/releases")),
            PROJECT_RELEASES_URL
        );
        assert_eq!(
            sanitize_release_url(Some("https://github.com/CYMR-1/Desktop_Pet.evil.com/releases")),
            PROJECT_RELEASES_URL
        );
        assert_eq!(
            sanitize_release_url(Some("https://evil.example.com/releases")),
            PROJECT_RELEASES_URL
        );
        assert_eq!(
            sanitize_release_url(Some("javascript:alert(1)")),
            PROJECT_RELEASES_URL
        );
    }

    #[test]
    fn parse_latest_release_payload_extracts_and_sanitizes_fields() {
        let json = br#"{
            "tag_name": "v0.19.0",
            "name": "Desktop Pet v0.19.0",
            "html_url": "https://evil.example.com/phish",
            "published_at": "2026-12-13T10:00:00Z",
            "assets": [
                {
                    "name": "DesktopPet-0.19.0-win-x64.zip",
                    "browser_download_url": "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet-0.19.0-win-x64.zip",
                    "size": 25000000
                },
                {
                    "name": "DesktopPet_0.19.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet_0.19.0_x64-setup.exe",
                    "size": 33554432
                }
            ]
        }"#;
        let parsed = parse_latest_release_payload("0.18.0", json).expect("应成功解析发布响应");
        assert_eq!(parsed.current_version, "0.18.0");
        assert_eq!(parsed.latest_version, "0.19.0");
        assert!(parsed.has_update);
        assert_eq!(parsed.release_url, PROJECT_RELEASES_URL);
        assert_eq!(parsed.release_name.as_deref(), Some("Desktop Pet v0.19.0"));
        assert_eq!(parsed.published_at.as_deref(), Some("2026-12-13T10:00:00Z"));
        assert_eq!(
            parsed.asset_name.as_deref(),
            Some("DesktopPet_0.19.0_x64-setup.exe")
        );
        assert_eq!(
            parsed.download_url.as_deref(),
            Some("https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet_0.19.0_x64-setup.exe")
        );
        assert_eq!(parsed.asset_size, Some(33554432));
        assert_eq!(parsed.downloaded_path, None);
    }

    #[test]
    fn asset_filename_url_and_redirect_validation_enforce_allowlist() {
        assert_eq!(
            sanitize_asset_filename(" DesktopPet_0.19.0_x64-setup.exe "),
            Some("DesktopPet_0.19.0_x64-setup.exe".to_string())
        );
        assert_eq!(
            sanitize_asset_filename("DesktopPet-0.19.0-win-x64.zip"),
            Some("DesktopPet-0.19.0-win-x64.zip".to_string())
        );
        assert_eq!(sanitize_asset_filename(""), None);
        assert_eq!(sanitize_asset_filename("../evil.exe"), None);
        assert_eq!(sanitize_asset_filename("dir/file.exe"), None);
        assert_eq!(sanitize_asset_filename("installer.msi"), None);
        assert_eq!(sanitize_asset_filename("bad name.exe"), None);

        assert_eq!(
            sanitize_asset_download_url(
                "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet_0.19.0_x64-setup.exe"
            ),
            Some(
                "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet_0.19.0_x64-setup.exe"
                    .to_string()
            )
        );
        assert_eq!(
            sanitize_asset_download_url(
                "http://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/a.exe"
            ),
            None
        );
        assert_eq!(
            sanitize_asset_download_url(
                "https://evil.example.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/a.exe"
            ),
            None
        );
        assert_eq!(
            sanitize_asset_download_url("https://github.com/other/repo/releases/download/v1/a.exe"),
            None
        );

        let allowed_redirects = [
            "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/a.exe",
            "https://objects.githubusercontent.com/github-production-release-asset/12345",
            "https://release-assets.githubusercontent.com/asset.exe",
        ];
        for raw in allowed_redirects {
            let parsed = reqwest::Url::parse(raw).expect("应能解析合法 URL");
            assert!(is_allowed_download_redirect_url(&parsed), "应允许 {raw}");
        }

        let blocked_redirects = [
            "http://objects.githubusercontent.com/asset.exe",
            "https://evil.example.com/asset.exe",
            "https://githubusercontent.com.evil.com/asset.exe",
            "https://user:pass@github.com/asset.exe",
        ];
        for raw in blocked_redirects {
            let parsed = reqwest::Url::parse(raw).expect("应能解析 URL");
            assert!(!is_allowed_download_redirect_url(&parsed), "应拒绝 {raw}");
        }
    }

    #[test]
    fn select_preferred_update_asset_prioritizes_nsis_setup_and_filters_invalid() {
        let assets = vec![
            GitHubReleaseAssetPayload {
                name: Some("DesktopPet_0.19.0_x64-setup.exe".to_string()),
                browser_download_url: Some("https://evil.example.com/phish.exe".to_string()),
                size: Some(1024),
            },
            GitHubReleaseAssetPayload {
                name: Some("DesktopPet-0.19.0-win-x64.zip".to_string()),
                browser_download_url: Some(
                    "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet-0.19.0-win-x64.zip"
                        .to_string(),
                ),
                size: Some(2048),
            },
            GitHubReleaseAssetPayload {
                name: Some("DesktopPet_0.19.0_x64-setup.exe".to_string()),
                browser_download_url: Some(
                    "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet_0.19.0_x64-setup.exe"
                        .to_string(),
                ),
                size: Some(MAX_UPDATE_DOWNLOAD_BYTES + 1),
            },
            GitHubReleaseAssetPayload {
                name: Some("DesktopPet.exe".to_string()),
                browser_download_url: Some(
                    "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.19.0/DesktopPet.exe"
                        .to_string(),
                ),
                size: Some(4096),
            },
        ];

        let selected = select_preferred_update_asset(&assets).expect("应选出有效产物");
        assert_eq!(selected.1, "DesktopPet.exe");
        assert_eq!(selected.2, Some(4096));
    }

    #[test]
    fn find_existing_downloaded_asset_checks_existence_and_expected_size() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间异常")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("dp-update-test-{unique}"));
        fs::create_dir_all(&temp_dir).expect("创建临时更新目录失败");

        let file_name = "DesktopPet_0.19.0_x64-setup.exe";
        let file_path = temp_dir.join(file_name);
        fs::write(&file_path, b"123456").expect("写入测试文件失败");

        assert_eq!(
            find_existing_downloaded_asset(&temp_dir, file_name, Some(6)),
            Some(file_path.clone())
        );
        assert_eq!(
            find_existing_downloaded_asset(&temp_dir, file_name, None),
            Some(file_path.clone())
        );
        assert_eq!(find_existing_downloaded_asset(&temp_dir, file_name, Some(10)), None);
        assert_eq!(find_existing_downloaded_asset(&temp_dir, "../escape.exe", None), None);

        fs::write(&file_path, b"").expect("清空测试文件失败");
        assert_eq!(find_existing_downloaded_asset(&temp_dir, file_name, None), None);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    fn sample_check_result(has_update: bool) -> AppUpdateCheckResult {
        AppUpdateCheckResult {
            current_version: "0.19.1".to_string(),
            latest_version: if has_update {
                "0.20.0".to_string()
            } else {
                "0.19.1".to_string()
            },
            has_update,
            release_url: PROJECT_RELEASES_URL.to_string(),
            published_at: Some("2026-12-14T10:00:00Z".to_string()),
            release_name: Some("Desktop Pet v0.20.0".to_string()),
            download_url: if has_update {
                Some("https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.20.0/DesktopPet_0.20.0_x64-setup.exe".to_string())
            } else {
                None
            },
            asset_name: if has_update {
                Some("DesktopPet_0.20.0_x64-setup.exe".to_string())
            } else {
                None
            },
            asset_size: if has_update { Some(1024) } else { None },
            downloaded_path: None,
        }
    }

    #[test]
    fn app_update_state_snapshot_serializes_camel_case_contract() {
        let snap = AppUpdateStateSnapshot {
            checking: true,
            check_result: Some(sample_check_result(true)),
            check_error: None,
            downloading: true,
            download_progress: Some(AppUpdateDownloadProgress {
                version: "0.20.0".to_string(),
                asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
                downloaded_bytes: 512,
                total_bytes: Some(1024),
                status: "downloading",
                file_path: None,
                error: None,
            }),
            downloaded_path: None,
            downloaded_asset_name: None,
            download_error: None,
            trigger: Some(DownloadTrigger::Background),
        };

        let json = serde_json::to_value(&snap).expect("快照序列化失败");
        assert_eq!(json["checking"], true);
        assert!(json["checkResult"].is_object());
        assert!(json["checkError"].is_null());
        assert_eq!(json["downloading"], true);
        assert_eq!(json["downloadProgress"]["downloadedBytes"], 512);
        assert!(json["downloadedPath"].is_null());
        assert!(json["downloadedAssetName"].is_null());
        assert!(json["downloadError"].is_null());
        assert_eq!(json["trigger"], "background");

        let manual_json =
            serde_json::to_value(DownloadTrigger::Manual).expect("触发类型序列化失败");
        assert_eq!(manual_json, "manual");
    }

    #[test]
    fn background_check_transitions_handle_hit_miss_and_error() {
        let state = AppUpdateState::default();

        // 1. 后台静默检查失败：不得污染 check_error 或 check_result
        let checking = state.begin_check(true);
        assert!(checking.checking);
        assert_eq!(checking.check_error, None);

        let after_err = state.finish_check_error("检查更新网络请求失败", true);
        assert!(!after_err.checking);
        assert_eq!(after_err.check_error, None);
        assert_eq!(after_err.check_result, None);

        // 2. 后台静默检查未发现更新：不得在干净界面上弹出横幅
        state.begin_check(true);
        let after_miss = state.finish_check_success(&sample_check_result(false), true);
        assert!(!after_miss.checking);
        assert_eq!(after_miss.check_error, None);
        assert_eq!(after_miss.check_result, None);

        // 3. 后台静默检查命中新版本：写入 check_result，供界面渲染与自动下载使用
        state.begin_check(true);
        let hit = sample_check_result(true);
        let after_hit = state.finish_check_success(&hit, true);
        assert!(!after_hit.checking);
        assert_eq!(after_hit.check_error, None);
        assert_eq!(after_hit.check_result, Some(hit));
    }

    #[test]
    fn background_download_lifecycle_progress_complete_cancel_and_error() {
        let state = AppUpdateState::default();
        let hit = sample_check_result(true);
        state.finish_check_success(&hit, true);

        let start_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 0,
            total_bytes: Some(1024),
            status: "downloading",
            file_path: None,
            error: None,
        };
        let started = state.begin_download(start_progress, DownloadTrigger::Background);
        assert!(started.downloading);
        assert_eq!(started.trigger, Some(DownloadTrigger::Background));
        assert_eq!(started.download_error, None);

        let mid_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 512,
            total_bytes: Some(1024),
            status: "downloading",
            file_path: None,
            error: None,
        };
        state.update_download_progress(mid_progress.clone());
        let mid_snap = state.refresh_snapshot(None);
        assert_eq!(mid_snap.download_progress, Some(mid_progress));

        // 完成态
        let done_path = r"C:\Users\demo\AppData\Roaming\com.cymr.desktop-pet\updates\DesktopPet_0.20.0_x64-setup.exe";
        let done_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 1024,
            total_bytes: Some(1024),
            status: "completed",
            file_path: Some(done_path.to_string()),
            error: None,
        };
        let completed = state.finish_download_success(
            done_progress.clone(),
            done_path,
            "DesktopPet_0.20.0_x64-setup.exe",
            DownloadTrigger::Background,
        );
        assert!(!completed.downloading);
        assert_eq!(completed.downloaded_path.as_deref(), Some(done_path));
        assert_eq!(
            completed.downloaded_asset_name.as_deref(),
            Some("DesktopPet_0.20.0_x64-setup.exe")
        );
        assert_eq!(completed.trigger, Some(DownloadTrigger::Background));
        assert_eq!(
            completed
                .check_result
                .as_ref()
                .and_then(|cr| cr.downloaded_path.as_deref()),
            Some(done_path)
        );

        // 后台取消或后台错误：保留 check_result（has_update = true），清空进度与错误
        state.begin_download(done_progress.clone(), DownloadTrigger::Background);
        let cancelled = state.finish_download_failure(DownloadTrigger::Background, None, None);
        assert!(!cancelled.downloading);
        assert_eq!(cancelled.download_progress, None);
        assert_eq!(cancelled.download_error, None);
        assert_eq!(cancelled.trigger, None);
        assert!(cancelled.check_result.as_ref().is_some_and(|cr| cr.has_update));

        state.begin_download(done_progress.clone(), DownloadTrigger::Background);
        let bg_err =
            state.finish_download_failure(DownloadTrigger::Background, Some("网络超时"), None);
        assert!(!bg_err.downloading);
        assert_eq!(bg_err.download_progress, None);
        assert_eq!(bg_err.download_error, None);
        assert_eq!(bg_err.trigger, None);
        assert!(bg_err.check_result.as_ref().is_some_and(|cr| cr.has_update));

        // 对比手动下载失败：保留 download_error 与错误进度供前端提示重试
        state.begin_download(done_progress, DownloadTrigger::Manual);
        let err_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 256,
            total_bytes: Some(1024),
            status: "error",
            file_path: None,
            error: Some("连接被重置".to_string()),
        };
        let manual_err = state.finish_download_failure(
            DownloadTrigger::Manual,
            Some("连接被重置"),
            Some(err_progress.clone()),
        );
        assert!(!manual_err.downloading);
        assert_eq!(manual_err.download_error.as_deref(), Some("连接被重置"));
        assert_eq!(manual_err.download_progress, Some(err_progress));
        assert_eq!(manual_err.trigger, Some(DownloadTrigger::Manual));
    }

    #[test]
    fn manual_check_while_background_download_in_flight_preserves_progress() {
        let state = AppUpdateState::default();
        let initial_hit = sample_check_result(true);
        state.finish_check_success(&initial_hit, true);

        let mid_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 640,
            total_bytes: Some(1024),
            status: "downloading",
            file_path: None,
            error: None,
        };
        state.begin_download(mid_progress.clone(), DownloadTrigger::Background);

        let while_checking = state.begin_check(false);
        assert!(while_checking.checking);
        assert!(while_checking.downloading);
        assert_eq!(while_checking.download_progress, Some(mid_progress.clone()));

        let after_manual_check = state.finish_check_success(&initial_hit, false);
        assert!(!after_manual_check.checking);
        assert!(after_manual_check.downloading);
        assert_eq!(
            after_manual_check.download_progress,
            Some(mid_progress.clone())
        );
        assert_eq!(
            after_manual_check.trigger,
            Some(DownloadTrigger::Background)
        );
        assert_eq!(after_manual_check.download_error, None);

        // 若下载期间手动检查自身失败，同样不得抹掉正在进行中的后台下载进度
        state.begin_check(false);
        let after_manual_err = state.finish_check_error("GitHub 接口限流", false);
        assert!(!after_manual_err.checking);
        assert_eq!(
            after_manual_err.check_error.as_deref(),
            Some("GitHub 接口限流")
        );
        assert!(after_manual_err.downloading);
        assert_eq!(after_manual_err.download_progress, Some(mid_progress));
        assert_eq!(after_manual_err.trigger, Some(DownloadTrigger::Background));
    }

    #[test]
    fn refresh_snapshot_cleans_stale_file_and_rediscovers_existing_asset() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间异常")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("dp-update-state-test-{unique}"));
        fs::create_dir_all(&temp_dir).expect("创建临时测试目录失败");

        let asset_name = "DesktopPet_0.20.0_x64-setup.exe";
        let asset_path = temp_dir.join(asset_name);
        fs::write(&asset_path, b"123456").expect("写入测试安装包失败");
        let asset_path_str = asset_path.to_string_lossy().into_owned();

        let state = AppUpdateState::default();
        let mut hit = sample_check_result(true);
        hit.asset_size = Some(6);
        state.finish_check_success(&hit, true);

        let completed_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: asset_name.to_string(),
            downloaded_bytes: 6,
            total_bytes: Some(6),
            status: "completed",
            file_path: Some(asset_path_str.clone()),
            error: None,
        };
        state.finish_download_success(
            completed_progress,
            &asset_path_str,
            asset_name,
            DownloadTrigger::Background,
        );

        // 文件存在时保留已下载状态
        let valid_snap = state.refresh_snapshot(Some(&temp_dir));
        assert_eq!(
            valid_snap.downloaded_path.as_deref(),
            Some(asset_path_str.as_str())
        );
        assert_eq!(
            valid_snap.downloaded_asset_name.as_deref(),
            Some(asset_name)
        );

        // 模拟用户手动删除更新目录下的安装包：刷新时自动清理失效路径
        fs::remove_file(&asset_path).expect("删除测试安装包失败");
        let stale_cleared = state.refresh_snapshot(Some(&temp_dir));
        assert_eq!(stale_cleared.downloaded_path, None);
        assert_eq!(stale_cleared.downloaded_asset_name, None);
        assert_eq!(stale_cleared.download_progress, None);
        assert_eq!(stale_cleared.trigger, None);
        assert_eq!(
            stale_cleared
                .check_result
                .as_ref()
                .and_then(|cr| cr.downloaded_path.as_ref()),
            None
        );

        // 重新放回匹配大小的文件：刷新时自动重新识别就绪状态
        fs::write(&asset_path, b"123456").expect("重新写入测试安装包失败");
        let rediscovered = state.refresh_snapshot(Some(&temp_dir));
        assert_eq!(
            rediscovered.downloaded_path.as_deref(),
            Some(asset_path_str.as_str())
        );
        assert_eq!(
            rediscovered.downloaded_asset_name.as_deref(),
            Some(asset_name)
        );
        assert_eq!(
            rediscovered
                .check_result
                .as_ref()
                .and_then(|cr| cr.downloaded_path.as_deref()),
            Some(asset_path_str.as_str())
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn cancel_background_download_isolates_manual_downloads_and_guards_reset() {
        let cancel_bg = AtomicBool::new(true);
        let app_exiting = AtomicBool::new(false);

        // 关闭自动下载仅中止后台下载，手动下载必须完全不受影响
        assert_eq!(
            check_download_abort(DownloadTrigger::Background, &cancel_bg, &app_exiting),
            Some(DownloadAbortReason::BackgroundCancelled)
        );
        assert_eq!(
            check_download_abort(DownloadTrigger::Manual, &cancel_bg, &app_exiting),
            None
        );

        // 应用退出时无论前后台下载均中止
        app_exiting.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            check_download_abort(DownloadTrigger::Manual, &cancel_bg, &app_exiting),
            Some(DownloadAbortReason::AppExiting)
        );

        // 验证 RAII 并发锁守卫可防重入并在作用域结束时自动复位
        let lock_flag = AtomicBool::new(false);
        {
            let guard = AtomicFlagGuard::try_acquire(&lock_flag).expect("首次获取锁应成功");
            assert!(lock_flag.load(std::sync::atomic::Ordering::Acquire));
            assert!(AtomicFlagGuard::try_acquire(&lock_flag).is_none());
            drop(guard);
        }
        assert!(!lock_flag.load(std::sync::atomic::Ordering::Acquire));
        assert!(AtomicFlagGuard::try_acquire(&lock_flag).is_some());

        // 验证后台更新周期决策：命中已有检查结果直接下载、已有文件/飞行中跳过、空状态则先检查
        let mut snap = AppUpdateStateSnapshot::default();
        assert_eq!(
            plan_background_cycle(&snap, false, false, true, false, false),
            BackgroundCyclePlan::CheckThenMaybeDownload
        );
        assert_eq!(
            plan_background_cycle(&snap, true, false, true, false, false),
            BackgroundCyclePlan::Skip
        );
        assert_eq!(
            plan_background_cycle(&snap, false, true, true, false, false),
            BackgroundCyclePlan::Skip
        );
        assert_eq!(
            plan_background_cycle(&snap, false, false, false, false, false),
            BackgroundCyclePlan::Skip
        );

        snap.check_result = Some(sample_check_result(true));
        match plan_background_cycle(&snap, false, false, true, false, false) {
            BackgroundCyclePlan::DownloadExisting(req) => {
                assert_eq!(req.version, "0.20.0");
                assert_eq!(req.asset_name, "DesktopPet_0.20.0_x64-setup.exe");
            }
            other => panic!("已有有效更新信息时应直接进入后台下载，实际为: {other:?}"),
        }

        snap.downloaded_path = Some("C:\\updates\\DesktopPet_0.20.0_x64-setup.exe".to_string());
        assert_eq!(
            plan_background_cycle(&snap, false, false, true, false, false),
            BackgroundCyclePlan::Skip
        );
    }

    #[test]
    fn manual_check_error_after_download_complete_preserves_installer() {
        let state = AppUpdateState::default();
        let hit = sample_check_result(true);
        state.finish_check_success(&hit, true);

        let done_path = "C:\\updates\\DesktopPet_0.20.0_x64-setup.exe";
        let completed_progress = AppUpdateDownloadProgress {
            version: "0.20.0".to_string(),
            asset_name: "DesktopPet_0.20.0_x64-setup.exe".to_string(),
            downloaded_bytes: 1024,
            total_bytes: Some(1024),
            status: "completed",
            file_path: Some(done_path.to_string()),
            error: None,
        };
        state.finish_download_success(
            completed_progress,
            done_path,
            "DesktopPet_0.20.0_x64-setup.exe",
            DownloadTrigger::Background,
        );

        // 下载完成后再手动点击检查更新报错，仍应保留已下载好的安装包与检查结果
        state.begin_check(false);
        let after_err = state.finish_check_error("GitHub 接口请求受限", false);
        assert_eq!(after_err.check_error.as_deref(), Some("GitHub 接口请求受限"));
        assert!(after_err.check_result.is_some());
        assert_eq!(after_err.downloaded_path.as_deref(), Some(done_path));
        assert_eq!(
            after_err.downloaded_asset_name.as_deref(),
            Some("DesktopPet_0.20.0_x64-setup.exe")
        );
    }

    #[test]
    fn cleanup_stale_part_files_removes_only_part_files_and_keeps_installers() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间异常")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("dp-cleanup-part-test-{unique}"));
        let sub_dir = temp_dir.join("nested.part");
        fs::create_dir_all(&sub_dir).expect("创建临时测试目录失败");

        let stale_part = temp_dir.join("DesktopPet_0.19.0_x64-setup.exe.part");
        let stale_upper = temp_dir.join("old_archive.zip.PART");
        let finished_exe = temp_dir.join("DesktopPet_0.20.0_x64-setup.exe");
        let finished_zip = temp_dir.join("DesktopPet-0.20.0-win-x64.zip");

        fs::write(&stale_part, b"part1").expect("写入 .part 文件失败");
        fs::write(&stale_upper, b"part2").expect("写入 .PART 文件失败");
        fs::write(&finished_exe, b"exe").expect("写入 .exe 文件失败");
        fs::write(&finished_zip, b"zip").expect("写入 .zip 文件失败");

        cleanup_stale_part_files(&temp_dir);

        assert!(!stale_part.exists(), "应清理 .part 临时文件");
        assert!(!stale_upper.exists(), "应大小写不敏感清理 .PART 临时文件");
        assert!(sub_dir.exists(), "不应删除命名为 *.part 的子目录");
        assert!(finished_exe.exists(), "不得误删已下载的 .exe 安装包");
        assert!(finished_zip.exists(), "不得误删已下载的 .zip 便携包");

        let _ = fs::remove_dir_all(&temp_dir);
    }
}

use std::cmp::Ordering;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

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

static UPDATE_DOWNLOAD_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct DownloadInFlightGuard;

impl DownloadInFlightGuard {
    fn acquire() -> Result<Self, String> {
        UPDATE_DOWNLOAD_IN_FLIGHT
            .compare_exchange(false, true, AtomicOrdering::AcqRel, AtomicOrdering::Acquire)
            .map(|_| Self)
            .map_err(|_| "已有更新正在下载中，请稍候".to_string())
    }
}

impl Drop for DownloadInFlightGuard {
    fn drop(&mut self) {
        UPDATE_DOWNLOAD_IN_FLIGHT.store(false, AtomicOrdering::Release);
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
#[derive(Debug, Clone, Serialize)]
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
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadRequest {
    pub version: String,
    pub download_url: String,
    pub asset_name: String,
    #[serde(default)]
    pub expected_size: Option<u64>,
}

/// 更新安装包下载实时进度事件载荷
#[derive(Debug, Clone, Serialize)]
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
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadResult {
    pub version: String,
    pub asset_name: String,
    pub file_path: String,
    pub size_bytes: u64,
    pub already_existed: bool,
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

/// 检查 GitHub Releases 最新正式版本（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) async fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<AppUpdateCheckResult, String> {
    crate::ensure_window_label(&window, &["settings"])?;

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
            (result.asset_name.as_deref(), resolve_updates_dir(&app))
        {
            result.downloaded_path =
                find_existing_downloaded_asset(&updates_dir, asset_name, result.asset_size)
                    .map(|path| path.to_string_lossy().into_owned());
        }
    }
    Ok(result)
}

fn emit_download_progress(app: &AppHandle, progress: AppUpdateDownloadProgress) {
    let _ = app.emit_to("settings", UPDATE_DOWNLOAD_PROGRESS_EVENT, progress);
}

/// 下载指定版本更新安装包至本地更新目录（仅允许 `settings` 窗口调用）
#[tauri::command]
pub(crate) async fn download_app_update(
    request: AppUpdateDownloadRequest,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<AppUpdateDownloadResult, String> {
    crate::ensure_window_label(&window, &["settings"])?;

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

    let _guard = DownloadInFlightGuard::acquire()?;
    let updates_dir = resolve_updates_dir(&app)?;
    fs::create_dir_all(&updates_dir).map_err(|err| format!("创建本地更新目录失败: {err}"))?;

    if let Some(existing_path) =
        find_existing_downloaded_asset(&updates_dir, &asset_name, request.expected_size)
    {
        let size_bytes = fs::metadata(&existing_path).map(|m| m.len()).unwrap_or(0);
        let file_path = existing_path.to_string_lossy().into_owned();
        emit_download_progress(
            &app,
            AppUpdateDownloadProgress {
                version: clean_version.clone(),
                asset_name: asset_name.clone(),
                downloaded_bytes: size_bytes,
                total_bytes: Some(size_bytes),
                status: "completed",
                file_path: Some(file_path.clone()),
                error: None,
            },
        );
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
    let _ = fs::remove_file(&part_path);

    let fail_with = |err_msg: String, total_bytes: Option<u64>, downloaded_bytes: u64| {
        let _ = fs::remove_file(&part_path);
        emit_download_progress(
            &app,
            AppUpdateDownloadProgress {
                version: clean_version.clone(),
                asset_name: asset_name.clone(),
                downloaded_bytes,
                total_bytes,
                status: "error",
                file_path: None,
                error: Some(err_msg.clone()),
            },
        );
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

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .redirect(redirect_policy)
        .user_agent(format!("DesktopPet/{current_version}"))
        .build()
        .map_err(|err| fail_with(format!("初始化下载客户端失败: {err}"), request.expected_size, 0))?;

    let mut response = client
        .get(&download_url)
        .send()
        .await
        .map_err(|err| {
            fail_with(
                format!("下载安装包网络请求失败: {}", err.without_url()),
                request.expected_size,
                0,
            )
        })?;

    let status = response.status();
    if !status.is_success() {
        return Err(fail_with(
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
                format!(
                    "安装包体积超出 {} MB 上限，已中止下载",
                    MAX_UPDATE_DOWNLOAD_BYTES / (1024 * 1024)
                ),
                Some(total),
                0,
            ));
        }
    }

    let mut file = fs::File::create(&part_path)
        .map_err(|err| fail_with(format!("创建临时安装包文件失败: {err}"), total_bytes, 0))?;

    emit_download_progress(
        &app,
        AppUpdateDownloadProgress {
            version: clean_version.clone(),
            asset_name: asset_name.clone(),
            downloaded_bytes: 0,
            total_bytes,
            status: "downloading",
            file_path: None,
            error: None,
        },
    );

    let mut downloaded_bytes: u64 = 0;
    let mut last_emit = Instant::now();

    loop {
        let chunk_opt = match response.chunk().await {
            Ok(chunk) => chunk,
            Err(err) => {
                drop(file);
                return Err(fail_with(
                    format!("读取安装包数据流失败: {}", err.without_url()),
                    total_bytes,
                    downloaded_bytes,
                ));
            }
        };
        let Some(chunk) = chunk_opt else {
            break;
        };

        let next_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);
        if next_bytes > MAX_UPDATE_DOWNLOAD_BYTES {
            drop(file);
            return Err(fail_with(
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
                format!("写入安装包文件失败: {err}"),
                total_bytes,
                downloaded_bytes,
            ));
        }
        downloaded_bytes = next_bytes;

        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            emit_download_progress(
                &app,
                AppUpdateDownloadProgress {
                    version: clean_version.clone(),
                    asset_name: asset_name.clone(),
                    downloaded_bytes,
                    total_bytes,
                    status: "downloading",
                    file_path: None,
                    error: None,
                },
            );
        }
    }

    if let Err(err) = file.flush() {
        drop(file);
        return Err(fail_with(
            format!("刷新安装包文件失败: {err}"),
            total_bytes,
            downloaded_bytes,
        ));
    }
    drop(file);

    if downloaded_bytes == 0 {
        return Err(fail_with(
            "下载的安装包文件为空，已取消保存".to_string(),
            total_bytes,
            0,
        ));
    }
    if let Some(expected) = content_length.filter(|&s| s > 0) {
        if downloaded_bytes != expected {
            return Err(fail_with(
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
    fs::rename(&part_path, &target_path).map_err(|err| {
        fail_with(
            format!("保存安装包文件失败: {err}"),
            total_bytes,
            downloaded_bytes,
        )
    })?;

    let file_path = target_path.to_string_lossy().into_owned();
    emit_download_progress(
        &app,
        AppUpdateDownloadProgress {
            version: clean_version.clone(),
            asset_name: asset_name.clone(),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            status: "completed",
            file_path: Some(file_path.clone()),
            error: None,
        },
    );

    Ok(AppUpdateDownloadResult {
        version: clean_version,
        asset_name,
        file_path,
        size_bytes: downloaded_bytes,
        already_existed: false,
    })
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
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        find_existing_downloaded_asset, is_allowed_download_redirect_url, is_newer_version,
        parse_latest_release_payload, resolve_about_link_url, sanitize_asset_download_url,
        sanitize_asset_filename, sanitize_release_url, select_preferred_update_asset,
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
}

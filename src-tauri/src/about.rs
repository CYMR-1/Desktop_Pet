use std::cmp::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewWindow};

const GITHUB_LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/CYMR-1/Desktop_Pet/releases/latest";
const MAX_RELEASE_RESPONSE_BYTES: usize = 256 * 1024;

const PROJECT_RELEASES_URL: &str = "https://github.com/CYMR-1/Desktop_Pet/releases";
const PROJECT_GUIDE_URL: &str = "https://github.com/CYMR-1/Desktop_Pet#readme";
const PROJECT_ISSUES_URL: &str = "https://github.com/CYMR-1/Desktop_Pet/issues";
const ALLOWED_RELEASE_URL_PREFIX: &str = "https://github.com/CYMR-1/Desktop_Pet/";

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
}

#[derive(Debug, Deserialize)]
struct GitHubLatestReleasePayload {
    tag_name: Option<String>,
    name: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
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

    Ok(AppUpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        release_url,
        published_at,
        release_name,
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

    parse_latest_release_payload(&current_version, &buf)
}

#[cfg(test)]
mod tests {
    use super::{
        is_newer_version, parse_latest_release_payload, resolve_about_link_url,
        sanitize_release_url, PROJECT_RELEASES_URL,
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
            "published_at": "2026-12-13T10:00:00Z"
        }"#;
        let parsed = parse_latest_release_payload("0.18.0", json).expect("应成功解析发布响应");
        assert_eq!(parsed.current_version, "0.18.0");
        assert_eq!(parsed.latest_version, "0.19.0");
        assert!(parsed.has_update);
        assert_eq!(parsed.release_url, PROJECT_RELEASES_URL);
        assert_eq!(parsed.release_name.as_deref(), Some("Desktop Pet v0.19.0"));
        assert_eq!(parsed.published_at.as_deref(), Some("2026-12-13T10:00:00Z"));
    }
}

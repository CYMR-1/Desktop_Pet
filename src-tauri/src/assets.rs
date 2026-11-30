use std::fs;
use std::path::{Component, Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

/// 将 URI 路径中的百分号编码（UTF-8）安全解码
pub fn decode_uri_path(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_value(bytes[index + 1])?;
            let lo = hex_value(bytes[index + 2])?;
            decoded.push((hi << 4) | lo);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }

    String::from_utf8(decoded).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// 校验并净化请求路径为安全的相对路径，严格拒绝目录穿越与特殊字符
pub fn sanitize_relative_asset_path(decoded: &str) -> Option<PathBuf> {
    if decoded.contains('\0') || decoded.contains('\\') || decoded.contains(':') {
        return None;
    }

    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let mut clean = PathBuf::new();
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return None;
        }
        let path_seg = Path::new(segment);
        let mut components = path_seg.components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(part)), None) => clean.push(part),
            _ => return None,
        }
    }

    if clean.as_os_str().is_empty() {
        None
    } else {
        Some(clean)
    }
}

/// 根据文件扩展名推断 MIME 类型
pub fn mime_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    match ext.as_deref() {
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("webm") => "video/webm",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// 在指定根目录内解析相对文件路径，借助规范化路径严格阻断 Windows junction / symlink 越界
pub fn resolve_confined_file(root: &Path, relative_path: &Path) -> Option<PathBuf> {
    let canonical_root = fs::canonicalize(root).ok()?;
    let candidate = root.join(relative_path);
    let canonical_file = fs::canonicalize(candidate).ok()?;
    if canonical_file.starts_with(&canonical_root) && canonical_file.is_file() {
        Some(canonical_file)
    } else {
        None
    }
}

/// 解析外置资源文件实际磁盘路径（发布态读取 `<exe_dir>/resources/`，开发态回退 `src/assets/`）
pub fn resolve_external_file(app: &AppHandle, relative_path: &Path) -> Option<PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled_root = resource_dir.join("resources");
        if let Some(resolved) = resolve_confined_file(&bundled_root, relative_path) {
            return Some(resolved);
        }
    }

    if cfg!(debug_assertions) {
        let dev_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("src")
            .join("assets");
        if let Some(resolved) = resolve_confined_file(&dev_root, relative_path) {
            return Some(resolved);
        }
    }

    None
}

fn build_text_response(status: StatusCode, body: &'static str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(body.as_bytes().to_vec())
        .unwrap_or_default()
}

/// 处理 `petasset` 自定义协议请求，从外置资源目录读取图片等静态资源
pub fn handle_petasset_protocol(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let raw_path = request.uri().path();
    let Some(decoded) = decode_uri_path(raw_path) else {
        return build_text_response(StatusCode::BAD_REQUEST, "无效的资源路径编码");
    };

    let Some(relative_path) = sanitize_relative_asset_path(&decoded) else {
        return build_text_response(StatusCode::BAD_REQUEST, "非法的资源路径");
    };

    let Some(file_path) = resolve_external_file(app, &relative_path) else {
        return build_text_response(StatusCode::NOT_FOUND, "资源文件不存在");
    };

    let Ok(bytes) = fs::read(&file_path) else {
        return build_text_response(StatusCode::INTERNAL_SERVER_ERROR, "读取资源文件失败");
    };

    let mime = mime_type_for_path(&file_path);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        // 允许前端以 CORS 方式读取像素（跨域 canvas 计算 alpha 命中遮罩），否则画布会被污染
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        decode_uri_path, mime_type_for_path, resolve_confined_file, sanitize_relative_asset_path,
    };

    #[test]
    fn decode_uri_path_handles_encoded_and_invalid_sequences() {
        assert_eq!(
            decode_uri_path("/pets/hutao/idle.png").as_deref(),
            Some("/pets/hutao/idle.png")
        );
        assert_eq!(
            decode_uri_path("/pets/%E8%83%A1%E6%A1%83/walk%201.gif").as_deref(),
            Some("/pets/胡桃/walk 1.gif")
        );
        assert_eq!(decode_uri_path("/pets/%2"), None);
        assert_eq!(decode_uri_path("/pets/%ZZ"), None);
    }

    #[test]
    fn sanitize_relative_asset_path_blocks_traversal_and_accepts_valid_paths() {
        let valid = sanitize_relative_asset_path("/pets/hutao/idle.png")
            .expect("合法相对路径应通过校验");
        assert_eq!(valid, Path::new("pets").join("hutao").join("idle.png"));

        assert_eq!(sanitize_relative_asset_path(""), None);
        assert_eq!(sanitize_relative_asset_path("/"), None);
        assert_eq!(sanitize_relative_asset_path("/pets/../secret.png"), None);
        assert_eq!(sanitize_relative_asset_path("/pets/./idle.png"), None);
        assert_eq!(sanitize_relative_asset_path("/pets//idle.png"), None);
        assert_eq!(sanitize_relative_asset_path("/pets\\hutao\\idle.png"), None);
        assert_eq!(sanitize_relative_asset_path("/C:/Windows/win.ini"), None);
        assert_eq!(sanitize_relative_asset_path("/pets/idle.png\0"), None);
    }

    #[test]
    fn mime_type_for_path_maps_common_extensions() {
        assert_eq!(mime_type_for_path(Path::new("idle.PNG")), "image/png");
        assert_eq!(mime_type_for_path(Path::new("walk.gif")), "image/gif");
        assert_eq!(mime_type_for_path(Path::new("a.webp")), "image/webp");
        assert_eq!(mime_type_for_path(Path::new("walk.webm")), "video/webm");
        assert_eq!(mime_type_for_path(Path::new("a.jpg")), "image/jpeg");
        assert_eq!(mime_type_for_path(Path::new("a.svg")), "image/svg+xml");
        assert_eq!(
            mime_type_for_path(Path::new("petCatalog.json")),
            "application/json; charset=utf-8"
        );
        assert_eq!(
            mime_type_for_path(Path::new("unknown.bin")),
            "application/octet-stream"
        );
    }

    #[test]
    fn resolve_confined_file_allows_in_root_and_blocks_escape() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "desktop-pet-assets-test-{}-{}",
                std::process::id(),
                stamp
            ));
        let root = temp_base.join("assets");
        let sub = root.join("pets").join("demo");
        fs::create_dir_all(&sub).expect("创建测试目录失败");

        let valid_file = sub.join("idle.png");
        fs::write(&valid_file, b"png").expect("写入测试文件失败");

        let outside_file = temp_base.join("secret.txt");
        fs::write(&outside_file, b"secret").expect("写入外部文件失败");

        let resolved = resolve_confined_file(&root, &Path::new("pets").join("demo").join("idle.png"));
        assert!(resolved.is_some());
        assert_eq!(
            resolve_confined_file(&root, &Path::new("..").join("secret.txt")),
            None
        );
        assert_eq!(
            resolve_confined_file(&root, &Path::new("pets").join("demo")),
            None
        );
        assert_eq!(
            resolve_confined_file(&root, &Path::new("pets").join("demo").join("missing.png")),
            None
        );

        let _ = fs::remove_dir_all(&temp_base);
    }
}

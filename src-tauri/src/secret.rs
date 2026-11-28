//! 本地敏感配置的静态加密与脱敏工具
//!
//! 设计约束：
//! 1. 大模型 API Key 落盘前用当前 Windows 用户凭据加密（DPAPI），避免 `%APPDATA%` 下的明文密钥被同机其他进程直接读取；
//! 2. 加密/解密失败一律**自动回退**：加密失败保留明文，解密失败返回空串，绝不因加密能力不可用而丢失或损坏用户配置；
//! 3. 兼容历史明文配置：不含 `dpapi:v1:` 前缀的值按明文原样返回，下一次保存时自动迁移为密文；
//! 4. 配置文件损坏需要保留备份时，先剥离其中的密钥字段，避免明文密钥在 `.corrupt` 副本中长期残留。

/// 密文前缀，用于区分历史明文配置与 DPAPI 密文
const DPAPI_PREFIX: &str = "dpapi:v1:";

/// 是否有密钥因无法解密而被丢弃（供配置加载方给出明确提示，避免"密钥静默消失"）
static SECRET_DECRYPT_FAILED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// 读取并复位「解密失败」标记
pub fn take_decrypt_failure_flag() -> bool {
    SECRET_DECRYPT_FAILED.swap(false, std::sync::atomic::Ordering::SeqCst)
}

/// 将明文密钥转换为可落盘文本；加密不可用时原样返回明文（保证可用性优先）
pub fn encrypt_secret(plain: &str) -> String {
    if plain.is_empty() {
        return String::new();
    }
    match platform_protect(plain.as_bytes()) {
        Some(cipher) => format!("{DPAPI_PREFIX}{}", crate::screen_capture::base64_encode(&cipher)),
        None => plain.to_string(),
    }
}

/// 将落盘文本还原为明文密钥；历史明文配置原样返回，密文解不开时返回空串（不猜、不降级成乱码）
pub fn decrypt_secret(stored: &str) -> String {
    let Some(encoded) = stored.strip_prefix(DPAPI_PREFIX) else {
        return stored.to_string();
    };
    let Some(cipher) = base64_decode(encoded) else {
        return String::new();
    };
    match platform_unprotect(&cipher) {
        Some(plain) => String::from_utf8(plain).unwrap_or_default(),
        None => String::new(),
    }
}

/// `AppSettings::llm.api_key` 的序列化钩子：落盘前加密
pub fn serialize_api_key<S>(value: &str, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    serializer.serialize_str(&encrypt_secret(value))
}

/// `AppSettings::llm.api_key` 的反序列化钩子：读取后解密
pub fn deserialize_api_key<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = <String as serde::Deserialize>::deserialize(deserializer)?;
    if raw.starts_with(DPAPI_PREFIX) {
        match decrypt_secret_checked(&raw) {
            Some(plain) => return Ok(plain),
            None => {
                // 密文来自其它 Windows 用户/其它机器时无法解开：记标记供加载方提示用户重填
                SECRET_DECRYPT_FAILED.store(true, std::sync::atomic::Ordering::SeqCst);
                return Ok(String::new());
            }
        }
    }
    // 历史明文配置原样返回，下次保存时自动迁移为密文
    Ok(raw)
}

/// 尝试解密；失败返回 `None`（仅用于区分"空密钥"与"解不开的密文"）
fn decrypt_secret_checked(stored: &str) -> Option<String> {
    let encoded = stored.strip_prefix(DPAPI_PREFIX)?;
    let cipher = base64_decode(encoded)?;
    let plain = platform_unprotect(&cipher)?;
    String::from_utf8(plain).ok()
}

/// 剥离配置文本中的密钥字段值，用于生成不含明文密钥的损坏备份
pub fn redact_secret_fields(raw: &str) -> String {
    const KEY: &str = "\"apiKey\"";
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0usize;

    while let Some(relative) = raw[cursor..].find(KEY) {
        let key_start = cursor + relative;
        out.push_str(&raw[cursor..key_start + KEY.len()]);
        cursor = key_start + KEY.len();

        // 跳过键与值之间的分隔符（冒号/空白）
        let mut probe = cursor;
        while probe < bytes.len()
            && matches!(bytes[probe], b' ' | b':' | b'\t' | b'\r' | b'\n')
        {
            probe += 1;
        }
        if probe >= bytes.len() || bytes[probe] != b'"' {
            continue;
        }
        // 保留键与值之间的原始分隔符（冒号与空白），只替换值本身
        out.push_str(&raw[cursor..probe]);

        // 定位字符串值的结束引号（跳过转义字符）
        let mut end = probe + 1;
        let mut escaped = false;
        while end < bytes.len() {
            match bytes[end] {
                b'\\' if !escaped => {
                    escaped = true;
                    end += 1;
                    continue;
                }
                b'"' if !escaped => break,
                _ => {}
            }
            escaped = false;
            end += 1;
        }
        if end >= bytes.len() {
            // 值未闭合（写盘中断产生的截断 JSON）：保留分隔符位置，避免重复拼接
            cursor = probe;
            break;
        }

        out.push_str("\"***\"");
        cursor = end + 1;
    }

    out.push_str(&raw[cursor..]);
    out
}

#[cfg(windows)]
mod platform_ffi {
    use std::ffi::c_void;

    /// DPAPI 数据块（与 Windows `DATA_BLOB` 布局一致）
    #[repr(C)]
    pub struct DataBlob {
        pub cb_data: u32,
        pub pb_data: *mut u8,
    }

    /// 禁止任何交互式 UI 提示，保证在无界面/后台线程中安全调用
    pub const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        pub fn CryptProtectData(
            data_in: *const DataBlob,
            data_descr: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;

        pub fn CryptUnprotectData(
            data_in: *const DataBlob,
            data_descr: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn LocalFree(mem: *mut c_void) -> *mut c_void;
    }
}

#[cfg(windows)]
fn platform_protect(plain: &[u8]) -> Option<Vec<u8>> {
    use platform_ffi::{CryptProtectData, DataBlob, LocalFree, CRYPTPROTECT_UI_FORBIDDEN};

    unsafe {
        let input = DataBlob {
            cb_data: u32::try_from(plain.len()).ok()?,
            pb_data: plain.as_ptr().cast_mut(),
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };

        let ok = CryptProtectData(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return None;
        }

        let cipher = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        LocalFree(output.pb_data.cast());
        Some(cipher)
    }
}

#[cfg(windows)]
fn platform_unprotect(cipher: &[u8]) -> Option<Vec<u8>> {
    use platform_ffi::{CryptUnprotectData, DataBlob, LocalFree, CRYPTPROTECT_UI_FORBIDDEN};

    unsafe {
        let input = DataBlob {
            cb_data: u32::try_from(cipher.len()).ok()?,
            pb_data: cipher.as_ptr().cast_mut(),
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };

        let ok = CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pb_data.is_null() {
            return None;
        }

        let plain = std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec();
        LocalFree(output.pb_data.cast());
        Some(plain)
    }
}

#[cfg(not(windows))]
fn platform_protect(_plain: &[u8]) -> Option<Vec<u8>> {
    None
}

#[cfg(not(windows))]
fn platform_unprotect(_cipher: &[u8]) -> Option<Vec<u8>> {
    None
}

/// 标准 base64 解码（严格校验字符集与填充），失败返回 `None`
fn base64_decode(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }

    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let mut values = [0u8; 4];
        let mut padding = 0usize;
        for (index, &byte) in chunk.iter().enumerate() {
            values[index] = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => {
                    padding += 1;
                    0
                }
                _ => return None,
            };
            if padding > 0 && byte != b'=' {
                return None;
            }
        }
        if padding > 2 {
            return None;
        }

        let triple = (u32::from(values[0]) << 18)
            | (u32::from(values[1]) << 12)
            | (u32::from(values[2]) << 6)
            | u32::from(values[3]);
        out.push((triple >> 16) as u8);
        if padding < 2 {
            out.push((triple >> 8) as u8);
        }
        if padding < 1 {
            out.push(triple as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{
        decrypt_secret, encrypt_secret, redact_secret_fields, take_decrypt_failure_flag,
    };

    /// 用于验证 `deserialize_api_key` 钩子行为的探针结构
    #[derive(serde::Deserialize)]
    struct Probe {
        #[serde(rename = "apiKey", deserialize_with = "super::deserialize_api_key")]
        api_key: String,
    }

    #[test]
    fn undecryptable_ciphertext_is_reported_instead_of_silently_lost() {
        let _ = take_decrypt_failure_flag();
        let probe: Probe =
            serde_json::from_str(r#"{"apiKey":"dpapi:v1:bm90LWEtdmFsaWQtY2lwaGVy"}"#)
                .expect("探针反序列化失败");
        assert_eq!(probe.api_key, "");
        assert!(take_decrypt_failure_flag(), "解不开的密文必须留下告警标记");

        // 历史明文与正常密文都不应触发告警
        let plain: Probe = serde_json::from_str(r#"{"apiKey":"sk-legacy"}"#).expect("明文失败");
        assert_eq!(plain.api_key, "sk-legacy");
        let stored = encrypt_secret("sk-roundtrip");
        let roundtrip: Probe =
            serde_json::from_str(&format!(r#"{{"apiKey":"{stored}"}}"#)).expect("密文失败");
        assert_eq!(roundtrip.api_key, "sk-roundtrip");
        assert!(!take_decrypt_failure_flag());
    }

    #[test]
    fn secret_roundtrip_never_loses_the_key() {
        let plain = "sk-test-0123456789";
        let stored = encrypt_secret(plain);
        assert_eq!(decrypt_secret(&stored), plain);

        // 空值不应产生任何密文
        assert_eq!(encrypt_secret(""), "");
        assert_eq!(decrypt_secret(""), "");
    }

    #[test]
    fn legacy_plaintext_and_broken_ciphertext_are_handled_safely() {
        // 历史明文配置必须原样还原，保证老用户升级后密钥不丢
        assert_eq!(decrypt_secret("sk-legacy-plain"), "sk-legacy-plain");
        // 密文无法解开时返回空串，绝不把乱码当成密钥使用
        assert_eq!(decrypt_secret("dpapi:v1:bm90LWEtdmFsaWQtY2lwaGVy"), "");
        assert_eq!(decrypt_secret("dpapi:v1:!!!!"), "");
    }

    #[test]
    fn redact_secret_fields_removes_api_key_values() {
        let raw = r#"{"llm":{"apiKey":"sk-should-be-hidden","model":"gpt-4o"}}"#;
        let redacted = redact_secret_fields(raw);
        assert!(!redacted.contains("sk-should-be-hidden"));
        assert!(redacted.contains("\"apiKey\":\"***\""));
        assert!(redacted.contains("gpt-4o"));

        // 值中包含转义字符时也要完整剥离
        let escaped = r#"{"apiKey":"sk-with-\"quote\"","petId":"hutao"}"#;
        let redacted_escaped = redact_secret_fields(escaped);
        assert!(!redacted_escaped.contains("sk-with-"));
        assert!(redacted_escaped.contains("hutao"));

        // 非字符串形态与缺失字段不应破坏原文
        assert_eq!(redact_secret_fields(r#"{"apiKey":null}"#), r#"{"apiKey":null}"#);
        assert_eq!(redact_secret_fields("{}"), "{}");
    }
}
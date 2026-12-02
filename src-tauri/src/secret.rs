//! 本地敏感配置的静态加密与脱敏工具
//!
//! 设计约束：
//! 1. 大模型 API Key 落盘前用当前 Windows 用户凭据加密（DPAPI），避免 `%APPDATA%` 下的明文密钥被同机其他进程直接读取；
//! 2. 加密失败时**拒绝落盘**：序列化直接返回错误，由保存方保留旧配置并向用户报错，绝不降级为明文写入；
//! 3. 读取侧仍兼容历史明文配置：不含 `dpapi:v1:` 前缀的值按明文原样返回，加载方随后尽量把整份配置升级为密文；
//! 4. 解密失败返回空串并留下告警标记，避免把解不开的密文当成乱码密钥使用；
//! 5. 配置文件损坏需要保留备份时，先剥离其中的密钥字段；截断的 JSON 也必须整体丢弃密钥残值，避免明文密钥在 `.corrupt` 副本中长期残留。

/// 密文前缀，用于区分历史明文配置与 DPAPI 密文
const DPAPI_PREFIX: &str = "dpapi:v1:";

/// 是否有密钥因无法解密而被丢弃（供配置加载方给出明确提示，避免"密钥静默消失"）
static SECRET_DECRYPT_FAILED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
static SECRET_DECRYPT_TEST_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 读取并复位「解密失败」标记
pub fn take_decrypt_failure_flag() -> bool {
    SECRET_DECRYPT_FAILED.swap(false, std::sync::atomic::Ordering::SeqCst)
}

/// 将明文密钥转换为可落盘文本；加密不可用时返回错误，绝不降级为明文（安全优先）
pub fn encrypt_secret(plain: &str) -> Result<String, String> {
    if plain.is_empty() {
        return Ok(String::new());
    }
    match protect_plain(plain.as_bytes()) {
        Some(cipher) => Ok(format!(
            "{DPAPI_PREFIX}{}",
            crate::screen_capture::base64_encode(&cipher)
        )),
        None => Err(ENCRYPT_FAILED_MESSAGE.to_string()),
    }
}

/// 加密失败时返回给调用方的错误文案（保存方据此保留旧配置并提示用户）
const ENCRYPT_FAILED_MESSAGE: &str =
    "API Key 加密失败（DPAPI 不可用），已取消本次写入以免密钥明文落盘，请稍后重试";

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

/// `AppSettings::llm.api_key` 的序列化钩子：落盘前加密，加密失败则让整次序列化失败
pub fn serialize_api_key<S>(value: &str, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    match encrypt_secret(value) {
        Ok(stored) => serializer.serialize_str(&stored),
        // 序列化失败会让保存方保留磁盘上的旧配置，因此明文绝不会被写出去
        Err(err) => Err(serde::ser::Error::custom(err)),
    }
}

/// 将读取到的密钥文本解码为「内存中可用的明文 + 需要保底回写的原始密文」
///
/// 当 DPAPI 密文无法解开（例如来自其他用户或机器）时，明文返回空串以免当成乱码密钥发送，
/// 同时保留原始密文字符串，避免位置记忆等无关写盘操作把磁盘上的密文静默抹掉。
pub(crate) fn decode_api_key_with_preservation(raw: &str) -> (String, Option<String>) {
    if raw.starts_with(DPAPI_PREFIX) {
        match decrypt_secret_checked(raw) {
            Some(plain) => return (plain, None),
            None => {
                // 密文来自其它 Windows 用户/其它机器时无法解开：记标记供加载方提示用户重填
                SECRET_DECRYPT_FAILED.store(true, std::sync::atomic::Ordering::SeqCst);
                return (String::new(), Some(raw.to_string()));
            }
        }
    }
    // 历史明文配置或空串原样返回，下次保存时自动迁移为密文
    (raw.to_string(), None)
}

/// 将内存中的明文（或保底保留的原始密文）编码为可落盘文本
pub(crate) fn encode_api_key_with_preservation(
    plain: &str,
    preserved_ciphertext: Option<&str>,
) -> Result<String, String> {
    if !plain.is_empty() {
        return encrypt_secret(plain);
    }
    if let Some(preserved) = preserved_ciphertext {
        return Ok(preserved.to_string());
    }
    Ok(String::new())
}

/// `AppSettings::llm.api_key` 的反序列化钩子：读取后解密
pub fn deserialize_api_key<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = <String as serde::Deserialize>::deserialize(deserializer)?;
    Ok(decode_api_key_with_preservation(&raw).0)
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
    scan_secret_fields(raw).text
}

/// 判断配置文本中是否还存在明文（未加密）密钥，供加载方在读取成功后尽量升级为密文
pub fn contains_plaintext_secret(raw: &str) -> bool {
    scan_secret_fields(raw).plaintext_found
}

/// 扫描结果：脱敏后的文本，以及原文中是否存在明文密钥
struct SecretScan {
    text: String,
    plaintext_found: bool,
}

/// 单次扫描配置文本中的 `"apiKey"` 字段：替换字符串值为占位符，并识别明文密钥
fn scan_secret_fields(raw: &str) -> SecretScan {
    const KEY: &str = "\"apiKey\"";
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut plaintext_found = false;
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
        let value_start = probe + 1;

        // 定位字符串值的结束引号（跳过转义字符）
        let mut end = value_start;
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
            // 值未闭合（写盘中断产生的截断 JSON）：无法安全定位结尾，把密钥残值整体丢弃
            out.push_str("\"***\"");
            return SecretScan {
                text: out,
                plaintext_found,
            };
        }

        let value = &raw[value_start..end];
        if !value.is_empty() && !value.starts_with(DPAPI_PREFIX) {
            plaintext_found = true;
        }
        out.push_str("\"***\"");
        cursor = end + 1;
    }

    out.push_str(&raw[cursor..]);
    SecretScan {
        text: out,
        plaintext_found,
    }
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

// 测试专用：模拟 DPAPI 加密失败。
// 使用线程局部变量，避免并行执行的测试用例互相干扰（每个用例在独立线程中运行）。
#[cfg(test)]
thread_local! {
    /// 是否注入加密失败
    static PROTECT_FAILURE_INJECTED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// 测试专用：开启/关闭加密失败注入
#[cfg(test)]
pub(crate) fn set_protect_failure_for_test(injected: bool) {
    PROTECT_FAILURE_INJECTED.with(|flag| flag.set(injected));
}

/// 加密入口：生产环境直接调用 DPAPI，测试环境可注入失败以覆盖错误分支
fn protect_plain(plain: &[u8]) -> Option<Vec<u8>> {
    #[cfg(test)]
    if PROTECT_FAILURE_INJECTED.with(|flag| flag.get()) {
        return None;
    }
    platform_protect(plain)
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
        contains_plaintext_secret, decode_api_key_with_preservation, decrypt_secret,
        encode_api_key_with_preservation, encrypt_secret, redact_secret_fields,
        set_protect_failure_for_test, take_decrypt_failure_flag,
    };

    /// 用于验证 `deserialize_api_key` 钩子行为的探针结构
    #[derive(serde::Deserialize)]
    struct Probe {
        #[serde(rename = "apiKey", deserialize_with = "super::deserialize_api_key")]
        api_key: String,
    }

    /// 用于验证 `serialize_api_key` 钩子行为的探针结构
    #[derive(serde::Serialize)]
    struct ProbeOut {
        #[serde(rename = "apiKey", serialize_with = "super::serialize_api_key")]
        api_key: String,
    }

    #[test]
    fn undecryptable_ciphertext_is_reported_instead_of_silently_lost() {
        let _guard = super::SECRET_DECRYPT_TEST_MUTEX
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _ = take_decrypt_failure_flag();
        let probe: Probe =
            serde_json::from_str(r#"{"apiKey":"dpapi:v1:bm90LWEtdmFsaWQtY2lwaGVy"}"#)
                .expect("探针反序列化失败");
        assert_eq!(probe.api_key, "");
        assert!(take_decrypt_failure_flag(), "解不开的密文必须留下告警标记");

        // 历史明文与正常密文都不应触发告警
        let plain: Probe = serde_json::from_str(r#"{"apiKey":"sk-legacy"}"#).expect("明文失败");
        assert_eq!(plain.api_key, "sk-legacy");
        let stored = encrypt_secret("sk-roundtrip").expect("加密失败");
        let roundtrip: Probe =
            serde_json::from_str(&format!(r#"{{"apiKey":"{stored}"}}"#)).expect("密文失败");
        assert_eq!(roundtrip.api_key, "sk-roundtrip");
        assert!(!take_decrypt_failure_flag());
    }

    #[test]
    fn secret_roundtrip_never_loses_the_key() {
        let plain = "sk-test-0123456789";
        let stored = encrypt_secret(plain).expect("加密失败");
        assert_eq!(decrypt_secret(&stored), plain);

        // 空值不应产生任何密文
        assert_eq!(encrypt_secret("").expect("空值不应报错"), "");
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

    #[test]
    fn redact_secret_fields_drops_truncated_api_key_residue() {
        // 写盘中断：值缺少结束引号，密钥残值必须整体消失
        let truncated = r#"{"llm":{"apiKey":"sk-test-truncated-residue"#;
        let redacted = redact_secret_fields(truncated);
        assert!(
            !redacted.contains("sk-test-truncated"),
            "截断的密钥残值不得残留：{redacted}"
        );
        assert!(redacted.contains("\"apiKey\":\"***\""));

        // 值起始引号之后立即被截断（值只剩一个开头引号）
        let cut_after_quote = "{\"apiKey\":\"";
        let redacted_quote = redact_secret_fields(cut_after_quote);
        assert!(redacted_quote.contains("\"apiKey\":\"***\""));

        // 冒号后即被截断（尚未出现值）：没有密钥残值，原文保持不变
        assert_eq!(redact_secret_fields("{\"apiKey\":"), "{\"apiKey\":");

        // 值内含转义字符且未闭合
        let escaped_unclosed = r#"{"apiKey":"sk-test-with-\"quote"#;
        let redacted_escaped = redact_secret_fields(escaped_unclosed);
        assert!(!redacted_escaped.contains("sk-test-with"));
        assert!(redacted_escaped.contains("\"apiKey\":\"***\""));

        // 键名本身被截断时不追加任何内容
        assert_eq!(redact_secret_fields(r#"{"apiKe"#), r#"{"apiKe"#);
    }

    #[test]
    fn contains_plaintext_secret_only_flags_unencrypted_values() {
        assert!(contains_plaintext_secret(r#"{"apiKey":"sk-test-legacy"}"#));
        assert!(!contains_plaintext_secret(r#"{"apiKey":"dpapi:v1:YWJj"}"#));
        assert!(!contains_plaintext_secret(r#"{"apiKey":""}"#));
        assert!(!contains_plaintext_secret("{}"));
        // 截断值无法确认是否为密文，交由脱敏逻辑整体丢弃，不上报为待升级
        assert!(!contains_plaintext_secret(r#"{"apiKey":"sk-test-cut"#));
    }

    #[test]
    fn encrypt_secret_never_falls_back_to_plaintext_when_dpapi_fails() {
        // 注入 DPAPI 加密失败：直连调用与 serde 序列化钩子都不得退化为明文
        set_protect_failure_for_test(true);
        let direct = encrypt_secret("sk-test-dpapi-failure");
        let serialized = serde_json::to_string(&ProbeOut {
            api_key: "sk-test-dpapi-failure".to_string(),
        });
        set_protect_failure_for_test(false);

        let error = direct.expect_err("加密失败必须返回错误而不是明文");
        assert!(error.contains("加密失败"), "错误文案需说明加密失败：{error}");
        let serialize_error = serialized
            .expect_err("序列化钩子必须失败，不能把明文写出去")
            .to_string();
        assert!(
            !serialize_error.contains("sk-test-dpapi-failure"),
            "错误信息不得回显密钥：{serialize_error}"
        );

        // 加密能力恢复后必须正常产出密文，且序列化结果不含明文
        let recovered = serde_json::to_string(&ProbeOut {
            api_key: "sk-test-dpapi-failure".to_string(),
        })
        .expect("加密能力恢复后序列化失败");
        assert!(!recovered.contains("sk-test-dpapi-failure"));
        assert!(recovered.contains("dpapi:v1:"), "应写出带前缀的密文：{recovered}");
    }

    #[test]
    fn undecryptable_ciphertext_preservation_survives_reencode_until_replaced() {
        let _guard = super::SECRET_DECRYPT_TEST_MUTEX
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _ = take_decrypt_failure_flag();
        let raw_cipher = "dpapi:v1:bm90LWEtdmFsaWQtY2lwaGVy";
        let (plain, preserved) = decode_api_key_with_preservation(raw_cipher);
        assert_eq!(plain, "");
        assert_eq!(preserved.as_deref(), Some(raw_cipher));
        assert!(take_decrypt_failure_flag());

        // 用户未改密钥时再次序列化，原密文被保底写回
        let reencoded = encode_api_key_with_preservation("", preserved.as_deref())
            .expect("保底回写原密文不应失败");
        assert_eq!(reencoded, raw_cipher);

        // 用户显式写入新密钥并清空保底密文后，不再回写旧密文
        let replaced = encode_api_key_with_preservation("sk-new-key", None)
            .expect("新密钥加密不应失败");
        assert_ne!(replaced, raw_cipher);
        assert_eq!(decrypt_secret(&replaced), "sk-new-key");
    }
}
use serde::Serialize;
use tauri::WebviewWindow;

/// 屏幕采集结果的对外载荷（图片以 base64 PNG 下发，不写入任何磁盘位置）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureResult {
    /// 采集目标显示器标识（用于同一显示器内的连续追问复用缓存）
    pub display_id: String,
    /// 采集目标显示器名称（Windows 下形如 `\\.\DISPLAY1`）
    pub display_name: String,
    /// 采集画面 PNG 的 base64 编码（不含 data URI 前缀）
    pub image_base64: String,
    /// 采集画面物理像素宽度
    ///
    /// 注意：当原始画面超出字节预算触发自动降采样时，这里返回的是**实际编码尺寸**，
    /// 与显示器物理分辨率（`display_id` 记录的尺寸）可能不同。
    pub width: u32,
    /// 采集画面物理像素高度（语义同 [`Self::width`]，可能已降采样）
    pub height: u32,
    /// 采集发生时的 Unix 毫秒时间戳
    pub captured_at: i64,
}

/// 最大允许的采集像素面积（约 4K 级别），防止超宽屏多屏拼接导致内存与请求体爆炸
pub const MAX_CAPTURE_PIXELS: u64 = 4096 * 2160;

/// 单张截图的 PNG 编码后字节上限（base64 后约 4 MB，稳定低于后端 6 MB 图片载荷上限）
pub const MAX_CAPTURE_PNG_BYTES: usize = 3 * 1024 * 1024;

/// 自动降采样时的最小长边，避免为压字节数把画面缩到无法辨认
const MIN_CAPTURE_EDGE: u32 = 640;

/// 采集失败原因分类，便于前端给出可读提示
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureError {
    /// 当前平台不支持屏幕采集
    Unsupported,
    /// 无法获取宠物所在显示器信息
    MonitorUnavailable,
    /// 满足显存/位图创建条件的 API 调用失败
    ApiFailed(String),
    /// 采集画面尺寸超出安全上限
    TooLarge,
}

impl CaptureError {
    /// 转换为前端可直接展示的中文提示
    pub fn to_message(&self) -> String {
        match self {
            CaptureError::Unsupported => "当前平台暂不支持屏幕采集".to_string(),
            CaptureError::MonitorUnavailable => "无法获取宠物所在的显示器信息".to_string(),
            CaptureError::ApiFailed(detail) => format!("截取屏幕画面失败：{detail}"),
            CaptureError::TooLarge => "当前显示器分辨率过大，已阻止截屏以保护性能".to_string(),
        }
    }
}

/// 校验采集尺寸是否在安全上限内
pub fn is_capture_size_allowed(width: u32, height: u32) -> bool {
    if width == 0 || height == 0 {
        return false;
    }
    width as u64 * height as u64 <= MAX_CAPTURE_PIXELS
}

/// 以毫秒级时间戳标注本次采集时间（供前端判断缓存是否仍可复用）
#[cfg(windows)]
pub fn current_unix_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_millis() as i64,
        Err(_) => 0,
    }
}

/// 计算显示器标识字符串（采集结果与缓存校验共用同一格式，避免两处拼接规则不一致）
pub fn format_display_id(x: i32, y: i32, width: u32, height: u32) -> String {
    format!("{x}:{y}:{width}x{height}")
}

/// 查询窗口当前所在显示器标识（**不采集画面**，仅用于校验截图缓存是否仍属于当前屏幕）
///
/// 复用缓存前必须先确认宠物没有换屏：只按时间判断会把 A 屏的旧画面当成 B 屏的实时内容发给模型。
pub fn current_display_id(window: &WebviewWindow) -> Result<String, CaptureError> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or(CaptureError::MonitorUnavailable)?;
    let position = monitor.position();
    let size = monitor.size();
    Ok(format_display_id(
        position.x,
        position.y,
        size.width,
        size.height,
    ))
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;
    use std::mem::size_of;

    use tauri::WebviewWindow;

    use super::{
        base64_encode, current_unix_millis, format_display_id, is_capture_size_allowed,
        CaptureError, ScreenCaptureResult, MAX_CAPTURE_PNG_BYTES, MIN_CAPTURE_EDGE,
    };

    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;

    // 以下 Win32 结构体字段必须与系统 ABI 完全一致：部分字段仅用于占位对齐（由 GetDIBits 写回），
    // Rust 侧不会读取，因此显式放行 dead_code，避免为了消除告警而破坏 FFI 布局。
    #[repr(C)]
    #[derive(Default)]
    #[allow(dead_code)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    #[allow(dead_code)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 3],
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn CreateCompatibleBitmap(hdc: *mut c_void, cx: i32, cy: i32) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        fn BitBlt(
            hdc_dest: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: *mut c_void,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> i32;
        fn GetDIBits(
            hdc: *mut c_void,
            hbm: *mut c_void,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
        fn DeleteObject(h: *mut c_void) -> i32;
        fn DeleteDC(hdc: *mut c_void) -> i32;
    }

    /// 将 GDI 输出的自下而上 BGRA 像素行（B、G、R、A 字节序）重排为 RGB 并编码为 PNG
    ///
    /// 4K 桌面的原始 PNG 常在 5–15 MB，base64 后必然越过后端图片载荷上限，
    /// 因此这里按长边等比自动降采样（保留宽高比、从不上采样），返回实际编码尺寸供前端展示。
    pub(super) fn bgra_rows_to_png(
        bgra: &[u8],
        width: u32,
        height: u32,
    ) -> Result<(Vec<u8>, u32, u32), String> {
        use image::{ExtendedColorType, ImageEncoder};

        let pixel_count = width as usize * height as usize;
        if pixel_count == 0 || bgra.len() < pixel_count * 4 {
            return Err("像素缓冲区尺寸不匹配".to_string());
        }

        // GDI 输出为自下而上的 BGRA 行序，逐行倒序采样并交换 R/B 通道（丢弃 alpha），得到连续 RGB 缓冲
        let mut packed = vec![0u8; pixel_count * 3];
        let (dest_pixels, _remainder) = packed.as_chunks_mut::<3>();
        let mut dest_iter = dest_pixels.iter_mut();
        for y in 0..height as usize {
            let src_row_start = (height as usize - 1 - y) * width as usize * 4;
            let src_row = &bgra[src_row_start..src_row_start + width as usize * 4];
            let (src_pixels, _) = src_row.as_chunks::<4>();
            for src_pixel in src_pixels {
                let Some(dest_pixel) = dest_iter.next() else {
                    break;
                };
                // GDI 32bpp 像素按 [B, G, R, A] 排列，编码 RGB PNG 前必须显式重排为 [R, G, B]
                dest_pixel[0] = src_pixel[2];
                dest_pixel[1] = src_pixel[1];
                dest_pixel[2] = src_pixel[0];
            }
        }

        let mut image = image::RgbImage::from_raw(width, height, packed)
            .ok_or_else(|| "构建 PNG 像素缓冲失败".to_string())?;

        let mut png_bytes: Vec<u8> = Vec::new();
        loop {
            let (current_w, current_h) = image.dimensions();
            png_bytes.clear();
            image::codecs::png::PngEncoder::new(&mut png_bytes)
                .write_image(
                    image.as_raw(),
                    current_w,
                    current_h,
                    ExtendedColorType::Rgb8,
                )
                .map_err(|err| format!("PNG 编码失败：{err}"))?;

            let long_edge = current_w.max(current_h);
            if png_bytes.len() <= MAX_CAPTURE_PNG_BYTES || long_edge <= MIN_CAPTURE_EDGE {
                return Ok((std::mem::take(&mut png_bytes), current_w, current_h));
            }

            let (next_w, next_h) = downsample_dimensions(current_w, current_h, MIN_CAPTURE_EDGE);
            if next_w == current_w && next_h == current_h {
                return Ok((std::mem::take(&mut png_bytes), current_w, current_h));
            }
            image = image::imageops::resize(
                &image,
                next_w,
                next_h,
                image::imageops::FilterType::Triangle,
            );
        }
    }

    /// 单边降采样一档（约 80%），并保证不低于安全下限（原边小于 `floor` 时不下限倒挂）
    pub(super) fn downsample_edge(edge: u32, floor: u32) -> u32 {
        let safe_floor = floor.min(edge);
        ((edge as u64 * 4).div_ceil(5)).clamp(u64::from(safe_floor), u64::from(edge)) as u32
    }

    /// 按长边等比降采样一档，保留原始宽高比并杜绝超宽屏/超窄屏被压扁为 1:1
    pub(super) fn downsample_dimensions(
        width: u32,
        height: u32,
        min_long_edge: u32,
    ) -> (u32, u32) {
        if width == 0 || height == 0 {
            return (width, height);
        }
        if width >= height {
            let next_w = downsample_edge(width, min_long_edge);
            let next_h = ((u64::from(height) * u64::from(next_w) + u64::from(width) / 2)
                / u64::from(width))
            .clamp(1, u64::from(height)) as u32;
            (next_w, next_h)
        } else {
            let next_h = downsample_edge(height, min_long_edge);
            let next_w = ((u64::from(width) * u64::from(next_h) + u64::from(height) / 2)
                / u64::from(height))
            .clamp(1, u64::from(width)) as u32;
            (next_w, next_h)
        }
    }

    /// 采集宠物所在显示器的完整画面并编码为 base64 PNG
    pub fn capture_primary_screen(
        window: &WebviewWindow,
    ) -> Result<ScreenCaptureResult, CaptureError> {
        // 采集目标显示器：优先宠物当前所在显示器，其次主显示器
        let monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
            .ok_or(CaptureError::MonitorUnavailable)?;

        let position = monitor.position();
        let size = monitor.size();
        let width = size.width;
        let height = size.height;
        if !is_capture_size_allowed(width, height) {
            return Err(CaptureError::TooLarge);
        }

        let display_id = format_display_id(position.x, position.y, width, height);
        let display_name = monitor
            .name()
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "当前显示器".to_string());

        unsafe {
            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return Err(CaptureError::ApiFailed(
                    "无法获取屏幕设备上下文".to_string(),
                ));
            }

            let result = (|| -> Result<(Vec<u8>, u32, u32), String> {
                let memory_dc = CreateCompatibleDC(screen_dc);
                if memory_dc.is_null() {
                    return Err("无法创建兼容设备上下文".to_string());
                }

                let bitmap = CreateCompatibleBitmap(screen_dc, width as i32, height as i32);
                if bitmap.is_null() {
                    DeleteDC(memory_dc);
                    return Err("无法创建兼容位图".to_string());
                }

                let previous = SelectObject(memory_dc, bitmap);
                if previous.is_null() || previous == (-1isize as *mut c_void) {
                    DeleteObject(bitmap);
                    DeleteDC(memory_dc);
                    return Err("将兼容位图选入设备上下文失败".to_string());
                }

                let copied = BitBlt(
                    memory_dc,
                    0,
                    0,
                    width as i32,
                    height as i32,
                    screen_dc,
                    position.x,
                    position.y,
                    SRCCOPY | CAPTUREBLT,
                );

                // 按 Win32 GDI 规范，在调用 GetDIBits 或销毁位图前先将位图从内存 DC 选出
                SelectObject(memory_dc, previous);

                if copied == 0 {
                    DeleteObject(bitmap);
                    DeleteDC(memory_dc);
                    return Err("位块传输失败，可能被受保护内容阻断".to_string());
                }

                let mut info = BitmapInfo::default();
                info.bmi_header.bi_size = size_of::<BitmapInfoHeader>() as u32;
                info.bmi_header.bi_width = width as i32;
                info.bmi_header.bi_height = height as i32;
                info.bmi_header.bi_planes = 1;
                info.bmi_header.bi_bit_count = 32;
                info.bmi_header.bi_compression = BI_RGB;

                let pixel_bytes = width as usize * height as usize * 4;
                let mut pixels = vec![0u8; pixel_bytes];
                let lines = GetDIBits(
                    memory_dc,
                    bitmap,
                    0,
                    height,
                    pixels.as_mut_ptr() as *mut c_void,
                    &mut info,
                    DIB_RGB_COLORS,
                );

                DeleteObject(bitmap);
                DeleteDC(memory_dc);

                if lines <= 0 || lines as u32 != height {
                    return Err("读取位图像素失败".to_string());
                }

                bgra_rows_to_png(&pixels, width, height)
            })();

            ReleaseDC(std::ptr::null_mut(), screen_dc);

            let (png_bytes, encoded_width, encoded_height) =
                result.map_err(CaptureError::ApiFailed)?;

            Ok(ScreenCaptureResult {
                display_id,
                display_name,
                image_base64: base64_encode(&png_bytes),
                width: encoded_width,
                height: encoded_height,
                captured_at: current_unix_millis(),
            })
        }
    }
}

#[cfg(all(windows, test))]
mod win32_budget_tests {
    use super::win32::{bgra_rows_to_png, downsample_dimensions, downsample_edge};
    use super::MIN_CAPTURE_EDGE;

    #[test]
    fn downsample_edge_shrinks_gradually_and_respects_floor() {
        assert_eq!(downsample_edge(3840, MIN_CAPTURE_EDGE), 3072);
        assert_eq!(downsample_edge(1000, MIN_CAPTURE_EDGE), 800);
        // 低于下限时不再继续缩小，保证画面仍然可辨认
        assert_eq!(downsample_edge(700, MIN_CAPTURE_EDGE), MIN_CAPTURE_EDGE);
        assert_eq!(downsample_edge(640, MIN_CAPTURE_EDGE), 640);
        // 原始边本身小于下限时不能触发 clamp(floor, edge) panic
        assert_eq!(downsample_edge(400, MIN_CAPTURE_EDGE), 400);
    }

    #[test]
    fn bgra_rows_to_png_swaps_red_and_blue_channels_with_bottom_up_order() {
        // GDI 自下而上行序：[row_bottom (y=1), row_top (y=0)]，每像素为 [B, G, R, A]
        let bgra = vec![
            // y = 1（底行）：左红 (B=0,G=0,R=255)、右蓝 (B=255,G=0,R=0)
            0, 0, 255, 255, 255, 0, 0, 255, // y = 0（顶行）：左绿 (B=0,G=255,R=0)、右白
            0, 255, 0, 255, 255, 255, 255, 255,
        ];
        let (png, w, h) = bgra_rows_to_png(&bgra, 2, 2).expect("BGRA 编码 PNG 不应失败");
        assert_eq!((w, h), (2, 2));

        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .expect("解码 PNG 失败")
            .to_rgb8();
        assert_eq!(decoded.dimensions(), (2, 2));
        assert_eq!(decoded.get_pixel(0, 0).0, [0, 255, 0]);
        assert_eq!(decoded.get_pixel(1, 0).0, [255, 255, 255]);
        assert_eq!(decoded.get_pixel(0, 1).0, [255, 0, 0], "红像素 R/B 通道不得颠倒");
        assert_eq!(decoded.get_pixel(1, 1).0, [0, 0, 255], "蓝像素 R/B 通道不得颠倒");
    }

    #[test]
    fn downsample_dimensions_handles_short_edge_below_floor_and_preserves_ultrawide_ratio() {
        // 短边 < 640 的宽屏（1600x400）：逐步降采样不得 panic 且保持 4:1 比例
        let mut w = 1600;
        let mut h = 400;
        while w.max(h) > MIN_CAPTURE_EDGE {
            let (next_w, next_h) = downsample_dimensions(w, h, MIN_CAPTURE_EDGE);
            assert!(next_w < w && next_h < h);
            let ratio_diff = ((next_w as f64 / next_h as f64) - 4.0).abs();
            assert!(ratio_diff < 0.05, "1600x400 降采样畸变：{next_w}x{next_h}");
            w = next_w;
            h = next_h;
        }
        assert_eq!((w, h), (640, 160));

        // 超宽屏（5120x1080）：反复降采样不会压扁成 1:1 640x640
        let mut uw = 5120;
        let mut uh = 1080;
        while uw.max(uh) > MIN_CAPTURE_EDGE {
            let (next_w, next_h) = downsample_dimensions(uw, uh, MIN_CAPTURE_EDGE);
            assert!(next_w < uw && next_h < uh);
            uw = next_w;
            uh = next_h;
        }
        assert_eq!(uw, 640);
        assert!(uh < 200, "超宽屏降采样后高度应保持约 135，实际为 {uh}");

        // 窄高竖屏（400x1600）：按长边缩放，同样不 panic 且保持 1:4 比例
        let (pw, ph) = downsample_dimensions(400, 1600, MIN_CAPTURE_EDGE);
        assert_eq!((pw, ph), (320, 1280));
    }
}

/// 标准 base64（RFC 4648）编码实现，避免仅为截图引入额外依赖
pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// 采集宠物所在显示器画面并返回 base64 PNG（非 Windows 平台返回不支持错误）
pub fn capture_screen(window: &WebviewWindow) -> Result<ScreenCaptureResult, CaptureError> {
    #[cfg(windows)]
    {
        win32::capture_primary_screen(window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err(CaptureError::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        base64_encode, format_display_id, is_capture_size_allowed, CaptureError, MAX_CAPTURE_PIXELS,
    };

    #[test]
    fn display_id_encodes_position_and_size_uniquely() {
        // 同一块屏幕的采集标识与缓存校验标识必须完全一致
        assert_eq!(format_display_id(0, 0, 1920, 1080), "0:0:1920x1080");
        // 负坐标副屏必须能区分，不能退化成同一标识
        assert_eq!(
            format_display_id(-1920, 0, 1920, 1080),
            "-1920:0:1920x1080"
        );
        assert_ne!(
            format_display_id(-1920, 0, 1920, 1080),
            format_display_id(0, 0, 1920, 1080)
        );
        // 同原点但分辨率不同的两块屏也必须区分
        assert_ne!(
            format_display_id(0, 0, 2560, 1440),
            format_display_id(0, 0, 1920, 1080)
        );
    }

    #[test]
    fn base64_encode_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn capture_size_guard_rejects_empty_and_oversized_frames() {
        assert!(!is_capture_size_allowed(0, 1080));
        assert!(!is_capture_size_allowed(1920, 0));
        assert!(is_capture_size_allowed(1920, 1080));
        assert!(is_capture_size_allowed(3840, 2160));
        assert!(!is_capture_size_allowed(7680, 4320));
        assert_eq!(MAX_CAPTURE_PIXELS, 4096 * 2160);
    }

    #[test]
    fn capture_error_messages_are_human_readable() {
        assert_eq!(
            CaptureError::Unsupported.to_message(),
            "当前平台暂不支持屏幕采集"
        );
        assert!(CaptureError::ApiFailed("位图失败".to_string())
            .to_message()
            .contains("位图失败"));
        assert!(CaptureError::TooLarge.to_message().contains("分辨率过大"));
    }
}

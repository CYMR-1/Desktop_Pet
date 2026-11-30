use serde::Serialize;
use tauri::WebviewWindow;

/// 物理像素矩形边界（与 Win32 `RECT` 字段顺序一致）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// 游戏兼容模式状态变更事件载荷（事件名：`pet:game-compat-changed`）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameCompatChangedEvent {
    pub active: bool,
    pub behavior: String,
}

/// 判断窗口矩形是否完整覆盖所在显示器矩形（允许 ±2px 边框容差）
pub fn is_borderless_fullscreen_rect(win_rect: PixelRect, monitor_rect: PixelRect) -> bool {
    const TOLERANCE: i32 = 2;
    let win_w = i64::from(win_rect.right) - i64::from(win_rect.left);
    let win_h = i64::from(win_rect.bottom) - i64::from(win_rect.top);
    let mon_w = i64::from(monitor_rect.right) - i64::from(monitor_rect.left);
    let mon_h = i64::from(monitor_rect.bottom) - i64::from(monitor_rect.top);
    if win_w <= 0 || win_h <= 0 || mon_w <= 0 || mon_h <= 0 {
        return false;
    }

    win_rect.left <= monitor_rect.left + TOLERANCE
        && win_rect.top <= monitor_rect.top + TOLERANCE
        && win_rect.right >= monitor_rect.right - TOLERANCE
        && win_rect.bottom >= monitor_rect.bottom - TOLERANCE
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;

    use tauri::WebviewWindow;

    use super::{is_borderless_fullscreen_rect, PixelRect};

    const S_OK: i32 = 0;
    const QUNS_BUSY: i32 = 2;
    const QUNS_RUNNING_D3D_FULL_SCREEN: i32 = 3;

    const GWL_STYLE: i32 = -16;
    const GWL_EXSTYLE: i32 = -20;
    const GW_HWNDPREV: u32 = 3;
    const HWND_TOPMOST: isize = -1;
    const WS_CAPTION: u32 = 0x00C0_0000;
    const WS_EX_NOACTIVATE: isize = 0x0800_0000;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    impl From<Rect> for PixelRect {
        fn from(value: Rect) -> Self {
            Self {
                left: value.left,
                top: value.top,
                right: value.right,
                bottom: value.bottom,
            }
        }
    }

    #[repr(C)]
    #[derive(Default)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    /// overlay 保活重新置顶的最小间隔：与其它 topmost 窗口互刷 z-order 会造成双方闪烁
    const TOPMOST_REASSERT_MIN_INTERVAL_MS: u64 = 1_500;

    /// 上次重新置顶的时间戳（进程启动后的毫秒数），0 表示尚未置顶过
    static LAST_TOPMOST_REASSERT_MS: std::sync::atomic::AtomicU64 =
        std::sync::atomic::AtomicU64::new(0);
    static PROCESS_START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

    /// 计算进程启动至今的毫秒数
    fn millis_since_start() -> u64 {
        PROCESS_START
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis() as u64
    }

    /// 判断本轮是否允许真正执行重新置顶（按最小间隔节流）
    fn topmost_reassert_allowed() -> bool {
        use std::sync::atomic::Ordering;
        let now = millis_since_start();
        let last = LAST_TOPMOST_REASSERT_MS.load(Ordering::Relaxed);
        if last != 0 && now.saturating_sub(last) < TOPMOST_REASSERT_MIN_INTERVAL_MS {
            return false;
        }
        LAST_TOPMOST_REASSERT_MS.store(now, Ordering::Relaxed);
        true
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHQueryUserNotificationState(pquns: *mut i32) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdwprocessid: *mut u32) -> u32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn GetClassNameW(hwnd: *mut c_void, lpclassname: *mut u16, nmaxcount: i32) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, lprect: *mut Rect) -> i32;
        fn GetWindowLongW(hwnd: *mut c_void, nindex: i32) -> i32;
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: *mut c_void, nindex: i32) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: *mut c_void, nindex: i32, dwnewlong: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn SetWindowLongW(hwnd: *mut c_void, nindex: i32, dwnewlong: i32) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwndinsertafter: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            uflags: u32,
        ) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dwflags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn GetWindow(hwnd: *mut c_void, ucmd: u32) -> *mut c_void;
    }

    unsafe fn get_ex_style(hwnd: *mut c_void) -> isize {
        #[cfg(target_pointer_width = "64")]
        {
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
        }
        #[cfg(target_pointer_width = "32")]
        {
            GetWindowLongW(hwnd, GWL_EXSTYLE) as isize
        }
    }

    unsafe fn set_ex_style(hwnd: *mut c_void, value: isize) -> isize {
        #[cfg(target_pointer_width = "64")]
        {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, value)
        }
        #[cfg(target_pointer_width = "32")]
        {
            SetWindowLongW(hwnd, GWL_EXSTYLE, value as i32) as isize
        }
    }

    /// 检测当前是否存在全屏游戏或无边框全屏应用占据前台
    pub fn detect_fullscreen_game() -> bool {
        unsafe {
            let mut quns: i32 = 0;
            if SHQueryUserNotificationState(&mut quns) == S_OK
                && (quns == QUNS_BUSY || quns == QUNS_RUNNING_D3D_FULL_SCREEN)
            {
                return true;
            }

            let fg = GetForegroundWindow();
            if fg.is_null() {
                return false;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return false;
            }

            if IsIconic(fg) != 0 {
                return false;
            }

            let mut class_buf = [0u16; 128];
            let class_len = GetClassNameW(fg, class_buf.as_mut_ptr(), class_buf.len() as i32);
            if class_len > 0 {
                let class_name = String::from_utf16_lossy(&class_buf[..class_len as usize]);
                if super::is_system_overlay_class(class_name.trim()) {
                    return false;
                }
            }

            let style = GetWindowLongW(fg, GWL_STYLE) as u32;
            if (style & WS_CAPTION) != 0 {
                return false;
            }

            let mut win_rect = Rect::default();
            if GetWindowRect(fg, &mut win_rect) == 0 {
                return false;
            }

            let hmon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
            if hmon.is_null() {
                return false;
            }

            let mut mon_info = MonitorInfo {
                cb_size: size_of::<MonitorInfo>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut mon_info) == 0 {
                return false;
            }

            is_borderless_fullscreen_rect(win_rect.into(), mon_info.rc_monitor.into())
        }
    }

    /// 开关主窗口 `WS_EX_NOACTIVATE` 属性，防止游戏或桌面操作时误抢前台焦点
    pub fn set_window_no_activate(window: &WebviewWindow, enabled: bool) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd_ptr = hwnd.0;
        if hwnd_ptr.is_null() {
            return;
        }

        unsafe {
            let ex_style = get_ex_style(hwnd_ptr);
            let next_ex_style = if enabled {
                ex_style | WS_EX_NOACTIVATE
            } else {
                ex_style & !WS_EX_NOACTIVATE
            };

            if next_ex_style != ex_style {
                set_ex_style(hwnd_ptr, next_ex_style);
                SetWindowPos(
                    hwnd_ptr,
                    ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
    }

    /// 若当前前景外部窗口在 Z-order 上压住了桌宠，则静默将桌宠重新置回 `HWND_TOPMOST`（不抢焦点）
    pub fn ensure_window_above_foreground(window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let our_hwnd = hwnd.0;
        if our_hwnd.is_null() {
            return;
        }

        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() || fg == our_hwnd {
                return;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return;
            }

            if IsIconic(fg) != 0 {
                return;
            }

            let mut class_buf = [0u16; 128];
            let class_len = GetClassNameW(fg, class_buf.as_mut_ptr(), class_buf.len() as i32);
            if class_len > 0 {
                let class_name = String::from_utf16_lossy(&class_buf[..class_len as usize]);
                if super::is_system_overlay_class(class_name.trim()) {
                    return;
                }
            }

            // 沿 Z-order 向上检查 64 层，若桌宠已位于前景窗口之上则避免重复调用 SetWindowPos
            let mut cur = fg;
            for _ in 0..64 {
                let prev = GetWindow(cur, GW_HWNDPREV);
                if prev.is_null() {
                    break;
                }
                if prev == our_hwnd {
                    return;
                }
                cur = prev;
            }

            if !topmost_reassert_allowed() {
                return;
            }

            SetWindowPos(
                our_hwnd,
                HWND_TOPMOST as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    /// 以单次 `SetWindowPos` 同时更新窗口位置与尺寸（原子更新，不产生中间帧）
    pub fn set_window_bounds_atomic(
        window: &WebviewWindow,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        let hwnd_ptr = hwnd.0;
        if hwnd_ptr.is_null() {
            return false;
        }

        unsafe {
            SetWindowPos(
                hwnd_ptr,
                ptr::null_mut(),
                x,
                y,
                width.max(1),
                height.max(1),
                SWP_NOZORDER | SWP_NOACTIVATE,
            ) != 0
        }
    }
}

/// 判断窗口类名是否属于 Windows 桌面或系统壳层（避免全屏误判及无谓抢占层级）
pub fn is_system_overlay_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman"
            | "WorkerW"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "NotifyIconOverflowWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "Windows.UI.Core.CoreWindow"
            | "XamlExplorerHostIslandWindow"
    )
}

/// 检测当前前台是否存在全屏或无边框全屏游戏/应用
pub fn detect_fullscreen_game() -> bool {
    #[cfg(windows)]
    {
        win32::detect_fullscreen_game()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 开关主窗口的不抢焦点扩展样式（`WS_EX_NOACTIVATE`）
pub fn set_window_no_activate(window: &WebviewWindow, enabled: bool) {
    #[cfg(windows)]
    {
        win32::set_window_no_activate(window, enabled);
    }
    #[cfg(not(windows))]
    {
        let _ = (window, enabled);
    }
}

/// 在外部窗口压住桌宠时静默重新确立 `HWND_TOPMOST` 置顶层级，绝不抢占游戏焦点
pub fn ensure_window_above_foreground(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        win32::ensure_window_above_foreground(window);
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// 以**单次** `SetWindowPos` 同时更新窗口位置与尺寸
///
/// 右键菜单为角色腾出净空时，若先把窗口改大、再移动窗口（或反之），
/// 中间那一帧会出现「内容已按新尺寸排好、窗口还在旧位置」的错位，表现为角色瞬移。
/// 一次调用同时下发位置与尺寸可彻底消除该中间帧；成功返回 `true`。
pub fn set_window_bounds_atomic(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> bool {
    #[cfg(windows)]
    {
        win32::set_window_bounds_atomic(window, x, y, width, height)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, x, y, width, height);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{is_borderless_fullscreen_rect, is_system_overlay_class, PixelRect};

    #[test]
    fn borderless_fullscreen_rect_matches_exact_and_tolerance_bounds() {
        let primary = PixelRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };

        // 精确覆盖主屏
        assert!(is_borderless_fullscreen_rect(primary, primary));

        // 含 ±2px 容差覆盖
        assert!(is_borderless_fullscreen_rect(
            PixelRect {
                left: 2,
                top: 2,
                right: 1918,
                bottom: 1078,
            },
            primary
        ));

        // 超出显示器边界（如溢出边框）也视为全屏覆盖
        assert!(is_borderless_fullscreen_rect(
            PixelRect {
                left: -8,
                top: -8,
                right: 1928,
                bottom: 1088,
            },
            primary
        ));

        // 普通窗口或留有任务栏间隙的非全屏窗口不应误判
        assert!(!is_borderless_fullscreen_rect(
            PixelRect {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1032,
            },
            primary
        ));
        assert!(!is_borderless_fullscreen_rect(
            PixelRect {
                left: 100,
                top: 100,
                right: 1380,
                bottom: 820,
            },
            primary
        ));
    }

    #[test]
    fn borderless_fullscreen_rect_handles_negative_secondary_monitor_and_invalid_rects() {
        let secondary = PixelRect {
            left: -2560,
            top: 0,
            right: 0,
            bottom: 1440,
        };

        assert!(is_borderless_fullscreen_rect(secondary, secondary));
        assert!(!is_borderless_fullscreen_rect(
            PixelRect {
                left: -2500,
                top: 0,
                right: 0,
                bottom: 1440,
            },
            secondary
        ));
        assert!(!is_borderless_fullscreen_rect(
            PixelRect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            secondary
        ));
    }

    #[test]
    fn system_overlay_classes_are_excluded_correctly() {
        assert!(is_system_overlay_class("Progman"));
        assert!(is_system_overlay_class("Shell_TrayWnd"));
        assert!(is_system_overlay_class("NotifyIconOverflowWindow"));
        assert!(is_system_overlay_class("Windows.UI.Core.CoreWindow"));
        assert!(!is_system_overlay_class("UnityWndClass"));
        assert!(!is_system_overlay_class("UnrealWindow"));
    }
}

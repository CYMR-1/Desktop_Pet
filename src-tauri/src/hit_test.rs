//! 后台鼠标热区与游戏兼容轮询
//!
//! Windows WebView2 开启鼠标穿透后收不到 `mouseenter`，因此「透明区域穿透、
//! 角色本体拦截」必须由后端主动轮询实现：约 60ms 一次读取光标位置，与前端上报的
//! 热区做命中判定，再按需切换 `set_ignore_cursor_events`。
//!
//! 同一轮轮询里还顺带承担两件低频工作：全屏游戏兼容状态检测（约 900ms）与
//! overlay 模式下的置顶保活（约 480ms），并向前端推送视线跟随坐标。

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::game_compat;
use crate::window_math::is_point_in_rects;
use crate::{
    reconcile_game_compat_state, PetWindowState, APP_EXITING, CHAT_WINDOW_OPENING,
    MENU_WINDOW_OPENING, SETTINGS_WINDOW_OPENING,
};

/// 光标视线跟随事件载荷（`pet:cursor-look`，窗口内逻辑像素坐标）
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CursorLookPayload {
    pub x: f64,
    pub y: f64,
    pub active: bool,
}

/// 轮询间隔（毫秒）：约 16 次/秒，兼顾穿透响应与 CPU 占用
const HIT_TEST_INTERVAL_MS: u64 = 60;
/// 视线跟随的窗口外扩判定范围（逻辑像素）：光标进入这个范围内才开始推送
const LOOK_MARGIN_PX: f64 = 48.0;

/// 启动后台鼠标热区与游戏兼容轮询，解决 Windows WebView2 开启穿透后无法收到 mouseenter 的问题
pub(crate) fn start_cursor_hit_test_loop(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut loop_tick: u32 = 0;
        // 视线跟随推送节流：记录上次推送的光标坐标与是否处于窗口附近
        let mut last_look: Option<(f64, f64)> = None;
        let mut last_look_active = false;
        // 窗口尺寸与缩放因子变化很少：按周期缓存，避免每次轮询都重复查询
        let mut cached_scale: f64 = 1.0;
        let mut cached_logical_size: Option<(f64, f64)> = None;

        loop {
            std::thread::sleep(Duration::from_millis(HIT_TEST_INTERVAL_MS));

            if APP_EXITING.load(Ordering::SeqCst) {
                break;
            }
            if SETTINGS_WINDOW_OPENING.load(Ordering::SeqCst)
                || CHAT_WINDOW_OPENING.load(Ordering::SeqCst)
                || MENU_WINDOW_OPENING.load(Ordering::SeqCst)
            {
                continue;
            }

            let Some(window) = app.get_webview_window("main") else {
                break;
            };

            let state = app.state::<PetWindowState>();

            // 约每 900ms 检测一次全屏游戏兼容状态（含隐藏状态恢复，必须在 is_visible 检查前执行）
            if loop_tick.is_multiple_of(15) {
                let (compat_mode, game_fullscreen_active, hidden_by_game_compat) = {
                    let guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    (
                        guard.settings.game_compat_mode,
                        guard.game_fullscreen_active,
                        guard.hidden_by_game_compat,
                    )
                };
                if compat_mode || game_fullscreen_active || hidden_by_game_compat {
                    let detected = if compat_mode {
                        game_compat::detect_fullscreen_game()
                    } else {
                        false
                    };
                    reconcile_game_compat_state(&app, &window, detected);
                }
            } else if loop_tick.is_multiple_of(8) {
                // 约每 480ms 在 overlay 模式下动态保活置顶层，防止无边框/窗口化游戏切回时压过桌宠
                let keep_overlay_top = {
                    let guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.settings.game_compat_mode
                        && guard.settings.game_compat_behavior == "overlay"
                        && !guard.menu_open
                        && !guard.bubble_chat_open
                        && (guard.settings.always_on_top || guard.game_fullscreen_active)
                };
                if keep_overlay_top && window.is_visible().unwrap_or(false) {
                    game_compat::ensure_window_above_foreground(&window);
                }
            }
            loop_tick = loop_tick.wrapping_add(1);

            if !window.is_visible().unwrap_or(false) {
                continue;
            }

            let (rects, passthrough_locked, dragging, last_ignored, game_compat_passthrough) = {
                let guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                let compat_passthrough = guard.game_fullscreen_active
                    && guard.settings.game_compat_mode
                    && (guard.settings.game_compat_behavior == "passthrough"
                        || guard.settings.game_compat_behavior == "overlay");
                (
                    Arc::clone(&guard.rects),
                    guard.passthrough_locked,
                    guard.dragging,
                    guard.last_cursor_ignored,
                    compat_passthrough,
                )
            };

            // 光标位置每轮只取一次：既用于命中检测，也用于向前端推送视线跟随坐标。
            // 缩放因子与窗口逻辑尺寸每 5 个周期（约 300ms）刷新一次，其余周期复用缓存，
            // 兼顾气泡聊天展开 / 缩放切换后的准确性，又避免 16 次/秒的重复窗口查询。
            if cached_logical_size.is_none() || loop_tick.is_multiple_of(5) {
                if let (Ok(scale), Ok(size)) = (window.scale_factor(), window.inner_size()) {
                    cached_scale = if scale > 0.0 { scale } else { 1.0 };
                    cached_logical_size = Some((
                        f64::from(size.width) / cached_scale,
                        f64::from(size.height) / cached_scale,
                    ));
                }
            }

            let cursor_local: Option<(f64, f64, f64, f64)> =
                match (window.cursor_position(), window.inner_position(), cached_logical_size) {
                    (Ok(cursor), Ok(win_pos), Some((window_w, window_h))) => Some((
                        (cursor.x - f64::from(win_pos.x)) / cached_scale,
                        (cursor.y - f64::from(win_pos.y)) / cached_scale,
                        window_w,
                        window_h,
                    )),
                    _ => None,
                };

            // 视线跟随：仅当光标处于窗口附近时推送，离开范围时补发一次 active=false 让前端复位
            if let Some((local_x, local_y, window_w, window_h)) = cursor_local {
                let margin = LOOK_MARGIN_PX;
                let active = local_x >= -margin
                    && local_y >= -margin
                    && local_x <= window_w + margin
                    && local_y <= window_h + margin;
                if active {
                    let moved = last_look
                        .map(|(prev_x, prev_y)| {
                            (prev_x - local_x).abs() >= 1.5 || (prev_y - local_y).abs() >= 1.5
                        })
                        .unwrap_or(true);
                    // 进入范围或位置有变化时才推送，避免光标在屏幕别处移动时产生无意义 IPC
                    if !last_look_active || moved {
                        last_look_active = true;
                        last_look = Some((local_x, local_y));
                        let _ = window.emit(
                            "pet:cursor-look",
                            CursorLookPayload {
                                x: local_x,
                                y: local_y,
                                active: true,
                            },
                        );
                    }
                } else if last_look_active {
                    last_look_active = false;
                    last_look = None;
                    let _ = window.emit(
                        "pet:cursor-look",
                        CursorLookPayload {
                            x: local_x,
                            y: local_y,
                            active: false,
                        },
                    );
                }
            }

            let should_ignore = if game_compat_passthrough {
                true
            } else if dragging {
                false
            } else if passthrough_locked {
                true
            } else if rects.is_empty() {
                // 启动初期或窗口尺寸刚变更尚未收到新热区时，保持可交互避免点击丢失
                false
            } else if let Some((local_x, local_y, _, _)) = cursor_local {
                // 前端热区以视口逻辑像素上报，这里与窗口位置同基准换算后判定命中
                !is_point_in_rects(local_x, local_y, rects.as_slice())
            } else {
                false
            };

            if last_ignored != Some(should_ignore)
                && window.set_ignore_cursor_events(should_ignore).is_ok()
            {
                state.set_last_cursor_ignored(Some(should_ignore));
            }
        }
    });
}

/// 鼠标 / 系统设置查询的 Win32 绑定
#[cfg(windows)]
pub(crate) mod win32_input {
    /// 鼠标左键虚拟键码
    pub const VK_LBUTTON: i32 = 0x01;

    #[link(name = "user32")]
    extern "system" {
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
        /// 返回系统设置的双击时限（毫秒）
        pub fn GetDoubleClickTime() -> u32;
    }
}
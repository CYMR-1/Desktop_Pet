use std::sync::Mutex;
use std::time::Duration;

use serde::Deserialize;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Position, State, WebviewWindow};

/// 前端上报的可交互矩形区域（窗口内逻辑像素坐标）
#[derive(Debug, Clone, Deserialize)]
pub struct InteractiveRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// 物理像素矩形边界，用于多屏工作区安全夹紧计算
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Default)]
struct PetWindowInner {
    rects: Vec<InteractiveRect>,
    passthrough_locked: bool,
    dragging: bool,
}

/// 桌面宠物窗口共享状态
#[derive(Default)]
pub struct PetWindowState {
    inner: Mutex<PetWindowInner>,
}

/// 托盘勾选菜单项句柄，用于在前端与托盘之间同步状态
struct TrayMenuState {
    always_on_top_item: CheckMenuItem<tauri::Wry>,
    passthrough_item: CheckMenuItem<tauri::Wry>,
}

/// 判断给定窗口逻辑坐标是否落在任意交互热区内
pub fn is_point_in_rects(x: f64, y: f64, rects: &[InteractiveRect]) -> bool {
    rects.iter().any(|rect| {
        rect.width > 0.0
            && rect.height > 0.0
            && x >= rect.x
            && x <= rect.x + rect.width
            && y >= rect.y
            && y <= rect.y + rect.height
    })
}

/// 将窗口物理坐标约束在显示器工作区范围内，防止宠物移出屏幕
pub fn clamp_position_to_work_area(
    window_bounds: PhysicalBounds,
    work_area: PhysicalBounds,
) -> (i32, i32) {
    let min_x = i64::from(work_area.x);
    let min_y = i64::from(work_area.y);
    let max_x = min_x + i64::from(work_area.width) - i64::from(window_bounds.width);
    let max_y = min_y + i64::from(work_area.height) - i64::from(window_bounds.height);

    let clamped_x = if max_x < min_x {
        min_x
    } else {
        i64::from(window_bounds.x).clamp(min_x, max_x)
    };
    let clamped_y = if max_y < min_y {
        min_y
    } else {
        i64::from(window_bounds.y).clamp(min_y, max_y)
    };

    (
        i32::try_from(clamped_x).unwrap_or(work_area.x),
        i32::try_from(clamped_y).unwrap_or(work_area.y),
    )
}

/// 更新前端交互热区（宠物本体、气泡、右键菜单）
#[tauri::command]
fn update_interactive_rects(rects: Vec<InteractiveRect>, state: State<'_, PetWindowState>) {
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.rects = rects;
}

/// 设置拖拽状态，拖拽期间保持光标事件拦截以避免丢手势
#[tauri::command]
fn set_dragging_state(dragging: bool, state: State<'_, PetWindowState>) {
    let mut guard = match state.inner.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.dragging = dragging;
}

/// 设置锁定鼠标穿透并同步系统托盘勾选状态
#[tauri::command]
fn set_passthrough_locked(
    locked: bool,
    app: AppHandle,
    state: State<'_, PetWindowState>,
    tray_state: State<'_, TrayMenuState>,
) -> Result<(), String> {
    {
        let mut guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.passthrough_locked = locked;
    }

    tray_state
        .passthrough_item
        .set_checked(locked)
        .map_err(|err| err.to_string())?;
    let _ = app.emit("pet:passthrough-changed", locked);
    Ok(())
}

/// 同步窗口置顶状态到窗口与系统托盘菜单
#[tauri::command]
fn set_always_on_top_enabled(
    enabled: bool,
    app: AppHandle,
    window: WebviewWindow,
    tray_state: State<'_, TrayMenuState>,
) -> Result<(), String> {
    window
        .set_always_on_top(enabled)
        .map_err(|err| err.to_string())?;
    tray_state
        .always_on_top_item
        .set_checked(enabled)
        .map_err(|err| err.to_string())?;
    let _ = app.emit("pet:always-on-top-changed", enabled);
    Ok(())
}

/// 将主窗口位置夹紧到当前显示器工作区内部
#[tauri::command]
fn clamp_window_position(window: WebviewWindow) -> Result<(), String> {
    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    let pos = window.outer_position().map_err(|err| err.to_string())?;
    let size = window.outer_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();

    let (clamped_x, clamped_y) = clamp_position_to_work_area(
        PhysicalBounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
    );

    if clamped_x != pos.x || clamped_y != pos.y {
        window
            .set_position(Position::Physical(PhysicalPosition::new(
                clamped_x, clamped_y,
            )))
            .map_err(|err| err.to_string())?;
    }

    Ok(())
}

/// 将宠物窗口重置到当前显示器工作区右下角安全位置
#[tauri::command]
fn reset_pet_position(window: WebviewWindow) -> Result<(), String> {
    let monitor = match window.current_monitor().map_err(|err| err.to_string())? {
        Some(m) => Some(m),
        None => window.primary_monitor().map_err(|err| err.to_string())?,
    };

    let Some(monitor) = monitor else {
        return Ok(());
    };

    let size = window.outer_size().map_err(|err| err.to_string())?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let margin = i64::from((24.0 * if scale > 0.0 { scale } else { 1.0 }).round() as i32);

    let raw_x = i64::from(area.position.x) + i64::from(area.size.width)
        - i64::from(size.width)
        - margin;
    let raw_y = i64::from(area.position.y) + i64::from(area.size.height)
        - i64::from(size.height)
        - margin;

    let (target_x, target_y) = clamp_position_to_work_area(
        PhysicalBounds {
            x: i32::try_from(raw_x).unwrap_or(area.position.x),
            y: i32::try_from(raw_y).unwrap_or(area.position.y),
            width: size.width,
            height: size.height,
        },
        PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
    );

    window
        .set_position(Position::Physical(PhysicalPosition::new(
            target_x, target_y,
        )))
        .map_err(|err| err.to_string())
}

/// 切换主窗口显示或隐藏
fn toggle_main_window_visibility(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_visible().unwrap_or(true) {
        let _ = window.hide();
    } else {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 启动后台鼠标热区轮询，解决 Windows WebView2 开启穿透后无法收到 mouseenter 的问题
fn start_cursor_hit_test_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_ignored: Option<bool> = None;

        loop {
            std::thread::sleep(Duration::from_millis(50));

            let Some(window) = app.get_webview_window("main") else {
                break;
            };

            if !window.is_visible().unwrap_or(false) {
                continue;
            }

            let (rects, passthrough_locked, dragging) = {
                let state = app.state::<PetWindowState>();
                let guard = match state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                (guard.rects.clone(), guard.passthrough_locked, guard.dragging)
            };

            let should_ignore = if dragging {
                false
            } else if passthrough_locked {
                true
            } else if rects.is_empty() {
                // 启动初期尚未收到前端上报热区时，先保持可交互
                false
            } else if let (Ok(cursor), Ok(win_pos), Ok(scale)) = (
                window.cursor_position(),
                window.inner_position(),
                window.scale_factor(),
            ) {
                let safe_scale = if scale > 0.0 { scale } else { 1.0 };
                let local_x = (cursor.x - f64::from(win_pos.x)) / safe_scale;
                let local_y = (cursor.y - f64::from(win_pos.y)) / safe_scale;
                !is_point_in_rects(local_x, local_y, &rects)
            } else {
                false
            };

            if last_ignored != Some(should_ignore)
                && window.set_ignore_cursor_events(should_ignore).is_ok()
            {
                last_ignored = Some(should_ignore);
            }
        }
    });
}

/// 初始化系统托盘与托盘右键菜单
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let toggle_visibility =
        MenuItem::with_id(app, "toggle_visibility", "显示 / 隐藏宠物", true, None::<&str>)?;
    let always_on_top_item = CheckMenuItemBuilder::with_id("toggle_always_on_top", "窗口置顶")
        .checked(true)
        .build(app)?;
    let passthrough_item = CheckMenuItemBuilder::with_id("toggle_passthrough", "锁定鼠标穿透")
        .checked(false)
        .build(app)?;

    let switch_hutao = MenuItem::with_id(app, "switch_hutao", "胡桃", true, None::<&str>)?;
    let switch_odette = MenuItem::with_id(app, "switch_odette", "奥黛塔", true, None::<&str>)?;
    let switch_pet_submenu = SubmenuBuilder::new(app, "切换宠物")
        .item(&switch_hutao)
        .item(&switch_odette)
        .build()?;

    let reset_position =
        MenuItem::with_id(app, "reset_position", "重置位置到右下角", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let separator_top = PredefinedMenuItem::separator(app)?;
    let separator_bottom = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_visibility,
            &always_on_top_item,
            &passthrough_item,
            &separator_top,
            &switch_pet_submenu,
            &reset_position,
            &separator_bottom,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        always_on_top_item: always_on_top_item.clone(),
        passthrough_item: passthrough_item.clone(),
    });

    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Desktop Pet")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "toggle_visibility" => {
                toggle_main_window_visibility(app_handle);
            }
            "toggle_always_on_top" => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                    let _ = window.set_always_on_top(next_checked);
                    let _ = app_handle.emit("pet:always-on-top-changed", next_checked);
                }
            }
            "toggle_passthrough" => {
                let next_checked = passthrough_item.is_checked().unwrap_or(false);
                {
                    let state = app_handle.state::<PetWindowState>();
                    let mut guard = match state.inner.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.passthrough_locked = next_checked;
                }
                let _ = app_handle.emit("pet:passthrough-changed", next_checked);
            }
            "switch_hutao" => {
                let _ = app_handle.emit("pet:switch", "hutao");
            }
            "switch_odette" => {
                let _ = app_handle.emit("pet:switch", "odette");
            }
            "reset_position" => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = reset_pet_position(window);
                }
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window_visibility(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder.build(app)?;
    Ok(())
}

/// Tauri 应用入口
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(PetWindowState::default())
        .setup(|app| {
            setup_tray(app)?;
            if let Some(window) = app.get_webview_window("main") {
                let _ = reset_pet_position(window);
            }
            start_cursor_hit_test_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_interactive_rects,
            set_dragging_state,
            set_passthrough_locked,
            set_always_on_top_enabled,
            clamp_window_position,
            reset_pet_position
        ])
        .run(tauri::generate_context!())
        .expect("运行 Desktop Pet 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::{clamp_position_to_work_area, is_point_in_rects, InteractiveRect, PhysicalBounds};

    #[test]
    fn point_inside_interactive_rect_is_detected() {
        let rects = vec![
            InteractiveRect {
                x: 40.0,
                y: 60.0,
                width: 120.0,
                height: 140.0,
            },
            InteractiveRect {
                x: 10.0,
                y: 10.0,
                width: 80.0,
                height: 30.0,
            },
        ];

        assert!(is_point_in_rects(100.0, 120.0, &rects));
        assert!(is_point_in_rects(40.0, 60.0, &rects));
        assert!(is_point_in_rects(90.0, 40.0, &rects));
        assert!(!is_point_in_rects(39.9, 120.0, &rects));
        assert!(!is_point_in_rects(170.0, 120.0, &rects));
    }

    #[test]
    fn zero_sized_rect_never_matches() {
        let rects = vec![InteractiveRect {
            x: 10.0,
            y: 10.0,
            width: 0.0,
            height: 50.0,
        }];
        assert!(!is_point_in_rects(10.0, 20.0, &rects));
    }

    #[test]
    fn clamp_keeps_window_inside_primary_and_negative_secondary_monitor() {
        let area = PhysicalBounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1040,
        };

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: -2100,
                    y: -50,
                    width: 260,
                    height: 290,
                },
                area,
            ),
            (-1920, 0)
        );

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: 100,
                    y: 900,
                    width: 260,
                    height: 290,
                },
                area,
            ),
            (-260, 750)
        );
    }

    #[test]
    fn clamp_handles_window_larger_than_work_area() {
        let area = PhysicalBounds {
            x: 100,
            y: 50,
            width: 200,
            height: 200,
        };

        assert_eq!(
            clamp_position_to_work_area(
                PhysicalBounds {
                    x: 20,
                    y: 300,
                    width: 400,
                    height: 400,
                },
                area,
            ),
            (100, 50)
        );
    }
}

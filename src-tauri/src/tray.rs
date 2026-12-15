//! 系统托盘与托盘右键菜单
//!
//! 从 `lib.rs` 抽出：托盘菜单项句柄、菜单事件分发与托盘图标初始化。
//! 托盘是「设置的第二入口」——置顶 / 穿透 / 锁位 / 漫步 / 切角都能从菜单直接改，
//! 因此这里只做转发，真正的状态变更与落盘统一走 [`update_settings_and_apply`]，
//! 保证托盘、前端与磁盘三者永远一致。

use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, Menu, MenuItem, PredefinedMenuItem};
use tauri::menu::SubmenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::catalog;
use crate::settings::AppSettings;
use crate::{
    create_or_focus_chat_window, create_or_focus_settings_window, exit_application,
    reset_pet_position_inner, toggle_main_window_visibility, update_settings_and_apply,
};

/// 托盘勾选菜单项句柄，用于在前端与托盘之间同步状态
pub(crate) struct TrayMenuState {
    pub(crate) always_on_top_item: CheckMenuItem<tauri::Wry>,
    pub(crate) passthrough_item: CheckMenuItem<tauri::Wry>,
    pub(crate) lock_position_item: CheckMenuItem<tauri::Wry>,
    pub(crate) auto_walk_item: CheckMenuItem<tauri::Wry>,
    pub(crate) pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)>,
}

/// 按最新配置同步托盘勾选状态与悬浮提示
pub(crate) fn sync_tray_from_settings(app_handle: &AppHandle, settings: &AppSettings) {
    if let Some(tray_state) = app_handle.try_state::<TrayMenuState>() {
        let _ = tray_state
            .always_on_top_item
            .set_checked(settings.always_on_top);
        let _ = tray_state
            .passthrough_item
            .set_checked(settings.passthrough_locked);
        let _ = tray_state
            .lock_position_item
            .set_checked(settings.lock_position);
        let _ = tray_state
            .auto_walk_item
            .set_checked(settings.auto_walk_enabled);
        for (id, item) in &tray_state.pet_items {
            let _ = item.set_checked(id == &settings.pet_id);
        }
    }

    if let Some(tray) = app_handle.tray_by_id("main-tray") {
        let tooltip = catalog::tray_tooltip_for_pet(&settings.pet_id);
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

/// 托盘切换写入失败时，依据后端真实内存配置回滚所有勾选状态与悬浮提示
fn rollback_tray_menu_state(app_handle: &AppHandle) {
    if let Some(state) = app_handle.try_state::<crate::PetWindowState>() {
        let current = state.snapshot_settings();
        sync_tray_from_settings(app_handle, &current);
    }
}

/// 托盘切换宠物角色并持久化（仅在写盘提交成功后广播事件，失败则回滚托盘勾选态）
fn handle_tray_switch_pet(app_handle: &AppHandle, pet_id: &str) {
    let resolved_id = catalog::resolve_pet_id(pet_id);
    if update_settings_and_apply(app_handle, |s| {
        // 人设按角色隔离后，切角不需要搬运提示词
        s.pet_id = resolved_id.to_string();
    })
    .is_ok()
    {
        let _ = app_handle.emit("pet:switch", resolved_id);
    } else {
        rollback_tray_menu_state(app_handle);
    }
}

/// 初始化系统托盘与托盘右键菜单
pub(crate) fn setup_tray(app: &tauri::App, initial_settings: &AppSettings) -> tauri::Result<()> {
    let toggle_visibility =
        MenuItem::with_id(app, "toggle_visibility", "显示 / 隐藏宠物", true, None::<&str>)?;
    let always_on_top_item = CheckMenuItemBuilder::with_id("toggle_always_on_top", "窗口置顶")
        .checked(initial_settings.always_on_top)
        .build(app)?;
    let passthrough_item = CheckMenuItemBuilder::with_id("toggle_passthrough", "锁定鼠标穿透")
        .checked(initial_settings.passthrough_locked)
        .build(app)?;
    let lock_position_item = CheckMenuItemBuilder::with_id("toggle_lock_position", "锁定桌面位置")
        .checked(initial_settings.lock_position)
        .build(app)?;
    let auto_walk_item = CheckMenuItemBuilder::with_id("toggle_auto_walk", "桌面自主漫步")
        .checked(initial_settings.auto_walk_enabled)
        .build(app)?;

    let mut pet_items: Vec<(String, CheckMenuItem<tauri::Wry>)> = Vec::new();
    let mut switch_pet_submenu_builder = SubmenuBuilder::new(app, "切换宠物");

    for (category, pets) in catalog::pets_grouped_by_category() {
        if pets.is_empty() {
            continue;
        }
        let mut category_submenu_builder = SubmenuBuilder::new(app, &category.name);
        for pet in pets {
            let item = CheckMenuItemBuilder::with_id(format!("switch_pet:{}", pet.id), &pet.name)
                .checked(initial_settings.pet_id == pet.id)
                .build(app)?;
            category_submenu_builder = category_submenu_builder.item(&item);
            pet_items.push((pet.id.clone(), item));
        }
        let category_submenu = category_submenu_builder.build()?;
        switch_pet_submenu_builder = switch_pet_submenu_builder.item(&category_submenu);
    }

    let switch_pet_separator = PredefinedMenuItem::separator(app)?;
    let open_pet_library =
        MenuItem::with_id(app, "open_pet_library", "打开角色库...", true, None::<&str>)?;
    let switch_pet_submenu = switch_pet_submenu_builder
        .item(&switch_pet_separator)
        .item(&open_pet_library)
        .build()?;

    let reset_position =
        MenuItem::with_id(app, "reset_position", "重置位置到右下角", true, None::<&str>)?;
    let open_chat = MenuItem::with_id(app, "open_chat", "AI 对话...", true, None::<&str>)?;
    let open_settings = MenuItem::with_id(app, "open_settings", "设置...", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let separator_top = PredefinedMenuItem::separator(app)?;
    let separator_bottom = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_visibility,
            &always_on_top_item,
            &passthrough_item,
            &lock_position_item,
            &auto_walk_item,
            &separator_top,
            &switch_pet_submenu,
            &reset_position,
            &open_chat,
            &open_settings,
            &separator_bottom,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        always_on_top_item: always_on_top_item.clone(),
        passthrough_item: passthrough_item.clone(),
        lock_position_item: lock_position_item.clone(),
        auto_walk_item: auto_walk_item.clone(),
        pet_items,
    });

    let initial_tooltip = catalog::tray_tooltip_for_pet(&initial_settings.pet_id);
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| {
            let id = event.id().as_ref();
            match id {
                "toggle_visibility" => {
                    toggle_main_window_visibility(app_handle);
                }
                "toggle_always_on_top" => {
                    let next_checked = always_on_top_item.is_checked().unwrap_or(true);
                    if update_settings_and_apply(app_handle, |s| s.always_on_top = next_checked)
                        .is_ok()
                    {
                        let _ = app_handle.emit("pet:always-on-top-changed", next_checked);
                    } else {
                        rollback_tray_menu_state(app_handle);
                    }
                }
                "toggle_passthrough" => {
                    let next_checked = passthrough_item.is_checked().unwrap_or(false);
                    if update_settings_and_apply(app_handle, |s| {
                        s.passthrough_locked = next_checked;
                    })
                    .is_ok()
                    {
                        let _ = app_handle.emit("pet:passthrough-changed", next_checked);
                    } else {
                        rollback_tray_menu_state(app_handle);
                    }
                }
                "toggle_lock_position" => {
                    let next_checked = lock_position_item.is_checked().unwrap_or(false);
                    if update_settings_and_apply(app_handle, |s| s.lock_position = next_checked)
                        .is_err()
                    {
                        rollback_tray_menu_state(app_handle);
                    }
                }
                "toggle_auto_walk" => {
                    let next_checked = auto_walk_item.is_checked().unwrap_or(true);
                    if update_settings_and_apply(app_handle, |s| {
                        s.auto_walk_enabled = next_checked;
                    })
                    .is_err()
                    {
                        rollback_tray_menu_state(app_handle);
                    }
                }
                "open_pet_library" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, Some("pets".to_string()));
                    });
                }
                "reset_position" => {
                    let _ = reset_pet_position_inner(app_handle);
                }
                "open_chat" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_chat_window(app_clone);
                    });
                }
                "open_settings" => {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = create_or_focus_settings_window(app_clone, None);
                    });
                }
                "quit" => {
                    exit_application(app_handle);
                }
                _ => {
                    if let Some(pet_id) = id.strip_prefix("switch_pet:") {
                        handle_tray_switch_pet(app_handle, pet_id);
                    }
                }
            }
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
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(initial_tooltip));
    }
    Ok(())
}
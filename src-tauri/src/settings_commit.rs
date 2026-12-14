//! 设置提交路径
//!
//! 这是「内存 → 磁盘 → 系统副作用 → 广播」的唯一通道，因此把相关逻辑集中在这里：
//!
//! 1. 所有设置变更都必须在同一把写锁内完成，避免并发保存互相覆盖；
//! 2. 系统副作用（开机自启）必须先做、失败要能回滚，绝不允许「提示保存失败但系统已变」；
//! 3. 落盘成功后才更新内存并广播脱敏配置，前端拿到的永远是已持久化的状态。
//!
//! 位置记忆（`persist_main_window_position`）也走同一条通道，但用 `try_lock` 而非阻塞锁：
//! 保存路径可能间接触发夹紧 → 归位 → 再落盘，std 的 `Mutex` 不可重入，同线程二次加锁会永久卡死。

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;

use crate::catalog;
use crate::game_compat;
use crate::settings::{save_settings_to_disk, AppSettings, PublicAppSettings};
use crate::tray::TrayMenuState;
use crate::{
    apply_main_window_scale, pos_trace, reconcile_game_compat_state, refresh_main_window_no_activate,
    shortcuts, PetWindowState,
};
/// 切换 Windows 系统自启项（仅执行系统副作用，不落盘配置）
fn set_autostart_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch
            .enable()
            .map_err(|err| format!("启用开机自启失败: {err}"))
    } else {
        autolaunch
            .disable()
            .map_err(|err| format!("关闭开机自启失败: {err}"))
    }
}

/// 把「Windows 实际自启状态」转成可读文案（读取失败时如实说明未知）
fn describe_autostart_state(state: Option<bool>) -> &'static str {
    match state {
        Some(true) => "已启用",
        Some(false) => "已关闭",
        None => "未知（读取失败）",
    }
}

/// 先切换系统开机自启、再落盘配置；落盘失败时把系统自启补偿回原状态
///
/// 顺序问题：反过来的话「配置写失败 + 自启已切换」会让内存/磁盘停在旧值，
/// 而 Windows 自启已经变了，开关与实际状态永久不一致。
/// 抽成闭包参数便于用模拟的写入失败验证启用与禁用两个方向。
pub(crate) fn commit_autostart_then_save(
    prev_enabled: bool,
    next_enabled: bool,
    apply_autostart: &mut dyn FnMut(bool) -> Result<(), String>,
    save_settings: &mut dyn FnMut() -> Result<(), String>,
    read_actual: &dyn Fn() -> Option<bool>,
) -> Result<bool, String> {
    let autostart_changed = prev_enabled != next_enabled;
    if autostart_changed {
        // 自启本身失败时配置一律不落盘，保持三者一致
        apply_autostart(next_enabled)?;
    }

    if let Err(save_err) = save_settings() {
        if !autostart_changed {
            return Err(save_err);
        }
        return match apply_autostart(prev_enabled) {
            Ok(()) => Err(format!(
                "保存设置失败：{save_err}；已把开机自启恢复为原来的「{}」",
                describe_autostart_state(Some(prev_enabled))
            )),
            Err(revert_err) => Err(format!(
                "保存设置失败：{save_err}；开机自启已切换为「{}」，但恢复原状态失败（{revert_err}）。Windows 当前实际状态：{}，请重新设置该开关后重试",
                describe_autostart_state(Some(next_enabled)),
                describe_autostart_state(read_actual())
            )),
        };
    }

    Ok(autostart_changed)
}


/// 判断释放写锁后的本次提交是否仍为最新提交（避免旧提交副作用或事件覆写新提交）
fn is_latest_commit(committed_seq: u64, latest_seq: u64) -> bool {
    committed_seq == latest_seq
}

/// 判断是否应跳过后台自动位置落盘（处于磁盘读取降级态或临时布局期间均保护原文件）
fn should_skip_position_persist(
    disk_read_degraded: bool,
    remember_position: bool,
    bubble_chat_open: bool,
    menu_panel_width: f64,
) -> bool {
    disk_read_degraded || !remember_position || bubble_chat_open || menu_panel_width > 0.0
}

pub(crate) fn mutate_and_commit_settings<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<PublicAppSettings, String>
where
    F: FnOnce(&AppSettings) -> Result<AppSettings, String>,
{
    let state = app.state::<PetWindowState>();
    let (
        committed_commit_seq,
        committed_revision,
        sanitized,
        scale_changed,
        shortcuts_changed,
        pet_changed,
        game_compat_changed,
        auto_download_changed,
        public_settings,
    ) = {
        let write_guard = match state.write_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let prev_settings = {
            let guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.settings.clone()
        };

        let candidate = mutator(&prev_settings)?;
        let sanitized = candidate.sanitized();

        // 先做可回滚的系统副作用（开机自启），再原子落盘；落盘失败会把自启补偿回原状态，
        // 绝不能出现「前端提示保存失败，但 Windows 自启已经切换」的不一致。
        commit_autostart_then_save(
            prev_settings.auto_start,
            sanitized.auto_start,
            &mut |enabled| set_autostart_enabled(app, enabled),
            &mut || save_settings_to_disk(app, &sanitized),
            &|| app.autolaunch().is_enabled().ok(),
        )?;

        let llm_changed = sanitized.llm != prev_settings.llm;
        let shortcuts_changed = sanitized.shortcuts != prev_settings.shortcuts;
        let pet_changed = sanitized.pet_id != prev_settings.pet_id;
        let game_compat_changed = sanitized.game_compat_mode != prev_settings.game_compat_mode
            || sanitized.game_compat_behavior != prev_settings.game_compat_behavior;
        let auto_download_changed =
            prev_settings.auto_download_updates != sanitized.auto_download_updates;
        let scale_changed = (prev_settings.scale - sanitized.scale).abs() > f64::EPSILON;

        let (committed_commit_seq, committed_revision, public_settings) = {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.revision = guard.revision.saturating_add(1);
            guard.commit_seq = guard.commit_seq.saturating_add(1);
            if llm_changed {
                guard.llm_revision = guard.revision;
            }
            guard.settings = sanitized.clone();
            guard.passthrough_locked = sanitized.passthrough_locked;
            // 用户显式保存或重置配置成功后，原磁盘问题已恢复，清除读取降级标志
            guard.disk_read_degraded = false;
            (
                guard.commit_seq,
                guard.revision,
                sanitized.to_public(guard.revision),
            )
        };

        drop(write_guard);
        (
            committed_commit_seq,
            committed_revision,
            sanitized,
            scale_changed,
            shortcuts_changed,
            pet_changed,
            game_compat_changed,
            auto_download_changed,
            public_settings,
        )
    };

    // 释放 write_lock 之后再执行托盘、窗口、快捷键与事件广播；
    // 每次应用前核对单调顺序号与修订号，防止较早释放写锁的提交用旧状态覆写较新提交。
    let (latest_commit_seq, _latest_rev, latest_settings, latest_bubble_open, latest_game_fullscreen) =
        state.snapshot_commit_state();
    let is_latest = is_latest_commit(committed_commit_seq, latest_commit_seq);

    if is_latest {
        if let Some(tray_state) = app.try_state::<TrayMenuState>() {
            let _ = tray_state
                .always_on_top_item
                .set_checked(sanitized.always_on_top);
            let _ = tray_state
                .passthrough_item
                .set_checked(sanitized.passthrough_locked);
            let _ = tray_state
                .lock_position_item
                .set_checked(sanitized.lock_position);
            let _ = tray_state
                .auto_walk_item
                .set_checked(sanitized.auto_walk_enabled);
            for (id, item) in &tray_state.pet_items {
                let _ = item.set_checked(id == &sanitized.pet_id);
            }
        }

        if let Some(tray) = app.tray_by_id("main-tray") {
            let tooltip = catalog::tray_tooltip_for_pet(&sanitized.pet_id);
            let _ = tray.set_tooltip(Some(tooltip));
        }
    }

    if let Some(window) = app.get_webview_window("main") {
        let effective = if is_latest {
            &sanitized
        } else {
            &latest_settings
        };
        if is_latest {
            let compat_passthrough_active = latest_game_fullscreen
                && effective.game_compat_mode
                && effective.game_compat_behavior == "passthrough";
            let compat_overlay_active = latest_game_fullscreen
                && effective.game_compat_mode
                && effective.game_compat_behavior == "overlay";
            if !compat_passthrough_active {
                let _ = window.set_always_on_top(compat_overlay_active || effective.always_on_top);
            }
        }
        if scale_changed {
            apply_main_window_scale(&window, effective.scale, latest_bubble_open);
        }
        if game_compat_changed {
            let detected = if effective.game_compat_mode {
                game_compat::detect_fullscreen_game()
            } else {
                false
            };
            reconcile_game_compat_state(app, &window, detected);
        } else if is_latest {
            refresh_main_window_no_activate(app);
        }
    }

    if shortcuts_changed || pet_changed {
        let effective_shortcuts = if is_latest {
            &sanitized.shortcuts
        } else {
            &latest_settings.shortcuts
        };
        shortcuts::sync_shortcuts(app, effective_shortcuts);
    }

    let (cur_commit_seq, cur_rev, _, _, _) = state.snapshot_commit_state();
    if is_latest_commit(committed_commit_seq, cur_commit_seq) && cur_rev == committed_revision {
        let _ = app.emit("pet:settings-changed", &public_settings);
    }

    // 仅当本次提交仍为最新提交时触发或中止后台自动下载，防止并发旧提交反向覆盖开关动作
    if is_latest && auto_download_changed {
        if sanitized.auto_download_updates {
            crate::about::trigger_background_update_now(app.clone());
        } else {
            crate::about::cancel_background_download(app);
        }
    }
    Ok(public_settings)
}

/// 基于当前内存配置更新指定字段、持久化到磁盘并应用到运行期
pub(crate) fn update_settings_and_apply<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<PublicAppSettings, String>
where
    F: FnOnce(&mut AppSettings),
{
    mutate_and_commit_settings(app, |prev| {
        let mut next = prev.clone();
        mutator(&mut next);
        Ok(next)
    })
}

/// 判断某物理坐标是否值得持久化 / 恢复
///
/// 两条硬性条件：
/// 1. 排除 Windows 最小化窗口的 (-32000, -32000) 占位坐标；
/// 2. 窗口必须与某个显示器工作区有至少 32×32 的可见交集，
///    避免把「已经跑到屏幕外」的坐标存下来、下次启动再被夹紧到左上角。
pub(crate) fn is_restorable_position(window: &WebviewWindow, x: i32, y: i32) -> bool {
    const MINIMIZED_PLACEHOLDER: i32 = -30_000;
    const MIN_VISIBLE_OVERLAP: i64 = 32;

    if x <= MINIMIZED_PLACEHOLDER || y <= MINIMIZED_PLACEHOLDER {
        return false;
    }

    let (window_w, window_h) = window
        .outer_size()
        .map(|size| (size.width.max(1), size.height.max(1)))
        .unwrap_or((1, 1));
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };

    monitors.iter().any(|monitor| {
        let area = monitor.work_area();
        let area_left = i64::from(area.position.x);
        let area_top = i64::from(area.position.y);
        let area_right = area_left + i64::from(area.size.width);
        let area_bottom = area_top + i64::from(area.size.height);

        let left = i64::from(x).max(area_left);
        let top = i64::from(y).max(area_top);
        let right = (i64::from(x) + i64::from(window_w)).min(area_right);
        let bottom = (i64::from(y) + i64::from(window_h)).min(area_bottom);

        right - left >= MIN_VISIBLE_OVERLAP && bottom - top >= MIN_VISIBLE_OVERLAP
    })
}

/// 记录主窗口当前物理位置到配置（在 remember_position 开启时调用，串行加锁防止覆盖并发保存）
///
/// 只记录「真实可见且落在工作区内」的坐标：窗口最小化时 Windows 会把窗口挪到
/// (-32000, -32000) 这类占位坐标，若照单全收，下次启动就会把宠物恢复到屏幕外、
/// 再被夹紧逻辑拽到左上角——这正是「重启后角色跑到左上角」的典型成因。
pub(crate) fn persist_main_window_position(app: &AppHandle, window: &WebviewWindow) {
    let Ok(pos) = window.outer_position() else {
        return;
    };
    if !is_restorable_position(window, pos.x, pos.y) {
        pos_trace(
            "persist-skipped",
            &format!("rejected pos=({},{})", pos.x, pos.y),
        );
        return;
    }

    let state = app.state::<PetWindowState>();
    // 用 try_lock 而不是 lock：设置保存路径（mutate_and_commit_settings）持有写锁期间
    // 可能间接走到这里（夹紧 → 归位 → 落盘），std 的 Mutex 不可重入，同线程二次加锁会永久卡死。
    // 坐标落盘本身是尽力而为，拿不到锁就跳过，下一次拖拽 / 漫步结束会再落一次。
    let _write_guard = match state.write_lock.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            pos_trace(
                "persist-skipped",
                "write lock busy (可能是设置保存路径持有的写锁)",
            );
            return;
        }
    };

    let candidate = {
        let guard = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        // 磁盘读取处于降级态、或处于气泡/右键菜单临时布局期间，跳过位置落盘以免覆写原文件或污染常态坐标
        if should_skip_position_persist(
            guard.disk_read_degraded,
            guard.settings.remember_position,
            guard.bubble_chat_open,
            guard.menu_panel_width,
        ) {
            if guard.disk_read_degraded {
                pos_trace("persist-skipped", "disk_read_degraded");
            }
            return;
        }
        if guard.settings.last_x == Some(pos.x) && guard.settings.last_y == Some(pos.y) {
            return;
        }
        let mut next = guard.settings.clone();
        next.last_x = Some(pos.x);
        next.last_y = Some(pos.y);
        next
    };

    if save_settings_to_disk(app, &candidate).is_ok() {
        let public = {
            let mut guard = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.revision = guard.revision.saturating_add(1);
            guard.settings = candidate.clone();
            candidate.to_public(guard.revision)
        };
        let _ = app.emit("pet:settings-changed", &public);
    }
}

#[cfg(test)]
mod tests {
    use super::{is_latest_commit, should_skip_position_persist};

    #[test]
    fn degraded_disk_state_blocks_background_position_persist() {
        assert!(should_skip_position_persist(true, true, false, 0.0));
        assert!(should_skip_position_persist(false, false, false, 0.0));
        assert!(should_skip_position_persist(false, true, true, 0.0));
        assert!(should_skip_position_persist(false, true, false, 192.0));
        assert!(!should_skip_position_persist(false, true, false, 0.0));
    }

    #[test]
    fn is_latest_commit_rejects_stale_commit_sequence() {
        assert!(is_latest_commit(5, 5));
        assert!(!is_latest_commit(4, 5));
    }
}

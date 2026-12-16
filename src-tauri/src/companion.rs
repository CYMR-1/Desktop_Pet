//! 角色陪伴档案与成长里程碑持久化
//!
//! 将各角色累计相伴天数、互动次数、摸头次数、AI 对话轮数、专注完成次数与
//! 陪伴时长独立原子落盘于 `%APPDATA%\com.cymr.desktop-pet\companion_profile.json`；
//! 「恢复默认设置」不会清除本档案，只能由设置工作台中的显式清空操作重置。

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::{catalog, ensure_window_label};

/// 陪伴档案本地持久化文件名
pub const COMPANION_PROFILE_FILE_NAME: &str = "companion_profile.json";
/// 陪伴档案损坏时的备份文件名
pub const CORRUPT_COMPANION_PROFILE_FILE_NAME: &str = "companion_profile.json.corrupt";
/// 当前陪伴档案结构版本号
pub const CURRENT_COMPANION_SCHEMA_VERSION: u32 = 1;
/// 跨窗口陪伴档案更新广播事件名
pub const COMPANION_PROFILE_EVENT: &str = "pet:companion-profile-changed";
/// 读取前允许的最大磁盘文件大小，防止异常超大文件阻塞启动
const MAX_COMPANION_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// 单个角色保留的活跃日期上限（约 20 年日历天）
const MAX_ACTIVE_DATES_PER_PET: usize = 7300;

static COMPANION_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// 单个角色的陪伴统计档案
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PetCompanionStats {
    /// 去重并按升序排列的活跃本地日期（`YYYY-MM-DD`）
    pub active_dates: Vec<String>,
    /// 左键点击 / 键盘唤醒等日常互动次数
    pub interaction_count: u64,
    /// 长按摸头次数
    pub pat_count: u64,
    /// 成功完成的 AI 对话轮数（气泡与独立对话窗合并统计）
    pub chat_turns: u64,
    /// 完成的专注 / 倒计时轮数（含通用倒计时与凝霜守望）
    pub focus_completed_count: u64,
    /// 累计陪伴分钟数
    pub total_companion_minutes: u64,
    /// 最近一次活跃的 Unix 毫秒时间戳
    pub last_active_at: Option<i64>,
}

/// 全部角色的陪伴档案根节点
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CompanionProfile {
    pub schema_version: u32,
    pub pets: BTreeMap<String, PetCompanionStats>,
}

impl Default for CompanionProfile {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_COMPANION_SCHEMA_VERSION,
            pets: BTreeMap::new(),
        }
    }
}

/// 陪伴事件类型（前后端及大模型内部统计共用）
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CompanionEventKind {
    /// 登记今日相伴日期
    TouchToday,
    /// 计入普通点击互动次数
    Interaction,
    /// 计入摸头次数
    HeadPat,
    /// 计入 AI 对话轮数
    ChatTurn,
    /// 计入倒计时 / 专注完成次数
    FocusCompleted,
    /// 计入累计陪伴分钟数
    CompanionMinutes,
}

/// 前端提交记录陪伴事件的请求载荷
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordCompanionEventRequest {
    pub pet_id: String,
    pub event: CompanionEventKind,
    #[serde(default)]
    pub amount: Option<u32>,
    #[serde(default)]
    pub date_key: Option<String>,
}

/// 对外返回与事件广播的陪伴档案快照
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionProfileSnapshot {
    pub profile: CompanionProfile,
    pub revision: u64,
}

#[derive(Default)]
struct CompanionInner {
    profile: CompanionProfile,
    revision: u64,
}

/// 陪伴档案共享状态管理器（写锁与内存状态分离，读快照与系统提示词读取不被落盘阻塞）
#[derive(Default)]
pub struct CompanionState {
    write_lock: Mutex<()>,
    inner: Mutex<CompanionInner>,
}

impl CompanionState {
    /// 使用磁盘读取并归一化后的档案构建托管状态
    pub fn new(initial_profile: CompanionProfile) -> Self {
        Self {
            write_lock: Mutex::new(()),
            inner: Mutex::new(CompanionInner {
                profile: initial_profile.sanitized(),
                revision: 0,
            }),
        }
    }

    /// 获取当前档案与修订号只读快照
    pub fn snapshot(&self) -> CompanionProfileSnapshot {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        CompanionProfileSnapshot {
            profile: guard.profile.clone(),
            revision: guard.revision,
        }
    }

    /// 生成指定角色的极简 AI 亲密语境提示；暂无互动记录时返回 `None`
    pub fn bond_context_for_pet(&self, pet_id: &str) -> Option<String> {
        let guard = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let stats = guard.profile.pets.get(pet_id)?;
        format_bond_context_for_llm(stats)
    }
}

/// 校验并规范化 `YYYY-MM-DD` 本地日期串
pub fn normalize_date_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: u32 = trimmed[0..4].parse().ok()?;
    let month: u32 = trimmed[5..7].parse().ok()?;
    let day: u32 = trimmed[8..10].parse().ok()?;
    if !(1970..=2999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let max_day = match month {
        2 => {
            let leap = (year.is_multiple_of(4) && !year.is_multiple_of(100))
                || year.is_multiple_of(400);
            if leap {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if day > max_day {
        return None;
    }
    Some(trimmed.to_string())
}

/// 获取当前系统本地日历日期（`YYYY-MM-DD`）
#[cfg(windows)]
pub fn today_local_date_key() -> String {
    #[repr(C)]
    struct SystemTimeWin {
        w_year: u16,
        w_month: u16,
        w_day_of_week: u16,
        w_day: u16,
        w_hour: u16,
        w_minute: u16,
        w_second: u16,
        w_milliseconds: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(lp_system_time: *mut SystemTimeWin);
    }

    let mut st = SystemTimeWin {
        w_year: 0,
        w_month: 0,
        w_day_of_week: 0,
        w_day: 0,
        w_hour: 0,
        w_minute: 0,
        w_second: 0,
        w_milliseconds: 0,
    };
    // 仅向栈上私有结构体写入当前本地时间，无共享可变别名
    unsafe {
        GetLocalTime(&mut st);
    }
    format!("{:04}-{:02}-{:02}", st.w_year, st.w_month, st.w_day)
}

/// 非 Windows 环境兜底：按 UTC 天数换算 `YYYY-MM-DD`
#[cfg(not(windows))]
pub fn today_local_date_key() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let z = secs.div_euclid(86_400) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02}")
}

fn now_unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

/// 计算单角色亲密点数（与前端 `src/core/companion.ts` 公式严格同源）
pub fn calculate_bond_points(stats: &PetCompanionStats) -> u64 {
    let days = stats.active_dates.len() as u64;
    days.saturating_mul(15)
        .saturating_add(stats.interaction_count.saturating_mul(2))
        .saturating_add(stats.pat_count.saturating_mul(4))
        .saturating_add(stats.chat_turns.saturating_mul(6))
        .saturating_add(stats.focus_completed_count.saturating_mul(10))
        .saturating_add(stats.total_companion_minutes / 10)
}

/// 根据亲密点数解析 5 档亲密关系等级与称号（与前端 `src/core/companion.ts` 一致）
pub fn resolve_bond_level(points: u64) -> (u8, &'static str) {
    if points >= 1000 {
        (5, "挚友")
    } else if points >= 450 {
        (4, "信赖")
    } else if points >= 180 {
        (3, "默契")
    } else if points >= 50 {
        (2, "同行")
    } else {
        (1, "初识")
    }
}

/// 将单角色陪伴状态格式化为简短的 AI 系统提示词补充语境
pub fn format_bond_context_for_llm(stats: &PetCompanionStats) -> Option<String> {
    if stats.active_dates.is_empty()
        && stats.interaction_count == 0
        && stats.pat_count == 0
        && stats.chat_turns == 0
        && stats.focus_completed_count == 0
        && stats.total_companion_minutes == 0
    {
        return None;
    }
    let points = calculate_bond_points(stats);
    let (level, title) = resolve_bond_level(points);
    let days = stats.active_dates.len().max(1);
    Some(format!(
        "【陪伴默契参考】用户与你已相伴 {days} 天，当前处于「{title}（Lv.{level}）」阶段（累计互动 {} 次、摸头 {} 次、对话 {} 轮、完成专注 {} 次）。请用符合当前熟络程度的自然语气互动，不要生硬复述统计数字或系统术语。",
        stats.interaction_count,
        stats.pat_count,
        stats.chat_turns,
        stats.focus_completed_count
    ))
}

impl PetCompanionStats {
    /// 清洗日期列表（去重、过滤非法格式、升序排列）
    pub fn sanitized(mut self) -> Self {
        let mut valid_dates: Vec<String> = self
            .active_dates
            .into_iter()
            .filter_map(|item| normalize_date_key(&item))
            .collect();
        valid_dates.sort();
        valid_dates.dedup();
        if valid_dates.len() > MAX_ACTIVE_DATES_PER_PET {
            let excess = valid_dates.len() - MAX_ACTIVE_DATES_PER_PET;
            valid_dates.drain(0..excess);
        }
        self.active_dates = valid_dates;
        self
    }

    fn ensure_date(&mut self, date_key: &str) {
        if let Some(normalized) = normalize_date_key(date_key) {
            if self.active_dates.binary_search(&normalized).is_err() {
                self.active_dates.push(normalized);
                self.active_dates.sort();
                if self.active_dates.len() > MAX_ACTIVE_DATES_PER_PET {
                    let excess = self.active_dates.len() - MAX_ACTIVE_DATES_PER_PET;
                    self.active_dates.drain(0..excess);
                }
            }
        }
    }
}

impl CompanionProfile {
    /// 归一化整体陪伴档案，清理非法键与未注册/无效角色日期
    pub fn sanitized(mut self) -> Self {
        if self.schema_version < CURRENT_COMPANION_SCHEMA_VERSION {
            self.schema_version = CURRENT_COMPANION_SCHEMA_VERSION;
        }
        let raw_pets = std::mem::take(&mut self.pets);
        self.pets = raw_pets
            .into_iter()
            .filter_map(|(pet_id, stats)| {
                let trimmed = pet_id.trim();
                if trimmed.is_empty() {
                    return None;
                }
                Some((trimmed.to_string(), stats.sanitized()))
            })
            .collect();
        self
    }

    /// 在内存中应用一次陪伴事件并更新日期与活跃时间
    pub fn apply_event(
        &mut self,
        pet_id: &str,
        event: CompanionEventKind,
        amount: Option<u32>,
        date_key: Option<&str>,
        now_ms: i64,
    ) {
        let resolved_date = date_key
            .and_then(normalize_date_key)
            .unwrap_or_else(today_local_date_key);
        let entry = self.pets.entry(pet_id.to_string()).or_default();
        entry.ensure_date(&resolved_date);
        entry.last_active_at = Some(now_ms);

        match event {
            CompanionEventKind::TouchToday => {}
            CompanionEventKind::Interaction => {
                let delta = u64::from(amount.unwrap_or(1).clamp(1, 50));
                entry.interaction_count = entry.interaction_count.saturating_add(delta);
            }
            CompanionEventKind::HeadPat => {
                entry.pat_count = entry.pat_count.saturating_add(1);
            }
            CompanionEventKind::ChatTurn => {
                entry.chat_turns = entry.chat_turns.saturating_add(1);
            }
            CompanionEventKind::FocusCompleted => {
                entry.focus_completed_count = entry.focus_completed_count.saturating_add(1);
            }
            CompanionEventKind::CompanionMinutes => {
                let delta = u64::from(amount.unwrap_or(1).clamp(1, 60));
                entry.total_companion_minutes = entry.total_companion_minutes.saturating_add(delta);
            }
        }
    }
}

/// 解析本机陪伴档案存储路径（位于 `%APPDATA%\com.cymr.desktop-pet\`）
pub fn resolve_companion_profile_path(app: &AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| err.to_string())?;
    Ok(config_dir.join(COMPANION_PROFILE_FILE_NAME))
}

fn backup_corrupt_profile_file(path: &Path) -> Result<(), String> {
    let corrupt_path = path.with_file_name(CORRUPT_COMPANION_PROFILE_FILE_NAME);
    let _ = fs::remove_file(&corrupt_path);
    if fs::rename(path, &corrupt_path).is_ok() {
        return Ok(());
    }
    fs::copy(path, &corrupt_path)
        .map_err(|err| format!("备份损坏陪伴档案失败，已保留原文件：{err}"))?;
    fs::remove_file(path).map_err(|err| format!("移除损坏陪伴档案失败：{err}"))?;
    Ok(())
}

/// 从指定路径读取陪伴档案；不存在或损坏时安全备份并返回空档案
pub fn load_companion_profile_from_path(path: &Path) -> CompanionProfile {
    if !path.exists() {
        return CompanionProfile::default();
    }
    let Ok(meta) = fs::metadata(path) else {
        return CompanionProfile::default();
    };
    if meta.len() > MAX_COMPANION_FILE_BYTES {
        let _ = backup_corrupt_profile_file(path);
        return CompanionProfile::default();
    }
    let Ok(raw_bytes) = fs::read(path) else {
        return CompanionProfile::default();
    };
    let Ok(raw) = String::from_utf8(raw_bytes) else {
        let _ = backup_corrupt_profile_file(path);
        return CompanionProfile::default();
    };
    match serde_json::from_str::<CompanionProfile>(&raw) {
        Ok(parsed) => parsed.sanitized(),
        Err(_) => {
            let _ = backup_corrupt_profile_file(path);
            CompanionProfile::default()
        }
    }
}

/// 从磁盘配置目录读取陪伴档案
pub fn load_companion_profile_from_disk(app: &AppHandle) -> CompanionProfile {
    let Ok(path) = resolve_companion_profile_path(app) else {
        return CompanionProfile::default();
    };
    load_companion_profile_from_path(&path)
}

/// 通过同目录唯一临时文件 + `sync_all` + `rename` 将陪伴档案原子写入磁盘
pub fn save_companion_profile_to_path(
    path: &Path,
    profile: &CompanionProfile,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析陪伴档案父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;

    let serialized = serde_json::to_string_pretty(profile).map_err(|err| err.to_string())?;
    let seq = COMPANION_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!("{COMPANION_PROFILE_FILE_NAME}.tmp.{}.{seq}", std::process::id());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        file.write_all(serialized.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }
    Ok(())
}

/// 在写锁保护下变更、原子落盘并广播陪伴档案更新
fn mutate_and_save_companion_profile<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<CompanionProfileSnapshot, String>
where
    F: FnOnce(&mut CompanionProfile) -> Result<(), String>,
{
    let state = app.state::<CompanionState>();
    let path = resolve_companion_profile_path(app)?;

    let snapshot = {
        let _write_guard = match state.write_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut candidate = {
            let inner = match state.inner.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            inner.profile.clone()
        };
        mutator(&mut candidate)?;
        let sanitized = candidate.sanitized();
        save_companion_profile_to_path(&path, &sanitized)?;

        let mut inner = match state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        inner.profile = sanitized.clone();
        inner.revision = inner.revision.saturating_add(1);
        CompanionProfileSnapshot {
            profile: sanitized,
            revision: inner.revision,
        }
    };

    let _ = app.emit(COMPANION_PROFILE_EVENT, &snapshot);
    Ok(snapshot)
}

/// 在后端 AI 对话成功结束时静默计入一轮对话（磁盘异常不打断对话主链路）
pub(crate) fn record_chat_turn_internal(app: &AppHandle, pet_id: &str) {
    let trimmed = pet_id.trim();
    if !catalog::is_valid_pet_id(trimmed) {
        return;
    }
    let _ = mutate_and_save_companion_profile(app, |profile| {
        profile.apply_event(
            trimmed,
            CompanionEventKind::ChatTurn,
            None,
            None,
            now_unix_millis(),
        );
        Ok(())
    });
}

/// 获取全角色的陪伴档案与当前修订号
#[tauri::command]
pub(crate) fn get_companion_profile(
    window: WebviewWindow,
    state: State<'_, CompanionState>,
) -> Result<CompanionProfileSnapshot, String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    Ok(state.snapshot())
}

/// 记录一条陪伴事件并原子落盘后跨窗口广播
#[tauri::command]
pub(crate) fn record_companion_event(
    request: RecordCompanionEventRequest,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<CompanionProfileSnapshot, String> {
    ensure_window_label(&window, &["main", "settings", "chat"])?;
    let trimmed = request.pet_id.trim().to_string();
    if !catalog::is_valid_pet_id(&trimmed) {
        return Err(format!("未知角色 \"{trimmed}\"，无法记录陪伴档案"));
    }
    mutate_and_save_companion_profile(&app, |profile| {
        profile.apply_event(
            &trimmed,
            request.event,
            request.amount,
            request.date_key.as_deref(),
            now_unix_millis(),
        );
        Ok(())
    })
}

/// 清空指定角色或全部角色的陪伴档案（仅允许 `settings` 窗口显式操作）
#[tauri::command]
pub(crate) fn reset_companion_profile(
    pet_id: Option<String>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<CompanionProfileSnapshot, String> {
    ensure_window_label(&window, &["settings"])?;
    mutate_and_save_companion_profile(&app, |profile| {
        match pet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(target) => {
                if !catalog::is_valid_pet_id(target) {
                    return Err(format!("未知角色 \"{target}\"，无法清空陪伴档案"));
                }
                profile.pets.remove(target);
            }
            None => {
                profile.pets.clear();
            }
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::{
        calculate_bond_points, format_bond_context_for_llm, load_companion_profile_from_path,
        normalize_date_key, resolve_bond_level, save_companion_profile_to_path, CompanionEventKind,
        CompanionProfile, PetCompanionStats, CORRUPT_COMPANION_PROFILE_FILE_NAME,
    };
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_workspace(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("desktop-pet-companion-{tag}-{nanos}"))
    }

    #[test]
    fn bond_points_and_levels_match_thresholds() {
        assert_eq!(resolve_bond_level(0), (1, "初识"));
        assert_eq!(resolve_bond_level(49), (1, "初识"));
        assert_eq!(resolve_bond_level(50), (2, "同行"));
        assert_eq!(resolve_bond_level(179), (2, "同行"));
        assert_eq!(resolve_bond_level(180), (3, "默契"));
        assert_eq!(resolve_bond_level(449), (3, "默契"));
        assert_eq!(resolve_bond_level(450), (4, "信赖"));
        assert_eq!(resolve_bond_level(999), (4, "信赖"));
        assert_eq!(resolve_bond_level(1000), (5, "挚友"));

        let stats = PetCompanionStats {
            active_dates: vec!["2026-12-15".to_string(), "2026-12-16".to_string()],
            interaction_count: 10,
            pat_count: 5,
            chat_turns: 4,
            focus_completed_count: 2,
            total_companion_minutes: 35,
            last_active_at: Some(1_700_000_000_000),
        };
        // 2*15 + 10*2 + 5*4 + 4*6 + 2*10 + 3 = 30 + 20 + 20 + 24 + 20 + 3 = 117
        assert_eq!(calculate_bond_points(&stats), 117);
        assert_eq!(resolve_bond_level(calculate_bond_points(&stats)), (2, "同行"));
    }

    #[test]
    fn apply_event_dedupes_dates_and_clamps_amounts() {
        let mut profile = CompanionProfile::default();
        profile.apply_event(
            "hutao",
            CompanionEventKind::TouchToday,
            None,
            Some("2026-12-15"),
            100,
        );
        profile.apply_event(
            "hutao",
            CompanionEventKind::TouchToday,
            None,
            Some("2026-12-15"),
            200,
        );
        profile.apply_event(
            "hutao",
            CompanionEventKind::Interaction,
            Some(999),
            Some("2026-12-16"),
            300,
        );
        profile.apply_event("hutao", CompanionEventKind::HeadPat, None, None, 400);
        profile.apply_event("hutao", CompanionEventKind::ChatTurn, None, None, 500);
        profile.apply_event("hutao", CompanionEventKind::FocusCompleted, None, None, 600);
        profile.apply_event(
            "hutao",
            CompanionEventKind::CompanionMinutes,
            Some(120),
            None,
            700,
        );

        let stats = profile.pets.get("hutao").expect("应创建胡桃档案");
        assert!(stats.active_dates.contains(&"2026-12-15".to_string()));
        assert!(stats.active_dates.contains(&"2026-12-16".to_string()));
        assert_eq!(
            stats
                .active_dates
                .iter()
                .filter(|d| d.as_str() == "2026-12-15")
                .count(),
            1
        );
        assert_eq!(stats.interaction_count, 50);
        assert_eq!(stats.pat_count, 1);
        assert_eq!(stats.chat_turns, 1);
        assert_eq!(stats.focus_completed_count, 1);
        assert_eq!(stats.total_companion_minutes, 60);
        assert_eq!(stats.last_active_at, Some(700));
    }

    #[test]
    fn normalize_date_key_validates_calendar_dates() {
        assert_eq!(
            normalize_date_key(" 2024-02-29 "),
            Some("2024-02-29".to_string())
        );
        assert_eq!(normalize_date_key("2025-02-29"), None);
        assert_eq!(normalize_date_key("2026-13-01"), None);
        assert_eq!(normalize_date_key("2026-12-16T00:00"), None);
    }

    #[test]
    fn companion_profile_roundtrip_and_corrupt_backup() {
        let dir = temp_workspace("roundtrip");
        let path = dir.join("companion_profile.json");

        let mut profile = CompanionProfile::default();
        profile.apply_event(
            "hiyuki",
            CompanionEventKind::HeadPat,
            None,
            Some("2026-12-16"),
            1000,
        );
        save_companion_profile_to_path(&path, &profile).expect("原子保存陪伴档案失败");
        let loaded = load_companion_profile_from_path(&path);
        assert_eq!(loaded, profile);

        fs::write(&path, "{broken-json").expect("写入损坏档案失败");
        let fallback = load_companion_profile_from_path(&path);
        assert_eq!(fallback, CompanionProfile::default());
        assert!(dir.join(CORRUPT_COMPANION_PROFILE_FILE_NAME).is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn format_bond_context_for_llm_skips_empty_and_formats_active_stats() {
        let empty = PetCompanionStats::default();
        assert_eq!(format_bond_context_for_llm(&empty), None);

        let active = PetCompanionStats {
            active_dates: vec!["2026-12-16".to_string()],
            interaction_count: 8,
            pat_count: 3,
            chat_turns: 5,
            focus_completed_count: 1,
            total_companion_minutes: 25,
            last_active_at: Some(1000),
        };
        let formatted = format_bond_context_for_llm(&active).expect("活跃档案应生成语境参考");
        assert!(formatted.contains("已相伴 1 天"));
        assert!(formatted.contains("同行（Lv.2）"));
    }
}

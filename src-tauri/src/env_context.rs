//! 系统环境联动（第二阶段）：Windows 原生 SMTC 放歌律动 + 前景应用情境感知
//!
//! 隐私与性能约束：
//! - 严格仅在各自设置开关开启且未触发全屏游戏免打扰时工作；双开关均关闭时跳过一切系统 API 调用；
//! - 前景应用仅读取进程基名（`.exe`），**绝不调用 `GetWindowTextW` 读取窗口标题**，
//!   纯内存分类为 `coding | office | creative | media`，绝不落盘、绝不发送给 AI；
//! - 独立低频后台线程（约 1500ms/次）承载 WinRT 与 Win32 采样，不进入 60ms 热区轮询，避免阻塞光标穿透判定。

use std::sync::atomic::Ordering;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::{ensure_window_label, PetWindowState, APP_EXITING};

/// 后台系统环境采样周期（毫秒）
const ENV_CONTEXT_POLL_INTERVAL_MS: u64 = 1_500;
/// 曲目标题最大字符长度
const MAX_MEDIA_TITLE_CHARS: usize = 64;
/// 歌手名最大字符长度
const MAX_MEDIA_ARTIST_CHARS: usize = 48;

/// 当前本机媒体播放状态快照（纯内存）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPlaybackSnapshot {
    pub playing: bool,
    pub title: String,
    pub artist: String,
}

/// 推向前端的系统环境联动实时快照（纯内存）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvContextSnapshot {
    pub media: MediaPlaybackSnapshot,
    pub foreground_category: Option<String>,
}

/// 全局环境联动运行态缓存与即时唤醒句柄
#[derive(Default)]
pub struct EnvContextState {
    snapshot: Mutex<EnvContextSnapshot>,
    wake: (Mutex<u64>, Condvar),
}

impl EnvContextState {
    /// 读取最近一次计算好的有效环境快照
    pub fn snapshot(&self) -> EnvContextSnapshot {
        let guard = match self.snapshot.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.clone()
    }

    /// 写入新快照；仅在相对上次发生变化时返回 `true`，避免重复广播事件
    pub(crate) fn replace_if_changed(&self, next: EnvContextSnapshot) -> bool {
        let mut guard = match self.snapshot.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *guard == next {
            return false;
        }
        *guard = next;
        true
    }

    /// 在设置提交后唤醒后台采样线程立即重算（如关停功能时秒级清空）
    pub fn notify_refresh(&self) {
        let (lock, cvar) = &self.wake;
        let mut gen = match lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        *gen = gen.wrapping_add(1);
        cvar.notify_all();
    }

    fn wait_interval_or_wake(&self, seen_gen: &mut u64, timeout: Duration) {
        let (lock, cvar) = &self.wake;
        let guard = match lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *guard != *seen_gen {
            *seen_gen = *guard;
            return;
        }
        let (after, _) = match cvar.wait_timeout(guard, timeout) {
            Ok(res) => res,
            Err(poisoned) => poisoned.into_inner(),
        };
        *seen_gen = *after;
    }
}

/// 提取可执行文件完整路径中的末段文件名并转为小写（兼容 Windows `\` 与 POSIX `/` 分隔符）
pub fn extract_process_basename(full_path: &str) -> Option<String> {
    let trimmed = full_path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let basename = trimmed
        .rsplit(['\\', '/'])
        .next()
        .map(str::trim)
        .unwrap_or("");
    if basename.is_empty() {
        return None;
    }
    Some(basename.to_ascii_lowercase())
}

/// 将小写的进程基名分类为内置四大陪伴场景；自身进程与 Windows 系统外壳进程一律排除
pub fn classify_foreground_process(basename: &str) -> Option<&'static str> {
    let normalized = basename.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }

    // 显式排除桌宠自身与系统常驻外壳/任务栏/锁屏宿主
    if matches!(
        normalized.as_str(),
        "desktop-pet.exe"
            | "explorer.exe"
            | "searchhost.exe"
            | "shellexperiencehost.exe"
            | "startmenuexperiencehost.exe"
            | "taskmgr.exe"
            | "lockapp.exe"
            | "applicationframehost.exe"
            | "dwm.exe"
    ) {
        return None;
    }

    if matches!(
        normalized.as_str(),
        "code.exe"
            | "cursor.exe"
            | "windsurf.exe"
            | "devenv.exe"
            | "idea64.exe"
            | "clion64.exe"
            | "pycharm64.exe"
            | "webstorm64.exe"
            | "goland64.exe"
            | "rider64.exe"
            | "rustrover64.exe"
            | "androidstudio64.exe"
            | "sublime_text.exe"
            | "notepad++.exe"
            | "nvim.exe"
            | "wt.exe"
            | "windowsterminal.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "cmd.exe"
            | "orca.exe"
            | "zed.exe"
            | "trae.exe"
    ) {
        return Some("coding");
    }

    if matches!(
        normalized.as_str(),
        "winword.exe"
            | "excel.exe"
            | "powerpnt.exe"
            | "wps.exe"
            | "et.exe"
            | "wpp.exe"
            | "onenote.exe"
            | "notion.exe"
            | "obsidian.exe"
            | "typora.exe"
            | "feishu.exe"
            | "lark.exe"
            | "dingtalk.exe"
            | "wechat.exe"
            | "wecom.exe"
            | "wxwork.exe"
            | "teams.exe"
            | "ms-teams.exe"
            | "slack.exe"
            | "acrobat.exe"
            | "acrord32.exe"
            | "foxitpdfreader.exe"
            | "sumatrapdf.exe"
    ) {
        return Some("office");
    }

    if matches!(
        normalized.as_str(),
        "photoshop.exe"
            | "illustrator.exe"
            | "afterfx.exe"
            | "premiere pro.exe"
            | "adobe premiere pro.exe"
            | "indesign.exe"
            | "lightroom.exe"
            | "figma.exe"
            | "blender.exe"
            | "clipstudiopaint.exe"
            | "sai2.exe"
            | "krita.exe"
            | "gimp-2.10.exe"
            | "gimp-3.exe"
            | "davinci resolve.exe"
            | "resolve.exe"
            | "jianyingpro.exe"
            | "capcut.exe"
            | "obs64.exe"
            | "aseprite.exe"
            | "c4d.exe"
            | "cinema 4d.exe"
            | "unity.exe"
            | "unrealeditor.exe"
            | "godot.exe"
            | "audacity.exe"
            | "fl64.exe"
            | "ableton live.exe"
    ) {
        return Some("creative");
    }

    if matches!(
        normalized.as_str(),
        "chrome.exe"
            | "msedge.exe"
            | "firefox.exe"
            | "brave.exe"
            | "opera.exe"
            | "arc.exe"
            | "vivaldi.exe"
            | "bilibili.exe"
            | "potplayermini64.exe"
            | "potplayermini.exe"
            | "vlc.exe"
            | "mpv.exe"
            | "cloudmusic.exe"
            | "qqmusic.exe"
            | "kugou.exe"
            | "spotify.exe"
            | "applemusic.exe"
            | "foobar2000.exe"
            | "musicbee.exe"
            | "qqlive.exe"
            | "iqiyi.exe"
            | "youku.exe"
    ) {
        return Some("media");
    }

    None
}

/// 清洗 SMTC 歌名/歌手文本：剥离换行与控制字符、压平连续空白并按 Unicode 字符截断
pub fn sanitize_media_text(raw: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let cleaned = raw
        .split_whitespace()
        .map(|part| {
            part.chars()
                .filter(|ch| !ch.is_control())
                .collect::<String>()
        })
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    let total_chars = cleaned.chars().count();
    if total_chars <= max_chars {
        return cleaned;
    }
    if max_chars <= 1 {
        return cleaned.chars().take(max_chars).collect();
    }
    let prefix: String = cleaned.chars().take(max_chars - 1).collect();
    format!("{prefix}…")
}

/// 根据开关状态与全屏游戏抑制计算最终对外生效的环境快照
pub fn compute_effective_snapshot(
    raw_media: MediaPlaybackSnapshot,
    raw_category: Option<&str>,
    music_enabled: bool,
    foreground_enabled: bool,
    game_fullscreen_active: bool,
) -> EnvContextSnapshot {
    if game_fullscreen_active {
        return EnvContextSnapshot::default();
    }
    let media = if music_enabled && raw_media.playing {
        MediaPlaybackSnapshot {
            playing: true,
            title: sanitize_media_text(&raw_media.title, MAX_MEDIA_TITLE_CHARS),
            artist: sanitize_media_text(&raw_media.artist, MAX_MEDIA_ARTIST_CHARS),
        }
    } else {
        MediaPlaybackSnapshot::default()
    };
    let foreground_category = if foreground_enabled {
        raw_category.map(str::to_string)
    } else {
        None
    };
    EnvContextSnapshot {
        media,
        foreground_category,
    }
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;

    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    use super::{classify_foreground_process, extract_process_basename, MediaPlaybackSnapshot};

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdwprocessid: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            dwdesiredaccess: u32,
            binherithandle: i32,
            dwprocessid: u32,
        ) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            hprocess: *mut c_void,
            dwflags: u32,
            lpexename: *mut u16,
            lpdwsize: *mut u32,
        ) -> i32;
        fn CloseHandle(hobject: *mut c_void) -> i32;
    }

    /// 进程句柄 RAII 守卫，确保所有分支退出均释放 Win32 HANDLE
    struct OwnedHandle(*mut c_void);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    /// 后台线程 COM 套间守卫：仅当本次 `CoInitializeEx` 实际建立引用时在退出时配对反初始化
    pub(super) struct ComApartmentGuard {
        should_uninitialize: bool,
    }

    impl ComApartmentGuard {
        pub(super) fn init_mta() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self {
                should_uninitialize: hr.is_ok(),
            }
        }
    }

    impl Drop for ComApartmentGuard {
        fn drop(&mut self) {
            if self.should_uninitialize {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    /// 仅通过进程 ID 查询可执行文件路径末段基名并分类（不接触任何窗口标题）
    pub(super) fn query_foreground_category() -> Option<&'static str> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() || IsIconic(hwnd) != 0 {
                return None;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return None;
            }
            let handle = OwnedHandle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
            if handle.0.is_null() {
                return None;
            }
            let mut buffer = vec![0u16; 1024];
            let mut len = buffer.len() as u32;
            if QueryFullProcessImageNameW(handle.0, 0, buffer.as_mut_ptr(), &mut len) == 0
                || len == 0
            {
                return None;
            }
            let path = String::from_utf16_lossy(&buffer[..len as usize]);
            let basename = extract_process_basename(&path)?;
            classify_foreground_process(&basename)
        }
    }

    /// 通过 Windows 原生 SMTC 异步获取当前活动媒体会话播放态与曲目元信息
    pub(super) fn query_smtc_media(
        cached_manager: &mut Option<GlobalSystemMediaTransportControlsSessionManager>,
    ) -> MediaPlaybackSnapshot {
        if cached_manager.is_none() {
            let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
                return MediaPlaybackSnapshot::default();
            };
            let Ok(manager) = op.join() else {
                return MediaPlaybackSnapshot::default();
            };
            *cached_manager = Some(manager);
        }

        let Some(manager) = cached_manager.as_ref() else {
            return MediaPlaybackSnapshot::default();
        };

        let session = match manager.GetCurrentSession() {
            Ok(session) => session,
            Err(err) => {
                // 无播放会话时 WinRT 返回空指针（HRESULT == 0），属常态不应清空管理器；
                // 仅当真实 COM/RPC 异常（code != 0）时重建 SMTC 会话管理器连接。
                if err.code().0 != 0 {
                    *cached_manager = None;
                }
                return MediaPlaybackSnapshot::default();
            }
        };

        let Ok(playback_info) = session.GetPlaybackInfo() else {
            return MediaPlaybackSnapshot::default();
        };
        let Ok(status) = playback_info.PlaybackStatus() else {
            return MediaPlaybackSnapshot::default();
        };
        if status != GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
            return MediaPlaybackSnapshot::default();
        }

        let (title, artist) = match session
            .TryGetMediaPropertiesAsync()
            .and_then(|op| op.join())
        {
            Ok(props) => {
                let title = props
                    .Title()
                    .map(|value| value.to_string_lossy())
                    .unwrap_or_default();
                let artist = props
                    .Artist()
                    .map(|value| value.to_string_lossy())
                    .unwrap_or_default();
                (title, artist)
            }
            Err(_) => (String::new(), String::new()),
        };

        MediaPlaybackSnapshot {
            playing: true,
            title,
            artist,
        }
    }
}

#[cfg(not(windows))]
mod win32 {
    use super::MediaPlaybackSnapshot;

    pub(super) struct ComApartmentGuard;

    impl ComApartmentGuard {
        pub(super) fn init_mta() -> Self {
            Self
        }
    }

    pub(super) fn query_foreground_category() -> Option<&'static str> {
        None
    }

    pub(super) fn query_smtc_media(_cached: &mut Option<()>) -> MediaPlaybackSnapshot {
        MediaPlaybackSnapshot::default()
    }
}

/// 启动独立的低频系统环境感知轮询线程（绝不挂载到 60ms 热区线程）
pub(crate) fn start_env_context_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let _com_guard = win32::ComApartmentGuard::init_mta();
        #[cfg(windows)]
        let mut smtc_manager: Option<
            windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager,
        > = None;
        #[cfg(not(windows))]
        let mut smtc_manager: Option<()> = None;

        let mut seen_wake_gen: u64 = 0;

        loop {
            if APP_EXITING.load(Ordering::SeqCst) {
                break;
            }

            let env_state = app.state::<EnvContextState>();
            let (music_enabled, fg_enabled, game_fullscreen_active) = {
                let pet_state = app.state::<PetWindowState>();
                let guard = match pet_state.inner.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                (
                    guard.settings.context.music_rhythm_enabled,
                    guard.settings.context.foreground_awareness_enabled,
                    guard.game_fullscreen_active,
                )
            };

            let next = if (!music_enabled && !fg_enabled) || game_fullscreen_active {
                // 双开关关闭或全屏游戏免打扰期彻底跳过一切系统采样
                EnvContextSnapshot::default()
            } else {
                let raw_media = if music_enabled {
                    win32::query_smtc_media(&mut smtc_manager)
                } else {
                    MediaPlaybackSnapshot::default()
                };
                let raw_category = if fg_enabled {
                    win32::query_foreground_category()
                } else {
                    None
                };
                compute_effective_snapshot(
                    raw_media,
                    raw_category,
                    music_enabled,
                    fg_enabled,
                    game_fullscreen_active,
                )
            };

            if env_state.replace_if_changed(next.clone()) {
                let _ = app.emit_to("main", "pet:env-context-changed", &next);
                let _ = app.emit_to("settings", "pet:env-context-changed", &next);
            }

            env_state.wait_interval_or_wake(
                &mut seen_wake_gen,
                Duration::from_millis(ENV_CONTEXT_POLL_INTERVAL_MS),
            );
        }
    });
}

/// 读取当前内存中的系统环境感知快照（仅主窗与设置窗可调用）
#[tauri::command]
pub(crate) fn get_env_context_snapshot(
    window: WebviewWindow,
    pet_state: State<'_, PetWindowState>,
    env_state: State<'_, EnvContextState>,
) -> Result<EnvContextSnapshot, String> {
    ensure_window_label(&window, &["main", "settings"])?;
    let (music_enabled, fg_enabled, game_fullscreen_active) = {
        let guard = match pet_state.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (
            guard.settings.context.music_rhythm_enabled,
            guard.settings.context.foreground_awareness_enabled,
            guard.game_fullscreen_active,
        )
    };
    if (!music_enabled && !fg_enabled) || game_fullscreen_active {
        return Ok(EnvContextSnapshot::default());
    }
    let snapshot = env_state.snapshot();
    Ok(compute_effective_snapshot(
        snapshot.media,
        snapshot.foreground_category.as_deref(),
        music_enabled,
        fg_enabled,
        game_fullscreen_active,
    ))
}

#[cfg(test)]
mod tests {
    use super::{
        classify_foreground_process, compute_effective_snapshot, extract_process_basename,
        sanitize_media_text, MediaPlaybackSnapshot,
    };

    #[test]
    fn extract_process_basename_handles_windows_and_posix_paths() {
        assert_eq!(
            extract_process_basename(r"C:\Program Files\Microsoft VS Code\Code.exe").as_deref(),
            Some("code.exe")
        );
        assert_eq!(
            extract_process_basename(r#"  "C:\Tools\Cursor\Cursor.EXE"  "#).as_deref(),
            Some("cursor.exe")
        );
        assert_eq!(
            extract_process_basename("/usr/bin/Orca").as_deref(),
            Some("orca")
        );
        assert_eq!(extract_process_basename("   "), None);
    }

    #[test]
    fn classify_foreground_process_covers_four_categories_and_exclusions() {
        assert_eq!(classify_foreground_process("Code.exe"), Some("coding"));
        assert_eq!(classify_foreground_process("rustrover64.exe"), Some("coding"));
        assert_eq!(classify_foreground_process("WINWORD.EXE"), Some("office"));
        assert_eq!(classify_foreground_process("obsidian.exe"), Some("office"));
        assert_eq!(classify_foreground_process("Figma.exe"), Some("creative"));
        assert_eq!(classify_foreground_process("blender.exe"), Some("creative"));
        assert_eq!(classify_foreground_process("cloudmusic.exe"), Some("media"));
        assert_eq!(classify_foreground_process("msedge.exe"), Some("media"));

        // 自身进程与系统常驻宿主进程必须被排除
        for excluded in [
            "desktop-pet.exe",
            "explorer.exe",
            "SearchHost.exe",
            "Taskmgr.exe",
            "LockApp.exe",
            "unknown-random-app.exe",
        ] {
            assert_eq!(classify_foreground_process(excluded), None);
        }
    }

    #[test]
    fn sanitize_media_text_cleans_whitespace_controls_and_truncates() {
        assert_eq!(
            sanitize_media_text("  夜曲\n\t—   周杰伦\u{0007}  ", 32),
            "夜曲 — 周杰伦"
        );
        assert_eq!(sanitize_media_text("1234567890", 5), "1234…");
        assert_eq!(sanitize_media_text("曲目ABCDE", 4), "曲目A…");
    }

    #[test]
    fn compute_effective_snapshot_respects_toggles_and_fullscreen_game() {
        let playing_media = MediaPlaybackSnapshot {
            playing: true,
            title: "  晴天\n ".to_string(),
            artist: " 周杰伦 ".to_string(),
        };

        let all_on = compute_effective_snapshot(
            playing_media.clone(),
            Some("coding"),
            true,
            true,
            false,
        );
        assert!(all_on.media.playing);
        assert_eq!(all_on.media.title, "晴天");
        assert_eq!(all_on.media.artist, "周杰伦");
        assert_eq!(all_on.foreground_category.as_deref(), Some("coding"));

        let music_off = compute_effective_snapshot(
            playing_media.clone(),
            Some("office"),
            false,
            true,
            false,
        );
        assert!(!music_off.media.playing);
        assert!(music_off.media.title.is_empty());
        assert_eq!(music_off.foreground_category.as_deref(), Some("office"));

        let fg_off = compute_effective_snapshot(
            playing_media.clone(),
            Some("coding"),
            true,
            false,
            false,
        );
        assert!(fg_off.media.playing);
        assert_eq!(fg_off.foreground_category, None);

        let game_active =
            compute_effective_snapshot(playing_media, Some("coding"), true, true, true);
        assert!(!game_active.media.playing);
        assert_eq!(game_active.foreground_category, None);
    }
}

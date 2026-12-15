import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RECENT_CHANGELOG_RELEASES } from "../../../core/aboutChangelog";
import type {
  AboutLinkTarget,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  AppUpdateStateSnapshot,
  AppUpdateTrigger,
} from "../../../core/types";
import {
  checkAppUpdate,
  downloadAppUpdate,
  getAppUpdateState,
  launchDownloadedUpdate,
  listenAppUpdateState,
  listenUpdateDownloadProgress,
  mergeUpdateSnapshotWithLiveProgress,
  openAboutLink,
} from "../../../core/windowController";
import { SettingSwitch } from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

const STAR_BANNER_DISMISSED_KEY = "desktop-pet.about.star-banner-dismissed";
const AUTO_DOWNLOAD_HELP_TEXT =
  "启动程序时在后台静默检查并在发现新版本时自动下载安装包到本地（不自动强制安装）";

export interface AboutPanelProps {
  highlightedSettingId?: string | null;
}

function readStarBannerDismissed(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(STAR_BANNER_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function persistStarBannerDismissed(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STAR_BANNER_DISMISSED_KEY, "1");
  } catch {
    // 忽略浏览器存储受限异常
  }
}

function formatVersionLabel(rawVersion: string): string {
  const trimmed = rawVersion.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.startsWith("v") || trimmed.startsWith("V")
    ? `v${trimmed.slice(1)}`
    : `v${trimmed}`;
}

function formatReleaseDate(publishedAt: string | null): string | null {
  if (!publishedAt) {
    return null;
  }
  const timestamp = Date.parse(publishedAt);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatAssetSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getChangelogSectionToneClass(heading: string): string {
  if (heading === "新增") {
    return "is-added";
  }
  if (heading === "变更") {
    return "is-changed";
  }
  if (heading === "修复") {
    return "is-fixed";
  }
  if (heading === "移除") {
    return "is-removed";
  }
  return "";
}

/** 忠实还原 src-tauri/icons/icon.svg 的内联矢量应用徽标（避免在渲染层引入 PNG） */
function AppBrandIcon() {
  return (
    <svg
      className="about-brand-icon"
      viewBox="48 48 928 928"
      width={46}
      height={46}
      aria-hidden="true"
    >
      <defs>
        <radialGradient
          id="about-icon-space"
          cx=".46"
          cy=".39"
          r=".72"
          gradientUnits="objectBoundingBox"
        >
          <stop stopColor="#2B3458" />
          <stop offset=".58" stopColor="#1E263D" />
          <stop offset="1" stopColor="#141824" />
        </radialGradient>
        <linearGradient id="about-icon-rim" x2=".23" y2="1">
          <stop stopColor="#F3F2FF" stopOpacity=".46" />
          <stop offset=".45" stopColor="#BBCBF2" stopOpacity=".12" />
          <stop offset="1" stopColor="#0C0F1A" stopOpacity=".8" />
        </linearGradient>
        <linearGradient id="about-icon-coat" x1=".36" y1=".2" x2=".6" y2="1">
          <stop stopColor="#FFFFFF" />
          <stop offset=".54" stopColor="#FFFCFA" />
          <stop offset=".85" stopColor="#F5F6FF" />
          <stop offset="1" stopColor="#EEF2FF" />
        </linearGradient>
        <linearGradient id="about-icon-pearl" x2=".35" y2="1">
          <stop stopColor="#FFE8E1" />
          <stop offset="1" stopColor="#F4E2EF" />
        </linearGradient>
        <linearGradient id="about-icon-star" x1=".2" y1=".1" x2=".75" y2="1">
          <stop stopColor="#FF7CA3" />
          <stop offset=".5" stopColor="#FF9896" />
          <stop offset="1" stopColor="#FFB86C" />
        </linearGradient>
        <radialGradient id="about-icon-stardust">
          <stop stopColor="#D3B9E9" stopOpacity=".36" />
          <stop offset="1" stopColor="#A9B0E5" stopOpacity="0" />
        </radialGradient>
        <path
          id="about-icon-badge"
          d="M512 64 C720 64 815 65 890 139 S960 314 960 512 S963 810 888 885 S712 960 512 960 S211 963 137 889 S64 714 64 512 S63 212 137 138 S306 64 512 64Z"
        />
      </defs>
      <use href="#about-icon-badge" fill="url(#about-icon-space)" />
      <use
        href="#about-icon-badge"
        transform="translate(4 4) scale(.9921875)"
        fill="none"
        stroke="url(#about-icon-rim)"
        strokeWidth="4"
      />
      <ellipse cx="491" cy="805" rx="178" ry="20" fill="url(#about-icon-stardust)" />

      <path
        fill="url(#about-icon-coat)"
        d="M260 444
          C248 410 239 370 245 333 C250 300 268 279 294 282
          C323 285 350 317 370 350 C418 327 467 320 518 325
          C533 292 554 258 581 250 C609 241 630 261 640 293
          C649 323 647 353 642 382 C685 415 711 462 718 515
          C721 539 720 565 715 587 C744 586 768 570 784 543
          C790 532 802 535 807 550 C827 613 796 673 739 699
          C707 714 679 716 652 714 C633 739 612 758 591 765
          C570 772 555 762 551 746 C506 755 459 753 424 745
          C409 767 387 779 367 774 C344 768 336 749 336 726
          C277 704 238 658 224 603 C210 546 225 489 260 444Z"
      />
      <g fill="url(#about-icon-pearl)">
        <path d="M268 354 C265 330 273 311 285 310 C301 308 325 332 337 354 C315 365 298 377 281 393 C275 381 270 368 268 354Z" />
        <path d="M552 324 C563 297 577 278 588 278 C603 278 613 306 614 339 C594 331 573 326 552 324Z" />
      </g>
      <path
        fill="#DDE4FC"
        opacity=".72"
        d="M682 643 C720 646 753 626 767 600 C765 629 736 660 705 665 C691 668 679 662 675 655 Q672 645 682 643Z"
      />

      <g transform="rotate(-5 450 545)">
        <g fill="#FF8EA8" opacity=".73">
          <ellipse cx="293" cy="584" rx="32" ry="17" />
          <ellipse cx="593" cy="584" rx="34" ry="17" />
        </g>
        <g fill="#1B2138">
          <ellipse cx="352" cy="533" rx="34" ry="48" />
          <ellipse cx="535" cy="533" rx="36" ry="49" />
        </g>
        <g fill="white">
          <ellipse cx="343" cy="515" rx="11" ry="13" />
          <circle cx="365" cy="547" r="5" />
          <ellipse cx="525" cy="514" rx="12" ry="14" />
          <circle cx="549" cy="547" r="5" />
        </g>
        <path
          d="M421 574 C430 596 455 599 470 573"
          fill="none"
          stroke="#1B2138"
          strokeWidth="13"
          strokeLinecap="round"
        />
      </g>

      <g transform="rotate(12 682 355)">
        <path
          fill="url(#about-icon-star)"
          stroke="#30283D"
          strokeWidth="9"
          strokeLinejoin="round"
          d="M682 253 C691 253 692 303 711 324 C727 341 773 345 773 354 C773 363 728 369 711 387 C694 406 691 454 682 454 C673 454 670 407 652 388 C634 369 592 364 592 355 C592 346 636 341 653 322 C671 302 673 253 682 253Z"
        />
        <path
          d="M681 275 Q685 336 701 349 L682 355 L661 350 Q676 336 681 275Z"
          fill="#FFE0C8"
          opacity=".83"
        />
        <path
          d="M682 355 L703 361 Q689 379 682 424Z"
          fill="#FFE2B7"
          opacity=".68"
        />
      </g>
      <g>
        <rect x="667" y="778" width="16" height="16" rx="3" fill="#AB93B9" />
        <rect x="706" y="747" width="25" height="25" rx="4" fill="#F49CAC" />
        <rect x="754" y="705" width="34" height="34" rx="5" fill="#FFBF88" />
      </g>
    </svg>
  );
}

/** 「关于」工作区面板（品牌信息、更新检查、快捷链接、Star 提示与应用内近期更新弹窗） */
export function AboutPanel({ highlightedSettingId = null }: AboutPanelProps) {
  const { settings, appVersion, isPreviewMode } = useSettingsState();
  const { updateSettings, showToast } = useSettingsActions();

  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<AppUpdateCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<AppUpdateDownloadProgress | null>(null);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [downloadedAssetName, setDownloadedAssetName] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [updateTrigger, setUpdateTrigger] = useState<AppUpdateTrigger | null>(null);
  const [starDismissed, setStarDismissed] = useState<boolean>(() =>
    readStarBannerDismissed()
  );
  const [changelogOpen, setChangelogOpen] = useState(false);

  const mountedRef = useRef(true);
  const checkingRef = useRef(checking);
  checkingRef.current = checking;
  const downloadingRef = useRef(downloading);
  downloadingRef.current = downloading;
  const downloadedPathRef = useRef(downloadedPath);
  downloadedPathRef.current = downloadedPath;
  const inFlightCheckRef = useRef(false);
  const inFlightDownloadRef = useRef(false);
  // 标记是否已收到权威状态快照或人工触发操作，防止挂载时的初始快照回包倒灌覆盖新状态
  const hasSyncedInitialStateRef = useRef(false);
  // 记录挂载期间早于初始快照回包到达的实时下载进度，避免水合时字节数向旧快照回退
  const latestLiveProgressRef = useRef<AppUpdateDownloadProgress | null>(null);
  const autoDownloadEnabledRef = useRef(settings.autoDownloadUpdates);
  autoDownloadEnabledRef.current = settings.autoDownloadUpdates;
  const recentBtnRef = useRef<HTMLButtonElement | null>(null);
  const modalCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasChangelogOpenRef = useRef(false);

  const helpTooltipId = useId();
  const changelogTitleId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** 将后端（或预览模式）下发的完整更新状态快照同步到面板局部状态 */
  const applyUpdateStateSnapshot = useCallback((snapshot: AppUpdateStateSnapshot) => {
    checkingRef.current = snapshot.checking;
    downloadingRef.current = snapshot.downloading;
    downloadedPathRef.current = snapshot.downloadedPath;
    setChecking(snapshot.checking);
    setUpdateResult(snapshot.checkResult);
    setCheckError(snapshot.checkError);
    setDownloading(snapshot.downloading);
    setDownloadProgress(snapshot.downloadProgress);
    setDownloadedPath(snapshot.downloadedPath);
    setDownloadedAssetName(snapshot.downloadedAssetName);
    setDownloadError(snapshot.downloadError);
    setUpdateTrigger(snapshot.trigger);
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenProgress: (() => void) | null = null;
    let unlistenState: (() => void) | null = null;

    void listenUpdateDownloadProgress((progress) => {
      if (!active || !mountedRef.current) {
        return;
      }
      // 注意：节流进度事件不含 checkResult / trigger，不能阻塞后续 getAppUpdateState 初始水合
      latestLiveProgressRef.current = progress;
      setDownloadProgress(progress);
      if (progress.status === "completed" && progress.filePath) {
        downloadingRef.current = false;
        downloadedPathRef.current = progress.filePath;
        setDownloading(false);
        setDownloadedPath(progress.filePath);
        setDownloadedAssetName(progress.assetName);
        setDownloadError(null);
      } else if (progress.status === "error" && progress.error) {
        downloadingRef.current = false;
        setDownloading(false);
        setDownloadError(progress.error);
      }
    }).then((fn) => {
      if (!active) {
        fn();
        return;
      }
      unlistenProgress = fn;
    });

    void listenAppUpdateState((snapshot) => {
      if (!active || !mountedRef.current) {
        return;
      }
      hasSyncedInitialStateRef.current = true;
      latestLiveProgressRef.current = snapshot.downloadProgress;
      applyUpdateStateSnapshot(snapshot);
    }).then((fn) => {
      if (!active) {
        fn();
        return;
      }
      unlistenState = fn;
    });

    // 挂载或切换回关于页时主动水合一次状态，立即展示后台检查/下载进度或已就绪安装包
    void getAppUpdateState()
      .then((snapshot) => {
        if (!active || !mountedRef.current || hasSyncedInitialStateRef.current) {
          return;
        }
        hasSyncedInitialStateRef.current = true;
        const merged = mergeUpdateSnapshotWithLiveProgress(
          snapshot,
          latestLiveProgressRef.current
        );
        latestLiveProgressRef.current = merged.downloadProgress;
        applyUpdateStateSnapshot(merged);
      })
      .catch(() => {
        // 状态读取异常时保持默认空白态，不影响用户手动触发检查更新
      });

    return () => {
      active = false;
      unlistenProgress?.();
      unlistenState?.();
    };
  }, [applyUpdateStateSnapshot]);

  const handleOpenLink = useCallback(
    async (target: AboutLinkTarget) => {
      try {
        await openAboutLink(target);
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        showToast(reason || "打开链接失败");
      }
    },
    [showToast]
  );

  const runDownloadUpdate = useCallback(
    async (target: AppUpdateCheckResult) => {
      if (!target.downloadUrl || !target.assetName) {
        await handleOpenLink("releases");
        return;
      }
      if (inFlightDownloadRef.current || downloadingRef.current) {
        return;
      }
      inFlightDownloadRef.current = true;
      downloadingRef.current = true;
      hasSyncedInitialStateRef.current = true;
      setUpdateTrigger("manual");
      setDownloading(true);
      setDownloadError(null);
      setDownloadProgress({
        version: target.latestVersion,
        assetName: target.assetName,
        downloadedBytes: 0,
        totalBytes: target.assetSize ?? null,
        status: "downloading",
        filePath: null,
        error: null,
      });

      try {
        const res = await downloadAppUpdate(
          {
            version: target.latestVersion,
            downloadUrl: target.downloadUrl,
            assetName: target.assetName,
            expectedSize: target.assetSize ?? null,
          },
          (progress) => {
            if (mountedRef.current) {
              setDownloadProgress(progress);
            }
          }
        );
        if (!mountedRef.current) {
          return;
        }
        downloadedPathRef.current = res.filePath;
        setDownloadedPath(res.filePath);
        setDownloadedAssetName(res.assetName);
        setDownloadError(null);
        setDownloadProgress({
          version: res.version,
          assetName: res.assetName,
          downloadedBytes: res.sizeBytes,
          totalBytes: res.sizeBytes,
          status: "completed",
          filePath: res.filePath,
          error: null,
        });
        showToast(res.alreadyExisted ? "新版本安装包已就绪" : "新版本安装包下载完成");
      } catch (error: unknown) {
        if (!mountedRef.current) {
          return;
        }
        const reason = error instanceof Error ? error.message : String(error);
        setDownloadError(reason || "下载更新失败，请重试或前往 Releases 下载");
      } finally {
        inFlightDownloadRef.current = false;
        downloadingRef.current = false;
        if (mountedRef.current) {
          setDownloading(false);
        }
      }
    },
    [handleOpenLink, showToast]
  );

  const runUpdateCheck = useCallback(async () => {
    if (inFlightCheckRef.current || checkingRef.current) {
      return;
    }
    inFlightCheckRef.current = true;
    hasSyncedInitialStateRef.current = true;
    setChecking(true);
    setCheckError(null);
    try {
      const result = await checkAppUpdate();
      if (!mountedRef.current) {
        return;
      }
      setUpdateResult(result);
      setCheckError(null);
      // 仅在没有进行中的下载时刷新下载态，避免冲掉正在执行的后台/手动下载进度
      if (!inFlightDownloadRef.current && !downloadingRef.current) {
        setDownloadError(null);
        setDownloadProgress(null);
        if (result.hasUpdate && result.downloadedPath && result.assetName) {
          downloadedPathRef.current = result.downloadedPath;
          setDownloadedPath(result.downloadedPath);
          setDownloadedAssetName(result.assetName);
        } else {
          downloadedPathRef.current = null;
          setDownloadedPath(null);
          setDownloadedAssetName(null);
          setUpdateTrigger("manual");
        }
      }
      if (
        result.hasUpdate &&
        autoDownloadEnabledRef.current &&
        !result.downloadedPath &&
        !downloadingRef.current &&
        result.downloadUrl &&
        result.assetName
      ) {
        void runDownloadUpdate(result);
      }
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      if (!inFlightDownloadRef.current && !downloadingRef.current && !downloadedPathRef.current) {
        setUpdateResult(null);
      }
      setCheckError(reason || "检查更新失败，请稍后重试或前往 Releases 查看");
    } finally {
      inFlightCheckRef.current = false;
      if (mountedRef.current) {
        setChecking(false);
      }
    }
  }, [runDownloadUpdate]);

  useEffect(() => {
    if (!changelogOpen) {
      if (wasChangelogOpenRef.current) {
        wasChangelogOpenRef.current = false;
        recentBtnRef.current?.focus();
      }
      return;
    }
    wasChangelogOpenRef.current = true;
    const frameId = requestAnimationFrame(() => {
      modalCloseBtnRef.current?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setChangelogOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [changelogOpen]);

  const handleLaunchDownloaded = async (revealOnly: boolean) => {
    if (!downloadedAssetName) {
      return;
    }
    try {
      await launchDownloadedUpdate(downloadedAssetName, revealOnly);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      showToast(reason || "启动更新程序失败");
    }
  };

  const handleDismissStarBanner = () => {
    setStarDismissed(true);
    persistStarBannerDismissed();
  };

  const formattedReleaseDate = updateResult
    ? formatReleaseDate(updateResult.publishedAt)
    : null;
  const formattedAssetSize = updateResult ? formatAssetSize(updateResult.assetSize) : null;

  const isPreviewNotice = Boolean(
    updateResult && !updateResult.hasUpdate && (updateResult.previewMode || isPreviewMode)
  );
  const downloadPercent =
    downloadProgress &&
    downloadProgress.totalBytes &&
    downloadProgress.totalBytes > 0
      ? Math.min(
          100,
          Math.round((downloadProgress.downloadedBytes / downloadProgress.totalBytes) * 100)
        )
      : null;
  const isDownloadedZip = Boolean(
    downloadedAssetName && downloadedAssetName.toLowerCase().endsWith(".zip")
  );

  return (
    <div className="settings-section">
      <section className="about-card" aria-label="关于 Desktop Pet">
        {/* Band 1：品牌信息 + 检查更新 */}
        <div
          className="about-hero"
          data-setting-id="app-info"
          data-setting-highlight={highlightedSettingId === "app-info" ? "true" : undefined}
        >
          <div className="about-hero-main">
            <div className="about-brand">
              <AppBrandIcon />
              <div className="about-brand-meta">
                <h2 className="about-app-name" title="Desktop Pet">
                  Desktop Pet
                </h2>
                <div className="about-app-version" title={`版本 v${appVersion}`}>
                  版本 v{appVersion}
                </div>
              </div>
            </div>

            <button
              type="button"
              className="settings-btn about-check-btn"
              data-setting-id="about-check-update"
              data-setting-highlight={
                highlightedSettingId === "about-check-update" ? "true" : undefined
              }
              disabled={checking}
              onClick={() => {
                void runUpdateCheck();
              }}
            >
              <svg
                className={`about-refresh-icon ${checking ? "is-spinning" : ""}`}
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M16.25 10a6.25 6.25 0 1 1-1.68-4.26M16.25 4.25v3.2h-3.2"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{checking ? "检查中…" : "检查更新"}</span>
            </button>
          </div>

          {checkError !== null && (
            <div className="about-update-notice is-error" role="status" aria-live="polite">
              <div className="about-update-notice-top">
                <span className="about-update-notice-main">{checkError}</span>
                <div className="about-update-actions">
                  <button
                    type="button"
                    className="settings-btn settings-btn-compact"
                    onClick={() => {
                      void handleOpenLink("releases");
                    }}
                  >
                    查看 Releases
                  </button>
                </div>
              </div>
            </div>
          )}

          {updateResult !== null && (
            <div
              className={`about-update-notice ${
                updateResult.hasUpdate
                  ? "is-has-update"
                  : isPreviewNotice
                    ? "is-preview"
                    : "is-up-to-date"
              }`}
              role="status"
              aria-live="polite"
            >
              <div className="about-update-notice-top">
                <span className="about-update-notice-main">
                  {updateResult.hasUpdate ? (
                    <>
                      <span>发现新版本 {formatVersionLabel(updateResult.latestVersion)}</span>
                      {formattedReleaseDate && (
                        <span
                          className="about-update-date"
                          title={`发布于 ${formattedReleaseDate}`}
                        >
                          发布于 {formattedReleaseDate}
                        </span>
                      )}
                      {formattedAssetSize && (
                        <span className="about-update-size" title={`安装包大小 ${formattedAssetSize}`}>
                          {formattedAssetSize}
                        </span>
                      )}
                    </>
                  ) : isPreviewNotice ? (
                    <span>当前为浏览器预览模式（v{appVersion}）</span>
                  ) : (
                    <span>当前已是最新版本</span>
                  )}
                </span>

                {updateResult.hasUpdate && (
                  <div className="about-update-actions">
                    {downloadedPath && downloadedAssetName ? (
                      <>
                        {isDownloadedZip ? (
                          <button
                            type="button"
                            className="settings-btn settings-btn-primary settings-btn-compact"
                            data-setting-id="about-install-update"
                            onClick={() => {
                              void handleLaunchDownloaded(true);
                            }}
                          >
                            打开所在目录
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="settings-btn settings-btn-primary settings-btn-compact"
                              data-setting-id="about-install-update"
                              onClick={() => {
                                void handleLaunchDownloaded(false);
                              }}
                            >
                              立即安装
                            </button>
                            <button
                              type="button"
                              className="settings-btn settings-btn-compact"
                              onClick={() => {
                                void handleLaunchDownloaded(true);
                              }}
                            >
                              打开目录
                            </button>
                          </>
                        )}
                      </>
                    ) : downloading ? (
                      <button
                        type="button"
                        className="settings-btn settings-btn-primary settings-btn-compact"
                        data-setting-id="about-download-update"
                        disabled
                      >
                        {updateTrigger === "background"
                          ? downloadPercent !== null
                            ? `后台下载中 ${downloadPercent}%`
                            : "后台下载中…"
                          : downloadPercent !== null
                            ? `下载中 ${downloadPercent}%`
                            : "下载中…"}
                      </button>
                    ) : updateResult.downloadUrl && updateResult.assetName ? (
                      <>
                        <button
                          type="button"
                          className="settings-btn settings-btn-primary settings-btn-compact"
                          data-setting-id="about-download-update"
                          onClick={() => {
                            void runDownloadUpdate(updateResult);
                          }}
                        >
                          <svg
                            className="about-btn-icon"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M8 2.25v7.5m0 0 2.75-2.75M8 9.75 5.25 7M3 11.75v1a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <span>{downloadError ? "重试下载" : "下载更新"}</span>
                        </button>
                        <button
                          type="button"
                          className="settings-btn settings-btn-compact"
                          onClick={() => {
                            void handleOpenLink("releases");
                          }}
                        >
                          Releases
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="settings-btn settings-btn-primary settings-btn-compact"
                        data-setting-id="about-download-update"
                        onClick={() => {
                          void handleOpenLink("releases");
                        }}
                      >
                        前往下载
                      </button>
                    )}
                  </div>
                )}
              </div>

              {updateResult.hasUpdate && downloading && (
                <div className="about-download-progress">
                  <div className="about-download-progress-track" aria-hidden="true">
                    <div
                      className={`about-download-progress-fill ${
                        downloadPercent === null ? "is-indeterminate" : ""
                      }`}
                      style={downloadPercent !== null ? { width: `${downloadPercent}%` } : undefined}
                    />
                  </div>
                  <div className="about-download-progress-meta">
                    <span>{downloadProgress?.assetName || updateResult.assetName}</span>
                    <span>
                      {downloadPercent !== null
                        ? `${downloadPercent}% · ${formatAssetSize(downloadProgress?.downloadedBytes) ?? "0 KB"} / ${formatAssetSize(downloadProgress?.totalBytes) ?? ""}`
                        : formatAssetSize(downloadProgress?.downloadedBytes) ?? "正在连接…"}
                    </span>
                  </div>
                  {updateTrigger === "background" && (
                    <div className="about-download-background-hint">
                      可关闭设置窗口，将在后台继续下载
                    </div>
                  )}
                </div>
              )}

              {updateResult.hasUpdate && !downloading && downloadedPath && downloadedAssetName && (
                <div className="about-download-done" title={downloadedPath}>
                  {updateTrigger === "background"
                    ? `后台已下载完成：${downloadedAssetName}`
                    : `已下载完成：${downloadedAssetName}`}
                </div>
              )}

              {updateResult.hasUpdate && !downloading && downloadError && (
                <div className="about-download-error">{downloadError}</div>
              )}
            </div>
          )}
        </div>

        {/* Band 2：自动下载更新开关 */}
        <div
          className="about-update-row"
          data-setting-id="about-auto-download-updates"
          data-setting-highlight={
            highlightedSettingId === "about-auto-download-updates" ? "true" : undefined
          }
        >
          <div className="about-update-label-wrap">
            <span className="about-update-label" title="自动下载更新">
              自动下载更新
            </span>
            <span className="about-help-wrap">
              <button
                type="button"
                className="about-help-tip"
                aria-label="自动下载更新说明"
                aria-describedby={helpTooltipId}
                title={AUTO_DOWNLOAD_HELP_TEXT}
              >
                ?
              </button>
              <span id={helpTooltipId} role="tooltip" className="about-help-tooltip">
                {AUTO_DOWNLOAD_HELP_TEXT}
              </span>
            </span>
          </div>

          <SettingSwitch
            label="自动下载更新"
            checked={settings.autoDownloadUpdates}
            onChange={(next) => {
              updateSettings({ autoDownloadUpdates: next });
              // Tauri 桌面端由后端 settings_commit 联动触发或取消后台更新，避免与前端重复发起下载竞态
              if (
                isPreviewMode &&
                next &&
                updateResult?.hasUpdate &&
                !downloadedPath &&
                !downloading &&
                updateResult.downloadUrl &&
                updateResult.assetName
              ) {
                void runDownloadUpdate(updateResult);
              }
            }}
          />
        </div>

        {/* Band 3：项目主页、更新日志、近期更新、使用指南 */}
        <div
          className="about-links-row"
          data-setting-id="about-links"
          data-setting-highlight={
            highlightedSettingId === "about-links" ||
            highlightedSettingId === "project-repo" ||
            highlightedSettingId === "about-recent-updates"
              ? "true"
              : undefined
          }
        >
          <button
            type="button"
            className="settings-btn about-link-btn"
            onClick={() => {
              void handleOpenLink("homepage");
            }}
          >
            <svg className="about-btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="10" cy="10" r="6.75" stroke="currentColor" strokeWidth="1.6" />
              <path
                d="M3.6 10h12.8M10 3.25c1.9 1.9 2.9 4.2 2.9 6.75s-1 4.85-2.9 6.75c-1.9-1.9-2.9-4.2-2.9-6.75s1-4.85 2.9-6.75Z"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span>项目主页</span>
          </button>

          <button
            type="button"
            className="settings-btn about-link-btn"
            onClick={() => {
              void handleOpenLink("changelog");
            }}
          >
            <svg className="about-btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M11 4.25h4.75V9M15.5 4.5l-6.25 6.25M15.25 11.75v2.75a1.5 1.5 0 0 1-1.5 1.5h-8.25a1.5 1.5 0 0 1-1.5-1.5v-8.25a1.5 1.5 0 0 1 1.5-1.5h2.75"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>更新日志</span>
          </button>

          <button
            ref={recentBtnRef}
            type="button"
            className="settings-btn about-link-btn"
            onClick={() => setChangelogOpen(true)}
          >
            <svg className="about-btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M9.5 3.5 10.7 7l3.55 1.2-3.55 1.2-1.2 3.55-1.2-3.55L4.75 8.2 8.3 7 9.5 3.5Z"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinejoin="round"
              />
              <path
                d="M14.75 12.25v3M13.25 13.75h3M5.25 13.75v2M4.25 14.75h2"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <span>近期更新</span>
          </button>

          <button
            type="button"
            className="settings-btn about-link-btn"
            onClick={() => {
              void handleOpenLink("guide");
            }}
          >
            <svg className="about-btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M2.75 8.25 10 4.5l7.25 3.75L10 12 2.75 8.25Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M5.75 9.8v4.1c0 .9 1.9 2.1 4.25 2.1s4.25-1.2 4.25-2.1V9.8M17.25 8.5v4.5"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>使用指南</span>
          </button>
        </div>

        {/* Band 4：暖琥珀色 GitHub Star 提示横幅 */}
        {!starDismissed && (
          <div
            className="about-star-banner"
            data-setting-id="about-star"
            data-setting-highlight={highlightedSettingId === "about-star" ? "true" : undefined}
          >
            <div className="about-star-message">
              <svg className="about-star-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="m10 2.75 2.18 4.42 4.88.71-3.53 3.44.83 4.86L10 13.88l-4.36 2.3.83-4.86-3.53-3.44 4.88-.71L10 2.75Z"
                  fill="currentColor"
                />
              </svg>
              <span
                className="about-star-message-text"
                title="如果 Desktop Pet 帮到了你，请在 GitHub 点个 Star，这对我们意义重大"
              >
                如果 Desktop Pet 帮到了你，请在 GitHub 点个 Star，这对我们意义重大
              </span>
            </div>

            <div className="about-star-actions">
              <button
                type="button"
                className="settings-btn about-star-btn"
                onClick={() => {
                  void handleOpenLink("star");
                }}
              >
                <svg className="about-btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    fill="currentColor"
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M10 2.5a7.5 7.5 0 0 0-2.37 14.62c.38.07.52-.16.52-.36v-1.27c-2.1.46-2.54-.89-2.54-.89-.34-.87-.84-1.1-.84-1.1-.69-.47.05-.46.05-.46.76.05 1.16.78 1.16.78.67 1.15 1.77.82 2.2.63.07-.49.26-.82.48-1.01-1.68-.19-3.44-.84-3.44-3.73 0-.82.3-1.5.78-2.03-.08-.19-.34-.96.07-2 0 0 .64-.2 2.08.78a7.2 7.2 0 0 1 3.78 0c1.44-.98 2.08-.78 2.08-.78.41 1.04.15 1.81.07 2 .49.53.78 1.21.78 2.03 0 2.9-1.77 3.54-3.45 3.73.27.23.51.69.51 1.4v2.07c0 .2.14.44.52.36A7.5 7.5 0 0 0 10 2.5Z"
                  />
                </svg>
                <span>去点 Star</span>
              </button>

              <button
                type="button"
                className="about-star-dismiss"
                aria-label="关闭 GitHub Star 提示"
                title="关闭提示"
                onClick={handleDismissStarBanner}
              >
                <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="m4.25 4.25 7.5 7.5M11.75 4.25l-7.5 7.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </div>
        )}
      </section>

      {changelogOpen && (
        <div
          className="about-changelog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setChangelogOpen(false);
            }
          }}
        >
          <div
            className="about-changelog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={changelogTitleId}
          >
            <div className="about-changelog-header">
              <div className="about-changelog-title-wrap">
                <h2 id={changelogTitleId} className="about-changelog-title">
                  近期更新
                </h2>
                <span className="about-changelog-count">
                  最近 {RECENT_CHANGELOG_RELEASES.length} 个版本
                </span>
              </div>

              <button
                ref={modalCloseBtnRef}
                type="button"
                className="about-changelog-close"
                aria-label="关闭近期更新"
                title="关闭 (Esc)"
                onClick={() => setChangelogOpen(false)}
              >
                <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="m4.25 4.25 7.5 7.5M11.75 4.25l-7.5 7.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>

            <div className="about-changelog-body">
              {RECENT_CHANGELOG_RELEASES.length === 0 ? (
                <div className="about-changelog-empty">暂无可显示的近期更新记录</div>
              ) : (
                RECENT_CHANGELOG_RELEASES.map((release, releaseIndex) => (
                  <article key={release.version} className="about-changelog-release">
                    <div className="about-changelog-release-head">
                      <div className="about-changelog-version-group">
                        <span className="about-changelog-version">{release.version}</span>
                        {releaseIndex === 0 && (
                          <span className="about-changelog-latest-tag">当前收录最新</span>
                        )}
                      </div>
                      {release.date && (
                        <span className="about-changelog-date">{release.date}</span>
                      )}
                    </div>

                    <div className="about-changelog-sections">
                      {release.sections.map((section) => (
                        <div key={section.heading} className="about-changelog-section">
                          <span
                            className={`about-changelog-section-heading ${getChangelogSectionToneClass(
                              section.heading
                            )}`}
                          >
                            {section.heading}
                          </span>
                          <ul className="about-changelog-items">
                            {section.items.map((item, itemIndex) => (
                              <li key={`${section.heading}-${itemIndex}`}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </article>
                ))
              )}
            </div>

            <div className="about-changelog-footer">
              <span className="about-changelog-footer-hint">按 Esc 或点击空白处关闭</span>
              <button
                type="button"
                className="settings-btn settings-btn-compact"
                onClick={() => {
                  void handleOpenLink("releases");
                }}
              >
                在 GitHub 查看全部发布
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

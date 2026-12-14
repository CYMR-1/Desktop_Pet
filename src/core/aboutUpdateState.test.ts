import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_INDEX } from "../components/settings/registry/sectionRegistry";
import type { AppUpdateDownloadProgress, AppUpdateStateSnapshot } from "./types";
import {
  checkAppUpdate,
  downloadAppUpdate,
  getAppUpdateState,
  listenAppUpdateState,
  mergeUpdateSnapshotWithLiveProgress,
  resetPreviewAppUpdateState,
} from "./windowController";

/** 构造仅包含 localStorage 的浏览器预览全局变量桩（不注入 __TAURI_INTERNALS__） */
function stubPreviewWindow(initialStorage: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialStorage));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
  });
  return store;
}

describe("aboutUpdateState (preview mode & search index)", () => {
  beforeEach(() => {
    resetPreviewAppUpdateState();
  });

  afterEach(() => {
    resetPreviewAppUpdateState();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("预览模式下 getAppUpdateState 返回初始空快照且不会因外部修改而污染内部状态", async () => {
    stubPreviewWindow();

    const initial = await getAppUpdateState();
    expect(initial).toEqual({
      checking: false,
      checkResult: null,
      checkError: null,
      downloading: false,
      downloadProgress: null,
      downloadedPath: null,
      downloadedAssetName: null,
      downloadError: null,
      trigger: null,
    });

    // 验证返回值已克隆，外部修改不影响后续读取
    initial.checking = true;
    const secondRead = await getAppUpdateState();
    expect(secondRead.checking).toBe(false);
  });

  it("预览模式 checkAppUpdate 更新状态快照并向 listenAppUpdateState 广播与支持取消订阅", async () => {
    stubPreviewWindow();

    const snapshots: AppUpdateStateSnapshot[] = [];
    const unlisten = await listenAppUpdateState((snapshot) => {
      snapshots.push(snapshot);
    });

    const result = await checkAppUpdate();
    expect(result.hasUpdate).toBe(false);
    expect(result.previewMode).toBe(true);
    expect(result.downloadedPath).toBeNull();

    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].checking).toBe(true);
    expect(snapshots[0].trigger).toBe("manual");
    expect(snapshots[1].checking).toBe(false);
    expect(snapshots[1].checkResult).toEqual(result);
    expect(snapshots[1].trigger).toBe("manual");

    const hydrated = await getAppUpdateState();
    expect(hydrated.checking).toBe(false);
    expect(hydrated.checkResult).toEqual(result);

    // 取消订阅后不应再收到后续广播
    unlisten();
    await checkAppUpdate();
    expect(snapshots).toHaveLength(2);
  });

  it("预览模式支持 mock-update 模拟新版本并在 downloadAppUpdate 后水合完成状态", async () => {
    vi.useFakeTimers();
    stubPreviewWindow({
      "desktop-pet.preview-mock-update": "v9.9.9",
    });

    const checkResult = await checkAppUpdate();
    expect(checkResult.hasUpdate).toBe(true);
    expect(checkResult.latestVersion).toBe("9.9.9");
    expect(checkResult.assetName).toBe("DesktopPet_9.9.9_x64-setup.exe");
    expect(checkResult.downloadUrl).toBe(
      "https://github.com/CYMR-1/Desktop_Pet/releases/download/v9.9.9/DesktopPet_9.9.9_x64-setup.exe"
    );
    expect(checkResult.downloadedPath).toBeNull();

    const postCheckState = await getAppUpdateState();
    expect(postCheckState.checkResult?.latestVersion).toBe("9.9.9");
    expect(postCheckState.downloadedPath).toBeNull();

    const stateEvents: AppUpdateStateSnapshot[] = [];
    const progressEvents: AppUpdateDownloadProgress[] = [];
    const unlisten = await listenAppUpdateState((snapshot) => {
      stateEvents.push(snapshot);
    });

    const downloadPromise = downloadAppUpdate(
      {
        version: checkResult.latestVersion,
        downloadUrl: checkResult.downloadUrl!,
        assetName: checkResult.assetName!,
        expectedSize: checkResult.assetSize,
      },
      (progress) => {
        progressEvents.push(progress);
      }
    );

    await vi.advanceTimersByTimeAsync(400);
    const downloadResult = await downloadPromise;
    unlisten();

    expect(downloadResult.version).toBe("9.9.9");
    expect(downloadResult.assetName).toBe("DesktopPet_9.9.9_x64-setup.exe");
    expect(downloadResult.filePath).toContain("DesktopPet_9.9.9_x64-setup.exe");

    expect(progressEvents.map((p) => p.status)).toEqual([
      "downloading",
      "downloading",
      "completed",
    ]);

    // 至少包含初始 downloading、两次中间进度以及最终 completed 快照
    expect(stateEvents.length).toBeGreaterThanOrEqual(4);
    expect(stateEvents[0].downloading).toBe(true);
    expect(stateEvents[0].trigger).toBe("manual");

    const finalState = await getAppUpdateState();
    expect(finalState.downloading).toBe(false);
    expect(finalState.downloadedPath).toBe(downloadResult.filePath);
    expect(finalState.downloadedAssetName).toBe("DesktopPet_9.9.9_x64-setup.exe");
    expect(finalState.checkResult?.downloadedPath).toBe(downloadResult.filePath);
    expect(finalState.downloadProgress?.status).toBe("completed");
    expect(finalState.trigger).toBe("manual");

    resetPreviewAppUpdateState();
    const afterReset = await getAppUpdateState();
    expect(afterReset.checkResult).toBeNull();
    expect(afterReset.downloadedPath).toBeNull();
  });

  it("mergeUpdateSnapshotWithLiveProgress 在挂载水合早于节流进度回包时保留更大进度且不回退", () => {
    const baseSnapshot: AppUpdateStateSnapshot = {
      checking: false,
      checkResult: {
        currentVersion: "0.19.1",
        latestVersion: "0.20.0",
        hasUpdate: true,
        releaseUrl: "https://github.com/CYMR-1/Desktop_Pet/releases/tag/v0.20.0",
        publishedAt: null,
        releaseName: null,
        downloadUrl:
          "https://github.com/CYMR-1/Desktop_Pet/releases/download/v0.20.0/DesktopPet_0.20.0_x64-setup.exe",
        assetName: "DesktopPet_0.20.0_x64-setup.exe",
        assetSize: 1000,
        downloadedPath: null,
      },
      checkError: null,
      downloading: true,
      downloadProgress: {
        version: "0.20.0",
        assetName: "DesktopPet_0.20.0_x64-setup.exe",
        downloadedBytes: 300,
        totalBytes: 1000,
        status: "downloading",
        filePath: null,
        error: null,
      },
      downloadedPath: null,
      downloadedAssetName: null,
      downloadError: null,
      trigger: "background",
    };

    const newerProgress: AppUpdateDownloadProgress = {
      version: "0.20.0",
      assetName: "DesktopPet_0.20.0_x64-setup.exe",
      downloadedBytes: 700,
      totalBytes: 1000,
      status: "downloading",
      filePath: null,
      error: null,
    };

    const mergedNewer = mergeUpdateSnapshotWithLiveProgress(baseSnapshot, newerProgress);
    expect(mergedNewer.downloading).toBe(true);
    expect(mergedNewer.trigger).toBe("background");
    expect(mergedNewer.downloadProgress?.downloadedBytes).toBe(700);

    // 若初始快照已包含更大字节数，则不回退到较旧进度
    const olderProgress: AppUpdateDownloadProgress = {
      ...newerProgress,
      downloadedBytes: 100,
    };
    const mergedOlder = mergeUpdateSnapshotWithLiveProgress(baseSnapshot, olderProgress);
    expect(mergedOlder.downloadProgress?.downloadedBytes).toBe(300);

    // 若挂载窗口内提前收到了 completed 进度，保留完成路径并维持 background 触发来源
    const completedProgress: AppUpdateDownloadProgress = {
      version: "0.20.0",
      assetName: "DesktopPet_0.20.0_x64-setup.exe",
      downloadedBytes: 1000,
      totalBytes: 1000,
      status: "completed",
      filePath: "C:\\updates\\DesktopPet_0.20.0_x64-setup.exe",
      error: null,
    };
    const mergedCompleted = mergeUpdateSnapshotWithLiveProgress(baseSnapshot, completedProgress);
    expect(mergedCompleted.downloading).toBe(false);
    expect(mergedCompleted.downloadedPath).toBe("C:\\updates\\DesktopPet_0.20.0_x64-setup.exe");
    expect(mergedCompleted.checkResult?.downloadedPath).toBe(
      "C:\\updates\\DesktopPet_0.20.0_x64-setup.exe"
    );
    expect(mergedCompleted.trigger).toBe("background");
  });

  it("SEARCH_INDEX 中自动下载更新条目支持按「后台下载」等关键词检索命中", () => {
    const entry = SEARCH_INDEX.find((item) => item.id === "about-auto-download-updates");
    expect(entry).toBeDefined();
    expect(entry?.section).toBe("about");
    expect(entry?.settingId).toBe("about-auto-download-updates");
    expect(entry?.description).toBe(
      "启动程序时在后台静默检查并在发现新版本时自动下载安装包到本地（不自动强制安装）"
    );

    const searchQueries = ["后台下载", "后台更新", "background"];
    for (const query of searchQueries) {
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matched = SEARCH_INDEX.filter((item) => {
        const haystack = [
          item.label,
          item.description,
          item.sectionLabel,
          ...item.keywords,
        ]
          .join(" ")
          .toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      });
      expect(matched.some((item) => item.id === "about-auto-download-updates")).toBe(true);
    }
  });
});

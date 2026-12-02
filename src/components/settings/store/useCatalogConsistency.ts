import { useCallback, useEffect, useRef, useState } from "react";
import {
  isCatalogConsistent,
  setCatalogConsistent,
  useCatalogConsistent,
} from "../../../core/petFeatures";
import { CATALOG_VERSION } from "../../../core/petRegistry";
import { getPetCatalogVersion } from "../../../core/windowController";

export interface CatalogConsistencyState {
  /** 目录版本是否一致（浏览器预览或查询失败返回 null 时视为一致） */
  consistent: boolean;
  /** 后端运行时目录版本号（未就绪或预览模式下为 null） */
  serverVersion: number | null;
  /** 前端编译期打包进来的目录版本号 */
  bundledVersion: number;
  /** 是否正在请求后端核对版本 */
  checking: boolean;
  /** 手动重新校验目录一致性 */
  recheck: () => Promise<boolean>;
}

export interface UseCatalogConsistencyOptions {
  fetchCatalogVersion?: () => Promise<number | null>;
  bundledVersion?: number;
}

/**
 * 设置窗口独立的目录版本一致性校验 Hook
 *
 * 设置窗口是独立 WebView 实例，不与主窗口共享 JS 模块状态；
 * 因此挂载时必须主动调用 `getPetCatalogVersion()` 与 `CATALOG_VERSION` 比对，
 * 同步写入 `setCatalogConsistent(ok)` 并暴露响应式的 `{ consistent, serverVersion, bundledVersion, checking }`。
 */
export function useCatalogConsistency(
  options: UseCatalogConsistencyOptions = {}
): CatalogConsistencyState {
  const {
    fetchCatalogVersion = getPetCatalogVersion,
    bundledVersion = CATALOG_VERSION,
  } = options;

  const consistent = useCatalogConsistent();
  const [serverVersion, setServerVersion] = useState<number | null>(null);
  const [checking, setChecking] = useState<boolean>(true);
  const disposedRef = useRef(false);
  const fetchFnRef = useRef(fetchCatalogVersion);
  fetchFnRef.current = fetchCatalogVersion;

  const recheck = useCallback(async (): Promise<boolean> => {
    if (!disposedRef.current) {
      setChecking(true);
    }
    try {
      const remoteVersion = await fetchFnRef.current();
      const ok = remoteVersion === null || remoteVersion === bundledVersion;
      setCatalogConsistent(ok);
      if (!disposedRef.current) {
        setServerVersion(remoteVersion);
        setChecking(false);
      }
      return ok;
    } catch {
      const fallbackOk = isCatalogConsistent();
      if (!disposedRef.current) {
        setChecking(false);
      }
      return fallbackOk;
    }
  }, [bundledVersion]);

  useEffect(() => {
    disposedRef.current = false;
    void recheck();
    return () => {
      disposedRef.current = true;
    };
  }, [recheck]);

  return {
    consistent,
    serverVersion,
    bundledVersion,
    checking,
    recheck,
  };
}

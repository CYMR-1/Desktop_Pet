/** 判断当前是否运行在 Tauri 2 桌面容器环境中 */
export function isTauriRuntimeEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * 解析外置宠物资源访问地址（避免将大量贴图内联进前端打包与 exe 主程序）
 * - Tauri 桌面端走自定义 `petasset` 协议读取 `<exe_dir>/resources/`
 * - 浏览器预览模式走 Vite dev/preview 中间件 `/__pet_assets__/`
 */
export function resolvePetAssetUrl(relativePath: string): string {
  const normalized = relativePath.replace(/^\/+/, "");
  if (isTauriRuntimeEnv()) {
    return `http://petasset.localhost/${normalized}`;
  }
  return `/__pet_assets__/${normalized}`;
}

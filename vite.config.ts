import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const PET_ASSET_URL_PREFIX = "/__pet_assets__/";
const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

/** 仅在 Vite dev/preview 阶段提供 `src/assets/` 本地静态代理，避免 build 时将宠物图片复制到 dist/ */
function servePetAssetsInDev(): Plugin {
  const assetsRoot = path.resolve(import.meta.dirname, "src", "assets");

  const attachMiddleware = (middlewares: {
    use: (
      handler: (
        req: { url?: string },
        res: {
          statusCode: number;
          setHeader: (name: string, value: string) => void;
          end: (chunk?: Buffer | string) => void;
        },
        next: () => void
      ) => void
    ) => void;
  }) => {
    middlewares.use((req, res, next) => {
      const requestUrl = req.url ?? "";
      const pathname = requestUrl.split("?")[0];
      if (!pathname.startsWith(PET_ASSET_URL_PREFIX)) {
        next();
        return;
      }

      let relative = "";
      try {
        relative = decodeURIComponent(pathname.slice(PET_ASSET_URL_PREFIX.length));
      } catch {
        res.statusCode = 400;
        res.end("Bad Request");
        return;
      }

      const resolved = path.resolve(assetsRoot, relative);
      const logicalRelative = path.relative(assetsRoot, resolved);
      if (
        !logicalRelative ||
        logicalRelative.startsWith("..") ||
        path.isAbsolute(logicalRelative)
      ) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }

      if (!fs.existsSync(resolved)) {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }

      // 校验解析符号链接/junction 后的真实路径仍受限于 assetsRoot 内
      let realAssetsRoot: string;
      let realResolved: string;
      try {
        realAssetsRoot = fs.realpathSync(assetsRoot);
        realResolved = fs.realpathSync(resolved);
      } catch {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }

      const realRelative = path.relative(realAssetsRoot, realResolved);
      if (
        !realRelative ||
        realRelative.startsWith("..") ||
        path.isAbsolute(realRelative)
      ) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }

      if (!fs.statSync(realResolved).isFile()) {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }

      const ext = path.extname(realResolved).toLowerCase();
      res.statusCode = 200;
      res.setHeader("Content-Type", MIME_MAP[ext] ?? "application/octet-stream");
      fs.createReadStream(realResolved).pipe(res as unknown as NodeJS.WritableStream);
    });
  };

  return {
    name: "serve-pet-assets-in-dev",
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
  };
}

// Vite 构建与开发服务器配置（配合 Tauri 2 默认开发端口 1420）
export default defineConfig({
  plugins: [react(), servePetAssetsInDev()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 忽略 Rust 后端目录变更，避免触发前端不必要的热更新
      ignored: ["**/src-tauri/**"],
    },
  },
});

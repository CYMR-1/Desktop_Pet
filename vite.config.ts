import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite 构建与开发服务器配置（配合 Tauri 2 默认开发端口 1420）
export default defineConfig({
  plugins: [react()],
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

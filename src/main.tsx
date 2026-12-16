import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/global.css";

// 独立设置窗口、角色库、AI 对话窗口与独立右键菜单按需拆分为独立 chunk，减小主宠物窗口首屏加载体积
const SettingsWindow = lazy(() => import("./components/SettingsWindow"));
const ChatWindow = lazy(() => import("./components/ChatWindow"));
const MenuWindow = lazy(() => import("./components/MenuWindow"));

const windowParam = new URLSearchParams(window.location.search).get("window");
const windowKind =
  windowParam === "settings"
    ? "settings"
    : windowParam === "chat"
      ? "chat"
      : windowParam === "menu"
        ? "menu"
        : "pet";

// 区分宠物透明主窗口、独立设置窗口、AI 对话窗口与独立菜单弹窗的样式作用域
document.documentElement.dataset.window = windowKind;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowKind === "settings" ? (
      <Suspense fallback={null}>
        <SettingsWindow />
      </Suspense>
    ) : windowKind === "chat" ? (
      <Suspense fallback={null}>
        <ChatWindow />
      </Suspense>
    ) : windowKind === "menu" ? (
      <Suspense fallback={null}>
        <MenuWindow />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);

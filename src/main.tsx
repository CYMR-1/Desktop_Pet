import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import "./styles/settings.css";
import "./styles/chat.css";

// 独立设置窗口、角色库与 AI 对话窗口按需拆分为独立 chunk，减小主宠物窗口首屏加载体积
const SettingsWindow = lazy(() => import("./components/SettingsWindow"));
const ChatWindow = lazy(() => import("./components/ChatWindow"));

const windowParam = new URLSearchParams(window.location.search).get("window");
const windowKind =
  windowParam === "settings" ? "settings" : windowParam === "chat" ? "chat" : "pet";

// 区分宠物透明主窗口、独立设置窗口与 AI 对话窗口的样式作用域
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
    ) : (
      <App />
    )}
  </StrictMode>
);

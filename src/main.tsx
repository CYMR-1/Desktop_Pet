import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import "./styles/settings.css";

// 独立设置窗口与角色库按需拆分为独立 chunk，减小主宠物窗口首屏加载体积
const SettingsWindow = lazy(() => import("./components/SettingsWindow"));

const isSettingsWindow =
  new URLSearchParams(window.location.search).get("window") === "settings";

// 区分宠物透明主窗口与独立设置窗口的样式作用域
document.documentElement.dataset.window = isSettingsWindow ? "settings" : "pet";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSettingsWindow ? (
      <Suspense fallback={null}>
        <SettingsWindow />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { SettingsWindow } from "./components/SettingsWindow";
import "./styles/global.css";
import "./styles/settings.css";

const isSettingsWindow =
  new URLSearchParams(window.location.search).get("window") === "settings";

// 区分宠物透明主窗口与独立设置窗口的样式作用域
document.documentElement.dataset.window = isSettingsWindow ? "settings" : "pet";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSettingsWindow ? <SettingsWindow /> : <App />}
  </StrictMode>
);

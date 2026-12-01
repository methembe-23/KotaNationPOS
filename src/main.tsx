// Polyfills and fallbacks for older browsers / legacy devices (e.g., Huawei MediaPad T3 10)
if (typeof window !== "undefined") {
  if (typeof (window as any).globalThis === "undefined") {
    (window as any).globalThis = window;
  }
  if (!(window as any).ResizeObserver) {
    var ResizeObserverMock = function () {};
    ResizeObserverMock.prototype.observe = function () {};
    ResizeObserverMock.prototype.unobserve = function () {};
    ResizeObserverMock.prototype.disconnect = function () {};
    (window as any).ResizeObserver = ResizeObserverMock;
  }
}

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App.tsx";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Register Workbox PWA Service Worker in production builds for full offline app shell & asset caching
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  registerSW({
    immediate: true,
    onRegisterError(error) {
      console.warn("PWA SW registration fallback:", error);
    },
  });
}

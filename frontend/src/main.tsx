import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { loadFonts } from "./fonts";
import { init } from "./state/app";
import "./styles/theme.css";
import "./styles/app.css";

// 除錯建置 (build.sh 未傳入 --release) 才載入除錯記錄程式; 發行版建置時此條件為靜態的假, Vite
// 連同該程式的 chunk 一併移除. 盡早載入以攔截啟動期間的錯誤.
if (import.meta.env.VITE_PERFMON_DIAG === "1") {
  void import("./diag/capture");
}

loadFonts();

const root = createRoot(document.getElementById("root") as HTMLElement);
const params = new URLSearchParams(location.search);

// 主視窗與關於視窗共用同一個頁面, 以網址參數 window=about 區分. 關於視窗的程式與
// 第三方授權清單另行載入, 不增加主視窗的載入量.
if (params.get("window") === "about") {
  void import("./about/start").then(({ startAbout }) =>
    startAbout(root, params.get("tab") === "licenses" ? "licenses" : "about"),
  );
} else {
  init().finally(() => {
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
}

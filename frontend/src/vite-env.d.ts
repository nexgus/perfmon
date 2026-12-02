/// <reference types="vite/client" />

interface ImportMetaEnv {
  // 除錯建置 (build.sh 未傳入 --release) 設為 "1", 前端因而載入除錯記錄程式.
  readonly VITE_PERFMON_DIAG?: string;
}

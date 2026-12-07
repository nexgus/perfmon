// 預覽頁的進入點, 以假後端 (preview/mockBackend.ts) 驅動正式的元件, 供視覺核對.
// 以 npx vite --config vite.preview.config.ts 啟動, 開啟 /preview.html. 網址參數:
//   theme=light|dark, lang=en|zh-TW, span=<監看畫面的顯示範圍長度, 毫秒>, curves=util,mem,...,
//   charts=0 (精簡狀態), hide=<主要主機隱藏的裝置, 例如 cpu:1,mem,gpu:2>, logical=<主要主機已加入
//   曲線圖的邏輯 CPU, 依加入的先後, 例如 3,40,17>,
//   psort=<欄位>-<方向> (例如 gpu_mem-desc), pfilter=1|none|gpu (主要主機的過濾條件),
//   pcollapse=1 (收合第一台主機的程序卡片), mcollapse=1 (收合第一台主機
//   的最大值卡片), host=<n> (切換至第 n 個主機分頁, 自 0 起; 主機依序為 sweetener@10.90.20.55 (兩顆
//   具核心類型的實體 CPU 與三張 GPU), alice@gpu-lab-02 (協定版本 1, 重新連線中), bob@render-farm,
//   carol@10.0.8.21 與 erin@build-01 (沒有 GPU, 沒有 swap)), exhaust=1 (一秒後 alice@gpu-lab-02 由
//   重新連線中因重試用盡轉為未連線), scenario=design|empty, live=0 (不送新取樣),
//   now=<Unix 秒> (固定目前時刻), dialog=add|edit|delete|password|passphrase|hostkey|hostkeychanged|keysetup|keyresult|errors|upload|update|queue|filter
//   (keyresult 另可傳 outcome=success|generate-failed|append-failed 與 generated=1),
//   (queue 依序送出上傳通知, 錯誤與密碼輸入要求, 只顯示第一個; next=<n> 依序按下前 n 個視窗的主要按鍵),
//   hover=<0 至 1> (於第 n 張曲線圖的該位置懸停), hoverChart=<n>, pin=<0 至 1> (於第 n 張曲線圖
//   的該位置點選以固定時刻, n 為 hoverChart),
//   page=recordings|history|settings (顯示該畫面; settings 即可看到匯出圖片等設定項),
//   記錄檔畫面 (卡片依序為 sweetener@10.90.20.55, alice@gpu-lab-02, bob@render-farm, erin@build-01,
//   frank@dgx-20 (20 張 GPU, 只有記錄檔, 不在側欄) 與最後的 "無法開啟的檔案"):
//   rhost=<n> (展開第 n 張主機卡片, 自 0 起; 指定 select, select2, openrec, confirmdelete, editrow 或
//   page=history 而未指定時為 0; 不指定且沒有上述參數時全部收合), rcollapse=1 (全部收合),
//   rskipped=1 (展開 "無法開啟的檔案" 卡片), select=all|<展開卡片由上而下的列號, 以逗號分隔, 自 0 起>
//   (選取), select2=<n>:<列號, 以逗號分隔> (先於第 n 張卡片選取, 再展開 rhost 指定者, 使收合的標題列
//   顯示已選取數), editrow=<n> (展開卡片的第 n 列進入描述編輯狀態), descfail=1 (儲存描述時失敗),
//   openrec=1 (按 Open, 顯示歷史畫面), openrow=<n> (按展開卡片第 n 列的 Open, 自 0 起, 未指定時為 0),
//   confirmdelete=1 (按刪除按鍵, 顯示確認視窗), dialog=quit (結束確認視窗),
//   歷史畫面 (page=history 之下): rhost=4&openrow=0 開啟 20 張 GPU 的記錄檔 (裁剪預覽區須捲動),
//   zoom=<n> (按顯示範圍指示器的放大 n 次), trim=1 (放大顯示範圍後按裁剪, 顯示確認視窗; 未指定 zoom 時
//   放大 2 次), trimmode=replace (選取取代原檔), trimfail=1 (裁剪時失敗), maximize=<n> (放大第 n 張裝置小卡),
//   exportpreview=1 (按匯出圖片, 並把組好的圖片以 <img> 顯示於整個頁面上; 只存在於預覽頁, 點選圖片即關閉),
//   exportoff=<host,address,time_range,description,readouts 之中, 以逗號分隔> (匯出圖片不含的項目),
//   window=about (關於視窗, 以 600 x 600 的視窗檢視; tab=about|licenses,
//   platform=windows 顯示 Windows 的資訊, jump=<n> 點選第三方授權分頁表中第 n 個授權種類),
//   pins=1 (第一台主機的程序卡片預先置頂兩列, 其中一列為不在程序清單中的程序),
//   membreak=0 (記憶體讀數沒有分項, 模擬加入分項之前的記錄檔).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../App";
import { startAbout } from "../about/start";
import { loadFonts } from "../fonts";
import { init, monitorSpanStore, pinsStore } from "../state/app";
import { mock } from "./mockBackend";
import "../styles/theme.css";
import "../styles/app.css";

const params = new URLSearchParams(location.search);
if (params.has("span")) {
  monitorSpanStore.set(Number(params.get("span")));
}

function click(selector: string, index = 0): void {
  const el = document.querySelectorAll<HTMLElement>(selector)[index];
  el?.click();
}

function later(fn: () => void, ms = 300): void {
  window.setTimeout(fn, ms);
}

function setInput(selector: string, value: string): void {
  const el = document.querySelector<HTMLInputElement>(selector);
  if (!el) {
    return;
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function uploadNotice(id: string, host: string, update: boolean) {
  return {
    id,
    host,
    name: host,
    path: "~/.rsysmon/rsysmon",
    update,
    remote_version: update ? "0.1.0" : "",
    new_version: update ? "0.2.0-beta.1" : "0.1.0",
    remote_hash: update ? "2d46bd4" : "",
    new_hash: "88a8abd",
  };
}

function scenario(): void {
  switch (params.get("dialog")) {
    case "add":
      click(".side-add button");
      later(() => {
        setInput("#hf-addr", "10.90.20.55");
        setInput("#hf-user", "sweetener");
      }, 50);
      break;
    case "edit":
      click('.side-host-actions button[aria-label^="Edit"]', 2);
      later(() => {
        setInput("#hf-key", "~/.ssh/lab_ed25519");
        setInput("#hf-user", "");
        later(() => click('.dialog button[type="submit"]'), 50);
      }, 50);
      break;
    case "delete":
      click('.side-host-actions button[aria-label^="Delete"]', 2);
      break;
    case "password":
      mock.emit("monitor:prompt", {
        id: "p1",
        host: "sweetener@10.90.20.55",
        name: "sweetener@10.90.20.55",
        kind: "password",
        user: "sweetener",
        server: "10.90.20.55",
        key_file: "",
        attempt: Number(params.get("attempt") ?? 1),
      });
      break;
    case "passphrase":
      mock.emit("monitor:prompt", {
        id: "p2",
        host: "alice@gpu-lab-02",
        name: "alice@gpu-lab-02",
        kind: "passphrase",
        user: "",
        server: "",
        key_file: "~/.ssh/lab_ed25519",
        attempt: 1,
      });
      break;
    case "hostkey":
      mock.emit("monitor:host-key", {
        id: "k1",
        host: "sweetener@10.90.20.55",
        name: "sweetener@10.90.20.55",
        changed: false,
        key: { key_type: "ssh-ed25519", fingerprint: "SHA256:5ZkQ0m3vYb8y1nXc2JwTfR9oA7LhUe4dPqGsVtBiKxE" },
        old_keys: [],
      });
      break;
    case "hostkeychanged":
      mock.emit("monitor:host-key", {
        id: "k2",
        host: "sweetener@10.90.20.55",
        name: "sweetener@10.90.20.55",
        changed: true,
        key: { key_type: "ssh-ed25519", fingerprint: "SHA256:5ZkQ0m3vYb8y1nXc2JwTfR9oA7LhUe4dPqGsVtBiKxE" },
        old_keys: [
          { key_type: "ssh-ed25519", fingerprint: "SHA256:Hc7sN2wXr0TjLq9uVf3AyBmP1dKeZo8iGtRb5CnYx4M" },
          { key_type: "ecdsa-sha2-nistp256", fingerprint: "SHA256:Qm1aZ8kTe6VnWy3uRc0JbHf5LpXo9dSgIiA2tUvNx7E" },
        ],
      });
      break;
    case "keysetup":
      mock.emit("monitor:key-setup", { id: "s1", host: "sweetener@10.90.20.55", name: "sweetener@10.90.20.55" });
      break;
    case "keyresult": {
      const outcome = (params.get("outcome") ?? "success") as "success" | "generate-failed" | "append-failed";
      mock.emit("monitor:key-setup-result", {
        host: "sweetener@10.90.20.55",
        name: "sweetener@10.90.20.55",
        outcome,
        key_file: "/Users/demo/.ssh/id_ed25519",
        generated: params.get("generated") === "1",
        reason:
          outcome === "generate-failed"
            ? "open /Users/demo/.ssh/id_ed25519: permission denied"
            : outcome === "append-failed"
              ? "remote command failed: exit status 1"
              : "",
      });
      break;
    }
    case "upload":
    case "update":
      mock.emit(
        "monitor:upload",
        uploadNotice("u1", "sweetener@10.90.20.55", params.get("dialog") !== "upload"),
      );
      break;
    case "queue":
      mock.emit("monitor:upload", uploadNotice("u2", "sweetener@10.90.20.55", false));
      mock.emit("monitor:upload", uploadNotice("u3", "alice@gpu-lab-02", true));
      mock.emit("monitor:error", {
        host: "bob@render-farm",
        name: "bob@render-farm",
        kind: "platform",
        message: "This host is Darwin arm64. Remote System Monitor supports Linux x86_64 hosts only.",
      });
      mock.emit("monitor:prompt", {
        id: "p3",
        host: "carol@10.0.8.21",
        name: "carol@10.0.8.21",
        kind: "password",
        user: "carol",
        server: "10.0.8.21",
        key_file: "",
        attempt: 1,
      });
      for (let i = 0; i < Number(params.get("next") ?? 0); i++) {
        later(() => click('.dialog button[type="submit"]'), 100 * (i + 1));
      }
      break;
    case "quit":
      mock.emit("app:quit-request", {});
      break;
    case "filter":
      click(".procs-filter");
      later(() => setInput("#pf-user", "sweetener"), 50);
      break;
    case "errors":
      mock.emit("monitor:error", {
        host: "bob@render-farm",
        name: "bob@render-farm",
        kind: "platform",
        message: "This host is Darwin arm64. Remote System Monitor supports Linux x86_64 hosts only.",
      });
      later(() =>
        mock.emit("monitor:error", {
          host: "carol@10.0.8.21",
          name: "carol@10.0.8.21",
          kind: "protocol-too-new",
          message: "The remote program on 10.0.8.21 uses protocol 2, newer than protocol 1 of this app",
        }),
      );
      later(
        () =>
          mock.emit("monitor:error", {
            host: "dave@10.0.8.30",
            name: "dave@10.0.8.30",
            kind: "host-key",
            message: "The host key of 10.0.8.30 does not match ~/.ssh/known_hosts",
          }),
        600,
      );
      break;
  }
  const host = params.get("host");
  if (host !== null) {
    click(".tab-label", Number(host));
  }
  if (params.get("exhaust") === "1") {
    later(() => {
      const h = mock.hosts.find((x) => x.status.id === "alice@gpu-lab-02");
      if (h) {
        h.status = { ...h.status, state: "disconnected", retries: 0 };
        mock.emit("monitor:host", { ...h.status });
      }
    }, 1000);
  }
  const page = params.get("page");
  if (page === "settings") {
    click(".side-nav-item", 1);
  }
  if (page === "recordings" || page === "history") {
    click(".side-nav-item", 0);
    const files = ["select", "select2", "openrec", "confirmdelete", "editrow"].some((k) => params.has(k)) || page === "history";
    const rhost = params.get("rhost") ?? (files && params.get("rcollapse") !== "1" ? "0" : null);
    // expand 展開記錄檔畫面第 n 張主機卡片 (自 0 起, 無法開啟的檔案為最後一張), 已展開時不動作.
    const expand = (n: number) => {
      const head = document.querySelectorAll<HTMLElement>(".rec-card-head")[n];
      if (head && head.getAttribute("aria-expanded") !== "true") {
        head.click();
      }
    };
    const selectRows = (rows: string) => {
      for (const i of rows.split(",")) {
        click(".rec-row input", Number(i));
      }
    };
    const lastCard = () => document.querySelectorAll(".rec-card-head").length - 1;
    const target = params.get("rskipped") === "1" ? () => lastCard() : rhost !== null ? () => Number(rhost) : null;
    const select2 = params.get("select2");
    let step = 150;
    if (select2) {
      const [n, rows] = select2.split(":");
      later(() => expand(Number(n)), step);
      later(() => selectRows(rows), step + 150);
      step += 300;
    }
    if (target) {
      later(() => expand(target()), step);
    }
    later(() => {
      const select = params.get("select");
      if (select === "all") {
        click(".rec-card-head.expanded .rec-check");
      } else if (select) {
        selectRows(select);
      }
      const edit = params.get("editrow");
      if (edit !== null) {
        click(".rec-pencil", Number(edit));
      }
      later(() => {
        if (params.get("confirmdelete") === "1") {
          click(".rec-card-head.expanded .rec-iconbtn");
        }
        if (page === "history" || params.get("openrec") === "1") {
          click(".rec-row .rec-open", Number(params.get("openrow") ?? 0));
        }
      }, 100);
    }, step + 300);
  }
  if (page === "history") {
    // 歷史畫面載入完成後才操作 (裁剪與匯出圖片按鍵停用時等待). 依序放大顯示範圍, 開啟裁剪確認視窗,
    // 匯出圖片; 每一步完成後才進行下一步.
    const trim = params.get("trim") === "1";
    const zoomTimes = params.get("zoom") !== null ? Number(params.get("zoom")) : trim ? 2 : 0;
    const steps: (() => boolean)[] = [];
    if (params.get("maximize") !== null) {
      steps.push(() => {
        const btn = document.querySelectorAll<HTMLElement>(".dev-card .card-max")[Number(params.get("maximize"))];
        btn?.click();
        return !!btn;
      });
    }
    if (zoomTimes > 0) {
      steps.push(() => {
        const btn = document.querySelector<HTMLButtonElement>(".range-in");
        if (!btn) {
          return false;
        }
        for (let i = 0; i < zoomTimes; i++) {
          btn.click();
        }
        return true;
      });
    }
    if (params.has("pin")) {
      steps.push(() => {
        const plot = document.querySelectorAll<HTMLElement>(".chart-plot")[Number(params.get("hoverChart") ?? 0)];
        const r = plot?.getBoundingClientRect();
        // 曲線圖量得寬度後才有時間刻度; 之前點選換算出的時刻不正確.
        if (!plot || !r || r.width <= 0 || !plot.closest(".chart")?.querySelector(".chart-xaxis span")) {
          return false;
        }
        // 固定線出現 (所點的時刻在顯示範圍內) 才算完成, 否則再點一次.
        if (document.querySelector(".chart-pin")) {
          return true;
        }
        plot.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + r.width * Number(params.get("pin")), clientY: r.top + r.height / 2 }));
        return false;
      });
    }
    const ready = (el: Element | undefined) => !!el && el.getAttribute("aria-disabled") !== "true";
    if (trim) {
      steps.push(() => {
        const btn = document.querySelectorAll<HTMLElement>(".rec-ops .zoom-btn")[0];
        if (!ready(btn)) {
          return false;
        }
        btn.click();
        if (params.get("trimmode") === "replace") {
          later(() => click('.dialog input[type="radio"]', 1), 300);
        }
        return true;
      });
    }
    if (params.get("exportpreview") === "1") {
      steps.push(() => {
        if (params.has("pin") && !document.querySelector(".chart-pin")) {
          return false;
        }
        const btn =
          params.get("maximize") !== null
            ? document.querySelector<HTMLElement>(".dev-head .icon-btn[aria-label='Export Image'], .dev-head .icon-btn[aria-label='匯出圖片']")
            : document.querySelectorAll<HTMLElement>(".rec-ops .zoom-btn")[1];
        if (!ready(btn ?? undefined)) {
          return false;
        }
        btn?.click();
        const poll = window.setInterval(() => {
          if (mock.lastImage === null) {
            return;
          }
          window.clearInterval(poll);
          const img = document.createElement("img");
          img.src = `data:image/png;base64,${mock.lastImage}`;
          img.style.cssText = "position:fixed;inset:0;z-index:99999;width:100vw;height:100vh;object-fit:contain;object-position:left top;background:#888;cursor:pointer";
          img.onclick = () => img.remove();
          document.body.appendChild(img);
        }, 200);
        return true;
      });
    }
    let n = 0;
    const run = window.setInterval(() => {
      if (n >= steps.length || steps[n]()) {
        n++;
      }
      if (n >= steps.length) {
        window.clearInterval(run);
      }
    }, 600);
  }
  // 歷史畫面指定了放大, 裁剪, 放大卡片或匯出圖片時, 固定時刻於其步驟之中進行.
  const stepsMode = page === "history" && ["zoom", "trim", "maximize", "exportpreview"].some((k) => params.has(k));
  const pin = stepsMode ? null : params.get("pin");
  if (pin !== null) {
    later(() => {
      const plot = document.querySelectorAll<HTMLElement>(".chart-plot")[Number(params.get("hoverChart") ?? 0)];
      if (!plot) {
        return;
      }
      const r = plot.getBoundingClientRect();
      plot.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX: r.left + r.width * Number(pin), clientY: r.top + r.height / 2 }),
      );
    }, page === "history" ? 2000 : 800);
  }
  const hover = params.get("hover");
  if (hover !== null && !stepsMode) {
    later(() => {
      const plot = document.querySelectorAll<HTMLElement>(".chart-plot")[Number(params.get("hoverChart") ?? 0)];
      if (!plot) {
        return;
      }
      const r = plot.getBoundingClientRect();
      plot.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, clientX: r.left + r.width * Number(hover), clientY: r.top + r.height / 2 }),
      );
    }, page === "history" ? 2200 : 800);
  }
}

loadFonts();
const root = createRoot(document.getElementById("root") as HTMLElement);
if (params.get("window") === "about") {
  void startAbout(root, params.get("tab") === "licenses" ? "licenses" : "about").then(() => {
    const jump = params.get("jump");
    if (jump !== null) {
      later(() => click(".license-kind a", Number(jump)));
    }
  });
} else {
  init().finally(() => {
    if (params.get("pins") === "1") {
      pinsStore.set({
        "sweetener@10.90.20.55": [
          {
            pid: 51902,
            start_time: 9101902,
            user: "sweetener",
            cmd: "python eval.py --ckpt runs/1104/last.pt --data /mnt/datasets/imagenet-21k/train --workers 32 --batch-size 256 --precision bf16 --log-dir /home/sweetener/experiments/2026-11/vit_l_eval_run_0042",
            gpus: [1],
          },
          { pid: 47012, start_time: 9097012, user: "mlin", cmd: "python preprocess.py --shards 64 --out /data/mlin/cache/tokens", gpus: [0] },
        ],
      });
    }
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    later(scenario, 400);
  });
}

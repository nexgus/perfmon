// 除錯記錄程式, 僅於 build.sh 未傳入 --release 的建置載入. 攔截錯誤與使用者操作, 以事件
// diag:log 批次送給後端寫入日誌檔. 本檔任何例外皆吞掉, 不影響產品行為.
import { Events } from "@wailsio/runtime";

const FLUSH_MS = 500;
const MAX_PENDING = 2000;
const THROTTLE_MS = 1000;

let pending: string[] = [];
let timer: number | undefined;
let sending = false;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

function stamp(): string {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function flush(): void {
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timer = undefined;
  }
  if (pending.length === 0) {
    return;
  }
  const lines = pending;
  pending = [];
  try {
    Events.Emit("diag:log", lines).catch(() => {});
  } catch {
    // 事件通道不可用時放棄這一批.
  }
}

// log 加入一行; urgent 為真時立即送出, 否則等下一個批次.
function log(kind: string, text: string, urgent = false): void {
  try {
    if (pending.length < MAX_PENDING) {
      pending.push(`${stamp()} [${kind}] ${text}`);
    }
    if (urgent) {
      flush();
    } else if (timer === undefined) {
      timer = window.setTimeout(flush, FLUSH_MS);
    }
  } catch {
    // 記錄失敗不處理.
  }
}

// guard 包住事件處理函數, 吞掉其中的例外, 使記錄程式的錯誤不成為頁面的錯誤.
function guard<E>(fn: (e: E) => void): (e: E) => void {
  return (e: E) => {
    try {
      fn(e);
    } catch {
      // 記錄失敗不處理.
    }
  };
}

function isTextField(el: Element | null): boolean {
  if (!el) {
    return false;
  }
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || (el as HTMLElement).isContentEditable === true;
}

// describe 描述元素: 標籤名, class, aria-label 或 title, 顯示文字的前 40 字, 以及最近
// 的帶 data-* 屬性的祖先. 文字欄位不取文字, 避免記下使用者輸入的內容.
function describe(el: Element | null): string {
  if (!el) {
    return "(none)";
  }
  const parts: string[] = [el.tagName.toLowerCase()];
  const cls = el.getAttribute("class");
  if (cls) {
    parts.push("." + cls.trim().split(/\s+/).join("."));
  }
  const label = el.getAttribute("aria-label") || el.getAttribute("title");
  if (label) {
    parts.push(`label="${label.slice(0, 40)}"`);
  }
  if (!isTextField(el)) {
    const text = (el.textContent ?? "").slice(0, 200).replace(/\s+/g, " ").trim().slice(0, 40);
    if (text) {
      parts.push(`text="${text}"`);
    }
  }
  for (let a: Element | null = el; a; a = a.parentElement) {
    const attrs = Array.from(a.attributes)
      .filter((x) => x.name.startsWith("data-"))
      .slice(0, 3);
    if (attrs.length > 0) {
      parts.push(`in<${attrs.map((x) => `${x.name}="${x.value.slice(0, 40)}"`).join(" ")}>`);
      break;
    }
  }
  return parts.join(" ");
}

function targetElement(t: EventTarget | null): Element | null {
  if (t instanceof Element) {
    return t;
  }
  if (t instanceof Document) {
    return t.documentElement;
  }
  return null;
}

// 每個鍵每秒最多一筆的節流表.
function makeThrottle() {
  const last = new WeakMap<object, number>();
  return (key: object): boolean => {
    const now = Date.now();
    if (now - (last.get(key) ?? 0) < THROTTLE_MS) {
      return false;
    }
    last.set(key, now);
    return true;
  };
}

function stringify(v: unknown): string {
  try {
    if (v instanceof Error) {
      return v.stack || `${v.name}: ${v.message}`;
    }
    if (typeof v === "string") {
      return v;
    }
    if (typeof v === "object" && v !== null) {
      return JSON.stringify(v) ?? String(v);
    }
    return String(v);
  } catch {
    return "(unserializable)";
  }
}

function modifiers(e: KeyboardEvent): string {
  const m: string[] = [];
  if (e.ctrlKey) m.push("Ctrl");
  if (e.shiftKey) m.push("Shift");
  if (e.altKey) m.push("Alt");
  if (e.metaKey) m.push("Meta");
  return m.join("+");
}

function installActions(): void {
  const click = guard((e: MouseEvent) => {
    log(e.type, `${describe(targetElement(e.target))} at ${e.clientX},${e.clientY}`);
  });
  for (const type of ["click", "dblclick", "contextmenu"]) {
    document.addEventListener(type, click as EventListener, true);
  }

  document.addEventListener(
    "keydown",
    guard((e: KeyboardEvent) => {
      const el = targetElement(e.target);
      if (isTextField(el) && e.key.length === 1) {
        log("key", `text input ${describe(el)}`);
        return;
      }
      const mod = modifiers(e);
      log("key", mod ? `${mod}+${e.key}` : e.key);
    }),
    true,
  );

  const scrollOk = makeThrottle();
  document.addEventListener(
    "scroll",
    guard((e: Event) => {
      const t = e.target ?? document;
      if (!scrollOk(t as object)) {
        return;
      }
      const el = t instanceof Document ? t.scrollingElement : (t as Element);
      log(
        "scroll",
        `${describe(targetElement(t))} top=${el?.scrollTop ?? 0} left=${el?.scrollLeft ?? 0}`,
      );
    }),
    true,
  );

  const wheelOk = makeThrottle();
  document.addEventListener(
    "wheel",
    guard((e: WheelEvent) => {
      const t = e.target ?? document;
      if (!wheelOk(t as object)) {
        return;
      }
      log("wheel", `${describe(targetElement(t))} dx=${e.deltaX} dy=${e.deltaY}`);
    }),
    { capture: true, passive: true },
  );

  let lastMove = 0;
  let lastDesc = "";
  document.addEventListener(
    "pointermove",
    guard((e: PointerEvent) => {
      const now = Date.now();
      if (now - lastMove < THROTTLE_MS) {
        return;
      }
      const desc = describe(targetElement(e.target));
      if (desc === lastDesc) {
        return;
      }
      lastMove = now;
      lastDesc = desc;
      log("pointer", `${desc} at ${e.clientX},${e.clientY}`);
    }),
    { capture: true, passive: true },
  );
}

function installWindow(): void {
  window.addEventListener("focus", () => log("window", "focus"));
  window.addEventListener("blur", () => log("window", "blur"));
  document.addEventListener("visibilitychange", () =>
    log("window", `visibilitychange ${document.visibilityState}`),
  );
  window.addEventListener("resize", () =>
    log("window", `resize ${window.innerWidth}x${window.innerHeight}`),
  );

  const watchDpr = () => {
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener(
      "change",
      guard(() => {
        log("window", `devicePixelRatio ${window.devicePixelRatio}`);
        watchDpr();
      }),
      { once: true },
    );
  };
  watchDpr();
}

function installErrors(): void {
  window.addEventListener(
    "error",
    guard((e: ErrorEvent) => {
      const t = e.target;
      if (t && t !== window && t instanceof Element) {
        const src = t.getAttribute("src") || t.getAttribute("href") || "";
        log("error", `resource load failed: <${t.tagName.toLowerCase()}> ${src}`, true);
        return;
      }
      const where = `${e.filename}:${e.lineno}:${e.colno}`;
      const stack = e.error instanceof Error && e.error.stack ? `\n${e.error.stack}` : "";
      log("error", `${e.message} at ${where}${stack}`, true);
    }),
    true,
  );

  window.addEventListener(
    "unhandledrejection",
    guard((e: PromiseRejectionEvent) => {
      log("rejection", stringify(e.reason), true);
    }),
  );

  for (const level of ["error", "warn"] as const) {
    const orig = console[level];
    console[level] = (...args: unknown[]) => {
      if (!sending) {
        sending = true;
        try {
          log(`console.${level}`, args.map(stringify).join(" "), true);
        } finally {
          sending = false;
        }
      }
      orig.apply(console, args);
    };
  }

  const root = document.getElementById("root");
  if (root) {
    let empty = root.childElementCount === 0;
    new MutationObserver(
      guard(() => {
        const now = root.childElementCount === 0;
        if (now && !empty) {
          log("root", "root became empty", true);
        }
        empty = now;
      }),
    ).observe(root, { childList: true });
  }
}

function start(): void {
  const root = document.getElementById("root");
  log(
    "start",
    `devicePixelRatio=${window.devicePixelRatio} viewport=${window.innerWidth}x${window.innerHeight} rootChildren=${root ? root.childElementCount : -1}`,
    true,
  );
  for (const install of [installErrors, installWindow, installActions]) {
    try {
      install();
    } catch {
      // 單項安裝失敗不影響其他項目.
    }
  }
  window.addEventListener("pagehide", flush);
}

try {
  start();
} catch {
  // 記錄程式本身的例外不影響產品.
}

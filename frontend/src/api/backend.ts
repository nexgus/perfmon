// 以 Wails 產生的 bindings 實作 Backend 介面. 前端只經由本檔案呼叫後端; 預覽頁的
// Vite 設定 (vite.preview.config.ts) 把本檔案換成以假資料實作的版本.
import { Browser, Clipboard, Events } from "@wailsio/runtime";
import { AppService, HostService, RecordingService, SettingsService } from "../../bindings/rsm/cmd/gui/backend";
import type { Backend, BackendEvents, FieldMax, Process } from "./types";

// 以 any 轉接 bindings 的列舉與類別型別; 兩者的 JSON 結構與 api/types.ts 相同.
const host = HostService as any;
const settings = SettingsService as any;
const recording = RecordingService as any;
const app = AppService as any;

// 後端以 JSON 解析參數, 帶小數的數值無法解析為整數型別而使呼叫失敗. 縮放, 平移與點選
// 曲線圖算出的時刻 (Unix 微秒) 與寬度可能帶小數, 送出前一律四捨五入.
const int = Math.round;

// fieldMax 取出一項最大值; 沒有出現處者視為整個記錄檔沒有數值, 回傳 null.
function fieldMax(v: any): FieldMax | null {
  if (!v || !(v.runs?.length > 0)) {
    return null;
  }
  return v.total === undefined ? { value: v.value, runs: v.runs } : { value: v.value, runs: v.runs, total: v.total };
}

// process 為缺少的成員補上預設值.
function process(x: any): Process {
  return {
    pid: x.pid ?? 0,
    start_time: x.start_time ?? null,
    user: x.user ?? "",
    cmd: x.cmd ?? "",
    cpu_util: x.cpu_util ?? null,
    cpu_mem: x.cpu_mem ?? null,
    gpus: x.gpus ?? [],
    gpu_util: x.gpu_util ?? null,
    gpu_mem: x.gpu_mem ?? null,
  };
}

// inflight 記錄每個記錄檔進行中的讀取, 供 releaseRecording 取消. 取代檔案之前須先結束對它的所有讀取.
const inflight = new Map<string, Set<any>>();

function track<T>(path: string, p: any): Promise<T> {
  let set = inflight.get(path);
  if (!set) {
    set = new Set();
    inflight.set(path, set);
  }
  const reads = set;
  reads.add(p);
  const done = () => {
    reads.delete(p);
    if (reads.size === 0 && inflight.get(path) === reads) {
      inflight.delete(path);
    }
  };
  p.then(done, done);
  return p;
}

export const backend: Backend = {
  hosts: () => host.Hosts(),
  addHost: (conn) => host.AddHost(conn),
  updateHost: (id, conn) => host.UpdateHost(id, conn),
  removeHost: (id) => host.RemoveHost(id),
  connect: (id) => host.Connect(id),
  disconnect: (id) => host.Disconnect(id),
  answerPrompt: (id, secret) => host.AnswerPrompt(id, secret),
  cancelPrompt: (id) => host.CancelPrompt(id),
  answerHostKey: (id, accept) => host.AnswerHostKey(id, accept),
  answerKeySetup: (id, choice) => host.AnswerKeySetup(id, choice),
  confirmUpload: (id) => host.ConfirmUpload(id),
  liveAll: async () => (await host.LiveAll()) ?? [],
  live: (id) => host.Live(id),
  query: (id, from, to, width, fields, logical, stats, readings) =>
    host.Query(id, int(from), int(to), int(width), fields, logical, stats, readings),
  chooseKeyFile: (title) => host.ChooseKeyFile(title),
  sshConfigDefaults: (addr) => host.SSHConfigDefaults(addr),

  recordings: async () => {
    const l = await recording.List();
    return { hosts: l?.hosts ?? [], skipped: l?.skipped ?? [] };
  },
  deleteRecordings: async (paths) => (await recording.Delete(paths)) ?? [],
  recordingInfo: (path) => track(path, recording.Info(path)),
  setDescription: (path, description) => recording.SetDescription(path, description),
  trimRecording: (path, from, to, mode, description) => recording.Trim(path, int(from), int(to), mode, description),
  saveImage: (pngBase64, defaultName) => recording.SaveImage(pngBase64, defaultName),
  releaseRecording: async (path) => {
    const reads = [...(inflight.get(path) ?? [])];
    inflight.delete(path);
    await Promise.allSettled(reads.map((p) => Promise.resolve(p.cancel())));
    await Promise.allSettled(reads);
  },
  queryRecording: (path, from, to, width, fields, logical, readings) =>
    track(path, recording.Query([path], int(from), int(to), int(width), fields, logical, readings)),
  processesAt: async (path, t) => {
    const p = await track<any>(path, recording.ProcessesAt(path, int(t)));
    if (!p) {
      return null;
    }
    return { time: p.time, processes: ((p.processes ?? []) as any[]).map(process) };
  },
  maxima: async (path) => {
    const m = await track<any>(path, recording.Maxima(path));
    const gpus = ((m?.gpus ?? []) as any[]).map((g) => {
      const fields: Record<string, FieldMax> = {};
      for (const [k, v] of Object.entries((g.fields ?? {}) as Record<string, any>)) {
        const x = fieldMax(v);
        if (x) {
          fields[k] = x;
        }
      }
      return { id: g.id, fields };
    });
    const cpus = ((m?.cpus ?? []) as any[]).map((c) => ({
      id: c.id,
      util: fieldMax(c.util),
      temp: fieldMax(c.temp),
      clock: fieldMax(c.clock),
    }));
    const mem = m?.memory;
    const memory = mem ? { mem: fieldMax(mem.mem), swap: fieldMax(mem.swap) } : null;
    const sys = m?.system;
    const system = sys
      ? {
          pressure_cpu: fieldMax(sys.pressure_cpu),
          pressure_io: fieldMax(sys.pressure_io),
          pressure_memory: fieldMax(sys.pressure_memory),
          load: fieldMax(sys.load),
          tasks: fieldMax(sys.tasks),
        }
      : null;
    return { system, cpus, memory, gpus };
  },
  sampleAt: async (path, t) => {
    const s = await track<any>(path, recording.SampleAt(path, int(t)));
    return s
      ? {
          time: s.time,
          gpus: s.gpus ?? [],
          cpus: s.cpus ?? [],
          memory: s.memory ?? null,
          load_avg: s.load_avg ?? null,
          system: s.system ?? null,
        }
      : null;
  },

  getSettings: () => settings.Get(),
  choices: () => settings.Choices(),
  setAppearance: (v) => settings.SetAppearance(v),
  setLanguage: (v) => settings.SetLanguage(v),
  setSizeUnits: (v) => settings.SetSizeUnits(v),
  setCardsPerRow: (n) => settings.SetCardsPerRow(n),
  setCurves: (curves) => settings.SetCurves(curves),
  setSystemCurves: (curves) => settings.SetSystemCurves(curves),
  setCPUCurves: (curves) => settings.SetCPUCurves(curves),
  setMemoryCurves: (curves) => settings.SetMemoryCurves(curves),
  setScaleCurve: (kind, curve) => settings.SetScaleCurve(kind, curve),
  setChartsHidden: (hidden) => settings.SetChartsHidden(hidden),
  setReadoutBars: (on) => settings.SetReadoutBars(on),
  setLineWidth: (w) => settings.SetLineWidth(w),
  setSidebarCollapsed: (collapsed) => settings.SetSidebarCollapsed(collapsed),
  setHiddenDevices: (hostID, hidden) => settings.SetHiddenDevices(hostID, hidden),
  setLogicalCPUCurves: (hostID, ids) => settings.SetLogicalCPUCurves(hostID, ids),
  setProcessesCollapsed: (hostID, collapsed) => settings.SetProcessesCollapsed(hostID, collapsed),
  setMaximaCollapsed: (hostID, collapsed) => settings.SetMaximaCollapsed(hostID, collapsed),
  setProcessSort: (hostID, sort) => settings.SetProcessSort(hostID, sort),
  setProcessFilter: (hostID, filter) => settings.SetProcessFilter(hostID, filter),
  setRecordingsHost: (host) => settings.SetRecordingsHost(host),
  setExportImage: (v) => settings.SetExportImage(v),

  about: () => app.About(),
  confirmQuit: () => app.ConfirmQuit(),
  copyText: async (text) => {
    await Clipboard.SetText(text);
  },
  openURL: async (url) => {
    await Browser.OpenURL(url);
  },

  on<K extends keyof BackendEvents>(name: K, cb: (data: BackendEvents[K]) => void) {
    return Events.On(name, (ev: any) => cb(ev.data as BackendEvents[K]));
  },
};

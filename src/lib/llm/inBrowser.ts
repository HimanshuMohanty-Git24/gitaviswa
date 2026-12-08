"use client";
// The in-browser model, seen from the page: what this device can run, which models are already downloaded,
// and a single Web Worker that loads one model at a time and streams its answers.
import { create } from "zustand";
import { PROVIDERS } from "./providers";
import type { WorkerIn, WorkerOut } from "./inference.worker";
import { planFor, type DeviceInfo, type LoadPlan } from "./localModel";

const CACHE = "transformers-cache";
export const BROWSER_MODELS = PROVIDERS.browser.models;

// ── device ──────────────────────────────────────────────────────────────────────────────────────────────────

let device: Promise<DeviceInfo> | null = null;
export function detectDevice(): Promise<DeviceInfo> {
  device ??= (async () => {
    const nav = navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<GpuAdapter | null> }; deviceMemory?: number; userAgentData?: { mobile?: boolean } };
    const mobile = nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(nav.userAgent);
    const base = { memoryGB: nav.deviceMemory, cores: nav.hardwareConcurrency, mobile };
    try {
      const adapter = await nav.gpu?.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) return { ...base, webgpu: false, f16: false };
      const info = adapter.info;
      return { ...base, webgpu: true, f16: adapter.features.has("shader-f16"), gpu: [info?.vendor, info?.architecture || info?.description].filter(Boolean).join(" ") || undefined };
    } catch {
      return { ...base, webgpu: false, f16: false };
    }
  })();
  return device;
}
interface GpuAdapter {
  features: Set<string>;
  info?: { vendor?: string; architecture?: string; description?: string };
}

export async function planForModel(id: string): Promise<LoadPlan | null> {
  const m = BROWSER_MODELS.find((x) => x.id === id);
  return m ? planFor(m, await detectDevice()) : null;
}

// ── downloads (Cache Storage, read directly so Settings needs no worker) ───────────────────────────────────────

const fileUrl = (id: string, path: string) => `https://huggingface.co/${id}/resolve/main/${path}`;

/** The models whose weights for this device are already in the browser. */
export async function downloadedModels(): Promise<Set<string>> {
  const out = new Set<string>();
  if (typeof caches === "undefined") return out;
  try {
    const cache = await caches.open(CACHE);
    const keys = (await cache.keys()).map((r) => r.url);
    for (const m of BROWSER_MODELS) if (keys.some((u) => u.startsWith(fileUrl(m.id, "onnx/model_")) && /\.onnx$/.test(u))) out.add(m.id);
  } catch {}
  return out;
}

/** Delete every file of a model from the browser. */
export async function removeModel(id: string): Promise<number> {
  if (typeof caches === "undefined") return 0;
  const cache = await caches.open(CACHE);
  const prefix = `https://huggingface.co/${id}/`;
  const keys = (await cache.keys()).filter((r) => r.url.startsWith(prefix));
  await Promise.all(keys.map((k) => cache.delete(k)));
  if (useLocalModel.getState().loadedKey?.startsWith(`${id}|`)) resetWorker();
  return keys.length;
}

export async function storageEstimate(): Promise<{ usedMB: number; freeMB: number; persisted: boolean } | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  const persisted = (await navigator.storage.persisted?.()) ?? false;
  return { usedMB: Math.round((e.usage ?? 0) / 1e6), freeMB: Math.round(((e.quota ?? 0) - (e.usage ?? 0)) / 1e6), persisted };
}

// ── the worker ──────────────────────────────────────────────────────────────────────────────────────────────

export interface LocalModelState {
  status: "idle" | "loading" | "ready" | "error";
  /** model id being loaded or loaded */
  model: string | null;
  loadedKey: string | null;
  progress: { loaded: number; total: number } | null;
  note: string | null;
  error: string | null;
  tokensPerSecond: number | null;
}

export const useLocalModel = create<LocalModelState>(() => ({ status: "idle", model: null, loadedKey: null, progress: null, note: null, error: null, tokensPerSecond: null }));

let worker: Worker | null = null;
let loading: { key: string; promise: Promise<void> } | null = null;
let nextId = 1;
const jobs = new Map<number, { onToken?: (t: string) => void; resolve: (r: { text: string; tokensPerSecond: number | null }) => void; reject: (e: Error) => void }>();
let loadWaiters: { key: string; resolve: () => void; reject: (e: Error) => void } | null = null;

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./inference.worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", (e: MessageEvent<WorkerOut>) => {
    const m = e.data;
    if (m.type === "progress") useLocalModel.setState({ progress: { loaded: m.loaded, total: m.total } });
    else if (m.type === "status") useLocalModel.setState({ note: m.text });
    else if (m.type === "ready") {
      // A load that was superseded while queued still reports ready; only the latest one counts.
      if (loadWaiters && loadWaiters.key !== m.key) return;
      useLocalModel.setState({ status: "ready", loadedKey: m.key, note: null, error: null });
      loadWaiters?.resolve();
      loadWaiters = null;
    } else if (m.type === "token") jobs.get(m.id)?.onToken?.(m.text);
    else if (m.type === "done") {
      jobs.get(m.id)?.resolve({ text: m.text, tokensPerSecond: m.tokensPerSecond });
      jobs.delete(m.id);
      if (m.tokensPerSecond) useLocalModel.setState({ tokensPerSecond: m.tokensPerSecond });
    } else if (m.type === "error") {
      const err = new Error(friendlyError(m.message));
      if (m.id != null) {
        jobs.get(m.id)?.reject(err);
        jobs.delete(m.id);
      } else {
        useLocalModel.setState({ status: "error", error: err.message, note: null });
        loadWaiters?.reject(err);
        loadWaiters = null;
      }
    }
  });
  worker.addEventListener("error", (e) => {
    const err = new Error(friendlyError(e.message || "The model worker stopped."));
    loadWaiters?.reject(err);
    loadWaiters = null;
    for (const j of jobs.values()) j.reject(err);
    jobs.clear();
    resetWorker();
    useLocalModel.setState({ status: "error", error: err.message });
  });
  return worker;
}

/** Stop the worker and free the model's memory (it stays downloaded). */
export function resetWorker() {
  worker?.terminate();
  worker = null;
  loading = null;
  const stopped = new Error("Stopped.");
  loadWaiters?.reject(stopped);
  loadWaiters = null;
  for (const j of jobs.values()) j.reject(stopped);
  jobs.clear();
  useLocalModel.setState({ status: "idle", loadedKey: null, progress: null, note: null });
}

function friendlyError(msg: string): string {
  if (/out of memory|OOM|allocation|Aborted\(\)|memory access out of bounds/i.test(msg)) return "This device ran out of memory for that model. Choose a smaller one.";
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return "The model could not be downloaded. Check the connection and try again.";
  if (/QuotaExceeded|quota/i.test(msg)) return "The browser has no room left to store the model. Remove a downloaded model or free some space.";
  if (/webgpu|GPUAdapter|device lost/i.test(msg)) return `The graphics chip could not run the model (${msg.slice(0, 120)}).`;
  return msg.slice(0, 240);
}

/** Load a model in the worker (downloading it the first time). Resolves when it is ready to answer. */
export async function ensureLoaded(id: string): Promise<LoadPlan> {
  const plan = await planForModel(id);
  if (!plan) throw new Error("This model needs a graphics chip with WebGPU, which this browser does not offer. Choose a smaller model.");
  const key = `${id}|${plan.device}|${plan.dtype}`;
  const s = useLocalModel.getState();
  if (s.status === "ready" && s.loadedKey === key && worker) return plan;
  if (loading?.key === key) return loading.promise.then(() => plan);
  // Ask the browser to keep these files when space runs low (it may decline; then they can be evicted).
  navigator.storage?.persist?.().catch(() => {});
  useLocalModel.setState({ status: "loading", model: id, progress: null, error: null, note: null });
  const promise = new Promise<void>((resolve, reject) => {
    loadWaiters?.reject(new Error("Another model was chosen."));
    loadWaiters = { key, resolve, reject };
    getWorker().postMessage({ type: "load", model: id, device: plan.device, dtype: plan.dtype } satisfies WorkerIn);
  }).finally(() => {
    if (loading?.key === key) loading = null;
  });
  loading = { key, promise };
  await promise;
  return plan;
}

/** Stream one answer. Aborting the signal stops generation; the text so far is returned. */
export async function generateLocal(opts: { model: string; messages: { role: string; content: string }[]; maxNewTokens: number; temperature: number; onToken?: (t: string) => void; signal?: AbortSignal }): Promise<{ text: string; tokensPerSecond: number | null }> {
  await ensureLoaded(opts.model);
  const id = nextId++;
  const w = getWorker();
  const onAbort = () => w.postMessage({ type: "stop" } satisfies WorkerIn);
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      jobs.set(id, { onToken: opts.onToken, resolve, reject });
      w.postMessage({ type: "generate", id, messages: opts.messages, maxNewTokens: opts.maxNewTokens, temperature: opts.temperature } satisfies WorkerIn);
    });
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

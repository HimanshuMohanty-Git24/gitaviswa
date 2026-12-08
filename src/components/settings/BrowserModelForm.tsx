"use client";
// Settings for the model that runs inside this browser: what this device can run, a choice of models with their
// real download sizes, download progress, and removal of downloaded models.
import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, Cpu, Download, HardDrive, LoaderCircle, PlugZap, Square, Trash2 } from "lucide-react";
import { useSettings } from "@/lib/store/settingsStore";
import { PROVIDERS } from "@/lib/llm/providers";
import { BROWSER_MODELS, detectDevice, downloadedModels, ensureLoaded, generateLocal, removeModel, resetWorker, storageEstimate, useLocalModel } from "@/lib/llm/inBrowser";
import { planFor, recommendModel, tooLarge, type DeviceInfo } from "@/lib/llm/localModel";
import { Notice } from "@/components/ui/primitives";

const mbText = (mb: number) => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`);

export function BrowserModelForm() {
  const info = PROVIDERS.browser;
  const active = useSettings((s) => s.active);
  const saved = useSettings((s) => s.models.browser);
  const lm = useLocalModel();
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [have, setHave] = useState<Set<string>>(new Set());
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof storageEstimate>>>(null);
  const [choice, setChoice] = useState<string>(saved || "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(async () => {
    const [h, st] = await Promise.all([downloadedModels(), storageEstimate().catch(() => null)]);
    setHave(h);
    setStorage(st);
  }, []);

  useEffect(() => {
    detectDevice().then((d) => {
      setDevice(d);
      setChoice((c) => c || saved || recommendModel(BROWSER_MODELS, d) || info.defaultModel);
    });
    refresh();
  }, [refresh, saved, info.defaultModel]);

  const recommended = device ? recommendModel(BROWSER_MODELS, device) : null;
  const picked = BROWSER_MODELS.find((m) => m.id === choice);
  const plan = picked && device ? planFor(picked, device) : null;
  const busy = lm.status === "loading";
  const inUse = active === "browser";
  const loadedHere = lm.status === "ready" && lm.loadedKey?.startsWith(`${choice}|`);

  const use = async () => {
    if (!picked) return;
    setMsg(null);
    await useSettings.getState().saveProvider("browser", { model: picked.id, makeDefault: true });
    try {
      await ensureLoaded(picked.id);
      setMsg({ ok: true, text: `${picked.label} is ready. Answers in Ask are now written on this device, and nothing you type leaves it.` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    refresh();
  };

  const test = async () => {
    if (!picked) return;
    setTesting(true);
    setMsg(null);
    const t0 = performance.now();
    try {
      const r = await generateLocal({ model: picked.id, messages: [{ role: "user", content: "In one short sentence, what is the Bhagavad Gita?" }], maxNewTokens: 48, temperature: 0 });
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      setMsg({ ok: true, text: `Replied in ${secs} s${r.tokensPerSecond ? `, writing about ${r.tokensPerSecond} tokens a second` : ""}: “${r.text.trim().slice(0, 160)}”` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setTesting(false);
    refresh();
  };

  const remove = async (id: string) => {
    const n = await removeModel(id);
    setMsg({ ok: true, text: n ? `Removed ${BROWSER_MODELS.find((m) => m.id === id)?.label} from this browser.` : "Nothing was stored for that model." });
    refresh();
  };

  const expected = plan ? plan.sizeMB * 1e6 : 0;
  const total = Math.max(lm.progress?.total ?? 0, expected);
  const pct = busy && total ? Math.min(100, Math.round(((lm.progress?.loaded ?? 0) / total) * 100)) : 0;

  return (
    <div className="space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-[17px] font-semibold text-text">{info.name}</h3>
          <span className="text-[11.5px] text-text-3">No key, nothing leaves this device</span>
        </div>
        <p className="mt-0.5 max-w-[62ch] text-[13px] leading-[1.5] text-text-3">
          A small open model is downloaded once and then runs inside this browser, offline as well. Its answers are simpler than a hosted model&apos;s, and each one is checked: when a reply cites a verse that does not exist or goes in circles, Ask shows the answer composed from the graph instead.
        </p>
      </div>

      {device && (
        <div className="grid gap-1.5 text-[12.5px] text-text-2 sm:grid-cols-2">
          <div className="flex items-start gap-2 rounded-2 border border-line px-3 py-2">
            <Cpu size={14} className="mt-0.5 shrink-0 text-text-3" />
            <span>
              {device.webgpu ? (
                <>
                  Graphics chip available (WebGPU){device.gpu ? `: ${device.gpu}` : ""}.{" "}
                  {device.f16 ? "Models run on it." : "It lacks 16-bit support, so the larger builds are used."}
                </>
              ) : (
                <>No WebGPU in this browser: models run on the processor, which is slower. Chrome or Edge on a computer usually offer WebGPU.</>
              )}
              {device.memoryGB ? ` About ${device.memoryGB >= 8 ? "8 GB or more" : `${device.memoryGB} GB`} of memory.` : ""}
            </span>
          </div>
          <div className="flex items-start gap-2 rounded-2 border border-line px-3 py-2">
            <HardDrive size={14} className="mt-0.5 shrink-0 text-text-3" />
            <span>
              {storage ? `This site stores ${mbText(storage.usedMB)} in this browser; ${mbText(storage.freeMB)} is free.` : "Storage use is not reported by this browser."}
              {storage && !storage.persisted && have.size > 0 ? " The browser may clear downloads when space runs low." : ""}
            </span>
          </div>
        </div>
      )}

      <div role="radiogroup" aria-label="In-browser model" className="space-y-1.5">
        {BROWSER_MODELS.map((m) => {
          const p = device ? planFor(m, device) : null;
          const off = !!device && !p;
          const big = !!p && !!device && tooLarge(p, device);
          return (
            <div key={m.id} className={`flex items-stretch gap-1 rounded-2 border transition-colors ${choice === m.id ? "border-accent-line bg-accent-soft" : "border-line"} ${off ? "opacity-60" : ""}`}>
              <button type="button" role="radio" aria-checked={choice === m.id} disabled={off || busy} className="min-w-0 flex-1 px-3 py-2.5 text-left disabled:cursor-not-allowed" onClick={() => setChoice(m.id)}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-[13.5px] font-medium text-text">{m.label}</span>
                  <span className="text-[11.5px] text-text-3">{off ? "Needs WebGPU" : p ? `${mbText(p.sizeMB)} download` : `${mbText(m.sizeMB!.webgpu)} download`}</span>
                  {recommended === m.id && <span className="text-[11px] font-medium text-accent-text">Suggested for this device</span>}
                  {have.has(m.id) && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-good">
                      <Check size={11} /> Downloaded
                    </span>
                  )}
                  {big && <span className="text-[11px] text-danger">May be too large for this device</span>}
                </div>
                <div className="mt-0.5 text-[12px] leading-4 text-text-3">{m.note}</div>
              </button>
              {have.has(m.id) && (
                <button type="button" className="btn btn-ghost btn-icon my-auto mr-1.5 shrink-0" disabled={busy} onClick={() => remove(m.id)} aria-label={`Remove ${m.label} from this browser`} title="Remove the download">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {busy && (
        <div role="status" aria-live="polite">
          <div className="mb-1 flex justify-between text-[12px] text-text-3">
            <span>{lm.note || (lm.progress?.loaded ? `Downloading ${lm.model ? BROWSER_MODELS.find((m) => m.id === lm.model)?.label : "the model"}` : "Starting")}</span>
            {!lm.note && lm.progress?.loaded ? <span>{`${Math.round((lm.progress.loaded ?? 0) / 1e6)} of ${Math.round(total / 1e6)} MB`}</span> : null}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${lm.note ? 100 : pct}%` }} />
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-5">
        <button type="button" className="btn btn-primary" disabled={!plan || busy} onClick={use}>
          {busy ? <LoaderCircle size={14} className="animate-spin" /> : have.has(choice) ? <Check size={14} /> : <Download size={14} />}
          {busy ? "Preparing" : inUse && loadedHere ? "In use" : have.has(choice) ? "Use this model" : plan ? `Download ${mbText(plan.sizeMB)} and use` : "Download and use"}
        </button>
        <button type="button" className="btn" disabled={!plan || busy || testing || !have.has(choice)} onClick={test}>
          {testing ? <LoaderCircle size={14} className="animate-spin" /> : <PlugZap size={14} />} {testing ? "Testing" : "Test on this device"}
        </button>
        {(lm.status === "ready" || busy) && (
          <button type="button" className="btn btn-ghost ml-auto" onClick={() => (resetWorker(), setMsg({ ok: true, text: "Stopped. The model's memory is freed; downloads are kept." }))}>
            <Square size={13} /> {busy ? "Cancel" : "Free memory"}
          </button>
        )}
      </div>
      {lm.status === "error" && lm.error && !msg && <p className="text-[12.5px] leading-[1.45] text-danger">{lm.error}</p>}
      {msg && (
        <p className={`text-[12.5px] leading-[1.45] ${msg.ok ? "text-good" : "text-danger"}`} role="status">
          {msg.text}
        </p>
      )}
      {device?.mobile && <Notice>On a phone, the smallest model is the one likely to fit. Keep the screen on while it downloads.</Notice>}

      <details className="group text-[12.5px] text-text-3">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-text-2 hover:text-text">
          <ChevronDown size={14} className="-rotate-90 transition-transform group-open:rotate-0" /> Where the model comes from
        </summary>
        <p className="mt-2 pl-5 leading-5">
          The files are open models published by the ONNX Community on huggingface.co, and the engine that runs them (ONNX Runtime) is fetched from cdn.jsdelivr.net the first time. Both are kept in this browser&apos;s storage and are used offline afterwards. Your questions and the answers stay on this device. Removing a download frees the space; the model can be downloaded again at any time.
        </p>
      </details>
    </div>
  );
}

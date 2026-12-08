"use client";
import { ADDRESSED, currentConnection, useSettings } from "@/lib/store/settingsStore";
import { modelLabel, PROVIDERS } from "./providers";
import { fitsForTranslation, localMessages, reviewLocalAnswer } from "./localModel";

export interface StreamResult {
  ok: boolean;
  text: string;
  error?: string;
  code?: string;
  provider?: string;
  model?: string;
  /** set when the configured model was retired and the server substituted another */
  fallbackFrom?: string;
}

type Mode = "chat" | "bridge" | "translate" | "analyze" | "commentary";

/** Stream a completion through /api/chat with the user's active provider (BYOK key sent per request, never stored server-side unless saved). */
export async function streamFromApi(opts: {
  mode: Mode;
  question: string;
  context?: string;
  /** a shorter version of `context` for the in-browser model (small models read slowly and lose long contexts) */
  grounding?: string;
  history?: { role: "user" | "assistant"; content: string }[];
  onToken?: (t: string, full: string) => void;
  signal?: AbortSignal;
}): Promise<StreamResult> {
  const s = useSettings.getState();
  const conn = currentConnection(s);
  if (!conn) return { ok: false, text: "", code: "no-key", error: "No LLM provider connected." };
  if (conn.provider === "browser") return streamInBrowser(conn.model, opts);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = s.keys[conn.provider];
  if (key) headers["x-gitaviswa-key"] = key;
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers,
      signal: opts.signal,
      body: JSON.stringify({
        mode: opts.mode,
        provider: conn.provider,
        model: conn.model,
        baseUrl: ADDRESSED.includes(conn.provider) ? s.baseUrls[conn.provider] : undefined,
        question: opts.question,
        context: opts.context,
        history: opts.history,
      }),
    });
  } catch (e) {
    return { ok: false, text: "", code: "network", error: (e as Error).message };
  }
  if (!res.ok || !res.body) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    return { ok: false, text: "", code: j.code || "upstream", error: j.error || `HTTP ${res.status}` };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = dec.decode(value, { stream: true });
      text += chunk;
      opts.onToken?.(chunk, text);
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") return { ok: false, text, code: "network", error: (e as Error).message };
  }
  return {
    ok: true,
    text,
    provider: res.headers.get("X-GitaViswa-Provider") || PROVIDERS[conn.provider].name,
    model: res.headers.get("X-GitaViswa-Model") || conn.model,
    fallbackFrom: res.headers.get("X-GitaViswa-Model-Fallback") || undefined,
  };
}

/** The same contract, answered by the model running in this browser. Loaded on demand so other visitors never fetch it. */
async function streamInBrowser(model: string, opts: Parameters<typeof streamFromApi>[0]): Promise<StreamResult> {
  const name = PROVIDERS.browser.name;
  const label = modelLabel("browser", model);
  try {
    const { generateLocal, planForModel } = await import("./inBrowser");
    const plan = await planForModel(model);
    // Reading the prompt dominates on the processor, so give it less to read there.
    const budget = plan?.device === "webgpu" ? 6000 : 3200;
    if (!fitsForTranslation(opts.mode, opts.context, budget))
      return { ok: false, text: "", code: "too-long", error: `This passage is too long for ${label} in this browser. A hosted model in Settings can translate it.`, provider: name, model: label };
    const messages = localMessages({ mode: opts.mode, question: opts.question, context: opts.grounding || opts.context, history: opts.history, budget });
    let full = "";
    const out = await generateLocal({
      model,
      messages,
      maxNewTokens: opts.mode === "chat" ? 420 : opts.mode === "analyze" ? 320 : 360,
      temperature: opts.mode === "chat" || opts.mode === "bridge" ? 0.4 : 0.1,
      signal: opts.signal,
      onToken: (t) => {
        full += t;
        // Hide a thinking block while it streams (Qwen3 can still emit an empty one).
        opts.onToken?.(t, full.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").trimStart());
      },
    });
    const review = reviewLocalAnswer(out.text, { chat: opts.mode === "chat", question: opts.question });
    if (!review.ok && !opts.signal?.aborted) return { ok: false, text: review.text, code: "ungrounded", error: review.reason, provider: name, model: label };
    return { ok: true, text: review.text, provider: name, model: label };
  } catch (e) {
    return { ok: false, text: "", code: "in-browser", error: (e as Error).message, provider: name, model: label };
  }
}

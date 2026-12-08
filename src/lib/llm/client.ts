import Anthropic from "@anthropic-ai/sdk";
import { PROVIDERS, type ProviderId } from "./providers";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ResolvedProvider {
  id: ProviderId;
  url: string;
  base: string;
  apiKey: string | null;
  model: string;
  /** the model the caller asked for (differs from `model` when a retired model was substituted) */
  requested: string;
  keySource: "request" | "env" | "none";
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: "no-key" | "upstream" | "network" | "bad-request",
  ) {
    super(message);
  }
}

/**
 * Pick credentials: a key sent by the browser (BYOK) wins, otherwise the server's .env when `serverKeys` allows it.
 * `baseUrl` (Ollama, custom endpoints) is passed only for requests from this computer, so a deployment cannot be
 * used to reach an address a visitor chooses.
 */
export function resolveProvider(id: ProviderId, opts: { apiKey?: string | null; model?: string | null; baseUrl?: string | null; serverKeys: boolean }): ResolvedProvider {
  const p = PROVIDERS[id];
  if (p.inBrowser) throw new ProviderError(`${p.name} runs in the visitor's browser; the server does not relay it.`, 400, "bad-request");
  const envKey = opts.serverKeys && p.envKey ? process.env[p.envKey]?.trim() || null : null;
  const apiKey = opts.apiKey?.trim() || envKey;
  const model = opts.model?.trim() || process.env[p.envModel]?.trim() || p.defaultModel;
  let base = p.baseUrl;
  if (p.envBaseUrl) {
    // The server's own address (.env) follows the same rule as its keys: this computer, or shared on purpose.
    const chosen = opts.baseUrl?.trim() || (opts.serverKeys ? process.env[p.envBaseUrl]?.trim() : undefined);
    if (id === "custom" && !chosen) throw new ProviderError("Enter the address of your OpenAI-compatible server. Custom endpoints work only when GitaViśva runs on your own computer.", 400, "bad-request");
    base = (chosen || p.baseUrl).replace(/\/+$/, "");
    if (id === "ollama" && !base.endsWith("/v1")) base = `${base}/v1`;
  }
  if (p.envKey && !p.keyOptional && !apiKey) throw new ProviderError(`No API key configured for ${p.name}.`, 400, "no-key");
  const remembered = fallbackFor.get(`${id}|${model}`);
  return {
    id,
    base,
    url: `${base}/chat/completions`,
    apiKey: apiKey ?? null,
    model: remembered || model,
    requested: model,
    keySource: opts.apiKey?.trim() ? "request" : envKey ? "env" : "none",
  };
}

function headers(p: ResolvedProvider): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (p.apiKey) h.Authorization = `Bearer ${p.apiKey}`;
  if (p.id === "openrouter") {
    h["HTTP-Referer"] = "https://github.com/gitaviswa";
    h["X-Title"] = "GitaViswa";
  }
  return h;
}

type StreamOpts = { temperature?: number; maxTokens?: number; signal?: AbortSignal };

const isReasoningModel = (m: string) => /gpt-oss|qwen3|deepseek|o[134]|reason|think|gpt-[5-9]|gemini-[3-9]|grok-4|magistral|nemotron/i.test(m);

// ── request shape: each provider and model accepts a slightly different set of parameters ─────────────────
// OpenAI's reasoning models want max_completion_tokens; some models reject temperature or reasoning_effort.
// When a provider answers 400 naming a parameter, adapt the request, retry, and remember it for this process.

interface Shape {
  tokens: "max_tokens" | "max_completion_tokens";
  drop: Set<string>;
}
const shapes = new Map<string, Shape>();
const shapeFor = (p: ResolvedProvider): Shape => {
  const key = `${p.id}|${p.model}`;
  let s = shapes.get(key);
  if (!s) shapes.set(key, (s = { tokens: p.id === "openai" ? "max_completion_tokens" : "max_tokens", drop: new Set() }));
  return s;
};

/** Low reasoning effort keeps first-token latency down where the provider supports the parameter. */
function effortFor(p: ResolvedProvider): string | null {
  if (p.id === "groq") return /gpt-oss/.test(p.model) ? "low" : null;
  return p.id === "openai" || p.id === "gemini" ? "low" : null;
}

function requestBody(p: ResolvedProvider, messages: ChatMessage[], opts: StreamOpts, shape: Shape): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: p.model,
    messages,
    stream: true,
    temperature: opts.temperature ?? 0.5,
    // Reasoning models spend tokens before answering; give them headroom.
    [shape.tokens]: opts.maxTokens ?? (isReasoningModel(p.model) ? 2400 : 1100),
  };
  const effort = effortFor(p);
  if (effort) body.reasoning_effort = effort;
  for (const k of shape.drop) delete body[k];
  return body;
}

const PARAMS = ["max_completion_tokens", "max_tokens", "reasoning_effort", "temperature", "top_p"];

/** The parameter a 400/422 error complains about, if it names one (the first one it mentions). */
export function rejectedParam(message: string): string | null {
  if (!/unsupported|not supported|does not support|unrecognized|unknown (?:parameter|field|argument)|extra (?:inputs|fields)|not permitted|not allowed|only the default/i.test(message)) return null;
  let best: string | null = null;
  let at = Infinity;
  for (const k of PARAMS) {
    const i = message.indexOf(k);
    if (i >= 0 && i < at) [best, at] = [k, i];
  }
  return best;
}

function adapt(shape: Shape, param: string): boolean {
  if (param === "max_tokens" && shape.tokens === "max_tokens") return (shape.tokens = "max_completion_tokens"), true;
  if (param === "max_completion_tokens" && shape.tokens === "max_completion_tokens") return (shape.tokens = "max_tokens"), true;
  if (param === "max_tokens" || param === "max_completion_tokens" || shape.drop.has(param)) return false;
  shape.drop.add(param);
  return true;
}

/** Stream text deltas from any OpenAI-compatible endpoint, or from Anthropic's Messages API. */
export async function* streamChat(p: ResolvedProvider, messages: ChatMessage[], opts: StreamOpts = {}): AsyncGenerator<string> {
  if (!p.model) throw new ProviderError(`Type the id of the model your ${PROVIDERS[p.id].name} endpoint serves.`, 400, "bad-request");
  if (PROVIDERS[p.id].protocol === "anthropic") return yield* streamAnthropic(p, messages, opts);
  const shape = shapeFor(p);
  let res: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      res = await fetch(p.url, { method: "POST", headers: headers(p), body: JSON.stringify(requestBody(p, messages, opts, shape)), signal: opts.signal });
    } catch (e) {
      throw new ProviderError(`Could not reach ${PROVIDERS[p.id].name}: ${(e as Error).message}`, 502, "network");
    }
    if (res.ok && res.body) break;
    const body = await res.text().catch(() => "");
    let msg = body.slice(0, 400);
    try {
      const j = JSON.parse(body);
      msg = j.error?.message || j.message || j.detail?.[0]?.msg || msg;
    } catch {}
    const param = res.status === 400 || res.status === 422 ? rejectedParam(String(msg)) : null;
    if (param && adapt(shape, param)) continue;
    throw new ProviderError(`${PROVIDERS[p.id].name} responded ${res.status}: ${msg}`, res.status, "upstream");
  }
  if (!res?.ok || !res.body) throw new ProviderError(`${PROVIDERS[p.id].name} rejected every request shape tried.`, 400, "upstream");

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let inThink = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const j = JSON.parse(data);
        let delta: string = j.choices?.[0]?.delta?.content ?? "";
        if (!delta) continue;
        // Reasoning models (e.g. DeepSeek R1) may inline <think>…</think>; keep only the answer.
        if (delta.includes("<think>")) inThink = true;
        if (inThink) {
          const end = delta.indexOf("</think>");
          if (end < 0) continue;
          delta = delta.slice(end + 8);
          inThink = false;
        }
        if (delta) yield delta;
      } catch {
        // partial / keep-alive line
      }
    }
  }
}

// ── Anthropic: the Messages API through the official SDK ──────────────────────────────────────────────────

/** Models whose refusals can be re-run on another Claude model inside the same call (server-side fallbacks). */
const WITH_FALLBACKS = /^claude-(fable-5(-[12])?|opus-5(-5)?|sonnet-5-5)$/;
/** Models that take output_config.effort (Claude 4.6 and later); older ids typed by hand go without it. */
const WITH_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-(opus|sonnet)-4-[6-9]/;

function anthropicError(e: unknown): ProviderError | null {
  if (e instanceof Anthropic.APIUserAbortError) return null;
  if (e instanceof Anthropic.NotFoundError) return new ProviderError(`Anthropic responded 404: model not found: ${e.message}`, 404, "upstream");
  if (e instanceof Anthropic.AuthenticationError) return new ProviderError(`Anthropic responded 401: the API key was not accepted.`, 401, "upstream");
  if (e instanceof Anthropic.RateLimitError) return new ProviderError(`Anthropic responded 429: rate limited, try again shortly.`, 429, "upstream");
  if (e instanceof Anthropic.APIConnectionError) return new ProviderError(`Could not reach Anthropic: ${e.message}`, 502, "network");
  if (e instanceof Anthropic.APIError) return new ProviderError(`Anthropic responded ${e.status ?? ""}: ${e.message}`, e.status ?? 502, "upstream");
  return new ProviderError(`Anthropic request failed: ${(e as Error).message}`, 502, "upstream");
}

async function* streamAnthropic(p: ResolvedProvider, messages: ChatMessage[], opts: StreamOpts): AsyncGenerator<string> {
  const client = new Anthropic({ apiKey: p.apiKey ?? undefined, maxRetries: 1 });
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = messages.filter((m): m is ChatMessage & { role: "user" | "assistant" } => m.role !== "system");
  while (turns[0]?.role === "assistant") turns.shift(); // the conversation must start with the user
  try {
    // No temperature: current Claude models reject sampling parameters. Thinking is adaptive by default, and
    // low effort suits short grounded answers; max_tokens leaves room for thinking plus the reply.
    const stream = client.beta.messages.stream(
      {
        model: p.model,
        max_tokens: 16000,
        ...(system ? { system } : {}),
        messages: turns.map((m) => ({ role: m.role, content: m.content })),
        ...(WITH_EFFORT.test(p.model) ? { output_config: { effort: "low" as const } } : {}),
        ...(WITH_FALLBACKS.test(p.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal: opts.signal },
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield event.delta.text;
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") yield "\n\nClaude declined to answer this request.";
  } catch (e) {
    const err = anthropicError(e);
    if (err) throw err;
  }
}

// ── model discovery & retired-model fallback ─────────────────────────────────────────────────────
// Providers retire models (Groq dropped llama-3.3-70b-versatile in 2026). When a configured model is gone we
// pick the best available chat model, remember the substitution for this server process, and tell the user.

const NON_CHAT = /whisper|tts|orpheus|guard|embed|moderation|transcri|speech|vision-preview|dall-e|image|realtime|audio|sora|ocr|babbage|davinci|computer-use|search-preview/i;
const modelCache = new Map<string, { at: number; ids: string[] }>();
const fallbackFor = new Map<string, string>();

export async function listModels(p: ResolvedProvider): Promise<string[]> {
  const cacheKey = `${p.id}|${p.base}|${p.apiKey?.slice(-6) ?? ""}`;
  const hit = modelCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.ids;
  let ids: string[];
  if (PROVIDERS[p.id].protocol === "anthropic") {
    ids = [];
    try {
      for await (const m of new Anthropic({ apiKey: p.apiKey ?? undefined, maxRetries: 1, timeout: 15_000 }).models.list()) ids.push(m.id);
    } catch (e) {
      throw anthropicError(e) ?? e;
    }
  } else {
    let res: Response;
    try {
      res = await fetch(`${p.base}/models`, { headers: headers(p), signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new ProviderError(`Could not list ${PROVIDERS[p.id].name} models: ${(e as Error).message}`, 502, "network");
    }
    if (!res.ok) throw new ProviderError(`${PROVIDERS[p.id].name} /models responded ${res.status}`, res.status, "upstream");
    const j = (await res.json()) as { data?: { id: string; active?: boolean }[] };
    // Gemini lists ids as "models/gemini-…"; requests take the bare id.
    ids = (j.data || []).filter((m) => m.active !== false).map((m) => m.id.replace(/^models\//, ""));
  }
  ids = ids.filter((id) => !NON_CHAT.test(id)).sort();
  modelCache.set(cacheKey, { at: Date.now(), ids });
  return ids;
}

/** Choose a replacement: the provider's preset order first, then anything chat-capable. */
export function pickModel(id: ProviderId, available: string[]): string | null {
  for (const m of PROVIDERS[id].models) if (available.includes(m.id)) return m.id;
  return available[0] ?? null;
}

const isMissingModel = (e: unknown) =>
  e instanceof ProviderError && e.code === "upstream" && (e.status === 404 || e.status === 400) && /model/i.test(e.message) && /not exist|not found|decommission|no longer|invalid model|unknown model|does not have access/i.test(e.message);

/**
 * Start a stream, transparently substituting an available model if the configured one was retired.
 * Returns the first chunk eagerly so callers can still answer with a JSON error before streaming.
 */
export async function openStream(p: ResolvedProvider, messages: ChatMessage[], opts: StreamOpts = {}): Promise<{ gen: AsyncGenerator<string>; first: IteratorResult<string>; provider: ResolvedProvider; fallbackFrom?: string }> {
  try {
    const gen = streamChat(p, messages, opts);
    return { gen, first: await gen.next(), provider: p, fallbackFrom: p.requested !== p.model ? p.requested : undefined };
  } catch (e) {
    if (!isMissingModel(e)) throw e;
    const available = await listModels(p).catch(() => []);
    const next = pickModel(p.id, available.filter((m) => m !== p.model));
    if (!next) throw e;
    fallbackFor.set(`${p.id}|${p.requested}`, next);
    const q = { ...p, model: next };
    const gen = streamChat(q, messages, opts);
    return { gen, first: await gen.next(), provider: q, fallbackFrom: p.requested };
  }
}

/** Non-streaming helper (JSON tasks such as journal analysis). */
export async function completeChat(p: ResolvedProvider, messages: ChatMessage[], opts: { temperature?: number; maxTokens?: number } = {}): Promise<{ text: string; model: string; fallbackFrom?: string }> {
  const { gen, first, provider, fallbackFrom } = await openStream(p, messages, opts);
  let out = first.done ? "" : first.value;
  if (!first.done) for await (const d of gen) out += d;
  return { text: out.trim(), model: provider.model, fallbackFrom };
}

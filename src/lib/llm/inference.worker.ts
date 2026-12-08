// Runs a small open model with Transformers.js off the main thread, so the page stays responsive while it
// downloads, compiles and writes. Model files come from the Hugging Face Hub once and then stay in the browser's
// Cache Storage ("transformers-cache"); later visits load them from there, offline included.
import { AutoModelForCausalLM, AutoTokenizer, env, InterruptableStoppingCriteria, TextStreamer } from "@huggingface/transformers";

env.allowLocalModels = false;

export type WorkerIn =
  | { type: "load"; model: string; device: "webgpu" | "wasm"; dtype: "q4f16" | "q4" }
  | { type: "generate"; id: number; messages: { role: string; content: string }[]; maxNewTokens: number; temperature: number }
  | { type: "stop" };

export type WorkerOut =
  | { type: "progress"; loaded: number; total: number }
  | { type: "status"; text: string }
  | { type: "ready"; key: string }
  | { type: "token"; id: number; text: string }
  | { type: "done"; id: number; text: string; tokensPerSecond: number | null }
  | { type: "error"; id?: number; message: string };

const scope = self as unknown as { postMessage(m: WorkerOut): void; addEventListener(t: "message", fn: (e: MessageEvent<WorkerIn>) => void): void };
const post = (m: WorkerOut) => scope.postMessage(m);

type Tok = Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
type Model = Awaited<ReturnType<typeof AutoModelForCausalLM.from_pretrained>>;
let current: { key: string; tokenizer: Tok; model: Model } | null = null;
const stopper = new InterruptableStoppingCriteria();

async function load(req: Extract<WorkerIn, { type: "load" }>) {
  const key = `${req.model}|${req.device}|${req.dtype}`;
  if (current?.key === key) return post({ type: "ready", key });
  if (current) {
    await current.model.dispose().catch(() => {});
    current = null;
  }
  const files: Record<string, { loaded: number; total: number }> = {};
  const progress_callback = (info: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (info.status !== "progress" || !info.file) return;
    files[info.file] = { loaded: info.loaded ?? 0, total: info.total ?? 0 };
    const all = Object.values(files);
    post({ type: "progress", loaded: all.reduce((n, f) => n + f.loaded, 0), total: all.reduce((n, f) => n + f.total, 0) });
  };
  const tokenizer = await AutoTokenizer.from_pretrained(req.model, { progress_callback });
  const model = await AutoModelForCausalLM.from_pretrained(req.model, { dtype: req.dtype, device: req.device, progress_callback });
  // The first run compiles the graphics shaders; do it now so the first answer does not stall.
  post({ type: "status", text: "Preparing the model on this device" });
  const warm = tokenizer("Om", { return_tensor: true });
  await model.generate({ ...warm, max_new_tokens: 1 });
  current = { key, tokenizer, model };
  post({ type: "ready", key });
}

async function generate(req: Extract<WorkerIn, { type: "generate" }>) {
  if (!current) throw new Error("The model is not loaded.");
  const { tokenizer, model } = current;
  // enable_thinking: Qwen3 otherwise thinks aloud first; other templates ignore the flag.
  const inputs = tokenizer.apply_chat_template(req.messages as never, { add_generation_prompt: true, return_dict: true, enable_thinking: false } as never) as unknown as Record<string, unknown>;
  stopper.reset();
  let text = "";
  let tokens = 0;
  let firstAt = 0;
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (t: string) => {
      text += t;
      post({ type: "token", id: req.id, text: t });
    },
    token_callback_function: () => {
      tokens++;
      if (tokens === 1) firstAt = performance.now();
    },
  });
  await model.generate({
    ...inputs,
    max_new_tokens: req.maxNewTokens,
    do_sample: req.temperature > 0,
    temperature: Math.max(req.temperature, 0.01),
    top_p: 0.9,
    top_k: 40,
    repetition_penalty: 1.08,
    streamer,
    stopping_criteria: stopper,
  } as never);
  const secs = (performance.now() - firstAt) / 1000;
  post({ type: "done", id: req.id, text, tokensPerSecond: tokens > 1 && secs > 0 ? Math.round(((tokens - 1) / secs) * 10) / 10 : null });
}

// One job at a time; "stop" interrupts the running generation at once.
let queue: Promise<unknown> = Promise.resolve();
scope.addEventListener("message", (e) => {
  const msg = e.data;
  if (msg.type === "stop") return stopper.interrupt();
  queue = queue.then(async () => {
    try {
      if (msg.type === "load") await load(msg);
      else await generate(msg);
    } catch (err) {
      post({ type: "error", id: msg.type === "generate" ? msg.id : undefined, message: (err as Error)?.message || String(err) });
    }
  });
});

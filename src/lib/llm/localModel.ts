// Pure helpers for the in-browser model: which build of a model to download on this device, which model to
// suggest, the short prompts small models follow, and a check on what they write before it is shown.
// No browser APIs here, so tests can run it in Node.
import type { ModelPreset } from "./providers";

export interface DeviceInfo {
  /** WebGPU adapter available */
  webgpu: boolean;
  /** the adapter supports 16-bit floats in shaders (needed for the smaller q4f16 builds) */
  f16: boolean;
  gpu?: string;
  /** navigator.deviceMemory: approximate, capped at 8, Chromium only */
  memoryGB?: number;
  cores?: number;
  mobile: boolean;
}

export interface LoadPlan {
  device: "webgpu" | "wasm";
  dtype: "q4f16" | "q4";
  sizeMB: number;
}

/** The build to download: q4f16 on a graphics chip with 16-bit support, otherwise q4 (WebGPU or the processor). */
export function planFor(m: ModelPreset, d: DeviceInfo): LoadPlan | null {
  if (!m.sizeMB) return null;
  if (d.webgpu && d.f16) return { device: "webgpu", dtype: "q4f16", sizeMB: m.sizeMB.webgpu };
  if (m.sizeMB.cpu == null) return null;
  return { device: d.webgpu ? "webgpu" : "wasm", dtype: "q4", sizeMB: m.sizeMB.cpu };
}

/** Roughly whether a download of this size will run: the model has to fit in memory beside the page. */
export function tooLarge(plan: LoadPlan, d: DeviceInfo): boolean {
  if (plan.device === "wasm" && plan.sizeMB > 1000) return true;
  return d.memoryGB != null && plan.sizeMB > d.memoryGB * 1024 * 0.35;
}

/** A sensible first choice for this device; the strongest model is never suggested, only offered. */
export function recommendModel(models: ModelPreset[], d: DeviceInfo): string | null {
  const has = (suffix: string) => models.find((m) => m.id.endsWith(suffix))?.id ?? null;
  const small = has("LFM2.5-350M-ONNX");
  if (d.webgpu && d.f16) return (!d.mobile && (d.memoryGB ?? 8) >= 8 ? has("LFM3-1.7B-ONNX") : null) || has("gemma-3-1b-it-ONNX") || small;
  if (d.mobile || (d.memoryGB != null && d.memoryGB <= 4)) return small;
  return has("Qwen3-0.6B-ONNX") || small;
}

// ── prompts ─────────────────────────────────────────────────────────────────────────────────────────────────
// Models of a billion parameters lose long instructions, so each mode gets a few plain rules and a short context.

export type LocalMode = "chat" | "bridge" | "translate" | "analyze" | "commentary";

const SAFETY = "If the person mentions harming themselves, put their safety first: urge them to contact a crisis line now (India: Tele-MANAS 14416; worldwide: findahelpline.com).";

export const LOCAL_SYSTEM: Record<LocalMode, string> = {
  chat: `You are a calm, plain-spoken guide to the Bhagavad Gita. Answer only from the notes given with the question.
Rules:
- A greeting, thanks or quick fact: answer in one or two sentences, no headings.
- Otherwise start with two or three plain sentences that answer the question in everyday words, without religious terms.
- Then write "### What the Gita says" and one to three "- " bullets. Each bullet gives a verse from the notes in the form [BG 2.47] and says in a few words what it teaches.
- End with "### In short" and one sentence.
- Cite only verses that appear in the notes. Never invent verse numbers or quotations. If the notes do not answer the question, say so.
- Keep it under 200 words. Reply in the language of the question.
- ${SAFETY}`,
  bridge: `You explain a path through a Bhagavad Gita knowledge graph. In 80 to 150 words, say how each step leads to the next, citing the steps as they are written, such as [BG 2.47] or [Concept: Karma-yoga]. Use only the path given.`,
  translate: `Translate the meaning of the given Bhagavad Gita verse into the requested language, in its own script. One to three sentences. Output only the translation.`,
  commentary: `Translate the given passage of a Sanskrit commentary on the Bhagavad Gita into the requested language, in its own script. Follow the passage closely and add nothing of your own. Output only the translation.`,
  analyze: `Suggest where a person's private note meets the Bhagavad Gita. Return ONLY a JSON object of the form {"themes":[{"id":"…","why":"…"}],"verses":[{"id":"BG_2.47","why":"…"}],"reflection":"…"}. Choose ids only from the lists given, at most 3 of each; empty lists are fine. Keep each "why" under 14 words and the reflection under 70 words. Never tell the person what they feel.`,
};

export interface LocalTurn {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Trim text to a budget at a line or sentence break. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". "));
  return `${cut.slice(0, at > max * 0.6 ? at + 1 : max).trimEnd()}\n…`;
}

/** Trim the middle instead, keeping the start and the end (where a path or a person's note usually sits). */
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = clip(text, Math.round(max * 0.6)).replace(/\n…$/, "");
  let tail = text.slice(-Math.round(max * 0.4));
  const nl = tail.indexOf("\n");
  if (nl >= 0 && nl < tail.length * 0.4) tail = tail.slice(nl + 1);
  return `${head}\n…\n${tail}`;
}

/** Translations must not be cut short silently: beyond this the in-browser model declines instead. */
export const fitsForTranslation = (mode: LocalMode, context: string | undefined, budget: number) => !(mode === "translate" || mode === "commentary") || (context?.length ?? 0) <= budget * 0.7;

/** The conversation a small model sees: its short rules, the last exchange, and a context cut to `budget` characters. */
export function localMessages(opts: { mode: LocalMode; question: string; context?: string; history?: { role: "user" | "assistant"; content: string }[]; budget: number }): LocalTurn[] {
  const turns: LocalTurn[] = [{ role: "system", content: LOCAL_SYSTEM[opts.mode] }];
  for (const m of (opts.history || []).slice(-2)) turns.push({ role: m.role, content: clip(m.content, 600) });
  const ctx = !opts.context ? "" : opts.mode === "chat" ? clip(opts.context, opts.budget) : clipMiddle(opts.context, opts.budget);
  turns.push({ role: "user", content: ctx ? `${ctx}\n\n---\n${opts.mode === "chat" ? "Question" : "Task"}: ${opts.question}` : opts.question });
  // A conversation has to alternate and start with the user after the system turn (Gemma's template enforces it).
  while (turns[1]?.role === "assistant") turns.splice(1, 1);
  return turns;
}

// ── review ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Verses per chapter in the 701-verse numbering the app uses (13.1 included). */
const VERSES_IN = [47, 72, 43, 42, 29, 47, 30, 28, 34, 42, 55, 20, 35, 27, 20, 24, 28, 78];
export const isVerseRef = (c: number, v: number) => c >= 1 && c <= 18 && v >= 1 && v <= VERSES_IN[c - 1];

/** Cut a reply off where it starts repeating itself (a common failure of small models). */
export function cutRepetition(text: string): string {
  const seen = new Set<string>();
  for (const m of text.matchAll(/[^.!?।\n]+[.!?।]*/g)) {
    const key = m[0].toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (key.length <= 12) continue; // headings and short phrases may recur
    if (seen.has(key)) return text.slice(0, m.index).trimEnd();
    seen.add(key);
  }
  return text;
}

export interface Review {
  ok: boolean;
  text: string;
  reason?: string;
}

/** Whether a reply cites any verse in the [BG c.v] form. */
export const citesVerse = (text: string) => /\[BG\s*\d{1,2}\.\d{1,3}/.test(text);

/**
 * Ground a small model's reply that cites no verse: put the strongest retrieved verses in, before its summary
 * when it wrote one, so every answer shows where in the Gita it comes from.
 */
export function withVerses(text: string, bullets: string[]): string {
  if (!bullets.length || citesVerse(text)) return text;
  const section = `### What the Gita says\n${bullets.join("\n")}`;
  const at = text.search(/^#{1,3}\s*In short\b/im);
  return at > 0 ? `${text.slice(0, at).trimEnd()}\n\n${section}\n\n${text.slice(at)}` : `${text.trimEnd()}\n\n${section}`;
}

/**
 * Check what a small model wrote before showing it. It fails when the reply is empty or mostly repetition, or
 * cites a verse that does not exist; citations of real verses outside the retrieved set are allowed.
 */
export function reviewLocalAnswer(raw: string, opts: { chat: boolean; question?: string }): Review {
  let text = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").trim();
  text = cutRepetition(text);
  // Small models often open by repeating the question, or a paraphrase of it, as a title.
  if (opts.question) {
    const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
    const nl = text.indexOf("\n");
    const first = nl < 0 ? "" : text.slice(0, nl).trim();
    const asked = new Set(words(opts.question));
    const w = words(first);
    if (first.length < 160 && /\?\s*$/.test(first) && w.length && w.filter((x) => asked.has(x)).length / w.length >= 0.6) text = text.slice(nl + 1).trim();
  }
  if (text.length < 12) return { ok: false, text, reason: "The reply was empty." };
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (words.length > 40 && new Set(words).size / words.length < 0.3) return { ok: false, text, reason: "The reply kept repeating itself." };
  if (opts.chat) {
    for (const m of text.matchAll(/\[BG\s*(\d{1,2})\.(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\]/g)) {
      const c = Number(m[1]);
      if (!isVerseRef(c, Number(m[2])) || (m[3] && !isVerseRef(c, Number(m[3])))) return { ok: false, text, reason: `It cited BG ${m[1]}.${m[2]}${m[3] ? `-${m[3]}` : ""}, which is not a verse of the Gita.` };
    }
  }
  return { ok: true, text };
}

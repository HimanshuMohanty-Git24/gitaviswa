// Provider registry and the in-browser model's pure helpers (device plans, prompts, review of small-model replies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isProviderId, keyless, MANAGED_ENV_KEYS, modelLabel, PROVIDER_ORDER, PROVIDERS } from "../src/lib/llm/providers.ts";
import { citesVerse, clip, clipMiddle, cutRepetition, fitsForTranslation, isVerseRef, localMessages, planFor, recommendModel, reviewLocalAnswer, tooLarge, withVerses, type DeviceInfo } from "../src/lib/llm/localModel.ts";

const gpu: DeviceInfo = { webgpu: true, f16: true, memoryGB: 8, mobile: false };
const gpuNoF16: DeviceInfo = { webgpu: true, f16: false, memoryGB: 8, mobile: false };
const cpu: DeviceInfo = { webgpu: false, f16: false, memoryGB: 8, mobile: false };
const phone: DeviceInfo = { webgpu: false, f16: false, memoryGB: 4, mobile: true };
const models = PROVIDERS.browser.models;
const byName = (s: string) => models.find((m) => m.id.includes(s))!;

test("every provider is listed once, with a default among its presets", () => {
  assert.deepEqual([...PROVIDER_ORDER].sort(), Object.keys(PROVIDERS).sort());
  for (const id of PROVIDER_ORDER) {
    const p = PROVIDERS[id];
    assert.equal(p.id, id);
    assert.ok(isProviderId(id));
    if (id !== "custom") assert.ok(p.models.some((m) => m.id === p.defaultModel), `${id} default ${p.defaultModel} is not a preset`);
  }
  assert.ok(!isProviderId("nope"));
  assert.ok(keyless("browser") && keyless("ollama") && keyless("custom") && !keyless("anthropic"));
  assert.equal(PROVIDERS.anthropic.protocol, "anthropic");
  assert.ok(MANAGED_ENV_KEYS.includes("GEMINI_API_KEY") && MANAGED_ENV_KEYS.includes("CUSTOM_BASE_URL") && MANAGED_ENV_KEYS.includes("OLLAMA_BASE_URL"));
  assert.equal(modelLabel("browser", "onnx-community/gemma-3-1b-it-ONNX"), "Gemma 3 1B");
  assert.equal(modelLabel("groq", "some/unlisted-model"), "some/unlisted-model");
});

test("in-browser models carry measured sizes, and the device decides the build", () => {
  for (const m of models) assert.ok(m.sizeMB && m.sizeMB.webgpu > 100, m.id);
  const gemma = byName("gemma-3-1b");
  assert.deepEqual(planFor(gemma, gpu), { device: "webgpu", dtype: "q4f16", sizeMB: 764 });
  assert.deepEqual(planFor(gemma, gpuNoF16), { device: "webgpu", dtype: "q4", sizeMB: 859 });
  assert.deepEqual(planFor(gemma, cpu), { device: "wasm", dtype: "q4", sizeMB: 859 });
  // Qwen3 4B has no processor build: graphics chips with 16-bit support only.
  assert.equal(planFor(byName("Qwen3-4B"), cpu), null);
  assert.equal(planFor(byName("Qwen3-4B"), gpuNoF16), null);
  assert.ok(planFor(byName("Qwen3-4B"), gpu));
  assert.ok(tooLarge(planFor(byName("LFM3-1.7B"), cpu)!, cpu), "over a gigabyte on the processor is too slow");
  assert.ok(!tooLarge(planFor(byName("LFM2.5"), phone)!, phone));
});

test("the suggestion fits the device and never picks the largest model", () => {
  assert.equal(recommendModel(models, gpu), byName("LFM3-1.7B").id);
  assert.equal(recommendModel(models, { ...gpu, memoryGB: 4 }), byName("gemma-3-1b").id);
  assert.equal(recommendModel(models, cpu), byName("Qwen3-0.6B").id);
  assert.equal(recommendModel(models, phone), byName("LFM2.5").id);
  for (const d of [gpu, gpuNoF16, cpu, phone]) assert.notEqual(recommendModel(models, d), byName("Qwen3-4B").id);
});

test("contexts are trimmed at a break, keeping the end where a note or path sits", () => {
  const text = Array.from({ length: 40 }, (_, i) => `Line ${i} has a few words in it.`).join("\n");
  const c = clip(text, 200);
  assert.ok(c.length <= 203 && c.endsWith("…"));
  const m = clipMiddle(`${text}\nThe person's note: I feel stuck.`, 400);
  assert.ok(m.startsWith("Line 0") && m.endsWith("I feel stuck.") && m.includes("\n…\n"));
  assert.ok(m.length < 420);
  assert.ok(fitsForTranslation("translate", "short", 3200));
  assert.ok(!fitsForTranslation("commentary", "x".repeat(3000), 3200));
  assert.ok(fitsForTranslation("analyze", "x".repeat(9000), 3200));
});

test("small-model conversations start with the user and carry little history", () => {
  const msgs = localMessages({ mode: "chat", question: "What is karma yoga?", context: "Notes", history: [{ role: "assistant", content: "Hello" }, { role: "user", content: "Hi" }, { role: "assistant", content: "Yes?" }], budget: 3000 });
  assert.equal(msgs[0].role, "system");
  assert.equal(msgs[1].role, "user");
  assert.equal(msgs.at(-1)!.role, "user");
  assert.match(msgs.at(-1)!.content, /Notes\n\n---\nQuestion: What is karma yoga\?$/);
  assert.ok(msgs.length <= 4);
});

test("replies are cut where they start repeating, and rejected when they invent verses", () => {
  assert.equal(cutRepetition("Act without craving. Results are not yours. Act without craving. Results are not yours."), "Act without craving. Results are not yours.");
  assert.equal(cutRepetition("### In short\nKeep going.\n### In short"), "### In short\nKeep going.\n### In short");
  assert.ok(isVerseRef(2, 47) && isVerseRef(13, 35) && isVerseRef(18, 78));
  assert.ok(!isVerseRef(2, 73) && !isVerseRef(19, 1) && !isVerseRef(0, 1));
  const good = reviewLocalAnswer("Work is yours, results are not.\n\n### What the Gita says\n- **Act without craving** [BG 2.47]\n- [BG 2.55-72] describes steadiness.", { chat: true });
  assert.ok(good.ok, good.reason);
  const bad = reviewLocalAnswer("As the Gita says in [BG 2.99], keep calm and carry on.", { chat: true });
  assert.ok(!bad.ok);
  assert.match(bad.reason!, /BG 2\.99/);
  assert.ok(!reviewLocalAnswer("   ", { chat: true }).ok);
  assert.ok(!reviewLocalAnswer(Array.from({ length: 30 }, () => "om shanti om").join(" "), { chat: true }).ok, "looping words");
  assert.equal(reviewLocalAnswer("<think>\n</think>\nA plain answer here.", { chat: true }).text, "A plain answer here.");
  // Translations may mention numbers in brackets without being checked as citations.
  assert.ok(reviewLocalAnswer("कर्म करो [BG 2.99]", { chat: false }).ok);
});

test("an echoed question is dropped, and an uncited answer gets the graph's verses before its summary", () => {
  const q = "What does the Gita say about anger?";
  // The 350M model opened with this paraphrase of the question in a real run.
  const r = reviewLocalAnswer("What the Gita says about anger?\nAnger grows from blocked desire.\n### In short\nNotice it early.", { chat: true, question: q });
  assert.ok(r.ok);
  assert.ok(r.text.startsWith("Anger grows"), r.text);
  assert.equal(reviewLocalAnswer("## What does the Gita say about anger?\nAnger grows from blocked desire.", { chat: true, question: q }).text, "Anger grows from blocked desire.");
  assert.ok(reviewLocalAnswer("Anger is natural?\nYes, and the Gita traces where it comes from.", { chat: true, question: q }).text.startsWith("Anger is natural?"), "a different question is kept");
  const bullets = ["- **[BG 2.62]** “…”", "- **[BG 2.63]** “…”"];
  const g = withVerses("Anger grows from blocked desire.\n\n### In short\nNotice it early.", bullets);
  assert.ok(citesVerse(g));
  assert.ok(g.indexOf("### What the Gita says") < g.indexOf("### In short"));
  assert.equal(withVerses("Plain answer.", bullets), "Plain answer.\n\n### What the Gita says\n- **[BG 2.62]** “…”\n- **[BG 2.63]** “…”");
  assert.equal(withVerses("Cites [BG 2.47] already.", bullets), "Cites [BG 2.47] already.");
});

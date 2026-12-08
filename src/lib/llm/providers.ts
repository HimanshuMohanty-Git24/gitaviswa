// Unified provider registry. Hosted providers speak the OpenAI-compatible /chat/completions protocol, except
// Anthropic (its own Messages API, through the official SDK). "browser" is different again: a small open model
// runs inside the visitor's browser (Transformers.js in a Web Worker), so no key, no server and no cost.
//
// Model ids change every few months. The presets below were checked against each provider's own docs on
// 2026-12-08; the settings modal also lists what a key can actually use (live from /models), and the server
// swaps in an available model when a configured one has been retired (see openStream in client.ts).

export type ProviderId = "browser" | "groq" | "gemini" | "openrouter" | "anthropic" | "openai" | "mistral" | "deepseek" | "xai" | "ollama" | "custom";

export interface ModelPreset {
  id: string;
  label: string;
  free?: boolean;
  /** In-browser models: plain facts so people can choose without knowing what a parameter is. */
  sizeMB?: { webgpu: number; cpu: number | null };
  note?: string;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  tagline: string;
  baseUrl: string;
  /** env var holding the API key; null when the provider needs none */
  envKey: string | null;
  envModel: string;
  /** env var for an address the user chooses (Ollama, custom endpoints); honoured only on this computer */
  envBaseUrl?: string;
  defaultModel: string;
  models: ModelPreset[];
  keyUrl: string;
  keyPrefix?: string;
  /** the key may be left empty (a local endpoint without auth) */
  keyOptional?: boolean;
  /** wire protocol; default "openai" (/chat/completions) */
  protocol?: "openai" | "anthropic";
  /** runs in the visitor's browser: the server never relays it */
  inBrowser?: boolean;
  /** has a free tier or free models at the time of writing */
  free?: boolean;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  browser: {
    id: "browser",
    name: "In this browser",
    tagline: "A small open model runs on your device. No key, nothing leaves the browser",
    baseUrl: "",
    envKey: null,
    envModel: "",
    defaultModel: "onnx-community/gemma-3-1b-it-ONNX",
    inBrowser: true,
    free: true,
    // Download sizes measured from the Hugging Face Hub file lists (q4f16 for WebGPU, q4 for the processor).
    models: [
      { id: "onnx-community/LFM2.5-350M-ONNX", label: "LFM2.5 350M", sizeMB: { webgpu: 255, cpu: 294 }, note: "Quickest, for modest computers and phones. Short, simple answers" },
      { id: "onnx-community/Qwen3-0.6B-ONNX", label: "Qwen3 0.6B", sizeMB: { webgpu: 570, cpu: 919 }, note: "Small and quick, follows instructions well" },
      { id: "onnx-community/gemma-3-1b-it-ONNX", label: "Gemma 3 1B", sizeMB: { webgpu: 764, cpu: 859 }, note: "Balanced, and the best of these with Hindi" },
      { id: "onnx-community/LFM3-1.7B-ONNX", label: "LFM3 1.7B", sizeMB: { webgpu: 1088, cpu: 1298 }, note: "Clearer answers; best with a graphics chip (WebGPU)" },
      { id: "onnx-community/Qwen3-4B-ONNX", label: "Qwen3 4B", sizeMB: { webgpu: 2833, cpu: null }, note: "The strongest here. Needs WebGPU and a capable graphics chip" },
    ],
    keyUrl: "https://huggingface.co/models?library=transformers.js&pipeline_tag=text-generation",
  },
  groq: {
    id: "groq",
    name: "Groq",
    tagline: "Very fast open models, free plan with daily limits",
    baseUrl: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
    envModel: "GROQ_MODEL",
    // Groq retired the Llama 3.x / Mixtral models in 2026; these are its current chat models.
    defaultModel: "openai/gpt-oss-120b",
    models: [
      { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B" },
      { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (fastest)" },
      { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B" },
    ],
    keyUrl: "https://console.groq.com/keys",
    keyPrefix: "gsk_",
    free: true,
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    tagline: "Gemini models with a Google AI Studio key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    envModel: "GEMINI_MODEL",
    // gemini-flash-latest follows Google's current Flash, with two weeks' notice before it moves.
    defaultModel: "gemini-flash-latest",
    models: [
      { id: "gemini-flash-latest", label: "Gemini Flash (latest)" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (fastest)" },
    ],
    keyUrl: "https://aistudio.google.com/apikey",
    keyPrefix: "AIza",
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    tagline: "Hundreds of models from one key, including free ones",
    baseUrl: "https://openrouter.ai/api/v1",
    envKey: "OPENROUTER_API_KEY",
    envModel: "OPENROUTER_MODEL",
    defaultModel: "google/gemma-4-31b-it:free",
    models: [
      { id: "google/gemma-4-31b-it:free", label: "Gemma 4 31B", free: true },
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra", free: true },
      { id: "google/gemma-4-26b-a4b-it:free", label: "Gemma 4 26B (faster)", free: true },
      { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5 (paid)" },
      { id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash (paid)" },
      { id: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra (paid)" },
    ],
    keyUrl: "https://openrouter.ai/keys",
    keyPrefix: "sk-or-",
    free: true,
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic Claude",
    tagline: "Claude models through Anthropic's own API",
    baseUrl: "https://api.anthropic.com",
    envKey: "ANTHROPIC_API_KEY",
    envModel: "ANTHROPIC_MODEL",
    defaultModel: "claude-opus-5-5",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest)" },
    ],
    keyUrl: "https://platform.claude.com/settings/keys",
    keyPrefix: "sk-ant-",
    protocol: "anthropic",
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    tagline: "GPT-6 models",
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    envModel: "OPENAI_MODEL",
    defaultModel: "gpt-6.1-terra",
    models: [
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { id: "gpt-6-luna", label: "GPT-6 Luna (cheapest)" },
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (flagship)" },
    ],
    keyUrl: "https://platform.openai.com/api-keys",
    keyPrefix: "sk-",
  },
  mistral: {
    id: "mistral",
    name: "Mistral",
    tagline: "Mistral models from La Plateforme",
    baseUrl: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    envModel: "MISTRAL_MODEL",
    // -latest aliases move to each new generally available version.
    defaultModel: "mistral-small-latest",
    models: [
      { id: "mistral-small-latest", label: "Mistral Small" },
      { id: "mistral-medium-latest", label: "Mistral Medium" },
      { id: "mistral-large-latest", label: "Mistral Large" },
    ],
    keyUrl: "https://console.mistral.ai/api-keys",
  },
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    tagline: "DeepSeek V4 models",
    baseUrl: "https://api.deepseek.com",
    envKey: "DEEPSEEK_API_KEY",
    envModel: "DEEPSEEK_MODEL",
    defaultModel: "deepseek-flash",
    models: [
      { id: "deepseek-flash", label: "DeepSeek Flash" },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
    ],
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyPrefix: "sk-",
  },
  xai: {
    id: "xai",
    name: "xAI Grok",
    tagline: "Grok models from xAI",
    baseUrl: "https://api.x.ai/v1",
    envKey: "XAI_API_KEY",
    envModel: "XAI_MODEL",
    defaultModel: "grok-4.3",
    models: [
      { id: "grok-4.3", label: "Grok 4.3" },
      { id: "grok-4.7", label: "Grok 4.7 (most capable)" },
    ],
    keyUrl: "https://console.x.ai",
    keyPrefix: "xai-",
  },
  ollama: {
    id: "ollama",
    name: "Local Ollama",
    tagline: "Free and offline on your own computer",
    baseUrl: "http://localhost:11434",
    envKey: null,
    envModel: "OLLAMA_MODEL",
    envBaseUrl: "OLLAMA_BASE_URL",
    defaultModel: "llama3.1",
    models: [
      { id: "llama3.1", label: "Llama 3.1 8B" },
      { id: "llama3.2", label: "Llama 3.2 3B" },
      { id: "qwen2.5", label: "Qwen 2.5 7B" },
      { id: "gemma2", label: "Gemma 2 9B" },
    ],
    keyUrl: "https://ollama.com/download",
    free: true,
  },
  custom: {
    id: "custom",
    name: "Other (OpenAI-compatible)",
    tagline: "LM Studio, vLLM, LiteLLM or any server with /v1/chat/completions",
    baseUrl: "http://localhost:1234/v1",
    envKey: "CUSTOM_API_KEY",
    envModel: "CUSTOM_MODEL",
    envBaseUrl: "CUSTOM_BASE_URL",
    defaultModel: "",
    models: [],
    keyUrl: "https://platform.openai.com/docs/api-reference/chat",
    keyOptional: true,
  },
};

// Free and no-key options first; then the hosted providers; then the ones that run on your own computer.
export const PROVIDER_ORDER: ProviderId[] = ["browser", "groq", "gemini", "openrouter", "anthropic", "openai", "mistral", "deepseek", "xai", "ollama", "custom"];

export const isProviderId = (s: unknown): s is ProviderId => typeof s === "string" && s in PROVIDERS;

/** Needs no API key at all (it may still need an address). */
export const keyless = (p: ProviderId) => !PROVIDERS[p].envKey || !!PROVIDERS[p].keyOptional;

/** Friendly name for a model id (in-browser models have one; API models keep their id). */
export const modelLabel = (p: ProviderId, id: string) => PROVIDERS[p].models.find((m) => m.id === id)?.label || id;

/** The env variable names the settings API is allowed to read & write. */
export const MANAGED_ENV_KEYS = [
  "LLM_PROVIDER",
  ...PROVIDER_ORDER.flatMap((p) => [PROVIDERS[p].envKey, PROVIDERS[p].envModel, PROVIDERS[p].envBaseUrl]).filter((x): x is string => !!x),
  "NEO4J_URI",
  "NEO4J_USER",
  "NEO4J_PASSWORD",
];

export const maskKey = (k: string) => (k.length <= 10 ? "••••" : `${k.slice(0, 4)}…${k.slice(-4)}`);

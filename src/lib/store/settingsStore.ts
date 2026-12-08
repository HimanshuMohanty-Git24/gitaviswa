"use client";
// Agni-Kunda — dual-persistence BYOK settings: keys live in localStorage AND (when running locally) in .env.local.
import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { PROVIDER_ORDER, PROVIDERS, type ProviderId } from "@/lib/llm/providers";

/** Providers reached at an address the user chooses (only honoured when GitaViśva runs on this computer). */
export const ADDRESSED: ProviderId[] = ["ollama", "custom"];

export interface EnvProviderStatus {
  configured: boolean;
  source: string | null;
  masked: string | null;
  model: string | null;
  baseUrl?: string | null;
}
export interface EnvStatus {
  providers: Record<ProviderId, EnvProviderStatus>;
  defaultProvider: ProviderId | null;
  writable: boolean;
  reason?: string;
  file: string;
  neo4j: { configured: boolean; uri: string | null };
}

export interface SaveResult {
  browser: boolean;
  env: "written" | "skipped" | "failed";
  message: string;
}

interface SettingsState {
  active: ProviderId | null;
  keys: Partial<Record<ProviderId, string>>;
  models: Partial<Record<ProviderId, string>>;
  /** addresses for Ollama and custom OpenAI-compatible servers */
  baseUrls: Partial<Record<ProviderId, string>>;
  semantic: boolean;
  env: EnvStatus | null;
  envLoaded: boolean;

  loadEnv: () => Promise<void>;
  setActive: (p: ProviderId | null) => void;
  setModel: (p: ProviderId, model: string) => void;
  setSemantic: (on: boolean) => void;
  saveProvider: (p: ProviderId, input: { key?: string; model?: string; baseUrl?: string; makeDefault?: boolean }) => Promise<SaveResult>;
  forgetKey: (p: ProviderId) => Promise<void>;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      active: null,
      keys: {},
      models: {},
      baseUrls: {},
      semantic: true,
      env: null,
      envLoaded: false,

      loadEnv: async () => {
        try {
          const res = await fetch("/api/settings/env", { cache: "no-store" });
          if (!res.ok) throw new Error(String(res.status));
          const env = (await res.json()) as EnvStatus;
          set({ env, envLoaded: true });
          // Auto-connect: if nothing chosen yet, adopt the .env default or the first configured provider.
          // Never auto-select the in-browser model: it downloads hundreds of megabytes, so that is the visitor's call.
          if (!get().active) {
            const usable = (p: ProviderId | null) => !!p && p !== "browser" && (p === "ollama" || env.providers[p]?.configured || !!get().keys[p]);
            const def = usable(env.defaultProvider) ? env.defaultProvider : null;
            const first = def || PROVIDER_ORDER.find((p) => p !== "ollama" && p !== "browser" && env.providers[p]?.configured) || PROVIDER_ORDER.find((p) => get().keys[p]) || null;
            if (first) set({ active: first });
          }
          const baseUrls = { ...get().baseUrls };
          for (const p of ADDRESSED) if (env.providers[p]?.baseUrl && !baseUrls[p]) baseUrls[p] = env.providers[p].baseUrl!;
          set({ baseUrls });
        } catch {
          set({ envLoaded: true });
        }
      },

      setActive: (active) => set({ active }),
      setModel: (p, model) => set({ models: { ...get().models, [p]: model } }),
      setSemantic: (semantic) => set({ semantic }),

      saveProvider: async (p, input) => {
        const keys = { ...get().keys };
        const models = { ...get().models };
        if (input.key !== undefined) {
          if (input.key.trim()) keys[p] = input.key.trim();
          else delete keys[p];
        }
        if (input.model) models[p] = input.model;
        const baseUrls = { ...get().baseUrls };
        if (ADDRESSED.includes(p) && input.baseUrl !== undefined) {
          if (input.baseUrl.trim()) baseUrls[p] = input.baseUrl.trim();
          else delete baseUrls[p];
        }
        set({ keys, models, baseUrls, ...(input.makeDefault ? { active: p } : {}) });
        // The in-browser model has nothing for the server to keep.
        if (p === "browser") return { browser: true, env: "skipped", message: "Saved in this browser." };

        try {
          const res = await fetch("/api/settings/env", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ provider: p, apiKey: input.key, model: input.model, baseUrl: input.baseUrl, makeDefault: input.makeDefault }),
          });
          const j = (await res.json().catch(() => ({}))) as { written?: boolean; reason?: string; file?: string };
          await get().loadEnv();
          if (res.ok && j.written) return { browser: true, env: "written", message: `Saved in this browser and written to ${j.file || ".env.local"}.` };
          return { browser: true, env: "skipped", message: `Saved in this browser. ${j.reason || "Server-side .env write is disabled here."}` };
        } catch {
          return { browser: true, env: "failed", message: "Saved in this browser. Could not reach the settings API to update .env.local." };
        }
      },

      forgetKey: async (p) => {
        const keys = { ...get().keys };
        delete keys[p];
        set({ keys });
        await fetch("/api/settings/env", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: p }) }).catch(() => {});
        await get().loadEnv();
      },
    }),
    {
      name: "gitaviswa:agni-kunda",
      version: 1,
      partialize: (s) => ({ active: s.active, keys: s.keys, models: s.models, baseUrls: s.baseUrls, semantic: s.semantic }),
      // v0 kept one ollamaBaseUrl; v1 keeps an address per provider.
      migrate: (persisted, version) => {
        const old = (persisted || {}) as Partial<SettingsState> & { ollamaBaseUrl?: string };
        if (version < 1) {
          const { ollamaBaseUrl, ...rest } = old;
          return { ...rest, baseUrls: ollamaBaseUrl && ollamaBaseUrl !== "http://localhost:11434" ? { ollama: ollamaBaseUrl } : {} } as SettingsState;
        }
        return old as SettingsState;
      },
    },
  ),
);

/** via: "browser" = a key kept in this browser, "env" = the server's .env, "local" = an address on this computer,
 *  "device" = the model runs inside this browser. */
export type Connection = { provider: ProviderId; via: "browser" | "env" | "local" | "device"; model: string } | null;

/** The provider Partha-Sarathi will actually use right now (null → offline graph-composed answers). */
export function currentConnection(s: Pick<SettingsState, "active" | "keys" | "models" | "env"> & { baseUrls?: SettingsState["baseUrls"] }): Connection {
  const p = s.active;
  if (!p || !PROVIDERS[p]) return null;
  const model = s.models[p] || s.env?.providers[p]?.model || PROVIDERS[p].defaultModel;
  if (p === "browser") return { provider: p, via: "device", model };
  if (p === "ollama") return { provider: p, via: "local", model };
  if (p === "custom") return model && (s.baseUrls?.custom || s.env?.providers.custom?.configured) ? { provider: p, via: "local", model } : null;
  if (s.keys[p]) return { provider: p, via: "browser", model };
  if (s.env?.providers[p]?.configured) return { provider: p, via: "env", model };
  return null;
}

/**
 * React hook for the active connection. Selects only stable store references and derives the object with
 * useMemo — a selector that builds a fresh object (`useSettings((s) => currentConnection(s))`) makes
 * zustand's useSyncExternalStore snapshot unstable and loops forever.
 */
export function useConnection(): Connection {
  const active = useSettings((s) => s.active);
  const keys = useSettings((s) => s.keys);
  const models = useSettings((s) => s.models);
  const env = useSettings((s) => s.env);
  const baseUrls = useSettings((s) => s.baseUrls);
  return useMemo(() => currentConnection({ active, keys, models, env, baseUrls }), [active, keys, models, env, baseUrls]);
}

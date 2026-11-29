/**
 * Transport quirks for OpenAI-compatible providers used by the local harness.
 * The harness core only needs a base URL and an API key; provider-specific
 * routing headers live here so `local/index.ts` does not grow URL checks.
 */
export interface LocalProviderProfile {
  id: string;
  label: string;
  /** Candidate model-list URLs for a base URL, tried in order. */
  modelUrls: (baseUrl: string) => string[];
  /** Headers that must accompany chat/completions requests. */
  chatHeaders: (sessionId: string) => Record<string, string>;
  /** Optional headers for the model-list request. */
  modelHeaders?: (clientId: string) => Record<string, string>;
}

const DEFAULT_BASE = "https://api.openai.com/v1";

function normalizedBase(baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
}

function modelUrls(baseUrl?: string): string[] {
  const base = normalizedBase(baseUrl);
  return base.endsWith("/v1")
    ? [`${base}/models`]
    : [`${base}/models`, `${base}/v1/models`];
}

const genericProfile: LocalProviderProfile = {
  id: "openai-compatible",
  label: "Built-in",
  modelUrls,
  chatHeaders: () => ({}),
};

/**
 * OpenCode Go asks clients to identify themselves and to send one stable
 * conversation id per request stream so routing and prompt caching work.
 * https://opencode.ai/docs/go#where-can-i-use-it
 */
const openCodeGoProfile: LocalProviderProfile = {
  id: "opencode-go",
  label: "OpenCode Go",
  modelUrls,
  chatHeaders: (sessionId) => ({
    "x-opencode-session": sessionId,
    "User-Agent": "Clacko/1.0 (local harness)",
  }),
  modelHeaders: () => ({
    "User-Agent": "Clacko/1.0 (local harness)",
  }),
};

const openCodeConsoleProfile: LocalProviderProfile = {
  id: "opencode-console",
  label: "OpenCode Console",
  modelUrls,
  chatHeaders: () => ({}),
};

export function resolveLocalProviderProfile(baseUrl?: string): LocalProviderProfile {
  const value = normalizedBase(baseUrl);
  if (/opencode\.ai\/inference\/go(?:\/|$)/i.test(value)) return openCodeGoProfile;
  if (/opencode\.ai\/inference\/openai(?:\/|$)/i.test(value)) return openCodeConsoleProfile;
  return genericProfile;
}

export function localProviderModelUrls(baseUrl?: string): string[] {
  return modelUrls(baseUrl);
}

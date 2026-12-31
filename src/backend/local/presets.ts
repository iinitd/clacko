/**
 * Ready-made endpoints for the built-in workspace. A preset only fills the form
 * in: the base URL stays editable, and the API format can be switched for any
 * endpoint, so a gateway that speaks one dialect is not forced into the other.
 */
export type ApiFormat = "auto" | "openai" | "anthropic";

export interface LocalProviderPreset {
  id: string;
  label: string;
  /** "" means the field starts empty. */
  baseUrl: string;
  format: ApiFormat;
}

export const LOCAL_PROVIDER_PRESETS: LocalProviderPreset[] = [
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", format: "openai" },
  { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", format: "anthropic" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", format: "openai" },
  { id: "moonshot", label: "Moonshot Kimi", baseUrl: "https://api.moonshot.cn/v1", format: "openai" },
  { id: "zhipu", label: "Zhipu GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", format: "openai" },
  {
    id: "qwen",
    label: "Qwen (DashScope)",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    format: "openai",
  },
  { id: "minimax", label: "MiniMax", baseUrl: "https://api.minimax.io/v1", format: "openai" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", format: "openai" },
  { id: "siliconflow", label: "SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1", format: "openai" },
  // The gateway lists each model's native protocol in its catalog, so the format
  // stays on Auto here instead of being pinned to one dialect.
  {
    id: "opencode-go",
    label: "OpenCode Go",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    format: "auto",
  },
  {
    id: "opencode-console",
    label: "OpenCode Console",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    format: "auto",
  },
  { id: "custom", label: "Custom", baseUrl: "", format: "openai" },
];

export function localProviderPreset(id: string | undefined): LocalProviderPreset | null {
  return LOCAL_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

function normalizeBaseUrl(value?: string): string {
  return (value ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

/** Resolve the picked preset, falling back to an exact base-URL match for old configs. */
export function resolveLocalProviderPreset(
  presetId: string | undefined,
  baseUrl?: string,
): LocalProviderPreset | null {
  const preset = localProviderPreset(presetId);
  if (preset) return preset;
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return null;
  return (
    LOCAL_PROVIDER_PRESETS.find(
      (candidate) =>
        candidate.id !== "custom" &&
        normalizeBaseUrl(candidate.baseUrl) === base,
    ) ?? null
  );
}

/** Provider label for a local-`index` id, derived from the saved API-key rows. */
export function localProviderLabelForId(
  providerId: string | null | undefined,
  providers?: Array<{ preset?: string; baseUrl?: string; enabled?: boolean }>,
): string | null {
  if (!providerId?.startsWith("local-")) return null;
  const index = Number(providerId.slice("local-".length));
  if (!Number.isInteger(index) || index < 0) return null;
  const enabled = (providers ?? []).filter((entry) => entry.enabled !== false);
  const entry = enabled[index];
  if (!entry) return null;
  return resolveLocalProviderPreset(entry.preset, entry.baseUrl)?.label ?? "Custom";
}

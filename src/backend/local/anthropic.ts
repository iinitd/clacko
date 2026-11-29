/**
 * Anthropic Messages routing for the local harness.
 *
 * OpenCode Go / Console serve Claude models through the Messages API on a
 * sibling base URL, and that API can run the provider-hosted `web_search` tool
 * server-side. Chat Completions cannot, so Claude requests are routed here when
 * the configured base URL points at one of those gateways.
 */
export function anthropicBaseUrl(baseUrl?: string): string | null {
  const base = (baseUrl?.trim() || "").replace(/\/+$/, "");
  if (!base) return null;
  // Go: .../inference/go, .../inference/go/v1, .../inference/go/openai/v1
  // all route to .../inference/go/anthropic/v1.
  const go = /^(.*\/inference\/go)(?:\/(?:openai\/)?v1)?$/i.exec(base);
  if (go) return `${go[1]}/anthropic/v1`;
  // Console: https://opencode.ai/inference/openai/v1 → .../anthropic/v1
  const consoleBase = /^(.*\/inference\/openai)(?:\/v1)?$/i.exec(base);
  if (consoleBase) return `${consoleBase[1].replace(/\/openai$/i, "")}/anthropic/v1`;
  // DeepSeek's own Anthropic-compatible endpoint.
  if (/^https?:\/\/api\.deepseek\.com(?:\/(?:v1|anthropic))?$/i.test(base)) {
    return "https://api.deepseek.com/anthropic/v1";
  }
  return null;
}

/** Claude model ids are served by the Messages API, not Chat Completions. */
export function isClaudeModel(model: string | null | undefined): boolean {
  return /^claude[-.]/i.test(model?.trim() ?? "");
}

/** A base URL that points at DeepSeek directly, not at an OpenCode gateway. */
export function isDirectDeepSeekBase(baseUrl?: string): boolean {
  return /^https?:\/\/api\.deepseek\.com(?:\/(?:v1|anthropic))?$/i.test(
    (baseUrl?.trim() || "").replace(/\/+$/, ""),
  );
}

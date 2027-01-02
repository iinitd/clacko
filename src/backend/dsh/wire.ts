export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class DshRpcError extends Error {
  readonly code: string;
  readonly rpcCode?: number | string;
  readonly data?: unknown;

  constructor(code: string, message: string, rpcCode?: number | string, data?: unknown) {
    super(message);
    this.name = "DshRpcError";
    this.code = code;
    this.rpcCode = rpcCode;
    this.data = data;
  }
}

export function uniqueDshId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

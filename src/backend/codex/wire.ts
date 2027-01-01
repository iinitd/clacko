/** Small, dependency-free helpers for the Codex app-server JSON-RPC protocol. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export class CodexRpcError extends Error {
  constructor(
    readonly code: "NOT_CONNECTED" | "RPC_ERROR" | "PROTOCOL_ERROR" | "DISPOSED" | "TIMEOUT" | "CONNECTION_ERROR" | "CONNECTION_DENIED",
    message: string,
    readonly rpcCode?: number | string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "CodexRpcError";
  }
}

export function uniqueId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isoFromSeconds(value: unknown, fallback = Date.now()): string {
  const seconds = asNumber(value);
  return new Date(seconds !== undefined ? seconds * 1000 : fallback).toISOString();
}

export function isoFromMilliseconds(value: unknown, fallback = Date.now()): string {
  const ms = asNumber(value);
  return new Date(ms !== undefined ? ms : fallback).toISOString();
}

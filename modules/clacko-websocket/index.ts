import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * A native WebSocket backed by URLSessionWebSocketTask. React Native's built-in
 * iOS WebSocket (SocketRocket) always adds an Origin header, and Codex
 * app-server rejects any WebSocket handshake that carries Origin. This module
 * sends the supplied headers as-is without adding Origin.
 *
 * It is optional so a JS bundle still runs on a native client that has not been
 * rebuilt with the module yet; callers fall back to the platform WebSocket.
 */
interface EventSubscription {
  remove(): void;
}

interface NativeEventPayload {
  id: number;
  data?: string;
  code?: number;
  reason?: string;
}

interface ClackoWebSocketNativeModule {
  connect?(id: number, url: string, headers: Record<string, string>): void;
  send?(id: number, text: string): void;
  close?(id: number, code: number, reason: string): void;
  addListener?(eventName: string, listener: (payload: NativeEventPayload) => void): EventSubscription;
}

export interface ClackoWebSocket {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const nativeModule = requireOptionalNativeModule<ClackoWebSocketNativeModule>(
  "ClackoWebSocket",
);

export const canUseClackoWebSocket = Boolean(
  nativeModule?.connect && nativeModule?.send && nativeModule?.close && nativeModule?.addListener,
);

let nextSocketId = 1;

export function createClackoWebSocket(
  url: string,
  headers: Record<string, string>,
): ClackoWebSocket | null {
  if (!nativeModule?.connect || !nativeModule?.send || !nativeModule?.close || !nativeModule?.addListener) {
    return null;
  }
  const id = nextSocketId++;
  let subscriptions: EventSubscription[] = [];
  const cleanup = () => {
    for (const subscription of subscriptions) subscription.remove();
    subscriptions = [];
  };

  let readyState = 0;
  const socket: ClackoWebSocket = {
    get readyState() {
      return readyState;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data: string) {
      if (readyState !== 1) throw new Error("WebSocket is not open.");
      nativeModule.send!(id, data);
    },
    close(code = 1000, reason = "") {
      if (readyState === 2 || readyState === 3) return;
      readyState = 2;
      cleanup();
      nativeModule.close!(id, code, reason);
      readyState = 3;
    },
  };

  subscriptions = [
    nativeModule.addListener("onOpen", (payload) => {
      if (payload.id !== id) return;
      readyState = 1;
      socket.onopen?.();
    }),
    nativeModule.addListener("onMessage", (payload) => {
      if (payload.id !== id) return;
      socket.onmessage?.({ data: payload.data ?? "" });
    }),
    nativeModule.addListener("onClose", (payload) => {
      if (payload.id !== id) return;
      cleanup();
      if (readyState === 2 || readyState === 3) return;
      readyState = 3;
      const code = typeof payload.code === "number" ? payload.code : 1006;
      const reason = typeof payload.reason === "string" ? payload.reason : "";
      if (code !== 1000 || reason) socket.onerror?.();
      socket.onclose?.({ code, reason });
    }),
  ];

  nativeModule.connect(id, url, headers);
  return socket;
}

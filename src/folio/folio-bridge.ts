import type { WriterBackend } from "../backend";
import {
  clientFolioContext,
  createFolioItem,
  getFolioItem,
  listFolioItems,
  removeFolioItem,
  updateFolioItem,
  validateFolioId,
} from "./folio-repo";

// Injected into every Folio page before its own scripts. Exposes the Folio's
// item API scoped to the open Folio:
//
//   window.clackoFolio.items.list()               -> items
//   window.clackoFolio.items.get(id)              -> item | null
//   window.clackoFolio.items.create(item)         -> created item
//   window.clackoFolio.items.update(id, patch, version) -> updated item
//   window.clackoFolio.items.remove(id, version)  -> true
//
// Native hosts answer through `window.__clackoFolioMessage`; web hosts post a
// `clacko-folio-command` message back into the frame.
const FOLIO_BRIDGE_SCRIPT = `<script>(function(){
  var requests = {}, sequence = 0;
  function send(message) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
    else if (window.parent && window.parent !== window) window.parent.postMessage(message, '*');
  }
  function request(action, payload) {
    return new Promise(function(resolve, reject) {
      var requestId = 'folio-' + Date.now() + '-' + (++sequence);
      var timer = setTimeout(function() {
        delete requests[requestId];
        reject(new Error('Folio request timed out'));
      }, 6000);
      requests[requestId] = { resolve: resolve, reject: reject, timer: timer };
      var message = { type: 'folio-items', action: action, requestId: requestId };
      if (payload) for (var key in payload) message[key] = payload[key];
      send(message);
    });
  }
  window.__clackoFolioMessage = function(message) {
    if (!message || !message.requestId) return;
    var pending = requests[message.requestId];
    if (!pending) return;
    clearTimeout(pending.timer);
    delete requests[message.requestId];
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || 'Folio request failed'));
  };
  window.addEventListener('message', function(event) {
    var message = event.data;
    if (message && message.type === 'clacko-folio-command') window.__clackoFolioMessage(message);
  });
  window.clackoFolio = {
    items: {
      list: function() {
        return request('list');
      },
      get: function(id) {
        return request('get', { id: id });
      },
      create: function(item) {
        return request('create', { item: item });
      },
      update: function(id, patch, version) {
        return request('update', { id: id, patch: patch, version: version });
      },
      remove: function(id, version) {
        return request('remove', { id: id, version: version });
      },
    },
  };
})();<\/script>`;

export function injectFolioBridge(html: string): string {
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (tag) => `${tag}${FOLIO_BRIDGE_SCRIPT}`);
  }
  return `${FOLIO_BRIDGE_SCRIPT}${html}`;
}

export interface FolioItemsRequest {
  type: "folio-items";
  action?: unknown;
  requestId?: unknown;
  id?: unknown;
  item?: unknown;
  patch?: unknown;
  version?: unknown;
}

export interface FolioItemsResponse {
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function handleFolioItemsMessage(
  client: WriterBackend | null,
  cwd: string | null,
  folioId: string | null,
  message: FolioItemsRequest,
): Promise<FolioItemsResponse> {
  const requestId = typeof message.requestId === "string" ? message.requestId : "";
  try {
    if (!client || !cwd) throw new Error("Folio is unavailable.");
    if (!folioId) throw new Error("No Folio is open.");
    const ctx = clientFolioContext(client, cwd);
    const id = validateFolioId(folioId);
    if (message.action === "list") {
      return { requestId, ok: true, result: await listFolioItems(ctx, id) };
    }
    if (message.action === "get") {
      if (typeof message.id !== "string") throw new Error("An item id is required.");
      return { requestId, ok: true, result: await getFolioItem(ctx, id, message.id) };
    }
    if (message.action === "create") {
      if (!isRecord(message.item)) throw new Error("A Folio item must be an object.");
      return { requestId, ok: true, result: await createFolioItem(ctx, id, message.item) };
    }
    if (message.action === "update") {
      if (typeof message.id !== "string") throw new Error("An item id is required.");
      if (!isRecord(message.patch)) throw new Error("An item patch must be an object.");
      if (typeof message.version !== "number") throw new Error("An item version is required.");
      return {
        requestId,
        ok: true,
        result: await updateFolioItem(ctx, id, message.id, message.patch, message.version),
      };
    }
    if (message.action === "remove") {
      if (typeof message.id !== "string") throw new Error("An item id is required.");
      if (typeof message.version !== "number") throw new Error("An item version is required.");
      return { requestId, ok: true, result: await removeFolioItem(ctx, id, message.id, message.version) };
    }
    throw new Error("Unknown Folio item action.");
  } catch (error) {
    return {
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

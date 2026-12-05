import type { BackendKind, WriterBackend } from "./types";

/**
 * A backend implementation that can be registered without teaching the
 * connection store about every transport. The store owns credentials and UI;
 * the service owns protocol and tools.
 */
export interface BackendServiceDefinition<Options = unknown> {
  id: string;
  label: string;
  kind: BackendKind;
  create: (options: Options) => WriterBackend;
  /**
   * Swap configuration on a live client when the transport can keep its state.
   * For a local workspace this is what lets a new model key take effect without
   * closing the backend and losing the open session.
   */
  reconfigure?: (client: WriterBackend, options: Options) => void | Promise<void>;
  /** Persist anything still buffered, before a replacement client reads it. */
  flush?: (client: WriterBackend) => Promise<void>;
}

const services = new Map<string, BackendServiceDefinition<unknown>>();

export function registerBackendService<Options>(
  definition: BackendServiceDefinition<Options>,
): void {
  services.set(definition.id, definition as BackendServiceDefinition<unknown>);
}

export function getBackendService(id: string): BackendServiceDefinition<unknown> | null {
  return services.get(id) ?? null;
}

export function listBackendServices(): BackendServiceDefinition<unknown>[] {
  return [...services.values()];
}

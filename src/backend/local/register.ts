import { registerBackendService } from "../services";
import { createCoreLocalBackend } from "./host";
import type { LocalHarnessBackend, LocalHarnessOptions } from "./index";

registerBackendService<LocalHarnessOptions>({
  id: "local",
  label: "Built-in",
  kind: "local",
  create: (options) => createCoreLocalBackend(options),
  reconfigure: (client, options) => (client as LocalHarnessBackend).reconfigure(options),
  flush: (client) => (client as LocalHarnessBackend).flush(),
});
console.log("[local] service registered");

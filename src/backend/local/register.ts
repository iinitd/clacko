import { registerBackendService } from "../services";
import {
  createLocalHarnessBackend,
  type LocalHarnessBackend,
  type LocalHarnessOptions,
} from "./index";

registerBackendService<LocalHarnessOptions>({
  id: "local",
  label: "Built-in",
  kind: "local",
  create: (options) => createLocalHarnessBackend(options),
  reconfigure: (client, options) => (client as LocalHarnessBackend).reconfigure(options),
  flush: (client) => (client as LocalHarnessBackend).flush(),
});
console.log("[local] service registered");

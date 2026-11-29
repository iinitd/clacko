import { registerBackendService } from "../services";
import { createLocalHarnessBackend, type LocalHarnessOptions } from "./index";

registerBackendService<LocalHarnessOptions>({
  id: "local",
  label: "Built-in",
  kind: "local",
  create: (options) => createLocalHarnessBackend(options),
});
console.log("[local] service registered");

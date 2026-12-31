import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * A short background execution window around an agent turn. iOS grants roughly
 * 30 seconds after the app leaves the foreground, which covers a turn that is
 * nearly done; it cannot keep a multi-minute stream alive.
 *
 * The module is optional so a JS update still runs on a native client that has
 * not been rebuilt with it yet: both calls become no-ops there.
 */
interface ClackoBackgroundNativeModule {
  begin?(): void;
  end?(): void;
}

const nativeModule = requireOptionalNativeModule<ClackoBackgroundNativeModule>(
  "ClackoBackground",
);

const holders = new Set<string>();

/**
 * Ask iOS for a background window. Holders share one native task, so a turn
 * finishing does not release the window another holder still needs. Each call
 * refreshes the native task in case an earlier window already expired.
 */
export function beginBackgroundRun(holder = "agent-run"): void {
  holders.add(holder);
  nativeModule?.begin?.();
}

/** Release a holder's window; the native task ends when no holder remains. */
export function endBackgroundRun(holder = "agent-run"): void {
  if (!holders.delete(holder)) return;
  if (holders.size > 0) return;
  nativeModule?.end?.();
}

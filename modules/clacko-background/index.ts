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

/** Ask iOS for a background window. Call while the app is still active. */
export function beginBackgroundRun(): void {
  nativeModule?.begin?.();
}

/** Release the window: the turn finished, failed, or was cancelled. */
export function endBackgroundRun(): void {
  nativeModule?.end?.();
}

import * as legacy from "expo-file-system/legacy";
import { getICloudFileOps, type ICloudFileInfo } from "../../modules/clacko-icloud";

/**
 * File API for the local storage layer: paths inside the iCloud container go
 * through the native NSFileCoordinator-backed operations (which can also wait
 * for placeholder downloads), while everything else delegates to
 * expo-file-system unchanged.
 */
let nativeRoots: string[] = [];

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** Registers the app's iCloud container root so its paths use native I/O. */
export function setSyncedFsRoots(roots: Array<string | null | undefined>): void {
  nativeRoots = roots
    .filter((root): root is string => Boolean(root && root.trim()))
    .map(trimSlash);
}

function isNativePath(uri: string): boolean {
  const normalized = trimSlash(uri);
  return nativeRoots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

function opsFor(uri: string) {
  if (!isNativePath(uri)) return null;
  return getICloudFileOps();
}

function encodingOf(options: unknown, fallback: "utf8" | "base64"): string {
  const value = options && typeof options === "object"
    ? (options as { encoding?: unknown }).encoding
    : undefined;
  return value === "base64" ? "base64" : value === "utf8" ? "utf8" : fallback;
}

export async function getInfoAsync(
  uri: string,
  _options?: unknown,
): Promise<ICloudFileInfo & { uri?: string }> {
  const ops = opsFor(uri);
  if (ops) {
    const info = await ops.getInfoAsync(uri);
    return { ...info, uri };
  }
  const info = await legacy.getInfoAsync(uri);
  return info as unknown as ICloudFileInfo & { uri?: string };
}

export async function readAsStringAsync(
  uri: string,
  options?: unknown,
): Promise<string> {
  const ops = opsFor(uri);
  if (ops) {
    return ops.readAsStringAsync(uri, encodingOf(options, "utf8"));
  }
  return legacy.readAsStringAsync(uri, options as legacy.ReadingOptions | undefined);
}

export async function writeAsStringAsync(
  uri: string,
  content: string,
  options?: unknown,
): Promise<void> {
  const ops = opsFor(uri);
  if (ops) {
    await ops.writeAsStringAsync(uri, content, encodingOf(options, "utf8"));
    return;
  }
  await legacy.writeAsStringAsync(uri, content, options as legacy.WritingOptions | undefined);
}

export async function readDirectoryAsync(uri: string): Promise<string[]> {
  const ops = opsFor(uri);
  if (ops) return ops.readDirectoryAsync(uri);
  return legacy.readDirectoryAsync(uri);
}

export async function makeDirectoryAsync(
  uri: string,
  options?: { intermediates?: boolean },
): Promise<void> {
  const ops = opsFor(uri);
  if (ops) {
    await ops.makeDirectoryAsync(uri, options?.intermediates === true);
    return;
  }
  await legacy.makeDirectoryAsync(uri, options as legacy.MakeDirectoryOptions | undefined);
}

export async function deleteAsync(
  uri: string,
  options?: { idempotent?: boolean },
): Promise<void> {
  const ops = opsFor(uri);
  if (ops) {
    await ops.deleteAsync(uri, options?.idempotent === true);
    return;
  }
  await legacy.deleteAsync(uri, options as legacy.DeletingOptions | undefined);
}

export async function moveAsync(options: { from: string; to: string }): Promise<void> {
  const ops = opsFor(options.from) ?? opsFor(options.to);
  if (ops) {
    await ops.moveAsync(options.from, options.to);
    return;
  }
  await legacy.moveAsync(options);
}

export async function copyAsync(options: { from: string; to: string }): Promise<void> {
  const ops = opsFor(options.from) ?? opsFor(options.to);
  if (ops) {
    await ops.copyAsync(options.from, options.to);
    return;
  }
  await legacy.copyAsync(options);
}

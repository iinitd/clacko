/**
 * The file system the app sees when it runs inside the desktop shell.
 *
 * The renderer is the same web bundle the browser gets, so `expo-file-system`
 * has no implementation here. The Electron preload publishes `window.clacko`
 * with async equivalents; this module is the drop-in for the two import paths
 * the app uses (`expo-file-system/legacy` and `expo-file-system`).
 *
 * In a plain browser there is no bridge, so the constants stay null and every
 * call throws — the same thing `expo-file-system` does on web today.
 */

type FsBridge = {
  documentDirectory: string;
  cacheDirectory: string;
  call: (request: Record<string, unknown>) => Promise<unknown>;
  pickFile: (options?: Record<string, unknown>) => Promise<{ canceled: boolean; uri?: string }>;
  pickFolder: () => Promise<{ canceled: boolean; uri?: string }>;
  save: (options: { suggestedName?: string; data: string; encoding: "base64" | "utf8" }) => Promise<{ canceled: boolean; uri?: string }>;
  share: (uri: string) => Promise<void>;
  reveal: (uri: string) => Promise<void>;
};

type ClackoGlobal = {
  fs?: FsBridge;
  paths?: { container?: string; workspace?: string; cache?: string; data?: string };
  version?: string;
};

function bridge(): FsBridge | undefined {
  const value = (globalThis as { clacko?: ClackoGlobal }).clacko;
  return value?.fs;
}

function unavailable(): never {
  throw new Error("The file system is unavailable on this platform.");
}

async function call(request: Record<string, unknown>): Promise<any> {
  const fs = bridge();
  if (!fs) unavailable();
  return fs.call(request);
}

function stripFileScheme(value: string): string {
  return value.startsWith("file://") ? decodeURIComponent(value.slice("file://".length)) : value;
}

/**
 * Assets bundled with the web build surface as root-relative URLs
 * (`/assets/assets/pdfjs.….pdfjs`), not disk paths. There is no bridge path for
 * them, so they are read through the page's own origin instead.
 */
function isBundledAsset(uri: string): boolean {
  return uri.startsWith("/") && !uri.startsWith("//");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function readBundledAsset(uri: string, encoding: string): Promise<string> {
  const response = await fetch(uri);
  if (!response.ok) throw new Error(`Could not read ${uri} (${response.status}).`);
  if (encoding === "base64") return toBase64(new Uint8Array(await response.arrayBuffer()));
  return await response.text();
}

export const documentDirectory: string | null = bridge()?.documentDirectory ?? null;
export const cacheDirectory: string | null = bridge()?.cacheDirectory ?? null;

export const EncodingType = { UTF8: "utf8", Base64: "base64" } as const;

export async function makeDirectoryAsync(uri: string, options?: { intermediates?: boolean }): Promise<void> {
  await call({ op: "makeDirectory", uri: stripFileScheme(uri), intermediates: options?.intermediates ?? false });
}

export async function readDirectoryAsync(uri: string): Promise<string[]> {
  return (await call({ op: "readDirectory", uri: stripFileScheme(uri) })) as string[];
}

export async function getInfoAsync(
  uri: string,
  options?: { size?: boolean; md5?: boolean },
): Promise<{ exists: boolean; uri: string; isDirectory?: boolean; size?: number; modificationTime?: number }> {
  if (isBundledAsset(uri)) {
    try {
      const response = await fetch(uri, { method: "HEAD" });
      const size = Number(response.headers.get("content-length") ?? 0);
      return { exists: response.ok, uri, isDirectory: false, ...(options?.size ? { size } : {}) };
    } catch {
      return { exists: false, uri, isDirectory: false };
    }
  }
  return (await call({
    op: "getInfo",
    uri: stripFileScheme(uri),
    size: options?.size ?? false,
  })) as any;
}

export async function readAsStringAsync(
  uri: string,
  options?: { encoding?: "utf8" | "base64"; position?: number; length?: number },
): Promise<string> {
  const encoding = options?.encoding ?? "utf8";
  if (isBundledAsset(uri)) return await readBundledAsset(uri, encoding);
  return (await call({
    op: "readAsString",
    uri: stripFileScheme(uri),
    encoding,
    position: options?.position,
    length: options?.length,
  })) as string;
}

export async function writeAsStringAsync(
  uri: string,
  contents: string,
  options?: { encoding?: "utf8" | "base64" },
): Promise<void> {
  await call({
    op: "writeAsString",
    uri: stripFileScheme(uri),
    contents,
    encoding: options?.encoding ?? "utf8",
  });
}

export async function deleteAsync(uri: string, options?: { idempotent?: boolean }): Promise<void> {
  await call({ op: "delete", uri: stripFileScheme(uri), idempotent: options?.idempotent ?? false });
}

export async function moveAsync(options: { from: string; to: string }): Promise<void> {
  await call({ op: "move", from: stripFileScheme(options.from), to: stripFileScheme(options.to) });
}

export async function copyAsync(options: { from: string; to: string }): Promise<void> {
  await call({ op: "copy", from: stripFileScheme(options.from), to: stripFileScheme(options.to) });
}

export async function readDirectoryInfoAsync(uri: string): Promise<{ name: string; isDirectory: boolean }[]> {
  return (await call({ op: "readDirectoryInfo", uri: stripFileScheme(uri) })) as any;
}

/** Where the document intake looks for files the OS hands to the app. */
export function desktopBridge() {
  return (globalThis as { clacko?: ClackoGlobal }).clacko;
}

/**
 * The minimal `File` stand-in the composer and the import flow use.
 *
 * `base64()`, `arrayBuffer()`, `name` and `pickFileAsync` are the only members
 * the app calls; anything else throws so a future call site fails loudly
 * instead of silently returning the wrong bytes.
 */
export class File {
  uri: string;

  constructor(...parts: (string | File)[]) {
    this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("");
  }

  get name(): string {
    const raw = this.uri.split("/").filter(Boolean).pop() ?? this.uri;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  static async pickFileAsync(options?: {
    multipleFiles?: boolean;
    mimeType?: string;
  }): Promise<{ canceled: boolean; result: File | File[] | null }> {
    const fs = bridge();
    if (!fs) return { canceled: true, result: null };
    const picked = await fs.pickFile({ mimeType: options?.mimeType });
    if (picked.canceled || !picked.uri) return { canceled: true, result: null };
    const file = new File(picked.uri);
    return { canceled: false, result: options?.multipleFiles ? [file] : file };
  }

  async base64(): Promise<string> {
    return readAsStringAsync(this.uri, { encoding: EncodingType.Base64 });
  }

  async text(): Promise<string> {
    return readAsStringAsync(this.uri, { encoding: EncodingType.UTF8 });
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const binary = atob(await this.base64());
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes.buffer;
  }
}

export const Directory = class {
  uri: string;

  constructor(...parts: (string | { uri: string })[]) {
    this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("");
  }
};

export const FileSystemPath = { join: (...parts: string[]) => parts.join("/") };

export const Paths = {
  get document() {
    return documentDirectory;
  },
  get cache() {
    return cacheDirectory;
  },
};

export const isDesktopBridge = Boolean(bridge());

export default {
  documentDirectory,
  cacheDirectory,
  EncodingType,
  makeDirectoryAsync,
  readDirectoryAsync,
  getInfoAsync,
  readAsStringAsync,
  writeAsStringAsync,
  deleteAsync,
  moveAsync,
  copyAsync,
  File,
};

import {
  getInfoAsync,
  makeDirectoryAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "../../storage/synced-fs";
import { appWorkspaceRoot } from "../../storage/app-paths";
import { ensureSyncedPathReady } from "../../storage/icloud-sync";
import type { FolioBackend, FolioContext } from "../../folio/folio-repo";

function cleanRelative(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error("Path escapes the local workspace.");
  return parts.join("/");
}

function resolve(cwd: string, path: string): string {
  const base = cwd.replace(/\/+$/, "");
  const relative = cleanRelative(path);
  return relative ? `${base}/${relative}` : base;
}

const localBackend: FolioBackend = {
  async listDirectory(cwd, path) {
    const uri = resolve(cwd, path);
    const names = await readDirectoryAsync(uri);
    const entries = await Promise.all(names.map(async (name) => {
      const child = `${uri}/${name}`;
      const info = await getInfoAsync(child).catch(() => ({ exists: false } as const));
      const directory = "isDirectory" in info && Boolean(info.isDirectory);
      return {
        name,
        path: path ? `${cleanRelative(path)}/${name}` : name,
        kind: directory ? "directory" as const : "file" as const,
      };
    }));
    return entries;
  },
  async readText(cwd, path) {
    try {
      const uri = resolve(cwd, path);
      await ensureSyncedPathReady(uri);
      return await readAsStringAsync(uri);
    } catch {
      return null;
    }
  },
  async writeText(cwd, path, text) {
    const uri = resolve(cwd, path);
    const slash = uri.lastIndexOf("/");
    if (slash > 0) await makeDirectoryAsync(uri.slice(0, slash), { intermediates: true });
    await writeAsStringAsync(uri, text, { encoding: "utf8" });
  },
  async makeDirectory(cwd, path) {
    await makeDirectoryAsync(resolve(cwd, path), { intermediates: true });
  },
};

/** Local filesystem-backed Folio context; cwd defaults to the Documents root. */
export function createLocalFolioContext(cwd: string = appWorkspaceRoot()): FolioContext {
  return { backend: localBackend, cwd };
}

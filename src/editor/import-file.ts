import * as ImagePicker from "expo-image-picker";
import { File } from "expo-file-system";
import type { WriterBackend } from "../backend";

export interface WorkspaceImportResult {
  imported: number;
  canceled: boolean;
  paths: string[];
}

interface IncomingFile {
  name: string;
  load: () => Promise<Uint8Array>;
}

function withSuffix(name: string, index: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${name.slice(0, dot)} ${index}${name.slice(dot)}`
    : `${name} ${index}`;
}

function imageExtension(mimeType?: string | null): string {
  switch (mimeType?.toLowerCase()) {
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/heic":
      return "heic";
    case "image/heif":
      return "heif";
    case "image/bmp":
      return "bmp";
    case "image/tiff":
      return "tiff";
    default:
      return "jpg";
  }
}

/**
 * Writes picked files into the open workspace through the backend, so remote
 * workspaces upload the bytes instead of writing to a local folder. Names
 * that already exist get a numbered suffix. Returns workspace-relative paths
 * so the caller can open what was just imported.
 */
async function writeIntoWorkspace(
  backend: WriterBackend,
  cwd: string,
  folder: string,
  incoming: IncomingFile[],
): Promise<WorkspaceImportResult> {
  if (incoming.length === 0) {
    return { imported: 0, canceled: true, paths: [] };
  }
  if (!backend.writeBinaryFile) {
    throw new Error("This workspace does not support importing files.");
  }
  const writeBinaryFile = backend.writeBinaryFile.bind(backend);

  const relativeFolder = folder.replace(/^\/+|\/+$/g, "");
  const directory = await backend.listDirectory(cwd, relativeFolder);
  const used = new Set(directory.entries.map((entry) => entry.name));

  let imported = 0;
  const paths: string[] = [];
  for (const file of incoming) {
    let finalName = file.name;
    let suffix = 2;
    while (used.has(finalName)) {
      finalName = withSuffix(file.name, suffix);
      suffix += 1;
    }
    used.add(finalName);
    const relativePath = relativeFolder ? `${relativeFolder}/${finalName}` : finalName;
    await writeBinaryFile(cwd, relativePath, await file.load());
    imported += 1;
    paths.push(relativePath);
  }
  return { imported, canceled: false, paths };
}

/**
 * Copies files chosen through the system picker into the open workspace.
 * The picker hands back temporary copies; the workspace needs its own
 * durable copy.
 */
export async function importFilesToWorkspace(
  backend: WriterBackend,
  cwd: string,
  folder: string,
): Promise<WorkspaceImportResult> {
  const picked = await File.pickFileAsync({ multipleFiles: true });
  if (picked.canceled || !picked.result?.length) {
    return { imported: 0, canceled: true, paths: [] };
  }
  const incoming = picked.result.map((file) => ({
    name: file.name || "imported-file",
    load: async () => new Uint8Array(await file.arrayBuffer()),
  }));
  return writeIntoWorkspace(backend, cwd, folder, incoming);
}

/** Copies photos chosen from the photo library into the open workspace. */
export async function importPhotosToWorkspace(
  backend: WriterBackend,
  cwd: string,
  folder: string,
): Promise<WorkspaceImportResult> {
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    quality: 1,
  });
  if (picked.canceled || !picked.assets?.length) {
    return { imported: 0, canceled: true, paths: [] };
  }
  const stamp = Date.now();
  const incoming = picked.assets.map((asset, index) => ({
    name:
      asset.fileName ??
      `photo-${stamp}-${index + 1}.${imageExtension(asset.mimeType)}`,
    load: async () => {
      if (asset.file) return new Uint8Array(await asset.file.arrayBuffer());
      return new Uint8Array(await new File(asset.uri).arrayBuffer());
    },
  }));
  return writeIntoWorkspace(backend, cwd, folder, incoming);
}

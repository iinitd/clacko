import { File } from "expo-file-system";
import {
  copyAsync,
  getInfoAsync,
  makeDirectoryAsync,
} from "expo-file-system/legacy";

/**
 * Copies files chosen through the system picker into the open local workspace
 * folder. The picker hands back temporary copies; the workspace needs its own
 * durable copy.
 */
export async function importFilesToWorkspace(
  cwd: string,
  folder: string,
): Promise<{ imported: number; canceled: boolean }> {
  const picked = await File.pickFileAsync({ multipleFiles: true });
  if (picked.canceled || !picked.result?.length) {
    return { imported: 0, canceled: true };
  }

  const base = `${cwd.replace(/\/+$/, "")}/${folder.replace(/^\/+|\/+$/g, "")}`;
  const directory = await getInfoAsync(base);
  if (!directory.exists) {
    await makeDirectoryAsync(base, { intermediates: true });
  }

  let imported = 0;
  for (const file of picked.result) {
    const name = file.name || "imported-file";
    let destination = `${base}/${name}`;
    let suffix = 2;
    while ((await getInfoAsync(destination)).exists) {
      const dot = name.lastIndexOf(".");
      destination = `${base}/${
        dot > 0 ? `${name.slice(0, dot)} ${suffix}${name.slice(dot)}` : `${name} ${suffix}`
      }`;
      suffix += 1;
    }
    await copyAsync({ from: file.uri, to: destination });
    imported += 1;
  }
  return { imported, canceled: false };
}

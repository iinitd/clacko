import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import {
  deleteAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { createJSONStorage, type StateStorage } from "zustand/middleware";
import { appDataRoot } from "../storage/app-paths";

// Connection and preference config lives in the private app data directory as
// plain JSON; bot files and bots.json stay in Documents/.clacko instead.

const WRITE_DELAY_MS = 250;

function configDirectory(): string {
  return `${appDataRoot()}/config`;
}

const FILE_NAMES: Record<string, string> = {
  "clacko-connection": "connections.json",
  "clacko-preferences": "preferences.json",
  "clacko-workspace-settings": "workspace-settings.json",
};

function fileNameFor(name: string): string {
  return FILE_NAMES[name] ?? `${encodeURIComponent(name)}.json`;
}

function fileFor(name: string): string {
  return `${configDirectory()}/${fileNameFor(name)}`;
}

const pending = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let writeQueue: Promise<void> = Promise.resolve();

async function writeNow(name: string, value: string): Promise<void> {
  const directory = configDirectory();
  const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });
  const target = fileFor(name);
  // Write beside the target, then move over it. moveAsync replaces the
  // destination, so a crash leaves either the old file or the new one.
  const temporary = `${target}.tmp`;
  await writeAsStringAsync(temporary, value);
  await moveAsync({ from: temporary, to: target });
}

function enqueueWrite(name: string, value: string): Promise<void> {
  const next = writeQueue.catch(() => {}).then(() => writeNow(name, value));
  writeQueue = next.catch(() => {});
  return next;
}

function scheduleWrite(name: string, value: string): void {
  pending.set(name, value);
  const existing = timers.get(name);
  if (existing) clearTimeout(existing);
  timers.set(name, setTimeout(() => {
    timers.delete(name);
    const next = pending.get(name);
    pending.delete(name);
    if (next !== undefined) void enqueueWrite(name, next).catch(() => {});
  }, WRITE_DELAY_MS));
}

/** Flush unsaved config, e.g. when the app goes to the background. */
export async function flushPersistedState(): Promise<void> {
  if (Platform.OS === "web") return;
  const names = [...pending.keys()];
  await Promise.all(names.map(async (name) => {
    const value = pending.get(name);
    pending.delete(name);
    const timer = timers.get(name);
    if (timer) clearTimeout(timer);
    timers.delete(name);
    if (value !== undefined) await enqueueWrite(name, value).catch(() => {});
  }));
  await writeQueue.catch(() => {});
}

async function readUri(uri: string): Promise<string | null> {
  try {
    const info = await getInfoAsync(uri);
    if (!info.exists) return null;
    const value = await readAsStringAsync(uri);
    return value.trim() ? value : null;
  } catch {
    return null;
  }
}

// --- Storage -----------------------------------------------------------------

const asyncStateStorage: StateStorage = {
  getItem: (name) => AsyncStorage.getItem(name),
  setItem: (name, value) => AsyncStorage.setItem(name, value),
  removeItem: (name) => AsyncStorage.removeItem(name),
};

const fileStateStorage: StateStorage = {
  getItem: (name) => readUri(fileFor(name)),
  setItem: (name, value) => {
    scheduleWrite(name, value);
  },
  async removeItem(name) {
    const timer = timers.get(name);
    if (timer) clearTimeout(timer);
    timers.delete(name);
    pending.delete(name);
    await deleteAsync(fileFor(name), { idempotent: true }).catch(() => {});
  },
};

export const persistStorage = createJSONStorage(() =>
  Platform.OS === "web" ? asyncStateStorage : fileStateStorage,
);

import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { WriterBackend } from "../backend";
import { bytesToBase64 } from "../editor/resolve-doc-images";
import { useI18n } from "../i18n";
import { useConnectionStore } from "../stores/connection-store";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import { ImageViewer } from "./ImageViewer";
import { hapticTap } from "./PressableRow";

const MAX_PREVIEW_WIDTH = 260;
const MAX_PREVIEW_HEIGHT = 360;
const DIRECT_SOURCE_RE = /^(?:https?:|data:image\/|blob:)/i;
const ABSOLUTE_PATH_RE = /^(?:\/|[A-Za-z]:[\\/])/;
const PASEO_USER_CONTENT_RE = /(?:^|\/)(?:paseo-attachments|uploads|desktop-attachments)\/[^/]+$/i;

// Cache resolutions per live connection so switching connections never serves
// one server's bytes for another server's path, and a dropped client releases
// its images with the WeakMap entry.
const resolvedByClient = new WeakMap<object, Map<string, Promise<string | null>>>();

function cacheFor(client: WriterBackend): Map<string, Promise<string | null>> {
  let cache = resolvedByClient.get(client);
  if (!cache) {
    cache = new Map();
    resolvedByClient.set(client, cache);
  }
  return cache;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fileUriPath(src: string): string | null {
  if (!/^file:\/\//i.test(src)) return null;
  try {
    const url = new URL(src);
    let path = safeDecode(url.pathname);
    // Windows file URLs carry a leading slash before the drive letter.
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isPathInside(root: string, candidate: string): boolean {
  const base = normalizePath(root);
  const target = normalizePath(candidate);
  if (!base) return false;
  return target === base || target.startsWith(`${base}/`);
}

function relativeTo(root: string, candidate: string): string {
  const base = normalizePath(root);
  const target = normalizePath(candidate);
  return target === base ? "" : target.slice(base.length + 1);
}

function splitLocalPath(path: string): { dir: string; base: string } | null {
  const normalized = path.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return null;
  const base = normalized.slice(slash + 1);
  if (!base) return null;
  const dir = normalized.slice(0, slash) || "/";
  return { dir, base };
}

async function readImageAsDataUri(
  client: WriterBackend,
  cwd: string,
  path: string,
): Promise<string | null> {
  const file = await client.readFile(cwd, path);
  if (!file.mime.toLowerCase().startsWith("image/") || file.bytes.length === 0) return null;
  return `data:${file.mime};base64,${await bytesToBase64(file.bytes)}`;
}

async function resolveLocalImage(
  client: WriterBackend,
  src: string,
  cwd?: string | null,
): Promise<string | null> {
  const localPath = fileUriPath(src) ?? (ABSOLUTE_PATH_RE.test(src) ? safeDecode(src) : null);
  if (!localPath) {
    // Relative workspace paths need the active conversation's working directory.
    return cwd ? readImageAsDataUri(client, cwd, src) : null;
  }

  const workspace = cwd ? (fileUriPath(cwd) ?? cwd) : null;
  if (workspace && isPathInside(workspace, localPath)) {
    const relative = relativeTo(workspace, localPath);
    if (relative) return readImageAsDataUri(client, cwd!, relative);
  }

  // Paseo materializes tool-output images under its own home directory, outside
  // the workspace. Its daemon allows reading those user-content folders when
  // the directory itself is the read scope.
  if (client.kind === "paseo" && PASEO_USER_CONTENT_RE.test(localPath.replace(/\\/g, "/"))) {
    const target = splitLocalPath(localPath);
    if (target) return readImageAsDataUri(client, target.dir, target.base);
  }
  return null;
}

function resolveImage(
  client: WriterBackend,
  src: string,
  cwd?: string | null,
): Promise<string | null> {
  const cache = cacheFor(client);
  const key = `${cwd ?? ""}\u0000${src}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const task = resolveLocalImage(client, src, cwd)
    .catch(() => null)
    .then((uri) => {
      if (!uri) cache.delete(key);
      return uri;
    });
  cache.set(key, task);
  return task;
}

function previewSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(MAX_PREVIEW_WIDTH / width, MAX_PREVIEW_HEIGHT / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; uri: string }
  | { status: "failed" };

/**
 * One markdown image in an assistant message. Local file references are read
 * through the active connection and inlined so devices that cannot see the
 * server's filesystem (or a relayed connection) still show the picture.
 */
export function MarkdownImage({
  src,
  alt,
  cwd,
}: {
  src: string;
  alt?: string;
  cwd?: string | null;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const client = useConnectionStore((state) => state.client);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  useEffect(() => {
    const trimmed = src.trim();
    if (!trimmed) {
      setState({ status: "failed" });
      return;
    }
    if (DIRECT_SOURCE_RE.test(trimmed)) {
      setState({ status: "ready", uri: trimmed });
      return;
    }
    if (!client) {
      setState({ status: "failed" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void resolveImage(client, trimmed, cwd).then((uri) => {
      if (cancelled) return;
      setState(uri ? { status: "ready", uri } : { status: "failed" });
    });
    return () => {
      cancelled = true;
    };
  }, [client, cwd, src]);

  const uri = state.status === "ready" ? state.uri : null;
  useEffect(() => {
    setFailed(false);
    setSize(null);
    if (!uri) return;
    let cancelled = false;
    Image.getSize(
      uri,
      (width, height) => {
        if (!cancelled && width > 0 && height > 0) setSize({ width, height });
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [uri]);

  const fallback = (
    <Text style={styles.fallback}>{alt ? `[${alt}]` : "[image]"}</Text>
  );

  if (state.status === "loading") {
    return (
      <View style={styles.placeholder}>
        <ActivityIndicator size="small" color={theme.colors.textMuted} />
      </View>
    );
  }
  if (state.status === "failed" || failed || !state.uri) return fallback;

  const dimensions = size ? previewSize(size.width, size.height) : null;
  return (
    <>
      <Pressable
        style={styles.imageButton}
        onPress={() => {
          hapticTap("light");
          setViewerOpen(true);
        }}
        accessibilityRole="imagebutton"
        accessibilityLabel={alt || t("chat.openImage", { index: 1, count: 1 })}
      >
        <Image
          source={{ uri: state.uri }}
          style={[
            styles.image,
            dimensions
              ? { width: dimensions.width, height: dimensions.height }
              : styles.imagePending,
          ]}
          resizeMode="contain"
          onError={() => setFailed(true)}
          onLoad={(event) => {
            if (size) return;
            const source = event.nativeEvent?.source;
            if (source?.width && source?.height) {
              setSize({ width: source.width, height: source.height });
            }
          }}
        />
      </Pressable>
      <ImageViewer
        images={[state.uri]}
        index={viewerOpen ? 0 : null}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  imageButton: {
    alignSelf: "flex-start",
    borderRadius: 12,
    overflow: "hidden",
  },
  image: {
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
  },
  imagePending: {
    width: 200,
    height: 140,
  },
  placeholder: {
    width: 200,
    height: 120,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
  },
  fallback: {
    color: theme.colors.textSecondary,
    fontSize: 15,
    lineHeight: 23,
  },
});

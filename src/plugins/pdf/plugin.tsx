import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { makeDirectoryAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { appCacheRoot } from "../../storage/app-paths";
import { useAnnotationStore } from "../../stores/annotation-store";
import { useConnectionStore } from "../../stores/connection-store";
import { useEditorStore } from "../../stores/editor-store";
import { useContentStore } from "../../content/content-store";
import { useFilesStore } from "../../stores/files-store";
import { THEME } from "../../styles/theme";
import { bytesToBase64 } from "../../editor/resolve-doc-images";
import { registerPlugin } from "../registry";
import type { PreviewPlugin } from "../types";

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

/**
 * A workspace PDF is rendered by WKWebView itself, which needs a file URL. The
 * bytes come from the backend (local or remote), so every backend gets the same
 * path: read, cache, then load the cached copy.
 */
function cacheName(path: string, size: number): string {
  return `${path.replace(/[^a-zA-Z0-9._-]/g, "_")}-${size}.pdf`;
}

function PdfRenderer() {
  const path = useContentStore((state) => state.active.path);
  const sendComment = useAnnotationStore((state) => state.sendComment);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);

  // A PDF is rendered by WKWebView's own viewer, so its text never reaches the
  // page DOM and a selection cannot be captured. The bar still works: the
  // comment goes out with the file name, and the agent decides what it needs.
  useEffect(() => {
    setCommentBridge({
      selectionText: null,
      onSend: async (comment: string) => {
        await sendComment(comment.trim(), null);
      },
    });
    return () => setCommentBridge(null);
  }, [sendComment, setCommentBridge]);

  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setUri(null);
    setError(null);

    void (async () => {
      const client = useConnectionStore.getState().client;
      const cwd = useFilesStore.getState().cwd;
      if (!client || !cwd) throw new Error("Open a workspace first.");
      const file = await client.readFile(cwd, path);
      const base64 = await bytesToBase64(file.bytes);
      const directory = `${appCacheRoot()}/pdf`;
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
      const target = `${directory}/${cacheName(path, file.size)}`;
      await writeAsStringAsync(target, base64, { encoding: "base64" });
      if (!cancelled) setUri(target);
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this PDF.");
    });

    return () => {
      cancelled = true;
    };
  }, [path]);

  if (error) {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{error}</Text>
      </View>
    );
  }
  if (!uri) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={THEME.colors.textMuted} />
      </View>
    );
  }
  return (
    <WebView
      style={styles.webview}
      source={{ uri }}
      originWhitelist={["*"]}
      allowFileAccess
      allowFileAccessFromFileURLs
      allowUniversalAccessFromFileURLs
      setBuiltInZoomControls
      allowingReadAccessToURL={uri.slice(0, uri.lastIndexOf("/"))}
    />
  );
}

export const pdfPlugin: PreviewPlugin = {
  kind: "preview",
  id: "pdf",
  title: "PDF",
  scope: "file",
  capabilities: { editable: false },

  match: (file) => (extname(file.path) === ".pdf" ? 200 : false),

  open: async (context, target) => {
    const path = typeof target.path === "string" ? target.path : null;
    if (!context.cwd || !path) return false;
    return context.openDocument(path);
  },

  Renderer: PdfRenderer,
};

registerPlugin(pdfPlugin);

const styles = StyleSheet.create({
  webview: {
    flex: 1,
    backgroundColor: THEME.colors.background,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  error: {
    fontSize: 14,
    color: THEME.colors.textMuted,
    textAlign: "center",
  },
});

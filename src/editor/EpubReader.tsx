import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  getInfoAsync,
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { appCacheRoot } from "../storage/app-paths";
import { useAnnotationStore } from "../stores/annotation-store";
import { useConnectionStore } from "../stores/connection-store";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { useResolvedAppearance } from "../styles/use-appearance";
import { THEME } from "../styles/theme";
import { bytesToBase64 } from "./resolve-doc-images";

/**
 * EPUB reading uses epub.js inside a WebView: it renders the book's own XHTML
 * and CSS, paginates per spine item (so a chapter is the unit of layout, not the
 * whole book) and keeps a CFI location.
 *
 * The page is a real file on disk next to the book, which lets WKWebView fetch
 * the EPUB from the same directory instead of receiving it as a base64 blob —
 * that keeps a large book out of the JS bridge and out of the inline HTML.
 */

// Typed as a number: Metro turns the asset into an id.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const READER_LIBRARY = require("../../assets/reader.epubjs") as number;

const PAGE_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #fafafa; }
    #viewer { position: absolute; inset: 0; }
  </style>
</head>
<body>
  <div id="viewer"></div>
  <script src="./reader.js"></script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }

      var rendition = null;
      var pendingDark = false;

      window.addEventListener("error", function (event) {
        post({ type: "error", message: "script: " + (event && event.message ? event.message : "unknown") });
      });
      window.addEventListener("unhandledrejection", function (event) {
        var reason = event && event.reason;
        post({ type: "error", message: "rejected: " + (reason && reason.message ? reason.message : String(reason)) });
      });

      window.kelApplyTheme = function (dark) {
        pendingDark = dark;
        document.body.style.background = dark ? "#17171a" : "#fafafa";
        // epub.js only has a manager once the first display has resolved.
        if (!rendition || !rendition.manager) return;
        try {
          rendition.themes.override("color", dark ? "#e4e4e7" : "#18181b", true);
          rendition.themes.override("background", dark ? "#17171a" : "#fafafa", true);
        } catch (error) {
          post({ type: "error", message: "theme: " + (error && error.message ? error.message : error) });
        }
      };

      window.kelTurn = function (delta) {
        if (!rendition || !rendition.manager) return;
        try {
          if (delta > 0) rendition.next();
          else rendition.prev();
        } catch (error) {
          post({ type: "error", message: "turn: " + (error && error.message ? error.message : error) });
        }
      };

      window.kelClearSelection = function () {
        if (!rendition) return;
        var contents = rendition.getContents();
        if (!contents) return;
        var list = Array.isArray(contents) ? contents : [contents];
        list.forEach(function (view) {
          var selection = view.window && view.window.getSelection();
          if (selection) selection.removeAllRanges();
        });
      };

      try {
        var book = ePub("book.epub");
        rendition = book.renderTo("viewer", {
          width: "100%",
          height: "100%",
          flow: "paginated",
          spread: "none",
        });
        rendition.display().then(function () {
          post({ type: "ready" });
          window.kelApplyTheme(pendingDark);
        }).catch(function (error) {
          post({ type: "error", message: "display: " + (error && error.message ? error.message : String(error)) });
        });

        rendition.on("relocated", function (location) {
          var displayed = (location && location.start && location.start.displayed) || {};
          post({
            type: "location",
            page: displayed.page || 1,
            total: displayed.total || 1,
          });
        });

        // Each spine item renders into its own iframe, so the selection has to
        // be watched per view.
        rendition.on("rendered", function (section, view) {
          var contents = view && view.contents;
          if (!contents) return;
          var timer = null;
          contents.window.document.addEventListener("selectionchange", function () {
            if (timer) clearTimeout(timer);
            timer = setTimeout(function () {
              var selection = contents.window.getSelection();
              var text = selection ? String(selection).trim() : "";
              if (text) post({ type: "selection", text: text.slice(0, 600) });
            }, 60);
          });
        });
      } catch (error) {
        post({ type: "error", message: String(error && error.message ? error.message : error) });
      }
    })();
  </script>
</body>
</html>`;

function cacheDirectory(path: string, size: number): string {
  return `${appCacheRoot()}/epub/${path.replace(/[^a-zA-Z0-9._-]/g, "_")}-${size}`;
}

function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

export function EpubReader() {
  const path = useContentStore((state) => state.active.path);
  // Reactive: the reader mounts before the local session has restored, and must
  // try again once the client and workspace exist instead of showing an error.
  const cwd = useFilesStore((state) => state.cwd);
  const client = useConnectionStore((state) => state.client);
  const dark = useResolvedAppearance() === "dark";
  const webviewRef = useRef<WebView>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const polishAnnotation = useAnnotationStore((state) => state.polishAnnotation);
  const sendComment = useAnnotationStore((state) => state.sendComment);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);

  useEffect(() => {
    if (!path || !cwd || !client) return;
    let cancelled = false;
    setUri(null);
    setError(null);
    setReady(false);

    void (async () => {

      const file = await client.readFile(cwd, path);
      const directory = cacheDirectory(path, file.size);
      const bookFile = `${directory}/book.epub`;
      const pageFile = `${directory}/index.html`;
      const libraryFile = `${directory}/reader.js`;

      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});

      // The book is the expensive part, so it is written once. The page and the
      // library always follow the current code: a cached page from an older
      // build would silently keep running old logic.
      const existing = await getInfoAsync(bookFile).catch(() => ({ exists: false } as const));
      if (!existing.exists) {
        const base64 = await bytesToBase64(file.bytes);
        await writeAsStringAsync(bookFile, base64, { encoding: "base64" });
      }

      const asset = Asset.fromModule(READER_LIBRARY);
      if (!asset.localUri) await asset.downloadAsync();
      if (!asset.localUri) throw new Error("The reader library is unavailable.");
      await writeAsStringAsync(libraryFile, await readAsStringAsync(asset.localUri));
      await writeAsStringAsync(pageFile, PAGE_HTML);

      const pageInfo = await getInfoAsync(pageFile).catch(() => ({ exists: false } as const));
      const libraryInfo = await getInfoAsync(libraryFile).catch(() => ({ exists: false } as const));
      console.log("[epub] files", { page: pageInfo.exists, library: libraryInfo.exists });
      if (!cancelled) setUri(fileUri(pageFile));
    })().catch((failure: unknown) => {
      if (cancelled) return;
      console.log("[epub] failed", failure instanceof Error ? failure.message : String(failure));
      setError(failure instanceof Error ? failure.message : "Could not open this book.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, cwd, client]);

  // Theme changes apply in place; reloading would re-parse the book.
  useEffect(() => {
    if (!ready) return;
    webviewRef.current?.injectJavaScript(`window.kelApplyTheme(${dark}); true;`);
  }, [dark, ready]);

  const clearSelection = useCallback(() => {
    setSelection(null);
    webviewRef.current?.injectJavaScript("window.kelClearSelection(); true;");
  }, []);

  useEffect(() => {
    setCommentBridge({
      selectionText: selection,
      onSend: async (comment: string) => {
        const text = selection;
        clearSelection();
        if (!text) {
          await sendComment(comment.trim(), null);
          return;
        }
        await polishAnnotation({
          id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          from: 0,
          to: 0,
          highlightedText: text,
          blockIds: [],
          comment: comment.trim(),
          status: "pending",
        });
      },
      onClearSelection: selection ? clearSelection : undefined,
    });
    return () => setCommentBridge(null);
  }, [clearSelection, polishAnnotation, selection, sendComment, setCommentBridge]);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const message = JSON.parse(event.nativeEvent.data) as {
        type?: string;
        page?: number;
        total?: number;
        text?: string;
        message?: string;
      };
      if (message.type === "location") {
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
      } else if (message.type === "selection") {
        setSelection(message.text?.trim() ? message.text.trim() : null);
      } else if (message.type === "ready") {
        setReady(true);
      } else if (message.type === "error") {
        setError(message.message ?? "Could not open this book.");
      }
    } catch {
      // A malformed message must not break reading.
    }
  }, []);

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
    <View style={styles.container}>
      <WebView
        ref={webviewRef}
        style={styles.webview}
        source={{ uri }}
        originWhitelist={["*"]}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowUniversalAccessFromFileURLs
        allowingReadAccessToURL={uri.slice(0, uri.lastIndexOf("/"))}
        onLoadStart={() => console.log("[epub] load start")}
        onLoadEnd={() => console.log("[epub] load end")}
        onError={(event) =>
          console.log("[epub] load error", event.nativeEvent.description, event.nativeEvent.code)
        }
        onMessage={onMessage}
        javaScriptEnabled
      />
      {/* The host's horizontal pager owns swipes, so pages turn on a tap. */}
      <Pressable
        style={[styles.zone, styles.zoneLeft]}
        onPress={() => webviewRef.current?.injectJavaScript("window.kelTurn(-1); true;")}
      />
      <Pressable
        style={[styles.zone, styles.zoneRight]}
        onPress={() => webviewRef.current?.injectJavaScript("window.kelTurn(1); true;")}
      />
      <View pointerEvents="none" style={styles.pagePill}>
        <Text style={styles.pageText}>
          {page} / {total}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1, backgroundColor: THEME.colors.background },
  zone: { position: "absolute", top: 0, bottom: 0, width: "14%" },
  zoneLeft: { left: 0 },
  zoneRight: { right: 0 },
  pagePill: {
    position: "absolute",
    right: 12,
    bottom: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(128,128,128,0.16)",
  },
  pageText: { fontSize: 11, color: THEME.colors.textMuted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { fontSize: 14, color: THEME.colors.textMuted, textAlign: "center" },
});

import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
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
 * and CSS, paginates per spine item (so a chapter, not the whole book, is the
 * unit of layout) and keeps a CFI location.
 *
 * The page and epub.js are files on disk, but the book itself is handed over in
 * chunks after load: a file:// page cannot XHR another file, and inlining a
 * whole book into the HTML string is what killed the web view before. The chunks
 * are stitched into a Blob URL, which epub.js can open normally.
 */

// Typed as a number: Metro turns the asset into an id.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const READER_LIBRARY = require("../../assets/reader.epubjs") as number;
// epub.js expects JSZip as a global in the browser build; it is not bundled.
const READER_JSZIP = require("../../assets/jszip.epubjs") as number;

const CHUNK_SIZE = 32768;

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
  <script src="./jszip.js"></script>
  <script src="./reader.js"></script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }

      var rendition = null;
      var pendingDark = false;
      var chunks = [];

      window.addEventListener("error", function (event) {
        post({ type: "error", message: "script: " + (event && event.message ? event.message : "unknown") });
      });
      window.addEventListener("unhandledrejection", function (event) {
        var reason = event && event.reason;
        post({ type: "error", message: "rejected: " + (reason && reason.message ? reason.message : String(reason)) });
      });

      window.kelChunk = function (base64) {
        chunks.push(base64);
      };

      window.kelBookDone = function () {
        post({ type: "debug", message: "chunks " + chunks.length });
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          post({ type: "debug", message: "decoded " + binary.length });
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          // Hand epub.js the buffer directly: a blob URL cannot be fetched from a
          // file:// page (null origin), which left the book "opening" forever.
          post({ type: "debug", message: "bytes " + bytes.length });
          start(bytes.buffer);
        } catch (error) {
          post({ type: "debug", message: "blob error " + (error && error.message ? error.message : error) });
        }
      };

      function start(input) {
        post({ type: "debug", message: "start" });
        setTimeout(function () {
          post({ type: "debug", message: "watchdog rendition=" + Boolean(rendition) });
        }, 4000);
        try {
          var book = ePub(input);
          post({ type: "debug", message: "book created" });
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

          rendition.on("selected", function (cfiRange, contents) {
            try {
              var selection = contents && contents.window ? contents.window.getSelection() : null;
              var text = selection ? String(selection).trim() : "";
              post({ type: "debug", message: "selected " + text.length });
              if (text) post({ type: "selection", text: text.slice(0, 600) });
            } catch (error) {
              post({ type: "debug", message: "select error " + error });
            }
          });

          // Fallback: hook every iframe epub.js renders and report the length
          // even when nothing is selected, so a missing event is visible.
          function hookViews() {
            var list = rendition ? rendition.getContents() : null;
            if (!list) return;
            var views = Array.isArray(list) ? list : [list];
            views.forEach(function (contents) {
              if (!contents || !contents.window) return;
              var doc = contents.window.document;
              if (!doc || doc.__kelHooked) return;
              doc.__kelHooked = true;
              var last = -1;
              doc.addEventListener("selectionchange", function () {
                var selection = contents.window.getSelection();
                var text = selection ? String(selection).trim() : "";
                if (text.length !== last) {
                  last = text.length;
                  post({ type: "debug", message: "selchange " + text.length });
                }
                if (text) post({ type: "selection", text: text.slice(0, 600) });
              });
            });
          }

          rendition.on("rendered", hookViews);
          rendition.on("relocated", hookViews);

          // Events inside the iframes proved unreliable, so also sample the
          // selection: one cheap read every 400ms while a book is open.
          var lastSelection = "";
          setInterval(function () {
            if (!rendition) return;
            var list = rendition.getContents();
            if (!list) return;
            var views = Array.isArray(list) ? list : [list];
            var text = "";
            views.forEach(function (contents) {
              try {
                var selection = contents.window.getSelection();
                var value = selection ? String(selection).trim() : "";
                if (value) text = value;
              } catch (error) {
                // A view can be mid-teardown.
              }
            });
            if (text && text !== lastSelection) {
              lastSelection = text;
              post({ type: "selection", text: text.slice(0, 600) });
            } else if (!text) {
              lastSelection = "";
            }
          }, 400);
        } catch (error) {
          post({ type: "error", message: "open: " + (error && error.message ? error.message : error) });
        }
      }

      window.kelApplyTheme = function (dark) {
        pendingDark = dark;
        document.body.style.background = dark ? "#17171a" : "#fafafa";
        if (!rendition || !rendition.manager) return;
        try {
          rendition.themes.override("color", dark ? "#e4e4e7" : "#18181b", true);
          rendition.themes.override("background", dark ? "#17171a" : "#fafafa", true);
        } catch (error) {
          post({ type: "error", message: "theme: " + (error && error.message ? error.message : error) });
        }
      };

      var turning = false;
      window.kelTurn = function (delta) {
        // A queued turn makes the next one feel laggy: drop taps until the
        // current page has actually moved.
        if (!rendition || !rendition.manager || turning) return;
        turning = true;
        function release() {
          turning = false;
        }
        try {
          var moved = delta > 0 ? rendition.next() : rendition.prev();
          if (moved && moved.then) moved.then(release, release);
          else release();
        } catch (error) {
          release();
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

      post({ type: "ready-for-book" });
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
  const cwd = useFilesStore((state) => state.cwd);
  const client = useConnectionStore((state) => state.client);
  const dark = useResolvedAppearance() === "dark";
  const webviewRef = useRef<WebView>(null);
  const bookRef = useRef<string | null>(null);
  const sentRef = useRef(false);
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
    bookRef.current = null;
    sentRef.current = false;
    setUri(null);
    setError(null);
    setReady(false);

    console.log("[epub] reading", { path });
    void (async () => {
      const file = await client.readFile(cwd, path);
      const raw = await bytesToBase64(file.bytes);
      const base64 = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
      if (cancelled) return;
      bookRef.current = base64;

      const directory = cacheDirectory(path, file.size);
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});

      const library = Asset.fromModule(READER_LIBRARY);
      if (!library.localUri) await library.downloadAsync();
      if (!library.localUri) throw new Error("The reader library is unavailable.");
      await writeAsStringAsync(`${directory}/reader.js`, await readAsStringAsync(library.localUri));

      const jszip = Asset.fromModule(READER_JSZIP);
      if (!jszip.localUri) await jszip.downloadAsync();
      if (!jszip.localUri) throw new Error("The archive library is unavailable.");
      await writeAsStringAsync(`${directory}/jszip.js`, await readAsStringAsync(jszip.localUri));
      await writeAsStringAsync(`${directory}/index.html`, PAGE_HTML);

      console.log("[epub] page written", { directory, size: file.size, base64: base64.length });
      if (!cancelled) setUri(fileUri(`${directory}/index.html`));
    })().catch((failure: unknown) => {
      if (cancelled) return;
      console.log("[epub] failed", failure instanceof Error ? failure.message : String(failure));
      setError(failure instanceof Error ? failure.message : "Could not open this book.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, cwd, client]);

  const sendBook = useCallback(() => {
    const base64 = bookRef.current;
    if (!base64 || sentRef.current) return;
    sentRef.current = true;
    let chunks = 0;
    for (let start = 0; start < base64.length; start += CHUNK_SIZE) {
      const chunk = base64.slice(start, start + CHUNK_SIZE);
      webviewRef.current?.injectJavaScript(`window.kelChunk(${JSON.stringify(chunk)}); true;`);
      chunks += 1;
    }
    webviewRef.current?.injectJavaScript("window.kelBookDone(); true;");
    console.log("[epub] sent", { chunks, length: base64.length });
  }, []);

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
      if (message.type === "debug") {
        console.log("[epub] page:", message.message);
        return;
      }
      if (message.type === "ready-for-book") {
        console.log("[epub] page asked for the book");
        sendBook();
        return;
      }
      if (message.type === "location") {
        console.log("[epub] location", message.page, message.total);
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
        setReady(true);
      } else if (message.type === "selection") {
        console.log("[epub] selection", (message.text ?? "").slice(0, 40));
        setSelection(message.text?.trim() ? message.text.trim() : null);
      } else if (message.type === "ready") {
        console.log("[epub] rendered");
        setReady(true);
      } else if (message.type === "error") {
        console.log("[epub] page error", message.message);
        setError(message.message ?? "Could not open this book.");
      }
    } catch {
      // A malformed message must not break reading.
    }
  }, [sendBook]);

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
        onContentProcessDidTerminate={() => console.log("[epub] process terminated")}
        onError={(event) => console.log("[epub] load error", event.nativeEvent.description)}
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

import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { appCacheRoot } from "../../storage/app-paths";
import { useAnnotationStore } from "../../stores/annotation-store";
import { useConnectionStore } from "../../stores/connection-store";
import { useContentStore } from "../../content/content-store";
import { useEditorStore } from "../../stores/editor-store";
import { useFilesStore } from "../../stores/files-store";
import { THEME } from "../../styles/theme";
import { bytesToBase64 } from "../../editor/resolve-doc-images";
import { registerPlugin } from "../registry";
import type { PreviewPlugin } from "../types";

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

// Typed as numbers: Metro turns the assets into ids.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_LIB = require("../../../assets/pdfjs.pdfjs") as number;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_WORKER = require("../../../assets/pdfworker.pdfjs") as number;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_VIEWER = require("../../../assets/pdfviewer.pdfjs") as number;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_VIEWER_CSS = require("../../../assets/pdfviewercss.pdfjs") as number;

const CHUNK = 32768;

const PAGE = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <link rel="stylesheet" href="./pdf_viewer.css" />
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #17171a; }
    #viewer { position: absolute; inset: 0; overflow-y: auto; }
    .pdfViewer .page { margin: 8px auto; border: 0; }
  </style>
  <script src="./pdf.js"></script>
  <script src="./pdf_viewer.js"></script>
</head>
<body>
  <div id="viewer" class="pdfViewer"></div>
  <script>
    (function () {
      function post(payload) { window.ReactNativeWebView.postMessage(JSON.stringify(payload)); }
      var chunks = [];
      var pageCount = 0;
      var viewer = null;
      var bus = new pdfjsViewer.EventBus();
      pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.js";

      window.kelChunk = function (base64) { chunks.push(base64); };

      window.kelOpen = function () {
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise
            .then(function (doc) {
              pageCount = doc.numPages;
              viewer = new pdfjsViewer.PDFViewer({
                container: document.getElementById("viewer"),
                eventBus: bus,
              });
              viewer.setDocument(doc);
              bus.on("pagesinit", function () {
                viewer.currentScaleValue = "page-width";
                post({ type: "ready", pages: pageCount });
              });
              bus.on("pagechanging", function (event) {
                post({ type: "location", page: event.pageNumber, total: pageCount });
              });
            })
            .catch(function (error) {
              post({ type: "error", message: String(error && error.message ? error.message : error) });
            });
        } catch (error) {
          post({ type: "error", message: String(error && error.message ? error.message : error) });
        }
      };

      window.kelTurn = function (delta) {
        if (!viewer) return;
        if (delta > 0) viewer.nextPage();
        else viewer.previousPage();
      };

      // PDF.js paints its text layer into the page DOM, so the selection is
      // readable here — unlike the native viewer, which keeps it to itself.
      var last = "";
      setInterval(function () {
        try {
          var selection = window.getSelection();
          var text = selection ? String(selection).trim() : "";
          if (text && text !== last) {
            last = text;
            post({ type: "selection", text: text.slice(0, 600) });
          } else if (!text) {
            last = "";
          }
        } catch (error) {}
      }, 400);

      post({ type: "boot" });
    })();
  </script>
</body>
</html>`;

function cacheKey(path: string, size: number): string {
  return `${path.replace(/[^a-zA-Z0-9._-]/g, "_")}-${size}`;
}

async function assetText(moduleId: number): Promise<string> {
  const asset = Asset.fromModule(moduleId);
  if (!asset.localUri) await asset.downloadAsync();
  if (!asset.localUri) throw new Error("The PDF library is unavailable.");
  return readAsStringAsync(asset.localUri);
}

function PdfRenderer() {
  const path = useContentStore((state) => state.active.path);
  const webviewRef = useRef<WebView>(null);
  const sentRef = useRef(false);
  const bookRef = useRef<string | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);

  const polishAnnotation = useAnnotationStore((state) => state.polishAnnotation);
  const sendComment = useAnnotationStore((state) => state.sendComment);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    bookRef.current = null;
    sentRef.current = false;
    setUri(null);
    setError(null);

    void (async () => {
      const client = useConnectionStore.getState().client;
      const cwd = useFilesStore.getState().cwd;
      if (!client || !cwd) return;
      const file = await client.readFile(cwd, path);
      const base64 = await bytesToBase64(file.bytes);
      if (cancelled) return;
      bookRef.current = base64.startsWith("data:") ? base64.slice(base64.indexOf(",") + 1) : base64;

      const directory = `${appCacheRoot()}/pdf/${cacheKey(path, file.size)}`;
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
      const [library, worker, viewerLib, viewerCss] = await Promise.all([
        assetText(PDFJS_LIB),
        assetText(PDFJS_WORKER),
        assetText(PDFJS_VIEWER),
        assetText(PDFJS_VIEWER_CSS),
      ]);
      await Promise.all([
        writeAsStringAsync(`${directory}/pdf.js`, library),
        writeAsStringAsync(`${directory}/pdf.worker.js`, worker),
        writeAsStringAsync(`${directory}/pdf_viewer.js`, viewerLib),
        writeAsStringAsync(`${directory}/pdf_viewer.css`, viewerCss),
        writeAsStringAsync(`${directory}/index.html`, PAGE),
      ]);
      if (!cancelled) setUri(`file://${directory}/index.html`);
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this PDF.");
    });

    return () => {
      cancelled = true;
    };
  }, [path]);

  const sendBook = useCallback(() => {
    const base64 = bookRef.current;
    if (!base64 || sentRef.current) return;
    sentRef.current = true;
    for (let start = 0; start < base64.length; start += CHUNK) {
      webviewRef.current?.injectJavaScript(
        `window.kelChunk(${JSON.stringify(base64.slice(start, start + CHUNK))}); true;`,
      );
    }
    webviewRef.current?.injectJavaScript("window.kelOpen(); true;");
  }, []);

  const clearSelection = useCallback(() => {
    setSelection(null);
    webviewRef.current?.injectJavaScript(
      "window.getSelection && window.getSelection().removeAllRanges(); true;",
    );
  }, []);

  useEffect(() => {
    setCommentBridge({
      selectionText: selection,
      onSend: async (comment: string, attachments) => {
        const text = selection;
        clearSelection();
        if (!text) {
          await sendComment(comment.trim(), null, attachments);
          return;
        }
        await polishAnnotation(
          {
            id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            from: 0,
            to: 0,
            highlightedText: text,
            blockIds: [],
            comment: comment.trim(),
            status: "pending",
          },
          attachments,
        );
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
        pages?: number;
        total?: number;
        text?: string;
        message?: string;
      };
      if (message.type === "boot") {
        sendBook();
        return;
      }
      if (message.type === "ready") {
        setTotal(message.pages ?? 1);
        return;
      }
      if (message.type === "location") {
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
        return;
      }
      if (message.type === "selection") {
        setSelection(message.text?.trim() ? message.text.trim() : null);
        return;
      }
      if (message.type === "error") {
        setError(message.message ?? "Could not open this PDF.");
      }
    } catch {
      // A malformed message must not break the viewer.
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
        javaScriptEnabled
        onMessage={onMessage}
      />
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

export const pdfPlugin: PreviewPlugin = {
  kind: "preview",
  id: "pdf",
  title: "PDF",
  scope: "file",
  capabilities: { editable: false },

  match: (file) => (extname(file.path) === ".pdf" ? 200 : false),

  open: async (context, target) => {
    const targetPath = typeof target.path === "string" ? target.path : null;
    if (!context.cwd || !targetPath) return false;
    return context.openDocument(targetPath);
  },

  Renderer: PdfRenderer,
};

registerPlugin(pdfPlugin);

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1, backgroundColor: THEME.colors.background },
  zone: { position: "absolute", top: 0, bottom: 0, width: "12%" },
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

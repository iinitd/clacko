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
import { usePreferencesStore } from "../../stores/preferences-store";
import { THEME } from "../../styles/theme";
import { bytesToBase64 } from "../../editor/resolve-doc-images";
import { DocumentToc } from "../../editor/DocumentToc";
import { shareFileWithToast } from "../../editor/share-file";
import { registerPlugin } from "../registry";
import type { PreviewPlugin } from "../types";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../../styles/use-appearance";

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
const PDFJS_VIEWER_CSS = require("../../../assets/pdfviewercss.pdfjs") as number;

const CHUNK = 32768;

const PAGE = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <style>__PDF_CSS__</style>
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #17171a; }
    #scroll { position: absolute; inset: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; }
    .sheet { position: relative; margin: 8px auto; background: #ffffff; }
    .sheet canvas { display: block; }
    #status { position: fixed; left: 8px; top: 8px; color: #ff6b6b; font: 12px -apple-system, sans-serif; z-index: 9; }
    /* The bundled sheet dims the layer, since it is only there to be selected. */
    .textLayer { opacity: 1; -webkit-user-select: text; user-select: text; }
  </style>
  <script>__PDF_LIB__</script>
  <script>__PDF_WORKER__</script>
</head>
<body>
  <div id="status"></div>
  <div id="scroll"><div id="pages"></div></div>
  <script>
    (function () {
      // "paged" shows one page and turns it on a tap; "scroll" stacks every page
      // and lets the reader move through them continuously.
      var MODE = __PDF_MODE__;
      function post(payload) { window.ReactNativeWebView.postMessage(JSON.stringify(payload)); }
      function status(text) { document.getElementById("status").textContent = text; }
      window.onerror = function (message) {
        status(String(message));
        post({ type: "diag", message: "onerror " + String(message) });
      };
      status("html ready");

      var chunks = [];
      var doc = null;
      var total = 0;
      var current = 0;
      var busy = false;
      var column = document.getElementById("scroll");
      var holder = document.getElementById("pages");
      // The worker script is already in this document, so pdf.js runs on the
      // main thread instead of asking the browser for a Worker. WKWebView
      // refuses to start one for file:// pages.
      pdfjsLib.GlobalWorkerOptions.workerSrc = "pdf.worker.js";

      function sheetWidth() { return column.clientWidth || 320; }

      // Paints one page into its own canvas and text layer. Both modes use it;
      // they differ only in which pages get painted and when.
      function paint(entry) {
        if (entry.painted || entry.painting) return;
        entry.painting = true;
        var ratio = entry.ratio;
        var canvas = entry.canvas;
        canvas.width = Math.floor(entry.viewport.width * ratio);
        canvas.height = Math.floor(entry.viewport.height * ratio);
        canvas.style.width = Math.floor(entry.viewport.width) + "px";
        canvas.style.height = Math.floor(entry.viewport.height) + "px";
        entry.layer.style.setProperty("--scale-factor", String(entry.scale));
        return entry.page
          .render({
            canvasContext: canvas.getContext("2d"),
            viewport: entry.viewport,
            transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0],
          })
          .promise.then(function () {
            return entry.page.getTextContent().then(function (textContent) {
              return pdfjsLib
                .renderTextLayer({
                  textContentSource: textContent,
                  textContent: textContent,
                  container: entry.layer,
                  viewport: entry.viewport,
                  textDivs: [],
                })
                .promise;
            });
          })
          .then(function () {
            entry.painted = true;
            entry.painting = false;
          })
          .catch(function (error) {
            entry.painting = false;
            post({ type: "diag", message: "page " + entry.number + " " + String(error) });
          });
      }

      function makeSheet(number, page) {
        var base = page.getViewport({ scale: 1 });
        var scale = sheetWidth() / base.width;
        var viewport = page.getViewport({ scale: scale });
        var div = document.createElement("div");
        div.className = "sheet";
        div.style.width = Math.floor(viewport.width) + "px";
        div.style.height = Math.floor(viewport.height) + "px";
        var canvas = document.createElement("canvas");
        canvas.style.display = "block";
        div.appendChild(canvas);
        var layer = document.createElement("div");
        layer.className = "textLayer";
        div.appendChild(layer);
        return {
          number: number,
          div: div,
          canvas: canvas,
          layer: layer,
          page: page,
          viewport: viewport,
          scale: scale,
          ratio: Math.min(window.devicePixelRatio || 1, 2),
          painted: false,
          painting: false,
        };
      }

      // ---------- continuous scrolling ----------

      var sheets = [];
      var pending = false;
      var jumping = false;
      var jumpTarget = null;
      var jumpDeadline = 0;

      function build() {
        var chain = Promise.resolve();
        sheets = [];
        holder.innerHTML = "";
        for (var n = 1; n <= total; n += 1) {
          (function (number) {
            chain = chain.then(function () {
              return doc.getPage(number).then(function (page) {
                var sheet = makeSheet(number, page);
                holder.appendChild(sheet.div);
                sheets.push(sheet);
              });
            });
          })(n);
        }
        return chain;
      }

      // Pages far from the viewport give their memory back; scrolling back
      // repaints them.
      function unload(sheet) {
        if (!sheet.painted) return;
        sheet.canvas.width = 0;
        sheet.canvas.height = 0;
        sheet.layer.innerHTML = "";
        sheet.painted = false;
      }

      // The page under the middle of the viewport, read from the scroll offset
      // rather than from the last reported page, so a tap that lands mid-scroll
      // still moves relative to what the reader is looking at.
      function nearestPage() {
        var centre = column.scrollTop + column.clientHeight / 2;
        var nearest = current || 1;
        var best = Infinity;
        for (var i = 0; i < sheets.length; i += 1) {
          var sheet = sheets[i];
          var mid = sheet.div.offsetTop + sheet.div.offsetHeight / 2;
          var distance = Math.abs(mid - centre);
          if (distance < best) {
            best = distance;
            nearest = sheet.number;
          }
        }
        return nearest;
      }

      function update() {
        if (!sheets.length) return;
        var top = column.scrollTop;
        var height = column.clientHeight;
        for (var i = 0; i < sheets.length; i += 1) {
          var sheet = sheets[i];
          var boxTop = sheet.div.offsetTop;
          var boxHeight = sheet.div.offsetHeight;
          if (boxTop + boxHeight >= top - height && boxTop <= top + height * 2) paint(sheet);
          else if (Math.abs(boxTop + boxHeight / 2 - (top + height / 2)) > (height + boxHeight) * 2) unload(sheet);
        }
        // A jump is in flight: report the destination, not the pages it passes.
        // It ends when the column reaches the target, or when the scroll takes
        // so long that the reader has clearly taken over.
        if (jumping) {
          var arrived = jumpTarget !== null && Math.abs(top - jumpTarget) <= 4;
          if (!arrived && Date.now() < jumpDeadline) return;
          jumping = false;
          jumpTarget = null;
        }
        var nearest = nearestPage();
        if (nearest !== current) {
          current = nearest;
          post({ type: "location", page: current, total: total });
        }
      }

      // A timer rather than requestAnimationFrame: the loop only needs to run a
      // few times a second, and a timer keeps working in a background WebView.
      function scheduleUpdate() {
        if (pending) return;
        pending = true;
        setTimeout(function () {
          pending = false;
          update();
        }, 80);
      }

      function startScroll() {
        column.addEventListener("scroll", scheduleUpdate, { passive: true });
        return build().then(function () {
          status("");
          current = 0;
          update();
        });
      }

      function turnScroll(delta) {
        if (!sheets.length) return;
        var next = Math.min(Math.max(nearestPage() + delta, 1), total);
        var sheet = sheets[next - 1];
        if (!sheet) return;
        jumping = true;
        current = next;
        jumpTarget = Math.max(0, sheet.div.offsetTop - 8);
        jumpDeadline = Date.now() + 1500;
        column.scrollTo({ top: jumpTarget, behavior: "smooth" });
        post({ type: "location", page: current, total: total });
        scheduleUpdate();
      }

      // ---------- paged ----------

      var pagedEntry = null;

      function startPaged() {
        status("");
        return showPaged(1);
      }

      function showPaged(number) {
        var target = Math.min(Math.max(number, 1), total);
        return doc.getPage(target).then(function (page) {
          holder.innerHTML = "";
          var entry = makeSheet(target, page);
          // A paged sheet is centred and fills the width, as before.
          holder.appendChild(entry.div);
          column.scrollTop = 0;
          pagedEntry = entry;
          return paint(entry).then(function () {
            current = target;
            post({ type: "location", page: current, total: total });
          });
        });
      }

      var pagedQueue = [];

      function turnPaged(delta) {
        // Taps that land while a page is still painting are kept, at most two,
        // so a quick double tap does not silently do nothing.
        if (busy) {
          if (pagedQueue.length < 2) pagedQueue.push(delta);
          return;
        }
        var next = current + delta;
        if (next < 1 || next > total) return;
        busy = true;
        showPaged(next)
          .catch(function (error) {
            post({ type: "error", message: String(error && error.message ? error.message : error) });
          })
          .then(function () {
            busy = false;
            var queued = pagedQueue.shift();
            if (queued !== undefined) turnPaged(queued);
          });
      }

      window.clackoPdfTurn = function (delta) {
        if (!doc) return;
        if (MODE === "paged") turnPaged(delta);
        else turnScroll(delta);
      };

      window.clackoPdfChunk = function (base64) { chunks.push(base64); };

      window.clackoPdfOpen = function () {
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          status("opening " + bytes.length + " bytes");
          setTimeout(function () {
            if (!current) status("still loading after 8s");
          }, 8000);
          pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise
            .then(function (document) {
              doc = document;
              total = doc.numPages;
              post({ type: "ready", pages: total });
              return MODE === "paged" ? startPaged() : startScroll();
            })
            .catch(function (error) {
              status("open failed");
              post({ type: "error", message: String(error && error.message ? error.message : error) });
            });
        } catch (error) {
          status("open threw");
          post({ type: "error", message: String(error && error.message ? error.message : error) });
        }
      };

      // Rotating the device changes the fit width, so the column is rebuilt at
      // the page the reader was on.
      var resizeTimer = null;
      var lastWidth = sheetWidth();
      window.addEventListener("resize", function () {
        if (Math.abs(sheetWidth() - lastWidth) < 8) return;
        lastWidth = sheetWidth();
        if (!doc) return;
        var anchor = current;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          if (MODE === "paged") {
            showPaged(anchor);
            return;
          }
          build().then(function () {
            current = 0;
            var sheet = sheets[Math.min(Math.max(anchor, 1), total) - 1];
            if (sheet) column.scrollTop = Math.max(0, sheet.div.offsetTop - 8);
            update();
          });
        }, 400);
      });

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

// appCacheRoot() already hands back a file:// URI, so prefixing twice would
// produce a URL the WebView cannot load at all.
function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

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
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const path = useContentStore((state) => state.active.path);
  const documentTitle = useEditorStore((state) => state.documentTitle);
  const cwd = useFilesStore((state) => state.cwd);
  const [tocOpen, setTocOpen] = useState(false);
  const webviewRef = useRef<WebView>(null);
  const sentRef = useRef(false);
  const bookRef = useRef<string | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);
  // How pages advance: turned by taps, or read as one continuous column.
  const readingMode = usePreferencesStore((state) => state.readingMode);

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

      const directory = `${appCacheRoot()}/pdf/${cacheKey(path, file.size)}-${readingMode}`;
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
      const [library, worker, viewerCss] = await Promise.all([
        assetText(PDFJS_LIB),
        assetText(PDFJS_WORKER),
        assetText(PDFJS_VIEWER_CSS),
      ]);
      // Splitting and joining keeps any "$&" inside the library intact.
      const html = PAGE.split("__PDF_CSS__")
        .join(viewerCss)
        .split("__PDF_LIB__")
        .join(library)
        .split("__PDF_WORKER__")
        .join(worker)
        .split("__PDF_MODE__")
        .join(JSON.stringify(readingMode));
      await writeAsStringAsync(`${directory}/index.html`, html);
      if (!cancelled) setUri(`${fileUri(directory)}/index.html`);
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this PDF.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, readingMode]);

  const sendBook = useCallback(() => {
    const base64 = bookRef.current;
    if (!base64 || sentRef.current) return;
    sentRef.current = true;
    for (let start = 0; start < base64.length; start += CHUNK) {
      webviewRef.current?.injectJavaScript(
        `window.clackoPdfChunk(${JSON.stringify(base64.slice(start, start + CHUNK))}); true;`,
      );
    }
    webviewRef.current?.injectJavaScript("window.clackoPdfOpen(); true;");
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
      console.log("[pdf] message", message.type, message.message ?? "", message.pages ?? message.total ?? "");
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

  const titleBar = documentTitle ? (
    <DocumentToc
      title={documentTitle}
      headings={[]}
      open={tocOpen}
      onToggle={() => setTocOpen((value) => !value)}
      onSelect={() => {}}
      onShare={() => shareFileWithToast(cwd, path ?? "")}
    />
  ) : null;

  if (error) {
    return (
      <View style={styles.container}>
        {titleBar}
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
        </View>
      </View>
    );
  }
  if (!uri) {
    return (
      <View style={styles.container}>
        {titleBar}
        <View style={styles.center}>
          <ActivityIndicator color={theme.colors.textMuted} />
        </View>
      </View>
    );
  }
  return (
    <View style={styles.container}>
      {titleBar}
      <View style={styles.body}>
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
          onScroll={(event) =>
            useEditorStore.getState().reportDocumentScroll(event.nativeEvent.contentOffset.y)
          }
          onError={(event) => {
            console.log("[pdf] webview error", JSON.stringify(event.nativeEvent));
            setError("The PDF page could not be loaded.");
          }}
          onHttpError={(event) => {
            console.log("[pdf] webview http error", JSON.stringify(event.nativeEvent));
          }}
          onLoadEnd={() => console.log("[pdf] webview loaded", uri)}
        />
        <Pressable
          style={[styles.zone, styles.zoneLeft]}
          onPress={() => webviewRef.current?.injectJavaScript("window.clackoPdfTurn(-1); true;")}
        />
        <Pressable
          style={[styles.zone, styles.zoneRight]}
          onPress={() => webviewRef.current?.injectJavaScript("window.clackoPdfTurn(1); true;")}
        />
        <View pointerEvents="none" style={styles.pagePill}>
          <Text style={styles.pageText}>
            {page} / {total}
          </Text>
        </View>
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

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: { flex: 1 },
  body: { flex: 1 },
  webview: {
    flex: 1,
    backgroundColor: theme.colors.background,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    overflow: "hidden",
  },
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
  pageText: { fontSize: 11, color: theme.colors.textMuted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { fontSize: 14, color: theme.colors.textMuted, textAlign: "center" },
});

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { appCacheRoot } from "../storage/app-paths";
import { useAnnotationStore } from "../stores/annotation-store";
import { useConnectionStore } from "../stores/connection-store";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { useResolvedAppearance } from "../styles/use-appearance";
import { THEME } from "../styles/theme";
import { DocumentToc } from "./DocumentToc";
import { bytesToBase64 } from "./resolve-doc-images";
import type { BackendAttachment } from "../backend";

/**
 * EPUB reading uses epub.js inside a WebView: it renders the book's own XHTML
 * and CSS in a continuous vertical scroll (chapters stack, the reader browses
 * by scrolling) and keeps a CFI location.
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
      // "paged" turns columns on a tap; "scroll" stacks chapters and scrolls.
      var MODE = __EPUB_MODE__;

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

      window.kelResume = null;

      window.kelStart = function (cfi) {
        window.kelResume = cfi || null;
      };

      window.kelGoTo = function (target) {
        if (!rendition) return;
        try {
          rendition.display(target);
        } catch (error) {
          post({ type: "error", message: "goto: " + (error && error.message ? error.message : error) });
        }
      };

      window.kelBookDone = function () {
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          // Hand epub.js the buffer directly: a blob URL cannot be fetched from a
          // file:// page (null origin), which left the book "opening" forever.
          start(bytes.buffer, window.kelResume);
        } catch (error) {
        }
      };

      // A page is one screen of the continuous renderer. The overlap keeps a
      // line from being sliced in half at the bottom edge: the last line of one
      // page is the first line of the next.
      var PAGE_OVERLAP = 24;

      var lastCfi = null;

      function pagedScroller() {
        // The continuous manager scrolls the stage container; ask the DOM
        // rather than the manager, whose scroller field is not exposed in every
        // epub.js build.
        var container = document.querySelector("#viewer .epub-container");
        if (container) return container;
        var manager = rendition && rendition.manager;
        return manager && manager.scroller ? manager.scroller : null;
      }

      function lockPagedScroll() {
        if (MODE !== "paged") return;
        var scroller = pagedScroller();
        if (!scroller) return;
        // Keep the scroller scrollable. Hiding the overflow made WebKit paint
        // the whole chapter on every programmatic jump, which is exactly the
        // stutter this mode was meant to remove.
        scroller.style.setProperty("overflow-y", "auto", "important");
        scroller.style.setProperty("-webkit-overflow-scrolling", "touch");
      }

      function postPagedLocation() {
        var scroller = pagedScroller();
        if (!scroller) return;
        var step = Math.max(120, scroller.clientHeight - PAGE_OVERLAP);
        var page = Math.floor(scroller.scrollTop / step) + 1;
        // The total covers what is loaded so far and grows as chapters arrive;
        // a book-wide count would need a layout pass of the whole spine.
        var total = Math.max(page, Math.ceil(scroller.scrollHeight / step));
        post({ type: "location", page: page, total: total, cfi: lastCfi });
      }

      function start(input, resumeCfi) {
        try {
          var book = ePub(input);
          // Both modes stack the chapters vertically. Column pagination put a
          // whole chapter side by side — a single chapter here is over a hundred
          // columns wide — and WebKit took far longer to paint a column than to
          // report the move, which made paging feel stuck. Paging now moves the
          // same scroll container one screen at a time.
          rendition = book.renderTo("viewer", {
            width: "100%",
            height: "100%",
            flow: "scrolled-doc",
            manager: "continuous",
            spread: "none",
          });

          (resumeCfi ? rendition.display(resumeCfi) : rendition.display()).then(function () {
            post({ type: "ready" });
            window.kelApplyTheme(pendingDark);
            lockPagedScroll();
          }).catch(function (error) {
            post({ type: "error", message: "display: " + (error && error.message ? error.message : String(error)) });
          });

          rendition.on("relocated", function (location) {
            var start = (location && location.start) || {};
            if (MODE === "paged") {
              lastCfi = start.cfi || lastCfi;
              postPagedLocation();
              return;
            }
            // A scrolling book has no page numbers: a section's own count
            // restarts as chapters load and unload, so report the section.
            var sections = book.spine && book.spine.spineItems ? book.spine.spineItems.length : 0;
            post({
              type: "location",
              page: (typeof start.index === "number" ? start.index : 0) + 1,
              total: sections || 1,
              cfi: start.cfi || null,
            });
          });

          book.loaded.navigation.then(function (navigation) {
            var items = [];
            function walk(entries, depth) {
              (entries || []).forEach(function (entry) {
                items.push({
                  label: entry.label || "",
                  href: entry.href || "",
                  level: depth,
                });
                walk(entry.subitems, depth + 1);
              });
            }
            walk(navigation.toc, 0);
            post({ type: "toc", items: items.slice(0, 400) });
          }).catch(function () {
            post({ type: "toc", items: [] });
          });

          // epub.js renders each spine item into its own iframe; the polling
          // loop below reads the selection from whichever one is current.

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

      // Taps that arrive while a page is still turning are queued instead of
      // dropped. On a long chapter a turn can take a moment, and dropping the
      // taps made the reader look frozen.
      var turnQueue = [];
      var turning = false;

      // In a continuous book there are no discrete columns, so a tap moves
      // roughly one screen. A dragged scroll is left to the browser.
      function scrollByScreen(delta) {
        var scroller = pagedScroller();
        if (!scroller) return false;
        var step = MODE === "paged"
          ? Math.max(120, scroller.clientHeight - PAGE_OVERLAP)
          : Math.max(120, (scroller.clientHeight || 0) * 0.9);
        var max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        var next;
        if (MODE === "paged") {
          // Land on whole pages so repeated taps never drift off the grid.
          next = (Math.round(scroller.scrollTop / step) + delta) * step;
        } else {
          next = scroller.scrollTop + delta * step;
        }
        scroller.scrollTop = Math.max(0, Math.min(max, next));
        // The continuous manager only reports section changes, so paging posts
        // its own position.
        if (MODE === "paged") {
          postPagedLocation();
          // At the end of what is rendered there is nothing to scroll into yet:
          // ask for the next section and finish the turn once it arrives, so a
          // tap never lands on an empty stretch.
          if (delta > 0 && next >= max - 1) {
            try {
              rendition.manager.update();
            } catch (error) {}
            setTimeout(function () {
              var grown = scroller.scrollHeight - scroller.clientHeight;
              if (grown > max + 4) scrollByScreen(delta);
            }, 220);
          }
        }
        return true;
      }

      function runTurn(delta) {
        turning = true;
        var startedAt = Date.now();
        var released = false;
        function release() {
          if (released) return;
          released = true;
          turning = false;
          var took = Date.now() - startedAt;
          if (took > 1200) post({ type: "diag", message: "turn took " + took + "ms" });
          var queued = turnQueue.shift();
          if (queued === undefined) return;
          setTimeout(function () { runTurn(queued); }, 0);
        }
        try {
          var moved = delta > 0 ? rendition.next() : rendition.prev();
          if (moved && moved.then) moved.then(release, release);
          else release();
        } catch (error) {
          release();
          post({ type: "error", message: "turn: " + (error && error.message ? error.message : error) });
        }
        // The promise can stay pending across a chapter boundary; this keeps the
        // guard from latching without dropping the queued taps.
        setTimeout(release, 1500);
      }

      window.kelTurn = function (delta) {
        if (scrollByScreen(delta)) return;
        if (MODE === "paged") {
          postPagedLocation();
          return;
        }
        if (!rendition || !rendition.manager) return;
        if (turning) {
          // At most two queued taps: a burst should advance a page or two, not
          // run for seconds after the reader stopped.
          if (turnQueue.length < 2) turnQueue.push(delta);
          return;
        }
        runTurn(delta);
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

const POSITIONS_KEY = "clacko.epub.positions";

async function readPosition(path: string): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(POSITIONS_KEY);
    if (!raw) return null;
    const positions = JSON.parse(raw) as Record<string, string>;
    return positions[path] ?? null;
  } catch {
    return null;
  }
}

async function writePosition(path: string, cfi: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(POSITIONS_KEY);
    const positions = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    positions[path] = cfi;
    // Keep the map from growing without bound as books come and go.
    const entries = Object.entries(positions).slice(-200);
    await AsyncStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Losing a bookmark is not worth interrupting reading.
  }
}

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
  const resumeRef = useRef<string | null>(null);
  const pathRef = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentRef = useRef(false);
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);
  // Development-only readout: proves which mode is live and how slow a turn was.
  const [lastTurnMs, setLastTurnMs] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const [toc, setToc] = useState<Array<{ label: string; href: string; level: number }>>([]);
  const tocOpen = useEditorStore((state) => state.tocOpen);
  const setTocOpen = useEditorStore((state) => state.setTocOpen);
  const title = useEditorStore((state) => state.documentTitle);

  // DocumentToc works on flat headings with an index; the book's navigation is
  // already flat after the page flattens it.
  const headings = useMemo(
    () =>
      toc.map((item, index) => ({
        index,
        text: item.label,
        level: item.level + 1,
      })),
    [toc],
  );

  const handleChapterSelect = useCallback(
    (index: number) => {
      setTocOpen(false);
      const item = toc[index];
      if (!item) return;
      webviewRef.current?.injectJavaScript(
        `window.kelGoTo(${JSON.stringify(item.href)}); true;`,
      );
    },
    [toc],
  );

  const readingMode = usePreferencesStore((state) => state.readingMode);
  // Set when a tap is injected, cleared when the page reports where it landed.
  const tapRef = useRef(0);
  const stallRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turn = useCallback((delta: number) => {
    tapRef.current = Date.now();
    console.log("[epub] tap", delta > 0 ? "next" : "prev");
    webviewRef.current?.injectJavaScript(`window.kelTurn(${delta}); true;`);
    if (stallRef.current) clearTimeout(stallRef.current);
    stallRef.current = setTimeout(() => {
      console.log("[epub] turn stalled: no location after 2s");
      setLastTurnMs(-1);
    }, 2000);
  }, []);
  const polishAnnotation = useAnnotationStore((state) => state.polishAnnotation);
  const sendComment = useAnnotationStore((state) => state.sendComment);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);

  useEffect(() => {
    pathRef.current = path ?? null;
  }, [path]);

  useEffect(() => {
    if (!path || !cwd || !client) return;
    let cancelled = false;
    bookRef.current = null;
    sentRef.current = false;
    setUri(null);
    setError(null);
    setReady(false);

    void (async () => {
      const file = await client.readFile(cwd, path);
      const raw = await bytesToBase64(file.bytes);
      const base64 = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
      if (cancelled) return;
      bookRef.current = base64;
      resumeRef.current = await readPosition(path);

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
      await writeAsStringAsync(
        `${directory}/index.html`,
        PAGE_HTML.split("__EPUB_MODE__").join(JSON.stringify(readingMode)),
      );

      if (!cancelled) setUri(fileUri(`${directory}/index.html`));
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this book.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, cwd, client, readingMode]);

  const sendBook = useCallback(() => {
    const base64 = bookRef.current;
    if (!base64 || sentRef.current) return;
    sentRef.current = true;
    webviewRef.current?.injectJavaScript(
      `window.kelStart(${JSON.stringify(resumeRef.current ?? "")}); true;`,
    );
    for (let start = 0; start < base64.length; start += CHUNK_SIZE) {
      const chunk = base64.slice(start, start + CHUNK_SIZE);
      webviewRef.current?.injectJavaScript(`window.kelChunk(${JSON.stringify(chunk)}); true;`);
    }
    webviewRef.current?.injectJavaScript("window.kelBookDone(); true;");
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
      onSend: async (comment: string, attachments?: BackendAttachment[]) => {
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
        total?: number;
        cfi?: string;
        items?: Array<{ label: string; href: string; level: number }>;
        text?: string;
        message?: string;
      };
      if (message.type === "ready-for-book") {
        sendBook();
        return;
      }
      if (message.type === "diag") {
        // Timing notes from the page, e.g. a page turn that took a while.
        console.log("[epub] diag", message.message ?? "");
        const took = /turn took (\d+)ms/.exec(message.message ?? "");
        if (took) setLastTurnMs(Number(took[1]));
        return;
      }
      if (message.type === "toc") {
        setToc(message.items ?? []);
        return;
      }
      if (message.type === "location") {
        const startedAt = tapRef.current;
        tapRef.current = 0;
        if (stallRef.current) {
          clearTimeout(stallRef.current);
          stallRef.current = null;
        }
        if (startedAt) setLastTurnMs(Date.now() - startedAt);
        console.log("[epub] location", message.page, message.total, startedAt ? `${Date.now() - startedAt}ms after tap` : "");
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
        setReady(true);
        if (pathRef.current && message.cfi) {
          const cfi = message.cfi;
          const key = pathRef.current;
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => void writePosition(key, cfi), 800);
        }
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
      {tocOpen ? (
        <Pressable style={styles.tocOverlay} onPress={() => setTocOpen(false)}>
          <View style={styles.tocScrim} />
        </Pressable>
      ) : null}
      <DocumentToc
        title={title ?? ""}
        headings={headings}
        open={tocOpen}
        onToggle={() => setTocOpen(!tocOpen)}
        onSelect={handleChapterSelect}
        onOpenFiles={() => useEditorStore.getState().openFilesSheet()}
      />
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
      {/* Swipes belong to the book's own scrolling, so tapping moves a screen. */}
      <Pressable
        style={[styles.zone, styles.zoneLeft]}
        onPress={() => turn(-1)}
      />
      <Pressable
        style={[styles.zone, styles.zoneRight]}
        onPress={() => turn(1)}
      />
      <View pointerEvents="none" style={styles.pagePill}>
        <Text style={styles.pageText}>
          {page} / {total}
        </Text>
        {__DEV__ ? (
          <Text style={styles.pageText}>
            {readingMode}
            {lastTurnMs === null ? "" : lastTurnMs < 0 ? " · stalled" : ` · ${lastTurnMs}ms`}
          </Text>
        ) : null}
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
  tocOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 19,
  },
  tocScrim: {
    flex: 1,
    backgroundColor: THEME.colors.overlaySoft,
  },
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

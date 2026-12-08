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
import { useTheme, useThemedStyles, ThemeDefinition } from "../styles/use-appearance";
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
  <script>
    // Kept apart from the reader: if the reader script fails to parse, this
    // listener still reports why instead of leaving an empty page.
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
      window.addEventListener("error", function (event) {
        post({ type: "error", message: "script: " + (event && event.message ? event.message : "unknown") });
      });
      window.addEventListener("unhandledrejection", function (event) {
        var reason = event && event.reason;
        post({ type: "error", message: "rejected: " + (reason && reason.message ? reason.message : String(reason)) });
      });
    })();
  </script>
  <script src="./jszip.js"></script>
  <script src="./reader.js"></script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }

      var rendition = null;
      // The reader's own colours; the host injects the current theme after
      // load. Keeping a resolved pair here (rather than a dark flag) lets a
      // third theme reach the book without touching this script's logic.
      var pendingTheme = null;
      var chunks = [];
      // "paged" turns columns on a tap; "scroll" stacks chapters and scrolls.
      var MODE = __EPUB_MODE__;
      // Typography overrides, baked in so the first page already has them.
      var TYPOGRAPHY = __EPUB_TYPOGRAPHY__;

      // Books carry their own leading, justification and size. A reader should
      // stay invisible, but not at the cost of a wall of double-spaced
      // justified Chinese text; these rules win with !important.
      function typographyCss(settings) {
        var size = Number(settings && settings.fontSize) || 17;
        var leading = Number(settings && settings.lineHeight) || 1.65;
        var align = settings && settings.align === "justify" ? "justify" : "left";
        return [
          "html, body { font-size: " + size + "px !important; }",
          "body { text-align: " + align + " !important; }",
          "body, body div, body p, body li, body dd, body blockquote { line-height: " + leading + " !important; }",
          "body p { margin: 0.55em 0 !important; text-indent: 2em !important; }",
          "body h1, body h2, body h3, body h4, body h5, body h6 { line-height: 1.3 !important; text-indent: 0 !important; }",
          "body img, body svg, body video { max-width: 100% !important; height: auto !important; }",
        ].join("\\n");
      }

      function injectTypography(contents) {
        try {
          var doc = contents && contents.document;
          if (!doc || !doc.head) return;
          var style = doc.getElementById("clacko-typography");
          if (!style) {
            style = doc.createElement("style");
            style.id = "clacko-typography";
            doc.head.appendChild(style);
          }
          style.textContent = typographyCss(TYPOGRAPHY);
        } catch (error) {
          // A view can be torn down mid-injection.
        }
      }

      // The page margin shrinks the host element itself. epub.js measures that
      // element's box, so an inset keeps the columns in step with the text;
      // padding would be counted as part of the box and overflow it.
      function applyViewerMargin() {
        var viewer = document.getElementById("viewer");
        if (!viewer) return;
        var margin = Math.max(0, Number(TYPOGRAPHY && TYPOGRAPHY.margin) || 0);
        viewer.style.left = margin + "px";
        viewer.style.right = margin + "px";
      }

      function viewerSize() {
        var viewer = document.getElementById("viewer");
        if (!viewer) return null;
        var rect = viewer.getBoundingClientRect();
        return { width: Math.max(80, rect.width), height: Math.max(80, rect.height) };
      }

      function applyTypography() {
        if (!rendition) return;
        try {
          var list = rendition.getContents();
          var views = Array.isArray(list) ? list : list ? [list] : [];
          views.forEach(injectTypography);
        } catch (error) {
          // Same as above: the contents list is transient.
        }
      }

      window.kelApplyTypography = function (settings) {
        var next = settings || TYPOGRAPHY;
        if (JSON.stringify(next) === JSON.stringify(TYPOGRAPHY)) {
          TYPOGRAPHY = next;
          applyTypography();
          return;
        }
        TYPOGRAPHY = next;
        applyTypography();
        applyViewerMargin();
        // A new size, leading or margin changes the page count; re-display at
        // the same spot so the columns and the page number agree again.
        if (!rendition) return;
        try {
          var location = rendition.currentLocation();
          var cfi = location && location.start && location.start.cfi;
          var size = viewerSize();
          if (size && rendition.resize) rendition.resize(size.width, size.height);
          if (cfi) rendition.display(cfi);
        } catch (error) {
          // Keep the current page if the location is not ready yet.
        }
      };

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

      // In paged mode epub.js only renders the visible column unless it is told
      // to look ahead. One page of margin means the neighbouring column is
      // ready, so a tap paints immediately instead of waiting for a layout.
      function warmNeighbours() {
        if (MODE !== "paged" || !rendition || !rendition.manager) return;
        try {
          var width = (rendition.layout && rendition.layout.width) || 0;
          if (!width) return;
          // Two columns of lookahead: one covers the next tap, the second
          // covers the tap after that on a slow chapter.
          var offset = width * 2;
          if (rendition.manager.settings.offset === offset) return;
          rendition.manager.settings.offset = offset;
          rendition.manager.update();
        } catch (error) {
          // Prefetching is an optimisation; the reader works without it.
        }
      }

      function start(input, resumeCfi) {
        try {
          var book = ePub(input);
          applyViewerMargin();
          rendition = book.renderTo("viewer", MODE === "paged"
            ? { width: "100%", height: "100%", flow: "paginated", spread: "none" }
            : {
                width: "100%",
                height: "100%",
                flow: "scrolled-doc",
                manager: "continuous",
                spread: "none",
              });

          try {
            rendition.hooks.content.register(function (contents) {
              injectTypography(contents);
            });
          } catch (error) {
            // The ready-time pass still styles the first chapter.
          }

          (resumeCfi ? rendition.display(resumeCfi) : rendition.display()).then(function () {
            post({ type: "ready" });
            if (pendingTheme) window.kelApplyTheme(pendingTheme);
            warmNeighbours();
          }).catch(function (error) {
            post({ type: "error", message: "display: " + (error && error.message ? error.message : String(error)) });
          });

          rendition.on("relocated", function (location) {
            var start = (location && location.start) || {};
            if (MODE === "paged") {
              warmNeighbours();
              var displayed = start.displayed || {};
              post({
                type: "location",
                page: displayed.page || 1,
                total: displayed.total || 1,
                cfi: start.cfi || null,
              });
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

      window.kelApplyTheme = function (colors) {
        pendingTheme = colors;
        document.body.style.background = colors.background;
        if (!rendition || !rendition.manager) return;
        try {
          rendition.themes.override("color", colors.text, true);
          rendition.themes.override("background", colors.background, true);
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
        var manager = rendition && rendition.manager;
        if (!manager) return false;
        var scroller = manager.scroller;
        if (manager.settings && manager.settings.fullsize) {
          window.scrollBy(0, delta * Math.max(120, window.innerHeight * 0.9));
          return true;
        }
        if (!scroller || typeof scroller.scrollTop !== "number") return false;
        var step = Math.max(120, (scroller.clientHeight || 0) * 0.9);
        scroller.scrollTop += delta * step;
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
        if (MODE !== "paged" && scrollByScreen(delta)) return;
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
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const path = useContentStore((state) => state.active.path);
  const cwd = useFilesStore((state) => state.cwd);
  const client = useConnectionStore((state) => state.client);
  const readingTheme = useTheme().palette.epub;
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
  const typography = usePreferencesStore((state) => state.epubTypography);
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
        PAGE_HTML
          .split("__EPUB_MODE__").join(JSON.stringify(readingMode))
          // Only numbers and a fixed alignment word here, but escape anyway so
          // the value can never close the inline script.
          .split("__EPUB_TYPOGRAPHY__").join(
            JSON.stringify(typography).replace(/</g, "\\u003c"),
          ),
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
    webviewRef.current?.injectJavaScript(
      `window.kelApplyTheme(${JSON.stringify(readingTheme)}); true;`,
    );
  }, [readingTheme, ready]);

  // Changing the size, leading, alignment or margins re-injects the override
  // and lets the reader re-paginate at the current position.
  useEffect(() => {
    if (!ready) return;
    webviewRef.current?.injectJavaScript(
      `window.kelApplyTypography(${JSON.stringify(typography)}); true;`,
    );
  }, [ready, typography]);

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
        <ActivityIndicator color={theme.colors.textMuted} />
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
      </View>

    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1, backgroundColor: theme.colors.background },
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
    backgroundColor: theme.colors.overlaySoft,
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
  pageText: { fontSize: 11, color: theme.colors.textMuted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { fontSize: 14, color: theme.colors.textMuted, textAlign: "center" },
});

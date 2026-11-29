import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ColorValue } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { appCacheRoot } from "../storage/app-paths";
import { useConnectionStore } from "../stores/connection-store";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { useResolvedAppearance } from "../styles/use-appearance";
import { THEME } from "../styles/theme";
import { bytesToBase64 } from "./resolve-doc-images";

/**
 * EPUB reading uses epub.js inside the WebView: it renders the book's own XHTML
 * and styles, paginates per spine item (so a chapter is the unit of layout, not
 * the whole book) and keeps a CFI location. The library is shipped as an asset
 * and inlined, so a book opens without a network.
 */

// Typed as a number: Metro turns the asset into an id.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const READER_LIBRARY = require("../../assets/reader.epubjs") as number;

const READER_HTML = (library: string, bookBase64: string, dark: boolean) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: ${dark ? "#17171a" : "#fafafa"}; }
    #viewer { position: absolute; inset: 0; }
  </style>
</head>
<body>
  <div id="viewer"></div>
  <script>${library.replace(/<\/script/gi, "<\\/script")}</script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }

      function base64ToArrayBuffer(base64) {
        var binary = atob(base64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
      }

      var rendition;
      try {
        var book = ePub(base64ToArrayBuffer("${bookBase64}"));
        rendition = book.renderTo("viewer", {
          width: "100%",
          height: "100%",
          flow: "paginated",
          spread: "none",
        });

        rendition.themes.override("color", ${JSON.stringify(dark ? "#e4e4e7" : "#18181b")}, true);
        rendition.themes.override("background", ${JSON.stringify(dark ? "#17171a" : "#fafafa")}, true);

        rendition.display();
        post({ type: "ready" });

        rendition.on("relocated", function (location) {
          var displayed = (location && location.start && location.start.displayed) || {};
          post({
            type: "location",
            page: displayed.page || 1,
            total: displayed.total || 1,
            cfi: (location.start && location.start.cfi) || null,
          });
        });

        rendition.on("rendered", function (section, view) {
          var contents = view && view.contents;
          if (!contents) return;
          contents.window.document.addEventListener("selectionchange", function () {
            var text = contents.window.getSelection();
            var selected = text ? String(text).trim() : "";
            if (selected) post({ type: "selection", text: selected.slice(0, 400) });
          });
        });

        window.kelReaderNext = function () { rendition.next(); };
        window.kelReaderPrev = function () { rendition.prev(); };
      } catch (error) {
        post({ type: "error", message: String(error && error.message ? error.message : error) });
      }
    })();
  </script>
</body>
</html>`;

function cacheKey(path: string, size: number): string {
  return `${path.replace(/[^a-zA-Z0-9._-]/g, "_")}-${size}.epub`;
}

export function EpubReader() {
  const path = useContentStore((state) => state.active.path);
  const appearance = useResolvedAppearance();
  const dark = appearance === "dark";
  const webviewRef = useRef<WebView>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setHtml(null);
    setError(null);

    void (async () => {
      const client = useConnectionStore.getState().client;
      const cwd = useFilesStore.getState().cwd;
      if (!client || !cwd) throw new Error("Open a workspace first.");

      const asset = Asset.fromModule(READER_LIBRARY);
      if (!asset.localUri) await asset.downloadAsync();
      if (!asset.localUri) throw new Error("The reader library is unavailable.");
      const library = await readAsStringAsync(asset.localUri);

      const file = await client.readFile(cwd, path);
      const base64 = await bytesToBase64(file.bytes);

      // Keep a copy on disk so a book is only read from the backend once.
      const directory = `${appCacheRoot()}/epub`;
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
      await writeAsStringAsync(`${directory}/${cacheKey(path, file.size)}`, base64, {
        encoding: "base64",
      }).catch(() => {});

      if (!cancelled) setHtml(READER_HTML(library, base64, dark));
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this book.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, dark]);

  const send = useCallback((script: string) => {
    webviewRef.current?.injectJavaScript(`${script}; true;`);
  }, []);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const message = JSON.parse(event.nativeEvent.data) as {
        type?: string;
        page?: number;
        total?: number;
        message?: string;
      };
      if (message.type === "location") {
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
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
  if (!html) {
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
        source={{ html }}
        originWhitelist={["*"]}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowUniversalAccessFromFileURLs
        onMessage={onMessage}
        javaScriptEnabled
      />
      {/* The host's horizontal pager owns swipes, so pages turn on a tap. */}
      <Pressable style={[styles.zone, styles.zoneLeft]} onPress={() => send("window.kelReaderPrev()")} />
      <Pressable style={[styles.zone, styles.zoneRight]} onPress={() => send("window.kelReaderNext()")} />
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
  webview: { flex: 1, backgroundColor: THEME.colors.background as ColorValue },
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

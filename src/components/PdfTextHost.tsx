import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { appCacheRoot } from "../storage/app-paths";
import {
  finishPdfTextJob,
  subscribePdfTextWork,
  takePdfTextJob,
  type PdfTextJob,
} from "../backend/local/pdf-text";

// Typed as numbers: Metro turns the assets into ids.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_LIB = require("../../assets/pdfjs.pdfjs") as number;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFJS_WORKER = require("../../assets/pdfworker.pdfjs") as number;

const CHUNK = 32768;

const PAGE = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body>
  <script>__PDF_LIB__</script>
  <script>__PDF_WORKER__</script>
  <script>
    (function () {
      function post(payload) { window.ReactNativeWebView.postMessage(JSON.stringify(payload)); }
      pdfjsLib.GlobalWorkerOptions.workerSrc = "pdf.worker.js";
      var chunks = [];

      // A PDF hands over words, not sentences: they arrive with their own
      // spacing and line breaks. Add a space only where two pieces would
      // otherwise touch, then collapse the padding to single spaces.
      function textOf(content) {
        var out = "";
        var items = content.items || [];
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          var piece = item.str || "";
          if (piece) {
            if (out && !/\\s$/.test(out) && !/^\\s/.test(piece)) out += " ";
            out += piece;
          }
          if (item.hasEOL) out += "\\n";
        }
        return out.replace(/[ \\t]+\\n/g, "\\n").replace(/[ \\t]{2,}/g, " ").trim();
      }

      window.clackoPdfChunk = function (base64) { chunks.push(base64); };

      window.clackoPdfExtract = function () {
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise
            .then(function (doc) {
              var pages = [];
              var chain = Promise.resolve();
              for (var n = 1; n <= doc.numPages; n += 1) {
                (function (number) {
                  chain = chain.then(function () {
                    return doc.getPage(number).then(function (page) {
                      return page.getTextContent().then(function (content) {
                        pages[number - 1] = textOf(content);
                      });
                    });
                  });
                })(n);
              }
              return chain.then(function () {
                post({ type: "text", text: pages.join("\\n\\n") });
              });
            })
            .catch(function (error) {
              post({ type: "error", message: String(error && error.message ? error.message : error) });
            });
        } catch (error) {
          post({ type: "error", message: String(error && error.message ? error.message : error) });
        }
      };

      post({ type: "boot" });
    })();
  </script>
</body>
</html>`;

function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

async function assetText(moduleId: number): Promise<string> {
  const asset = Asset.fromModule(moduleId);
  if (!asset.localUri) await asset.downloadAsync();
  if (!asset.localUri) throw new Error("The PDF library is unavailable.");
  return readAsStringAsync(asset.localUri);
}

let pageUri: Promise<string> | null = null;

/** Writes the extraction page once, then reuses it. */
function preparePage(): Promise<string> {
  if (pageUri) return pageUri;
  pageUri = (async () => {
    const directory = `${appCacheRoot()}/pdf-text`;
    await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
    const [library, worker] = await Promise.all([assetText(PDFJS_LIB), assetText(PDFJS_WORKER)]);
    const html = PAGE.split("__PDF_LIB__").join(library).split("__PDF_WORKER__").join(worker);
    const path = `${directory}/index.html`;
    await writeAsStringAsync(path, html);
    return `${fileUri(directory)}/index.html`;
  })().catch((error) => {
    pageUri = null;
    throw error;
  });
  return pageUri;
}

/**
 * Renders an offscreen WebView only while a PDF needs text extracted, so the
 * reader's own viewer can stay closed. Mounted by the session screen.
 */
export function PdfTextHost() {
  const [job, setJob] = useState<PdfTextJob | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const webviewRef = useRef<WebView>(null);
  const sentRef = useRef<string | null>(null);

  useEffect(() => {
    const sync = () => setJob(takePdfTextJob());
    sync();
    return subscribePdfTextWork(sync);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void preparePage()
      .then((value) => {
        if (!cancelled) setUri(value);
      })
      .catch((error: unknown) => {
        finishPdfTextJob(null, error instanceof Error ? error.message : "Could not read this PDF.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sendJob = useCallback((current: PdfTextJob) => {
    if (sentRef.current === current.id) return;
    sentRef.current = current.id;
    for (let start = 0; start < current.base64.length; start += CHUNK) {
      webviewRef.current?.injectJavaScript(
        `window.clackoPdfChunk(${JSON.stringify(current.base64.slice(start, start + CHUNK))}); true;`,
      );
    }
    webviewRef.current?.injectJavaScript("window.clackoPdfExtract(); true;");
  }, []);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const message = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          text?: string;
          message?: string;
        };
        if (message.type === "boot") {
          if (job) sendJob(job);
          return;
        }
        if (message.type === "text") {
          finishPdfTextJob(message.text ?? "");
          return;
        }
        if (message.type === "error") {
          finishPdfTextJob(null, message.message);
        }
      } catch {
        // A malformed message must not wedge the queue.
      }
    },
    [job, sendJob],
  );

  if (!job || !uri) return null;

  return (
    <WebView
      ref={webviewRef}
      style={styles.hidden}
      source={{ uri }}
      originWhitelist={["*"]}
      allowFileAccess
      allowFileAccessFromFileURLs
      allowUniversalAccessFromFileURLs
      javaScriptEnabled
      pointerEvents="none"
      onMessage={onMessage}
    />
  );
}

const styles = StyleSheet.create({
  // Zero opacity still runs scripts; a zero-size view can be skipped by the OS.
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0, top: 0, left: 0 },
});

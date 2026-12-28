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
  cancelAllPlantUmlJobs,
  cancelPlantUmlJob,
  finishPlantUmlJob,
  subscribePlantUmlWork,
  takePlantUmlJob,
  type PlantUmlJob,
} from "./plantuml-native-render";

// The engine and its Graphviz runtime ship as assets and run in the WebView,
// which has WebAssembly on iOS. plantuml-core.plantuml is @plantuml/core's
// plantuml.js wrapped as a classic script exposing globalThis.__clackoPlantUml.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PLANTUML_CORE = require("../../assets/plantuml-core.plantuml") as number;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PLANTUML_VIZ = require("../../assets/plantuml-viz.plantuml") as number;

const PAGE = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body>
  <script src="./viz-global.js"></script>
  <script src="./plantuml.js"></script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
      function messageOf(error) {
        return error && error.message !== undefined ? String(error.message) : String(error);
      }
      window.clackoPlantUmlRender = function (id, source, dark) {
        try {
          var core = globalThis.__clackoPlantUml;
          if (!core || typeof core.renderToString !== "function") {
            post({ type: "error", id: id, message: "PlantUML engine is unavailable." });
            return;
          }
          core.renderToString(
            String(source || "").split(/\\r?\\n/),
            function (svg) {
              post({ type: "result", id: id, svg: String(svg || "") });
            },
            function (error) {
              post({ type: "error", id: id, message: messageOf(error) });
            },
            { dark: dark === true }
          );
        } catch (error) {
          post({ type: "error", id: id, message: messageOf(error) });
        }
      };
      post({ type: "boot" });
    })();
  </script>
</body>
</html>`;

const PAGE_VERSION = 1;

function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

async function assetText(moduleId: number): Promise<string> {
  const asset = Asset.fromModule(moduleId);
  if (!asset.localUri) await asset.downloadAsync();
  if (!asset.localUri) throw new Error("The PlantUML engine is unavailable.");
  return readAsStringAsync(asset.localUri);
}

let pageUri: Promise<string> | null = null;

/** Writes the renderer page once per session, then reuses it. */
function preparePage(): Promise<string> {
  if (pageUri) return pageUri;
  pageUri = (async () => {
    const directory = `${appCacheRoot()}/plantuml/v${PAGE_VERSION}`;
    await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});
    const [viz, core] = await Promise.all([assetText(PLANTUML_VIZ), assetText(PLANTUML_CORE)]);
    await writeAsStringAsync(`${directory}/viz-global.js`, viz);
    await writeAsStringAsync(`${directory}/plantuml.js`, core);
    await writeAsStringAsync(`${directory}/index.html`, PAGE);
    return `${fileUri(directory)}/index.html`;
  })().catch((error) => {
    pageUri = null;
    throw error;
  });
  return pageUri;
}

/**
 * Offscreen WebView that renders PlantUML drafts inside a document preview and
 * stays mounted while that document is on screen. Mounted by
 * SharedHtmlRendererNative only when the document contains PlantUML blocks.
 */
export function PlantUmlRenderHost() {
  const [uri, setUri] = useState<string | null>(null);
  const webviewRef = useRef<WebView>(null);
  const readyRef = useRef(false);
  const jobRef = useRef<PlantUmlJob | null>(null);
  const sentRef = useRef<string | null>(null);

  const sendJob = useCallback((current: PlantUmlJob) => {
    if (sentRef.current === current.id) return;
    const webview = webviewRef.current;
    if (!webview) return;
    sentRef.current = current.id;
    webview.injectJavaScript(
      `window.clackoPlantUmlRender(${JSON.stringify(current.id)}, ${JSON.stringify(current.source)}, ${current.dark ? "true" : "false"}); true;`,
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    void preparePage()
      .then((value) => {
        if (!cancelled) setUri(value);
      })
      .catch((error: unknown) => {
        cancelAllPlantUmlJobs(
          error instanceof Error ? error.message : "Could not load the PlantUML engine.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const sync = () => {
      const next = takePlantUmlJob();
      jobRef.current = next;
      if (next && readyRef.current) sendJob(next);
    };
    sync();
    return subscribePlantUmlWork(sync);
  }, [sendJob]);

  useEffect(() => {
    return () => {
      const current = jobRef.current;
      if (current) cancelPlantUmlJob(current.id, "PlantUML preview was closed.");
    };
  }, []);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const message = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          id?: string;
          svg?: string;
          message?: string;
        };
        if (message.type === "boot") {
          readyRef.current = true;
          const current = jobRef.current;
          if (current) sendJob(current);
          return;
        }
        if (message.type === "result" && typeof message.id === "string") {
          finishPlantUmlJob(message.id, message.svg ?? "");
          return;
        }
        if (message.type === "error" && typeof message.id === "string") {
          finishPlantUmlJob(message.id, null, message.message);
        }
      } catch {
        // A malformed message must not wedge the queue.
      }
    },
    [sendJob],
  );

  if (!uri) return null;

  return (
    <WebView
      ref={webviewRef}
      style={styles.hidden}
      // react-native-webview wraps the native view in its own container View
      // (default flex: 1); hiding only `style` still lets that wrapper take a
      // flex slot and push the document header down.
      containerStyle={styles.hidden}
      source={{ uri }}
      originWhitelist={["*"]}
      allowFileAccess
      allowFileAccessFromFileURLs
      allowUniversalAccessFromFileURLs
      allowingReadAccessToURL={uri.slice(0, uri.lastIndexOf("/"))}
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

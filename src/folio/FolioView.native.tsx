import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, StyleSheet } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { BackendAttachment } from "../backend";
import { buildWebPreviewHtml } from "../web-preview/html";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useSessionStore } from "../stores/session-store";
import { handleFolioItemsMessage, injectFolioBridge, type FolioItemsRequest } from "./folio-bridge";
import { buildFolioSelectionMessage } from "./folio-guide";
import { useFolioStore } from "./folio-store";
import type { FolioViewProps } from "./FolioView";

// Headerless renderer for a Folio page. The surrounding home bar and card
// belong to the host, so the page itself only owns its HTML box.
export function FolioView({ folioId, snapshot }: FolioViewProps) {
  const webViewRef = useRef<WebView>(null);
  const html = useMemo(() => injectFolioBridge(buildWebPreviewHtml(snapshot)), [snapshot]);
  const [selectionText, setSelectionText] = useState<string | null>(null);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);
  const deliver = useCallback((payload: unknown) => {
    const json = JSON.stringify(payload).replace(/</g, "\\u003c");
    webViewRef.current?.injectJavaScript(
      `window.__clackoFolioMessage&&window.__clackoFolioMessage(${json});true;`,
    );
  }, []);
  const clearSelection = useCallback(() => {
    setSelectionText(null);
    webViewRef.current?.injectJavaScript(
      "window.__clackoPreviewClearSelection&&window.__clackoPreviewClearSelection();true;",
    );
  }, []);
  const sendSelection = useCallback(
    async (comment: string, attachments?: BackendAttachment[]) => {
      const selected = selectionText?.trim();
      if (!selected) return;
      const title = useFolioStore.getState().title;
      await useSessionStore
        .getState()
        .sendMessage(buildFolioSelectionMessage(folioId, title, selected, comment), attachments);
      clearSelection();
    },
    [clearSelection, folioId, selectionText],
  );
  const onMessage = useCallback((event: WebViewMessageEvent) => {
    let message: (Omit<Partial<FolioItemsRequest>, "type"> & { type?: unknown; text?: unknown }) | null;
    try {
      message = JSON.parse(event.nativeEvent.data) as typeof message;
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.type === "selection") {
      const text = typeof message.text === "string" ? message.text : null;
      setSelectionText(text && text.trim() ? text : null);
      return;
    }
    if (message.type !== "folio-items") return;
    const client = useConnectionStore.getState().client;
    const cwd = useFolioStore.getState().cwd;
    void handleFolioItemsMessage(client, cwd, folioId, message as FolioItemsRequest).then(deliver);
  }, [deliver, folioId]);

  useEffect(() => {
    setSelectionText(null);
  }, [snapshot.fingerprint]);

  useEffect(() => {
    setCommentBridge({
      selectionText,
      onSend: sendSelection,
      onClearSelection: selectionText ? clearSelection : undefined,
    });
    return () => setCommentBridge(null);
  }, [clearSelection, selectionText, sendSelection, setCommentBridge]);

  return (
    <WebView
      ref={webViewRef}
      key={snapshot.fingerprint}
      source={{ html }}
      originWhitelist={["*"]}
      javaScriptEnabled
      domStorageEnabled
      onMessage={onMessage}
      onShouldStartLoadWithRequest={(request) => {
        if (request.url === "about:blank" || request.url.startsWith("data:")) return true;
        if (/^https?:/i.test(request.url) && request.navigationType === "click") {
          void Linking.openURL(request.url);
          return false;
        }
        return true;
      }}
      style={styles.webview}
    />
  );
}

const styles = StyleSheet.create({
  // The card deliberately does not clip (WKWebView's remote layer goes blank
  // under overflow: hidden), so the page rounds its own bottom corners the way
  // the document renderer does.
  webview: {
    flex: 1,
    minHeight: 0,
    backgroundColor: "transparent",
  },
});

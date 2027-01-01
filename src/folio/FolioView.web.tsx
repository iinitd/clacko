import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BackendAttachment } from "../backend";
import { buildWebPreviewHtml } from "../web-preview/html";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useSessionStore } from "../stores/session-store";
import { handleFolioItemsMessage, injectFolioBridge, type FolioItemsRequest } from "./folio-bridge";
import { buildFolioSelectionMessage } from "./folio-guide";
import { useFolioStore } from "./folio-store";
import type { FolioViewProps } from "./FolioView";

export function FolioView({ folioId, snapshot }: FolioViewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const html = useMemo(() => injectFolioBridge(buildWebPreviewHtml(snapshot)), [snapshot]);
  const [selectionText, setSelectionText] = useState<string | null>(null);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);
  const clearSelection = useCallback(() => {
    setSelectionText(null);
    iframeRef.current?.contentWindow?.postMessage(
      { type: "clacko-preview-command", command: "clear-selection" },
      "*",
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

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const message = event.data as (Omit<Partial<FolioItemsRequest>, "type"> & { type?: unknown; text?: unknown }) | null;
      if (!message || typeof message !== "object") return;
      if (message.type === "selection") {
        const text = typeof message.text === "string" ? message.text : null;
        setSelectionText(text && text.trim() ? text : null);
        return;
      }
      if (message.type !== "folio-items") return;
      const client = useConnectionStore.getState().client;
      const cwd = useFolioStore.getState().cwd;
      void handleFolioItemsMessage(client, cwd, folioId, message as FolioItemsRequest).then((response) => {
        iframeRef.current?.contentWindow?.postMessage(
          { type: "clacko-folio-command", ...response },
          "*",
        );
      });
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [folioId]);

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
    <iframe
      ref={iframeRef}
      key={snapshot.fingerprint}
      title={snapshot.title}
      srcDoc={html}
      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
      style={{
        border: 0,
        width: "100%",
        flex: 1,
        minHeight: 0,
        background: "white",
      }}
    />
  );
}

import { createPluginContext } from "../content/plugin-context";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View, StyleSheet, Linking, Pressable, Text } from "react-native";
import * as Clipboard from "expo-clipboard";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { DocumentCommentBar } from "./DocumentCommentBar";
import { DocumentToc } from "./DocumentToc";
import { shareFileWithToast } from "./share-file";
import { SourceEditor } from "./SourceEditor";
import { ChangedBlockCursor } from "./ChangedBlockCursor";
import { extractHeadings, type DocumentHeading } from "./file-content";
import { canExportLongImage } from "./export-long-image";
import type { ExportMetrics } from "./export-slices";
import { ExportSheet } from "../components/ExportSheet";
import { InstancePicker } from "../components/InstancePicker";
import { useWatchOpenFile } from "./use-watch-open-file";
import { useEditorStore } from "../stores/editor-store";
import { useAnnotationStore } from "../stores/annotation-store";
import { useSessionStore } from "../stores/session-store";
import { useFilesStore } from "../stores/files-store";
import { useConnectionStore } from "../stores/connection-store";
import { useContentStore } from "../content/content-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { THEME } from "../styles/theme";
import { t } from "../i18n";
import { showToast } from "../components/Toast";
import {
  buildSharedDocumentHtml,
  SHARED_DOCUMENT_SHELL_VERSION,
} from "./shared-document-shell";
import { resolveDocumentLink } from "./document-link";
import { openWorkspaceDocument } from "./open-document";
import {
  extractPlantUmlPlaceholders,
  renderPlantUmlPlaceholderHtml,
} from "./plantuml-preview";
import { PlantUmlRenderHost } from "./PlantUmlRenderHost.native";
import type { DocumentAssetPatch } from "./resolve-doc-images";
import type { BackendAttachment } from "../backend";
import { getPlugin } from "../plugins/registry";
import { usePluginInstances } from "../plugins/use-plugin-instances";
import { useResolvedAppearance, useThemedStyles, useTheme, ThemeDefinition } from "../styles/use-appearance";

function isEbookPath(path: string): boolean {
  return /\.(mobi|azw3?|prc)$/i.test(path);
}

function injectCommand(webview: WebView | null, command: string, payload: Record<string, unknown> = {}) {
  const encoded = JSON.stringify({ command, ...payload }).replace(/</g, "\\u003c");
  webview?.injectJavaScript(`
    (function () {
      var message = ${encoded};
      var commands = window.__clackoDocumentCommands || {};
      var fn = commands[message.command];
      if (typeof fn !== "function") return true;
      if (message.command === "replaceAsset") fn(message.path, message.html);
      else if (message.command === "replacePlantUml") fn(message.id, message.html);
      else if (message.command === "setImageRef") fn(message.path || "");
      else if (message.command === "restoreScroll" || message.command === "scrollToHeading") fn(message.value);
      else if (message.command === "markChangedBlocks") fn(message.value || []);
      else fn();
      return true;
    })();
  `);
}

export function SharedHtmlRendererNative({
  hideInlineCommentBar,
  onRequestFiles,
  onRequestAgent,
  active = true,
}: {
  hideInlineCommentBar?: boolean;
  onRequestFiles?: () => void;
  onRequestAgent?: () => void;
  active?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const webviewRef = useRef<WebView>(null);
  const readyRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const pendingNativePatchesRef = useRef<DocumentAssetPatch[]>([]);
  const plantUmlRunRef = useRef(0);

  const polishAnnotation = useAnnotationStore((s) => s.polishAnnotation);
  const sendComment = useAnnotationStore((s) => s.sendComment);
  const sendImageComment = useAnnotationStore((s) => s.sendImageComment);

  const externalContentVersion = useEditorStore((s) => s.externalContentVersion);
  const documentTitle = useEditorStore((s) => s.documentTitle);
  const documentPath = useEditorStore((s) => s.documentPath);
  const setCommentBridge = useEditorStore((s) => s.setCommentBridge);
  const setApplyNativeAssetPatch = useEditorStore((s) => s.setApplyNativeAssetPatch);
  const changedBlockSigs = useEditorStore((s) => s.changedBlockSigs);
  const documentView = useEditorStore((s) => s.documentView);

  const tocOpen = useEditorStore((state) => state.tocOpen);
  const setTocOpen = useEditorStore((state) => state.setTocOpen);
  const [headings, setHeadings] = useState<DocumentHeading[]>([]);
  const [selectionText, setSelectionText] = useState<string | null>(null);
  const [selectionBlockIds, setSelectionBlockIds] = useState<string[]>([]);
  const [imageRef, setImageRef] = useState<{
    path: string;
    kind: "image" | "whiteboard";
    label: string;
  } | null>(null);
  const [revising, setRevising] = useState(false);
  const [changedCount, setChangedCount] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportHtml, setExportHtml] = useState<string | null>(null);
  const metricsRequestsRef = useRef<
    Map<
      string,
      { resolve: (metrics: ExportMetrics | null) => void; timer: ReturnType<typeof setTimeout> }
    >
  >(new Map());
  const [layoutWidth, setLayoutWidth] = useState(390);
  const isStreaming = useSessionStore((s) => s.isStreaming);

  const appearance = useResolvedAppearance();
  const theme = useTheme();
  const reader = isEbookPath(useEditorStore.getState().documentPath ?? "");
  const html = useMemo(
    () => buildSharedDocumentHtml(useEditorStore.getState().content, appearance, reader),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [externalContentVersion, SHARED_DOCUMENT_SHELL_VERSION, appearance, reader],
  );
  const plantUmlPlaceholders = useMemo(
    () => extractPlantUmlPlaceholders(useEditorStore.getState().content),
    [externalContentVersion],
  );

  useLayoutEffect(() => {
    setHeadings(extractHeadings(useEditorStore.getState().content));
    setTocOpen(false);
    setSelectionText(null);
    setSelectionBlockIds([]);
    setImageRef(null);
    setChangedCount(0);
    readyRef.current = false;
    pendingNativePatchesRef.current = [];
    plantUmlRunRef.current += 1;
    setCommentBridge(null);
  }, [externalContentVersion, setCommentBridge]);

  const hydratePlantUml = useCallback(() => {
    const runId = ++plantUmlRunRef.current;
    if (plantUmlPlaceholders.length === 0) return;

    void (async () => {
      for (const placeholder of plantUmlPlaceholders) {
        if (runId !== plantUmlRunRef.current) return;
        const html = await renderPlantUmlPlaceholderHtml(placeholder, {
          dark: appearance === "dark",
        });
        if (runId !== plantUmlRunRef.current || !readyRef.current) return;
        injectCommand(webviewRef.current, "replacePlantUml", {
          id: placeholder.id,
          html,
        });
      }
    })();
  }, [appearance, plantUmlPlaceholders]);

  const restoreScroll = useCallback(() => {
    const cwd = useFilesStore.getState().cwd;
    if (!cwd || !documentPath) return;
    const saved = usePreferencesStore.getState().getDocumentScroll(cwd, documentPath);
    injectCommand(webviewRef.current, "restoreScroll", { value: saved });
  }, [documentPath]);

  const requestExportMetrics = useCallback(
    () =>
      new Promise<ExportMetrics | null>((resolve) => {
        const webview = webviewRef.current;
        if (!webview) {
          resolve(null);
          return;
        }
        const requestId = `metrics-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}`;
        const timer = setTimeout(() => {
          metricsRequestsRef.current.delete(requestId);
          resolve(null);
        }, 2000);
        metricsRequestsRef.current.set(requestId, { resolve, timer });
        const id = JSON.stringify(requestId).replace(/</g, "\\u003c");
        webview.injectJavaScript(`
          (function () {
            var requestId = ${id};
            function post(payload) {
              if (!window.ReactNativeWebView) return;
              window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({ type: 'exportMetrics', requestId: requestId }, payload)));
            }
            var root = document.getElementById('clacko-root');
            if (!root) {
              var body = document.body;
              root = body && body.children.length === 1 ? body.firstElementChild : body;
            }
            if (!root) { post({ height: 0, blocks: [] }); return true; }
            var out = [];
            function add(el) {
              if (!el) return;
              var rect = el.getBoundingClientRect();
              if (rect.height < 1) return;
              var bottom = rect.bottom + window.scrollY;
              if (bottom > 0) out.push(Math.round(bottom));
            }
            var children = root.children;
            for (var i = 0; i < children.length; i++) add(children[i]);
            // Every paragraph-sized box is a safe cut, not just list rows:
            // nested documents otherwise offer only a handful of boundaries and
            // a slice has to overrun the card window to reach one.
            var nested = root.querySelectorAll(
              'p, li, tr, h1, h2, h3, h4, h5, h6, pre, blockquote, table, figure, img, hr'
            );
            for (var j = 0; j < nested.length; j++) add(nested[j]);
            // Line boxes are the only cut points inside a code block or any
            // other single element taller than a card; cutting between lines
            // never slices a glyph in half.
            var walker = document.createTreeWalker(root, 4 /* SHOW_TEXT */, null);
            var textNode;
            while (out.length < 4000 && (textNode = walker.nextNode())) {
              if (!textNode.nodeValue || !textNode.nodeValue.trim()) continue;
              var range = document.createRange();
              range.selectNodeContents(textNode);
              var lines = range.getClientRects();
              for (var k = 0; k < lines.length; k++) {
                if (lines[k].height < 1) continue;
                var lineBottom = lines[k].bottom + window.scrollY;
                if (lineBottom > 0) out.push(Math.round(lineBottom) + 1);
              }
            }
            var height = Math.max(
              root.getBoundingClientRect().height,
              document.body.scrollHeight,
              document.documentElement.scrollHeight
            );
            post({ height: Math.ceil(height), blocks: out });
            return true;
          })();
        `);
      }),
    [],
  );

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: {
        type?: string;
        text?: string;
        offset?: number;
        path?: string;
        kind?: string;
        url?: string;
        href?: string;
        html?: string;
        blockIds?: string[];
        count?: number;
        requestId?: string;
        height?: number;
        blocks?: number[];
      };
      try {
        msg = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      switch (msg.type) {
        case "open_files":
          useEditorStore.getState().minimizeDocument();
          return;
        case "open_settings":
          useEditorStore.getState().requestSettings();
          return;
        case "ready":
          readyRef.current = true;
          restoreScroll();
          injectCommand(webviewRef.current, "markChangedBlocks", { value: changedBlockSigs });
          injectCommand(webviewRef.current, "setImageRef", { path: imageRef?.path ?? "" });
          hydratePlantUml();
          if (pendingNativePatchesRef.current.length > 0) {
            const pending = pendingNativePatchesRef.current;
            pendingNativePatchesRef.current = [];
            for (const patch of pending) {
              injectCommand(webviewRef.current, "replaceAsset", {
                path: patch.path,
                html: patch.html,
              });
            }
          }
          break;
        case "selection": {
          const text = (msg.text ?? "").trim();
          if (text.length === 0 && !activeRef.current) break;
          if (text.length === 0) break;
          setImageRef(null);
          setSelectionText(text);
          setSelectionBlockIds(
            Array.isArray(msg.blockIds)
              ? msg.blockIds.filter((id): id is string => typeof id === "string")
              : [],
          );
          break;
        }
        case "imageRef": {
          const path = (msg.path ?? "").trim();
          if (!path) break;
          const kind = msg.kind === "whiteboard" ? "whiteboard" : "image";
          const label = path.split("/").pop() || kind;
          setSelectionText(null);
          setSelectionBlockIds([]);
          setImageRef({ path, kind, label });
          break;
        }
        case "scrollActivity": {
          if (typeof msg.offset === "number") {
            useEditorStore.getState().reportDocumentScroll(msg.offset);
          }
          break;
        }
        case "scroll": {
          const cwd = useFilesStore.getState().cwd;
          if (cwd && documentPath && typeof msg.offset === "number") {
            usePreferencesStore.getState().setDocumentScroll(cwd, documentPath, msg.offset);
          }
          break;
        }
        case "external":
          if (typeof msg.url === "string") void Linking.openURL(msg.url);
          break;
        case "openFile": {
          const href = typeof msg.href === "string" ? msg.href : "";
          const path = resolveDocumentLink(documentPath ?? "", href);
          const cwd = useFilesStore.getState().cwd;
          if (path && cwd) {
            void openWorkspaceDocument(cwd, path).catch(() => {
              showToast("Could not open linked file");
            });
          }
          break;
        }
        case "codeCopyReady":
          console.log("[copy] code blocks", msg.count);
          break;
        case "copyCode":
          console.log("[copy] requested", typeof msg.text === "string" ? msg.text.length : 0);
          if (typeof msg.text === "string") {
            void Clipboard.setStringAsync(msg.text).then(
              () => showToast("Copied"),
              () => showToast("Could not copy code"),
            );
          }
          break;
        case "exportMetrics": {
          const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
          const pending = metricsRequestsRef.current.get(requestId);
          if (!pending) return;
          metricsRequestsRef.current.delete(requestId);
          clearTimeout(pending.timer);
          const blocks = Array.isArray(msg.blocks)
            ? msg.blocks.filter(
                (value): value is number =>
                  typeof value === "number" && Number.isFinite(value),
              )
            : [];
          pending.resolve({
            height: typeof msg.height === "number" ? msg.height : 0,
            blocks,
          });
          return;
        }
        case "changedBlocks":
          if (typeof msg.count === "number") setChangedCount(msg.count);
          break;
      }
    },
    [changedBlockSigs, documentPath, hydratePlantUml, imageRef?.path, restoreScroll],
  );

  const flashKey = useWatchOpenFile();
  useEffect(() => {
    if (flashKey === 0 || !readyRef.current) return;
    injectCommand(webviewRef.current, "flash");
  }, [flashKey]);

  useEffect(() => {
    if (!readyRef.current) return;
    injectCommand(webviewRef.current, "setImageRef", { path: imageRef?.path ?? "" });
  }, [imageRef]);

  useEffect(() => {
    if (!readyRef.current) return;
    injectCommand(webviewRef.current, "markChangedBlocks", { value: changedBlockSigs });
    if (changedBlockSigs.length === 0) setChangedCount(0);
  }, [changedBlockSigs]);

  const jumpNextChanged = useCallback(() => {
    injectCommand(webviewRef.current, "jumpToChangedBlock", { direction: "next" });
  }, []);
  const jumpPrevChanged = useCallback(() => {
    injectCommand(webviewRef.current, "jumpToChangedBlock", { direction: "prev" });
  }, []);

  useEffect(() => {
    if (!isStreaming && revising) {
      setRevising(false);
      injectCommand(webviewRef.current, "clearWorking");
    }
  }, [isStreaming, revising]);

  const handleBarSend = useCallback(
    async (barComment: string, attachments?: BackendAttachment[]) => {
      if (imageRef) {
        const ref = imageRef;
        setImageRef(null);
        setRevising(true);
        await sendImageComment({ path: ref.path, kind: ref.kind }, barComment.trim(), attachments);
        return;
      }
      const sel = selectionText;
      if (sel && sel.trim().length > 0) {
        injectCommand(webviewRef.current, "markWorking");
        setRevising(true);
        setSelectionText(null);
        setSelectionBlockIds([]);
        await polishAnnotation(
          {
            id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            from: 0,
            to: 0,
            highlightedText: sel,
            blockIds: selectionBlockIds,
            comment: barComment.trim(),
            status: "pending",
          },
          attachments,
        );
        return;
      }
      await sendComment(barComment.trim(), null, attachments);
    },
    [imageRef, polishAnnotation, selectionBlockIds, selectionText, sendComment, sendImageComment],
  );

  const handleClearSelection = useCallback(() => {
    setSelectionText(null);
    setSelectionBlockIds([]);
    setImageRef(null);
    injectCommand(webviewRef.current, "clearSelection");
    injectCommand(webviewRef.current, "setImageRef", { path: "" });
  }, []);

  const handleTocSelect = useCallback((index: number) => {
    setTocOpen(false);
    injectCommand(webviewRef.current, "scrollToHeading", { value: index });
  }, []);

  const openExport = useCallback(() => {
    // Read the store rather than the memoised shell: asset resolution writes
    // the inlined <img> data URIs back into `content` without bumping the
    // version the WebView memo listens to.
    setExportHtml(
      buildSharedDocumentHtml(
        useEditorStore.getState().content,
        appearance,
        reader,
      ),
    );
    setTocOpen(false);
    setExportOpen(true);
  }, [appearance, reader, setTocOpen]);

  const shareDocument = useCallback(() => {
    const { documentPath } = useEditorStore.getState();
    if (!documentPath) {
      showToast(t("editor.shareNothing"));
      return;
    }
    shareFileWithToast(useFilesStore.getState().cwd, documentPath);
  }, []);

  const applyNativeAssetPatch = useCallback((patch: DocumentAssetPatch) => {
    if (!readyRef.current) {
      pendingNativePatchesRef.current.push(patch);
      return;
    }
    injectCommand(webviewRef.current, "replaceAsset", { path: patch.path, html: patch.html });
  }, []);

  useEffect(() => {
    // In source mode the raw viewer owns the bridge (it reports its own text
    // selection); clearing it here keeps the two from fighting.
    if (!hideInlineCommentBar || documentView === "source") return;
    setCommentBridge({
      selectionText,
      imageRef: imageRef
        ? { path: imageRef.path, kind: imageRef.kind, label: imageRef.label }
        : null,
      onSend: handleBarSend,
      onClearSelection: selectionText || imageRef ? handleClearSelection : undefined,
    });
    return () => setCommentBridge(null);
  }, [
    handleBarSend,
    handleClearSelection,
    hideInlineCommentBar,
    imageRef,
    selectionText,
    setCommentBridge,
    externalContentVersion,
    documentView,
  ]);

  useEffect(() => {
    setApplyNativeAssetPatch(applyNativeAssetPatch);
    return () => setApplyNativeAssetPatch(null);
  }, [applyNativeAssetPatch, setApplyNativeAssetPatch]);

  return (
    <View style={styles.container}>
      <WorkingCopyPickerSlot />
      {plantUmlPlaceholders.length > 0 ? <PlantUmlRenderHost /> : null}

      {tocOpen ? (
        <Pressable
          style={styles.tocOverlay}
          onPress={() => setTocOpen(false)}
          accessibilityRole="button"
          accessibilityLabel={t("chat.closeOutline")}
        >
          <View style={styles.tocScrim} />
        </Pressable>
      ) : null}

      {documentTitle ? (
        <DocumentToc
          title={documentTitle}
          headings={headings}
          open={tocOpen}
          onToggle={() => setTocOpen(!tocOpen)}
          onSelect={handleTocSelect}
          onShare={shareDocument}
          onExport={
            (canExportLongImage || __DEV__) && documentView !== "source"
              ? openExport
              : undefined
          }
        />
      ) : null}

      <View style={styles.previewArea}>
        {documentView === "source" ? (
          <SourceEditor />
        ) : (
          <>
            <WebView
              ref={webviewRef}
              key={`${externalContentVersion}-${SHARED_DOCUMENT_SHELL_VERSION}-${appearance}`}
              style={styles.webview}
              onLayout={(event) => {
                const next = Math.round(event.nativeEvent.layout.width);
                if (next > 0 && next !== layoutWidth) setLayoutWidth(next);
              }}
              originWhitelist={["*"]}
              {...({ tintColor: theme.palette.selectionTint } as { tintColor: import("react-native").ColorValue })}
              source={{ html }}
              onMessage={handleMessage}
              javaScriptEnabled
              onShouldStartLoadWithRequest={(request) => {
                if (request.url === "about:blank" || request.url.startsWith("data:")) return true;
                if (/^https?:/i.test(request.url)) {
                  void Linking.openURL(request.url);
                  return false;
                }
                return true;
              }}
            />
            <ChangedBlockCursor
              count={changedCount}
              onJumpNext={jumpNextChanged}
              onJumpPrev={jumpPrevChanged}
            />
          </>
        )}

      </View>

      {hideInlineCommentBar || documentView === "source" ? null : (
        <DocumentCommentBar
          selectionText={selectionText}
          imageRef={imageRef ? { label: imageRef.label, kind: imageRef.kind } : null}
          onSend={handleBarSend}
          onClearSelection={selectionText || imageRef ? handleClearSelection : undefined}
        />
      )}

      <ExportSheet
        visible={exportOpen}
        onClose={() => setExportOpen(false)}
        html={exportHtml}
        width={layoutWidth}
        settleMs={300}
        getMetrics={requestExportMetrics}
      />
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    // Transparent so the surrounding mobile document card shows through at the
    // rounded corners; the desktop ContentPreview background is white anyway.
    backgroundColor: "transparent",
  },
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
    borderRadius: 18,
    backgroundColor: theme.colors.overlaySoft,
    opacity: 0.65,
  },
  previewArea: {
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
  webview: {
    flex: 1,
    backgroundColor: theme.colors.backgroundSecondary,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    overflow: "hidden",
  },
  pluginToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
});

// Instance picker for the lark-working-copy plugin. Mirrors the web
// implementation so pulled docs are switchable from the editor top bar on
// native too. Collapses into nothing for any other active plugin.
function WorkingCopyPickerSlot() {
  const styles = useThemedStyles(makeStyles);
  const activePluginId = useContentStore((state) => state.active.pluginId);
  const activeInstanceKey = useContentStore((state) => state.active.instanceKey);
  const cwd = useFilesStore((state) => state.cwd);
  const workspaceId = useSessionStore((state) => state.workspaceId);
  const client = useConnectionStore((state) => state.client);
  const instances = usePluginInstances("lark-working-copy");
  const handleSelect = useCallback(
    async (key: string) => {
      const plugin = getPlugin("lark-working-copy");
      if (!plugin || plugin.kind !== "preview" || !plugin.open) return;
      await plugin.open(createPluginContext(client, cwd, workspaceId), { path: key });
    },
    [cwd, workspaceId, client],
  );
  if (activePluginId !== "lark-working-copy" || instances.length <= 1) return null;
  return (
    <View style={styles.pluginToolbar}>
      <InstancePicker
        title="Lark Working Copy"
        instances={instances}
        activeKey={activeInstanceKey}
        onSelect={handleSelect}
      />
    </View>
  );
}

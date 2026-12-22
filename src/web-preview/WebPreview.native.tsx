import type { BackendAttachment } from "../backend";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, Linking, Pressable } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useWebPreviewStore } from "./web-preview-store";
import { buildWebPreviewHtml } from "./html";
import { THEME } from "../styles/theme";
import { DocumentCommentBar } from "../editor/DocumentCommentBar";
import { Icon } from "../components/Icon";
import { hapticTap } from "../components/PressableRow";
import { ExportAction } from "../components/ExportAction";
import { ExportSheet } from "../components/ExportSheet";
import { useEditorStore } from "../stores/editor-store";
import { sendPreviewComment } from "./preview-comment";
import { askPreviewAgent } from "./preview-agent";
import type { WebPreviewProps } from "./WebPreview";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFilesStore } from "../stores/files-store";
import { createPreviewStateScope, readPreviewState, writePreviewState } from "./preview-state";
import { canExportLongImage } from "../editor/export-long-image";
import type { ExportMetrics } from "../editor/export-slices";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export function WebPreview({
  hideInlineCommentBar,
  onRequestFiles,
  active = true,
}: WebPreviewProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const snapshot=useWebPreviewStore(state=>state.snapshot);
  const error=useWebPreviewStore(state=>state.error);
  const loading=useWebPreviewStore(state=>state.loading);
  const html=useMemo(()=>snapshot?buildWebPreviewHtml(snapshot):"",[snapshot]);
  const webViewRef=useRef<WebView>(null);
  const [selectionText,setSelectionText]=useState<string|null>(null);
  const [menuOpen,setMenuOpen]=useState(false);
  const [exportOpen,setExportOpen]=useState(false);
  const [layoutWidth,setLayoutWidth]=useState(390);
  const metricsRequestsRef=useRef(new Map<string,{resolve:(metrics:ExportMetrics|null)=>void;timer:ReturnType<typeof setTimeout>}>());
  // Dev keeps the entry visible before a native rebuild so the sheet can be
  // reviewed; it shows a rebuild hint instead of rendering.
  const exportAvailable=canExportLongImage||__DEV__;
  const { t }=useI18n();
  const setCommentBridge=useEditorStore(state=>state.setCommentBridge);
  const cwd=useFilesStore(state=>state.cwd);
  const stateScope=useMemo(()=>createPreviewStateScope(cwd||"",snapshot?.rootPath||""),[cwd,snapshot?.rootPath]);
  const command=useCallback((javascript:string)=>webViewRef.current?.injectJavaScript(`${javascript};true;`),[]);
  const clearSelection=useCallback(()=>{setSelectionText(null);command("window.__clackoPreviewClearSelection&&window.__clackoPreviewClearSelection()")},[command]);
  const send=useCallback(async(comment:string,attachments?:BackendAttachment[])=>{await sendPreviewComment(comment,selectionText,attachments);clearSelection()},[clearSelection,selectionText]);
  const deliverState=useCallback((message:unknown)=>command(`window.__clackoPreviewStateMessage&&window.__clackoPreviewStateMessage(${JSON.stringify(message).replace(/</g,"\u003c")})`),[command]);
  const deliverAgent=useCallback((message:unknown)=>command(`window.__clackoPreviewAgentMessage&&window.__clackoPreviewAgentMessage(${JSON.stringify(message).replace(/</g,"\u003c")})`),[command]);
  const requestExportMetrics=useCallback(()=>new Promise<ExportMetrics|null>((resolve)=>{
    const webview=webViewRef.current;
    if(!webview){resolve(null);return}
    const requestId=`metrics-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
    const timer=setTimeout(()=>{metricsRequestsRef.current.delete(requestId);resolve(null)},2000);
    metricsRequestsRef.current.set(requestId,{resolve,timer});
    const id=JSON.stringify(requestId).replace(/</g,"\\u003c");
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
        // Every paragraph-sized box is a safe cut, not just list rows: nested
        // documents otherwise offer only a handful of boundaries and a slice
        // has to overrun the card window to reach one.
        var nested = root.querySelectorAll(
          'p, li, tr, h1, h2, h3, h4, h5, h6, pre, blockquote, table, figure, img, hr'
        );
        for (var j = 0; j < nested.length; j++) add(nested[j]);
        // Line boxes are the only cut points inside a code block or any other
        // single element taller than a card.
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
  }),[]);
  const onMessage=(event:WebViewMessageEvent)=>{try{const message=JSON.parse(event.nativeEvent.data);if(message.type==="external"&&typeof message.url==="string")void Linking.openURL(message.url);if(message.type==="exportMetrics"&&typeof message.requestId==="string"){const pending=metricsRequestsRef.current.get(message.requestId);if(pending){metricsRequestsRef.current.delete(message.requestId);clearTimeout(pending.timer);pending.resolve({height:typeof message.height==="number"?message.height:0,blocks:Array.isArray(message.blocks)?message.blocks.filter((value:unknown)=>typeof value==="number"&&Number.isFinite(value)):[]})}}if(message.type==="selection"&&active)setSelectionText(typeof message.text==="string"?message.text:null);if(message.type==="preview-state-get"&&typeof message.requestId==="string"&&typeof message.key==="string")void readPreviewState(AsyncStorage,stateScope,message.key).then(value=>deliverState({command:"preview-state-value",requestId:message.requestId,value}));if(message.type==="preview-state-set"&&typeof message.requestId==="string"&&typeof message.key==="string")void writePreviewState(AsyncStorage,stateScope,message.key,message.value).then(ok=>deliverState({command:"preview-state-set-result",requestId:message.requestId,ok}));if(message.type==="agent-send"&&typeof message.requestId==="string"&&typeof message.text==="string")void askPreviewAgent(message.text).then(text=>deliverAgent({requestId:message.requestId,ok:true,text}),error=>deliverAgent({requestId:message.requestId,ok:false,error:error instanceof Error?error.message:String(error)}))}catch{}};
  useEffect(()=>{if(!hideInlineCommentBar)return;setCommentBridge({selectionText,onSend:send,onClearSelection:selectionText?clearSelection:undefined});return()=>setCommentBridge(null)},[clearSelection,hideInlineCommentBar,selectionText,send,setCommentBridge]);
  useEffect(()=>setSelectionText(null),[snapshot?.fingerprint]);
  return (
    <View style={styles.container}>
      {snapshot ? (
        <View style={styles.header}>
          <Pressable
            style={styles.titleBar}
            onPress={onRequestFiles ? () => {
              hapticTap("light");
              onRequestFiles();
            } : undefined}
            disabled={!onRequestFiles}
            accessibilityRole={onRequestFiles ? "button" : undefined}
            accessibilityLabel={onRequestFiles ? t("chat.openFiles") : undefined}
          >
            <View style={styles.titleRow} pointerEvents="none">
              <Text style={styles.headerTitle} numberOfLines={1}>
                {snapshot.title || "Web Preview"}
              </Text>
              {onRequestFiles ? (
                // Outside the centring box: the caret hangs off the title's
                // right edge without pulling the title left, like DocumentToc.
                <View style={styles.titleCaret}>
                  <Icon name="chevron-down" size={14} color={theme.colors.textMuted} />
                </View>
              ) : null}
            </View>
          </Pressable>
          {exportAvailable ? (
            <Pressable
              style={styles.menuButton}
              onPress={() => setMenuOpen((value) => !value)}
              accessibilityRole="button"
              accessibilityLabel={t("editor.documentInfo")}
              accessibilityState={{ expanded: menuOpen }}
              hitSlop={8}
            >
              <Icon
                name="more"
                size={19}
                color={menuOpen ? theme.colors.text : theme.colors.textMuted}
              />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View
        style={styles.body}
        onLayout={(event) => {
          const next = Math.round(event.nativeEvent.layout.width);
          if (next > 0 && next !== layoutWidth) setLayoutWidth(next);
        }}
      >
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {snapshot ? (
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
        ) : (
          <View style={styles.empty}>
            <Text style={styles.muted}>
              {loading ? "Loading preview…" : "preview/index.html unavailable"}
            </Text>
          </View>
        )}

        {menuOpen ? (
          <>
            <Pressable
              style={styles.menuScrim}
              onPress={() => setMenuOpen(false)}
              accessibilityRole="button"
              accessibilityLabel={t("chat.closeOutline")}
            />
            <View style={styles.menu}>
              <ExportAction
                label={t("editor.screenshot")}
                accessibilityLabel={t("editor.screenshotDocument")}
                onPress={() => {
                  setMenuOpen(false);
                  setExportOpen(true);
                }}
              />
            </View>
          </>
        ) : null}
      </View>

      {hideInlineCommentBar ? null : (
        <DocumentCommentBar
          selectionText={selectionText}
          onSend={send}
          onClearSelection={selectionText ? clearSelection : undefined}
        />
      )}

      <ExportSheet
        visible={exportOpen}
        onClose={() => setExportOpen(false)}
        html={snapshot ? buildWebPreviewHtml(snapshot) : null}
        width={layoutWidth}
        settleMs={1200}
        getMetrics={requestExportMetrics}
      />
    </View>
  );
}
const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: { flex: 1, minHeight: 0, backgroundColor: theme.colors.background },
  // Same geometry and type as DocumentToc so the file and web preview title
  // bars read as one bar when switching pages.
  header: {
    position: "relative",
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    zIndex: 30,
  },
  titleBar: {
    position: "relative",
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 48,
  },
  titleRow: {
    alignItems: "center",
    justifyContent: "center",
  },
  titleCaret: {
    position: "absolute",
    right: -18,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  menuButton: {
    position: "absolute",
    right: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  headerTitle: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  body: { flex: 1, minHeight: 0, position: "relative" },
  menuScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 30,
  },
  menu: {
    position: "absolute",
    top: THEME.spacing.sm,
    right: THEME.spacing.sm,
    zIndex: 31,
    padding: THEME.spacing.sm,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  muted: {
    fontSize: 14,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
  error: { padding: 6, color: theme.colors.error, backgroundColor: theme.colors.errorSoft, fontSize: 13 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
  webview: { flex: 1, backgroundColor: theme.colors.background },
});

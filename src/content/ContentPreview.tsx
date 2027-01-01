// Host that mounts the preview Renderer declared by the active plugin.
//
// Phase 1 keeps the dispatch rule aligned with the pre-plugin behaviour: look
// at `content-store.active.pluginId` and ask the registry for the matching
// plugin. Any renderer props the host supplies (hideInlineCommentBar,
// onRequestFiles, onRequestAgent, active) are forwarded unchanged, so the
// existing EditorView / WebPreview components work without wrappers.
//
// If a plugin id in the store has no registered descriptor (e.g. the user
// upgraded while an old session was pinned to a removed plugin), we fall
// back to the document plugin — never crash — so the editor pane always
// shows something.

import { memo, type ComponentProps, type ReactNode } from "react";
import { View, Text, StyleSheet } from "react-native";
import { EditorView } from "../editor/EditorView";
import { useContentStore } from "./content-store";
import { getPlugin } from "../plugins";
import type { PreviewRendererProps } from "../plugins";
import { ActivityStrip, ContentActivityBanner } from "./ContentActivityBanner";
import { useSessionStore } from "../stores/session-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { useActiveConnectionStatus, useConnectionStore } from "../stores/connection-store";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { PressableRow } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { Icon } from "../components/Icon";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

type Props = ComponentProps<typeof EditorView> & {
  /** Opens the workspace picker; omitted where the host always shows it. */
  onRequestWorkspaces?: () => void;
  /** Slim bar rendered inside the rounded card above the renderer (Canvas file viewer). */
  cardHeader?: ReactNode;
};

const DEFAULT_PLUGIN_ID = "markdown";

/**
 * A document page must never be an unexplained blank canvas. When the editor
 * store has been reset (switching workspace or connection) and no document or
 * fallback has landed yet, say what is happening and give the one action that
 * moves forward: retry a failed open, pick a workspace, or open the file list.
 */
const DocumentBlankFallback = memo(function DocumentBlankFallback({
  onRequestFiles,
  onRequestWorkspaces,
}: {
  onRequestFiles?: () => void;
  onRequestWorkspaces?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const connectionStatus = useActiveConnectionStatus();
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const cwd = useSessionStore((state) => state.cwd);
  const filesCwd = useFilesStore((state) => state.cwd);
  const filesLoading = useFilesStore((state) => state.rootLoading);
  const opening = useWriterOpeningStore((state) => state.opening);
  const openingError = useWriterOpeningStore((state) => state.error);
  const openingTarget = useWriterOpeningStore((state) => state.target);

  const errorForActive =
    openingError &&
    (!openingTarget?.connectionId || openingTarget.connectionId === activeConnectionId)
      ? openingError
      : null;
  // A connected backend with no session yet is the frame before the writer
  // starts opening its workspace. Treat it as loading, otherwise the empty
  // workspace call to action flashes and is immediately replaced by the
  // open-a-file fallback.
  const waitingForWorkspace =
    connectionStatus === "connected" && !cwd && !filesCwd && !errorForActive;
  const busy =
    opening ||
    isSwitchingConnection ||
    connectionStatus === "connecting" ||
    connectionStatus === "idle" ||
    (Boolean(cwd) && filesLoading) ||
    waitingForWorkspace;

  if (busy) {
    return (
      <View style={styles.blankFallback}>
        <RingSpinner size={16} tone="muted" />
        <Text style={styles.blankHint}>{t("content.openingWorkspace")}</Text>
      </View>
    );
  }

  if (errorForActive) {
    return (
      <View style={styles.blankFallback}>
        <Text style={styles.blankTitle}>{t("content.openFailed")}</Text>
        <Text style={styles.blankError}>{errorForActive}</Text>
        <View style={styles.blankActions}>
          <PressableRow
            style={styles.blankAction}
            haptic="light"
            scale={false}
            onPress={() => void useWriterOpeningStore.getState().retry()}
            accessibilityRole="button"
            accessibilityLabel={t("common.retry")}
          >
            <Text style={styles.blankActionText}>{t("common.retry")}</Text>
          </PressableRow>
          {onRequestWorkspaces ? (
            <PressableRow
              style={styles.blankAction}
              haptic="light"
              scale={false}
              onPress={onRequestWorkspaces}
              accessibilityRole="button"
              accessibilityLabel={t("chat.openWorkspaces")}
            >
              <Text style={styles.blankActionText}>{t("chat.openWorkspaces")}</Text>
            </PressableRow>
          ) : null}
        </View>
      </View>
    );
  }

  // Every settled state shows the same page: the empty-workspace variant that
  // used to sit here flashed a different button before this one appeared.
  return (
    <View style={styles.blankFallback}>
      <Text style={styles.blankHint}>{t("content.emptyHint")}</Text>
      {onRequestFiles ? (
        <PressableRow
          style={styles.blankAction}
          haptic="light"
          scale={false}
          onPress={onRequestFiles}
          accessibilityRole="button"
          accessibilityLabel={t("chat.openFiles")}
        >
          <Text style={styles.blankActionText}>{t("chat.openFiles")}</Text>
        </PressableRow>
      ) : null}
    </View>
  );
});

export const ContentPreview = memo(function ContentPreview(
  props: Props & { hideHeader?: boolean },
) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const activePluginId = useContentStore((state) => state.active.pluginId);
  const isStreaming = useSessionStore((state) => state.isStreaming);
  const content = useEditorStore((state) => state.content);
  const documentPath = useEditorStore((state) => state.documentPath);
  const plugin = getPlugin(activePluginId) ?? getPlugin(DEFAULT_PLUGIN_ID);
  const Renderer = (plugin?.kind === "preview" ? plugin.Renderer : EditorView) as React.ComponentType<PreviewRendererProps>;
  // A document renderer that was reset to empty with no file open would mount
  // an empty WebView, which reads as a broken blank page. Show the fallback
  // instead; a real empty file has a documentPath and still renders normally.
  const showBlankFallback =
    plugin?.id === "markdown" || plugin?.id === "lark-working-copy"
      ? !documentPath && content.trim().length === 0
      : false;
  // Root-scope previews (the web preview) own a title bar on every platform;
  // showing this generic bar too would duplicate it.
  const pluginOwnsHeader =
    plugin?.kind === "preview" && plugin.scope === "root";

  return (
    <View style={styles.container}>
      {props.hideHeader || pluginOwnsHeader ? null : (
      <View style={styles.header}>
        {props.onRequestFiles ? (
          <PressableRow
            style={styles.headerAction}
            pressedStyle={styles.headerActionPressed}
            onPressIn={props.onRequestFiles}
            hitSlop={8}
            accessibilityLabel={t("chat.openFiles")}
            haptic="light"
          >
            <View style={styles.headerActionInner}>
              <Icon name="folder" size={20} color={theme.colors.textSecondary} />
            </View>
          </PressableRow>
        ) : (
          <View style={styles.headerSide} />
        )}

        <View style={styles.headerCenter} pointerEvents="none">
          <Text style={styles.headerTitle} numberOfLines={1}>
            {plugin?.title ?? t("content.file")}
          </Text>
        </View>

        {props.onRequestAgent ? (
          <PressableRow
            style={styles.headerAction}
            pressedStyle={styles.headerActionPressed}
            onPressIn={props.onRequestAgent}
            hitSlop={8}
            accessibilityLabel={t("chat.openAgentChat")}
            haptic="light"
          >
            <View style={styles.headerActionInner}>
              <Icon name="chat" size={20} color={theme.colors.textSecondary} />
              {isStreaming ? <View style={styles.agentDot} /> : null}
            </View>
          </PressableRow>
        ) : (
          <View style={styles.headerSide} />
        )}
      </View>
      )}

      {props.hideHeader ? null : (
        <ContentActivityBanner onPress={props.onRequestAgent} />
      )}

      <View style={styles.renderer}>
        {showBlankFallback ? (
          <DocumentBlankFallback
            onRequestFiles={props.onRequestFiles}
            onRequestWorkspaces={props.onRequestWorkspaces}
          />
        ) : props.hideHeader ? (
          // Mobile shell: the document is a rounded card on the grey desktop
          // canvas, matching the folder card, instead of a full-bleed page.
          // The agent banner sits under the card as a same-style one-line card.
          <View style={styles.documentCanvas}>
            <View style={styles.documentCard}>
              {props.cardHeader}
              <Renderer
                onRequestFiles={props.onRequestFiles}
                onRequestAgent={props.onRequestAgent}
                hideInlineCommentBar={props.hideInlineCommentBar}
                active={props.active}
              />
              <View pointerEvents="box-none" style={styles.documentStripSlot}>
                <ActivityStrip onPress={() => useEditorStore.getState().requestAgentPage()} />
              </View>
            </View>
          </View>
        ) : (
          <Renderer
            onRequestFiles={props.onRequestFiles}
            onRequestAgent={props.onRequestAgent}
            hideInlineCommentBar={props.hideInlineCommentBar}
            active={props.active}
          />
        )}
      </View>
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    minWidth: 0,
    backgroundColor: theme.colors.background,
  },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    zIndex: 30,
  },
  headerSide: {
    width: 48,
    height: 48,
  },
  headerAction: {
    width: 40,
    height: 40,
    marginHorizontal: THEME.spacing.xs,
    borderRadius: THEME.radii.md,
    overflow: "hidden",
  },
  headerActionPressed: {
    backgroundColor: theme.colors.pressed,
  },
  headerActionInner: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    maxWidth: "100%",
    paddingHorizontal: THEME.spacing.sm,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.1,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
  },
  agentDot: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.success,
    borderWidth: 1,
    borderColor: theme.colors.background,
  },
  renderer: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // Grey desktop canvas around the document card; same inset and radius as the
  // file browser card so switching between them keeps one geometry.
  documentCanvas: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: theme.colors.canvas,
  },
  documentCard: {
    position: "relative",
    zIndex: 1,
    flex: 1,
    minHeight: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    // Deliberately no overflow: "hidden" here masks the WKWebView's remote
    // content layer on iOS and leaves the document blank (scrollbar only).
    // The header and the WebView round their own corners instead.
  },
  // Floating live agent pill over the bottom of the document card.
  documentStripSlot: {
    position: "absolute",
    left: 10,
    right: 10,
    bottom: 10,
    zIndex: 15,
  },
  blankFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 24,
    paddingBottom: 48,
  },
  blankTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
    textAlign: "center",
  },
  blankHint: {
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
  blankError: {
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
  blankActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 8,
    marginTop: 4,
  },
  blankAction: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderMuted,
    backgroundColor: "transparent",
  },
  blankActionText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textMuted,
  },
});

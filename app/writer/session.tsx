import { createPluginContext } from "../../src/content/plugin-context";
import { hapticTap } from "../../src/components/PressableRow";
import { showToast, ToastHost } from "../../src/components/Toast";
import {
  importFilesToWorkspace,
  importPhotosToWorkspace,
  type WorkspaceImportResult,
} from "../../src/editor/import-file";
import { SettingsTabsPane } from "../../src/settings/SettingsTabsPane";
import { ConnectionForm } from "../../src/settings/ConnectionForm";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  View,
  Text,
  Pressable,
  Modal,
  StyleSheet,
  Animated,
  Easing,
  Platform,
  PanResponder,
  ScrollView,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { THEME } from "../../src/styles/theme";
import { HalfSheet } from "../../src/components/HalfSheet";
import { useTheme, useThemedStyles, ThemeDefinition } from "../../src/styles/use-appearance";
import { AgentChatPanel } from "../../src/agent/AgentChatPanel";
import { ComposerModelBar } from "../../src/agent/ModelSwitcher";
import { useComposerStatusHint } from "../../src/components/ComposerField";
import { Icon } from "../../src/components/Icon";
import { ImportDropdown } from "../../src/components/ImportDropdown";
import { PressableRow } from "../../src/components/PressableRow";
import { ContentPreview } from "../../src/content/ContentPreview";
import { SharedComposer } from "../../src/components/SharedComposer";
import { FileTree, openWorkspaceDocument } from "../../src/editor/FileTree";
import { DirectoryColumn } from "../../src/editor/DirectoryColumn";
import { SidebarPreviewSlots } from "../../src/editor/SidebarPreviewSlots";
import { useLocalFileActions } from "../../src/editor/use-local-file-actions";
import {
  isBuiltInLocalConnection,
  useActiveConnectionStatus,
  useConnectionStore,
  useLocalApiReady,
} from "../../src/stores/connection-store";
import { useSessionStore } from "../../src/stores/session-store";
import { useAgentActivityStore } from "../../src/stores/agent-activity-store";
import { useWriterOpeningStore } from "../../src/stores/writer-opening-store";
import { restoreCachedDocument } from "../../src/stores/document-cache-store";
import { sweepDocumentInbox } from "../../src/storage/sweep-document-inbox";
import { useI18n } from "../../src/i18n";
import { normalizeWorkspaceCwd } from "../../src/stores/workspace-session-key";
import { useEditorStore } from "../../src/stores/editor-store";
import { previewDirectoryEntries, useFilesStore } from "../../src/stores/files-store";
import { usePreferencesStore, workspaceEmojiKey } from "../../src/stores/preferences-store";
import { parseWorkspaceDoodle, WorkspaceDoodle } from "../../src/components/WorkspaceDoodle";
import { useKeyboardInset } from "../../src/hooks/use-keyboard-inset";
import { useRouter } from "expo-router";
import { useContentStore } from "../../src/content/content-store";
import { useWebPreviewStore } from "../../src/web-preview/web-preview-store";
import { useWatchWebPreview } from "../../src/web-preview/use-watch-web-preview";
import { getPlugin, listPreviewPlugins } from "../../src/plugins";
import { discoverPluginInstances } from "../../src/plugins/plugin-instance-cache";
import { measureStartupTrace, noteStartupTrace } from "../../src/utils/startup-trace";
import { dismissKeyboard } from "../../src/utils/dismiss-keyboard";
import { startVisibilityAwarePoller } from "../../src/utils/visibility-poller";
import { PdfTextHost } from "../../src/components/PdfTextHost";

const COMPACT_BREAKPOINT = 576;
const PHONE_PORTRAIT_MAX_SHORT_SIDE = 700;

// Main Files/Chat segments: fixed width so the selection pill can slide with
// the pager instead of snapping when the page settles.
const TAB_TRACK_WIDTH = 220;
const TAB_PADDING = 2;
const TAB_GAP = 2;
const TAB_WIDTH = (TAB_TRACK_WIDTH - TAB_PADDING * 2 - TAB_GAP) / 2;
const TAB_TRAVEL = TAB_WIDTH + TAB_GAP;

// A phone in portrait should keep the mobile shell even when its reported
// viewport is wider than the desktop breakpoint (foldables, desktop-site mode,
// or an embedded web view). iPadOS uses a Macintosh user agent, so tablets are
// only caught by the phone-sized short-side check.
function isPhonePortraitWeb(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  const portrait = window.innerHeight >= window.innerWidth;
  if (!portrait) return false;
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone|iPod/i.test(userAgent)) return true;
  if (/Android/i.test(userAgent) && /Mobile/i.test(userAgent)) return true;
  const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  const shortSide = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);
  return touch && shortSide > 0 && shortSide <= PHONE_PORTRAIT_MAX_SHORT_SIDE;
}



/**
 * A composer that cannot send still has to answer a tap: say why instead of
 * swallowing the touch. Rendered last inside the dock so it sits above the
 * field; the outline and session-list scrims come after it and win when open.
 */
function DisabledComposerHint({ hint }: { hint: string | null }) {
  if (!hint) return null;
  return (
    <Pressable
      style={StyleSheet.absoluteFill}
      onPress={() => showToast(hint)}
      accessibilityRole="button"
      accessibilityHint={hint}
    >
      <View />
    </Pressable>
  );
}

export default function WriterSessionScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const client = useConnectionStore((state) => state.client);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const opening = useWriterOpeningStore((state) => state.opening);
  const openingError = useWriterOpeningStore((state) => state.error);
  const openingTarget = useWriterOpeningStore((state) => state.target);
  const connectionStatus = useActiveConnectionStatus();
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const agentId = useSessionStore((state) => state.agentId);
  const agentStatus = useSessionStore((state) => state.agentStatus);
  const cwd = useSessionStore((state) => state.cwd);
  const workspaceCwd = normalizeWorkspaceCwd(cwd ?? "");
  const workspaceId = useSessionStore((state) => state.workspaceId);
  const restoreGeneration = useSessionStore((state) => state._restoreGeneration);
  const preferencesHydrated = usePreferencesStore((state) => state.hasHydrated);
  const loadRoot = useFilesStore((state) => state.loadRoot);
  const resetFiles = useFilesStore((state) => state.reset);
  const previousConnectionStatus = useRef(connectionStatus);
  const restoreRequested = useRef(false);
  useWatchWebPreview(cwd);

  useEffect(() => {
    // Shared opening spans connection reset through restored session metadata.
    // A failed attempt stays visible until Retry or another explicit selection.
    if (isSwitchingConnection || opening) return;
    if (!client) {
      // No connection yet: restore the saved ones. A fresh install is seeded
      // with the demo workspace, so this always lands somewhere usable.
      if (!openingError && !restoreRequested.current) {
        restoreRequested.current = true;
        void useConnectionStore
          .getState()
          .restoreConnections()
          .finally(() => {
            restoreRequested.current = false;
          });
      }
      return;
    }
    if (agentId || agentStatus === "initializing" || !preferencesHydrated || connectionStatus !== "connected") return;
    if (openingError && openingTarget?.connectionId === activeConnectionId) return;
    void useWriterOpeningStore.getState().open();
  }, [client, activeConnectionId, agentId, agentStatus, connectionStatus, preferencesHydrated,
    isSwitchingConnection, opening, openingError, openingTarget, router]);

  useEffect(() => {
    const previous = previousConnectionStatus.current;
    previousConnectionStatus.current = connectionStatus;
    if (
      previous !== "connected" &&
      connectionStatus === "connected" &&
      client &&
      agentId
    ) {
      // The SDK reconnects the transport in place, but events emitted while the
      // socket was offline are not replayed automatically. Rebase from a fresh
      // timeline window without unmounting the Writer shell.
      void useSessionStore.getState().catchUpAgent();
    }
  }, [agentId, client, connectionStatus]);

  // Load the workspace file tree for the session's working directory.
  useEffect(() => {
    if (cwd) {
      noteStartupTrace("writer/session mounted", { cwd, workspaceId });
      void measureStartupTrace("workspace.loadRoot", () => loadRoot(cwd), { cwd });
    }
    return () => resetFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, workspaceCwd]);

  // Once the root listing and persisted preferences arrive, restore the last
  // file for this workspace first, then fall back through plugin previews to
  // the empty state. Runs once per workspace load.
  const root = useFilesStore((s) => s.root);
  const rootLoading = useFilesStore((s) => s.rootLoading);
  const filesCwd = useFilesStore((s) => s.cwd);
  const autoOpenAttemptRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    autoOpenAttemptRef.current = null;
    useContentStore.getState().reset();
    useWebPreviewStore.getState().reset();
    useEditorStore.getState().resetDocument();
    // Put the last document back while the connection is still restoring; the
    // normal auto-open below replaces it with the live file.
    restoreCachedDocument();
  }, [client, workspaceCwd]);
  useEffect(() => {
    if (!cwd || !client || !preferencesHydrated) return;
    if (normalizeWorkspaceCwd(filesCwd ?? "") !== workspaceCwd || rootLoading) return;
    const attemptKey = workspaceCwd;
    if (autoOpenAttemptRef.current === attemptKey) return;
    autoOpenAttemptRef.current = attemptKey;
    let cancelled = false;
    let settled = false;
    const isCurrent = () => {
      const state = useSessionStore.getState();
      return (
        !cancelled &&
        useConnectionStore.getState().client === client &&
        normalizeWorkspaceCwd(state.cwd ?? "") === workspaceCwd &&
        state._restoreGeneration === restoreGeneration
      );
    };

    void (async () => {
      try {
        const pluginContext = createPluginContext(client, cwd, workspaceId, isCurrent);
        const rememberedFile = usePreferencesStore.getState().lastDocumentByCwd[cwd];
        if (rememberedFile) {
          noteStartupTrace("workspace auto-open: remembered file", {
            path: rememberedFile,
          });
          try {
            const opened = await measureStartupTrace(
              "workspace.openRememberedDocument",
              () => openWorkspaceDocument(cwd, rememberedFile, { isCurrent }),
              { path: rememberedFile },
            );
            if (!isCurrent()) return;
            if (opened) return;
          } catch {
            // The file may have been renamed or deleted since the last visit.
            // Continue through plugin previews to the empty state.
          }
        }

        // No remembered document means a fresh workspace (first launch, or a
        // reset). Show the workspace introduction instead of the empty page.
        if (client.kind === "local") {
          try {
            const opened = await openWorkspaceDocument(cwd, "CLACKO.md", { isCurrent });
            if (!isCurrent()) return;
            if (opened) return;
          } catch {
            // A workspace without the document continues to previews.
          }
        }

        const previewPlugins = listPreviewPlugins().filter(
          (plugin) => plugin.scope !== "file" && plugin.listInstances && plugin.open,
        );
        // Each plugin owns discovery. Probe all preview-capable plugins fresh and
        // in parallel; a persisted "none" result must not hide a preview that was
        // generated after the previous visit.
        const candidates = await Promise.all(
          previewPlugins.map(async (plugin) => {
            if (!plugin.listInstances) return { plugin, instances: [] };
            const instances = await discoverPluginInstances(plugin, pluginContext);
            return { plugin, instances };
          }),
        );
        if (!isCurrent()) return;

        const workspaceKey = workspaceId ?? cwd;
        for (const { plugin, instances } of candidates) {
          if (!plugin.open || instances.length === 0) continue;
          const rememberedInstance =
            useContentStore.getState().rememberedInstance(workspaceKey, plugin.id) ??
            rememberedFile;
          const instance =
            instances.find((candidate) => candidate.key === rememberedInstance) ?? instances[0]!;
          noteStartupTrace("workspace auto-open: plugin preview", {
            pluginId: plugin.id,
            instanceKey: instance.key,
          });
          try {
            const opened = await measureStartupTrace(
              `workspace.openPreviewPlugin.${plugin.id}`,
              async () => plugin.open!(pluginContext, instance.target),
              { instanceKey: instance.key },
            );
            if (!isCurrent()) return;
            if (opened === false) {
              useContentStore.getState().reset();
              continue;
            }
            return;
          } catch {
            // A candidate can disappear between discovery and open. Continue to
            // the next plugin rather than locking on the fallback.
            if (isCurrent()) useContentStore.getState().reset();
          }
        }

        if (isCurrent()) {
          useContentStore.getState().reset();
          useEditorStore.getState().showEmptyDocument();
        }
      } catch {
        // Any unexpected failure still leaves a readable page, never a blank
        // WebView with nothing to tap.
        if (isCurrent()) {
          useContentStore.getState().reset();
          useEditorStore.getState().showEmptyDocument();
        }
      } finally {
        settled = true;
      }
    })();
    return () => {
      cancelled = true;
      // If a dependency changed before the attempt settled (including React
      // Strict Mode's setup/cleanup probe), let the next effect retry. A
      // completed attempt stays deduplicated for this workspace identity.
      if (!settled && autoOpenAttemptRef.current === attemptKey) {
        autoOpenAttemptRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceCwd, client, filesCwd, root, rootLoading, preferencesHydrated, restoreGeneration]);

  const { width: screenWidth } = useWindowDimensions();
  const isCompact = screenWidth < COMPACT_BREAKPOINT || isPhonePortraitWeb();
  return (
    <View style={styles.writerContainer}>
      <ToastHost />
      {/* Offscreen, mounted only while a PDF is being read for the agent. */}
      <PdfTextHost />
      {isCompact ? <MobileLayout screenWidth={screenWidth} topInset={insets.top} /> : (
        <View style={styles.splitContainer}>
          <View style={styles.filesPane}>
            <FileTree
              onAddConnection={() =>
                router.push({ pathname: "/writer/settings", params: { add: "1" } })
              }
            />
          </View>
          <View style={styles.editorPane}><ContentPreview /></View>
          <View style={styles.divider} />
          <View style={styles.chatPane}><AgentChatPanel /></View>
        </View>
      )}
    </View>
  );
}

// On narrow screens the panes don't fit side by side, so the document and the
// conversation become two full-width pages in a pager: the header tabs and a
// horizontal swipe move between them, and both stay mounted.
//
// Files and Workspace share one left navigation page sheet. The two pages can be
// tapped or swiped horizontally; Settings stays a separate right-side sheet.
//
// Each page keeps its own scroller; the composer is shared. It sits outside the
// pager so the input stays put while the pages slide, and only its contents
// change: a comment on the file, or a message to the conversation.
function MobileLayout({ screenWidth, topInset }: { screenWidth: number; topInset: number }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const tocOpen = useEditorStore((s) => s.tocOpen);
  // A composer that cannot send says why when tapped, instead of silently
  // swallowing the touch.
  const disabledHint = useComposerStatusHint();
  const activePluginId = useContentStore((state) => state.active.pluginId);
  // A session finishing in another workspace leaves an unread completion mark;
  // the workspaces icon carries a dot so that is visible without opening the
  // workspace sheet first.
  const completedSessions = useAgentActivityStore((s) => s.completedAt);
  const runningSessions = useAgentActivityStore((s) => s.running);
  const activeConnectionId = useConnectionStore((s) => s.activeConnectionId);
  const sessionCwd = useSessionStore((s) => s.cwd);
  const workspaceEmojis = usePreferencesStore((s) => s.workspaceEmojis);
  const activeWorkspaceIcon = activeConnectionId && sessionCwd
    ? workspaceEmojis[workspaceEmojiKey(activeConnectionId, sessionCwd)]
    : undefined;
  const activeWorkspaceDoodle = parseWorkspaceDoodle(activeWorkspaceIcon);
  const dotRing = useTheme().palette.statusDotRing;
  // A session that started running again is showing its breathing icon; its
  // older completion mark must not also leave the header dot on.
  const hasCompletedSession = Object.keys(completedSessions).some(
    (key) => !runningSessions[key],
  );

  // One left sheet holds the workspace list; files live in their own full-page
  // sheet opened from the document header. Settings opens from the right.
  const [navOpen, setNavOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addConnectionOpen, setAddConnectionOpen] = useState(false);
  // "Edit connection" first lists what exists; the chosen one opens the form.
  const [pickingConnection, setPickingConnection] = useState(false);
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const savedConnections = useConnectionStore((state) => state.savedConnections);
  const editingConnection = editingConnectionId
    ? savedConnections.find((entry) => entry.id === editingConnectionId) ?? null
    : null;
  // Current folder path in the single-column files browser.
  const [filesFolder, setFilesFolder] = useState("");
  const liveFilesCwd = useFilesStore((state) => state.cwd);
  const liveFilesRoot = useFilesStore((state) => state.root);
  const apiReady = useLocalApiReady();
  const previewCwd = useFilesStore((state) => state.previewCwd);
  const previewRoot = useFilesStore((state) => state.previewRoot);
  const showingFilesPreview = previewRoot.length > 0 &&
    liveFilesRoot.length === 0 &&
    (!liveFilesCwd || previewCwd === liveFilesCwd);
  const filesCwd = showingFilesPreview ? previewCwd : liveFilesCwd;
  const cachedFiles = useMemo(
    () => showingFilesPreview && filesCwd
      ? previewDirectoryEntries(filesCwd, filesFolder)
      : null,
    [showingFilesPreview, filesCwd, filesFolder, previewRoot],
  );
  const openDocumentPath = useEditorStore((state) => state.documentPath);
  const localBackend = useConnectionStore((state) => state.client?.kind === "local");
  const importClient = useConnectionStore((state) => state.client);
  const canImportFiles = Boolean(importClient?.writeBinaryFile);
  const [filesRefreshToken, setFilesRefreshToken] = useState(0);
  // Imports from outside the app bump this so the open file sheet re-lists.
  const filesRefreshSignal = useFilesStore((state) => state.refreshSignal);
  const fileActions = useLocalFileActions({
    cwd: filesCwd,
    onChanged: () => setFilesRefreshToken((token) => token + 1),
  });

  // Two full-width pages — document and conversation — live side by side in a
  // pager. The header tabs and a horizontal swipe both slide between them, and
  // both stay mounted so a switch never reloads the document or the transcript.
  const [page, setPage] = useState(0);
  // The conversation's session list dims the dock that lives outside the panel.
  const [chatSwitcherOpen, setChatSwitcherOpen] = useState(false);

  const chatSwitcherControl = useRef<(() => void) | null>(null);

  // Both overlays belong to one page: the outline to the document, the session
  // list to the conversation. Changing pages closes the one being left, so its
  // scrim never stays over a composer it no longer explains — the swipe is not
  // blocked behind an overlay, and the panel folds away with it.
  useEffect(() => {
    if (page !== 0) useEditorStore.getState().setTocOpen(false);
    if (page === 0) chatSwitcherControl.current?.();
  }, [page]);

  const pageX = useRef(new Animated.Value(0)).current;
  const tabPillX = pageX.interpolate({
    inputRange: [-screenWidth, 0],
    outputRange: [TAB_TRAVEL, 0],
    extrapolate: "clamp",
  });
  const pageRef = useRef(page);
  pageRef.current = page;

  const folderForOpenDocument = useCallback(
    () =>
      showingFilesPreview || !liveFilesCwd
        ? ""
        : openDocumentPath && openDocumentPath.includes("/")
          ? openDocumentPath.slice(0, openDocumentPath.lastIndexOf("/"))
          : "",
    [liveFilesCwd, openDocumentPath, showingFilesPreview],
  );
  const openFiles = useCallback(() => {
    dismissKeyboard();
    // A document opened from another app may have landed since the last sweep.
    void sweepDocumentInbox();
    // While reconnecting the cached tree only covers folders that were expanded
    // last time, so start at its root instead of an uncached subfolder.
    setFilesFolder(folderForOpenDocument());
    useEditorStore.getState().openFilesSheet();
  }, [folderForOpenDocument]);
  const finishImport = useCallback(async (result: WorkspaceImportResult) => {
    if (result.canceled) return;
    setFilesRefreshToken((token) => token + 1);
    // Importing is a read action: leave the browser and open what arrived,
    // the same way picking a file in the sheet does.
    const first = result.paths[0];
    if (first && liveFilesCwd && await openWorkspaceDocument(liveFilesCwd, first)) {
      useEditorStore.getState().closeFilesSheet();
      useEditorStore.getState().showDocumentView();
    }
    showToast(
      result.imported === 1
        ? t("files.importedOne")
        : t("files.importedMany", { count: result.imported }),
    );
  }, [liveFilesCwd, t]);
  const importFiles = useCallback(async () => {
    if (!liveFilesCwd || !importClient?.writeBinaryFile) return;
    try {
      await finishImport(await importFilesToWorkspace(importClient, liveFilesCwd, filesFolder));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("files.couldNotImport"));
    }
  }, [finishImport, importClient, liveFilesCwd, filesFolder, t]);
  const importPhotos = useCallback(async () => {
    if (!liveFilesCwd || !importClient?.writeBinaryFile) return;
    try {
      await finishImport(await importPhotosToWorkspace(importClient, liveFilesCwd, filesFolder));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("files.couldNotImport"));
    }
  }, [finishImport, importClient, liveFilesCwd, filesFolder, t]);
  // Android hardware back (and any host close request) walks up the folder
  // stack before closing the sheet.
  // The file sheet lives in the editor store so the document header can open
  // it from inside the renderer.
  const filesSheetOpen = useEditorStore((state) => state.filesSheetOpen);
  // The local workspace has no file watcher: while the file sheet is open, its
  // listing is polled so files the agent (or another app) wrote show up.
  const filesSheetWasOpen = useRef(false);
  useEffect(() => {
    const opened = filesSheetOpen && !filesSheetWasOpen.current;
    filesSheetWasOpen.current = filesSheetOpen;
    if (!opened) return;
    void sweepDocumentInbox();
    const folder = folderForOpenDocument();
    setFilesFolder(folder);
    setFilesRefreshToken((token) => token + 1);
  }, [filesSheetOpen, folderForOpenDocument]);

  useEffect(() => {
    if (!filesSheetOpen) return;
    return startVisibilityAwarePoller(
      () => setFilesRefreshToken((token) => token + 1),
      5000,
      { runImmediately: true },
    );
  }, [filesSheetOpen]);
  const closeFiles = useCallback(() => {
    dismissKeyboard();
    useEditorStore.getState().closeFilesSheet();
  }, []);
  const openWorkspaces = useCallback(() => {
    dismissKeyboard();
    setNavOpen(true);
  }, []);
  const closeWorkspaces = useCallback(() => {
    dismissKeyboard();
    setNavOpen(false);
  }, []);

  const goToPage = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(1, next));
    setPage(clamped);
    Animated.timing(pageX, {
      toValue: -clamped * screenWidth,
      duration: 240,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [pageX, screenWidth]);

  const openAgent = useCallback(() => {
    dismissKeyboard();
    goToPage(1);
  }, [goToPage]);
  const closeAgent = useCallback(() => {
    dismissKeyboard();
    goToPage(0);
  }, [goToPage]);
  const showDocument = useCallback(() => {
    dismissKeyboard();
    goToPage(0);
  }, [goToPage]);
  // A document handed over by another app opens itself; bring the document page
  // forward so the reader sees what they just opened.
  const documentViewToken = useEditorStore((state) => state.documentViewToken);
  useEffect(() => {
    if (documentViewToken > 0) showDocument();
  }, [documentViewToken, showDocument]);
  // Choosing a workspace closes the sheet. Files are a separate sheet, opened
  // from the document header, so there is no page to jump to here.
  const handleWorkspaceSwitched = useCallback(() => {
    closeWorkspaces();
  }, [closeWorkspaces]);

  // The empty document page can ask for model configuration. That lives in the
  // built-in connection's form, inside this sheet.
  const settingsRequestToken = useEditorStore((state) => state.settingsRequestToken);
  useEffect(() => {
    if (settingsRequestToken === 0) return;
    const builtIn = savedConnections.find(isBuiltInLocalConnection);
    if (!builtIn) return;
    setAddConnectionOpen(false);
    setPickingConnection(false);
    setEditingConnectionId(builtIn.id);
    setNavOpen(true);
  }, [settingsRequestToken, savedConnections]);

  const navOpenRef = useRef(navOpen);
  navOpenRef.current = navOpen;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const screenWidthRef = useRef(screenWidth);
  screenWidthRef.current = screenWidth;
  const dragPageStartRef = useRef(0);
  const goToPageRef = useRef(goToPage);
  goToPageRef.current = goToPage;

  // A long press is how text selection starts. A drag that begins after one is
  // the reader moving a selection handle, not a page swipe, so the pager must
  // keep its hands off it.
  const touchStartedAtRef = useRef(0);

  const shouldClaimPageSwipe = (_evt: unknown, g: { dx: number; dy: number }) => {
    if (navOpenRef.current || settingsOpenRef.current) return false;
    if (Date.now() - touchStartedAtRef.current > 350) return false;
    return Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5;
  };

  const pageSwipeResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponderCapture: () => {
        touchStartedAtRef.current = Date.now();
        return false;
      },
      onMoveShouldSetPanResponder: shouldClaimPageSwipe,
      onMoveShouldSetPanResponderCapture: shouldClaimPageSwipe,
      onPanResponderGrant: () => {
        pageX.stopAnimation();
        dragPageStartRef.current = -pageRef.current * screenWidthRef.current;
      },
      onPanResponderMove: (_evt, g) => {
        const width = screenWidthRef.current;
        pageX.setValue(Math.min(0, Math.max(-width, dragPageStartRef.current + g.dx)));
      },
      onPanResponderRelease: (_evt, g) => {
        const width = screenWidthRef.current;
        const from = pageRef.current;
        let next = from;
        if (g.dx <= -width * 0.22 || g.vx <= -0.45) next = Math.min(1, from + 1);
        else if (g.dx >= width * 0.22 || g.vx >= 0.45) next = Math.max(0, from - 1);
        goToPageRef.current(next);
      },
      onPanResponderTerminate: () => {
        goToPageRef.current(pageRef.current);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ).current;

  // The dock sits flush at the bottom of the screen as a flat bar (WeChat IM
  // style): a tinted surface band with a thin top divider, no outer rounding
  // or shadow. Only the input pill inside is rounded. The band's own padding
  // handles the safe-area bottom + keyboard lift, so the background color
  // extends all the way to the screen edge. When the keyboard is up it already
  // covers the home-indicator area — drop the safe-area bottom then, so there
  // is no empty gap between the input and the keyboard.
  const keyboardOpen = keyboardInset > 0;
  // With the keyboard up the dock's bottom padding is the visible gap between
  // the pill and the keyboard, so match the 12pt above it.
  const dockPadBottom = keyboardOpen
    ? keyboardInset + THEME.spacing.md
    : Math.max(insets.bottom, THEME.spacing.lg) + THEME.spacing.lg;

  // Plugin ids drive the composer selection: a file-scope plugin ("markdown",
  // "lark-working-copy") gets the comment bubble; the web-preview plugin
  // currently reuses the same embedded composer for the comment chat. The
  // generic layer deliberately looks up the active plugin by id rather than
  // keeping a plugin-shaped discriminator here.
  const activePlugin = getPlugin(activePluginId);
  const activeScope = activePlugin?.kind === "preview" ? activePlugin.scope : null;
  const showBubble = activeScope === "file";
  const showPreviewChat = activeScope === "root" || activeScope === "working-copy";
  const hasInput = showBubble || showPreviewChat;
  // The one dock follows the page: the document page keeps its comment box, the
  // chat page its message input. A local workspace without a key still gets the
  // same input on both pages, disabled with the "not configured" hint, so the
  // two pages never disagree about whether there is somewhere to type.
  const dockVisible = page === 0 ? hasInput : true;
  const navSubpage = addConnectionOpen || pickingConnection || Boolean(editingConnectionId);
  const connectionFormPage = pickingConnection || addConnectionOpen || Boolean(editingConnectionId);
  const navTitle = editingConnectionId
    ? t("workspace.editConnection")
    : addConnectionOpen
      ? t("workspace.addConnection")
      : pickingConnection
        ? t("workspace.manageConnections")
        : t("common.workspace");


  return (
    <View
      style={[
        styles.mobileContainer,
        {
          paddingTop: topInset,
        },
      ]}
      {...pageSwipeResponder.panHandlers}
    >
      <View style={styles.mobileTabBar}>
        <PressableRow
          style={styles.mobileTabAction}
          onPress={openWorkspaces}
          haptic="light"
          accessibilityLabel={
            hasCompletedSession ? t("chat.openWorkspacesFinished") : t("chat.openWorkspaces")
          }
        >
          <View style={styles.workspacesGlyph}>
            {activeWorkspaceDoodle ? (
              <WorkspaceDoodle
                name={activeWorkspaceDoodle}
                size={19}
                color={theme.colors.textSecondary}
              />
            ) : activeWorkspaceIcon ? (
              <Text style={styles.workspacesEmoji}>{activeWorkspaceIcon}</Text>
            ) : (
              <Icon name="grid" size={19} color={theme.colors.textSecondary} />
            )}
            {hasCompletedSession ? (
              <View style={[styles.workspacesDot, { borderColor: dotRing }]} />
            ) : null}
          </View>
        </PressableRow>
        <View style={styles.mobileTabCenter}>
          <View style={styles.mobileTabSegments}>
            <Animated.View
              pointerEvents="none"
              style={[styles.mobileTabPill, { transform: [{ translateX: tabPillX }] }]}
            />
            <PressableRow
              style={styles.mobileTab}
              onPress={() => goToPage(0)}
              haptic="light"
              accessibilityLabel={t("chat.showDocument")}
            >
              <Icon
                name="file"
                size={17}
                color={page === 0 ? theme.colors.text : theme.colors.textSecondary}
              />
            </PressableRow>
            <PressableRow
              style={styles.mobileTab}
              onPress={() => goToPage(1)}
              haptic="light"
              accessibilityLabel={t("chat.showChat")}
            >
              <Icon
                name="chat-bubble"
                size={17}
                color={page === 1 ? theme.colors.text : theme.colors.textSecondary}
              />
            </PressableRow>
          </View>
        </View>
        <PressableRow
          style={styles.mobileTabAction}
          onPress={() => {
            dismissKeyboard();
            setSettingsOpen(true);
          }}
          haptic="light"
          accessibilityLabel={t("common.me")}
        >
          <Icon name="user" size={19} color={theme.colors.textSecondary} />
        </PressableRow>
      </View>

      <Animated.View
        style={[styles.pager, { width: screenWidth * 2, transform: [{ translateX: pageX }] }]}
      >
        <View style={[styles.page, { width: screenWidth }]}>
          <View style={styles.pageFill}>
            <ContentPreview
              hideHeader
              hideInlineCommentBar
              onRequestFiles={openFiles}
              onRequestWorkspaces={openWorkspaces}
              onRequestAgent={openAgent}
              active
            />
          </View>
        </View>
        <View style={[styles.page, { width: screenWidth }]}>
          <View style={styles.pageFill}>
            <AgentChatPanel
              showInput={false}
              avoidKeyboard={false}
              showHeader={false}
              active={page === 1}
              onRequestClose={closeAgent}
              onSwitcherOpenChange={setChatSwitcherOpen}
              switcherControl={chatSwitcherControl}
            />
          </View>
        </View>
      </Animated.View>

      {/* One composer for both pages, outside the pager: the input stays where
          it is while the pages slide past it. Only what it sends changes — a
          comment on the file on the document page, a message on the chat page.
          Without a model key the same box stays put, disabled with the setup
          hint, instead of disappearing on the chat page. */}
      {dockVisible ? (
        <View
          nativeID={page === 0 ? "clacko-document-composer" : "clacko-agent-composer"}
          style={[
            styles.composerDock,
            { paddingBottom: dockPadBottom, paddingRight: THEME.spacing.xl },
          ]}
        >
          <SharedComposer page={page} insetX={THEME.spacing.xl} />
          {/* Same bar on both pages: the comment and the chat message go to the
              same session, so the model and thinking choice belongs here too.
              Without a local key there is no model to choose, so it stays away. */}
          {localBackend && !apiReady ? null : <ComposerModelBar />}
          <DisabledComposerHint hint={disabledHint} />
          {tocOpen ? (
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => useEditorStore.getState().setTocOpen(false)}
              accessibilityRole="button"
              accessibilityLabel={t("chat.closeOutline")}
            >
              <View style={styles.dockScrim} />
            </Pressable>
          ) : null}
          {page === 1 && chatSwitcherOpen ? (
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => chatSwitcherControl.current?.()}
              accessibilityRole="button"
              accessibilityLabel={t("chat.closeSessionList")}
            >
              <View style={styles.dockScrim} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* The left sheet is the workspace list. */}
      <Modal
        visible={navOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        allowSwipeDismissal
        onRequestClose={closeWorkspaces}
        onDismiss={() => {
          setAddConnectionOpen(false);
          setPickingConnection(false);
          setEditingConnectionId(null);
          setNavOpen(false);
        }}
      >
        {navOpen ? (
          <View
            style={[
              styles.pageSheet,
              connectionFormPage && styles.connectionPickerPage,
              { paddingBottom: insets.bottom },
            ]}
          >
            <View
              style={[
                styles.pageSheetHeader,
                navSubpage ? null : styles.pageSheetHeaderFlush,
                connectionFormPage && styles.connectionPickerHeader,
              ]}
            >
              {navSubpage ? (
                <PressableRow
                  style={styles.pageSheetClose}
                  onPress={() => {
                    if (editingConnectionId) {
                      setEditingConnectionId(null);
                      return;
                    }
                    if (addConnectionOpen) {
                      setAddConnectionOpen(false);
                      return;
                    }
                    setPickingConnection(false);
                  }}
                  haptic="light"
                  accessibilityLabel={t("workspace.backToWorkspaces")}
                >
                  <Icon name="chevron-left" size={20} color={theme.colors.text} />
                </PressableRow>
              ) : (
                <View style={styles.pageSheetClose} />
              )}
              <Text style={styles.sheetTitle} numberOfLines={1}>{navTitle}</Text>
              <PressableRow
                style={styles.pageSheetClose}
                onPress={closeWorkspaces}
                haptic="light"
                accessibilityLabel={t("chat.closeWorkspace")}
              >
                <Icon name="close" size={18} color={theme.colors.textSecondary} />
              </PressableRow>
            </View>

            <View style={styles.navBody}>
              {navSubpage ? (
                editingConnection ? (
                  <ScrollView
                    style={styles.sheetScroll}
                    contentContainerStyle={styles.connectionFormContent}
                    keyboardShouldPersistTaps="handled"
                    automaticallyAdjustKeyboardInsets
                  >
                    <ConnectionForm
                      editing={editingConnection}
                      onSaved={() => setEditingConnectionId(null)}
                    />
                  </ScrollView>
                ) : addConnectionOpen ? (
                  <ScrollView
                    style={styles.sheetScroll}
                    contentContainerStyle={styles.connectionFormContent}
                    keyboardShouldPersistTaps="handled"
                    automaticallyAdjustKeyboardInsets
                  >
                    <ConnectionForm
                      onConnected={() => {
                        setAddConnectionOpen(false);
                        setPickingConnection(false);
                        closeWorkspaces();
                      }}
                    />
                  </ScrollView>
                ) : pickingConnection ? (
                  <ScrollView
                    style={styles.sheetScroll}
                    contentContainerStyle={styles.connectionPickerContent}
                    keyboardShouldPersistTaps="handled"
                  >
                    <PressableRow
                      style={[styles.connectionPickerRow, styles.connectionPickerNewRow]}
                      haptic="light"
                      scale={false}
                      onPress={() => setAddConnectionOpen(true)}
                      accessibilityRole="button"
                      accessibilityLabel={t("workspace.addConnection")}
                    >
                      <View style={styles.connectionPickerBody}>
                        <Text
                          style={[styles.connectionPickerName, styles.connectionPickerNewName]}
                          numberOfLines={1}
                        >
                          {t("workspace.addConnection")}
                        </Text>
                      </View>
                      <Icon name="plus" size={16} color={theme.colors.primary} />
                    </PressableRow>
                    {savedConnections.map((entry) => {
                      const name = isBuiltInLocalConnection(entry)
                        ? "Clacko"
                        : entry.alias?.trim() || entry.label;
                      const kind = isBuiltInLocalConnection(entry)
                        ? t("connection.builtIn")
                        : entry.mode === "opencode"
                          ? "OpenCode"
                          : entry.mode === "relay" || entry.mode === "direct"
                            ? "Paseo"
                            : entry.label;
                      return (
                        <PressableRow
                          key={entry.id}
                          style={styles.connectionPickerRow}
                          haptic="light"
                          scale={false}
                          onPress={() => {
                            // Keep the list underneath: the form's back arrow
                            // returns here, not to the workspace page.
                            setEditingConnectionId(entry.id);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={name}
                        >
                          <View style={styles.connectionPickerBody}>
                            <Text style={styles.connectionPickerName} numberOfLines={1}>
                              {name}
                            </Text>
                            <Text style={styles.connectionPickerKind} numberOfLines={1}>
                              {kind}
                            </Text>
                          </View>
                          <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
                        </PressableRow>
                      );
                    })}
                  </ScrollView>
                ) : null
              ) : (
                <FileTree
                  mode="workspaces"
                  showHeader={false}
                  onAddConnection={() => setAddConnectionOpen(true)}
                  onEditConnection={(connectionId) => setEditingConnectionId(connectionId)}
                  bottomInset={insets.bottom}
                  onChooseConnection={() => setPickingConnection(true)}
                  onWorkspaceSwitched={handleWorkspaceSwitched}
                  onFileOpened={() => {
                    closeWorkspaces();
                    showDocument();
                  }}
                />
              )}
            </View>
            <ToastHost />
          </View>
        ) : null}
      </Modal>

      <Modal
        visible={settingsOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        allowSwipeDismissal
        onRequestClose={() => setSettingsOpen(false)}
        onDismiss={() => setSettingsOpen(false)}
      >
        <View style={[styles.pageSheet, { paddingBottom: insets.bottom }]}>
          <View style={styles.pageSheetHeader}>
            <View style={styles.pageSheetClose} />
            <Text style={styles.sheetTitle}>{t("common.settings")}</Text>
            <PressableRow
              style={styles.pageSheetClose}
              onPress={() => setSettingsOpen(false)}
              haptic="light"
              accessibilityLabel={t("common.close")}
            >
              <Icon name="close" size={18} color={theme.colors.textSecondary} />
            </PressableRow>
          </View>
          <SettingsTabsPane
            visible={settingsOpen}
            onSessionOpened={() => {
              setSettingsOpen(false);
              goToPage(1);
            }}
          />
          <ToastHost />
        </View>
      </Modal>

      {/* Files open as a half sheet from the document header, so browsing
          never goes through the workspace list. */}
      <HalfSheet
        visible={filesSheetOpen}
        title={t("common.files")}
        onClose={closeFiles}
        heightRatio={0.6}
        scrollable={false}
      >
    <View style={styles.filesPaneContent}>
          {fileActions.canCreateFolder || (canImportFiles && liveFilesCwd) ? (
            <View style={styles.filesToolbar}>
              {fileActions.canCreateFolder ? (
                <PressableRow
                  style={styles.filesPill}
                  onPress={() => fileActions.openNewFolder(filesFolder)}
                  haptic="light"
                  scale={false}
                  accessibilityRole="button"
                  accessibilityLabel={t("files.newFolder")}
                >
                  <Icon name="plus" size={13} color={theme.colors.textSecondary} />
                  <Text style={styles.filesPillText}>{t("files.newFolder")}</Text>
                </PressableRow>
              ) : null}
              {canImportFiles && liveFilesCwd ? (
                <ImportDropdown onFiles={importFiles} onPhotos={importPhotos} />
              ) : null}
            </View>
          ) : null}
          <View style={styles.filesBody}>
            <SidebarPreviewSlots
              onOpened={() => {
                closeFiles();
                showDocument();
              }}
            />
            {filesCwd ? (
              <DirectoryColumn
                cwd={filesCwd}
                path={filesFolder}
                cachedEntries={cachedFiles}
                activePath={openDocumentPath}
                refreshToken={filesRefreshToken + filesRefreshSignal}
                canManage={fileActions.canManage}
                onEntryLongPress={fileActions.openMenu}
                dialogs={fileActions.dialogs}
                onNavigate={setFilesFolder}
                onOpenFile={async (path) => {
                  await openWorkspaceDocument(filesCwd, path);
                  closeFiles();
                  showDocument();
                }}
              />
            ) : null}
          </View>
        </View>

      </HalfSheet>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  writerContainer: { flex: 1, backgroundColor: theme.colors.background },
  splitContainer: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  filesPane: {
    width: 240,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
  },
  editorPane: {
    flex: 3,
    minWidth: 0,
  },
  divider: {
    width: 1,
    backgroundColor: theme.colors.border,
  },
  chatPane: {
    flex: 2,
    minWidth: 0,
  },
  mobileContainer: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  mobileTabBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 44,
    paddingHorizontal: 0,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    zIndex: 40,
  },
  mobileTabAction: {
    width: 40,
    height: 34,
    marginHorizontal: THEME.spacing.xs,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  workspacesGlyph: {
    width: 21,
    height: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  workspacesEmoji: {
    fontSize: 16,
    lineHeight: 21,
    textAlign: "center",
    includeFontPadding: false,
  },
  workspacesDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.success,
    borderWidth: 1,
  },
  mobileTabCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  mobileTabSegments: {
    width: TAB_TRACK_WIDTH,
    flexDirection: "row",
    gap: 2,
    padding: 2,
    borderRadius: 11,
    backgroundColor: theme.colors.track,
  },
  mobileTab: {
    flex: 1,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    overflow: "hidden",
  },
  mobileTabPill: {
    position: "absolute",
    top: TAB_PADDING,
    left: TAB_PADDING,
    width: TAB_WIDTH,
    height: 30,
    borderRadius: 9,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.05,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  pager: {
    flex: 1,
    flexDirection: "row",
  },
  page: {
    minWidth: 0,
  },
  pageFill: {
    flex: 1,
    minHeight: 0,
  },
  // Flat IM-style composer bar flush with the screen bottom: a tinted surface
  // band, no divider line. The input pill inside is the only rounded
  // affordance. Horizontal padding keeps the pill inset from the edges; the
  // band's background extends to the screen edge so there's no "card" gap.
  composerDock: {
    backgroundColor: theme.colors.background,
    paddingHorizontal: THEME.spacing.xl,
    paddingTop: THEME.spacing.md,
  },
  navBody: {
    flex: 1,
    minHeight: 0,
  },
  navPager: {
    flex: 1,
  },
  navPagerContent: {
    height: "100%",
  },
  navPage: {
    height: "100%",
  },
  filesPaneContent: {
    flex: 1,
    minHeight: 0,
  },
  filesToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: THEME.spacing.xl,
    paddingVertical: THEME.spacing.sm,
    backgroundColor: theme.colors.surface,
    zIndex: 20,
  },
  filesPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  filesPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  filesBody: {
    flex: 1,
    minWidth: 0,
  },
  dockScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: theme.colors.overlaySoft,
  },
  pageSheet: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  pageSheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  pageSheetClose: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: THEME.radii.md,
  },
  pageSheetHeaderFlush: {
    borderBottomWidth: 0,
  },
  filesHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  sheetTabRow: {
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  sheetTabs: {
    flexDirection: "row",
    gap: 2,
    padding: 2,
    borderRadius: 11,
    backgroundColor: theme.colors.track,
  },
  sheetTab: {
    flex: 1,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    overflow: "hidden",
  },
  sheetTabPill: {
    position: "absolute",
    top: 2,
    left: 2,
    height: 30,
    borderRadius: 9,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.05,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  sheetTabLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  sheetTabLabelActive: {
    color: theme.colors.text,
  },
  sheetScroll: {
    flex: 1,
  },
  // Grouped-list look for managing connections: a grey page with white cards,
  // so the list reads as separate cards rather than rows on the same surface.
  connectionPickerPage: {
    backgroundColor: theme.colors.surface,
  },
  connectionPickerHeader: {
    backgroundColor: theme.colors.surface,
  },
  connectionPickerContent: {
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.xl,
    gap: 8,
  },
  connectionPickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.chatAssistantBubble,
  },
  // "New connection" is an action, not a saved server: dashed outline and
  // accent colour set it apart from the white connection cards.
  connectionPickerNewRow: {
    borderStyle: "dashed",
    borderColor: theme.colors.primary,
    backgroundColor: "transparent",
  },
  connectionPickerNewName: {
    color: theme.colors.primary,
  },
  connectionPickerBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  connectionPickerName: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
  },
  connectionPickerKind: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  connectionFormContent: {
    flexGrow: 1,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.lg,
    paddingBottom: THEME.spacing.xxl,
    backgroundColor: theme.colors.surface,
  },
  sheetTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
});

import { createPluginContext } from "../../src/content/plugin-context";
import { hapticTap } from "../../src/components/PressableRow";
import { CompactSwitch } from "../../src/components/CompactSwitch";
import { showToast, ToastHost } from "../../src/components/Toast";
import {
  importFilesToWorkspace,
  importPhotosToWorkspace,
  type WorkspaceImportResult,
} from "../../src/editor/import-file";
import { SettingsTabsPane } from "../../src/settings/SettingsTabsPane";
import { ConnectionForm } from "../../src/settings/ConnectionForm";
import { ApiKeyForm } from "../../src/settings/ApiKeyForm";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  View,
  Text,
  Pressable,
  Modal,
  StyleSheet,
  Animated,
  Easing,
  BackHandler,
  Platform,
  PanResponder,
  ScrollView,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { THEME } from "../../src/styles/theme";
import { useTheme, useThemedStyles, ThemeDefinition } from "../../src/styles/use-appearance";
import { AgentChatPanel } from "../../src/agent/AgentChatPanel";
import { ComposerModelBar } from "../../src/agent/ModelSwitcher";
import { useComposerStatusHint } from "../../src/components/ComposerField";
import { Icon } from "../../src/components/Icon";
import { ImportDropdown } from "../../src/components/ImportDropdown";
import { PressableRow } from "../../src/components/PressableRow";
import { RingSpinner } from "../../src/components/RingSpinner";
import { ContentPreview } from "../../src/content/ContentPreview";
import { ActivityStrip } from "../../src/content/ContentActivityBanner";
import { RestoreFileStrip } from "../../src/content/RestoreFileStrip";
import type { WriterBackend } from "../../src/backend";
import { GitFolioView } from "../../src/folio/GitFolioView";
import { localProviderPreset } from "../../src/backend/local/presets";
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
import { agentActivityKey, useAgentActivityStore } from "../../src/stores/agent-activity-store";
import { useWriterOpeningStore } from "../../src/stores/writer-opening-store";
import { restoreCachedDocument } from "../../src/stores/document-cache-store";
import { sweepDocumentInbox } from "../../src/storage/sweep-document-inbox";
import { useI18n } from "../../src/i18n";
import { normalizeWorkspaceCwd } from "../../src/stores/workspace-session-key";
import { useEditorStore } from "../../src/stores/editor-store";
import { previewDirectoryEntries, useFilesStore } from "../../src/stores/files-store";
import { usePreferencesStore } from "../../src/stores/preferences-store";
import { useKeyboardInset } from "../../src/hooks/use-keyboard-inset";
import { useCompactLayout } from "../../src/hooks/use-compact-layout";
import { useRouter } from "expo-router";
import { useContentStore } from "../../src/content/content-store";

import { useFolioStore } from "../../src/folio/folio-store";
import { FolioCard, FolioPillBar } from "../../src/folio/FolioSurface";
import { FolioHeader } from "../../src/folio/FolioHeader";
import { AddFolioDialog } from "../../src/folio/AddFolioDialog";
import { FOLIO_CREATION_GUIDE, folioAgentContext } from "../../src/folio/folio-guide";
import { clientFolioContext, readFolioManifest } from "../../src/folio/folio-repo";
import { useLeftNavStore } from "../../src/folio/left-nav-store";
import { getPlugin, listPreviewPlugins } from "../../src/plugins";
import { discoverPluginInstances } from "../../src/plugins/plugin-instance-cache";
import { measureStartupTrace, noteStartupTrace } from "../../src/utils/startup-trace";
import { dismissKeyboard } from "../../src/utils/dismiss-keyboard";
import { startVisibilityAwarePoller } from "../../src/utils/visibility-poller";
import { PdfTextHost } from "../../src/components/PdfTextHost";

// Main Files/Chat segments: fixed width so the selection pill can slide with
// the pager instead of snapping when the page settles.
const TAB_TRACK_WIDTH = 220;
const TAB_PADDING = 2;
const TAB_GAP = 2;
const TAB_WIDTH = (TAB_TRACK_WIDTH - TAB_PADDING * 2 - TAB_GAP) / 2;
const TAB_TRAVEL = TAB_WIDTH + TAB_GAP;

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

const GIT_FOLIO_ID = "@git";

async function workspaceHasGit(client: WriterBackend, cwd: string): Promise<boolean> {
  try {
    const directory = await client.listDirectory(cwd, "");
    return directory.entries.some((entry) => entry.name === ".git");
  } catch {
    return false;
  }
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
  const sessionKind = useSessionStore((state) => state.kind);
  const sessionBotId = useSessionStore((state) => state.botId);
  const restoreGeneration = useSessionStore((state) => state._restoreGeneration);
  const preferencesHydrated = usePreferencesStore((state) => state.hasHydrated);
  const loadRoot = useFilesStore((state) => state.loadRoot);
  const resetFiles = useFilesStore((state) => state.reset);
  const previousConnectionStatus = useRef(connectionStatus);
  const restoreRequested = useRef(false);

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

  // Every workspace root can hold Folios (Folios/<id>/): local personal uses
  // Documents/Folios, remote workspaces their own root. Refresh when the
  // workspace/connection changes and poll while visible.
  useLayoutEffect(() => {
    if (!client || !cwd) return;
    const store = useFolioStore.getState();
    if (store.cwd !== cwd) store.reset();
    void store.refresh(client, cwd);
    if (useFolioStore.getState().activeId) void useFolioStore.getState().reloadActive();
  }, [client, cwd]);

  useEffect(() => {
    if (!client || !cwd) return;
    return startVisibilityAwarePoller(
      () => {
        void useFolioStore.getState().refresh(client, cwd);
        if (useFolioStore.getState().activeId) void useFolioStore.getState().reloadActive();
      },
      3000,
    );
  }, [client, cwd]);
  useLayoutEffect(() => {
    useLeftNavStore.getState().setNav("folios");
  }, [client, workspaceCwd]);

  // Once the root listing and persisted preferences arrive, restore the last
  // file for this workspace first, then fall back through plugin previews to
  // the empty state. Runs once per workspace load.
  const filesCwd = useFilesStore((s) => s.cwd);
  const autoOpenAttemptRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    autoOpenAttemptRef.current = null;
    useContentStore.getState().reset();
    useEditorStore.getState().resetDocument();
    // Put the last document back while the connection is still restoring; the
    // normal auto-open below replaces it with the live file.
    restoreCachedDocument();
  }, [client, workspaceCwd]);
  // Switching between personal bots keeps the same workspace root, so the
  // workspace-change effect above does not run: clear the previous bot's
  // document here so the Folios surface shows at once. The active Folio is
  // independent of the bot and stays selected.
  useLayoutEffect(() => {
    if (sessionKind !== "personal" || !sessionBotId) return;
    autoOpenAttemptRef.current = null;
    useContentStore.getState().reset();
    useEditorStore.getState().showEmptyDocument();
    useEditorStore.getState().restoreDocument();
  }, [sessionKind, sessionBotId]);
  useEffect(() => {
    if (!cwd || !client || !preferencesHydrated) return;
    if (opening) return;
    if (normalizeWorkspaceCwd(filesCwd ?? "") !== workspaceCwd) return;
    // A personal bot switch keeps the same workspace root but is a fresh
    // attempt: the new bot's canvas/document is what should open.
    const attemptKey = sessionKind === "personal" && sessionBotId
      ? `${workspaceCwd} personal ${sessionBotId}`
      : workspaceCwd;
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
        // Restore the last selected Folio pill for this workspace first: it is
        // a real "last visited" object, ahead of the stale remembered file.
        const lastFolioId = usePreferencesStore.getState().lastFolioByCwd?.[cwd];
        if (lastFolioId) {
          try {
            if (lastFolioId === GIT_FOLIO_ID) {
              const git = await workspaceHasGit(client, cwd);
              if (!isCurrent()) return;
              if (git) {
                noteStartupTrace("workspace auto-open: git");
                usePreferencesStore.getState().clearLastDocument(cwd);
                useContentStore.getState().reset();
                useEditorStore.getState().showEmptyDocument();
                useEditorStore.getState().restoreDocument();
                useLeftNavStore.getState().setNav("git");
                return;
              }
            } else {
              const manifest = await readFolioManifest(
                clientFolioContext(client, cwd),
                lastFolioId,
              );
              if (!isCurrent()) return;
              if (manifest) {
                noteStartupTrace("workspace auto-open: folio", { folioId: manifest.id });
                usePreferencesStore.getState().clearLastDocument(cwd);
                useContentStore.getState().reset();
                useEditorStore.getState().showEmptyDocument();
                useEditorStore.getState().restoreDocument();
                useLeftNavStore.getState().setNav("folios");
                void useFolioStore.getState().open(cwd, manifest.id);
                return;
              }
            }
          } catch {
            // The Folio may have been deleted; fall through to the file flow.
          }
        }

        // Local personal sessions open on the Folios library (the left tab
        // home), ahead of any remembered document or workspace preview. Folios
        // are independent of the bot, so switching bots does not reopen one.
        if (sessionKind === "personal" && client.kind === "local") {
          noteStartupTrace("workspace auto-open: folios");
          useContentStore.getState().reset();
          useEditorStore.getState().showEmptyDocument();
          useEditorStore.getState().restoreDocument();
          return;
        }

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
            if (opened) {
              useLeftNavStore.getState().setNav("doc");
              return;
            }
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
            if (opened) {
              useLeftNavStore.getState().setNav("doc");
              return;
            }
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
            useLeftNavStore.getState().setNav("doc");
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
  }, [workspaceCwd, client, filesCwd, preferencesHydrated, restoreGeneration, sessionKind, sessionBotId, opening]);

  const { width: screenWidth } = useWindowDimensions();
  const isCompact = useCompactLayout();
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
  // A composer that cannot send says why when tapped, instead of silently
  // swallowing the touch.
  const disabledHint = useComposerStatusHint();
  const activePluginId = useContentStore((state) => state.active.pluginId);
  const chromeHidden = useEditorStore((state) => state.documentChromeHidden);
  // A session finishing in another workspace leaves an unread completion mark;
  // the workspaces icon carries a dot so that is visible without opening the
  // workspace sheet first.
  const completedSessions = useAgentActivityStore((s) => s.completedAt);
  const runningSessions = useAgentActivityStore((s) => s.running);
  const activeConnectionId = useConnectionStore((s) => s.activeConnectionId);
  const activeAgentId = useSessionStore((s) => s.agentId);
  const dotRing = useTheme().palette.statusDotRing;
  // A session that started running again is showing its breathing icon; its
  // older completion mark must not also leave the header dot on.
  const activeSessionKey = activeConnectionId && activeAgentId
    ? agentActivityKey(activeConnectionId, activeAgentId)
    : null;
  const hasCompletedSession = Object.keys(completedSessions).some(
    (key) => key !== activeSessionKey && !runningSessions[key],
  );

  // One left sheet holds the workspace list; files live in their own full-page
  // sheet opened from the document header. Settings opens from the right.
  const [navOpen, setNavOpen] = useState(false);
  const pendingWorkspaceSwitchRef = useRef<(() => void) | null>(null);
  const pendingWorkspaceSwitchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runPendingWorkspaceSwitch = useCallback(() => {
    if (pendingWorkspaceSwitchTimer.current) {
      clearTimeout(pendingWorkspaceSwitchTimer.current);
      pendingWorkspaceSwitchTimer.current = null;
    }
    const pending = pendingWorkspaceSwitchRef.current;
    pendingWorkspaceSwitchRef.current = null;
    pending?.();
  }, []);
  const scheduleWorkspaceSwitch = useCallback((run: () => void) => {
    pendingWorkspaceSwitchRef.current = run;
    if (pendingWorkspaceSwitchTimer.current) clearTimeout(pendingWorkspaceSwitchTimer.current);
    // Start the open while the sheet is already sliding away, so the new
    // session is ready by the time the sheet is gone. Waiting for onDismiss
    // added the whole dismissal animation to the perceived switch; 180ms is
    // enough for the dismissal to get going without the two competing.
    pendingWorkspaceSwitchTimer.current = setTimeout(runPendingWorkspaceSwitch, 180);
  }, [runPendingWorkspaceSwitch]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addConnectionOpen, setAddConnectionOpen] = useState(false);
  // "Edit connection" first lists what exists; the chosen one opens the form.
  const [pickingConnection, setPickingConnection] = useState(false);
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  // A single model API key on the built-in local connection; null index adds one.
  const [apiKeyEditor, setApiKeyEditor] = useState<{ index: number | null } | null>(null);
  // Optimistic switch states so rows respond on tap while connect/reconfigure settles.
  const [apiKeyToggles, setApiKeyToggles] = useState<Record<number, boolean>>({});
  const [remoteToggles, setRemoteToggles] = useState<Record<string, boolean>>({});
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
  const documentMinimized = useEditorStore((state) => state.documentMinimized);
  const documentTitle = useEditorStore((state) => state.documentTitle);
  const documentContent = useEditorStore((state) => state.content);
  const sessionKind = useSessionStore((state) => state.kind);
  const connectionClient = useConnectionStore((state) => state.client);
  const localBackend = connectionClient?.kind === "local";
  const localPersonal = localBackend && sessionKind === "personal";
  const showFolios = Boolean(connectionClient && filesCwd);
  const folios = useFolioStore((state) => state.folios);
  const folioLoaded = useFolioStore((state) => state.loaded);
  const folioError = useFolioStore((state) => state.error);
  const folioActiveId = useFolioStore((state) => state.activeId);
  const folioSnapshot = useFolioStore((state) => state.snapshot);
  const folioTitle = useFolioStore((state) => state.title);
  const folioChrome = useFolioStore((state) => state.chrome);
  const [hasGit, setHasGit] = useState(false);
  useEffect(() => {
    if (!connectionClient || !filesCwd) {
      setHasGit(false);
      return;
    }
    let cancelled = false;
    void workspaceHasGit(connectionClient, filesCwd).then((git) => {
      if (!cancelled) setHasGit(git);
    });
    return () => {
      cancelled = true;
    };
  }, [connectionClient, filesCwd]);
  // Left tab: the Folios library/Folio, Files browser, or an opened file Folio.
  // Files and Folios are two entries into the same Folio surface; a file
  // viewer is a Folio backed by that file. Every workspace root can have
  // Folios (Folios/<id>/); when there are none, the left tab starts in Files.
  const folioNav = useLeftNavStore((state) => state.nav);
  const setFolioNav = useLeftNavStore((state) => state.setNav);
  const importClient = connectionClient;
  const canImportFiles = Boolean(importClient?.writeBinaryFile);
  const [filesRefreshToken, setFilesRefreshToken] = useState(0);
  const [addFolioOpen, setAddFolioOpen] = useState(false);
  useEffect(() => {
    setFilesFolder("");
  }, [connectionClient, filesCwd]);
  // Imports from outside the app bump this so the open file sheet re-lists.
  const filesRefreshSignal = useFilesStore((state) => state.refreshSignal);
  const fileActions = useLocalFileActions({
    cwd: filesCwd,
    onChanged: () => setFilesRefreshToken((token) => token + 1),
  });

  const opening = useWriterOpeningStore((state) => state.opening);
  const openingError = useWriterOpeningStore((state) => state.error);
  const openingTarget = useWriterOpeningStore((state) => state.target);
  const openingErrorForActive =
    openingError &&
    (!openingTarget?.connectionId || openingTarget.connectionId === activeConnectionId)
      ? openingError
      : null;
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const connectionStatus = useActiveConnectionStatus();
  // The document page doubles as the workspace "desktop": with no document
  // open it shows the file browser directly (from the very first frame);
  // minimizing a document brings the same browser up over the still-mounted
  // renderer.
  const documentPageEmpty =
    (activePluginId === "markdown" || activePluginId === "lark-working-copy") &&
    !openDocumentPath &&
    documentContent.trim().length === 0;
  const browserVisible = documentMinimized || documentPageEmpty || folioNav === "files";

  // Two full-width pages — document and conversation — live side by side in a
  // pager. The header tabs and a horizontal swipe both slide between them, and
  // both stay mounted so a switch never reloads the document or the transcript.
  // Both overlays belong to one page: the outline to the document, the session
  // list to the conversation. Changing pages closes the one being left, so its
  // panel folds away with it and the swipe is never blocked behind an overlay.
  const [page, setPage] = useState(0);

  const chatSwitcherControl = useRef<(() => void) | null>(null);
  const [chatSessionsOpen, setChatSessionsOpen] = useState(false);
  const [chatSessionTitle, setChatSessionTitle] = useState("");
  const handleChatSessionListChange = useCallback((open: boolean, title: string) => {
    setChatSessionsOpen(open);
    setChatSessionTitle(title);
  }, []);

  // Leaving the document page folds its outline away and disarms its
  // scroll-fade; the chat page keeps its own state (session list / details
  // panel) across a page switch. Returning to the document page re-arms with a
  // fresh scroll baseline, so an off-screen WebView's stray events can never
  // make the chat chrome translucent.
  useEffect(() => {
    useEditorStore.getState().setDocumentChromeArmed(page === 0);
    if (page !== 0) {
      useEditorStore.getState().setTocOpen(false);
    }
  }, [page]);
  // Top tabs and composer dock fade to translucent while the document scrolls
  // (either direction) and return to full opacity when touched.
  const chromeOpacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.timing(chromeOpacity, {
      toValue: chromeHidden ? 0.15 : 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [chromeHidden, chromeOpacity]);
  const revealChrome = useCallback(() => {
    useEditorStore.getState().revealDocumentChrome();
  }, []);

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
    useEditorStore.getState().minimizeDocument();
  }, [folderForOpenDocument]);
  const finishImport = useCallback(async (result: WorkspaceImportResult) => {
    if (result.canceled) return;
    setFilesRefreshToken((token) => token + 1);
    // Importing is a read action: leave the browser and open what arrived,
    // the same way picking a file does.
    const first = result.paths[0];
    if (first && liveFilesCwd && await openWorkspaceDocument(liveFilesCwd, first)) {
      useEditorStore.getState().restoreDocument();
      setFolioNav("doc");
      useEditorStore.getState().showDocumentView();
    }
    showToast(
      result.imported === 1
        ? t("files.importedOne")
        : t("files.importedMany", { count: result.imported }),
    );
  }, [liveFilesCwd, t, showFolios]);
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
  // The local workspace has no file watcher: while the file browser is on
  // screen, its listing is polled so files the agent (or another app) wrote
  // show up.
  const browserWasVisible = useRef(false);
  useEffect(() => {
    const opened = browserVisible && !browserWasVisible.current;
    browserWasVisible.current = browserVisible;
    if (!opened) return;
    void sweepDocumentInbox();
    // The Folios flow manages its own Files folder (root from a Folio, same
    // folder back from a file); the classic overlay follows the open document.
    if (!showFolios) setFilesFolder(folderForOpenDocument());
    setFilesRefreshToken((token) => token + 1);
  }, [browserVisible, folderForOpenDocument, showFolios]);

  useEffect(() => {
    if (!browserVisible) return;
    return startVisibilityAwarePoller(
      () => setFilesRefreshToken((token) => token + 1),
      5000,
      { runImmediately: true },
    );
  }, [browserVisible]);

  // Android hardware back walks up the folder stack in the file browser first,
  // then restores the minimized document, then leaves the browser alone.
  useEffect(() => {
    if (Platform.OS !== "android" || !browserVisible) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (pageRef.current !== 0) return false;
      if (filesFolder) {
        setFilesFolder(
          filesFolder.includes("/") ? filesFolder.slice(0, filesFolder.lastIndexOf("/")) : "",
        );
        return true;
      }
      if (documentMinimized) {
        useEditorStore.getState().restoreDocument();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [browserVisible, documentMinimized, filesFolder]);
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
  // The live agent strip inside a document card asks for the conversation page
  // through the store so every renderer shares one path without prop drilling.
  const agentPageToken = useEditorStore((state) => state.agentPageToken);
  useEffect(() => {
    if (agentPageToken > 0) openAgent();
  }, [agentPageToken, openAgent]);
  const closeAgent = useCallback(() => {
    dismissKeyboard();
    goToPage(0);
  }, [goToPage]);
  const showDocument = useCallback(() => {
    dismissKeyboard();
    goToPage(0);
  }, [goToPage]);
  // Pills switch the left tab between the built-in Files Folio, each custom
  // Folio, and a final "new Folio" entry. Opening a file keeps the Files pill
  // selected and shows the file viewer below.
  const previousPillViewRef = useRef<{ nav: "files" | "folios"; folioId: string | null }>({
    nav: "files",
    folioId: null,
  });
  const openFolio = useCallback((folioId: string) => {
    dismissKeyboard();
    const cwd = filesCwd ?? useFolioStore.getState().cwd;
    if (!cwd) return;
    if (folioNav === "folios" && folioActiveId && folioActiveId !== folioId) {
      previousPillViewRef.current = { nav: "folios", folioId: folioActiveId };
    } else if (folioNav !== "folios" || !folioActiveId) {
      previousPillViewRef.current = { nav: "files", folioId: null };
    }
    usePreferencesStore.getState().setLastFolio(cwd, folioId);
    usePreferencesStore.getState().clearLastDocument(cwd);
    setFolioNav("folios");
    void useFolioStore.getState().open(cwd, folioId);
  }, [filesCwd, setFolioNav, folioNav, folioActiveId]);
  const minimizeFullFolio = useCallback(() => {
    dismissKeyboard();
    const cwd = filesCwd ?? useFolioStore.getState().cwd;
    const previous = previousPillViewRef.current;
    if (previous.nav === "folios" && previous.folioId) {
      if (cwd) {
        usePreferencesStore.getState().setLastFolio(cwd, previous.folioId);
        usePreferencesStore.getState().clearLastDocument(cwd);
        void useFolioStore.getState().open(cwd, previous.folioId);
      }
      setFolioNav("folios");
    } else {
      if (cwd) {
        usePreferencesStore.getState().clearLastFolio(cwd);
        usePreferencesStore.getState().clearLastDocument(cwd);
      }
      setFolioNav("files");
    }
  }, [filesCwd, setFolioNav]);
  const selectFilesPill = useCallback(() => {
    dismissKeyboard();
    const cwd = filesCwd ?? useFolioStore.getState().cwd;
    if (cwd) {
      usePreferencesStore.getState().clearLastFolio(cwd);
      usePreferencesStore.getState().clearLastDocument(cwd);
    }
    if (folioNav === "doc") {
      useEditorStore.getState().minimizeDocument();
    }
    setFolioNav("files");
  }, [filesCwd, folioNav, setFolioNav]);
  const selectGitPill = useCallback(() => {
    dismissKeyboard();
    const cwd = filesCwd ?? useFolioStore.getState().cwd;
    if (cwd) {
      usePreferencesStore.getState().setLastFolio(cwd, GIT_FOLIO_ID);
      usePreferencesStore.getState().clearLastDocument(cwd);
    }
    setFolioNav("git");
  }, [filesCwd, setFolioNav]);
  const submitAddFolio = useCallback(async (description: string) => {
    setAddFolioOpen(false);
    const message = [
      "Create a new Folio in this workspace from the user's description below.",
      "",
      "User description:",
      description,
      "",
      FOLIO_CREATION_GUIDE,
    ].join("\n");
    try {
      await useFolioStore.getState().ensureCli();
      await useSessionStore.getState().sendMessage(message);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("chat.tryAgain"));
    }
  }, [t]);
  const backInFiles = useCallback(() => {
    dismissKeyboard();
    if (!filesFolder) return;
    setFilesFolder(filesFolder.includes("/") ? filesFolder.slice(0, filesFolder.lastIndexOf("/")) : "");
  }, [filesFolder]);
  const openFileAsFolio = useCallback(async (path: string) => {
    if (!filesCwd) return;
    const opened = await openWorkspaceDocument(filesCwd, path);
    if (!opened) return;
    useEditorStore.getState().restoreDocument();
    setFolioNav("doc");
    showDocument();
  }, [filesCwd, showDocument]);

  // A document handed over by another app opens itself; bring the document page
  // forward so the reader sees what they just opened.
  const documentViewToken = useEditorStore((state) => state.documentViewToken);
  useEffect(() => {
    if (documentViewToken > 0) {
      // Making the document page visible always brings the document back from
      // the file browser.
      useEditorStore.getState().restoreDocument();
      setFolioNav("doc");
      showDocument();
    }
  }, [documentViewToken, showDocument]);
  useEffect(() => {
    if (folioNav === "doc" && documentPageEmpty) {
      setFolioNav(folios.length > 0 ? "folios" : "files");
    }
  }, [folioNav, documentPageEmpty, folios.length, setFolioNav]);
  // The document header's minimize button collapses the file into File
  // Explorer: the folder list shows a restore anchor for the minimized file,
  // and the anchor lives only inside File Explorer.
  useEffect(() => {
    if (folioNav !== "doc" || !documentMinimized) return;
    setFolioNav("files");
  }, [folioNav, documentMinimized, setFolioNav]);
  // First landing in a workspace: if there are other Folios, open the first one
  // under the pill bar; otherwise go straight to Files.
  const folioHomeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!connectionClient || !filesCwd || !folioLoaded) return;
    const key = `${connectionClient.kind}:${filesCwd}`;
    if (folioHomeKeyRef.current === key) return;
    folioHomeKeyRef.current = key;
    if (folios.length === 0) {
      if (folioNav === "folios") setFolioNav("files");
    } else if (folioNav === "folios" && !folioActiveId) {
      setFolioNav("folios");
      usePreferencesStore.getState().setLastFolio(filesCwd, folios[0]!.id);
      usePreferencesStore.getState().clearLastDocument(filesCwd);
      void useFolioStore.getState().open(filesCwd, folios[0]!.id);
    }
  }, [connectionClient, filesCwd, folioLoaded, folios, folioNav, folioActiveId, setFolioNav]);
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
    setEditingConnectionId(null);
    setPickingConnection(true);
    const hasKey = (builtIn.localProviders ?? []).some(
      (provider) => provider.enabled !== false && provider.apiKey.trim(),
    );
    setApiKeyEditor(hasKey ? null : { index: null });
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
  const pillBarGestureRef = useRef(false);

  const shouldClaimPageSwipe = (_evt: unknown, g: { dx: number; dy: number }) => {
    if (navOpenRef.current || settingsOpenRef.current || pillBarGestureRef.current) return false;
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
  // On the Folios library/Folio and Files browser there is no document comment
  // bridge to send to, so the same bottom composer talks to the current bot
  // like the chat page does, carrying the current entry's context. An opened
  // file Folio uses its document comment bridge as before.
  const folioLeftChat = folioNav !== "doc";
  const filesPillSelected = folioNav === "files" || folioNav === "doc";
  const folioComposerContext = folioLeftChat && page === 0
    ? folioNav === "git"
      ? `Git context: the user is on the Git Folio of this workspace (${filesCwd ?? "workspace root"}). You can use git commands via your tools; use file tools to inspect files.`
      : folioNav === "files"
      ? `Files context: the user is in the workspace Files browser at ${filesFolder ? `${filesFolder}/` : "the workspace root"}. Use file tools for workspace files; Folios live under Folios/ at the workspace root.`
      : folioActiveId
        ? folioAgentContext(folioActiveId, folioTitle || folioActiveId)
        : "Folio context: the user is on the Folios library at Folios/ (workspace root) with no Folio open. Pick the relevant Folio id and read its SKILL.md before using folio_items."
    : null;
  // The one dock follows the page: the document page keeps its comment box, the
  // chat page its message input. A local workspace without a key still gets the
  // same input on both pages, disabled with the "not configured" hint, so the
  // two pages never disagree about whether there is somewhere to type. The dock
  // stays put while the file browser is showing; the browser and its return
  // anchor sit above it.
  const dockVisible = page === 0 ? (folioLeftChat || hasInput) : true;
  // What the bottom anchor returns to when the document page is minimized.
  // A document carries its own title; a web preview only has its snapshot.
  const returnTargetTitle = documentTitle;
  const returnTargetAction = documentTitle
    ? t("editor.restoreDocument")
    : t("editor.restorePreview");

  // The folder browser sits on a grey "desktop" canvas, wrapped in one rounded
  // card so it reads as a folder rather than a full-bleed page. Shared by the
  // settled empty state (no document open yet) and the overlay that covers a
  // minimized document while its renderer stays mounted.
  const renderFileBrowser = (
    bottomInset = 10,
    options?: {
      rootTitle?: string;
      onRootUp?: () => void;
      headerAction?: ReactNode;
      header?: ReactNode;
      hideDirectoryHeader?: boolean;
      statusBar?: ReactNode;
      onOpenFile?: (path: string) => Promise<void> | void;
    },
  ) => (
    <View style={[styles.filesCanvas, { paddingBottom: bottomInset }]}>
      {filesCwd ? (
        <SidebarPreviewSlots
          framed
          onOpened={() => {
            useEditorStore.getState().restoreDocument();
            setFolioNav("doc");
            showDocument();
          }}
        />
      ) : null}
      <View style={styles.folderCard}>
        {options?.header}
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
              statusBar={options?.statusBar ?? <ActivityStrip onPress={openAgent} />}
              rootTitle={options?.rootTitle}
              onRootUp={options?.onRootUp}
              headerAction={options?.headerAction}
              hideHeader={options?.hideDirectoryHeader}
              toolbar={
                fileActions.canCreateFolder || (canImportFiles && liveFilesCwd) ? (
                  <View style={styles.filesToolbarActions}>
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
                ) : undefined
              }
              onNavigate={setFilesFolder}
              onOpenFile={options?.onOpenFile ?? (async (path) => {
                await openWorkspaceDocument(filesCwd, path);
                useEditorStore.getState().restoreDocument();
                setFolioNav("doc");
                showDocument();
              })}
            />
        ) : openingErrorForActive ? (
          <View style={styles.filesState}>
            <Text style={styles.filesStateTitle}>{t("content.openFailed")}</Text>
            <Text style={styles.filesStateBody}>{openingErrorForActive}</Text>
            <View style={styles.filesStateActions}>
              <PressableRow
                style={styles.filesStateButton}
                scale={false}
                haptic="light"
                onPress={() => void useWriterOpeningStore.getState().retry()}
                accessibilityRole="button"
                accessibilityLabel={t("common.retry")}
              >
                <Text style={styles.filesStateButtonText}>{t("common.retry")}</Text>
              </PressableRow>
              <PressableRow
                style={styles.filesStateButton}
                scale={false}
                haptic="light"
                onPress={openWorkspaces}
                accessibilityRole="button"
                accessibilityLabel={t("chat.openWorkspaces")}
              >
                <Text style={styles.filesStateButtonText}>{t("chat.openWorkspaces")}</Text>
              </PressableRow>
            </View>
          </View>
        ) : opening ||
          isSwitchingConnection ||
          connectionStatus === "connecting" ||
          connectionStatus === "idle" ? (
          <View style={styles.filesState}>
            <RingSpinner size={16} tone="muted" />
            <Text style={styles.filesStateBody}>{t("content.openingWorkspace")}</Text>
          </View>
        ) : (
          <View style={styles.filesState}>
            <PressableRow
              style={styles.filesStateButton}
              scale={false}
              haptic="light"
              onPress={openWorkspaces}
              accessibilityRole="button"
              accessibilityLabel={t("chat.openWorkspaces")}
            >
              <Text style={styles.filesStateButtonText}>{t("chat.openWorkspaces")}</Text>
            </PressableRow>
          </View>
        )}
      </View>
    </View>
  );
  const navSubpage = addConnectionOpen || pickingConnection || Boolean(editingConnectionId) || Boolean(apiKeyEditor);
  const connectionFormPage = pickingConnection || addConnectionOpen || Boolean(editingConnectionId) || Boolean(apiKeyEditor);
  const localConnection = savedConnections.find(isBuiltInLocalConnection) ?? null;
  const remoteConnections = savedConnections.filter((entry) => !isBuiltInLocalConnection(entry));
  const localApiKeys = localConnection?.localProviders ?? [];
  function toggleApiKey(index: number, enabled: boolean) {
    const connection =
      useConnectionStore.getState().savedConnections.find(isBuiltInLocalConnection)
      ?? localConnection;
    if (!connection) return;
    const next = (connection.localProviders ?? []).map((provider, i) =>
      i === index ? { ...provider, enabled } : provider,
    );
    hapticTap("selection");
    setApiKeyToggles((current) => ({ ...current, [index]: enabled }));
    const clear = () =>
      setApiKeyToggles((current) => {
        if (current[index] !== enabled) return current;
        const rest = { ...current };
        delete rest[index];
        return rest;
      });
    useConnectionStore.getState().setLocalProviders(next);
    void useConnectionStore
      .getState()
      .updateConnectionFromForm(connection.id)
      .catch(() => {})
      .finally(clear);
  }
  function toggleRemoteConnection(id: string, enabled: boolean) {
    hapticTap("selection");
    setRemoteToggles((current) => ({ ...current, [id]: enabled }));
    const clear = () =>
      setRemoteToggles((current) => {
        if (current[id] !== enabled) return current;
        const rest = { ...current };
        delete rest[id];
        return rest;
      });
    const store = useConnectionStore.getState();
    const action = enabled ? store.connectSaved(id) : store.disconnect(id);
    void action.catch(() => {}).finally(clear);
  }
  const navTitle = apiKeyEditor
    ? apiKeyEditor.index === null
      ? t("workspace.addApiKey")
      : t("workspace.editApiKey")
    : editingConnectionId
      ? t("workspace.editConnection")
      : addConnectionOpen
        ? t("workspace.addConnection")
        : pickingConnection
          ? t("workspace.manageConnections")
          : t("common.workspace");


  return (
    <View style={styles.mobileContainer} {...pageSwipeResponder.panHandlers}>
      {/* Status bar + tab bar share one animated surface: white together, and
          in zen mode both fade as one layer over the grey canvas. */}
      <Animated.View
        onTouchStart={revealChrome}
        style={{ backgroundColor: theme.colors.background, opacity: chromeOpacity }}
      >
        <View style={{ height: topInset }} />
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
            <Icon name="grid" size={19} color={theme.colors.textSecondary} />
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
                name="folio"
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
      </Animated.View>

      <Animated.View
        style={[styles.pager, { width: screenWidth * 2, transform: [{ translateX: pageX }] }]}
      >
        <View style={[styles.page, { width: screenWidth }]}>
          <View style={styles.pageFill}>
            {folioNav !== "doc" &&
            !(folioNav === "folios" && folioActiveId && folioChrome === "full" && folioSnapshot) ? (
              <FolioPillBar
                folios={folios}
                selectedId={folioNav === "folios" ? folioActiveId : null}
                filesSelected={filesPillSelected}
                showGit={hasGit}
                gitSelected={folioNav === "git"}
                error={folioError}
                onSelectFiles={selectFilesPill}
                onSelectGit={selectGitPill}
                onSelectFolio={openFolio}
                onAddFolio={() => setAddFolioOpen(true)}
                onTouchStart={() => { pillBarGestureRef.current = true; }}
                onTouchEnd={() => { pillBarGestureRef.current = false; }}
              />
            ) : null}
            {folioNav === "folios" && folioActiveId && folioSnapshot ? (
              <FolioCard
                folioId={folioActiveId}
                snapshot={folioSnapshot}
                title={folioTitle || folioActiveId}
                full={folioChrome === "full"}
                onMinimize={minimizeFullFolio}
              />
            ) : folioNav === "doc" ? (
              <ContentPreview
                hideHeader
                hideInlineCommentBar
                onRequestFiles={openFiles}
                onRequestWorkspaces={openWorkspaces}
                onRequestAgent={openAgent}
                active
              />
            ) : folioNav === "git" ? (
              <GitFolioView cwd={filesCwd ?? ""} />
            ) : (
              <View style={styles.pageFill}>
                {renderFileBrowser(10, {
                  header: (
                    <FolioHeader
                      title={
                        filesFolder
                          ? filesFolder.split("/").filter(Boolean).pop() || t("folio.files")
                          : localPersonal
                            ? t("folio.files")
                            : filesCwd?.split("/").filter(Boolean).pop() || t("folio.files")
                      }
                      onBack={filesFolder ? backInFiles : undefined}
                      backLabel={filesFolder ? t("files.upOneFolder") : undefined}
                    />
                  ),
                  hideDirectoryHeader: true,
                  onOpenFile: openFileAsFolio,
                  statusBar: (
                    <View style={{ gap: 6 }}>
                      {documentMinimized && !documentPageEmpty ? (
                        <RestoreFileStrip
                          title={documentTitle || t("content.file")}
                          onPress={() => {
                            dismissKeyboard();
                            useEditorStore.getState().restoreDocument();
                            setFolioNav("doc");
                          }}
                        />
                      ) : null}
                      <ActivityStrip onPress={openAgent} />
                    </View>
                  ),
                })}
              </View>
            )}
          </View>
        </View>
        <View style={[styles.page, { width: screenWidth }]}>
          <View style={styles.chatCanvas}>
            <View style={styles.chatCard}>
              <AgentChatPanel
                showInput={false}
                avoidKeyboard={false}
                showHeader={false}
                active={page === 1}
                onRequestClose={closeAgent}
                switcherControl={chatSwitcherControl}
                onSessionListChange={handleChatSessionListChange}
                containerStyle={styles.chatCardFill}
              />
            </View>
            {chatSessionsOpen ? (
              <PressableRow
                style={styles.chatReturnAnchor}
                onPress={() => {
                  dismissKeyboard();
                  chatSwitcherControl.current?.();
                }}
                haptic="light"
                scale={false}
                accessibilityRole="button"
                accessibilityLabel={t("chat.restoreSession")}
              >
                <View style={styles.returnAnchorInner}>
                  <Icon name="chat-bubble" size={16} color={theme.colors.textSecondary} />
                  <Text style={styles.returnAnchorTitle} numberOfLines={1}>
                    {chatSessionTitle || t("chat.sessions")}
                  </Text>
                  <View style={styles.returnAnchorAction}>
                    <Text style={styles.returnAnchorActionText}>
                      {t("chat.restoreSession")}
                    </Text>
                    <Icon name="chevron-up" size={14} color={theme.colors.textSecondary} />
                  </View>
                </View>
              </PressableRow>
            ) : null}
          </View>
        </View>
      </Animated.View>

      {/* One composer for both pages, outside the pager: the input stays where
          it is while the pages slide past it. Only what it sends changes — a
          comment on the file on the document page, a message on the chat page.
          Without a model key the same box stays put, disabled with the setup
          hint, instead of disappearing on the chat page. */}
      {dockVisible ? (
        <Animated.View
          nativeID={page === 0 ? "clacko-document-composer" : "clacko-agent-composer"}
          onTouchStart={revealChrome}
          style={[
            styles.composerDock,
            {
              paddingBottom: dockPadBottom,
              paddingRight: THEME.spacing.xl,
              opacity: chromeOpacity,
            },
          ]}
        >
          <SharedComposer
            page={folioLeftChat && page === 0 ? 1 : page}
            contextPrefix={folioComposerContext}
          />
          {/* Same bar on both pages: the comment and the chat message go to the
              same session, so the model and thinking choice belongs here too.
              Without a local key there is no model to choose, so it stays away. */}
          {localBackend && !apiReady ? null : <ComposerModelBar />}
          <DisabledComposerHint hint={disabledHint} />
        </Animated.View>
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
          setApiKeyEditor(null);
          setNavOpen(false);
          runPendingWorkspaceSwitch();
        }}
      >
        {navOpen ? (
          <View
            style={[
              styles.pageSheet,
              !navSubpage && styles.pageSheetCanvas,
              connectionFormPage && styles.connectionPickerPage,
              { paddingBottom: insets.bottom },
            ]}
          >
            <View
              style={[
                styles.pageSheetHeader,
                navSubpage ? null : styles.pageSheetHeaderMain,
                !navSubpage && styles.pageSheetHeaderWhite,
                connectionFormPage && styles.connectionPickerHeader,
              ]}
            >
              {navSubpage ? (
                <PressableRow
                  style={styles.pageSheetClose}
                  onPress={() => {
                    if (apiKeyEditor) {
                      setApiKeyEditor(null);
                      return;
                    }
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
                apiKeyEditor && localConnection ? (
                  <ScrollView
                    style={styles.sheetScroll}
                    contentContainerStyle={styles.connectionFormContent}
                    keyboardShouldPersistTaps="handled"
                    automaticallyAdjustKeyboardInsets
                  >
                    <ApiKeyForm
                      key={apiKeyEditor.index ?? "new"}
                      connection={localConnection}
                      index={apiKeyEditor.index}
                      onSaved={() => setApiKeyEditor(null)}
                    />
                  </ScrollView>
                ) : editingConnection ? (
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
                    {localConnection ? (
                      <View style={styles.connectionPickerGroup}>
                        <View style={styles.connectionPickerGroupHeader}>
                          <Text style={styles.connectionPickerGroupTitle}>
                            {t("workspace.connectionGroupApiKey")}
                          </Text>
                          <PressableRow
                            style={styles.connectionPickerAddButton}
                            hitSlop={8}
                            haptic="light"
                            scale={false}
                            onPress={() => setApiKeyEditor({ index: null })}
                            accessibilityRole="button"
                            accessibilityLabel={t("workspace.addApiKey")}
                          >
                            <Icon name="plus" size={18} color={theme.colors.primary} />
                          </PressableRow>
                        </View>
                        {localApiKeys.length > 0 ? (
                          <View style={styles.connectionPickerCard}>
                            {localApiKeys.map((provider, index) => {
                              const label =
                                localProviderPreset(provider.preset)?.label
                                ?? t("connection.apiPresetCustom");
                              const enabled = apiKeyToggles[index] ?? provider.enabled !== false;
                              return (
                                <View key={index}>
                                  {index > 0 ? (
                                    <View style={styles.connectionPickerSeparator} />
                                  ) : null}
                                  <PressableRow
                                    style={styles.connectionPickerRow}
                                    haptic="light"
                                    scale={false}
                                    onPress={() => setApiKeyEditor({ index })}
                                    accessibilityRole="button"
                                    accessibilityLabel={label}
                                  >
                                    <CompactSwitch
                                      value={enabled}
                                      onValueChange={(value) => toggleApiKey(index, value)}
                                      accessibilityLabel={label}
                                    />
                                    <View style={styles.connectionPickerBody}>
                                      <Text
                                        style={[
                                          styles.connectionPickerName,
                                          !enabled && styles.connectionPickerNameOff,
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {label}
                                      </Text>
                                      {provider.baseUrl?.trim() ? (
                                        <Text style={styles.connectionPickerKind} numberOfLines={1}>
                                          {provider.baseUrl
                                            .trim()
                                            .replace(/^https?:\/\//i, "")
                                            .replace(/\/.*$/, "")}
                                        </Text>
                                      ) : null}
                                    </View>
                                    <Icon
                                      name="chevron-right"
                                      size={16}
                                      color={theme.colors.textMuted}
                                    />
                                  </PressableRow>
                                </View>
                              );
                            })}
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                    <View style={styles.connectionPickerGroup}>
                      <View style={styles.connectionPickerGroupHeader}>
                        <Text style={styles.connectionPickerGroupTitle}>
                          {t("workspace.connectionGroupRemoteAgents")}
                        </Text>
                        <PressableRow
                          style={styles.connectionPickerAddButton}
                          hitSlop={8}
                          haptic="light"
                          scale={false}
                          onPress={() => setAddConnectionOpen(true)}
                          accessibilityRole="button"
                          accessibilityLabel={t("workspace.addConnection")}
                        >
                          <Icon name="plus" size={18} color={theme.colors.primary} />
                        </PressableRow>
                      </View>
                      {remoteConnections.length > 0 ? (
                        <View style={styles.connectionPickerCard}>
                          {remoteConnections.map((entry, index) => {
                            const name = entry.alias?.trim() || entry.label;
                            const kind = entry.label;
                            const enabled = remoteToggles[entry.id] ?? entry.autoConnect;
                            return (
                              <View key={entry.id}>
                                {index > 0 ? (
                                  <View style={styles.connectionPickerSeparator} />
                                ) : null}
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
                                  <CompactSwitch
                                    value={enabled}
                                    onValueChange={(value) => toggleRemoteConnection(entry.id, value)}
                                    accessibilityLabel={name}
                                  />
                                  <View style={styles.connectionPickerBody}>
                                    <Text
                                      style={[
                                        styles.connectionPickerName,
                                        !enabled && styles.connectionPickerNameOff,
                                      ]}
                                      numberOfLines={1}
                                    >
                                      {name}
                                    </Text>
                                    <Text style={styles.connectionPickerKind} numberOfLines={1}>
                                      {kind}
                                    </Text>
                                  </View>
                                  <Icon
                                    name="chevron-right"
                                    size={16}
                                    color={theme.colors.textMuted}
                                  />
                                </PressableRow>
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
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
                  scheduleWorkspaceSwitch={scheduleWorkspaceSwitch}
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

      <AddFolioDialog
        visible={addFolioOpen}
        onCancel={() => setAddFolioOpen(false)}
        onSubmit={(description) => void submitAddFolio(description)}
      />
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
    backgroundColor: theme.colors.canvas,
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
    // Top spacing lives in SharedComposer: normal input keeps 12pt above the
    // pill, while a selection chip starts right after the canvas gap.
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
  // Grey canvas behind the file browser card ("desktop").
  filesCanvas: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: theme.colors.canvas,
  },
  folderCard: {
    flex: 1,
    minHeight: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  // Opening / failure states of the workspace, shown inside the folder card so
  // the document page never drops back to a separate empty-document page.
  filesState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.xl,
    paddingVertical: THEME.spacing.xxl,
  },
  filesStateTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
    textAlign: "center",
  },
  filesStateBody: {
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
  filesStateActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 4,
  },
  filesStateButton: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.background,
  },
  filesStateButtonText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textMuted,
  },
  // Sits over the still-mounted document renderer inside the document page.
  fileBrowserOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
    backgroundColor: theme.colors.canvas,
  },
  // Chat page: same grey canvas + rounded card geometry as the document and
  // file browser pages; the transcript sits on the white card surface.
  chatCanvas: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: theme.colors.canvas,
  },
  chatCard: {
    flex: 1,
    minHeight: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  // Bottom anchor when the chat is minimized to the session list: same card
  // treatment as the document's "back to file" anchor.
  chatReturnAnchor: {
    marginTop: 6,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surface,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  chatCardFill: {
    backgroundColor: theme.colors.background,
  },
  // Bottom anchor of the minimized document: same card treatment and width as
  // the folder card above (10pt side inset, radius 18, hairline border), just a
  // little shorter. Says which file is underneath and restores it.
  returnAnchor: {
    marginHorizontal: 6,
    marginBottom: 10,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surface,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  returnAnchorInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    minHeight: 22,
  },
  returnAnchorTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  returnAnchorAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  // Both lines of text share size and weight; only the colour carries the
  // hierarchy (file name primary, action secondary).
  returnAnchorActionText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  filesToolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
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
  pageSheet: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  pageSheetCanvas: {
    backgroundColor: theme.colors.canvas,
  },
  pageSheetHeaderWhite: {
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
  pageSheetHeaderMain: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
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
    gap: 20,
  },
  connectionPickerGroup: {
    gap: 8,
  },
  connectionPickerGroupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 28,
    paddingHorizontal: 4,
  },
  connectionPickerGroupTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  connectionPickerAddButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
  },
  connectionPickerCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.chatAssistantBubble,
    overflow: "hidden",
  },
  connectionPickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: 12,
  },
  connectionPickerSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: THEME.spacing.lg,
    backgroundColor: theme.colors.borderSoft,
  },
  connectionPickerNameOff: {
    color: theme.colors.textMuted,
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

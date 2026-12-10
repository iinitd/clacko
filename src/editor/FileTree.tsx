import { memo, useCallback, useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
} from "react-native";
import { useFilesStore, type FileNode } from "../stores/files-store";
import { useEditorStore } from "../stores/editor-store";
import { useSessionStore } from "../stores/session-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { THEME } from "../styles/theme";
import { useRouter } from "expo-router";
import { useContentStore } from "../content/content-store";
import { Icon } from "../components/Icon";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { WorkspacePane } from "./WorkspacePane";
import { openWorkspaceDocument } from "./open-document";
import { SidebarPreviewSlots } from "./SidebarPreviewSlots";
import { startVisibilityAwarePoller } from "../utils/visibility-poller";
import { useI18n } from "../i18n";
import { useLocalFileActions } from "./use-local-file-actions";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Re-export so legacy callers (editor-web/native refresh, agent banners) keep
// working. The real implementation lives in open-document.ts.
export { openWorkspaceDocument };

const FILE_TREE_REFRESH_MS = 2000;

// Extensions we can meaningfully load into the text editor or preview.
const OPENABLE = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".text",
  ".html",
  ".htm",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".log",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".css",
  ".scss",
  ".less",
  ".sh",
  ".bash",
  ".zsh",
  ".toml",
  ".ini",
  ".conf",
  ".env",
  ".sql",
  ".swift",
  ".kt",
  ".cs",
  ".rb",
  ".php",
  ".lua",
  ".xml",
  ".graphql",
  ".mjs",
  ".cjs",
  ".jsonc",
  ".epub",
  ".ibooks",
  ".mobi",
  ".azw",
  ".azw3",
  ".prc",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
]);

export function isOpenableFile(name: string): boolean {
  return OPENABLE.has(extname(name));
}

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}


/** The tree stores children in place; the grid walks the same structure. */
function findNodeByPath(nodes: FileNode[], path: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children) {
      const found = findNodeByPath(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

function parentPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index > 0 ? path.slice(0, index) : "";
}

interface RowProps {
  node: FileNode;
  depth: number;
  activePath: string | null;
  onOpenFile: (node: FileNode) => void;
  onSelectFolder?: (path: string) => void;
  selectedFolder?: string | null;
  onLongPress?: (node: FileNode) => void;
}

const TreeRow = memo(function TreeRow({
  node,
  depth,
  activePath,
  onOpenFile,
  onSelectFolder,
  selectedFolder,
  onLongPress,
}: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const toggleDirectory = useFilesStore((state) => state.toggleDirectory);
  const isDir = node.kind === "directory";
  const openable = !isDir && OPENABLE.has(extname(node.name));
  const isActive = activePath === node.path;
  const isSelectedFolder = isDir && selectedFolder === node.path;

  return (
    <>
      <PressableRow
        style={[styles.row, isActive && styles.rowActive, isSelectedFolder && styles.rowSelected]}
        onPress={() =>
          isDir
            ? onSelectFolder
              ? onSelectFolder(node.path)
              : toggleDirectory(node.path)
            : openable && onOpenFile(node)
        }
        disabled={!isDir && !openable && !onLongPress}
        onLongPress={onLongPress ? () => onLongPress(node) : undefined}
        delayLongPress={350}
        haptic="selection"
      >
        <View style={[styles.rowInner, { paddingLeft: depth * 14 + THEME.spacing.md }]}>
          <View style={styles.rowDisclosure}>
            {isDir ? (
              node.loading ? (
                <RingSpinner size={14} tone="muted" />
              ) : (
                <Icon
                  name={node.expanded ? "chevron-down" : "chevron-right"}
                  size={16}
                  color={theme.colors.textSecondary}
                />
              )
            ) : null}
          </View>
          <View style={styles.rowIcon}>
            <Icon
              name={isDir ? (node.expanded ? "folder-open" : "folder-filled") : "file"}
              size={16}
              color={
                isDir
                  ? theme.colors.textMuted
                  : openable
                    ? theme.colors.textMuted
                    : theme.colors.iconDisabled
              }
            />
          </View>
          <Text
            style={[
              styles.name,
              isDir && styles.nameDir,
              !isDir && !openable && styles.nameDisabled,
              isActive && styles.nameActive,
            ]}
            numberOfLines={1}
          >
            {node.name}
          </Text>
        </View>
      </PressableRow>
      {isDir && node.expanded && node.children
        ? node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              onOpenFile={onOpenFile}
              onSelectFolder={onSelectFolder}
              selectedFolder={selectedFolder}
              onLongPress={onLongPress}
            />
          ))
        : null}
    </>
  );
});

export const FileTree = memo(function FileTree({
  onFileOpened,
  onWorkspaceSwitched,
  showHeader = true,
  onAddConnection,
  onEditConnection,
  onChooseConnection,
  bottomInset = 0,
  mode,
  onSelectFolder,
  selectedFolder,
}: {
  onFileOpened?: () => void;
  // Switching the open workspace is a context change, not a file open: the host
  // keeps whichever tab (file/chat) the reader was on.
  onWorkspaceSwitched?: () => void;
  // Pin the sidebar to one pane (the mobile drawers each show a single one) and
  // hide the tab strip; without it the tree keeps its own Files/Workspace tabs.
  mode?: "files" | "workspaces";
  // The mobile overlay supplies its own header, so it hides the built-in one.
  showHeader?: boolean;
  // Passed through to the empty workspace list so a first-time setup can add a
  // server from where it has nothing to list yet.
  onAddConnection?: () => void;
  onEditConnection?: (connectionId: string) => void;
  onChooseConnection?: () => void;
  // Honor the safe-area bottom inset for the pinned footer.
  bottomInset?: number;
  // When set, tapping a folder selects it instead of expanding it in place —
  // the two-column browser uses this to drive its right-hand pane.
  onSelectFolder?: (path: string) => void;
  selectedFolder?: string | null;
} = {}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const liveCwd = useFilesStore((state) => state.cwd);
  const liveRoot = useFilesStore((state) => state.root);
  const rootLoading = useFilesStore((state) => state.rootLoading);
  const error = useFilesStore((state) => state.error);
  const previewCwd = useFilesStore((state) => state.previewCwd);
  const previewRoot = useFilesStore((state) => state.previewRoot);
  const expandToFile = useFilesStore((s) => s.expandToFile);
  const refreshVisibleDirectories = useFilesStore((s) => s.refreshVisibleDirectories);
  const fileActions = useLocalFileActions({
    cwd: liveCwd ?? previewCwd,
    onChanged: () => void refreshVisibleDirectories(),
  });
  // The last tree stays visible while the app reconnects. It is read-only until
  // the live root arrives; clicks are ignored instead of hitting no client.
  const showingPreview = previewRoot.length > 0 &&
    liveRoot.length === 0 &&
    (!liveCwd || previewCwd === liveCwd);
  const cwd = showingPreview ? previewCwd : liveCwd;
  const root = showingPreview ? previewRoot : liveRoot;
  const rootReady = root.length > 0;
  const documentPath = useEditorStore((state) => state.documentPath);
  // The in-flight revise target is scoped per-workspace, so the sidebar's
  // "AI editing" row only shows the agent whose cwd matches the current one.
  // When the user switches away, that workspace's row vanishes; coming back
  // restores it intact (as long as the agent is still running).
  const reviseTarget = useEditorStore((s) =>
    cwd ? s.reviseTargetsByCwd[cwd] ?? null : null,
  );
  const isStreaming = useSessionStore((s) => s.isStreaming);
  const activeContent = useContentStore((state) => state.active);
  const [openError, setOpenError] = useState<string | null>(null);
  const router = useRouter();

  const agentEditingPath =
    isStreaming &&
    reviseTarget?.documentPath &&
    reviseTarget.documentPath !== documentPath
      ? reviseTarget.documentPath
      : null;
  const agentEditingTitle = reviseTarget?.documentTitle ?? null;
  const agentEditingCwd = reviseTarget?.cwd ?? null;

  // Keep the selected tab across drawer remounts, workspaces and app restarts.
  const storedTab = usePreferencesStore((state) => state.sidebarTab);
  const setTab = usePreferencesStore((state) => state.setSidebarTab);
  // Grid shows one folder at a time and walks into it; the tree and the grid
  // read the same store, so switching between them never re-lists the workspace.
  const storedView = usePreferencesStore((state) => state.sidebarView);
  const setView = usePreferencesStore((state) => state.setSidebarView);
  const view = storedView === "grid" ? "grid" : "list";
  const toggleDirectory = useFilesStore((state) => state.toggleDirectory);
  const [gridPath, setGridPath] = useState("");
  // Treat anything that is not "files" as the workspace tab, so a stored
  // preference from before the rename still lands somewhere valid.
  const tab = mode ?? (storedTab === "files" ? "files" : "workspaces");

  // Reveal the currently-open document by expanding its ancestor directories,
  // so the tree opens focused on the active file rather than fully collapsed.
  // Re-runs whenever the open file changes or the root finishes loading.
  useEffect(() => {
    if (showingPreview || !documentPath || !rootReady) return;
    expandToFile(documentPath);
  }, [documentPath, rootReady, expandToFile, showingPreview]);

  // A different workspace starts back at its root.
  useEffect(() => {
    setGridPath("");
  }, [cwd]);

  // The grid needs the shown folder's children; the tree loads them lazily on
  // expand, so reuse that and let the shared refresh keep the grid current.
  useEffect(() => {
    if (view !== "grid" || !gridPath || !rootReady || showingPreview) return;
    const node = findNodeByPath(root, gridPath);
    if (!node || node.kind !== "directory" || node.loaded || node.loading) return;
    void toggleDirectory(gridPath);
  }, [view, gridPath, root, rootReady, showingPreview, toggleDirectory]);

  // Keep the visible parts of the tree fresh so external file renames appear
  // without requiring the user to collapse/reopen directories or reconnect.
  useEffect(() => {
    if (showingPreview || !cwd || tab !== "files") return;
    return startVisibilityAwarePoller(
      refreshVisibleDirectories,
      FILE_TREE_REFRESH_MS,
    );
  }, [cwd, refreshVisibleDirectories, tab, showingPreview]);

  const handleOpenFile = useCallback(async (node: FileNode) => {
    if (!cwd || showingPreview) return;
    setOpenError(null);
    try {
      await openWorkspaceDocument(cwd, node.path);
      onFileOpened?.();
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : "Failed to open file");
    }
  }, [cwd, onFileOpened, showingPreview]);

  // The grid shows one folder; the tree's own root is the top level.
  const gridFolder = gridPath ? findNodeByPath(root, gridPath) : null;
  const gridItems = gridPath ? (gridFolder?.children ?? []) : root;
  const gridLoading = Boolean(gridFolder?.loading) || (Boolean(gridPath) && !gridFolder);

  return (
    <View style={styles.container}>
      {showHeader ? (
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {cwd ? cwd.split("/").filter(Boolean).slice(-1)[0] || cwd : t("common.files")}
          </Text>
          {rootLoading ? (
            <RingSpinner size={14} />
          ) : (
            <View style={styles.headerActions}>
              {tab === "files" ? (
                <TouchableOpacity
                  onPress={() => {
                    hapticTap("selection");
                    setView(view === "grid" ? "list" : "grid");
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={
                    view === "grid" ? t("files.showAsList") : t("files.showAsGrid")
                  }
                >
                  <Icon
                    name={view === "grid" ? "list" : "grid"}
                    size={18}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>
              ) : null}
              {fileActions.canManage && tab === "files" ? (
                <TouchableOpacity
                  onPress={() => fileActions.openNewFolder("")}
                  hitSlop={8}
                  accessibilityLabel={t("files.newFolder")}
                >
                  <Icon name="plus" size={18} color={theme.colors.textSecondary} />
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={() => router.push("/writer/settings")}
                hitSlop={8}
                accessibilityLabel={t("common.settings")}
              >
                <Icon name="settings" size={18} color={theme.colors.textSecondary} />
              </TouchableOpacity>
            </View>
          )}
        </View>
      ) : null}

      {mode ? null : (
      <View style={styles.tabBar}>
        <TouchableOpacity
          onPress={() => setTab("files")}
          style={[styles.tab, tab === "files" && styles.tabActive]}
          activeOpacity={0.7}
        >
          <Text style={[styles.tabLabel, tab === "files" && styles.tabLabelActive]}>
            {t("common.files")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setTab("workspaces")}
          style={[styles.tab, tab === "workspaces" && styles.tabActive]}
          activeOpacity={0.7}
        >
          <Text style={[styles.tabLabel, tab === "workspaces" && styles.tabLabelActive]}>
            {t("common.workspace")}
          </Text>
        </TouchableOpacity>
      </View>
      )}

      {tab === "workspaces" ? (
        <WorkspacePane
          bottomInset={bottomInset}
          onSwitched={onWorkspaceSwitched ?? onFileOpened}
          onAddConnection={onAddConnection}
          onEditConnection={onEditConnection}
          onChooseConnection={onChooseConnection}
        />
      ) : view === "grid" ? (
        <View style={styles.gridBody}>
          {gridPath ? (
            <PressableRow
              style={styles.gridBack}
              onPress={() => {
                hapticTap("selection");
                setGridPath(parentPath(gridPath));
              }}
              haptic="selection"
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={t("files.upOneLevel")}
            >
              <Icon name="chevron-left" size={16} color={theme.colors.textSecondary} />
              <Text style={styles.gridBackText} numberOfLines={1}>
                {gridFolder?.name ?? gridPath}
              </Text>
            </PressableRow>
          ) : null}
          <ScrollView style={styles.tree} contentContainerStyle={styles.gridContent}>
            {gridLoading ? (
              <View style={styles.gridLoading}>
                <RingSpinner size={16} tone="muted" />
              </View>
            ) : gridItems.length === 0 ? (
              <Text style={styles.empty}>{t("files.emptyFolder")}</Text>
            ) : (
              <View style={styles.grid}>
                {gridItems.map((node) => {
                  const isDir = node.kind === "directory";
                  const openable = !isDir && OPENABLE.has(extname(node.name));
                  const isActive = activeContent.path === node.path;
                  return (
                    <PressableRow
                      key={node.path}
                      style={[styles.tile, isActive && styles.tileActive]}
                      onPress={() =>
                        isDir
                          ? onSelectFolder
                            ? onSelectFolder(node.path)
                            : setGridPath(node.path)
                          : openable
                            ? void handleOpenFile(node)
                            : undefined
                      }
                      onLongPress={
                        fileActions.canManage
                          ? () => fileActions.openMenu(node)
                          : undefined
                      }
                      delayLongPress={350}
                      disabled={!isDir && !openable && !fileActions.canManage}
                      haptic="selection"
                      scale={0.96}
                    >
                      {/* PressableRow wraps children in an animated view, so
                          the centring has to live on an inner view. */}
                      <View style={styles.tileInner}>
                        <Icon
                          name={isDir ? "folder-filled" : "file"}
                          size={26}
                          color={
                            isDir
                              ? theme.colors.textMuted
                              : openable
                                ? theme.colors.textMuted
                                : theme.colors.iconDisabled
                          }
                        />
                        <Text
                          style={[styles.tileName, isActive && styles.tileNameActive]}
                          numberOfLines={2}
                        >
                          {node.name}
                        </Text>
                      </View>
                    </PressableRow>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
      ) : (
        <ScrollView style={styles.tree} contentContainerStyle={styles.treeContent}>
          {agentEditingPath ? (
            <PressableRow
              style={styles.agentEditingRow}
              onPress={async () => {
                if (!agentEditingCwd) return;
                setOpenError(null);
                try {
                  await openWorkspaceDocument(agentEditingCwd, agentEditingPath);
                  onFileOpened?.();
                } catch (err) {
                  setOpenError(err instanceof Error ? err.message : "Failed to open file");
                }
              }}
              haptic="light"
              accessibilityLabel={`${t("files.openAgentDocument")}: ${agentEditingTitle ?? agentEditingPath}`}
            >
              <View style={styles.agentEditingInner}>
                <RingSpinner size={14} />
                <View style={styles.agentEditingBody}>
                  <Text style={styles.agentEditingLabel} numberOfLines={1}>
                    {t("files.aiEditing")}
                  </Text>
                  <Text style={styles.agentEditingTitle} numberOfLines={1}>
                    {agentEditingTitle ?? agentEditingPath}
                  </Text>
                </View>
              </View>
            </PressableRow>
          ) : null}
          <SidebarPreviewSlots onOpened={onFileOpened} />
          {error ? (
            <Text style={styles.error}>{error}</Text>
          ) : root.length === 0 && !rootLoading ? (
            <Text style={styles.empty}>{t("files.noFilesWorkspace")}</Text>
          ) : (
            root.map((node) => (
              <TreeRow
                key={node.path}
                node={node}
                depth={0}
                activePath={activeContent.path}
                onOpenFile={handleOpenFile}
                onSelectFolder={onSelectFolder}
                selectedFolder={selectedFolder}
                onLongPress={fileActions.canManage ? fileActions.openMenu : undefined}
              />
            ))
          )}
          {openError ? <Text style={styles.error}>{openError}</Text> : null}
        </ScrollView>
      )}
      {fileActions.dialogs}
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    gap: THEME.spacing.sm,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: theme.colors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    flexShrink: 1,
  },
  // Sibling-tab strip under the sidebar header. Keeps the tabs flush with the
  // tree below so switching tabs feels like filtering, not navigating away.
  tabBar: {
    flexDirection: "row",
    marginHorizontal: THEME.spacing.md,
    marginVertical: THEME.spacing.xs,
    padding: 2,
    gap: 2,
    borderRadius: 9,
    backgroundColor: theme.colors.surface,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 5,
    borderRadius: 7,
  },
  tabActive: {
    backgroundColor: theme.colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  tabLabelActive: {
    color: theme.colors.text,
  },
  gridBody: {
    flex: 1,
  },
  gridBack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
  },
  gridBackText: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  gridContent: {
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.xs,
    paddingBottom: THEME.spacing.lg,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: THEME.spacing.sm,
  },
  gridLoading: {
    paddingVertical: THEME.spacing.lg,
    alignItems: "center",
  },
  tile: {
    width: "31%",
    paddingVertical: THEME.spacing.md,
    paddingHorizontal: 4,
    borderRadius: 12,
  },
  tileInner: {
    alignItems: "center",
    gap: 6,
    width: "100%",
  },
  tileActive: {
    backgroundColor: theme.colors.surface,
  },
  tileName: {
    width: "100%",
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    color: theme.colors.text,
  },
  tileNameActive: {
    color: theme.colors.textSecondary,
  },
  tree: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  treeContent: {
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.lg,
    paddingHorizontal: THEME.spacing.sm,
  },
  row: {
    borderRadius: 9,
    marginVertical: 1,
    borderWidth: 1,
    borderColor: "transparent",
  },
  agentEditingRow: {
    marginHorizontal: 4,
    marginBottom: THEME.spacing.sm,
    borderRadius: 10,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  agentEditingInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 10,
  },
  agentEditingBody: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  agentEditingLabel: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: theme.colors.textSecondary,
  },
  agentEditingTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
  },
  rowSelected: {
    backgroundColor: theme.colors.surface,
  },
  rowActive: {
    backgroundColor: theme.colors.surface,
  },
  rowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: THEME.spacing.md,
    minHeight: 36,
    paddingVertical: 3,
  },
  rowDisclosure: {
    width: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  rowIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  name: {
    fontSize: 15,
    color: theme.colors.textSecondary,
    flexShrink: 1,
  },
  nameDir: {
    color: theme.colors.text,
  },
  nameDisabled: {
    color: theme.colors.textMuted,
  },
  nameActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  error: {
    fontSize: 15,
    color: theme.colors.error,
    padding: THEME.spacing.lg,
  },
  empty: {
    fontSize: 16,
    color: theme.colors.textMuted,
    padding: THEME.spacing.lg,
  },
  settingsFooter: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  settingsFooterInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  settingsFooterLabel: {
    fontSize: 15,
    color: theme.colors.text,
    fontWeight: "500",
  },
});

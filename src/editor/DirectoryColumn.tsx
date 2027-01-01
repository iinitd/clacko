import { useEffect, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { PressableRow } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { useActiveConnectionStatus, useConnectionStore } from "../stores/connection-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface Entry {
  name: string;
  path: string;
  kind: "file" | "directory";
}

function sortEntries<T extends { name: string; kind: "file" | "directory" }>(
  entries: T[],
): T[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    const aHidden = a.name.startsWith(".");
    const bHidden = b.name.startsWith(".");
    if (aHidden !== bHidden) return aHidden ? 1 : -1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/**
 * Single-column file browser: the direct children of one folder. Folders
 * navigate deeper inside the column, the header's back arrow returns to the
 * parent (including from a top-level folder back to the workspace root), and
 * files open and dismiss the sheet. It reads through the backend rather than
 * the file-tree store so it can show any folder without expanding a tree.
 */
export function DirectoryColumn({
  cwd,
  path,
  activePath,
  refreshToken = 0,
  cachedEntries,
  canManage = false,
  onEntryLongPress,
  dialogs,
  toolbar,
  statusBar,
  rootTitle,
  onRootUp,
  headerAction,
  hideHeader = false,
  filesOpenable = true,
  connectionId,
  onStateChange,
  onNavigate,
  onOpenFile,
}: {
  cwd: string;
  path: string;
  /** Cached listing shown while the connection is still restoring. */
  cachedEntries?: Entry[] | null;
  canManage?: boolean;
  onEntryLongPress?: (entry: Entry) => void;
  dialogs?: ReactNode;
  /** Folder-level actions shown in a toolbar row under the folder header. */
  toolbar?: ReactNode;
  /** Optional live status row between the folder title and the toolbar. */
  statusBar?: ReactNode;
  /** Title shown at the root instead of the folder's basename. */
  rootTitle?: string;
  /** When set, the back button at the root goes one level above `cwd`. */
  onRootUp?: () => void;
  /** Optional trailing action in the header row (e.g. switch to Folios). */
  headerAction?: ReactNode;
  /** Suppress the built-in header when the host renders its own FolioHeader. */
  hideHeader?: boolean;
  /** False for pickers where tapping a file must not open it. */
  filesOpenable?: boolean;
  /** Browse a specific connection instead of the active one (new-workspace picker). */
  connectionId?: string | null;
  /** Reports directory loading / failure so a host can gate its own actions. */
  onStateChange?: (loading: boolean, error: string | null) => void;
  // Workspace-relative path of the open document; its row is highlighted so
  // the current file is easy to spot inside the folder.
  activePath?: string | null;
  /** Increment to re-read the current folder after an import. */
  refreshToken?: number;
  onNavigate: (path: string) => void;
  onOpenFile: (path: string) => Promise<void> | void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  // The grid is the same preference the desktop sidebar uses, so switching on
  // one surface carries over to the other.
  const storedView = usePreferencesStore((state) => state.sidebarView);
  const setView = usePreferencesStore((state) => state.setSidebarView);
  const isGrid = storedView === "grid";
  const activeClient = useConnectionStore((state) => state.client);
  const activeStatus = useActiveConnectionStatus();
  const scopedConnection = useConnectionStore((state) =>
    connectionId ? state.connections.find((entry) => entry.id === connectionId) : undefined,
  );
  const client = connectionId ? scopedConnection?.client ?? null : activeClient;
  const connectionStatus = connectionId
    ? scopedConnection?.connectionState.status ?? "idle"
    : activeStatus;
  const [entries, setEntries] = useState<Entry[]>(() => cachedEntries ? sortEntries(cachedEntries) : []);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A file open reads and renders the document; ignore repeat taps while that
  // is still in flight instead of stacking the same expensive work.
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  // Column count follows the pane width: a wider phone fits four tiles without
  // making the names unreadable.
  const [paneWidth, setPaneWidth] = useState(0);
  const gridColumns =
    paneWidth > 0
      ? Math.max(3, Math.min(5, Math.floor((paneWidth - THEME.spacing.lg * 2) / 88)))
      : 3;

  useEffect(() => {
    if (client && connectionStatus === "connected") return;
    // While connecting, show the cached folder contents if we have them.
    setEntries(cachedEntries ? sortEntries(cachedEntries) : []);
    setLoading(false);
    setError(null);
  }, [client, connectionStatus, cwd, path, cachedEntries]);

  useEffect(() => {
    if (!client || !cwd || connectionStatus !== "connected") return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    client
      .listDirectory(cwd, path)
      .then((directory) => {
        if (cancelled) return;
        setEntries(sortEntries(directory.entries));
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setEntries([]);
        setError(err instanceof Error ? err.message : "Could not read this folder.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, connectionStatus, cwd, path, refreshToken, localRefresh]);

  // `""` is the workspace root, so a top-level folder still has a parent even
  // though the parent path itself is the empty string.
  // Three columns: pad the last row so its tiles keep their width instead of a
  // lone tile stretching across the sheet.
  const gridData: Entry[] = isGrid
    ? [
        ...entries,
        ...Array.from(
          { length: (gridColumns - (entries.length % gridColumns)) % gridColumns },
          (_, index) => ({ name: "", path: `__filler-${index}`, kind: "file" as const }),
        ),
      ]
    : entries;

  useEffect(() => {
    onStateChange?.(loading, error);
  }, [error, loading, onStateChange]);

  const atRoot = path.length === 0;
  const parent = atRoot ? "" : path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const workspaceName = cwd.split("/").filter(Boolean).pop() || "Files";
  const title = atRoot
    ? rootTitle ?? workspaceName
    : path.split("/").filter(Boolean).pop() || path;
  const canGoUp = !atRoot || Boolean(onRootUp);

  async function openFile(entry: Entry) {
    if (openingPath) return;
    setOpeningPath(entry.path);
    setError(null);
    try {
      await onOpenFile(entry.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open this file.");
    } finally {
      setOpeningPath(null);
    }
  }

  return (
    <View
      style={styles.container}
      onLayout={(event) => setPaneWidth(event.nativeEvent.layout.width)}
    >
      {hideHeader ? null : (
      <View style={styles.headerRow}>
        {canGoUp ? (
          <View style={styles.backSlot}>
            <PressableRow
              style={styles.backButton}
              onPress={() => {
                if (atRoot) onRootUp?.();
                else onNavigate(parent);
              }}
              haptic="light"
              scale={false}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={t("files.upOneFolder")}
            >
              <Icon name="chevron-left" size={20} color={theme.colors.textSecondary} strokeWidth={2} />
            </PressableRow>
          </View>
        ) : null}
        <View style={styles.headerTitleRow} pointerEvents="none">
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {loading ? (
            <View style={styles.titleLoading}>
              <RingSpinner size={14} tone="muted" />
            </View>
          ) : null}
        </View>
        {headerAction ? <View style={styles.headerActionSlot}>{headerAction}</View> : null}
      </View>
      )}
      <View pointerEvents="box-none" style={styles.statusSlot}>{statusBar}</View>
      <View style={styles.toolbarRow}>
        <PressableRow
          style={styles.viewToggle}
          onPress={() => setView(isGrid ? "list" : "grid")}
          haptic="selection"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={isGrid ? t("files.showAsList") : t("files.showAsGrid")}
        >
          <Icon
            name={isGrid ? "list" : "grid"}
            size={17}
            color={theme.colors.textSecondary}
          />
        </PressableRow>
        {toolbar ? <View style={styles.toolbarActions}>{toolbar}</View> : null}
      </View>
      {error ? (
        <Text style={styles.error}>{error}</Text>
      ) : (
        <FlatList
          // numColumns cannot change in place; the key remounts the list when
          // the view flips or the folder changes.
          key={`${path}:${isGrid ? `grid-${gridColumns}` : "list"}`}
          style={styles.scroll}
          contentContainerStyle={isGrid ? styles.gridContent : styles.list}
          numColumns={isGrid ? gridColumns : 1}
          columnWrapperStyle={isGrid ? styles.gridRow : undefined}
          data={gridData}
          keyExtractor={(entry) => entry.path}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={5}
          renderItem={({ item: entry }) => {
            if (isGrid) {
              if (entry.path.startsWith("__filler-")) {
                return <View style={styles.tile} />;
              }
              const active = entry.kind === "file" && activePath === entry.path;
              const opening = entry.kind === "file" && openingPath === entry.path;
              return (
                <PressableRow
                  style={[styles.tile, active && styles.tileActive]}
                  onPress={() =>
                    entry.kind === "directory"
                      ? onNavigate(entry.path)
                      : filesOpenable
                        ? void openFile(entry)
                        : undefined
                  }
                  disabled={
                    entry.kind === "file" &&
                    (!filesOpenable || openingPath !== null)
                  }
                  onLongPress={
                    entry.kind === "directory" || filesOpenable
                      ? onEntryLongPress
                        ? () => onEntryLongPress(entry)
                        : undefined
                      : undefined
                  }
                  delayLongPress={350}
                  haptic="selection"
                  scale={0.96}
                >
                  {/* PressableRow wraps children in an animated view, so the
                      centring has to live on an inner view. */}
                  <View style={styles.tileInner}>
                    {opening ? (
                      <RingSpinner size={22} tone="muted" />
                    ) : (
                      <Icon
                        name={entry.kind === "directory" ? "folder" : "file"}
                        size={26}
                        color={active ? theme.colors.primary : theme.colors.textSecondary}
                      />
                    )}
                    <Text
                      style={[styles.tileName, active && styles.tileNameActive]}
                      numberOfLines={2}
                    >
                      {entry.name}
                    </Text>
                  </View>
                </PressableRow>
              );
            }
            const active = entry.kind === "file" && activePath === entry.path;
            const opening = entry.kind === "file" && openingPath === entry.path;
            return (
              <PressableRow
                style={[styles.row, active && styles.rowActive]}
                onPress={() =>
                  entry.kind === "directory"
                    ? onNavigate(entry.path)
                    : filesOpenable
                      ? void openFile(entry)
                      : undefined
                }
                disabled={
                  entry.kind === "file" &&
                  (!filesOpenable || openingPath !== null)
                }
                onLongPress={
                  entry.kind === "directory" || filesOpenable
                    ? onEntryLongPress
                      ? () => onEntryLongPress(entry)
                      : undefined
                    : undefined
                }
                pressDelay={180}
                delayLongPress={350}
                haptic="selection"
              >
                {/* PressableRow wraps children in an animated view, so the row
                    layout has to live on an inner view to stay horizontal. */}
                <View style={styles.rowInner}>
                  {opening ? (
                    <RingSpinner size={14} tone="muted" />
                  ) : (
                    <Icon
                      name={entry.kind === "directory" ? "folder" : "file"}
                      size={16}
                      color={active ? theme.colors.primary : theme.colors.textSecondary}
                    />
                  )}
                  <Text style={[styles.name, active && styles.nameActive]} numberOfLines={1}>
                    {entry.name}
                  </Text>
                  {entry.kind === "directory" ? (
                    <Icon name="chevron-right" size={14} color={theme.colors.textMuted} />
                  ) : null}
                </View>
              </PressableRow>
            );
          }}
          ListEmptyComponent={
            !loading ? <Text style={styles.empty}>{t("files.emptyFolderShort")}</Text> : null
          }
        />
      )}
      {dialogs}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    minWidth: 0,
    backgroundColor: theme.colors.background,
  },
  headerRow: {
    position: "relative",
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 48,
    paddingVertical: THEME.spacing.sm,
    zIndex: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  // Floating live agent pill over the bottom of the folder card; the slot
  // itself is touch-transparent outside the pill.
  statusSlot: {
    position: "absolute",
    bottom: 10,
    left: 10,
    right: 10,
    zIndex: 30,
  },
  // Slot for vertical centring only; the touch target is the 36×36 button
  // around the icon, not the whole left side of the title row.
  backSlot: {
    position: "absolute",
    left: 6,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleRow: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "100%",
  },
  headerActionSlot: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  // Loading spinner hangs off the text instead of sitting in its flex row, so
  // the title stays centred on the text alone.
  titleLoading: {
    position: "absolute",
    right: -20,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  title: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "500",
    letterSpacing: 0.2,
    textAlign: "center",
    color: theme.colors.text,
  },
  // Folder-level action row under the navigation title: view switch on the
  // left, folder actions on the right. zIndex keeps the import dropdown above
  // the listing.
  toolbarRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
    zIndex: 20,
  },
  toolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  viewToggle: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    // Pull the glyph itself flush with the title / grid content edge.
    marginLeft: -8,
  },
  gridContent: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    gap: THEME.spacing.sm,
  },
  gridRow: {
    gap: THEME.spacing.sm,
  },
  tile: {
    flex: 1,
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
    color: theme.colors.primary,
  },
  scroll: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  list: {
    paddingVertical: THEME.spacing.xs,
  },
  row: {
    paddingHorizontal: THEME.spacing.sm,
    borderRadius: 8,
    marginHorizontal: THEME.spacing.xs,
  },
  rowActive: {
    backgroundColor: theme.colors.surface,
  },
  nameActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  rowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    paddingVertical: 9,
  },
  name: {
    flex: 1,
    fontSize: 15,
    color: theme.colors.text,
  },
  empty: {
    fontSize: 14,
    color: theme.colors.textMuted,
    padding: THEME.spacing.md,
  },
  error: {
    fontSize: 14,
    color: theme.colors.error,
    padding: THEME.spacing.md,
  },
});

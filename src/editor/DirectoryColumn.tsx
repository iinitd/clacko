import { useEffect, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { PressableRow } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { useConnectionStore } from "../stores/connection-store";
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
  const client = useConnectionStore((state) => state.client);
  const connectionStatus = useConnectionStore((state) => state.connectionState.status);
  const [entries, setEntries] = useState<Entry[]>(() => cachedEntries ? sortEntries(cachedEntries) : []);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A file open reads and renders the document; ignore repeat taps while that
  // is still in flight instead of stacking the same expensive work.
  const [openingPath, setOpeningPath] = useState<string | null>(null);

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
          { length: (3 - (entries.length % 3)) % 3 },
          (_, index) => ({ name: "", path: `__filler-${index}`, kind: "file" as const }),
        ),
      ]
    : entries;

  const atRoot = path.length === 0;
  const parent = atRoot ? "" : path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const workspaceName = cwd.split("/").filter(Boolean).pop() || "Files";
  const title = atRoot ? workspaceName : path.split("/").filter(Boolean).pop() || path;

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
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <PressableRow
          style={styles.header}
          onPress={() => onNavigate(parent)}
          disabled={atRoot}
          haptic="light"
          scale={false}
          accessibilityLabel={atRoot ? title : t("files.upOneFolder")}
        >
          <View style={[styles.headerInner, !atRoot && styles.headerInnerNested]}>
            <View style={[styles.back, atRoot && styles.backHidden]}>
              <Icon name="chevron-right" size={15} color={theme.colors.textSecondary} />
            </View>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {loading ? <RingSpinner size={14} tone="muted" /> : null}
          </View>
        </PressableRow>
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
      </View>
      {error ? (
        <Text style={styles.error}>{error}</Text>
      ) : (
        <FlatList
          // numColumns cannot change in place; the key remounts the list when
          // the view flips or the folder changes.
          key={`${path}:${isGrid ? "grid" : "list"}`}
          style={styles.scroll}
          contentContainerStyle={isGrid ? styles.gridContent : styles.list}
          numColumns={isGrid ? 3 : 1}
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
                    entry.kind === "directory" ? onNavigate(entry.path) : void openFile(entry)
                  }
                  disabled={entry.kind === "file" && openingPath !== null}
                  onLongPress={onEntryLongPress ? () => onEntryLongPress(entry) : undefined}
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
                        name={entry.kind === "directory" ? "folder-filled" : "file"}
                        size={26}
                        color={
                          entry.kind === "directory"
                            ? theme.colors.textMuted
                            : active
                              ? theme.colors.primary
                              : theme.colors.textMuted
                        }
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
                  entry.kind === "directory" ? onNavigate(entry.path) : void openFile(entry)
                }
                disabled={entry.kind === "file" && openingPath !== null}
                onLongPress={onEntryLongPress ? () => onEntryLongPress(entry) : undefined}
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
                      name={entry.kind === "directory" ? "folder-filled" : "file"}
                      size={16}
                      color={
                        active
                          ? theme.colors.primary
                          : entry.kind === "directory"
                            ? theme.colors.textMuted
                            : theme.colors.textSecondary
                      }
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
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  header: {
    flex: 1,
  },
  // Same box and same right inset as the sheet's close button, so the two
  // icons line up on one column.
  viewToggle: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    marginRight: THEME.spacing.lg,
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
  // The whole header row is the touch target for going up one folder; the
  // arrow is only the visual affordance.
  // One left inset for the sheet: the title, the folder icons, the preview rows
  // and the preview cards all start at the same place.
  headerInner: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingLeft: THEME.spacing.lg,
    paddingRight: THEME.spacing.lg,
    paddingVertical: THEME.spacing.sm,
  },
  // Room for the back arrow, which is positioned absolutely.
  headerInnerNested: {
    paddingLeft: THEME.spacing.md + 30,
  },
  back: {
    position: "absolute",
    left: THEME.spacing.sm,
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "180deg" }],
  },
  backHidden: {
    opacity: 0,
  },
  title: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.text,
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

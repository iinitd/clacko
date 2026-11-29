import { useCallback, useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { BackendDirectoryEntry } from "../backend";
import { useConnectionStore } from "../stores/connection-store";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { hapticTap } from "../components/PressableRow";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";

interface AddWorkspacePaneProps {
  connectionId: string | null;
  /** Browsing starts here; the user can walk upward from it. */
  rootCwd: string | null;
  /** Display name for the starting folder, e.g. the default "Home" workspace. */
  rootLabel?: string | null;
  /** Topmost folder that may be browsed; going above it is disabled. */
  boundaryCwd?: string | null;
  /** Display name for the boundary folder, e.g. "Home". */
  boundaryLabel?: string | null;
  /** Label for the confirm button; defaults to "Use this folder". */
  selectLabel?: string | null;
  onSelect: (cwd: string, label: string) => void;
  bottomInset?: number;
}

function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? path;
}

function joinAbsolute(root: string, relative: string): string {
  return relative ? `${root.replace(/\/+$/, "")}/${relative}` : root.replace(/\/+$/, "");
}

function parentPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function parentAbsolute(path: string): string | null {
  const normalized = path.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return null;
  const index = normalized.lastIndexOf("/");
  if (index < 0) return null;
  return index === 0 ? "/" : normalized.slice(0, index);
}

/**
 * Folder browser for adding a workspace. The Workspace sheet presents it as its
 * own native page sheet, so this pane only owns the folder list and the confirm
 * action; the sheet header carries the title and the close button.
 */
export function AddWorkspacePane({
  connectionId,
  rootCwd,
  rootLabel,
  boundaryCwd,
  boundaryLabel,
  selectLabel,
  onSelect,
  bottomInset = 0,
}: AddWorkspacePaneProps) {
  const { t } = useI18n();
  const [browseRoot, setBrowseRoot] = useState<string | null>(rootCwd);
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<BackendDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async (nextRoot: string, nextPath: string) => {
    if (!connectionId) return;
    const client = useConnectionStore.getState().connections
      .find((connection) => connection.id === connectionId)?.client;
    if (!client) {
      setError("This connection is not available.");
      setEntries([]);
      return;
    }
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const directory = await client.listDirectory(nextRoot, nextPath);
      if (current !== generation.current) return;
      setBrowseRoot(nextRoot);
      setPath(nextPath);
      setEntries(
        directory.entries
          .filter((entry) => entry.kind === "directory")
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    } catch (cause) {
      if (current !== generation.current) return;
      // Keep the last good listing so a failed "go up" does not blank the
      // browser; the error explains why the move was refused.
      setError(cause instanceof Error ? cause.message : "Could not read this folder.");
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [connectionId]);

  useEffect(() => {
    setBrowseRoot(rootCwd);
    setPath("");
    setEntries([]);
    setError(null);
    if (rootCwd) void load(rootCwd, "");
    return () => {
      generation.current += 1;
    };
  }, [connectionId, rootCwd, load]);

  const currentAbsolute = browseRoot ? joinAbsolute(browseRoot, path) : null;
  const normalizePath = (value: string) => value.replace(/\/+$/, "");
  const atBoundary = Boolean(
    currentAbsolute &&
    boundaryCwd &&
    normalizePath(currentAbsolute) === normalizePath(boundaryCwd),
  );
  const atRoot = Boolean(
    currentAbsolute &&
    rootCwd &&
    normalizePath(currentAbsolute) === normalizePath(rootCwd),
  );
  const currentLabel = atBoundary && boundaryLabel
    ? boundaryLabel
    : atRoot && rootLabel
      ? rootLabel
      : path
        ? basename(path)
        : browseRoot
          ? basename(browseRoot)
          : "";
  const canGoUp =
    Boolean(browseRoot) &&
    !atBoundary &&
    (path.length > 0 || parentAbsolute(browseRoot!) !== null);
  const canSelect =
    Boolean(browseRoot) && !loading && !error && (path.length > 0 || browseRoot !== rootCwd);

  function goUp() {
    if (!browseRoot || loading || atBoundary) return;
    if (path) {
      void load(browseRoot, parentPath(path));
      return;
    }
    const parent = parentAbsolute(browseRoot);
    if (parent) void load(parent, "");
  }

  if (!browseRoot) {
    return (
      <View style={styles.emptyState}>
        <Text style={styles.stateText}>
          {t("files.openWorkspaceFirst")}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.pane}>
      <View style={styles.headerBand}>
        <View style={styles.pathBody}>
          <Text style={styles.pathTitle} numberOfLines={1}>
            {currentLabel || t("files.folder")}
          </Text>
        </View>
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      >
        {canGoUp ? (
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={goUp}
            onPressIn={() => hapticTap("light")}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel={t("files.goParent")}
          >
            <View style={styles.rowIcon}>
              <Icon name="chevron-up" size={15} color={THEME.colors.textMuted} />
            </View>
            <Text style={[styles.rowText, styles.parentText]}>{t("files.parentFolder")}</Text>
          </Pressable>
        ) : null}
        {entries.map((entry) => (
          <Pressable
            key={entry.path}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={() => void load(browseRoot, entry.path)}
            onPressIn={() => hapticTap("light")}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel={t("files.openEntry", { name: entry.name })}
          >
            <View style={styles.rowIcon}>
              <Icon name="folder" size={16} color={THEME.colors.textSecondary} />
            </View>
            <Text style={styles.rowText} numberOfLines={1}>
              {entry.name}
            </Text>
            <Icon name="chevron-right" size={14} color={THEME.colors.textMuted} />
          </Pressable>
        ))}
        {loading ? (
          <View style={styles.stateRow}>
            <RingSpinner size={14} color={THEME.colors.primary} />
            <Text style={styles.stateText}>{t("files.loadingFolders")}</Text>
          </View>
        ) : null}
        {!loading && !error && entries.length === 0 ? (
          <Text style={styles.stateText}>{t("files.emptyFolder")}</Text>
        ) : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: THEME.spacing.md + bottomInset }]}>
        <Text style={styles.selection}>
          {currentAbsolute ? currentAbsolute : t("files.selectionHint")}
        </Text>
        <Pressable
          style={({ pressed }) => [
            styles.selectButton,
            !canSelect && styles.selectButtonDisabled,
            pressed && canSelect && styles.selectButtonPressed,
          ]}
          onPress={() => {
            if (!canSelect || !currentAbsolute) return;
            hapticTap("medium");
            onSelect(currentAbsolute, currentLabel);
          }}
          disabled={!canSelect}
          accessibilityRole="button"
          accessibilityLabel={canSelect
            ? (selectLabel ?? t("files.addAsWorkspace", { name: currentLabel }))
            : t("files.selectFolder")}
        >
          <Text style={[styles.selectButtonText, !canSelect && styles.selectButtonTextDisabled]}>
            {selectLabel ?? t("files.useThisFolder")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pane: {
    flex: 1,
    backgroundColor: THEME.colors.surface,
  },
  emptyState: {
    flex: 1,
    padding: THEME.spacing.lg,
    backgroundColor: THEME.colors.surface,
  },
  headerBand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    backgroundColor: THEME.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: THEME.colors.border,
  },
  pathBody: {
    flex: 1,
    minWidth: 0,
  },
  pathTitle: {
    fontSize: 16,
    letterSpacing: 0.2,
    color: THEME.colors.text,
  },
  list: {
    flex: 1,
    backgroundColor: THEME.colors.background,
  },
  listContent: {
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: THEME.spacing.xs,
    borderRadius: 9,
  },
  rowIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  parentText: {
    color: THEME.colors.textSecondary,
  },
  rowPressed: {
    backgroundColor: THEME.colors.backgroundSecondary,
  },
  rowText: {
    flex: 1,
    fontSize: 15,
    color: THEME.colors.text,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: THEME.spacing.xl,
  },
  stateText: {
    fontSize: 14,
    color: THEME.colors.textSecondary,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: THEME.spacing.sm,
  },
  error: {
    fontSize: 14,
    color: THEME.colors.error,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: THEME.spacing.sm,
  },
  footer: {
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.md,
    backgroundColor: THEME.colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: THEME.colors.border,
  },
  selection: {
    fontSize: 12,
    lineHeight: 17,
    color: THEME.colors.textMuted,
  },
  selectButton: {
    height: 46,
    borderRadius: THEME.radii.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: THEME.colors.primary,
  },
  selectButtonDisabled: {
    backgroundColor: THEME.colors.surface,
  },
  selectButtonPressed: {
    opacity: 0.85,
  },
  selectButtonText: {
    fontSize: 15,
    fontWeight: "600",
    color: THEME.colors.background,
  },
  selectButtonTextDisabled: {
    color: THEME.colors.textMuted,
  },
});

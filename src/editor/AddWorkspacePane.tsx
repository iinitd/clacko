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
import { PromptDialog } from "../components/PromptDialog";
import { showToast } from "../components/Toast";
import { importFilesToWorkspace } from "./import-file";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { hapticTap } from "../components/PressableRow";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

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
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [browseRoot, setBrowseRoot] = useState<string | null>(rootCwd);
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<BackendDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const generation = useRef(0);
  const client = useConnectionStore((state) =>
    state.connections.find((connection) => connection.id === connectionId)?.client ?? null,
  );
  // Folders can be created wherever the backend supports it (the built-in
  // local workspace, and OpenCode through its shell). Importing files is still
  // a local-workspace action.
  const canCreateFolder = Boolean(client?.createDirectory);
  const canImportFiles = client?.kind === "local";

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

  async function createFolder(name: string) {
    const value = name.trim();
    if (!value || !currentAbsolute || !client?.createDirectory) return;
    try {
      await client.createDirectory(currentAbsolute, value);
      hapticTap("selection");
      if (browseRoot) void load(browseRoot, path);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t("files.operationFailed"));
    }
  }

  async function importFiles() {
    if (!currentAbsolute) return;
    try {
      const result = await importFilesToWorkspace(currentAbsolute, "");
      if (result.canceled) return;
      showToast(
        result.imported === 1
          ? t("files.importedOne")
          : t("files.importedMany", { count: result.imported }),
      );
      if (browseRoot) void load(browseRoot, path);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t("files.couldNotImport"));
    }
  }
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
  const canSelect =
    Boolean(browseRoot) && !loading && !error && (path.length > 0 || browseRoot !== rootCwd);
  // The local backend addresses folders with file:// URIs; showing that under
  // the list is noise. Present the chain from Home instead.
  const displayPath = (() => {
    if (!currentAbsolute) return "";
    const base = boundaryCwd ?? rootCwd;
    const baseLabel = boundaryCwd ? boundaryLabel ?? rootLabel : rootLabel;
    if (base) {
      const root = normalizePath(base);
      const current = normalizePath(currentAbsolute);
      if (current === root) return baseLabel || basename(root);
      if (current.startsWith(`${root}/`)) {
        const rest = current
          .slice(root.length + 1)
          .split("/")
          .filter(Boolean)
          .join(" / ");
        return [baseLabel || basename(root), rest].filter(Boolean).join(" / ");
      }
    }
    return currentAbsolute.replace(/^file:\/\//, "");
  })();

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
      {canCreateFolder || canImportFiles ? (
        <View style={styles.actionBand}>
          {canCreateFolder ? (
            <Pressable
              style={({ pressed }) => [styles.actionPill, pressed && styles.actionPillPressed]}
              onPress={() => {
                hapticTap("light");
                setNewFolderOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("files.newFolder")}
            >
              <Icon name="plus" size={13} color={theme.colors.textSecondary} />
              <Text style={styles.actionPillText}>{t("files.newFolder")}</Text>
            </Pressable>
          ) : null}
          {canImportFiles ? (
            <Pressable
              style={({ pressed }) => [styles.actionPill, pressed && styles.actionPillPressed]}
              onPress={() => {
                hapticTap("light");
                void importFiles();
              }}
              accessibilityRole="button"
              accessibilityLabel={t("chat.importFiles")}
            >
              <Icon name="plus" size={13} color={theme.colors.textSecondary} />
              <Text style={styles.actionPillText}>{t("chat.importFiles")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* The title is the way up, exactly like the file sheet's folder header:
          the whole row is the target and the arrow is the hint. */}
      <Pressable
        style={({ pressed }) => [styles.headerBand, pressed && !atBoundary && styles.rowPressed]}
        onPress={goUp}
        disabled={atBoundary || loading}
        onPressIn={() => {
          if (!atBoundary) hapticTap("light");
        }}
        accessibilityRole="button"
        accessibilityLabel={
          atBoundary ? currentLabel || t("files.folder") : t("files.upOneFolder")
        }
      >
        <View style={[styles.headerInner, !atBoundary && styles.headerInnerNested]}>
          <View style={[styles.back, atBoundary && styles.backHidden]}>
            <Icon name="chevron-right" size={15} color={theme.colors.textSecondary} />
          </View>
          <Text style={styles.pathTitle} numberOfLines={1}>
            {currentLabel || t("files.folder")}
          </Text>
          {loading ? <RingSpinner size={14} tone="muted" /> : null}
        </View>
      </Pressable>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      >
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
              <Icon name="folder" size={16} color={theme.colors.textSecondary} />
            </View>
            <Text style={styles.rowText} numberOfLines={1}>
              {entry.name}
            </Text>
            <Icon name="chevron-right" size={14} color={theme.colors.textMuted} />
          </Pressable>
        ))}
        {loading ? (
          <View style={styles.stateRow}>
            <RingSpinner size={14} />
            <Text style={styles.stateText}>{t("files.loadingFolders")}</Text>
          </View>
        ) : null}
        {!loading && !error && entries.length === 0 ? (
          <Text style={styles.stateText}>{t("files.emptyFolder")}</Text>
        ) : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: THEME.spacing.md + bottomInset }]}>
        <Text style={styles.selection} numberOfLines={2}>
          {displayPath || t("files.selectionHint")}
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

      <PromptDialog
        visible={newFolderOpen}
        title={t("files.newFolderTitle")}
        placeholder={t("files.newFolder")}
        confirmLabel={t("files.createFolder")}
        onCancel={() => setNewFolderOpen(false)}
        onSubmit={(value) => {
          setNewFolderOpen(false);
          void createFolder(value);
        }}
      />
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  pane: {
    flex: 1,
    backgroundColor: theme.colors.surface,
  },
  emptyState: {
    flex: 1,
    padding: THEME.spacing.lg,
    backgroundColor: theme.colors.surface,
  },
  headerBand: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  headerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingLeft: THEME.spacing.md,
    paddingRight: THEME.spacing.md,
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
  pathTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.text,
  },
  actionBand: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: THEME.spacing.xl,
    paddingVertical: THEME.spacing.sm,
    backgroundColor: theme.colors.surface,
  },
  actionPill: {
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
  actionPillPressed: { opacity: 0.6 },
  actionPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  list: {
    flex: 1,
    backgroundColor: theme.colors.background,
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
  rowPressed: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  rowText: {
    flex: 1,
    fontSize: 15,
    color: theme.colors.text,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: THEME.spacing.xl,
  },
  stateText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: THEME.spacing.sm,
  },
  error: {
    fontSize: 14,
    color: theme.colors.error,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: THEME.spacing.sm,
  },
  footer: {
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  selection: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  selectButton: {
    height: 46,
    borderRadius: THEME.radii.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.primary,
  },
  selectButtonDisabled: {
    backgroundColor: theme.colors.surface,
  },
  selectButtonPressed: {
    opacity: 0.85,
  },
  selectButtonText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.background,
  },
  selectButtonTextDisabled: {
    color: theme.colors.textMuted,
  },
});

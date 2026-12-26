import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { PromptDialog } from "../components/PromptDialog";
import { ImportDropdown } from "../components/ImportDropdown";
import { showToast } from "../components/Toast";
import { importFilesToWorkspace, importPhotosToWorkspace } from "./import-file";
import { DirectoryColumn } from "./DirectoryColumn";
import { Icon } from "../components/Icon";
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

function parentAbsolute(path: string): string | null {
  const normalized = path.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return null;
  const index = normalized.lastIndexOf("/");
  if (index < 0) return null;
  return index === 0 ? "/" : normalized.slice(0, index);
}

/**
 * Folder browser for adding a workspace. The main body is exactly the same
 * `DirectoryColumn` used by the file tree (list + grid, shared view preference,
 * centered folder title, toolbar); the only difference is that files cannot be
 * opened. The confirm footer sits outside the card, on the grey canvas.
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
  const [refreshToken, setRefreshToken] = useState(0);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const client = useConnectionStore((state) =>
    state.connections.find((connection) => connection.id === connectionId)?.client ?? null,
  );
  // Folders and file imports follow the backend's capabilities: the built-in
  // local workspace has both, and OpenCode implements them over its HTTP API.
  const canCreateFolder = Boolean(client?.createDirectory);
  const canImportFiles = Boolean(client?.writeBinaryFile);
  const handleDirectoryState = useCallback((loading: boolean, error: string | null) => {
    setDirectoryLoading(loading);
    setDirectoryError(error);
  }, []);

  useEffect(() => {
    setBrowseRoot(rootCwd);
    setPath("");
    setDirectoryLoading(false);
    setDirectoryError(null);
  }, [connectionId, rootCwd]);

  const currentAbsolute = browseRoot ? joinAbsolute(browseRoot, path) : null;
  const normalizePath = (value: string) => value.replace(/\/+$/, "");
  const atBoundary = Boolean(
    currentAbsolute &&
    boundaryCwd &&
    normalizePath(currentAbsolute) === normalizePath(boundaryCwd),
  );
  const atStart = Boolean(
    currentAbsolute &&
    rootCwd &&
    normalizePath(currentAbsolute) === normalizePath(rootCwd),
  );
  const currentLabel = atBoundary && boundaryLabel
    ? boundaryLabel
    : atStart && rootLabel
      ? rootLabel
      : path
        ? basename(path)
        : browseRoot
          ? basename(browseRoot)
          : "";
  const canGoAboveRoot = Boolean(browseRoot && !atBoundary && parentAbsolute(browseRoot));
  const canSelect =
    Boolean(browseRoot) &&
    !directoryLoading &&
    !directoryError &&
    (path.length > 0 || browseRoot !== rootCwd);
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

  function goAboveRoot() {
    if (!canGoAboveRoot || !browseRoot) return;
    const parent = parentAbsolute(browseRoot);
    if (!parent) return;
    setPath("");
    setBrowseRoot(parent);
  }

  async function createFolder(name: string) {
    const value = name.trim();
    if (!value || !currentAbsolute || !client?.createDirectory) return;
    try {
      await client.createDirectory(currentAbsolute, value);
      hapticTap("selection");
      setRefreshToken((token) => token + 1);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t("files.operationFailed"));
    }
  }

  async function announceImport(result: { imported: number; canceled: boolean }) {
    if (result.canceled) return;
    showToast(
      result.imported === 1
        ? t("files.importedOne")
        : t("files.importedMany", { count: result.imported }),
    );
    setRefreshToken((token) => token + 1);
  }

  async function importFiles() {
    if (!currentAbsolute || !client?.writeBinaryFile) return;
    try {
      await announceImport(await importFilesToWorkspace(client, currentAbsolute, ""));
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t("files.couldNotImport"));
    }
  }

  async function importPhotos() {
    if (!currentAbsolute || !client?.writeBinaryFile) return;
    try {
      await announceImport(await importPhotosToWorkspace(client, currentAbsolute, ""));
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t("files.couldNotImport"));
    }
  }

  const toolbar = canCreateFolder || canImportFiles ? (
    <View style={styles.toolbar}>
      {canCreateFolder ? (
        <Pressable
          style={({ pressed }) => [styles.toolbarPill, pressed && styles.toolbarPillPressed]}
          onPress={() => {
            hapticTap("light");
            setNewFolderOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel={t("files.newFolder")}
        >
          <Icon name="plus" size={13} color={theme.colors.textSecondary} />
          <Text style={styles.toolbarPillText}>{t("files.newFolder")}</Text>
        </Pressable>
      ) : null}
      {canImportFiles ? (
        <ImportDropdown onFiles={importFiles} onPhotos={importPhotos} />
      ) : null}
    </View>
  ) : undefined;

  return (
    <View style={styles.pane}>
      <View style={styles.canvas}>
        <View style={styles.card}>
          {browseRoot ? (
            <DirectoryColumn
              cwd={browseRoot}
              path={path}
              refreshToken={refreshToken}
              rootTitle={path === "" ? currentLabel || undefined : undefined}
              onRootUp={canGoAboveRoot ? goAboveRoot : undefined}
              filesOpenable={false}
              connectionId={connectionId}
              onStateChange={handleDirectoryState}
              toolbar={toolbar}
              onNavigate={setPath}
              onOpenFile={async () => {}}
            />
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.stateText}>
                {t("files.openWorkspaceFirst")}
              </Text>
            </View>
          )}
        </View>
      </View>

      <View
        style={[
          styles.footer,
          { paddingBottom: THEME.spacing.md + bottomInset },
        ]}
      >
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
  // Same grey canvas + white rounded card geometry as the file browser.
  pane: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  canvas: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 10,
    paddingBottom: 10,
  },
  card: {
    flex: 1,
    minHeight: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  emptyState: {
    flex: 1,
    justifyContent: "center",
    padding: THEME.spacing.lg,
  },
  stateText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: THEME.spacing.sm,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  toolbarPill: {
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
  toolbarPillPressed: { opacity: 0.6 },
  toolbarPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  // Full-bleed white confirm bar pinned to the bottom edge, outside the card.
  footer: {
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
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

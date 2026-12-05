import { useCallback, useEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { Icon } from "../components/Icon";
import { PressableRow } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { useI18n } from "../i18n";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { THEME } from "../styles/theme";
import { appWorkspaceRoot } from "../storage/app-paths";
import type { ManageableEntry } from "./use-local-file-actions";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? path;
}

function parentPath(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

export function LocalMoveSheet({
  visible,
  cwd,
  entry,
  onCancel,
  onMove,
}: {
  visible: boolean;
  cwd: string | null;
  entry: ManageableEntry | null;
  onCancel: () => void;
  onMove: (folder: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async (nextPath: string) => {
    if (!cwd) return;
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const client = useConnectionStore.getState().client;
      if (!client) throw new Error("Not connected to backend");
      const directory = await client.listDirectory(cwd, nextPath);
      if (current !== generation.current) return;
      setEntries(
        directory.entries
          .filter((item) => item.kind === "directory")
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((item) => ({ name: item.name, path: item.path })),
      );
      setPath(nextPath);
    } catch (cause) {
      if (current !== generation.current) return;
      setError(cause instanceof Error ? cause.message : t("files.operationFailed"));
      setEntries([]);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [cwd, t]);

  useEffect(() => {
    if (!visible) {
      generation.current += 1;
      return;
    }
    setPath("");
    setEntries([]);
    setError(null);
    if (cwd) void load("");
  }, [visible, cwd, load]);

  let rootLabel = cwd ? basename(cwd) : "";
  try {
    if (cwd && cwd.replace(/\/+$/, "") === appWorkspaceRoot()) rootLabel = "Home";
  } catch {
    // Fall back to the folder name outside the local workspace.
  }
  const currentLabel = path ? basename(path) : rootLabel;
  const parent = parentPath(entry?.path ?? "");
  const insideSource = Boolean(
    entry?.kind === "directory" &&
    (path === entry.path || path.startsWith(`${entry.path}/`)),
  );
  const canMove = Boolean(entry && !loading && !error && path !== parent && !insideSource);
  const absoluteTarget = cwd ? joinPath(cwd.replace(/\/+$/, ""), path) : null;
  const pathLabel = [rootLabel, ...path.split("/").filter(Boolean)].join(" / ");

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      allowSwipeDismissal
      onRequestClose={onCancel}
      onDismiss={onCancel}
    >
      <View style={styles.sheet}>
        <View style={styles.header}>
          <View style={styles.headerSide} />
          <Text style={styles.title} numberOfLines={1}>{t("files.move")}</Text>
          <Pressable
            onPress={onCancel}
            hitSlop={8}
            style={[styles.headerSide, styles.headerAction]}
            accessibilityRole="button"
            accessibilityLabel={t("common.close")}
          >
            <Icon name="close" size={18} color={theme.colors.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.selection}>
          <Text style={styles.fileName} numberOfLines={1}>{entry?.name ?? ""}</Text>
        </View>

        <ScrollView
          style={styles.list}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
        >
          {path ? (
            <PressableRow
              style={styles.row}
              pressedStyle={styles.rowPressed}
              onPress={() => void load(parentPath(path))}
              haptic="light"
              scale={false}
            >
              <View style={styles.rowIcon}>
                <Icon name="chevron-up" size={15} color={theme.colors.textMuted} />
              </View>
              <Text style={[styles.rowText, styles.parentText]}>{t("files.parentFolder")}</Text>
            </PressableRow>
          ) : null}

          {entries.map((item) => (
            <PressableRow
              key={item.path}
              style={styles.row}
              pressedStyle={styles.rowPressed}
              onPress={() => void load(item.path)}
              haptic="light"
              scale={false}
            >
              <View style={styles.rowIcon}>
                <Icon name="folder" size={16} color={theme.colors.textSecondary} />
              </View>
              <Text style={styles.rowText} numberOfLines={1}>{item.name}</Text>
              <Icon name="chevron-right" size={14} color={theme.colors.textMuted} />
            </PressableRow>
          ))}

          {loading ? (
            <View style={styles.stateRow}>
              <RingSpinner size={14} />
              <Text style={styles.stateText}>{t("files.loadingFolders")}</Text>
            </View>
          ) : null}
          {!loading && !error && entries.length === 0 ? (
            <Text style={styles.empty}>{t("files.emptyFolder")}</Text>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: insets.bottom + THEME.spacing.md }]}>
          <Text style={styles.selectionText} numberOfLines={1}>
            {t("files.moveTo")} {pathLabel}
          </Text>
          <PressableRow
            style={[styles.moveButton, !canMove && styles.moveButtonDisabled]}
            onPress={() => {
              if (canMove && absoluteTarget) onMove(absoluteTarget);
            }}
            disabled={!canMove}
            haptic="medium"
            scale={false}
            accessibilityRole="button"
            accessibilityLabel={t("files.moveHere")}
          >
            <Text style={[styles.moveButtonText, !canMove && styles.moveButtonTextDisabled]}>
              {t("files.moveHere")}
            </Text>
          </PressableRow>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  sheet: {
    flex: 1,
    backgroundColor: theme.colors.surface,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  headerSide: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerAction: {
    alignItems: "center",
  },
  title: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  selection: {
    gap: 2,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  fileName: {
    fontSize: 16,
    letterSpacing: 0.2,
    color: theme.colors.text,
  },
  selectionText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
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
  rowPressed: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  rowIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    flex: 1,
    fontSize: 15,
    color: theme.colors.text,
  },
  parentText: {
    color: theme.colors.textSecondary,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: THEME.spacing.xl,
  },
  stateText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  empty: {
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
  moveButton: {
    height: 46,
    borderRadius: THEME.radii.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.primary,
  },
  moveButtonDisabled: {
    backgroundColor: theme.colors.surface,
  },
  moveButtonText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
  moveButtonTextDisabled: {
    color: theme.colors.textMuted,
  },
});

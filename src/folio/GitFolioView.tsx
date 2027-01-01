import { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { BackendGitInfo } from "../backend";
import { FolioHeader } from "./FolioHeader";
import { RingSpinner } from "../components/RingSpinner";
import { useConnectionStore } from "../stores/connection-store";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Built-in system Folio shown when the workspace root is a Git repository.
export function GitFolioView({ cwd }: { cwd: string }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const client = useConnectionStore((state) => state.client);
  const [info, setInfo] = useState<BackendGitInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client || !cwd) return;
    if (!client.getGitInfo) {
      setInfo(null);
      setError(t("git.unsupported"));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await client.getGitInfo(cwd);
      setInfo(next);
      if (!next) setError(t("git.unsupported"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  }, [client, cwd, t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <View style={styles.canvasArea}>
      <View style={styles.card}>
        <FolioHeader
          title={t("git.title")}
          rightAction={{ icon: "refresh", label: t("git.reload"), onPress: () => void load() }}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {loading ? (
            <View style={styles.state}>
              <RingSpinner size={16} tone="muted" />
              <Text style={styles.stateText}>{t("git.loading")}</Text>
            </View>
          ) : error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : info ? (
            <>
              <View style={styles.branchRow}>
                <Text style={styles.branchLabel}>branch</Text>
                <Text style={styles.branchName} numberOfLines={1}>
                  {info.branch}
                </Text>
              </View>
              <Text style={styles.sectionTitle}>
                {t("git.changes")} · {info.changes.length}
              </Text>
              {info.changes.length === 0 ? (
                <Text style={styles.clean}>{t("git.clean")}</Text>
              ) : (
                info.changes.map((change) => (
                  <View key={`${change.status}:${change.path}`} style={styles.changeRow}>
                    <Text style={styles.changeStatus}>{change.status}</Text>
                    <Text style={styles.changePath} numberOfLines={1}>
                      {change.path}
                    </Text>
                  </View>
                ))
              )}
              {info.commits.length > 0 ? (
                <>
                  <Text style={[styles.sectionTitle, styles.commitsTitle]}>
                    {t("git.commits")}
                  </Text>
                  {info.commits.map((commit) => (
                    <View key={commit.hash} style={styles.commitRow}>
                      <Text style={styles.commitHash}>{commit.hash.slice(0, 7)}</Text>
                      <Text style={styles.commitSubject} numberOfLines={1}>
                        {commit.subject}
                      </Text>
                    </View>
                  ))}
                </>
              ) : null}
            </>
          ) : null}
        </ScrollView>
      </View>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  canvasArea: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 10,
    backgroundColor: theme.colors.canvas,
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
  scroll: { flex: 1, minHeight: 0 },
  content: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 40,
  },
  state: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 40,
  },
  stateText: {
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  errorBox: {
    paddingVertical: 24,
  },
  errorText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: theme.colors.textSecondary,
  },
  branchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
    marginBottom: 16,
  },
  branchLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: theme.colors.textMuted,
    textTransform: "uppercase",
  },
  branchName: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textMuted,
    marginBottom: 8,
  },
  commitsTitle: {
    marginTop: 20,
  },
  clean: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  changeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  changeStatus: {
    width: 26,
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  changePath: {
    flex: 1,
    fontSize: 13.5,
    color: theme.colors.text,
  },
  commitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 7,
  },
  commitHash: {
    width: 58,
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textMuted,
  },
  commitSubject: {
    flex: 1,
    fontSize: 13.5,
    color: theme.colors.text,
  },
});

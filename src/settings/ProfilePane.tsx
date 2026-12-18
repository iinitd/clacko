import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { PressableRow } from "../components/PressableRow";
import { PromptDialog } from "../components/PromptDialog";
import { showToast } from "../components/Toast";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { useAgentActivityStore } from "../stores/agent-activity-store";
import { useConnectionStore } from "../stores/connection-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { useBackendCatalogStore } from "../stores/backend-catalog-store";
import { useSessionStore } from "../stores/session-store";
import { sumTokenCounts, useTokenLedgerStore } from "../stores/token-ledger-store";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { THEME } from "../styles/theme";
import { useI18n, type Language } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

const DAY_MS = 24 * 60 * 60 * 1000;

function localeFor(language: Language): string {
  return language === "zh" ? "zh-CN" : "en-US";
}

function formatCount(value: number, language: Language): string {
  try {
    return new Intl.NumberFormat(localeFor(language)).format(Math.max(0, Math.round(value)));
  } catch {
    return String(Math.max(0, Math.round(value)));
  }
}

function formatTokens(value: number): string {
  if (value < 1000) return `${Math.round(value)}`;
  if (value < 1_000_000) return `${Math.round(value / 100) / 10}k`;
  return `${Math.round(value / 100_000) / 10}M`;
}

function formatDate(iso: string, language: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(localeFor(language), {
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

function formatShortDate(iso: string, language: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(localeFor(language), {
      month: "short",
      day: "numeric",
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

function dayNumber(iso: string): number {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return 1;
  start.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(1, Math.floor((today.getTime() - start.getTime()) / DAY_MS) + 1);
}

function workspaceName(cwd: string): string | null {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
  return name || null;
}

interface RecentSessionRow {
  id: string;
  connectionId: string;
  agentId: string;
  cwd: string;
  workspaceId: string | null;
  title: string | null;
  updatedAt: string;
  connection: string;
  workspace: string | null;
}

/**
 * The "Me" tab: a local nickname plus the usage numbers this device can see.
 * Everything here is derived from the cached catalog and preferences, so the
 * tab stays useful offline and never asks a backend for a new endpoint.
 */
export function ProfilePane({ onSessionOpened }: { onSessionOpened?: () => void } = {}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t, language } = useI18n();
  const username = usePreferencesStore((state) => state.username);
  const setUsername = usePreferencesStore((state) => state.setUsername);
  const firstLaunchAt = usePreferencesStore((state) => state.firstLaunchAt);
  const setFirstLaunchAt = usePreferencesStore((state) => state.setFirstLaunchAt);
  const recentSessions = usePreferencesStore((state) => state.recentSessions);
  const recentWorkspaces = usePreferencesStore((state) => state.recentWorkspaces);
  const entries = useBackendCatalogStore((state) => state.entries);
  // Lifetime totals this device accumulated. Kept separately from the catalog
  // so archiving or deleting a session does not subtract its tokens.
  const ledgerTokens = useTokenLedgerStore((state) => sumTokenCounts(state.totals));
  const dailyTokens = useTokenLedgerStore((state) => state.dailyTokens);
  const [nameOpen, setNameOpen] = useState(false);

  const earliestKnown = useMemo(() => {
    const times: number[] = [];
    const push = (value?: string | null) => {
      if (!value) return;
      const at = Date.parse(value);
      if (Number.isFinite(at)) times.push(at);
    };
    for (const entry of entries) {
      for (const { agent } of entry.sessions) push(agent.createdAt);
    }
    for (const session of recentSessions) push(session.updatedAt);
    for (const workspace of recentWorkspaces) push(workspace.lastOpenedAt);
    return times.length > 0 ? Math.min(...times) : null;
  }, [entries, recentSessions, recentWorkspaces]);

  const sessionsLoaded = entries.some((entry) => entry.sessionsLoaded);

  // Existing installs predate `firstLaunchAt`. Use the oldest session or
  // remembered workspace; a genuinely new install only writes today once a
  // catalog page has loaded, so an early empty refresh cannot freeze the date.
  useEffect(() => {
    if (firstLaunchAt) return;
    if (earliestKnown !== null) {
      setFirstLaunchAt(new Date(earliestKnown).toISOString());
    } else if (sessionsLoaded) {
      setFirstLaunchAt(new Date().toISOString());
    }
  }, [earliestKnown, firstLaunchAt, sessionsLoaded, setFirstLaunchAt]);

  const stats = useMemo(() => {
    let sessions = 0;
    let workspaces = 0;
    let tokens = 0;
    let weekSessions = 0;
    const modelCounts = new Map<string, number>();
    const recent: RecentSessionRow[] = [];
    const now = Date.now();

    for (const entry of entries) {
      workspaces += entry.workspaces.length;
      for (const { agent } of entry.sessions) {
        sessions += 1;
        if (agent.model) {
          modelCounts.set(agent.model, (modelCounts.get(agent.model) ?? 0) + 1);
        }
        const updated = Date.parse(agent.updatedAt);
        if (Number.isFinite(updated) && now - updated <= 7 * DAY_MS) weekSessions += 1;
        const usage = agent.usage;
        if (usage) {
          tokens += (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) +
            (usage.cachedTokens ?? 0) + (usage.reasoningTokens ?? 0);
        }
        if (!agent.archivedAt) {
          recent.push({
            id: `${entry.connectionId}:${agent.id}`,
            connectionId: entry.connectionId,
            agentId: agent.id,
            cwd: agent.cwd,
            workspaceId: agent.workspaceId ?? null,
            title: agent.title,
            updatedAt: agent.updatedAt,
            connection: entry.label,
            workspace: workspaceName(agent.cwd),
          });
        }
      }
    }

    const topModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    recent.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));

    return {
      sessions,
      workspaces,
      tokens,
      weekSessions,
      topModel: topModel?.split("/").pop() ?? null,
      recent: recent.slice(0, 3),
    };
  }, [entries]);

  const startedAt = firstLaunchAt ?? (earliestKnown !== null ? new Date(earliestKnown).toISOString() : null);
  const days = startedAt ? dayNumber(startedAt) : 1;
  const displayName = username.trim() || t("me.defaultName");
  const initial = Array.from(displayName)[0]?.toUpperCase() ?? "";
  const tokenValue = ledgerTokens > 0
    ? formatTokens(ledgerTokens)
    : stats.tokens > 0
      ? formatTokens(stats.tokens)
      : "—";

  function openRecentSession(session: RecentSessionRow) {
    const connection = useConnectionStore.getState();
    if (connection.activeConnectionId === session.connectionId &&
      useSessionStore.getState().agentId === session.agentId) {
      onSessionOpened?.();
      return;
    }
    const openingStore = useWriterOpeningStore.getState();
    if (openingStore.opening) return;
    // Leave the settings sheet on the tap, matching the session switcher. The
    // writer screen has its own opening state; waiting for the metadata read
    // here made the row feel stuck behind a spinner.
    const request = openingStore.open({
      connectionId: session.connectionId,
      agentId: session.agentId,
      cwd: session.cwd,
      workspaceId: session.workspaceId,
    });
    onSessionOpened?.();
    void request.then((opened) => {
      if (!opened) {
        showToast(useWriterOpeningStore.getState().error ?? t("me.openSessionFailed"));
        return;
      }
      useAgentActivityStore.getState().markSeen(session.connectionId, [session.agentId]);
    }).catch((error) => {
      showToast(error instanceof Error ? error.message : t("me.openSessionFailed"));
    });
  }

  return (
    <>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.hero}>
          <View style={styles.avatar}>
            {initial ? (
              <Text style={styles.avatarText}>{initial}</Text>
            ) : (
              <Icon name="user" size={26} color={theme.colors.textSecondary} />
            )}
          </View>
          <View style={styles.heroBody}>
            <PressableRow
              style={styles.nameRow}
              haptic="light"
              scale={false}
              onPress={() => setNameOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={t("me.editName")}
            >
              <Text style={styles.name} numberOfLines={1}>{displayName}</Text>
              <Icon name="edit" size={14} color={theme.colors.textMuted} />
            </PressableRow>
            <View style={styles.heroMeta}>
              <View style={styles.dayBadge}>
                <Text style={styles.dayBadgeText}>
                  {t("me.dayBadge", { days: formatCount(days, language) })}
                </Text>
              </View>
              {startedAt ? (
                <Text style={styles.memberSince}>
                  {t("me.memberSince", { date: formatDate(startedAt, language) })}
                </Text>
              ) : null}
            </View>
          </View>
        </View>

        <Text style={styles.sectionLabel}>{t("me.usageSection")}</Text>
        <View style={styles.statsGrid}>
          <View style={styles.statCard}>
            <View style={styles.statPairRow}>
              <View style={styles.statPairItem}>
                <Text style={styles.statValue} numberOfLines={1}>
                  {formatCount(stats.sessions, language)}
                </Text>
                <Text style={styles.statLabel}>{t("me.sessions")}</Text>
              </View>
              <View style={styles.statPairItem}>
                <Text style={styles.statValue} numberOfLines={1}>
                  {formatCount(stats.workspaces, language)}
                </Text>
                <Text style={styles.statLabel}>{t("me.workspaces")}</Text>
              </View>
            </View>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statValue} numberOfLines={1}>{tokenValue}</Text>
            <Text style={styles.statLabel}>{t("me.tokens")}</Text>
          </View>
        </View>

        <Text style={styles.sectionLabel}>{t("me.activitySection")}</Text>
        <ActivityHeatmap dailyTokens={dailyTokens} />

        <Text style={styles.sectionLabel}>{t("me.overviewSection")}</Text>
        <View style={styles.card}>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t("me.weekSessions")}</Text>
            <Text style={styles.detailValue}>{t("me.sessionsValue", { count: formatCount(stats.weekSessions, language) })}</Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t("me.topModel")}</Text>
            <Text style={styles.detailValue} numberOfLines={1}>
              {stats.topModel ?? t("me.noModel")}
            </Text>
          </View>
        </View>

        <Text style={styles.sectionLabel}>{t("me.recentSection")}</Text>
        <View style={styles.card}>
          {stats.recent.length > 0 ? stats.recent.map((session, index) => {
            const title = session.title?.trim() || t("me.untitledSession");
            return (
              <View key={session.id}>
                {index > 0 ? <View style={styles.divider} /> : null}
                <PressableRow
                  style={styles.recentRow}
                  haptic="selection"
                  scale={false}
                  onPress={() => openRecentSession(session)}
                  accessibilityRole="button"
                  accessibilityLabel={title}
                >
                  <View style={styles.recentGlyph}>
                    <Icon name="chat" size={14} color={theme.colors.textSecondary} />
                  </View>
                  <View style={styles.recentBody}>
                    <Text style={styles.recentTitle} numberOfLines={1}>
                      {title}
                    </Text>
                    <Text style={styles.recentMeta} numberOfLines={1}>
                      {`${session.workspace ?? session.connection} · ${formatShortDate(session.updatedAt, language)}`}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
                </PressableRow>
              </View>
            );
          }) : (
            <Text style={styles.emptyText}>{t("me.recentEmpty")}</Text>
          )}
        </View>

        <Text style={styles.note}>{t("me.statsNote")}</Text>
      </ScrollView>

      <PromptDialog
        visible={nameOpen}
        title={t("me.nameDialogTitle")}
        message={t("me.nameDialogMessage")}
        placeholder={t("me.namePlaceholder")}
        initialValue={username}
        confirmLabel={t("common.save")}
        onCancel={() => setNameOpen(false)}
        onSubmit={(value) => {
          setUsername(value.trim().slice(0, 40));
          setNameOpen(false);
        }}
      />
    </>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  content: {
    padding: THEME.spacing.lg,
    gap: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xxl,
  },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.lg,
    padding: THEME.spacing.lg,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surface,
  },
  avatarText: {
    fontSize: 26,
    fontWeight: "600",
    color: theme.colors.text,
  },
  heroBody: {
    flex: 1,
    gap: 4,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  name: {
    flexShrink: 1,
    fontSize: 20,
    fontWeight: "600",
    color: theme.colors.text,
  },
  memberSince: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  heroMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  dayBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surface,
  },
  dayBadgeText: {
    fontSize: 11,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  sectionLabel: {
    marginTop: THEME.spacing.md,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.colors.textSecondary,
  },
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: THEME.spacing.sm,
  },
  statCard: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 78,
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  statPairRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
  },
  statPairItem: {
    flex: 1,
    gap: 2,
  },
  statValue: {
    fontSize: 22,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    color: theme.colors.text,
  },
  statLabel: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  card: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.xs,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: THEME.spacing.md,
    paddingVertical: 11,
  },
  detailLabel: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  detailValue: {
    flexShrink: 1,
    fontSize: 14,
    color: theme.colors.text,
    textAlign: "right",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border,
  },
  recentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingVertical: 10,
  },
  recentGlyph: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
  },
  recentBody: {
    flex: 1,
    gap: 2,
  },
  recentTitle: {
    fontSize: 14,
    fontWeight: "500",
    color: theme.colors.text,
  },
  recentMeta: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  emptyText: {
    paddingVertical: THEME.spacing.md,
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.textMuted,
  },
  note: {
    marginTop: THEME.spacing.md,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
    color: theme.colors.textMuted,
  },
});

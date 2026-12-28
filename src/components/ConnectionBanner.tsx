import { StyleSheet, Text, View } from "react-native";
import { PressableRow } from "./PressableRow";
import { RingSpinner } from "./RingSpinner";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export type ConnectionBannerStatus = "connected" | "connecting" | "offline" | "error";

/**
 * One strip that owns the live state of a connection: its status, a failure
 * reason, and the action that fixes it. The connection's name and address can
 * be passed in, or left out when the host screen already shows them above.
 *
 * The workspace sidebar and the session list both render this, so a reconnect
 * reads the same in either place. The banner is a standalone card; its parent
 * decides the outer margins.
 */
export function ConnectionBanner({
  label,
  detail,
  status,
  stateLabel: stateLabelOverride,
  message,
  actionLabel,
  onAction,
  style,
}: {
  /** The connection's own name. Omitted when the host screen already shows it. */
  label?: string | null;
  /** The endpoint or provider shown beside the name. */
  detail?: string | null;
  status: ConnectionBannerStatus;
  /** Replaces the state text derived from `status` (for errors outside the connection itself). */
  stateLabel?: string | null;
  /** A failure reason, shown on a second line inside the banner. */
  message?: string | null;
  actionLabel?: string | null;
  onAction?: () => void;
  style?: import("react-native").StyleProp<import("react-native").ViewStyle>;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const connecting = status === "connecting";
  const tone =
    status === "error"
      ? {
          background: theme.colors.errorSoft,
          border: theme.colors.errorBorder,
          accent: theme.colors.errorText,
          dot: theme.colors.error,
        }
      : {
          background: theme.colors.surface,
          border: theme.colors.borderSoft,
          accent: theme.colors.textMuted,
          dot: status === "connected" ? theme.colors.success : theme.colors.textMuted,
        };
  const stateLabel =
    stateLabelOverride ??
    (status === "connecting"
      ? t("workspace.connecting")
      : status === "offline"
        ? t("workspace.offline")
        : status === "error"
          ? t("workspace.error")
          : t("workspace.connected"));

  const action = actionLabel && onAction ? (
    <PressableRow
      style={styles.action}
      scale={false}
      haptic="light"
      hitSlop={8}
      onPress={(event) => {
        event.stopPropagation?.();
        onAction();
      }}
      accessibilityRole="button"
      accessibilityLabel={actionLabel}
    >
      <Text style={[styles.actionText, { color: tone.accent }]}>{actionLabel}</Text>
    </PressableRow>
  ) : null;

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: tone.background, borderColor: tone.border },
        style,
      ]}
    >
      <View style={styles.mainRow}>
        <View style={styles.status}>
          {connecting ? (
            <RingSpinner size={12} color={tone.dot} />
          ) : (
            <View style={[styles.dot, { backgroundColor: tone.dot }]} />
          )}
        </View>
        {label ? (
          <Text style={styles.label} numberOfLines={1}>
            {label}
          </Text>
        ) : null}
        {detail ? (
          <Text style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
        <Text style={[styles.state, { color: tone.accent }]}>{stateLabel}</Text>
        {message ? null : action}
      </View>
      {message ? (
        <View style={styles.messageRow}>
          <Text style={[styles.message, { color: tone.accent }]} numberOfLines={2}>
            {message}
          </Text>
          {action}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  banner: {
    flexDirection: "column",
    gap: 4,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surface,
  },
  mainRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 18,
  },
  status: {
    width: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    flexShrink: 0,
    maxWidth: "46%",
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: 0.1,
    color: theme.colors.text,
  },
  detail: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  state: {
    flexShrink: 0,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  messageRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: THEME.spacing.sm,
    // Line the message up under the name, not under the status column.
    paddingLeft: 20,
  },
  message: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.errorText,
    opacity: 0.85,
  },
  action: {
    flexShrink: 0,
    paddingVertical: 2,
    paddingHorizontal: 2,
    marginLeft: "auto",
  },
  actionText: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
});

import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Polygon, Polyline } from "react-native-svg";
import { useSessionStore } from "../stores/session-store";
import { useAgentActivitySummary } from "../hooks/use-agent-progress";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { Icon } from "../components/Icon";
import { TypingDots } from "../components/TypingDots";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Host-level "agent is working" banner. Rendered above the active preview
// Renderer (markdown, web-preview, lark-working-copy, …) so every plugin
// surface gets the same affordance — a progress summary that doubles as the
// shortcut to open the agent pane. Lives outside the plugin layer on
// purpose: all plugins share the same session, so a single banner keyed off
// isStreaming is correct for every one of them.
interface ContentActivityBannerProps {
  onPress?: () => void;
}

export function ActivityStrip({ onPress }: { onPress?: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const running = useSessionStore((state) => state.isStreaming);
  const { t } = useI18n();
  const activity = useAgentActivitySummary();
  if (!running) return null;
  const tappable = !!onPress;
  const label = activity ? activity.label : t("chat.agentWorking");
  const steps =
    activity && activity.steps > 1
      ? t("chat.steps", { count: activity.steps })
      : null;
  return (
    <Pressable
      style={({ pressed }) => [styles.strip, pressed && tappable ? styles.contentPressed : null]}
      onPress={onPress}
      disabled={!tappable}
      accessibilityRole={tappable ? "button" : undefined}
      accessibilityLabel={tappable ? t("chat.openAgentChat") : undefined}
    >
      <TypingDots />
      <Text style={styles.stripLabel} numberOfLines={1}>
        {label}
      </Text>
      {steps ? (
        <Text style={styles.stripSteps} numberOfLines={1}>
          {steps}
        </Text>
      ) : null}
      {activity?.preview ? (
        <Text style={styles.stripPreview} numberOfLines={1} ellipsizeMode="tail">
          {activity.preview}
        </Text>
      ) : (
        <View style={styles.stripPreviewFill} />
      )}
      {tappable ? (
        <Icon name="chevron-right" size={14} color={theme.colors.textSubtle} />
      ) : null}
    </Pressable>
  );
}

export function ContentActivityBanner({ onPress }: ContentActivityBannerProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const running = useSessionStore((state) => state.isStreaming);
  const { t } = useI18n();
  const activity = useAgentActivitySummary();
  if (!running) return null;
  const tappable = !!onPress;
  const label = activity ? activity.label : t("chat.agentWorking");
  const steps =
    activity && activity.steps > 1
      ? t("chat.steps", { count: activity.steps })
      : null;
  const inner = (
    <>
      <View style={styles.labelRow}>
        <TypingDots />
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
        {steps ? <Text style={styles.meta}>{steps}</Text> : null}
      </View>
      {activity?.preview ? (
        <Text style={styles.preview} numberOfLines={2} ellipsizeMode="tail">
          {activity.preview}
        </Text>
      ) : null}
    </>
  );
  return (
    <Pressable
      style={styles.banner}
      onPress={onPress}
      disabled={!tappable}
      accessibilityRole={tappable ? "button" : undefined}
      accessibilityLabel={tappable ? t("chat.openAgentChat") : undefined}
    >
      {({ pressed }) => (
        <>
          <Svg
            width={18}
            height={10}
            viewBox="0 0 18 10"
            pointerEvents="none"
            style={styles.agentTail}
          >
            <Polygon
              points="0.75,10 9,0.75 17.25,10"
              fill={theme.colors.surface}
            />
            <Polyline
              points="0.75,9.5 9,0.75 17.25,9.5"
              fill="none"
              stroke={theme.colors.border}
              strokeWidth={1}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
          <View
            style={[
              styles.content,
              pressed && tappable ? styles.contentPressed : null,
            ]}
          >
            {inner}
          </View>
        </>
      )}
    </Pressable>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  banner: {
    position: "relative",
    zIndex: 31,
    overflow: "visible",
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  // Slim live strip at the top of a card, under the title bar. Shown in both
  // the document card and the folder card while the agent is working; tapping
  // it switches to the conversation page.
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surfaceTranslucent,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  stripLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  stripSteps: {
    fontSize: 11,
    color: theme.colors.textSubtle,
  },
  stripPreview: {
    flex: 1,
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  stripPreviewFill: {
    flex: 1,
  },
  // The banner is as tall as its content now, so this wrapper must not be
  // flex:1 — a zero-basis child of an auto-height parent collapses.
  content: {},
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  contentPressed: {
    opacity: 0.68,
  },
  // The 18px SVG sits 15px from the edge, so its centre lands exactly 24px
  // from the right — the centre of the Host's Agent action. Its outline is an
  // open polyline: only the two diagonals are stroked, never the joined base.
  agentTail: {
    position: "absolute",
    top: -9,
    right: 15,
  },
  label: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  meta: {
    fontSize: 11,
    color: theme.colors.textSubtle,
  },
  // Aligned with the label, so the dots read as the bullet for the whole block.
  preview: {
    marginTop: 3,
    marginLeft: 24,
    fontSize: 14,
    lineHeight: 19,
    color: theme.colors.textMuted,
  },
});

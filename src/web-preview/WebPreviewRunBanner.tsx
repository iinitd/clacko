import { TouchableOpacity, Text, StyleSheet } from "react-native";
import { useSessionStore } from "../stores/session-store";
import { useAgentProgressSummary } from "../hooks/use-agent-progress";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface WebPreviewRunBannerProps {
  onPress?: () => void;
}

export function WebPreviewRunBanner({ onPress }: WebPreviewRunBannerProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const running = useSessionStore((state) => state.isStreaming);
  const progress = useAgentProgressSummary();
  if (!running) return null;
  const summary = progress || "Agent is working…";
  const content = (
    <>
      <Icon name="chat" size={16} color={theme.colors.text} />
      <Text style={styles.summary} numberOfLines={2}>
        {summary}
      </Text>
      <RingSpinner size={14} />
    </>
  );
  if (!onPress) {
    return <TouchableOpacity activeOpacity={1} style={styles.banner} disabled>{content}</TouchableOpacity>;
  }
  return (
    <TouchableOpacity
      activeOpacity={0.6}
      style={styles.banner}
      onPress={onPress}
      accessibilityLabel={t("chat.openAgentChat")}
    >
      {content}
    </TouchableOpacity>
  );
}
const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  summary: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    color: theme.colors.textSecondary,
  },
});

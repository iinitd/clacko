import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text } from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { HalfSheet } from "./HalfSheet";
import { SelectableText } from "./SelectableText";
import { Icon } from "./Icon";
import { PressableRow } from "./PressableRow";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/** The tap that opens a sheet should be felt, not just seen. */
export function hapticLongPress() {
  if (Platform.OS !== "web") {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid);
  }
}

/**
 * A message's text in a half sheet, where a native text view gives real
 * selection: highlight, drag handles and the usual edit menu.
 */
function formatMessageTime(iso: string, language: "zh" | "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return iso;
  }
}

export function SelectableSheet({
  visible,
  text,
  timestamp,
  onClose,
}: {
  visible: boolean;
  text: string;
  timestamp?: string;
  onClose: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t, language } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!visible) setCopied(false);
  }, [visible]);

  return (
    <HalfSheet
      visible={visible}
      title={t("chat.message")}
      onClose={onClose}
      headerActions={
        <PressableRow
          style={styles.action}
          haptic="light"
          scale={false}
          onPress={() => {
            void Clipboard.setStringAsync(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          accessibilityRole="button"
          accessibilityLabel={copied ? t("chat.copied") : t("chat.copyMessage")}
        >
          <Icon
            name={copied ? "check" : "copy"}
            size={16}
            color={theme.colors.textSecondary}
          />
        </PressableRow>
      }
    >
      {timestamp ? (
        <Text style={styles.timestamp}>{formatMessageTime(timestamp, language)}</Text>
      ) : null}
      <SelectableText text={text} style={styles.text} />
    </HalfSheet>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  action: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  timestamp: {
    marginBottom: THEME.spacing.sm,
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  text: {
    fontSize: 16,
    lineHeight: 24,
    color: theme.colors.text,
  },
});

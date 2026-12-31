import { Image, StyleSheet, Text, View } from "react-native";
import { BotAvatar } from "./BotAvatar";
import { Icon } from "./Icon";
import { usePreferencesStore } from "../stores/preferences-store";
import { useI18n } from "../i18n";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * Shared circular avatar used by both sides of the chat stream. Bot avatars
 * use the doodle picker; the user side currently falls back to the generic
 * person glyph, and already accepts a custom image URI for a future profile
 * avatar picker.
 */
export function MessageAvatar({
  role,
  avatar,
  imageUri,
  size = 28,
}: {
  role: "assistant" | "user";
  /** Bot doodle id when role is "assistant". */
  avatar?: string | null;
  /** User-defined avatar image when available. */
  imageUri?: string | null;
  size?: number;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const username = usePreferencesStore((state) => state.username);
  const displayName = username.trim() || t("me.defaultName");
  const initial = Array.from(displayName)[0]?.toUpperCase() ?? "";
  const glyphSize = Math.round(size * (role === "assistant" ? 0.54 : 0.42));

  return (
    <View
      style={[
        styles.slot,
        role === "assistant" ? styles.assistantSlot : styles.userSlot,
        { width: size, height: size, borderRadius: size / 2 },
      ]}
    >
      {role === "assistant" ? (
        avatar === null ? null : (
          <BotAvatar avatar={avatar} size={glyphSize} color={theme.colors.text} />
        )
      ) : imageUri ? (
        <Image source={{ uri: imageUri }} style={styles.userImage} resizeMode="cover" />
      ) : initial ? (
        <Text style={[styles.userInitial, { fontSize: Math.round(size * 0.406) }]}>
          {initial}
        </Text>
      ) : (
        <Icon name="user" size={glyphSize} color={theme.colors.text} />
      )}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  slot: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.backgroundSecondary,
    overflow: "hidden",
  },
  assistantSlot: {},
  userSlot: {},
  userImage: {
    width: "100%",
    height: "100%",
    borderRadius: THEME.radii.full,
  },
  userInitial: {
    fontWeight: "600",
    color: theme.colors.text,
  },
});

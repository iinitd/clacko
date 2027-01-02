import { View, type ColorValue } from "react-native";
import {
  PIXEL_DOODLE_IDS,
  WORKSPACE_DOODLE_IDS,
  WorkspaceDoodle,
  type AvatarDoodleId,
} from "./WorkspaceDoodle";
import { AnimatedBotDoodle } from "./BotAvatarAnimated";
import { useTheme } from "../styles/use-appearance";

/**
 * Bot avatars currently offered in the picker: only the colored pixel set for
 * now. The original hand-drawn ids stay valid for stored bots and rendering.
 */
export const BOT_AVATAR_IDS = PIXEL_DOODLE_IDS;
export type BotAvatarId = AvatarDoodleId;
export const DEFAULT_BOT_AVATAR: BotAvatarId = "pixel-robot";

const BOT_AVATAR_SET = new Set<string>([...WORKSPACE_DOODLE_IDS, ...PIXEL_DOODLE_IDS]);

export function parseBotAvatar(value?: string | null): BotAvatarId | null {
  if (!value) return null;
  return BOT_AVATAR_SET.has(value) ? (value as BotAvatarId) : null;
}

export function resolveBotAvatar(value?: string | null): BotAvatarId {
  return parseBotAvatar(value) ?? DEFAULT_BOT_AVATAR;
}

/**
 * A bot's avatar. Unselected bots show the static doodle; the currently
 * selected bot plays its own content-driven animation.
 */
export function BotAvatar({
  avatar,
  size = 22,
  color,
  animated = false,
}: {
  avatar?: string | null;
  size?: number;
  color?: ColorValue;
  animated?: boolean;
}) {
  const theme = useTheme();
  const resolved = resolveBotAvatar(avatar);
  const tint = color ?? theme.colors.textSecondary;

  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {animated ? (
        <AnimatedBotDoodle name={resolved} size={size} color={tint} />
      ) : (
        <WorkspaceDoodle name={resolved} size={size} color={tint} />
      )}
    </View>
  );
}

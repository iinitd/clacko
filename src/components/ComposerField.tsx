import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import { File } from "expo-file-system";
import { Icon } from "./Icon";
import { ImageViewer } from "./ImageViewer";
import { hapticClack, hapticTap } from "./PressableRow";
import { PressableRow } from "./PressableRow";
import {
  COMPACT_COMPOSER_ICON_SIZE,
  useCompactComposerStyles,
} from "./compact-composer-styles";
import type { BackendAttachment } from "../backend";
import { useActiveConnectionStatus, useConnectionStore, useLocalApiReady } from "../stores/connection-store";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { isWeb } from "../constants/platform";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import { useComposerScopeStore } from "../stores/composer-scope-store";

const EMPTY_IMAGES: PendingImage[] = [];

/** The name the composer addresses, with the built-in local server falling back to Clacko. */
export function useComposerName(): string {
  const { t } = useI18n();
  const name = useConnectionStore((state) => {
    const saved = state.savedConnections.find(
      (entry) => entry.id === state.activeConnectionId,
    );
    return saved?.alias?.trim() ?? "";
  });
  return name || t("chat.clackoName");
}

/**
 * The composer addresses the server it talks to: "Talk to Bloop". The name is
 * the one chosen when the connection was added, so the field reads as the
 * conversation it belongs to rather than as a generic prompt.
 *
 * When that server is not reachable the line says so instead of inviting a
 * message into a field that cannot send. Local and remote connections share
 * this path, so both report "offline" and "connecting" the same way.
 */
/**
 * Why the composer cannot take input right now, or null when it can. Tapping a
 * disabled field shows this instead of doing nothing.
 */
export function useComposerStatusHint(): string | null {
  const { t } = useI18n();
  const displayName = useComposerName();
  const status = useActiveConnectionStatus();
  const apiReady = useLocalApiReady();
  if (!apiReady) return t("chat.needModelKey");
  if (status === "connecting" || status === "idle") {
    return t("chat.connectingHint", { name: displayName });
  }
  if (status !== "connected") return t("chat.offlineHint", { name: displayName });
  return null;
}

export function useComposerPlaceholder(): string {
  const { t } = useI18n();
  const displayName = useComposerName();
  const status = useActiveConnectionStatus();
  // "idle" is the state before the first attempt and after a disconnect; the
  // app keeps retrying, so it reads as connecting rather than as a dead link.
  if (status === "connecting" || status === "idle") {
    return t("chat.connectingTo", { name: displayName });
  }
  if (status !== "connected") return t("chat.offlineName", { name: displayName });
  return t("chat.talkTo", { name: displayName });
}

export interface PendingImage {
  id: string;
  name: string;
  mime: string;
  base64: string;
  uri: string;
}

export async function pickImageAttachment(): Promise<PendingImage | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    quality: 0.8,
    base64: true,
  });
  if (result.canceled) return null;
  const asset = result.assets?.[0];
  if (!asset) return null;
  const base64 = asset.base64 ?? (await new File(asset.uri).base64());
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: asset.fileName ?? `image-${Date.now()}.jpg`,
    mime: asset.mimeType ?? "image/jpeg",
    base64,
    uri: asset.uri,
  };
}

/** Images waiting to be sent from one composer. With a scope key they are cached per workspace/bot. */
export function usePendingImages(scopeKey?: string) {
  const { t } = useI18n();
  const [localImages, setLocalImages] = useState<PendingImage[]>([]);
  const [picking, setPicking] = useState(false);
  const scopedImages = useComposerScopeStore((state) =>
    scopeKey ? state.images[scopeKey] ?? EMPTY_IMAGES : EMPTY_IMAGES,
  );
  const images = scopeKey ? scopedImages : localImages;

  const update = useCallback(
    (updater: (previous: PendingImage[]) => PendingImage[]) => {
      if (scopeKey) useComposerScopeStore.getState().updateImages(scopeKey, updater);
      else setLocalImages(updater);
    },
    [scopeKey],
  );

  const pick = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    try {
      const image = await pickImageAttachment();
      if (image) update((prev) => [...prev, image]);
    } catch {
      Alert.alert(t("composer.couldNotAttach"), t("composer.couldNotAttachBody"));
    } finally {
      setPicking(false);
    }
  }, [picking, t, update]);

  const remove = useCallback((id: string) => {
    update((prev) => prev.filter((image) => image.id !== id));
  }, [update]);

  const clear = useCallback(() => {
    if (scopeKey) useComposerScopeStore.getState().setImages(scopeKey, []);
    else setLocalImages([]);
  }, [scopeKey]);
  // Put a failed send's images back into the strip.
  const restore = useCallback((next: PendingImage[]) => {
    if (scopeKey) useComposerScopeStore.getState().setImages(scopeKey, next);
    else setLocalImages(next);
  }, [scopeKey]);

  return { images, picking, pick, remove, clear, restore };
}

export function toBackendAttachments(images: PendingImage[]): BackendAttachment[] | undefined {
  if (images.length === 0) return undefined;
  return images.map(({ name, mime, base64 }) => ({ name, mime, base64 }));
}

interface ComposerFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  placeholder: string;
  editable?: boolean;
  variant?: "standalone" | "embedded";
  sendDisabled?: boolean;
  images: PendingImage[];
  onRemoveImage: (id: string) => void;
  onPickImage?: () => void;
  /** Keeps the attach button visible but unusable, e.g. while the session connects. */
  attachDisabled?: boolean;
  pickingImage?: boolean;
  onKeyPress?: (event: {
    nativeEvent: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
    preventDefault?: () => void;
  }) => void;
  secondaryAction?: { label: string; onPress: () => void; disabled: boolean };
  onStop?: () => void;
  stopVisible?: boolean;
}

/**
 * The composer shared by the chat pane and the document comment bar: one text
 * field, one send affordance, and the same image attachment strip. Callers keep
 * their own draft state and own what "send" means — the chat pane dispatches to
 * the session, the document bar adds the document context around the comment.
 */
export function ComposerField({
  value,
  onChangeText,
  onSend,
  placeholder,
  editable = true,
  variant = "standalone",
  sendDisabled,
  images,
  onRemoveImage,
  onPickImage,
  attachDisabled = false,
  pickingImage = false,
  onKeyPress,
  secondaryAction,
  onStop,
  stopVisible = false,
}: ComposerFieldProps) {
  const styles = useThemedStyles(makeStyles);
  const compactStyles = useCompactComposerStyles();
  const theme = useTheme();
  const { t } = useI18n();
  const disabled = sendDisabled ?? (!value.trim() && images.length === 0);

  // The field grows with the text up to three lines, then scrolls inside the
  // same box. Below the threshold the composer stays a pill; past it, the pill
  // becomes a rounded rectangle so the text has a straight edge to live against.
  // The single-line floor is the text box itself (line height + padding), so
  // the first line sits on the pill's centre line like the attach and send
  // icons. A taller floor leaves the top-aligned multiline text above them.
  const minInputHeight = variant === "embedded" ? 40 : 22 + 8;
  const maxInputHeight = variant === "embedded" ? 84 : 82;
  const verticalPadding = variant === "embedded" ? 18 : 8;
  const horizontalPadding = variant === "embedded" ? 8 : 14;
  // A hidden copy of the text measures the wrapped height. `contentSize` on the
  // input itself only tracks explicit newlines reliably once the field has a
  // fixed height, so long single lines that wrap visually were never counted.
  const [fieldWidth, setFieldWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  // Which pending image is open full-screen, if any.
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  // Sending clears the strip while the viewer may still be up; close it rather
  // than leave an index pointing at an image that no longer exists.
  useEffect(() => {
    if (viewerIndex !== null && viewerIndex >= images.length) setViewerIndex(null);
  }, [images.length, viewerIndex]);
  const inputHeight = Math.min(
    maxInputHeight,
    Math.max(minInputHeight, contentHeight + verticalPadding),
  );
  const expanded = inputHeight > minInputHeight + 1;

  return (
    <View style={variant === "embedded" ? styles.embeddedRow : styles.row}>
      {fieldWidth > 0 ? (
        <Text
          pointerEvents="none"
          style={[styles.measure, { width: Math.max(1, fieldWidth - horizontalPadding) }]}
          onLayout={(event) => {
            const height = Math.ceil(event.nativeEvent.layout.height);
            if (height !== contentHeight) setContentHeight(height);
          }}
        >
          {value || " "}
        </Text>
      ) : null}
      {images.length > 0 ? (
        <View style={styles.attachmentRow}>
          {images.map((image, index) => (
            <View key={image.id} style={styles.attachmentThumbWrap}>
              <Pressable
                onPress={() => {
                  hapticTap("light");
                  setViewerIndex(index);
                }}
                accessibilityRole="imagebutton"
                accessibilityLabel={t("composer.openImage", { index: index + 1, count: images.length })}
              >
                <Image source={{ uri: image.uri }} style={styles.attachmentThumb} />
              </Pressable>
              <TouchableOpacity
                style={styles.attachmentRemove}
                onPress={() => {
                  hapticTap("light");
                  onRemoveImage(image.id);
                }}
                hitSlop={8}
                accessibilityLabel={t("composer.removeImage")}
              >
                <Text style={styles.attachmentRemoveText}>×</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.pillRow}>
        <View
          style={[
            variant === "embedded"
              ? [compactStyles.pill, styles.pillFill]
              : styles.pill,
            { alignItems: expanded ? "flex-end" : "center" },
            expanded && styles.pillExpanded,
          ]}
        >
          {onPickImage ? (
            <TouchableOpacity
              style={[
                styles.attachButton,
                (pickingImage || !editable || attachDisabled) && styles.attachButtonDisabled,
              ]}
              onPress={() => {
                hapticTap("light");
                onPickImage?.();
              }}
              disabled={pickingImage || !editable || attachDisabled}
              hitSlop={8}
              accessibilityLabel={t("composer.attachImage")}
            >
              <Icon name="image" size={17} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
          <TextInput
            style={[
              variant === "embedded"
                ? [compactStyles.input, styles.inputWeb]
                : styles.input,
              { height: inputHeight, maxHeight: maxInputHeight },
              // Single line: shrink the box to the line itself and let the
              // pill's `alignItems: center` place it, the same way the attach
              // icon and send button are placed. Padding inside a taller box
              // left the text sitting off their centre line.
              variant === "embedded" && !expanded && styles.embeddedSingleLine,
            ]}
            onLayout={(event) => {
              const width = Math.ceil(event.nativeEvent.layout.width);
              if (width > 0 && width !== fieldWidth) setFieldWidth(width);
            }}
            // Keep scrolling enabled at all times: with a clamped height the
            // text view follows the caret, which is what makes a long draft
            // readable while typing.
            scrollEnabled
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={theme.colors.textMuted}
            multiline
            editable={editable}
            onSubmitEditing={onSend}
            onKeyPress={onKeyPress}
            submitBehavior="submit"
            returnKeyType="send"
          />
          <PressableRow
            style={[
              variant === "embedded" ? compactStyles.send : styles.send,
              disabled && (
                variant === "embedded" ? compactStyles.sendDisabled : styles.sendDisabled
              ),
            ]}
            onPress={() => {
              hapticClack();
              onSend();
            }}
            disabled={disabled}
            haptic="none"
            scale={0.92}
          >
            <View style={variant === "embedded" ? compactStyles.sendInner : styles.sendInner}>
              <Icon
                name="send"
                size={variant === "embedded" ? 21 : 22}
                color={disabled ? theme.colors.textMuted : theme.colors.onSignature}
              />
            </View>
          </PressableRow>
          {secondaryAction ? (
            <PressableRow
              style={[styles.secondaryAction, secondaryAction.disabled && styles.secondaryActionDisabled]}
              onPress={secondaryAction.onPress}
              disabled={secondaryAction.disabled}
              haptic="light"
              scale={0.95}
            >
              <Text style={styles.secondaryActionText}>{secondaryAction.label}</Text>
            </PressableRow>
          ) : null}
        </View>
        {stopVisible && onStop ? (
          <TouchableOpacity
            style={[styles.cancelButton, variant === "embedded" && styles.cancelButtonEmbedded]}
            onPress={onStop}
            hitSlop={6}
            accessibilityLabel={t("composer.stopGenerating")}
          >
            <Icon
              name="stop"
              size={variant === "embedded" ? COMPACT_COMPOSER_ICON_SIZE : 16}
              color={theme.colors.error}
            />
          </TouchableOpacity>
        ) : null}
      </View>
      <ImageViewer
        images={images.map((image) => image.uri)}
        index={viewerIndex}
        onClose={() => setViewerIndex(null)}
      />
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  row: {
    gap: THEME.spacing.xs,
  },
  embeddedRow: {
    gap: 3,
  },
  pillRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
  },
  pill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderRadius: THEME.radii.full,
    paddingLeft: THEME.spacing.md,
    paddingRight: 9,
    paddingVertical: 6,
  },
  pillFill: {
    flex: 1,
  },
  pillExpanded: {
    borderRadius: THEME.radii.xl,
  },
  measure: {
    position: "absolute",
    left: -10000,
    top: 0,
    fontSize: 16,
    lineHeight: 22,
    fontFamily: THEME.fonts.sans,
  },
  input: {
    flex: 1,
    paddingHorizontal: 7,
    paddingVertical: 4,
    fontSize: 16,
    lineHeight: 22,
    color: theme.colors.text,
    ...(isWeb ? { outlineStyle: "none" as unknown as undefined } : null),
  },
  inputWeb: {
    ...(isWeb ? { outlineStyle: "none" as unknown as undefined } : null),
  },
  attachButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  attachButtonDisabled: {
    opacity: 0.35,
  },
  embeddedSingleLine: {
    height: 22,
    minHeight: 0,
    paddingTop: 0,
    paddingBottom: 0,
  },
  send: {
    width: 29,
    height: 29,
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.signature,
    overflow: "hidden",
  },
  sendInner: {
    width: 29,
    height: 29,
    alignItems: "center",
    justifyContent: "center",
  },
  sendDisabled: {
    backgroundColor: theme.colors.ripple,
  },
  secondaryAction: {
    height: 32,
    paddingHorizontal: THEME.spacing.md,
    borderRadius: THEME.radii.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accentSoft,
    marginLeft: 6,
  },
  secondaryActionDisabled: {
    opacity: 0.5,
  },
  secondaryActionText: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.accent,
  },
  cancelButton: {
    width: 29,
    height: 29,
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.surface,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  cancelButtonEmbedded: {
    width: 27,
    height: 27,
  },
  attachmentRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.xs,
  },
  attachmentThumbWrap: {
    position: "relative",
  },
  attachmentThumb: {
    width: 56,
    height: 56,
    borderRadius: THEME.radii.md,
    backgroundColor: theme.colors.surface,
  },
  attachmentRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.overlayStrong,
  },
  attachmentRemoveText: {
    // Always light: the badge sits on the dark overlay over a photo, in both
    // themes (onPrimary flips dark in dark mode).
    color: theme.colors.textOnImage,
    fontSize: 15,
    lineHeight: 15,
    fontWeight: "600",
  },
});

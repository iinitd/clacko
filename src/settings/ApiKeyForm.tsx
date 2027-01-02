import { useState } from "react";
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useShallow } from "zustand/react/shallow";
import {
  useConnectionStore,
  type LocalProviderKey,
  type SavedBackendConnection,
} from "../stores/connection-store";
import { LOCAL_PROVIDER_PRESETS } from "../backend/local/presets";
import { RingSpinner } from "../components/RingSpinner";
import { CompactSwitch } from "../components/CompactSwitch";
import { Icon } from "../components/Icon";
import { THEME } from "../styles/theme";
import { hapticTap } from "../components/PressableRow";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * Edits one model API key on the built-in local connection. New keys append to
 * the saved list; existing keys replace their slot. The form keeps a local
 * draft so backing out leaves the saved list untouched.
 */
export function ApiKeyForm({
  connection,
  index,
  onSaved,
}: {
  connection: SavedBackendConnection;
  /** Existing provider slot to edit, or null to add a new key. */
  index: number | null;
  onSaved?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const { setLocalProviders, setAlias, updateConnectionFromForm } = useConnectionStore(
    useShallow((state) => ({
      setLocalProviders: state.setLocalProviders,
      setAlias: state.setAlias,
      updateConnectionFromForm: state.updateConnectionFromForm,
    })),
  );

  const saved = index !== null ? connection.localProviders?.[index] : undefined;
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? "");
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? "");
  const [presetId, setPresetId] = useState(saved?.preset ?? "custom");
  const [format, setFormat] = useState<NonNullable<LocalProviderKey["format"]>>(
    saved?.format ?? "auto",
  );
  const [enabled, setEnabled] = useState(saved?.enabled !== false);
  const [showKey, setShowKey] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isNew = index === null;
  const presetLabel =
    LOCAL_PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.label
    ?? t("connection.apiPresetCustom");

  function currentProviders() {
    const latest = useConnectionStore
      .getState()
      .savedConnections.find((entry) => entry.id === connection.id);
    return {
      latest,
      providers: latest?.localProviders ?? connection.localProviders ?? [],
    };
  }

  async function persist(next: LocalProviderKey[]) {
    if (saving) return;
    const { latest } = currentProviders();
    setSaving(true);
    setErrorMessage(null);
    try {
      setLocalProviders(next);
      setAlias(latest?.alias ?? connection.alias ?? "");
      await updateConnectionFromForm(connection.id);
      onSaved?.();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t("connection.couldNotConnect");
      setErrorMessage(message);
      if (Platform.OS !== "web") {
        Alert.alert(t("connection.connectionFailed"), message);
      }
    } finally {
      setSaving(false);
    }
  }

  function handleSave() {
    const { providers } = currentProviders();
    const nextProvider: LocalProviderKey = {
      apiKey,
      baseUrl,
      preset: presetId,
      format,
      enabled,
    };
    const next =
      index !== null
        ? providers.map((provider, i) => (i === index ? nextProvider : provider))
        : [...providers, nextProvider];
    void persist(next);
  }

  function handleRemove() {
    if (index === null) return;
    Alert.alert(
      t("connection.removeApiKeyTitle"),
      t("connection.removeApiKeyBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("connection.removeApiKey"),
          style: "destructive",
          onPress: () => {
            const { providers } = currentProviders();
            void persist(providers.filter((_, i) => i !== index));
          },
        },
      ],
    );
  }

  return (
    <View style={styles.form}>
      <View style={styles.section}>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t("connection.enableApiKey")}</Text>
          <View style={styles.enableValue}>
            <CompactSwitch
              value={enabled}
              onValueChange={(value) => {
                hapticTap("selection");
                setEnabled(value);
              }}
              disabled={saving}
              accessibilityLabel={t("connection.enableApiKey")}
            />
          </View>
        </View>
      </View>

      <View style={styles.section}>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
          onPress={() => {
            hapticTap("light");
            setPresetOpen((open) => !open);
          }}
          disabled={saving}
          accessibilityRole="button"
          accessibilityState={{ expanded: presetOpen }}
        >
          <Text style={styles.rowLabel}>{t("connection.apiPreset")}</Text>
          <View style={styles.rowValue}>
            <Text style={styles.rowValueText}>{presetLabel}</Text>
            <Icon
              name={presetOpen ? "chevron-up" : "chevron-down"}
              size={16}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>
        {presetOpen ? (
          <View>
            {LOCAL_PROVIDER_PRESETS.map((preset) => {
              const active = (presetId ?? "custom") === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  style={({ pressed }) => [
                    styles.subOptionRow,
                    pressed && styles.rowPressed,
                  ]}
                  onPress={() => {
                    hapticTap("selection");
                    setPresetId(preset.id);
                    setBaseUrl((current) =>
                      preset.id === "custom" ? current : preset.baseUrl,
                    );
                    setFormat(preset.format);
                    setPresetOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.subOptionText, active && styles.subOptionTextActive]}>
                    {preset.label}
                  </Text>
                  {active ? <Icon name="check" size={16} color={theme.colors.text} /> : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={styles.separator} />
        <View style={styles.pillRow}>
          <Text style={styles.rowLabel}>{t("connection.apiFormat")}</Text>
          <View style={styles.pillOptions}>
            {(
              [
                ["auto", t("connection.apiFormatAuto")],
                ["openai", "OpenAI"],
                ["anthropic", "Anthropic"],
              ] as const
            ).map(([value, label]) => {
              const active = format === value;
              return (
                <Pressable
                  key={value}
                  style={({ pressed }) => [
                    styles.pill,
                    active && styles.pillActive,
                    pressed && styles.pillPressed,
                  ]}
                  onPress={() => {
                    hapticTap("selection");
                    setFormat(value);
                  }}
                  disabled={saving}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.pillText, active && styles.pillTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <Text style={styles.inlineHint}>{t("connection.apiFormatHint")}</Text>

        <View style={styles.separator} />
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t("connection.apiKey")}</Text>
          <TextInput
            style={styles.rowInput}
            value={apiKey}
            onChangeText={setApiKey}
            editable={!saving}
            placeholder="sk-..."
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showKey}
          />
          <TouchableOpacity
            style={styles.revealButton}
            onPress={() => {
              hapticTap("light");
              setShowKey((visible) => !visible);
            }}
            accessibilityRole="button"
            accessibilityLabel={
              showKey ? t("connection.hidePassword") : t("connection.showPassword")
            }
          >
            <Icon
              name={showKey ? "eye-off" : "eye"}
              size={17}
              color={theme.colors.textMuted}
            />
          </TouchableOpacity>
        </View>

        <View style={styles.separator} />
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t("connection.baseUrl")}</Text>
          <TextInput
            style={styles.rowInput}
            value={baseUrl}
            onChangeText={setBaseUrl}
            editable={!saving}
            placeholder="https://api.openai.com/v1"
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
        </View>
      </View>

      <View style={styles.guideCard}>
        <Text style={styles.guideText}>{t("connection.localKeysHint")}</Text>
      </View>

      {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
      <TouchableOpacity
        style={[styles.button, saving && styles.buttonDisabled]}
        onPress={() => {
          hapticTap("medium");
          handleSave();
        }}
        disabled={saving}
        activeOpacity={0.85}
      >
        {saving ? (
          <RingSpinner size={16} color={theme.colors.onPrimary} trackColor={theme.colors.onPrimaryTrack} />
        ) : (
          <Text style={styles.buttonText}>
            {isNew ? t("workspace.addApiKey") : t("connection.saveChanges")}
          </Text>
        )}
      </TouchableOpacity>

      {!isNew ? (
        <TouchableOpacity
          style={styles.disconnectButton}
          onPress={() => {
            hapticTap("light");
            handleRemove();
          }}
          disabled={saving}
          activeOpacity={0.7}
          accessibilityRole="button"
        >
          <Text style={styles.disconnectText}>{t("connection.removeApiKey")}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  form: {
    gap: THEME.spacing.md,
  },
  section: {
    backgroundColor: theme.colors.chatAssistantBubble,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingHorizontal: THEME.spacing.md,
    gap: THEME.spacing.sm,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface,
  },
  rowLabel: {
    fontSize: 15,
    color: theme.colors.text,
  },
  enableValue: {
    flex: 1,
    alignItems: "flex-end",
  },
  rowValue: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
  },
  rowValueText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  rowInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 12,
    paddingHorizontal: 0,
    fontSize: 15,
    color: theme.colors.text,
    textAlign: "right",
  },
  revealButton: {
    width: 28,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: THEME.spacing.md,
    backgroundColor: theme.colors.borderSoft,
  },
  subOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: THEME.spacing.md,
    paddingLeft: THEME.spacing.lg,
  },
  subOptionText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  subOptionTextActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  pillRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 50,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 8,
    gap: THEME.spacing.sm,
  },
  pillOptions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: 6,
    flexShrink: 1,
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  pillActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
  pillPressed: {
    opacity: 0.75,
  },
  pillText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  pillTextActive: {
    color: theme.colors.onPrimary,
    fontWeight: "600",
  },
  inlineHint: {
    paddingHorizontal: THEME.spacing.md,
    paddingBottom: 10,
    marginTop: -4,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  guideCard: {
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 12,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: "transparent",
  },
  guideText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  error: {
    color: theme.colors.error,
    fontSize: 13,
    lineHeight: 18,
  },
  button: {
    height: 48,
    backgroundColor: theme.colors.primary,
    borderRadius: THEME.radii.lg,
    alignItems: "center",
    justifyContent: "center",
    marginTop: THEME.spacing.xs,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: theme.colors.onPrimary,
    fontSize: 15,
    fontWeight: "600",
  },
  disconnectButton: {
    marginTop: THEME.spacing.lg,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  disconnectText: {
    fontSize: 14,
    color: theme.colors.error,
  },
});

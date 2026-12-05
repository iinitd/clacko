import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Switch,
} from "react-native";
import { useShallow } from "zustand/react/shallow";
import {
  isBuiltInLocalConnection,
  useConnectionStore,
  type LocalProviderKey,
  type SavedBackendConnection,
} from "../stores/connection-store";
import { RingSpinner } from "../components/RingSpinner";
import { LOCAL_PROVIDER_PRESETS } from "../backend/local/presets";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { Icon } from "../components/Icon";
import { randomAlias } from "../editor/connection-alias";
import { UrlFields } from "./UrlFields";
import { THEME } from "../styles/theme";
import { hapticTap } from "../components/PressableRow";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

type Transport =
  | "paseo-direct"
  | "paseo-relay"
  | "opencode-direct"
  | "opencode-pair";

// The backend is the tab above, so the cards only name the transport.
// Tavily web search is wired end to end but stays out of the form until the
// feature is ready to show.
const SHOW_SEARCH_KEY: boolean = false;

const TRANSPORT_TITLE_KEYS = {
  "paseo-direct": "connection.direct",
  "paseo-relay": "connection.relay",
  "opencode-direct": "connection.direct",
  "opencode-pair": "connection.pair",
} as const;

const TRANSPORT_ORDER: Transport[] = [
  "opencode-direct",
  "opencode-pair",
  "paseo-direct",
  "paseo-relay",
];

/**
 * The connection form: four ways to reach a backend, one accordion card each.
 * OpenCode is the primary backend, so it comes first. Only the open card shows
 * fields, which keeps the page to a handful of lines when nothing is chosen.
 */
export function ConnectionForm({
  onConnected,
  editing,
  onSaved,
}: {
  /** Called after a successful connect, before the app switches sessions. */
  onConnected?: () => void;
  /** Edit an existing saved connection instead of adding a new one. */
  editing?: SavedBackendConnection | null;
  onSaved?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const {
    mode,
    daemonUrl,
    password,
    pairingLink,
    opencodeUrl,
    opencodeUsername,
    opencodePassword,
    opencodePairLink,
    localSearchApiKey,
    localProviders,
    alias,
    setAlias,
    setMode,
    setDaemonUrl,
    setPassword,
    setPairingLink,
    setOpenCodeUrl,
    setOpenCodeUsername,
    setOpenCodePassword,
    setOpenCodePairLink,
    setLocalSearchApiKey,
    setLocalProviders,
    updateConnectionFromForm,
    connect,
    connections,
    savedConnections,
  } = useConnectionStore(
    useShallow((state) => ({
      mode: state.mode,
      daemonUrl: state.daemonUrl,
      password: state.password,
      pairingLink: state.pairingLink,
      opencodeUrl: state.opencodeUrl,
      opencodeUsername: state.opencodeUsername,
      opencodePassword: state.opencodePassword,
      opencodePairLink: state.opencodePairLink,
      localSearchApiKey: state.localSearchApiKey,
      localProviders: state.localProviders,
      alias: state.alias,
      setAlias: state.setAlias,
      setMode: state.setMode,
      setDaemonUrl: state.setDaemonUrl,
      setPassword: state.setPassword,
      setPairingLink: state.setPairingLink,
      setOpenCodeUrl: state.setOpenCodeUrl,
      setOpenCodeUsername: state.setOpenCodeUsername,
      setOpenCodePassword: state.setOpenCodePassword,
      setOpenCodePairLink: state.setOpenCodePairLink,
      setLocalSearchApiKey: state.setLocalSearchApiKey,
      setLocalProviders: state.setLocalProviders,
      updateConnectionFromForm: state.updateConnectionFromForm,
      connect: state.connect,
      connections: state.connections,
      savedConnections: state.savedConnections,
    })),
  );

  // Nothing is open until the reader asks for it; the page starts as a short
  // menu of four ways in.
  const [backend, setBackend] = useState<"opencode" | "paseo" | "local">("opencode");
  const [expanded, setExpanded] = useState<Transport | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const { t } = useI18n();
  const isEditing = Boolean(editing);
  const liveConnection = isEditing
    ? connections.find((entry) => entry.id === editing?.id) ?? null
    : null;
  const canDisconnect = Boolean(
    editing &&
      editing.mode !== "local" &&
      editing.mode !== "demo" &&
      liveConnection?.connectionState.status === "connected",
  );

  function confirmDisconnect() {
    if (!editing) return;
    Alert.alert(
      t("workspace.disconnectTitle", { name: editing.alias?.trim() || editing.label }),
      t("workspace.disconnectBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.disconnect"),
          style: "destructive",
          onPress: () => {
            void useConnectionStore.getState().disconnect(editing.id);
            onSaved?.();
          },
        },
      ],
    );
  }
  const builtInLocal = editing ? isBuiltInLocalConnection(editing) : false;
  const connectPending = useRef(false);
  const nameInput = useRef<TextInput | null>(null);
  const isBusy = connecting;
  const addingConnection = connections.length > 0 || savedConnections.length > 0;

  // The card is the source of truth for which mode the store is in. OpenClaw is
  // no longer offered, so a stored selection lands on Paseo direct.
  useEffect(() => {
    // Local is not offered in Add mode; a stale selection from an older
    // profile must not quietly turn a new connection into the local harness.
    if (!editing && mode === "local") {
      setMode("opencode");
      return;
    }
    if (backend === "local") {
      if (mode !== "local") setMode("local");
      return;
    }
    if (!expanded) return;
    if (expanded.startsWith("opencode")) {
      if (mode !== "opencode") setMode("opencode");
      return;
    }
    const next = expanded === "paseo-relay" ? "relay" : "direct";
    if (mode !== next) setMode(next);
  }, [backend, expanded, mode, setMode]);

  useEffect(() => {
    if (!editing) return;
    setAlias(builtInLocal ? "Clacko" : editing.alias ?? editing.label);
    if (editing.mode === "local") {
      setBackend("local");
      setMode("local");
      const providers = editing.localProviders ?? [];
      // Always leave one empty row so the first key can simply be typed in.
      setLocalProviders(providers.length ? providers : [{ apiKey: "", baseUrl: "" }]);
      setLocalSearchApiKey(editing.localSearchApiKey ?? "");
      return;
    }
    if (editing.mode === "opencode") {
      setBackend("opencode");
      setMode("opencode");
      setOpenCodeUrl(editing.endpoint);
      setOpenCodeUsername(editing.username ?? "opencode");
      setOpenCodePassword(editing.password ?? "");
      setOpenCodePairLink("");
      setExpanded("opencode-direct");
      return;
    }
    setBackend("paseo");
    if (editing.mode === "relay") {
      setMode("relay");
      setPairingLink(editing.endpoint);
      setExpanded("paseo-relay");
    } else {
      setMode("direct");
      setDaemonUrl(editing.endpoint);
      setPassword(editing.password ?? "");
      setExpanded("paseo-direct");
    }
    // Populate once per edited profile; typing must not be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);

  async function handleConnect() {
    if (connectPending.current) return;
    // The name is the handle people recognise the server by in Workspace, so
    // an unnamed connection is refused here rather than saved with a name the
    // user never chose.
    if (!alias.trim()) {
      setNameError(t("connection.nameRequired"));
      nameInput.current?.focus();
      return;
    }
    setNameError(null);
    connectPending.current = true;
    setConnecting(true);
    setErrorMessage(null);
    try {
      if (editing) {
        await updateConnectionFromForm(editing.id);
        onSaved?.();
      } else {
        await connect();
        void useWriterOpeningStore.getState().open();
        onConnected?.();
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t("connection.couldNotConnect");
      // Alert.alert is a no-op on react-native-web, so surface errors inline
      // (and still use the native dialog on iOS/Android).
      setErrorMessage(message);
      if (Platform.OS !== "web") {
        Alert.alert(t("connection.connectionFailed"), message);
      }
    } finally {
      connectPending.current = false;
      setConnecting(false);
    }
  }

  function renderFields(transport: Transport): ReactNode {
    if (transport === "paseo-direct") {
      return (
        <UrlFields
          value={daemonUrl}
          onChange={setDaemonUrl}
          schemes={{ plain: "ws", secure: "wss" }}
          defaultPort="6767"
          pathSuffix="/ws"
          password={password}
          onPasswordChange={setPassword}
          passwordPlaceholder={t("common.optional")}
          insecureHint={t("connection.insecurePaseo")}
        />
      );
    }
    if (transport === "paseo-relay") {
      return (
        <>
          <Text style={styles.label}>{t("connection.pairingLink")}</Text>
          <TextInput
            style={[styles.input, styles.pairingInput]}
            value={pairingLink}
            onChangeText={setPairingLink}
            editable={!isBusy}
            placeholder="https://app.paseo.sh/#offer=..."
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            multiline
          />
          <Text style={styles.hint}>{t("connection.pairingLinkHint")}</Text>
        </>
      );
    }
    if (transport === "opencode-pair") {
      return (
        <>
          <Text style={styles.label}>{t("connection.pairLink")}</Text>
          <TextInput
            style={styles.input}
            value={opencodePairLink}
            onChangeText={setOpenCodePairLink}
            editable={!isBusy}
            placeholder="https://host/auth/connect/..."
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Text style={styles.hint}>{t("connection.pairLinkHint")}</Text>
        </>
      );
    }
    return (
      <>
        <UrlFields
          value={opencodeUrl}
          onChange={setOpenCodeUrl}
          schemes={{ plain: "http", secure: "https" }}
          defaultPort="4096"
          username={opencodeUsername}
          onUsernameChange={setOpenCodeUsername}
          password={opencodePassword}
          onPasswordChange={setOpenCodePassword}
          passwordPlaceholder={t("connection.passwordPlaceholder")}
          insecureHint={t("connection.insecureOpenCode")}
        />
        <Text style={styles.hint}>{t("connection.opencodeHint")}</Text>
      </>
    );
  }

  // Persisted state from before multi-key local support may not carry the list.
  const providerKeys = localProviders ?? [];
  const [presetOpen, setPresetOpen] = useState<number | null>(null);
  const hasUsableKey = providerKeys.some((provider) =>
    provider.enabled !== false && Boolean(provider.apiKey.trim()));

  const visibleTransports = TRANSPORT_ORDER.filter((transport) =>
    backend === "opencode"
      ? transport.startsWith("opencode")
      : transport.startsWith("paseo"),
  );

  return (
    <View style={styles.form}>
      {/* An existing connection keeps its backend; switching it here would
          rewrite a saved server, so the tabs only appear while adding one. */}
      {isEditing ? null : (
        <View style={styles.tabs}>
          {(
            [
              ["opencode", "OpenCode"],
              ["paseo", "Paseo"],
            ] as const
          ).map(([selected, label]) => {
            const active = backend === selected;
            return (
              <TouchableOpacity
                key={selected}
                style={[styles.tab, active && styles.tabActive]}
                onPress={() => {
                  if (active) return;
                  hapticTap("selection");
                  setBackend(selected);
                  setExpanded(null);
                }}
                disabled={isBusy || isEditing}
                activeOpacity={0.8}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {backend === "local" ? (
        <View style={[styles.card, styles.cardOpen]}>
          <View style={[styles.cardHeader, styles.cardHeaderOpen]}>
            <Text style={styles.cardTitle}>{t("connection.builtIn")}</Text>
          </View>
          <View style={styles.cardBody}>
            <Text style={styles.label}>{t("connection.name")}</Text>
            {builtInLocal ? (
              <Text style={styles.nameValue}>Clacko</Text>
            ) : (
              <>
                <View style={styles.nameRow}>
                  <TextInput
                    ref={nameInput}
                    style={[styles.input, styles.nameInput, nameError ? styles.inputInvalid : null]}
                    value={alias}
                    onChangeText={(text) => {
                      setAlias(text);
                      if (nameError && text.trim()) setNameError(null);
                    }}
                    placeholder={t("connection.namePlaceholder")}
                    autoCapitalize="words"
                    autoCorrect={false}
                  />
                  <Pressable
                    style={({ pressed }) => [styles.dice, pressed && styles.dicePressed]}
                    onPress={() => {
                      hapticTap("light");
                      setAlias(
                        randomAlias(
                          alias,
                          savedConnections.map((entry) => entry.alias ?? ""),
                        ),
                      );
                      setNameError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t("connection.namePlaceholder")}
                  >
                    <Icon name="dice" size={18} color={theme.colors.textSecondary} />
                  </Pressable>
                </View>
                {nameError ? <Text style={styles.fieldError}>{nameError}</Text> : null}
              </>
            )}

            <Text style={styles.label}>{t("connection.localKeys")}</Text>
            {providerKeys.map((provider, index) => (
              <View
                key={index}
                style={[styles.providerBlock, index > 0 && styles.providerBlockDivider]}
              >
                <View style={styles.providerHeader}>
                  <Text style={styles.providerTitle}>{t("connection.key", { index: index + 1 })}</Text>
                  <View style={styles.providerHeaderRight}>
                    <Switch
                      value={provider.enabled !== false}
                      onValueChange={(enabled) => {
                        hapticTap("selection");
                        const next = [...providerKeys];
                        next[index] = { ...next[index], enabled };
                        setLocalProviders(next);
                      }}
                      trackColor={{ true: theme.colors.success, false: theme.colors.border }}
                      thumbColor={theme.colors.onPrimary}
                      style={styles.providerSwitch}
                      accessibilityLabel={t("connection.enableKey", { index: index + 1 })}
                    />
                    {providerKeys.length > 1 ? (
                      <Pressable
                        onPress={() => {
                          hapticTap("light");
                          setLocalProviders(providerKeys.filter((_, i) => i !== index));
                        }}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={t("connection.removeKey", { index: index + 1 })}
                      >
                        <Icon name="close" size={16} color={theme.colors.textMuted} />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
                <Text style={styles.fieldLabel}>{t("connection.apiPreset")}</Text>
                <Pressable
                  style={({ pressed }) => [styles.presetToggle, pressed && styles.presetTogglePressed]}
                  onPress={() => {
                    hapticTap("light");
                    setPresetOpen(presetOpen === index ? null : index);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: presetOpen === index }}
                >
                  <Text style={styles.presetToggleText}>
                    {LOCAL_PROVIDER_PRESETS.find((preset) => preset.id === provider.preset)?.label
                      ?? t("connection.apiPresetCustom")}
                  </Text>
                  <Icon
                    name={presetOpen === index ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={theme.colors.textMuted}
                  />
                </Pressable>
                {presetOpen === index ? (
                  <View style={styles.presetList}>
                    {LOCAL_PROVIDER_PRESETS.map((preset) => {
                      const active = (provider.preset ?? "custom") === preset.id;
                      return (
                        <Pressable
                          key={preset.id}
                          style={({ pressed }) => [styles.presetOption, pressed && styles.presetOptionPressed]}
                          onPress={() => {
                            hapticTap("selection");
                            const next = [...providerKeys];
                            next[index] = {
                              ...next[index],
                              preset: preset.id,
                              // Custom keeps whatever endpoint was typed.
                              baseUrl: preset.id === "custom" ? next[index].baseUrl ?? "" : preset.baseUrl,
                              format: preset.format,
                            };
                            setLocalProviders(next);
                            setPresetOpen(null);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                        >
                          <Text style={[styles.presetOptionText, active && styles.presetOptionTextActive]}>
                            {preset.label}
                          </Text>
                          {active ? <Icon name="check" size={16} color={theme.colors.text} /> : null}
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}

                <Text style={styles.fieldLabel}>{t("connection.apiFormat")}</Text>
                <View style={styles.formatRow}>
                  {(
                    [
                      ["auto", t("connection.apiFormatAuto")],
                      ["openai", "OpenAI"],
                      ["anthropic", "Anthropic"],
                    ] as const
                  ).map(([value, label]) => {
                    const active = (provider.format ?? "auto") === value;
                    return (
                      <Pressable
                        key={value}
                        style={({ pressed }) => [
                          styles.formatChip,
                          active && styles.formatChipActive,
                          pressed && styles.formatChipPressed,
                        ]}
                        onPress={() => {
                          hapticTap("selection");
                          const next = [...providerKeys];
                          next[index] = { ...next[index], format: value };
                          setLocalProviders(next);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                      >
                        <Text style={[styles.formatChipText, active && styles.formatChipTextActive]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.hint}>{t("connection.apiFormatHint")}</Text>

                <TextInput
                  style={styles.input}
                  value={provider.apiKey}
                  onChangeText={(text) => {
                    const next = [...providerKeys];
                    next[index] = { ...next[index], apiKey: text };
                    setLocalProviders(next);
                  }}
                  editable={!isBusy}
                  placeholder="sk-..."
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                />
                <TextInput
                  style={[styles.input, styles.providerBaseUrl]}
                  value={provider.baseUrl ?? ""}
                  onChangeText={(text) => {
                    const next = [...providerKeys];
                    next[index] = { ...next[index], baseUrl: text };
                    setLocalProviders(next);
                  }}
                  editable={!isBusy}
                  placeholder={t("connection.baseUrlPlaceholder")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              </View>
            ))}
            <Pressable
              style={({ pressed }) => [styles.addKey, pressed && styles.addKeyPressed]}
              onPress={() => {
                hapticTap("light");
                setLocalProviders([...providerKeys, { apiKey: "", baseUrl: "" }]);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("connection.addAnotherKey")}
            >
              <Icon name="plus" size={14} color={theme.colors.textSecondary} />
              <Text style={styles.addKeyText}>{t("connection.addAnotherKey")}</Text>
            </Pressable>
            <Text style={styles.hint}>
              {hasUsableKey ? t("connection.localKeysHint") : t("connection.localKeysEmptyHint")}
            </Text>

            {SHOW_SEARCH_KEY ? (
              <>
                <Text style={styles.label}>{t("connection.searchKey")}</Text>
                <TextInput
                  style={styles.input}
                  value={localSearchApiKey}
                  onChangeText={setLocalSearchApiKey}
                  editable={!isBusy}
                  placeholder="tvly-..."
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                />
                <Text style={styles.hint}>{t("connection.searchKeyHint")}</Text>
              </>
            ) : null}

            <TouchableOpacity
              style={[styles.button, isBusy && styles.buttonDisabled]}
              onPress={() => {
                hapticTap("medium");
                void handleConnect();
              }}
              disabled={isBusy}
              activeOpacity={0.85}
            >
              {isBusy ? (
                <RingSpinner size={16} color={theme.colors.onPrimary} trackColor={theme.colors.onPrimaryTrack} />
              ) : (
                <Text style={styles.buttonText}>
                  {isEditing ? t("connection.saveChanges") : addingConnection ? t("connection.addConnection") : t("connection.connect")}
                </Text>
              )}
            </TouchableOpacity>
            {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
          </View>
        </View>
      ) : visibleTransports.map((transport) => {
        const open = expanded === transport;
        return (
          <View key={transport} style={[styles.card, open && styles.cardOpen]}>
            <TouchableOpacity
              style={[styles.cardHeader, open && styles.cardHeaderOpen]}
              onPress={() => {
                hapticTap("selection");
                setExpanded(open ? null : transport);
              }}
              disabled={isBusy}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
            >
              <Text style={styles.cardTitle}>{t(TRANSPORT_TITLE_KEYS[transport])}</Text>
              <Icon
                name={open ? "chevron-up" : "chevron-down"}
                size={16}
                color={theme.colors.textMuted}
              />
            </TouchableOpacity>

            {open ? (
              <View style={styles.cardBody}>
                <Text style={styles.label}>{t("connection.name")}</Text>
                <View style={styles.nameRow}>
                  <TextInput
                    ref={nameInput}
                    style={[styles.input, styles.nameInput, nameError ? styles.inputInvalid : null]}
                    value={alias}
                    onChangeText={(text) => {
                      setAlias(text);
                      if (nameError && text.trim()) setNameError(null);
                    }}
                    placeholder={t("connection.namePlaceholder")}
                    autoCapitalize="words"
                    autoCorrect={false}
                  />
                  <Pressable
                    style={({ pressed }) => [styles.dice, pressed && styles.dicePressed]}
                    onPress={() => {
                      hapticTap("light");
                      setAlias(
                        randomAlias(
                          alias,
                          savedConnections.map((entry) => entry.alias ?? ""),
                        ),
                      );
                      setNameError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t("connection.namePlaceholder")}
                  >
                    <Icon name="dice" size={18} color={theme.colors.textSecondary} />
                  </Pressable>
                </View>
                {nameError ? <Text style={styles.fieldError}>{nameError}</Text> : null}

                {renderFields(transport)}
                <TouchableOpacity
                  style={[styles.button, isBusy && styles.buttonDisabled]}
                  onPress={() => {
                    hapticTap("medium");
                    void handleConnect();
                  }}
                  disabled={isBusy}
                  activeOpacity={0.85}
                >
                  {isBusy ? (
                    <RingSpinner size={16} color={theme.colors.onPrimary} trackColor={theme.colors.onPrimaryTrack} />
                  ) : (
                    <Text style={styles.buttonText}>
                      {isEditing ? t("connection.saveChanges") : addingConnection ? t("connection.addConnection") : t("connection.connect")}
                    </Text>
                  )}
                </TouchableOpacity>
                {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
              </View>
            ) : null}
          </View>
        );
      })}

      {canDisconnect ? (
        <TouchableOpacity
          style={styles.disconnectButton}
          onPress={() => {
            hapticTap("light");
            confirmDisconnect();
          }}
          activeOpacity={0.7}
          accessibilityRole="button"
        >
          <Text style={styles.disconnectText}>{t("common.disconnect")}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  form: {
    gap: THEME.spacing.sm,
  },
  tabs: {
    flexDirection: "row",
    gap: 2,
    backgroundColor: theme.colors.surface,
    borderRadius: 9,
    marginBottom: THEME.spacing.xs,
    padding: 2,
  },
  tab: {
    flex: 1,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 7,
  },
  tabActive: {
    backgroundColor: theme.colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  tabText: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  tabTextActive: {
    color: theme.colors.text,
  },
  card: {
    backgroundColor: theme.colors.background,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  cardOpen: {
    borderColor: theme.colors.border,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: THEME.spacing.md,
  },
  cardHeaderOpen: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: "500",
    color: theme.colors.text,
  },
  cardBody: {
    gap: 10,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.md,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  nameInput: {
    flex: 1,
  },
  // The built-in name is a fact, not a field: no box, no caret.
  nameValue: {
    fontSize: 15,
    color: theme.colors.text,
    paddingVertical: 11,
  },
  inputInvalid: {
    borderColor: theme.colors.error,
  },
  fieldError: {
    color: theme.colors.error,
    fontSize: 12,
    lineHeight: 17,
    marginTop: -2,
  },
  dice: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  dicePressed: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  label: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
    marginBottom: -THEME.spacing.xs,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
    fontSize: 15,
    color: theme.colors.text,
    backgroundColor: theme.colors.background,
  },
  pairingInput: {
    minHeight: 80,
    textAlignVertical: "top",
    paddingTop: THEME.spacing.md,
  },
  hint: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
    marginTop: -THEME.spacing.xs,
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
  button: {
    height: 46,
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
  error: {
    color: theme.colors.error,
    fontSize: 13,
    lineHeight: 18,
  },
  // Plain label/hint pair: the shared `label` and `hint` styles carry negative
  // margins meant to tuck against an input, and stacking them directly
  // overlapped the two lines.
  providerHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  // The iOS switch is 51pt wide; shrink it so the key title keeps the row.
  providerSwitch: {
    transform: [{ scale: 0.72 }],
    marginHorizontal: -6,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textMuted,
    marginTop: 2,
  },
  presetToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
    backgroundColor: theme.colors.background,
  },
  presetTogglePressed: { opacity: 0.7 },
  presetToggleText: { fontSize: 15, color: theme.colors.text },
  presetList: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    overflow: "hidden",
    backgroundColor: theme.colors.background,
  },
  presetOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  presetOptionPressed: { backgroundColor: theme.colors.surface },
  presetOptionText: { fontSize: 15, color: theme.colors.textSecondary },
  presetOptionTextActive: { color: theme.colors.text, fontWeight: "600" },
  formatRow: { flexDirection: "row", gap: 8 },
  formatChip: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 9,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  // A light fill instead of a black slab: the selected format should read as
  // chosen, not as the heaviest thing on the page.
  formatChipActive: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  formatChipPressed: { opacity: 0.8 },
  formatChipText: { fontSize: 13, color: theme.colors.textSecondary },
  formatChipTextActive: { color: theme.colors.text, fontWeight: "600" },
  // Flat groups inside the card: a rule between keys, no card inside a card.
  providerBlock: {
    gap: 8,
  },
  providerBlockDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
    paddingTop: 14,
  },
  providerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  // The key number is a group marker, not another field label: a small chip
  // lifts it above the preset/format/url labels under it.
  providerTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.text,
    alignSelf: "flex-start",
    backgroundColor: theme.colors.surface,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
    overflow: "hidden",
  },
  providerBaseUrl: {
    fontSize: 13,
  },
  addKey: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  addKeyPressed: {
    opacity: 0.7,
  },
  addKeyText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  demoFooter: {
    marginTop: 28,
    alignItems: "center",
  },
  demoButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  demoButtonPressed: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  demoButtonDisabled: {
    opacity: 0.5,
  },
  demoButtonText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
});

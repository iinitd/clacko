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
  | "opencode-pair"
  | "codex-direct"
  | "clacko-direct";

// Tavily web search is wired end to end but stays out of the form until the
// feature is ready to show.
const SHOW_SEARCH_KEY: boolean = false;

const TRANSPORT_TITLE_KEYS = {
  "paseo-direct": "connection.direct",
  "paseo-relay": "connection.relay",
  "opencode-direct": "connection.direct",
  "opencode-pair": "connection.pair",
  "codex-direct": "connection.direct",
  "clacko-direct": "connection.direct",
} as const;

/**
 * The connection form is one flat form: backend and transport are ordinary
 * select rows, and the fields for the current choice sit directly underneath.
 * Nothing expands, collapses, or switches behind a tab strip.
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
    codexUrl,
    codexToken,
    clackoUrl,
    clackoToken,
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
    setCodexUrl,
    setCodexToken,
    setClackoUrl,
    setClackoToken,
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
      codexUrl: state.codexUrl,
      codexToken: state.codexToken,
      clackoUrl: state.clackoUrl,
      clackoToken: state.clackoToken,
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
      setCodexUrl: state.setCodexUrl,
      setCodexToken: state.setCodexToken,
      setClackoUrl: state.setClackoUrl,
      setClackoToken: state.setClackoToken,
      setLocalSearchApiKey: state.setLocalSearchApiKey,
      setLocalProviders: state.setLocalProviders,
      updateConnectionFromForm: state.updateConnectionFromForm,
      connect: state.connect,
      connections: state.connections,
      savedConnections: state.savedConnections,
    })),
  );

  const [backend, setBackend] = useState<"opencode" | "paseo" | "codex" | "local" | "clacko">("opencode");
  const [transport, setTransport] = useState<Transport>("opencode-direct");
  const [revealedKeys, setRevealedKeys] = useState<number[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const { t } = useI18n();
  const isEditing = Boolean(editing);
  // Editing a saved connection offers deleting it from this device, whatever
  // live state it happens to be in. Built-in rows stay fixed.
  const canRemove = Boolean(
    editing &&
      editing.mode !== "local" &&
      editing.mode !== "demo",
  );

  function confirmRemove() {
    if (!editing) return;
    Alert.alert(
      t("workspace.removeConnectionTitle", { name: editing.alias?.trim() || editing.label }),
      t("workspace.removeConnectionBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("workspace.removeConnectionAction"),
          style: "destructive",
          onPress: () => {
            void useConnectionStore.getState().removeConnection(editing.id);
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

  // The selected backend/transport is the source of truth for which mode the
  // store is in. OpenClaw is no longer offered, so a stored selection lands on
  // Paseo direct.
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
    if (transport.startsWith("clacko")) {
      if (mode !== "clacko") setMode("clacko");
      return;
    }
    if (transport.startsWith("codex")) {
      if (mode !== "codex") setMode("codex");
      return;
    }
    if (transport.startsWith("opencode")) {
      if (mode !== "opencode") setMode("opencode");
      return;
    }
    const next = transport === "paseo-relay" ? "relay" : "direct";
    if (mode !== next) setMode(next);
  }, [backend, transport, mode, setMode]);

  useEffect(() => {
    if (!editing) return;
    setAlias(editing.alias?.trim() || (builtInLocal ? "Clacko" : editing.label));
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
      setTransport("opencode-direct");
      return;
    }
    if (editing.mode === "codex") {
      setBackend("codex");
      setMode("codex");
      setCodexUrl(editing.endpoint);
      setCodexToken(editing.token ?? "");
      setTransport("codex-direct");
      return;
    }
    if (editing.mode === "clacko") {
      setBackend("clacko");
      setMode("clacko");
      setClackoUrl(editing.endpoint);
      setClackoToken(editing.token ?? "");
      setTransport("clacko-direct");
      return;
    }
    setBackend("paseo");
    if (editing.mode === "relay") {
      setMode("relay");
      setPairingLink(editing.endpoint);
      setTransport("paseo-relay");
    } else {
      setMode("direct");
      setDaemonUrl(editing.endpoint);
      setPassword(editing.password ?? "");
      setTransport("paseo-direct");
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
        <View style={styles.fieldBlock}>
          <Text style={styles.blockLabel}>{t("connection.pairingLink")}</Text>
          <TextInput
            style={styles.blockInput}
            value={pairingLink}
            onChangeText={setPairingLink}
            editable={!isBusy}
            placeholder="https://app.paseo.sh/#offer=..."
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
        </View>
      );
    }
    if (transport === "opencode-pair") {
      return (
        <View style={styles.fieldBlock}>
          <Text style={styles.blockLabel}>{t("connection.pairLink")}</Text>
          <TextInput
            style={styles.blockInput}
            value={opencodePairLink}
            onChangeText={setOpenCodePairLink}
            editable={!isBusy}
            placeholder="https://host/auth/connect/..."
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
        </View>
      );
    }
    if (transport === "codex-direct") {
      return (
        <UrlFields
          value={codexUrl}
          onChange={setCodexUrl}
          schemes={{ plain: "ws", secure: "wss" }}
          defaultPort="8765"
          password={codexToken}
          onPasswordChange={setCodexToken}
          passwordLabel={t("connection.token")}
          passwordPlaceholder={t("connection.codexTokenPlaceholder")}
          insecureHint={t("connection.insecureCodex")}
        />
      );
    }
    if (transport === "clacko-direct") {
      return (
        <UrlFields
          value={clackoUrl}
          onChange={setClackoUrl}
          schemes={{ plain: "http", secure: "https" }}
          defaultPort="4097"
          password={clackoToken}
          onPasswordChange={setClackoToken}
          passwordLabel={t("connection.token")}
          passwordPlaceholder={t("connection.tokenPlaceholder")}
          insecureHint={t("connection.insecureClacko")}
        />
      );
    }
    return (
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
    );
  }

  // Persisted state from before multi-key local support may not carry the list.
  const providerKeys = localProviders ?? [];
  const [presetOpen, setPresetOpen] = useState<number | null>(null);
  const hasUsableKey = providerKeys.some((provider) =>
    provider.enabled !== false && Boolean(provider.apiKey.trim()));

  const backendOptions =
    backend === "clacko"
      ? (["clacko-direct"] as const)
      : backend === "codex"
        ? (["codex-direct"] as const)
        : backend === "opencode"
        ? (["opencode-direct", "opencode-pair"] as const)
        : (["paseo-direct", "paseo-relay"] as const);
  const transportHint =
    transport === "clacko-direct"
      ? t("connection.clackoHint")
      : transport === "codex-direct"
        ? t("connection.codexHint")
      : transport === "opencode-direct"
        ? t("connection.opencodeHint")
        : transport === "opencode-pair"
          ? t("connection.pairLinkHint")
            : transport === "paseo-direct"
              ? t("connection.paseoDirectHint")
              : t("connection.pairingLinkHint");

  return (
    <View style={styles.form}>
      {backend === "local" ? (
        <>
          <View style={styles.section}>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>{t("connection.name")}</Text>
              <TextInput
                ref={nameInput}
                style={[styles.rowInput, nameError ? styles.rowInputInvalid : null]}
                value={alias}
                onChangeText={(text) => {
                  setAlias(text);
                  if (nameError && text.trim()) setNameError(null);
                }}
                placeholder={t("connection.namePlaceholder")}
                placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="words"
                autoCorrect={false}
              />
              <Pressable
                style={({ pressed }) => [styles.diceButton, pressed && styles.diceButtonPressed]}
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
            {nameError ? <Text style={styles.rowError}>{nameError}</Text> : null}
          </View>

          {providerKeys.map((provider, index) => (
            <View key={index} style={styles.keyGroup}>
              <View style={styles.keyGroupHeader}>
                <Text style={styles.keyGroupTitle}>{t("connection.key", { index: index + 1 })}</Text>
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

              <View style={styles.section}>
              <Pressable
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                onPress={() => {
                  hapticTap("light");
                  setPresetOpen(presetOpen === index ? null : index);
                }}
                accessibilityRole="button"
                accessibilityState={{ expanded: presetOpen === index }}
              >
                <Text style={styles.rowLabel}>{t("connection.apiPreset")}</Text>
                <View style={styles.rowValue}>
                  <Text style={styles.rowValueText}>
                    {LOCAL_PROVIDER_PRESETS.find((preset) => preset.id === provider.preset)?.label
                      ?? t("connection.apiPresetCustom")}
                  </Text>
                  <Icon
                    name={presetOpen === index ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={theme.colors.textMuted}
                  />
                </View>
              </Pressable>
              {presetOpen === index ? (
                <View>
                  {LOCAL_PROVIDER_PRESETS.map((preset) => {
                    const active = (provider.preset ?? "custom") === preset.id;
                    return (
                      <Pressable
                        key={preset.id}
                        style={({ pressed }) => [
                          styles.subOptionRow,
                          pressed && styles.rowPressed,
                        ]}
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
                    const active = (provider.format ?? "auto") === value;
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
                          const next = [...providerKeys];
                          next[index] = { ...next[index], format: value };
                          setLocalProviders(next);
                        }}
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
                  value={provider.apiKey}
                  onChangeText={(text) => {
                    const next = [...providerKeys];
                    next[index] = { ...next[index], apiKey: text };
                    setLocalProviders(next);
                  }}
                  editable={!isBusy}
                  placeholder="sk-..."
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={!revealedKeys.includes(index)}
                />
                <TouchableOpacity
                  style={styles.revealButton}
                  onPress={() => {
                    hapticTap("light");
                    setRevealedKeys((current) =>
                      current.includes(index)
                        ? current.filter((entry) => entry !== index)
                        : [...current, index],
                    );
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={
                    revealedKeys.includes(index)
                      ? t("connection.hidePassword")
                      : t("connection.showPassword")
                  }
                >
                  <Icon
                    name={revealedKeys.includes(index) ? "eye-off" : "eye"}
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
                  value={provider.baseUrl ?? ""}
                  onChangeText={(text) => {
                    const next = [...providerKeys];
                    next[index] = { ...next[index], baseUrl: text };
                    setLocalProviders(next);
                  }}
                  editable={!isBusy}
                  placeholder="https://api.openai.com/v1"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              </View>
              </View>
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
            <Icon name="plus" size={14} color={theme.colors.primary} />
            <Text style={styles.addKeyText}>{t("connection.addAnotherKey")}</Text>
          </Pressable>

          <View style={styles.guideCard}>
            <Text style={styles.guideTitle}>{t("connection.howTo")}</Text>
            <Text style={styles.guideText}>
              {hasUsableKey ? t("connection.localKeysHint") : t("connection.localKeysEmptyHint")}
            </Text>
          </View>

          {SHOW_SEARCH_KEY ? (
            <View style={styles.section}>
              <View style={styles.row}>
                <Text style={styles.rowLabel}>{t("connection.searchKey")}</Text>
                <TextInput
                  style={styles.rowInput}
                  value={localSearchApiKey}
                  onChangeText={setLocalSearchApiKey}
                  editable={!isBusy}
                  placeholder="tvly-..."
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                />
              </View>
              <Text style={styles.inlineHint}>{t("connection.searchKeyHint")}</Text>
            </View>
          ) : null}

          {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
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
        </>
      ) : (
        <>
          {/* The name identifies the connection in lists, so it sits first and
              is independent of which backend or transport is picked below. */}
          <View style={styles.section}>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>{t("connection.name")}</Text>
              <TextInput
                ref={nameInput}
                style={[styles.rowInput, nameError ? styles.rowInputInvalid : null]}
                value={alias}
                onChangeText={(text) => {
                  setAlias(text);
                  if (nameError && text.trim()) setNameError(null);
                }}
                placeholder={t("connection.namePlaceholder")}
                placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="words"
                autoCorrect={false}
              />
              <Pressable
                style={({ pressed }) => [styles.diceButton, pressed && styles.diceButtonPressed]}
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
            {nameError ? <Text style={styles.rowError}>{nameError}</Text> : null}
          </View>

          {/* An existing connection keeps its backend; the choices only
              appear while adding one. */}
          {isEditing ? null : (
            <View style={styles.section}>
              <View style={styles.pillRow}>
                <Text style={styles.rowLabel}>{t("connection.backend")}</Text>
                <View style={styles.pillOptions}>
                  {(["opencode", "paseo", "codex", "clacko"] as const).map((value) => {
                    const active = backend === value;
                    const label = value === "opencode" ? "OpenCode" : value === "codex" ? "Codex" : value === "clacko" ? "Clacko CLI" : "Paseo";
                    return (
                      <Pressable
                        key={value}
                        style={({ pressed }) => [
                          styles.pill,
                          active && styles.pillActive,
                          pressed && styles.pillPressed,
                        ]}
                        onPress={() => {
                          if (active) return;
                          hapticTap("selection");
                          setBackend(value);
                          setTransport(value === "opencode" ? "opencode-direct" : value === "codex" ? "codex-direct" : value === "clacko" ? "clacko-direct" : "paseo-direct");
                        }}
                        disabled={isBusy}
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
              <View style={styles.separator} />
              <View style={styles.pillRow}>
                <Text style={styles.rowLabel}>{t("connection.transport")}</Text>
                <View style={styles.pillOptions}>
                  {backendOptions.map((value) => {
                    const active = transport === value;
                    const label = t(TRANSPORT_TITLE_KEYS[value]);
                    return (
                      <Pressable
                        key={value}
                        style={({ pressed }) => [
                          styles.pill,
                          active && styles.pillActive,
                          pressed && styles.pillPressed,
                        ]}
                        onPress={() => {
                          if (active) return;
                          hapticTap("selection");
                          setTransport(value);
                        }}
                        disabled={isBusy}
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
            </View>
          )}

          {transportHint ? (
            <View style={styles.guideCard}>
              <Text style={styles.guideTitle}>{t("connection.howTo")}</Text>
              <Text style={styles.guideText}>{transportHint}</Text>
            </View>
          ) : null}

          <View style={styles.section}>{renderFields(transport)}</View>

          {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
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
        </>
      )}

      {canRemove ? (
        <TouchableOpacity
          style={styles.disconnectButton}
          onPress={() => {
            hapticTap("light");
            confirmRemove();
          }}
          activeOpacity={0.7}
          accessibilityRole="button"
        >
          <Text style={styles.disconnectText}>{t("workspace.removeConnectionAction")}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  form: {
    gap: THEME.spacing.md,
  },
  // A flat table section: rows share one white card and are divided by hairlines,
  // with no per-field box nested inside it.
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
  keyGroup: {
    gap: 8,
  },
  // Section header above the card, like a grouped settings form: no fill is
  // needed because its position outside the white card separates it clearly.
  // Indented to match the card's row text so the header and card read as one
  // group instead of floating at the card's outer edge.
  keyGroupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 30,
    paddingHorizontal: THEME.spacing.md,
  },
  keyGroupTitle: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.04,
    textTransform: "uppercase",
    color: theme.colors.textSecondary,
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
  revealButton: {
    width: 28,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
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
    gap: 6,
    flexShrink: 0,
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
  rowInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 12,
    paddingHorizontal: 0,
    fontSize: 15,
    color: theme.colors.text,
    textAlign: "right",
  },
  rowInputInvalid: {
    color: theme.colors.error,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: THEME.spacing.md,
    backgroundColor: theme.colors.borderSoft,
  },
  diceButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
  diceButtonPressed: {
    backgroundColor: theme.colors.surface,
  },
  rowError: {
    paddingHorizontal: THEME.spacing.md,
    paddingBottom: 10,
    marginTop: -4,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.error,
  },
  fieldBlock: {
    paddingHorizontal: THEME.spacing.md,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 4,
  },
  blockLabel: {
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  blockInput: {
    paddingVertical: 8,
    paddingHorizontal: 0,
    fontSize: 15,
    color: theme.colors.text,
  },
  guideCard: {
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 12,
    gap: 3,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: "transparent",
  },
  guideTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  guideText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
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
    backgroundColor: theme.colors.chatAssistantBubble,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    overflow: "hidden",
  },
  selectRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 12,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  selectRowPressed: {
    opacity: 0.7,
  },
  selectLabel: {
    fontSize: 15,
    color: theme.colors.text,
  },
  selectValueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  selectValue: {
    fontSize: 15,
    color: theme.colors.textSecondary,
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
    transform: [{ scale: 0.78 }],
    marginHorizontal: -5,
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
  // One key is one section: a soft fill groups it without drawing a second
  // card outline inside the outer one.
  providerBlock: {
    gap: 8,
    padding: THEME.spacing.md,
    borderRadius: THEME.radii.lg,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  providerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  providerTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  providerBaseUrl: {
    fontSize: 13,
  },
  subOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: THEME.spacing.md,
    paddingLeft: THEME.spacing.lg + THEME.spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
  },
  subOptionText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  subOptionTextActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  inlineHint: {
    paddingHorizontal: THEME.spacing.md,
    paddingBottom: 10,
    marginTop: -6,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  addKey: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
    borderColor: theme.colors.primary,
    backgroundColor: "transparent",
  },
  addKeyPressed: {
    opacity: 0.7,
  },
  addKeyText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.primary,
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

import { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Switch,
} from "react-native";
import { useSessionStore } from "../stores/session-store";
import { useConnectionStore } from "../stores/connection-store";
import { useProvidersStore } from "../stores/providers-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { THEME } from "../styles/theme";
import { useI18n, type MessageKey } from "../i18n";
import { useLocalApiReady } from "../stores/connection-store";
import { useShallow } from "zustand/react/shallow";
import { hapticTap } from "../components/PressableRow";
import { RingSpinner } from "../components/RingSpinner";
import { HalfSheet } from "../components/HalfSheet";
import { Icon } from "../components/Icon";
import { useSessionModes } from "./SessionMode";
import { showToast } from "../components/Toast";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export interface ProviderModelSelection {
  provider: string;
  model: string | null;
  reasoning?: {
    enabled: boolean;
    effort?: string;
  };
  /** Working mode for a new conversation, when the backend has modes. */
  mode?: string;
}

interface ProviderModelPickerModalProps {
  visible: boolean;
  initialProvider: string | null;
  initialModel: string | null;
  allowProviderChange: boolean;
  title: string;
  confirmLabel: string;
  cwd?: string | null;
  busy?: boolean;
  error?: string | null;
  /** Show the working-mode row. */
  showModePicker?: boolean;
  /** Current mode, so an existing conversation opens on its own choice. */
  initialModeId?: string | null;
  /**
   * Apply a mode the moment its chip is tapped (existing conversations). New
   * conversations leave it out and pass the mode on create instead.
   */
  onModeSelect?: (modeId: string) => void;
  /**
   * Apply a choice as soon as a model row is tapped (existing conversations).
   * The footer disappears because there is nothing left to confirm.
   */
  applyOnSelect?: boolean;
  onCancel: () => void;
  onConfirm: (selection: ProviderModelSelection) => void | Promise<void>;
}

// Shared picker with draft state: tapping a provider/model never mutates a
// session by itself. Existing sessions lock the provider; new sessions opt in
// to provider selection and are only created after the explicit confirmation.
export function ProviderModelPickerModal({
  visible,
  initialProvider,
  initialModel,
  allowProviderChange,
  title,
  confirmLabel,
  cwd,
  busy = false,
  error,
  showModePicker = false,
  initialModeId = null,
  onModeSelect,
  applyOnSelect = false,
  onCancel,
  onConfirm,
}: ProviderModelPickerModalProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const {
    entries: allEntries,
    loading,
    error: providersError,
    loadProviders,
    getModels,
  } = useProvidersStore(
    useShallow((state) => ({
      entries: state.entries,
      loading: state.loading,
      error: state.error,
      loadProviders: state.loadProviders,
      getModels: state.getModels,
    })),
  );
  const [draftProvider, setDraftProvider] = useState(initialProvider ?? "");
  const [draftModel, setDraftModel] = useState<string | null>(initialModel);
  const [draftReasoning, setDraftReasoning] = useState<{ enabled: boolean; effort?: string } | null>(null);
  const [draftMode, setDraftMode] = useState<string | null>(null);
  const sessionModes = useSessionModes(showModePicker ? cwd ?? null : null);
  const setModelReasoning = usePreferencesStore((state) => state.setModelReasoning);

  function applyReasoning(next: { enabled: boolean; effort?: string }) {
    setDraftReasoning(next);
    if (applyOnSelect && draftModel) setModelReasoning(draftModel, next);
  }

  const readyEntries = useMemo(
    () => allEntries.filter((entry) => entry.available),
    [allEntries],
  );
  const displayedEntries = readyEntries.length > 0 ? readyEntries : allEntries;
  const draftModels = draftProvider ? getModels(draftProvider) : [];
  const draftEntry = allEntries.find((entry) => entry.provider === draftProvider);
  const lockedProviderLabel =
    draftEntry?.label ?? initialProvider ?? draftProvider ?? "Unknown provider";

  useEffect(() => {
    if (!visible) return;
    setDraftProvider(initialProvider ?? "");
    setDraftModel(initialModel);
    void loadProviders({ cwd: cwd ?? undefined });
  }, [cwd, initialModel, initialProvider, loadProviders, visible]);

  // Seed the mode from the conversation, then the backend default.
  useEffect(() => {
    if (!visible || !showModePicker || sessionModes.length === 0) return;
    setDraftMode((current) => {
      if (current && sessionModes.some((mode) => mode.id === current)) return current;
      if (initialModeId && sessionModes.some((mode) => mode.id === initialModeId)) return initialModeId;
      const providerDefault = allEntries.find((entry) => entry.provider === draftProvider)?.defaultModeId;
      if (providerDefault && sessionModes.some((mode) => mode.id === providerDefault)) return providerDefault;
      return sessionModes[0]!.id;
    });
  }, [allEntries, draftProvider, initialModeId, sessionModes, showModePicker, visible]);

  const selectedModel = draftModels.find((candidate) => candidate.id === draftModel);
  const reasoningMeta = selectedModel?.reasoning;
  const efforts = reasoningMeta?.efforts ?? [];

  // Seed the thinking controls from the saved choice for this model, falling
  // back to "off" so a model that needs replayed thinking blocks is opt-in.
  useEffect(() => {
    if (!visible) return;
    const saved = draftModel
      ? usePreferencesStore.getState().modelReasoning[draftModel]
      : undefined;
    setDraftReasoning(
      reasoningMeta?.supported
        ? { enabled: saved?.enabled ?? false, effort: saved?.effort ?? efforts[0] }
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftModel, draftProvider, visible, reasoningMeta?.supported]);

  // A new-session picker may open before the provider snapshot arrives. Once
  // it does, keep a valid ready provider selected and seed its default model.
  useEffect(() => {
    if (!visible || !allowProviderChange || readyEntries.length === 0) return;
    if (readyEntries.some((entry) => entry.provider === draftProvider)) return;
    const first = readyEntries[0]!;
    setDraftProvider(first.provider);
    setDraftModel(first.models[0]?.id ?? null);
  }, [allowProviderChange, draftProvider, readyEntries, visible]);

  // The picker lists exactly what the provider returned, so a missing selection
  // falls back to the first real model instead of a synthetic "default" row.
  useEffect(() => {
    if (!visible || draftModel || draftModels.length === 0) return;
    setDraftModel(draftModels[0]!.id);
  }, [draftModels, draftModel, visible]);

  function selectProvider(nextProvider: string) {
    if (!allowProviderChange || busy) return;
    const entry = allEntries.find((candidate) => candidate.provider === nextProvider);
    if (!entry?.available) return;
    setDraftProvider(nextProvider);
    setDraftModel(entry.models[0]?.id ?? null);
  }

  const canConfirm =
    Boolean(draftProvider) &&
    Boolean(draftModel) &&
    !loading &&
    !providersError &&
    !busy &&
    (!allowProviderChange || Boolean(draftEntry?.available));

  return (
    <HalfSheet
      visible={visible}
      title={title}
      onClose={onCancel}
      heightRatio={0.45}
      scrollable={false}
    >
      <View style={styles.sheet}>
          {showModePicker && sessionModes.length > 1 ? (
            <>
              <View style={styles.modeHeader}>
                <Text style={styles.sectionLabel}>{t("chat.mode")}</Text>
                <Text style={styles.modeHint}>{t("chat.modeHint")}</Text>
              </View>
              <View style={styles.chipRow}>
                {sessionModes.map((mode) => {
                  const active = draftMode === mode.id;
                  return (
                    <TouchableOpacity
                      key={mode.id}
                      style={[styles.chip, active && styles.chipActive]}
                      disabled={busy}
                      onPress={() => {
                        hapticTap("selection");
                        setDraftMode(mode.id);
                        if (mode.id !== initialModeId) onModeSelect?.(mode.id);
                      }}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>
                        {mode.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          ) : null}

          {allowProviderChange && displayedEntries.length > 1 ? (
            <>
              <Text style={styles.sectionLabel}>{t("model.provider")}</Text>
              {loading && allEntries.length === 0 ? (
                <RingSpinner size={16} />
              ) : (
                <View style={styles.chipRow}>
                  {displayedEntries.map((entry) => {
                    const active = draftProvider === entry.provider;
                    return (
                      <TouchableOpacity
                        key={entry.provider}
                        style={[
                          styles.chip,
                          active && styles.chipActive,
                          !entry.available && styles.chipUnavailable,
                        ]}
                        disabled={busy || !entry.available}
                        onPress={() => {
                          hapticTap("selection");
                          selectProvider(entry.provider);
                        }}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {entry.label === "Built-in" ? t("connection.builtIn") : entry.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </>
          ) : !allowProviderChange ? (
            <>
              <Text style={styles.sectionLabel}>{t("model.provider")}</Text>
              <View style={styles.lockedProvider}>
                <Text style={styles.lockedProviderText}>
                  {lockedProviderLabel === "Built-in" ? t("connection.builtIn") : lockedProviderLabel}
                </Text>
                <Text style={styles.lockedHint}>{t("model.fixed")}</Text>
              </View>
            </>
          ) : null}

          <Text style={styles.sectionLabel}>{t("chat.model")}</Text>
          <ScrollView style={styles.modelScroll} keyboardShouldPersistTaps="handled">
            {draftModels.map((candidate) => {
              const active = draftModel === candidate.id;
              return (
                <TouchableOpacity
                  key={candidate.id}
                  style={[styles.modelRow, active && styles.modelRowActive]}
                  activeOpacity={0.6}
                  disabled={busy}
                  onPress={() => {
                    if (busy) return;
                    hapticTap("selection");
                    setDraftModel(candidate.id);
                    if (applyOnSelect) {
                      void onConfirm({
                        provider: draftProvider,
                        model: candidate.id,
                        ...(showModePicker && draftMode ? { mode: draftMode } : {}),
                      });
                    }
                  }}
                >
                  <Icon
                    name="cpu"
                    size={16}
                    color={active ? theme.colors.textSecondary : theme.colors.textMuted}
                  />
                  <View style={styles.modelRowBody}>
                    <Text style={[styles.modelLabel, active && styles.modelLabelActive]}>
                      {candidate.label || candidate.id}
                    </Text>
                    {candidate.description ? (
                      <Text style={styles.modelDesc} numberOfLines={2}>
                        {candidate.description}
                      </Text>
                    ) : null}
                  </View>
                  {active ? <Icon name="check" size={16} /> : null}
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {reasoningMeta?.supported ? (
            efforts.length > 0 ? (
              <>
                <Text style={styles.sectionLabel}>{t("model.thinking")}</Text>
                <View style={styles.chipRow}>
                  {reasoningMeta.toggle !== false ? (
                    <TouchableOpacity
                      style={[styles.chip, !draftReasoning?.enabled && styles.chipActive]}
                      disabled={busy}
                      onPress={() => {
                        hapticTap("selection");
                        applyReasoning({ enabled: false });
                      }}
                    >
                      <Text
                        style={[styles.chipText, !draftReasoning?.enabled && styles.chipTextActive]}
                      >
                        {t("model.thinkingOff")}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {efforts.map((effort) => {
                    const active =
                      draftReasoning?.enabled === true && draftReasoning.effort === effort;
                    return (
                      <TouchableOpacity
                        key={effort}
                        style={[styles.chip, active && styles.chipActive]}
                        disabled={busy}
                        onPress={() => {
                          hapticTap("selection");
                          applyReasoning({ enabled: true, effort });
                        }}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {effortLabel(t, effort)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>
            ) : (
              <View style={styles.reasoningRow}>
                <Text style={styles.sectionLabel}>{t("model.thinking")}</Text>
                <Switch
                  value={draftReasoning?.enabled ?? false}
                  onValueChange={(enabled) => {
                    hapticTap("selection");
                    applyReasoning({
                      enabled,
                      effort: draftReasoning?.effort ?? efforts[0],
                    });
                  }}
                  trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
                  thumbColor={theme.colors.onPrimary}
                  accessibilityLabel={t("model.thinking")}
                />
              </View>
            )
          ) : null}

          {error || providersError ? (
            <Text style={styles.error}>{error ?? providersError}</Text>
          ) : null}
          {applyOnSelect ? null : (
          <View style={styles.dialogActions}>
            <TouchableOpacity
              style={[styles.confirmButton, !canConfirm && styles.confirmButtonDisabled]}
              disabled={!canConfirm}
              onPress={() => {
                hapticTap("medium");
                void onConfirm({
                  provider: draftProvider,
                  model: draftModel,
                  reasoning: reasoningMeta?.supported
                    ? draftReasoning ?? undefined
                    : undefined,
                  ...(showModePicker && draftMode ? { mode: draftMode } : {}),
                });
              }}
            >
              {busy ? (
                <RingSpinner size={16} color={theme.colors.onPrimary} trackColor={theme.colors.onPrimaryTrack} />
              ) : (
                <Text style={styles.confirmButtonText}>{confirmLabel}</Text>
              )}
            </TouchableOpacity>
          </View>
          )}
      </View>
    </HalfSheet>
  );
}

// Existing sessions may change model in place, but their provider is immutable.
// The provider already has its own row in the picker. The bar is a label for
// the current model, so keep it to the model name: OpenCode refs look like
// `provider/model`, and some catalogs prefix the name with the provider.
function modelName(label: string): string {
  const trimmed = label.trim();
  const slash = trimmed.lastIndexOf("/");
  if (slash >= 0) return trimmed.slice(slash + 1).trim() || trimmed;
  return trimmed.replace(/^[^·:：]+[·:：]\s*/, "").trim() || trimmed;
}

/**
 * Model and thinking level as one compact row under the composer. The session
 * details panel keeps usage and archive; the controls that shape the next turn
 * sit next to the input they apply to.
 */
export function ComposerModelBar() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const provider = useSessionStore((state) => state.provider);
  const model = useSessionStore((state) => state.model);
  const cwd = useSessionStore((state) => state.cwd);
  const agentId = useSessionStore((state) => state.agentId);
  const modeId = useSessionStore((state) => state.modeId);
  const setMode = useSessionStore((state) => state.setMode);
  const setModel = useSessionStore((state) => state.setModel);
  const setRouting = useSessionStore((state) => state.setRouting);
  const localBackend = useConnectionStore((state) => state.client?.kind === "local");
  const entries = useProvidersStore((state) => state.entries);
  const setLastProvider = usePreferencesStore((state) => state.setLastProvider);
  const setLastModel = usePreferencesStore((state) => state.setLastModel);
  const setModelReasoning = usePreferencesStore((state) => state.setModelReasoning);
  const modelReasoning = usePreferencesStore((state) => state.modelReasoning);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modes = useSessionModes(cwd);
  const currentMode = modes.find((mode) => mode.id === modeId);

  const currentEntry = entries.find((entry) => entry.provider === provider);
  const currentModel = currentEntry?.models.find((candidate) => candidate.id === model);
  const label = modelName(currentModel?.label ?? model ?? t("model.none"));
  const reasoningMeta = currentModel?.reasoning;
  const efforts = reasoningMeta?.efforts ?? [];
  const choice = (model ? modelReasoning[model] : undefined) ?? { enabled: false };

  async function applySelection(selection: ProviderModelSelection) {
    setError(null);
    setBusy(true);
    try {
      if (localBackend && selection.provider !== provider) {
        await setRouting(selection.provider, selection.model);
      } else {
        await setModel(selection.model);
      }
      setLastProvider(selection.provider);
      setLastModel(selection.model);
      if (selection.model && selection.reasoning) {
        setModelReasoning(selection.model, selection.reasoning);
      }
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("model.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <View style={styles.bar}>
        {/* Mode and model are one choice: the caption names how the session
            works, the sheet behind it sets both. */}
        <TouchableOpacity
          style={styles.barModel}
          activeOpacity={0.7}
          onPress={() => {
            hapticTap("light");
            setError(null);
            setOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel={t("chat.changeModel")}
        >
          <Text style={styles.barModelText} numberOfLines={1}>
            {modes.length > 1 && currentMode ? `${currentMode.name} · ${label}` : label}
          </Text>
          <Text style={styles.barCaret}>▾</Text>
        </TouchableOpacity>
        {reasoningMeta?.supported ? <View style={styles.barDivider} /> : null}
        {reasoningMeta?.supported ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.barChips}>
            {reasoningMeta.toggle !== false ? (
              <TouchableOpacity
                style={[styles.barChip, !choice.enabled && styles.barChipActive]}
                onPress={() => {
                  if (!model) return;
                  hapticTap("selection");
                  setModelReasoning(model, { enabled: false });
                }}
              >
                <Text style={[styles.barChipText, !choice.enabled && styles.barChipTextActive]}>
                  {t("model.thinkingOff")}
                </Text>
              </TouchableOpacity>
            ) : null}
            {efforts.length === 0 ? (
              <TouchableOpacity
                style={[styles.barChip, choice.enabled && styles.barChipActive]}
                onPress={() => {
                  if (!model) return;
                  hapticTap("selection");
                  setModelReasoning(model, { enabled: true });
                }}
              >
                <Text style={[styles.barChipText, choice.enabled && styles.barChipTextActive]}>
                  {t("model.thinkingOn")}
                </Text>
              </TouchableOpacity>
            ) : (
              efforts.map((effort) => {
                const active = choice.enabled === true && (choice.effort ?? efforts[0]) === effort;
                return (
                  <TouchableOpacity
                    key={effort}
                    style={[styles.barChip, active && styles.barChipActive]}
                    onPress={() => {
                      if (!model) return;
                      hapticTap("selection");
                      setModelReasoning(model, { enabled: true, effort });
                    }}
                  >
                    <Text style={[styles.barChipText, active && styles.barChipTextActive]}>
                      {effortLabel(t, effort)}
                    </Text>
                  </TouchableOpacity>
                );
              })
            )}
          </ScrollView>
        ) : null}
      </View>

      <ProviderModelPickerModal
        visible={open}
        initialProvider={provider}
        initialModel={model}
        allowProviderChange
        applyOnSelect
        showModePicker={modes.length > 1}
        initialModeId={modeId}
        onModeSelect={(nextMode) => {
          void setMode(nextMode).catch((cause) => {
            showToast(cause instanceof Error ? cause.message : t("chat.modeFailed"));
          });
        }}
        title={t("model.changeTitle")}
        confirmLabel={t("chat.apply")}
        cwd={cwd}
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setError(null);
        }}
        onConfirm={applySelection}
      />
    </>
  );
}

export function ModelSwitcher() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const localApiReady = useLocalApiReady();
  const provider = useSessionStore((state) => state.provider);
  const model = useSessionStore((state) => state.model);
  const cwd = useSessionStore((state) => state.cwd);
  const modeId = useSessionStore((state) => state.modeId);
  const setMode = useSessionStore((state) => state.setMode);
  const setModel = useSessionStore((state) => state.setModel);
  const setRouting = useSessionStore((state) => state.setRouting);
  const localBackend = useConnectionStore((state) => state.client?.kind === "local");
  const entries = useProvidersStore((state) => state.entries);
  const setLastProvider = usePreferencesStore((state) => state.setLastProvider);
  const setLastModel = usePreferencesStore((state) => state.setLastModel);
  const setModelReasoning = usePreferencesStore((state) => state.setModelReasoning);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentEntry = entries.find((entry) => entry.provider === provider);
  const currentModelLabel =
    currentEntry?.models.find((candidate) => candidate.id === model)?.label ??
    model ??
    "default";
  const modes = useSessionModes(cwd);
  const currentMode = modes.find((mode) => mode.id === modeId);

  async function applySelection(selection: ProviderModelSelection) {
    setError(null);
    setBusy(true);
    try {
      if (localBackend && selection.provider !== provider) {
        await setRouting(selection.provider, selection.model);
      } else {
        await setModel(selection.model);
      }
      setLastProvider(selection.provider);
      setLastModel(selection.model);
      if (selection.model && selection.reasoning) {
        setModelReasoning(selection.model, selection.reasoning);
      }
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("model.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TouchableOpacity
        style={[styles.trigger, !localApiReady && styles.triggerDisabled]}
        onPress={() => {
          hapticTap("light");
          setError(null);
          setOpen(true);
        }}
        disabled={!provider || !localApiReady}
      >
        <Text style={styles.triggerText} numberOfLines={1}>
          {modes.length > 1 && currentMode
            ? `${currentMode.name} · ${currentModelLabel}`
            : currentModelLabel}
        </Text>
        <Text style={styles.triggerChevron}>▾</Text>
      </TouchableOpacity>

      <ProviderModelPickerModal
        visible={open}
        initialProvider={provider}
        initialModel={model}
        allowProviderChange={localBackend}
        applyOnSelect
        showModePicker={modes.length > 1}
        initialModeId={modeId}
        onModeSelect={(nextMode) => {
          void setMode(nextMode).catch((cause) => {
            showToast(cause instanceof Error ? cause.message : t("chat.modeFailed"));
          });
        }}
        title={t("chat.changeModel")}
        confirmLabel={t("chat.apply")}
        cwd={cwd}
        busy={busy}
        error={error}
        onCancel={() => !busy && setOpen(false)}
        onConfirm={applySelection}
      />
    </>
  );
}

function effortLabel(t: (key: MessageKey) => string, effort: string): string {
  switch (effort) {
    case "none": return t("model.effortNone");
    case "low": return t("model.effortLow");
    case "medium": return t("model.effortMedium");
    case "high": return t("model.effortHigh");
    case "xhigh": return t("model.effortXHigh");
    case "max": return t("model.effortMax");
    default: return effort;
  }
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 7,
    paddingLeft: 4,
  },
  // Mode is a caption ahead of the model pill: it names how the session
  // works, the pill names what answers it.
  barMode: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
    maxWidth: "30%",
  },
  barModeText: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  barModel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    maxWidth: "70%",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  barModelText: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  barCaret: {
    fontSize: 8,
    color: theme.colors.textMuted,
  },
  barDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: "stretch",
    marginVertical: 3,
    backgroundColor: theme.colors.borderSoft,
  },
  barChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  // Text only: the row is a caption for the composer, not a second toolbar.
  barChip: {
    paddingVertical: 1,
  },
  barChipActive: {},
  barChipText: {
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  barChipTextActive: {
    color: theme.colors.textSecondary,
    fontWeight: "600",
  },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.xs,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 4,
    borderRadius: THEME.radii.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
    maxWidth: 260,
  },
  triggerDisabled: {
    opacity: 0.45,
  },
  triggerText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
    flexShrink: 1,
  },
  triggerChevron: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  sheet: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    gap: THEME.spacing.sm,
  },
  modeHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  modeHint: {
    flexShrink: 1,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  // A quiet caption, not a second heading: the sheet title carries the weight.
  sectionLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textMuted,
    marginTop: THEME.spacing.xs,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: THEME.spacing.sm,
  },
  chip: {
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.xs,
    borderRadius: THEME.radii.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  chipActive: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  chipUnavailable: {
    opacity: 0.45,
  },
  chipText: {
    fontSize: 15,
    color: theme.colors.text,
  },
  chipTextActive: {
    color: theme.colors.onPrimary,
    fontWeight: "600",
  },
  lockedProvider: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 36,
    paddingHorizontal: THEME.spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.md,
    backgroundColor: theme.colors.backgroundSecondary,
    gap: THEME.spacing.md,
  },
  lockedProviderText: {
    fontSize: 15,
    fontWeight: "500",
    color: theme.colors.text,
  },
  lockedHint: {
    fontSize: 13,
    color: theme.colors.textMuted,
  },
  modelScroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  modelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 10,
    borderRadius: THEME.radii.md,
  },
  modelRowActive: {
    backgroundColor: theme.colors.surface,
  },
  modelRowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  // Unselected names step back; the check and the darker name mark the choice.
  modelLabel: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  modelLabelActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  modelDesc: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  reasoningRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  dialogActions: {
    // Pinned to the bottom of the sheet whatever the model list does.
    marginTop: "auto",
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  // The only action in this sheet: create the conversation.
  confirmButton: {
    flex: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: THEME.spacing.lg,
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.primary,
  },
  confirmButtonDisabled: {
    opacity: 0.45,
  },
  confirmButtonText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
  error: {
    fontSize: 15,
    color: theme.colors.error,
  },
});

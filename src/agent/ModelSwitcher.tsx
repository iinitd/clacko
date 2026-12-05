import { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Modal,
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
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export interface ProviderModelSelection {
  provider: string;
  model: string | null;
  reasoning?: {
    enabled: boolean;
    effort?: string;
  };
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
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => !busy && onCancel()}
    >
      <TouchableOpacity
        style={styles.backdrop}
        activeOpacity={1}
        onPress={() => {
          if (busy) return;
          hapticTap("light");
          onCancel();
        }}
      >
        <TouchableOpacity activeOpacity={1} style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={styles.dialogTitle}>{title}</Text>
            <TouchableOpacity
              onPress={() => {
                hapticTap("light");
                onCancel();
              }}
              disabled={busy}
              hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
            >
              <Text style={styles.closeButton}>×</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionLabel}>{t("model.provider")}</Text>
          {allowProviderChange ? (
            loading && allEntries.length === 0 ? (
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
            )
          ) : (
            <View style={styles.lockedProvider}>
              <Text style={styles.lockedProviderText}>
                {lockedProviderLabel === "Built-in" ? t("connection.builtIn") : lockedProviderLabel}
              </Text>
              <Text style={styles.lockedHint}>{t("model.fixed")}</Text>
            </View>
          )}

          <Text style={styles.sectionLabel}>{t("chat.model")}</Text>
          <ScrollView style={styles.modelScroll} keyboardShouldPersistTaps="handled">
            {draftModels.map((candidate) => {
              const active = draftModel === candidate.id;
              return (
                <TouchableOpacity
                  key={candidate.id}
                  style={[styles.modelRow, active && styles.modelRowActive]}
                  disabled={busy}
                  onPress={() => {
                    hapticTap("selection");
                    setDraftModel(candidate.id);
                  }}
                >
                  <Text style={styles.modelLabel}>{candidate.label || candidate.id}</Text>
                  {candidate.description ? (
                    <Text style={styles.modelDesc} numberOfLines={2}>
                      {candidate.description}
                    </Text>
                  ) : null}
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
                        setDraftReasoning({ enabled: false });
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
                          setDraftReasoning({ enabled: true, effort });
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
                    setDraftReasoning((current) => ({
                      enabled,
                      effort: current?.effort ?? efforts[0],
                    }));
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
          <View style={styles.dialogActions}>
            <TouchableOpacity
              style={styles.cancelButton}
              disabled={busy}
              onPress={() => {
                hapticTap("light");
                onCancel();
              }}
            >
              <Text style={styles.cancelButtonText}>{t("common.cancel")}</Text>
            </TouchableOpacity>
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
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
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
            {label}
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
          {provider ?? t("model.providerFallback")} · {currentModelLabel}
        </Text>
        <Text style={styles.triggerChevron}>▾</Text>
      </TouchableOpacity>

      <ProviderModelPickerModal
        visible={open}
        initialProvider={provider}
        initialModel={model}
        allowProviderChange={localBackend}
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
  barModel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    maxWidth: "52%",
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
  backdrop: {
    flex: 1,
    backgroundColor: theme.colors.overlay,
    justifyContent: "flex-end",
    alignItems: "stretch",
  },
  sheet: {
    width: "100%",
    height: "72%",
    backgroundColor: theme.colors.background,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    overflow: "hidden",
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.lg,
    paddingBottom: THEME.spacing.lg,
    gap: THEME.spacing.sm,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: THEME.spacing.xs,
  },
  dialogTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: theme.colors.text,
  },
  closeButton: {
    fontSize: 26,
    lineHeight: 24,
    color: theme.colors.textMuted,
  },
  sectionLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.textSecondary,
    marginTop: THEME.spacing.sm,
    textTransform: "uppercase",
    letterSpacing: 0.4,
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
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
    borderRadius: THEME.radii.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginBottom: THEME.spacing.sm,
  },
  modelRowActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  modelLabel: {
    fontSize: 16,
    fontWeight: "500",
    color: theme.colors.text,
  },
  modelDesc: {
    fontSize: 14,
    color: theme.colors.textMuted,
    marginTop: 2,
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
  cancelButton: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: THEME.spacing.md,
  },
  cancelButtonText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  confirmButton: {
    minWidth: 82,
    minHeight: 36,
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

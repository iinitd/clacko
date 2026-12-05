import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { BackendSessionMode } from "../backend";
import { HalfSheet } from "../components/HalfSheet";
import { Icon } from "../components/Icon";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { useConnectionStore } from "../stores/connection-store";
import { THEME } from "../styles/theme";
import { useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import { useI18n } from "../i18n";

/**
 * The working modes a backend offers for a conversation (OpenCode: Build, Plan,
 * custom agents). They are not providers and not models: a mode says how the
 * session works, and every mode runs on the same model catalog.
 */
export function useSessionModes(cwd: string | null): BackendSessionMode[] {
  const client = useConnectionStore((state) => state.client);
  const supports = typeof client?.listSessionModes === "function";
  const [modes, setModes] = useState<BackendSessionMode[]>([]);

  useEffect(() => {
    if (!client || !supports) {
      setModes([]);
      return;
    }
    let alive = true;
    void client
      .listSessionModes!({ cwd: cwd ?? undefined })
      .then((next) => {
        if (alive) setModes(next);
      })
      .catch(() => {
        // A backend that cannot list modes simply shows none.
        if (alive) setModes([]);
      });
    return () => {
      alive = false;
    };
  }, [client, cwd, supports]);

  return modes;
}

export function SessionModeSheet({
  visible,
  modes,
  currentModeId,
  onSelect,
  onClose,
}: {
  visible: boolean;
  modes: BackendSessionMode[];
  currentModeId: string | null;
  onSelect: (modeId: string) => void;
  onClose: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();

  return (
    <HalfSheet
      visible={visible}
      title={t("chat.mode")}
      onClose={onClose}
      heightRatio={0.45}
      scrollable={false}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {modes.map((mode) => {
          const active = mode.id === currentModeId;
          return (
            <PressableRow
              key={mode.id}
              style={styles.row}
              onPress={() => {
                hapticTap("selection");
                onSelect(mode.id);
              }}
              haptic="selection"
              scale={false}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={mode.name}
            >
              <View style={styles.body}>
                <View style={styles.nameRow}>
                  <Text style={styles.name}>{mode.name}</Text>
                  {mode.readOnly ? (
                    <Text style={styles.tag}>{t("chat.modeReadOnly")}</Text>
                  ) : null}
                </View>
                {mode.description ? (
                  <Text style={styles.description} numberOfLines={2}>
                    {mode.description}
                  </Text>
                ) : null}
              </View>
              {active ? <Icon name="check" size={16} /> : null}
            </PressableRow>
          );
        })}
        {modes.length === 0 ? (
          <Text style={styles.empty}>{t("chat.modeHint")}</Text>
        ) : null}
      </ScrollView>
    </HalfSheet>
  );
}

const makeStyles = (theme: ThemeDefinition) =>
  StyleSheet.create({
    scroll: { flex: 1 },
    content: {
      paddingHorizontal: THEME.spacing.md,
      paddingVertical: THEME.spacing.sm,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: THEME.spacing.sm,
      borderRadius: THEME.radii.md,
    },
    body: { flex: 1, gap: 2 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    name: {
      fontSize: 15,
      fontWeight: "600",
      color: theme.colors.text,
    },
    tag: {
      fontSize: 11,
      color: theme.colors.textMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.borderSoft,
      borderRadius: 999,
      paddingHorizontal: 7,
      paddingVertical: 1,
    },
    description: {
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.textMuted,
    },
    empty: {
      paddingHorizontal: THEME.spacing.sm,
      paddingVertical: THEME.spacing.md,
      fontSize: 13,
      color: theme.colors.textMuted,
    },
  });

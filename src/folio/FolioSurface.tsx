import { ScrollView, StyleSheet, Text, View } from "react-native";
import { FolioView } from "./FolioView";
import { FolioFullHeader, FolioHeader } from "./FolioHeader";
import { PressableRow } from "../components/PressableRow";
import { Icon } from "../components/Icon";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import { ActivityStrip } from "../content/ContentActivityBanner";
import { useEditorStore } from "../stores/editor-store";
import type { WebPreviewSnapshot } from "../web-preview/types";
import type { FolioSummary } from "./folio-repo";

// One Folio's view. The pill bar above selects which Folio is shown; the view
// itself reuses the same rounded card geometry as documents and File Explorer.
export function FolioCard({
  folioId,
  snapshot,
  title,
  full = false,
  onMinimize,
}: {
  folioId: string;
  snapshot: WebPreviewSnapshot;
  title: string;
  full?: boolean;
  onMinimize?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <View style={[styles.canvasArea, full && styles.canvasAreaFull]}>
      <View style={styles.card}>
        {full && onMinimize ? (
          <FolioFullHeader
            title={title}
            onMinimize={onMinimize}
            minimizeLabel={t("editor.minimizeDocument")}
          />
        ) : (
          <FolioHeader title={title} />
        )}
        <FolioView folioId={folioId} snapshot={snapshot} />
        <View pointerEvents="box-none" style={styles.stripSlot}>
          <ActivityStrip onPress={() => useEditorStore.getState().requestAgentPage()} />
        </View>
      </View>
    </View>
  );
}

// Horizontal pill switcher: Files is the built-in File Explorer Folio, then
// every custom Folio, with a final "new Folio" pill.
export function FolioPillBar({
  folios,
  selectedId,
  filesSelected,
  showGit,
  gitSelected,
  error,
  onSelectFiles,
  onSelectGit,
  onSelectFolio,
  onAddFolio,
  onTouchStart,
  onTouchEnd,
}: {
  folios: FolioSummary[];
  selectedId: string | null;
  filesSelected: boolean;
  showGit: boolean;
  gitSelected: boolean;
  error: string | null;
  onSelectFiles: () => void;
  onSelectGit: () => void;
  onSelectFolio: (folioId: string) => void;
  onAddFolio: () => void;
  onTouchStart?: () => void;
  onTouchEnd?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  return (
    <View style={styles.pillBar}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pillContent}
        onTouchStart={() => onTouchStart?.()}
        onTouchEnd={() => onTouchEnd?.()}
        onTouchCancel={() => onTouchEnd?.()}
      >
        <PressableRow
          style={[styles.pill, filesSelected && styles.pillActive]}
          onPress={onSelectFiles}
          haptic="light"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={t("folio.files")}
        >
          <Text style={[styles.pillText, filesSelected && styles.pillTextActive]} numberOfLines={1}>
            {t("folio.files")}
          </Text>
        </PressableRow>
        {showGit ? (
          <PressableRow
            style={[styles.pill, gitSelected && styles.pillActive]}
            onPress={onSelectGit}
            haptic="light"
            scale={false}
            accessibilityRole="button"
            accessibilityLabel={t("git.title")}
          >
            <Text style={[styles.pillText, gitSelected && styles.pillTextActive]} numberOfLines={1}>
              {t("git.title")}
            </Text>
          </PressableRow>
        ) : null}
        {folios.map((entry) => {
          const active = selectedId === entry.id;
          return (
            <PressableRow
              key={entry.id}
              style={[styles.pill, active && styles.pillActive]}
              onPress={() => onSelectFolio(entry.id)}
              haptic="light"
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={entry.name}
            >
              <Text style={[styles.pillText, active && styles.pillTextActive]} numberOfLines={1}>
                {entry.name}
              </Text>
            </PressableRow>
          );
        })}
        <PressableRow
          style={[styles.pill, styles.pillAdd]}
          onPress={onAddFolio}
          haptic="light"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={t("folio.add")}
        >
          <Icon name="plus" size={13} color={theme.colors.textSecondary} />
          <Text style={styles.pillText} numberOfLines={1}>
            {t("folio.add")}
          </Text>
        </PressableRow>
      </ScrollView>
      {error ? <Text style={styles.pillError}>{error}</Text> : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  pillBar: {
    paddingTop: 8,
    paddingBottom: 2,
    backgroundColor: theme.colors.canvas,
  },
  pillContent: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  pillActive: {
    borderColor: theme.colors.text,
    backgroundColor: theme.colors.text,
  },
  pillAdd: {
    gap: 4,
  },
  pillText: {
    maxWidth: 150,
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  pillTextActive: {
    color: theme.colors.background,
    fontWeight: "600",
  },
  pillError: {
    paddingHorizontal: 14,
    paddingTop: 4,
    fontSize: 12,
    color: theme.colors.errorText,
  },
  canvasArea: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 10,
    backgroundColor: theme.colors.canvas,
  },
  canvasAreaFull: {
    paddingTop: 10,
  },
  card: {
    position: "relative",
    zIndex: 1,
    flex: 1,
    minHeight: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  stripSlot: {
    position: "absolute",
    left: 10,
    right: 10,
    bottom: 10,
    zIndex: 15,
  },
});

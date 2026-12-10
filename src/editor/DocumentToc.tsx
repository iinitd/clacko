import { useMemo } from "react";
import { Pressable, View, Text, TouchableOpacity, StyleSheet, ScrollView } from "react-native";

import type { DocumentHeading } from "./file-content";
import { Icon } from "../components/Icon";
import { hapticTap } from "../components/PressableRow";
import { ExportAction } from "../components/ExportAction";
import { THEME } from "../styles/theme";
import { useEditorStore } from "../stores/editor-store";
import { fileContentToHtml } from "./file-content";
import { hasImageMarkers, placeholderDocumentImages, resolveDocumentImages } from "./resolve-doc-images";
import { useFilesStore } from "../stores/files-store";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * The document title bar. Tapping it toggles a table-of-contents drawer built
 * from the document's headings. Selecting a heading scrolls the editor to it
 * (the parent wires `onSelect` to a platform-specific scroll).
 */
export function DocumentToc({
  title,
  headings,
  open,
  onToggle,
  onSelect,
  onOpenFiles,
  onExport,
  onShare,
}: {
  title: string;
  headings: DocumentHeading[];
  open: boolean;
  onToggle: () => void;
  onSelect: (index: number) => void;
  /** Opens the file list. Omitted where there is no workspace behind the page. */
  onOpenFiles?: () => void;
  /**
   * Renders the document panel's action row and turns the right-hand trigger
   * into a details button. Omitted for renderers that cannot produce a long
   * image (EPUB, PDF, image), which keeps their title bar exactly as before.
   * Opens the screenshot sheet, which is the image export flow.
   */
  onExport?: () => void;
  /** Hands the document to the system share sheet. */
  onShare?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const hasToc = headings.length > 0;
  const documentPath = useEditorStore((state) => state.documentPath);
  const documentView = useEditorStore((state) => state.documentView);
  const sourceText = useEditorStore((state) => state.sourceText);
  const hasSource = Boolean(documentPath && sourceText !== null);

  const showPreview = () => {
    if (!documentPath) return;
    const store = useEditorStore.getState();
    // Unsaved edits are what the reader means by "the document"; preview the
    // buffer, not the last saved copy.
    const raw = store.sourceDraft ?? store.sourceText ?? "";
    store.setDocumentView("preview");
    const html = fileContentToHtml(documentPath, raw);
    // The framed preview keeps the page's own markup, so its images are not
    // part of the editor's asset pipeline; paint the frame first (text appears
    // immediately) and swap in the inlined images once they have been read.
    if (!hasImageMarkers(html)) {
      store.reloadContent(html);
      return;
    }
    store.reloadContent(placeholderDocumentImages(html));
    const cwd = useFilesStore.getState().cwd;
    void resolveDocumentImages(cwd, html).then((resolved) => {
      const current = useEditorStore.getState();
      if (current.documentPath !== documentPath || current.documentView !== "preview") return;
      current.reloadContent(resolved);
    });
  };

  const toggleView = () => {
    const store = useEditorStore.getState();
    if (store.documentView === "source") showPreview();
    else store.setDocumentView("source");
  };

  // Indent nested headings relative to the shallowest heading present, so a doc
  // whose top level is h2 still starts flush-left.
  const minLevel = useMemo(
    () => (hasToc ? Math.min(...headings.map((h) => h.level)) : 1),
    [headings, hasToc],
  );
  // Weight only carries meaning when the outline actually has depths: a flat
  // list reads better in regular weight than as a wall of bold titles.
  const hasNesting = useMemo(
    () => headings.some((h) => h.level > minLevel),
    [headings, minLevel],
  );
  // A document panel always has the export action for Markdown/code. For
  // renderers that only ever had an outline (EPUB, image, PDF), keep the old
  // trigger and the old outline-only panel untouched.
  const hasActions = Boolean(onExport || onShare);

  return (
    <View style={styles.wrap}>
      {hasSource ? (
        <Pressable
          style={({ pressed }) => [styles.viewButton, pressed && styles.filesButtonPressed]}
          onPress={() => {
            hapticTap("light");
            toggleView();
          }}
          accessibilityRole="button"
          accessibilityLabel={
            documentView === "source" ? t("editor.showPreview") : t("editor.closePreview")
          }
          accessibilityState={{ selected: documentView === "source" }}
        >
          <Icon
            name={documentView === "source" ? "eye" : "eye-off"}
            size={18}
            color={theme.colors.textMuted}
          />
        </Pressable>
      ) : null}
      <TouchableOpacity
        style={styles.titleBar}
        activeOpacity={onOpenFiles ? 0.6 : 1}
        onPress={onOpenFiles ? () => {
          hapticTap("light");
          onOpenFiles();
        } : undefined}
        accessibilityRole={onOpenFiles ? "button" : undefined}
        accessibilityLabel={onOpenFiles ? "Choose another file" : undefined}
      >
        <View style={styles.titleRow} pointerEvents="none">
          <Text style={styles.titleText} numberOfLines={1}>
            {title}
          </Text>
          {onOpenFiles ? (
            // Laid out outside the centring box: the name should sit on the
            // screen's centre line, and the caret hanging off its right edge
            // must not pull it left.
            <View style={styles.titleCaret}>
              <Icon name="chevron-down" size={14} color={theme.colors.textMuted} />
            </View>
          ) : null}
        </View>
      </TouchableOpacity>

      {hasToc || hasActions ? (
        // Tapping the title chooses the file; the outline and document actions
        // live on the right.
        <Pressable
          style={({ pressed }) => [styles.tocButton, pressed && styles.filesButtonPressed]}
          onPress={() => {
            hapticTap("light");
            onToggle();
          }}
          accessibilityRole="button"
          accessibilityLabel={
            hasActions ? t("editor.documentInfo") : "Toggle table of contents"
          }
          accessibilityState={{ expanded: open }}
        >
          <Icon
            name={hasActions ? "more" : "list"}
            size={19}
            color={open ? theme.colors.text : theme.colors.textMuted}
          />
        </Pressable>
      ) : null}

      {open && (hasToc || hasActions) ? (
        <View style={[styles.tocPanel, hasActions && styles.documentPanel]}>
          {hasToc ? (
            <>
              {hasActions ? (
                <Text style={styles.sectionLabel}>{t("editor.outline")}</Text>
              ) : null}
              <ScrollView
                style={styles.tocScroll}
                contentContainerStyle={styles.tocContent}
                keyboardShouldPersistTaps="handled"
              >
                {headings.map((h) => (
                  <TouchableOpacity
                    key={h.index}
                    style={[
                      styles.tocRow,
                      { paddingLeft: THEME.spacing.lg + 8 + (h.level - minLevel) * 16 },
                    ]}
                    activeOpacity={0.6}
                    onPress={() => {
                      hapticTap("selection");
                      onSelect(h.index);
                    }}
                  >
                    <Text
                      style={[
                        styles.tocText,
                        h.level <= minLevel
                          ? hasNesting
                            ? styles.tocTextTop
                            : styles.tocTextFlat
                          : styles.tocTextNested,
                      ]}
                      numberOfLines={1}
                    >
                      {h.text}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </>
          ) : hasActions ? (
            <Text style={styles.emptyOutline}>{t("editor.noOutline")}</Text>
          ) : null}

          {hasActions ? (
            <>
              <View style={styles.panelDivider} />
              <View style={styles.exportRow}>
                {onShare ? (
                  <ExportAction
                    label={t("editor.share")}
                    accessibilityLabel={t("editor.shareDocument")}
                    onPress={() => onShare()}
                  />
                ) : null}
                {onExport ? (
                  <ExportAction
                    label={t("editor.screenshot")}
                    accessibilityLabel={t("editor.screenshotDocument")}
                    onPress={() => onExport()}
                  />
                ) : null}
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  wrap: {
    position: "relative",
    zIndex: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  titleBar: {
    position: "relative",
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 48,
  },
  titleRow: {
    alignItems: "center",
    justifyContent: "center",
  },
  titleCaret: {
    position: "absolute",
    right: -18,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  titleText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  tocButton: {
    position: "absolute",
    right: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  viewButton: {
    position: "absolute",
    left: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  filesButtonPressed: { opacity: 0.5 },
  // Keep the title bar in the document flow, but float the outline over the
  // document so opening it never shifts the rendered Markdown.
  tocPanel: {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    zIndex: 21,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopWidth: 0,
    borderColor: theme.colors.borderSoft,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    backgroundColor: theme.colors.background,
  },
  documentPanel: {
    borderWidth: 0,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  },
  panelDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: THEME.spacing.xs,
    marginHorizontal: THEME.spacing.lg,
    backgroundColor: theme.colors.borderSoft,
  },
  exportRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
  },
  sectionLabel: {
    marginTop: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.lg + 8,
    paddingBottom: 2,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
  },
  emptyOutline: {
    paddingHorizontal: THEME.spacing.lg + 8,
    paddingVertical: THEME.spacing.md,
    fontSize: 14,
    color: theme.colors.textMuted,
  },
  tocScroll: {
    maxHeight: 260,
  },
  tocContent: {
    paddingVertical: THEME.spacing.sm,
  },
  tocRow: {
    paddingVertical: THEME.spacing.xs + 3,
    paddingRight: THEME.spacing.lg,
  },
  tocText: {
    fontSize: 15,
    lineHeight: 21,
    color: theme.colors.textSecondary,
  },
  tocTextFlat: {
    color: theme.colors.text,
  },
  tocTextTop: {
    color: theme.colors.text,
  },
  tocTextNested: {
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textSecondary,
  },
});

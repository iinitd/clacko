import { useMemo } from "react";
import { Pressable, View, Text, TouchableOpacity, StyleSheet, ScrollView } from "react-native";

import type { DocumentHeading } from "./file-content";
import { Icon } from "../components/Icon";
import { hapticTap } from "../components/PressableRow";
import { THEME } from "../styles/theme";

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
}: {
  title: string;
  headings: DocumentHeading[];
  open: boolean;
  onToggle: () => void;
  onSelect: (index: number) => void;
  /** Opens the file list. Omitted where there is no workspace behind the page. */
  onOpenFiles?: () => void;
}) {
  const hasToc = headings.length > 0;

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

  return (
    <View style={styles.wrap}>
      <TouchableOpacity
        style={styles.titleBar}
        activeOpacity={hasToc ? 0.6 : 1}
        onPress={hasToc ? () => {
          hapticTap("light");
          onToggle();
        } : undefined}
        accessibilityRole={hasToc ? "button" : undefined}
        accessibilityLabel={hasToc ? "Toggle table of contents" : undefined}
      >
        <View style={styles.titleRow} pointerEvents="none">
          <Text style={styles.titleText} numberOfLines={1}>
            {title}
          </Text>
          {hasToc ? (
            // Laid out outside the centring box: the name should sit on the
            // screen's centre line, and the caret hanging off its right edge
            // must not pull it left.
            <View style={styles.titleCaret}>
              <Icon
                name={open ? "chevron-up" : "chevron-down"}
                size={14}
                color={THEME.colors.textMuted}
              />
            </View>
          ) : null}
        </View>
      </TouchableOpacity>

      {onOpenFiles ? (
        // Navigation belongs on the left edge, under the workspace button; the
        // outline is signalled by the chevron inside the title instead of a
        // second icon on the right, which made the two rows read as a grid.
        <Pressable
          style={({ pressed }) => [styles.filesButton, pressed && styles.filesButtonPressed]}
          onPress={() => {
            hapticTap("light");
            onOpenFiles();
          }}
          accessibilityRole="button"
          accessibilityLabel="Open files"
        >
          <Icon name="folder" size={19} color={THEME.colors.textMuted} />
        </Pressable>
      ) : null}

      {open && hasToc ? (
        <View style={styles.tocPanel}>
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
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "relative",
    zIndex: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: THEME.colors.borderSoft,
    backgroundColor: THEME.colors.background,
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
    color: THEME.colors.text,
  },
  filesButton: {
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
    borderColor: THEME.colors.borderSoft,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    backgroundColor: THEME.colors.background,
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
    color: THEME.colors.textSecondary,
  },
  tocTextFlat: {
    color: THEME.colors.text,
  },
  tocTextTop: {
    color: THEME.colors.text,
  },
  tocTextNested: {
    fontSize: 14,
    lineHeight: 20,
    color: THEME.colors.textSecondary,
  },
});

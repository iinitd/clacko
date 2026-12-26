import { createPluginContext } from "../content/plugin-context";
// Plugin-driven slot in the Files sidebar. Each registered preview plugin
// whose scope is "root" or "working-copy" gets a row at the top of the
// tree listing its instances; tapping an instance opens it through the
// plugin's own `open()` entry point. Plugins with scope "file" do not
// render here — they are reached by tapping a file in the tree below.
//
// This component intentionally stays plugin-neutral: no reference to
// web-preview / markdown / lark-working-copy ids, no plugin-specific CSS.
// All plugin-shaped data is read through the registry + the generic
// `usePluginInstances` hook.

import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { listPreviewPlugins, type PreviewPlugin, type PreviewInstance } from "../plugins";
import { usePluginInstances } from "../plugins/use-plugin-instances";
import { useFilesStore } from "../stores/files-store";
import { useSessionStore } from "../stores/session-store";
import { useConnectionStore } from "../stores/connection-store";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface Props {
  onOpened?: () => void;
}

export function SidebarPreviewSlots({
  onOpened,
  framed = false,
}: Props & {
  /** Render as its own rounded card above the file tree (mobile pinned strip). */
  framed?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  // The registry is populated at import time; a plain snapshot is enough —
  // there is no live mutation after startup.
  const plugins = listPreviewPlugins().filter((p) => p.scope !== "file");
  const [visible, setVisible] = useState(false);
  const onVisibilityChange = useCallback((hasInstances: boolean) => {
    setVisible((current) => (current === hasInstances ? current : hasInstances));
  }, []);
  if (plugins.length === 0) return null;
  // A workspace with no preview shows no heading and no empty block; once one
  // exists the section keeps the same shape on every later open.
  // Keep the plugin slots mounted even while nothing is visible yet: they
  // report visibility upward, so returning null here would deadlock. Without
  // the framed style an empty wrapper has zero height and draws nothing.
  return (
    <View style={visible ? (framed ? styles.framedCard : styles.section) : undefined}>
      {visible && !framed ? <Text style={styles.sectionTitle}>{t("previews.section")}</Text> : null}
      {plugins.map((plugin) => (
        <PluginSlot
          key={plugin.id}
          plugin={plugin}
          framed={framed}
          onOpened={onOpened}
          onVisibilityChange={onVisibilityChange}
        />
      ))}
    </View>
  );
}

function PreviewRow({
  label,
  disabled,
  onPress,
  leading,
  framed = false,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  leading: ReactNode;
  framed?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      style={[
        styles.row,
        framed && styles.rowFramed,
        pressed && (framed ? styles.rowFramedPressed : styles.rowPressed),
      ]}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      disabled={disabled}
      accessibilityRole="button"
    >
      <View style={[styles.inner, framed && styles.innerFramed]}>
        <View style={[styles.iconBadge, framed && styles.iconBadgeFramed]}>{leading}</View>
        <Text
          style={[styles.label, framed && styles.labelFramed]}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function PluginSlot({
  plugin,
  onOpened,
  onVisibilityChange,
  framed = false,
}: {
  plugin: PreviewPlugin;
  onOpened?: () => void;
  onVisibilityChange: (hasInstances: boolean) => void;
  framed?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const instances = usePluginInstances(plugin.id);
  const cwd = useFilesStore((s) => s.cwd);
  const workspaceId = useSessionStore((s) => s.workspaceId);
  const client = useConnectionStore((s) => s.client);
  // Transient per-instance loading flag so the row shows a spinner during
  // the first open. Keyed by instance key so switching one instance does
  // not visually block another.
  const [busyKey, setBusyKey] = useState<string | null>(null);
  useLayoutEffect(() => {
    onVisibilityChange(instances.length > 0);
  }, [instances.length, onVisibilityChange]);
  if (instances.length === 0 && !plugin.open) {
    // Plugin has no instances yet and no way to open — nothing to render.
    return null;
  }

  async function open(instance: PreviewInstance) {
    if (busyKey) return;
    setBusyKey(instance.key);
    try {
      await plugin.open?.(createPluginContext(client, cwd, workspaceId), instance.target);
      onOpened?.();
    } finally {
      setBusyKey(null);
    }
  }

  // Collapse into a single-row affordance when the plugin only has one
  // instance — avoids a tall placeholder for the common case.
  const leadingIcon = (
    <Icon
      name="target"
      size={framed ? 16 : 15}
      color={framed ? theme.colors.textSecondary : theme.colors.primary}
    />
  );
  if (instances.length <= 1) {
    const first = instances[0];
    if (!first) return null;
    return (
      <PreviewRow
        label={first.label}
        framed={framed}
        disabled={busyKey !== null}
        onPress={() => open(first)}
        leading={busyKey === first.key ? <RingSpinner size={14} /> : leadingIcon}
      />
    );
  }

  return (
    <View style={[styles.group, framed && styles.groupFramed]}>
      {!framed ? <Text style={styles.groupTitle}>{plugin.title}</Text> : null}
      {instances.map((instance) => {
        return (
          <PreviewRow
            key={instance.key || "__root__"}
            label={instance.label}
            framed={framed}
            disabled={busyKey !== null}
            onPress={() => open(instance)}
            leading={busyKey === instance.key ? <RingSpinner size={14} /> : leadingIcon}
          />
        );
      })}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  section: {
    marginBottom: THEME.spacing.xs,
  },
  // Standalone pinned card above the folder card: same white rounded card +
  // soft shadow as the "back to file" anchor, no section heading.
  framedCard: {
    marginBottom: 8,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  groupFramed: {
    marginBottom: 0,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: theme.colors.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.7,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.sm,
  },
  group: {
    marginBottom: THEME.spacing.sm,
  },
  groupTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: theme.colors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.xs,
    paddingBottom: 4,
  },
  row: {
    marginBottom: THEME.spacing.xs,
    marginHorizontal: THEME.spacing.md,
    borderRadius: 11,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  // One step below the resting surface but still above the sheet, so the card
  // reads as pressed without merging into the panel behind it.
  rowPressed: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  // Framed (pinned above the file tree): flat rows inside the white card,
  // matching the "back to file" anchor's quiet icon + 14pt text.
  rowFramed: {
    marginHorizontal: 0,
    marginBottom: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    borderWidth: 0,
  },
  rowFramedPressed: {
    backgroundColor: theme.colors.pressed,
  },
  inner: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 8,
  },
  innerFramed: {
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 9,
  },
  iconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
  },
  iconBadgeFramed: {
    width: 18,
    height: 18,
    borderRadius: 0,
    backgroundColor: "transparent",
  },
  label: {
    fontSize: 15,
    color: theme.colors.text,
    fontWeight: "500",
    flexShrink: 1,
  },
  labelFramed: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.text,
  },
});

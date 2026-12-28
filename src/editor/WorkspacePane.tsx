import { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  Modal,
} from "react-native";
import { catalogItemKey, useBackendCatalog, useBackendCatalogStore, type BackendCatalogEntry } from "../stores/backend-catalog-store";
import {
  isBuiltInLocalConnection,
  useConnectionStore,
} from "../stores/connection-store";
import { useSessionStore } from "../stores/session-store";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { localProviderPreset } from "../backend/local/presets";
import { agentActivityKey, useAgentActivityStore } from "../stores/agent-activity-store";
import {
  getBackendPreferences,
  hiddenWorkspaceKey,
  toggleBackendWorkspacePin,
  usePreferencesStore,
  workspaceEmojiKey,
} from "../stores/preferences-store";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";
import { groupDirectoryWorkspaces, type DirectoryWorkspace } from "./directory-workspaces";
import { AddWorkspacePane } from "./AddWorkspacePane";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { WorkspaceIconDialog } from "../components/WorkspaceIconDialog";
import { parseWorkspaceDoodle, WorkspaceDoodle } from "../components/WorkspaceDoodle";
import { ConnectionBanner, type ConnectionBannerStatus } from "../components/ConnectionBanner";
import MaskedView from "@react-native-masked-view/masked-view";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, ThemeDefinition } from "../styles/use-appearance";
import { useI18n } from "../i18n";
import { dismissKeyboard } from "../utils/dismiss-keyboard";

function directoryLabel(cwd: string): string {
  return cwd.split("/").filter(Boolean).pop() || cwd;
}

// A few dozen flat strips approximate the ramp well enough at text size, and
// unlike an Svg fill they render reliably inside the mask on both architectures.
const RAMP_STEPS = 28;

function rampStrips(colors: readonly string[], steps: number): string[] {
  const parse = (hex: string) => {
    const value = hex.replace("#", "");
    return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
  };
  const stops = colors.map(parse);
  const strips: string[] = [];
  for (let step = 0; step < steps; step += 1) {
    const position = (step / Math.max(1, steps - 1)) * (stops.length - 1);
    const lower = Math.min(stops.length - 2, Math.floor(position));
    const fraction = position - lower;
    const from = stops[lower]!;
    const to = stops[lower + 1]!;
    const blended = from.map((channel, index) =>
      Math.round(channel + (to[index]! - channel) * fraction),
    );
    strips.push(`#${blended.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`);
  }
  return strips;
}

// Idle workspaces keep their grid glyph; a running workspace swaps it for the same
// minimal ring used by every other loading spot in the app.
function WorkspaceGridIcon({
  running,
  active,
  completed,
  favorite,
  emoji,
}: {
  running: boolean;
  active: boolean;
  completed: boolean;
  // Favourited (pinned): the glyph warms to yellow with the name.
  favorite: boolean;
  /** Custom workspace emoji; replaces the grid glyph when idle. */
  emoji?: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const dotRing = useTheme().palette.statusDotRing;
  if (running) {
    return (
      <View style={styles.rowGlyph}>
        {/* A favourited workspace keeps its yellow while it runs, instead of
            falling back to the neutral accent. */}
        <RingSpinner size={14} color={favorite ? theme.colors.favorite : undefined} />
      </View>
    );
  }

  const doodle = parseWorkspaceDoodle(emoji);
  const tint = favorite
    ? theme.colors.favorite
    : active
      ? theme.colors.text
      : theme.colors.textSecondary;
  return (
    <View style={styles.rowGlyph}>
      {doodle ? (
        <WorkspaceDoodle name={doodle} size={16} color={tint} />
      ) : emoji ? (
        <Text style={styles.workspaceEmoji}>{emoji}</Text>
      ) : (
        <Icon name="grid" size={16} color={tint} />
      )}
      {completed ? (
        <View
          style={[
            styles.rowDoneDot,
            {
              borderColor: dotRing,
              backgroundColor: favorite ? theme.colors.favorite : theme.colors.success,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

// Workspaces group sessions by cwd within each connection. The agent pane
// owns individual session selection; backend workspace IDs remain routing data.
function GroupExpandRow({
  label,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  // Feedback without a fill: the count and the chevron fade while pressed.
  const color = pressed ? theme.colors.textSubtle : theme.colors.textMuted;
  return (
    <Pressable
      style={styles.groupExpand}
      onPress={() => {
        hapticTap("light");
        onPress();
      }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <Text style={[styles.groupExpandText, { color }]}>{label}</Text>
      <Icon name="chevron-down" size={14} color={color} />
    </Pressable>
  );
}

export function WorkspacePane({
  bottomInset = 0,
  onSwitched,
  onAddConnection,
  onEditConnection,
  onChooseConnection,
}: {
  bottomInset?: number;
  onSwitched?: () => void;
  // The workspace tab is where a first-time setup lands, so its empty state is
  // also the way to add the first server. Hosts that do not own that form (the
  // desktop files pane) leave it out.
  onAddConnection?: () => void;
  onEditConnection?: (connectionId: string) => void;
  /** Asks the host for a list of saved connections, then edits the chosen one. */
  onChooseConnection?: () => void;
} = {}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const opening = useWriterOpeningStore((state) => state.opening);
  const openingConnectionId = useWriterOpeningStore((state) => state.target?.connectionId ?? null);
  const openingError = useWriterOpeningStore((state) => state.error);
  const agentId = useSessionStore((state) => state.agentId);
  const activeStreaming = useSessionStore((state) => state.isStreaming);
  const { entries, loading } = useBackendCatalog({ enabled: Boolean(agentId || openingError) });
  const connections = useConnectionStore((state) => state.connections);
  const savedConnections = useConnectionStore((state) => state.savedConnections);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const currentCwd = useSessionStore((state) => state.cwd);
  const activeCwd = normalizeWorkspaceCwd(currentCwd ?? "");
  // Also subscribe to inactive preference snapshots so pins update immediately.
  const preferences = usePreferencesStore();
  const favoriteRamp = useTheme().palette.favoriteRamp;
  const ramp = useMemo(() => rampStrips(favoriteRamp, RAMP_STEPS), [favoriteRamp]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // Workspace rows aggregate the catalog's per-session activity, so other agents
  // remain visible from this list without opening their conversation.
  const runningSessions = useAgentActivityStore((state) => state.running);
  // Finished sessions put a green dot on the workspace glyph, mirroring the
  // Workspaces button in the mobile header.
  const completedSessions = useAgentActivityStore((state) => state.completedAt);
  const [newWorkspaceSource, setNewWorkspaceSource] = useState<BackendCatalogEntry | null>(null);
  // Failures belong to the connection that produced them, shown in its group.
  const [error, setError] = useState<{ connectionId: string; message: string } | null>(null);
  const [newWorkspaceRoot, setNewWorkspaceRoot] = useState<{
    cwd: string;
    label: string;
    boundaryCwd?: string | null;
    boundaryLabel?: string | null;
  } | null>(null);
  const [newWorkspaceVisible, setNewWorkspaceVisible] = useState(false);
  const [menuRowKey, setMenuRowKey] = useState<string | null>(null);
  const [emojiTarget, setEmojiTarget] = useState<{
    connectionId: string;
    cwd: string;
    label: string;
    emoji: string;
  } | null>(null);
  const operationInFlight = useRef(false);
  const operationGeneration = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const canEditConnection = Boolean(onChooseConnection ?? onEditConnection);
  const sources = useMemo(() => entries.map((source) => {
    const contextKey = connections.find((connection) => connection.id === source.connectionId)?.contextKey;
    const recents = getBackendPreferences(contextKey ?? null).recentWorkspaces;
    // Removed workspaces stay in the backend catalog; the list just leaves them
    // out until something opens the folder again.
    const workspaces = groupDirectoryWorkspaces(source.workspaces, source.sessions)
      .filter((ws) => !preferences.hiddenWorkspaces[hiddenWorkspaceKey(source.connectionId, ws.cwd)]);
    workspaces.sort((a, b) => {
      const pinnedA = Boolean(recents.find((entry) => normalizeWorkspaceCwd(entry.cwd) === a.cwd)?.pinnedAt);
      const pinnedB = Boolean(recents.find((entry) => normalizeWorkspaceCwd(entry.cwd) === b.cwd)?.pinnedAt);
      return Number(pinnedB) - Number(pinnedA) || directoryLabel(a.cwd).localeCompare(directoryLabel(b.cwd)) || a.cwd.localeCompare(b.cwd);
    });
    return { source, contextKey, workspaces };
  }), [entries, connections, preferences.recentWorkspaces, preferences.preferencesByBackend, preferences.hiddenWorkspaces, preferences.activeBackendKey]);

  async function switchTo(source: BackendCatalogEntry, ws: DirectoryWorkspace) {
    const key = catalogItemKey(source.connectionId, ws.cwd);
    const sameConnection = source.connectionId === activeConnectionId;
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    // A workspace row is hidden while its connection is reconnecting, but a
    // stale tap can still land during the frame the list folds. Starting an open
    // here would wait on connectSaved and leave the screen looking frozen.
    if (source.connectionStatus === "connecting") {
      showToast(t("workspace.connectingWait"));
      return;
    }
    if (sameConnection && ws.cwds.includes(activeCwd)) {
      // Re-selecting the current workspace is a no-op for navigation, but on a
      // drawer layout it should still dismiss the sidebar.
      onSwitched?.();
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    setBusyKey(key);
    // Leave the list on the tap. Waiting for the open meant the row sat there
    // for the metadata round trip plus the sheet's own dismissal animation.
    onSwitched?.();
    try {
      const opened = await useWriterOpeningStore.getState().open({
        connectionId: source.connectionId, cwd: ws.cwd, workspaceId: ws.id, label: ws.label,
      });
      if (!mounted.current || generation !== operationGeneration.current) return;
      // Opening a workspace shows its sessions, but does not mean every finished
      // conversation was read. Keep each session's Done mark until that
      // session is opened from the switcher.
      if (!opened) showToast(useWriterOpeningStore.getState().error ?? t("workspace.couldNotOpen"));
    } finally {
      if (generation === operationGeneration.current) {
        operationInFlight.current = false;
        if (mounted.current) setBusyKey(null);
      }
    }
  }

  async function openFolder(source: BackendCatalogEntry, folder: string, label: string) {
    const key = catalogItemKey(source.connectionId, folder);
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    setBusyKey(key);
    try {
      onSwitched?.();
      const opened = await useWriterOpeningStore.getState().open({
        connectionId: source.connectionId, cwd: folder, workspaceId: null, label,
      });
      if (!mounted.current || generation !== operationGeneration.current) return;
      if (opened) {
        // A new directory only enters the catalog after it has a session.
        await useBackendCatalogStore.getState().refresh(source.connectionId, { workspaces: true });
      } else {
        const message = useWriterOpeningStore.getState().error;
        if (message) setError({ connectionId: source.connectionId, message });
        showToast(message ?? t("workspace.couldNotOpen"));
      }
    } finally {
      if (generation === operationGeneration.current) {
        operationInFlight.current = false;
        if (mounted.current) setBusyKey(null);
      }
    }
  }

  async function openConnection(source: BackendCatalogEntry) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    operationInFlight.current = true;
    try {
      onSwitched?.();
      const opened = await useWriterOpeningStore.getState().open({
        connectionId: source.connectionId,
      });
      if (!opened) {
        const message = useWriterOpeningStore.getState().error;
        if (message) setError({ connectionId: source.connectionId, message });
        showToast(message ?? t("workspace.couldNotOpen"));
      }
    } finally {
      operationInFlight.current = false;
    }
  }

  function labelForCwd(cwd: string): string {
    // The folder picker labels a location by its own directory name. A backend
    // workspace title can be a session/task name (e.g. "Run tests for the
    // codebase"), which reads wrong above a list of folders.
    return directoryLabel(cwd);
  }

  function newWorkspaceRootFor(source: BackendCatalogEntry): {
    cwd: string;
    label: string;
    boundaryCwd?: string | null;
    boundaryLabel?: string | null;
  } | null {
    const workspace = source.workspaces.find((entry) => entry.workspaceDirectory || entry.rootPath);
    const cwd = source.connectionId === activeConnectionId && currentCwd
      ? currentCwd
      : workspace?.workspaceDirectory
        || workspace?.rootPath
        || source.sessions.find((entry) => !entry.agent.archivedAt)?.agent.cwd
        || null;
    if (!cwd) return null;
    const mode = connections.find((entry) => entry.id === source.connectionId)?.mode
      ?? savedConnections.find((entry) => entry.id === source.connectionId)?.mode;
    // The local harness has a single root ("Home") and no folder above it.
    const home = mode === "local"
      ? source.workspaces.find((entry) => entry.title === "Home") ?? workspace
      : null;
    const boundaryCwd = home?.workspaceDirectory || home?.rootPath || null;
    return {
      cwd,
      label: labelForCwd(cwd),
      boundaryCwd,
      boundaryLabel: home?.title || home?.name || null,
    };
  }

  function openNewWorkspace(source: BackendCatalogEntry) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    setNewWorkspaceSource(source);
    setNewWorkspaceRoot(newWorkspaceRootFor(source));
    setNewWorkspaceVisible(true);
  }

  function closeNewWorkspace() {
    setNewWorkspaceVisible(false);
    setNewWorkspaceSource(null);
  }

  // Closing the sheet drops the browser state.
  useEffect(() => {
    if (!newWorkspaceVisible) setNewWorkspaceSource(null);
  }, [newWorkspaceVisible]);

  // Removing a workspace is a list operation, not a delete: the backend keeps the
  // directory and every session in it, and opening the folder again brings the
  // row back. Sessions are only archived from the session list, so this never
  // cascades into archiveAgent().
  function openEmojiDialog(source: BackendCatalogEntry, ws: DirectoryWorkspace) {
    setEmojiTarget({
      connectionId: source.connectionId,
      cwd: ws.cwd,
      label: ws.label,
      emoji: preferences.workspaceEmojis[workspaceEmojiKey(source.connectionId, ws.cwd)] ?? "",
    });
  }

  function archiveWorkspace(source: BackendCatalogEntry, ws: DirectoryWorkspace) {
    setMenuRowKey(null);
    hapticTap("warning");
    usePreferencesStore.getState().hideWorkspace(source.connectionId, ws.cwd);
    showToast(t("workspace.archived"));
  }

  function renderRow(source: BackendCatalogEntry, contextKey: string | undefined, ws: DirectoryWorkspace) {
    const key = catalogItemKey(source.connectionId, ws.cwd);
    const menuOpen = menuRowKey === key;
    const active = source.connectionId === activeConnectionId && ws.cwds.includes(activeCwd);
    const recent = getBackendPreferences(contextKey ?? null).recentWorkspaces.find((entry) => normalizeWorkspaceCwd(entry.cwd) === ws.cwd);
    const pinned = Boolean(recent?.pinnedAt);
    const emoji = preferences.workspaceEmojis[workspaceEmojiKey(source.connectionId, ws.cwd)];
    const workspaceRunning = ws.sessions.some(({ agent }) => {
      if (source.connectionId === activeConnectionId && agent.id === agentId) return activeStreaming;
      return agent.status === "running" ||
        Boolean(runningSessions[agentActivityKey(source.connectionId, agent.id)]);
    });
    const workspaceCompleted = ws.sessions.some(({ agent }) =>
      !(source.connectionId === activeConnectionId && agent.id === agentId) &&
      Boolean(completedSessions[agentActivityKey(source.connectionId, agent.id)]));
    const iconView = (favorite: boolean) => (
      <View style={styles.rowIcon}>
        <WorkspaceGridIcon
          running={workspaceRunning || busyKey === key}
          active={active}
          completed={workspaceCompleted}
          favorite={favorite}
          emoji={emoji}
        />
      </View>
    );
    // Favouriting a workspace paints it with the warm ramp; the star and the
    // name then agree instead of using two different yellows.
    return (
      <View
        key={key}
        style={[
          styles.row,
          menuOpen && (pinned ? styles.rowExpandedFavorite : styles.rowExpanded),
          active && (pinned ? styles.rowActiveFavorite : styles.rowActive),
        ]}
      >
        <PressableRow
          onPress={() => {
            setMenuRowKey(null);
            void switchTo(source, ws);
          }}
          onLongPress={() => {
            hapticTap("light");
            setMenuRowKey((current) => (current === key ? null : key));
          }}
          pressDelay={120}
          delayLongPress={350}
          haptic="selection"
          // A favourite row keeps its warm wash while pressed; the scale is the
          // feedback instead of the neutral tint.
          pressTint={!pinned}
          accessibilityLabel={ws.label}
          disabled={Boolean(busyKey) || opening || isSwitchingConnection}
        >
          <View style={styles.rowInner}>
            {pinned ? (
              <>
                {/* The glyph stays outside the mask: painted in the ramp's first
                    stop it joins the name seamlessly, and the status dot keeps
                    its own colour and ring instead of being masked away. */}
                {iconView(true)}
                <MaskedView
                  style={styles.favoriteMasked}
                  maskElement={
                    <View style={styles.favoriteMask}>
                      <Text
                        style={[styles.rowTitle, active && styles.rowTitleActive, styles.rowTitleFavorite]}
                        numberOfLines={1}
                        ellipsizeMode="head"
                      >
                        {ws.label}
                      </Text>
                    </View>
                  }
                >
                  <View style={styles.favoriteRamp}>
                    {ramp.map((color, index) => (
                      <View key={index} style={[styles.favoriteStrip, { backgroundColor: color }]} />
                    ))}
                  </View>
                </MaskedView>
              </>
            ) : (
              <>
                {iconView(false)}
                <View style={styles.rowBody}>
                  <Text style={[styles.rowTitle, active && styles.rowTitleActive]} numberOfLines={1} ellipsizeMode="head">
                    {ws.label}
                  </Text>
                </View>
              </>
            )}
            {contextKey ? (
              <Pressable
                onPress={(event) => {
                  event.stopPropagation?.();
                  hapticTap("selection");
                  toggleBackendWorkspacePin(contextKey, { id: ws.id, label: ws.label, cwd: ws.cwd });
                }}
                hitSlop={8}
                style={({ pressed }) => [styles.pinButton, pressed && styles.pinButtonPressed]}
                accessibilityLabel={pinned ? t("workspace.unpinWorkspace") : t("workspace.pinWorkspace")}
              >
                <Icon
                  name={pinned ? "star-filled" : "star"}
                  // A filled shape carries no outline of its own, so it reads
                  // one step smaller than the stroked star at the same size.
                  size={pinned ? 16 : 14}
                  color={pinned ? theme.colors.annotationBorder : theme.colors.pinInactive}
                />
              </Pressable>
            ) : null}
          </View>
        </PressableRow>
        {menuOpen ? (
          <View style={styles.rowActionBar}>
            <PressableRow
              style={styles.rowAction}
              haptic="light"
              scale={false}
              pressTint={false}
              pressedStyle={styles.rowActionPressed}
              onPress={() => {
                setMenuRowKey(null);
                hapticTap("light");
                openEmojiDialog(source, ws);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.setEmoji")}
            >
              <Icon
                name="edit"
                size={14}
                color={pinned ? theme.colors.annotationBorder : theme.colors.textSecondary}
              />
              <Text
                style={[
                  styles.rowActionText,
                  pinned && { color: theme.colors.annotationBorder },
                ]}
              >
                {t("workspace.setEmoji")}
              </Text>
            </PressableRow>
            <PressableRow
              style={styles.rowAction}
              haptic="warning"
              scale={false}
              pressTint={false}
              pressedStyle={styles.rowActionPressed}
              onPress={() => archiveWorkspace(source, ws)}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.archive")}
            >
              <Icon
                name="archive"
                size={14}
                color={pinned ? theme.colors.annotationBorder : theme.colors.textSecondary}
              />
              <Text
                style={[
                  styles.rowActionText,
                  pinned && { color: theme.colors.annotationBorder },
                ]}
              >
                {t("workspace.archive")}
              </Text>
            </PressableRow>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <>
    <ScrollView style={styles.container}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        styles.content,
        {
          paddingBottom: bottomInset + THEME.spacing.md,
          paddingTop: THEME.spacing.sm,
        },
      ]}>
      {/* The toolbar scrolls with the list instead of hanging over it. */}
      {onAddConnection ? (
        <View style={styles.topBar}>
          {canEditConnection ? (
            <PressableRow
              style={styles.addPill}
              onPress={() => {
                hapticTap("light");
                if (onChooseConnection) {
                  onChooseConnection();
                  return;
                }
                if (activeConnectionId) onEditConnection?.(activeConnectionId);
              }}
              haptic="light"
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.manageConnections")}
            >
              <Icon name="link" size={12} color={theme.colors.textSecondary} />
              <Text style={styles.addPillText}>{t("workspace.manageConnections")}</Text>
            </PressableRow>
          ) : (
            <PressableRow
              style={styles.addPill}
              onPress={() => {
                hapticTap("light");
                onAddConnection();
              }}
              haptic="light"
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.addConnection")}
            >
              <Icon name="plus" size={12} color={theme.colors.textSecondary} />
              <Text style={styles.addPillText}>{t("workspace.addConnection")}</Text>
            </PressableRow>
          )}
        </View>
      ) : null}
      {loading && entries.length === 0 ? (
        <View style={styles.loadingState}>
          <RingSpinner size={14} tone="muted" />
        </View>
      ) : null}
      {sources.map(({ source, contextKey, workspaces }) => {
        const collapsed = Boolean(preferences.collapsedWorkspaceSources[source.connectionId]);
        const recents = getBackendPreferences(contextKey ?? null).recentWorkspaces;
        const pinnedWorkspaces = workspaces.filter((ws) =>
          Boolean(recents.find((entry) => normalizeWorkspaceCwd(entry.cwd) === ws.cwd)?.pinnedAt));
        const connected = source.connectionStatus === "connected";
        const offline = source.connectionStatus === "offline";
        const errored = source.connectionStatus === "error";
        const addDisabled = Boolean(busyKey) || opening || isSwitchingConnection || !connected;
        // The catalog row already carries the connection's live state (it is
        // rebuilt on every connection change, including the activation window).
        // This overlay only covers the remembered-session restore, which is not
        // a connection transition.
        const foregroundBusy = opening && openingConnectionId === source.connectionId;
        const bannerStatus: ConnectionBannerStatus = foregroundBusy
          ? errored
            ? "error"
            : "connecting"
          : source.connectionStatus;
        // While the connection is still coming up the list is folded away: the
        // banner carries the state, and its workspace rows cannot be tapped into
        // an open that waits on connectSaved.
        const hideWorkspaces = bannerStatus === "connecting";
        const showChildren = !collapsed && !hideWorkspaces;
        const saved = savedConnections.find((entry) => entry.id === source.connectionId);
        const builtInSource = saved ? isBuiltInLocalConnection(saved) : false;
        // The built-in connection has no server address worth showing, so the
        // meta line names the provider its key belongs to instead.
        const builtInProviderLabel = (() => {
          if (!builtInSource) return null;
          const labels = (saved?.localProviders ?? [])
            .filter((provider) => provider.enabled !== false && Boolean(provider.apiKey?.trim()))
            .map((provider) => localProviderPreset(provider.preset)?.label ?? t("connection.apiPresetCustom"));
          if (labels.length === 0) return null;
          return labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0];
        })();
        // "OpenCode · host" on one line is a mouthful; split it into a name and
        // the address it points at.
        const [backendName, ...restLabel] = source.label.split(" · ");
        const backendDisplayName = backendName === "Built-in" ? t("connection.builtIn") : backendName;
        const endpointHost = source.endpoint.replace(/^local:\/\//, "").split("/")[0];
        const backendHost = builtInProviderLabel ?? (restLabel.join(" · ") || (
          source.endpoint.startsWith("local://")
            ? (endpointHost === "harness" ? "" : endpointHost)
            : source.endpoint
        ));
        // Static connection context for the group's subtitle. The live state
        // (dot, connecting/offline/error, actions) lives in the banner below.
        const connectionSubtitle = backendHost
          ? `${backendDisplayName} · ${backendHost}`
          : backendDisplayName;
        const alias = saved && isBuiltInLocalConnection(saved)
          ? "Clacko"
          : saved?.alias?.trim() || "";
        // Without a usable key the built-in connection cannot start a chat, so
        // the "new workspace" button becomes the way to set one up.
        const builtInNeedsKey = builtInSource && !(saved?.localProviders ?? []).some(
          (provider) => provider.enabled !== false && Boolean(provider.apiKey?.trim()),
        );
        const headerActionDisabled = builtInNeedsKey
          ? Boolean(busyKey) || opening || isSwitchingConnection
          : addDisabled;

        // The connection's own state lives in the banner above; this card only
        // reports a failed action or a failed workspace listing.
        const connectionReason =
          bannerStatus === "error"
            ? source.connectionMessage ?? t("workspace.connectionClosed")
            : undefined;
        const groupCard = (() => {
          const card =
            error?.connectionId === source.connectionId
              ? {
                  message: error.message,
                  actionLabel: t("common.retry"),
                  onAction: () => {
                    setError(null);
                    void useWriterOpeningStore.getState().retry();
                  },
                }
              : source.workspacesError
                ? {
                    message: source.workspacesError,
                    actionLabel: t("common.retry"),
                    onAction: () =>
                      void useBackendCatalogStore
                        .getState()
                        .refresh(source.connectionId, { workspaces: true }),
                  }
                : null;
          if (!card) return null;
          return (
            <View style={styles.groupError}>
              <Text style={styles.groupErrorText}>{card.message}</Text>
              <PressableRow
                style={styles.groupErrorAction}
                haptic="light"
                scale={false}
                onPress={card.onAction}
                accessibilityRole="button"
                accessibilityLabel={card.actionLabel}
              >
                <Text style={styles.groupErrorActionText}>{card.actionLabel}</Text>
              </PressableRow>
            </View>
          );
        })();

        return (
          <View key={source.connectionId} style={styles.sourceBlock}>
            {/* A connection is three parts: the name, a static subtitle with the
                backend and address, then a banner that only appears when the
                live state is abnormal. The workspaces sit underneath. */}
            <View style={styles.sourceRow}>
              <PressableRow
                style={styles.sourceHeader}
                onPress={() => {
                  if (hideWorkspaces) return;
                  if (offline) {
                    void openConnection(source);
                    return;
                  }
                  preferences.toggleWorkspaceSource(source.connectionId);
                }}
                haptic="light"
                // A gentle press-in instead of a tint: the row dips very
                // slightly, then settles when the list collapses or expands.
                scale={0.985}
                pressedStyle={styles.sourceHeaderPressed}
                accessibilityRole="button"
                accessibilityLabel={
                  offline
                    ? t("workspace.connectTo", { name: source.label })
                    : hideWorkspaces
                      ? t("workspace.connecting")
                      : collapsed
                        ? t("workspace.expand", { name: source.label })
                        : t("workspace.collapse", { name: source.label })
                }
                accessibilityState={
                  offline || hideWorkspaces ? undefined : { expanded: !collapsed }
                }
              >
                <View style={styles.sourceHeaderInner}>
                  <View style={styles.sourceHeaderText}>
                    <Text style={styles.sourceLabel} numberOfLines={1}>
                      {alias || backendDisplayName}
                    </Text>
                    <Text style={styles.sourceEndpoint} numberOfLines={1}>
                      {connectionSubtitle}
                    </Text>
                  </View>
                </View>
              </PressableRow>
              <Pressable
                style={({ pressed }) => [
                  styles.sourceAdd,
                  headerActionDisabled && styles.addRowDisabled,
                  pressed && styles.sourceAddPressed,
                ]}
                onPress={(event) => {
                  event.stopPropagation?.();
                  if (headerActionDisabled) return;
                  hapticTap("light");
                  if (builtInNeedsKey) {
                    onEditConnection?.(source.connectionId);
                    return;
                  }
                  openNewWorkspace(source);
                }}
                disabled={headerActionDisabled}
                accessibilityRole="button"
                accessibilityLabel={
                  builtInNeedsKey
                    ? t("workspace.editConnection")
                    : t("workspace.addWorkspaceTo", { name: source.label })
                }
              >
                <Icon
                  name={builtInNeedsKey ? "plus" : "folder-open"}
                  size={18}
                  strokeWidth={1.35}
                  color={headerActionDisabled ? theme.colors.textMuted : theme.colors.textSecondary}
                />
              </Pressable>
            </View>

            {bannerStatus === "connected" ? null : (
              <ConnectionBanner
                status={bannerStatus}
                message={connectionReason}
                actionLabel={
                  bannerStatus === "offline" || bannerStatus === "error"
                    ? t("workspace.reconnect")
                    : null
                }
                onAction={() => void openConnection(source)}
              />
            )}

            {showChildren || (!hideWorkspaces && pinnedWorkspaces.length > 0) ? (
              <View style={styles.sourceDivider} />
            ) : null}
            {groupCard}
            {showChildren ? (
              <View style={styles.sourceChildren}>
                {!source.workspacesLoaded ? (
                  <View style={styles.groupLoading}>
                    <RingSpinner size={14} tone="muted" />
                  </View>
                ) : null}


                {workspaces.map((ws) => renderRow(source, contextKey, ws))}
                {source.workspacesLoaded && !source.workspacesError && !offline && workspaces.length === 0 ? (
                  <Text style={styles.empty}>{t("workspace.emptyWorkspaces")}</Text>
                ) : null}
              </View>
            ) : (
              <>
                {!hideWorkspaces && pinnedWorkspaces.length > 0 ? (
                  // A collapsed group keeps its pinned workspaces in reach: the
                  // collapse hides the rest of the list, not what was starred.
                  <View style={styles.sourceChildren}>
                    {pinnedWorkspaces.map((ws) => renderRow(source, contextKey, ws))}
                  </View>
                ) : null}
                {!hideWorkspaces && !offline && workspaces.length > pinnedWorkspaces.length ? (
                  // A collapsed group ends in a chevron so the fold reads as
                  // "there is more here" instead of "this group is empty".
                  <GroupExpandRow
                    label={t("workspace.moreHidden", {
                      count: workspaces.length - pinnedWorkspaces.length,
                    })}
                    accessibilityLabel={t("workspace.expand", { name: source.label })}
                    onPress={() => preferences.toggleWorkspaceSource(source.connectionId)}
                  />
                ) : null}
              </>
            )}
          </View>
        );
      })}
      {!loading && entries.length === 0 ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyText}>{t("workspace.allQuiet")}</Text>
          {onAddConnection ? (
            <PressableRow
              style={styles.emptyAction}
              haptic="light"
              scale={false}
              pressedStyle={styles.emptyActionPressed}
              onPress={onAddConnection}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.addConnection")}
            >
              <Icon name="plus" size={13} color={theme.colors.textSecondary} />
              <Text style={styles.emptyActionText}>{t("workspace.addConnection")}</Text>
            </PressableRow>
          ) : null}
        </View>
      ) : null}

    </ScrollView>

    {newWorkspaceVisible && newWorkspaceSource ? (
      <Modal
        visible
        animationType="slide"
        presentationStyle="pageSheet"
        allowSwipeDismissal
        onRequestClose={closeNewWorkspace}
        onDismiss={closeNewWorkspace}
      >
        <View style={styles.addSheetPage}>
          <View style={styles.addSheetHeader}>
            <View style={styles.addSheetClose} />
            <Text style={styles.addSheetTitle} numberOfLines={1}>
              {t("workspace.newWorkspaceTitle")}
            </Text>
            <PressableRow
              style={styles.addSheetClose}
              onPress={closeNewWorkspace}
              haptic="light"
              accessibilityLabel={t("common.close")}
            >
              <Icon name="close" size={18} color={theme.colors.textSecondary} />
            </PressableRow>
          </View>
          <AddWorkspacePane
            connectionId={newWorkspaceSource.connectionId}
            rootCwd={newWorkspaceRoot?.cwd ?? null}
            rootLabel={newWorkspaceRoot?.label}
            boundaryCwd={newWorkspaceRoot?.boundaryCwd}
            boundaryLabel={newWorkspaceRoot?.boundaryLabel}
            bottomInset={bottomInset}
            onSelect={(folder, label) => {
              const source = newWorkspaceSource;
              closeNewWorkspace();
              if (source) void openFolder(source, folder, label);
            }}
          />
        </View>
      </Modal>
    ) : null}

    <WorkspaceIconDialog
      visible={emojiTarget !== null}
      title={t("workspace.setEmojiTitle")}
      message={t("workspace.setEmojiHint")}
      initialValue={emojiTarget?.emoji ?? ""}
      onCancel={() => setEmojiTarget(null)}
      onSubmit={(value) => {
        const target = emojiTarget;
        setEmojiTarget(null);
        if (!target) return;
        usePreferencesStore.getState().setWorkspaceEmoji(
          target.connectionId,
          target.cwd,
          value,
        );
      }}
    />

    </>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  // The folder browser is its own native page sheet, presented on top of the
  // Workspace sheet rather than swapped into it, so its state survives the
  // transition.
  addSheetPage: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  addSheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  addSheetTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  addSheetClose: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  container: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  content: {
    flexGrow: 1,
    gap: 0,
  },
  // Each connection is its own white rounded card floating on the grey canvas.
  sourceBlock: {
    gap: 6,
    paddingVertical: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.md,
    marginHorizontal: 6,
    marginBottom: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  // Same geometry as a file row: a narrow icon column, and the open item gets
  // an outline rather than a filled block.
  // Only the workspace that is currently open has a grey fill; the others stay
  // transparent. No outline in either state.
  row: {
    borderRadius: 9,
    marginVertical: 1,
    overflow: "hidden",
  },
  rowExpanded: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  rowExpandedFavorite: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.annotationBorder,
  },
  rowActionBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    paddingTop: 2,
    paddingBottom: 8,
  },
  rowAction: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    borderRadius: 8,
  },
  rowActionPressed: {
    opacity: 0.65,
  },
  rowActionText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  rowActiveFavorite: {
    backgroundColor: theme.colors.favoriteSoft,
  },
  rowActive: {
    backgroundColor: theme.colors.surface,
  },
  rowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: THEME.spacing.md,
    minHeight: 36,
    paddingVertical: 3,
  },
  rowIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  rowGlyph: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  workspaceEmoji: {
    fontSize: 14,
    lineHeight: 18,
    textAlign: "center",
    includeFontPadding: false,
  },

  rowDoneDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 1,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },

  rowTitle: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  rowTitleActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  // Masked rows take the gradient; this is also the colour shown where the
  // mask cannot render (web).
  rowTitleFavorite: {
    color: theme.colors.favorite,
  },
  // An explicit height keeps the mask from collapsing to zero when the row's
  // height comes from `minHeight` rather than its contents.
  favoriteMasked: {
    flex: 1,
    height: 22,
    justifyContent: "center",
  },
  favoriteMask: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  favoriteRamp: {
    flex: 1,
    flexDirection: "row",
  },
  favoriteStrip: {
    flex: 1,
  },
  pinButton: {
    padding: 4,
    borderRadius: 6,
  },
  pinButtonPressed: {
    opacity: 0.6,
  },
  // A quiet action on the connection title row: no box, so it sits beside the
  // workspace rows instead of competing with them.
  sourceAdd: {
    // Same trailing edge as the pin stars below, so the column lines up:
    // the block and header insets add up to the row's, minus the button's
    // own icon padding.
    width: 26,
    height: 30,
    marginRight: THEME.spacing.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceAddPressed: {
    opacity: 0.45,
  },
  addRowDisabled: {
    opacity: 0.4,
  },
  sourceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  sourceHeader: {
    flex: 1,
    paddingVertical: THEME.spacing.sm,
    // Lines the title up with the workspace icons below (block 12 + row 12,
    // minus the icon column's 1pt optical inset).
    paddingLeft: 13,
    paddingRight: THEME.spacing.xs,
  },
  sourceHeaderInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sourceHeaderPressed: {
    // Cancel PressableRow's translucent tint; the scale is the feedback.
    backgroundColor: "transparent",
  },
  sourceHeaderText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  sourceEndpoint: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  // Hierarchy through size and tone, not weight: the connection reads as a
  // heading because it is larger and darker than the workspace names below it.
  sourceLabel: {
    flexShrink: 1,
    fontSize: 16,
    letterSpacing: 0.2,
    color: theme.colors.text,
  },
  // A rule between the group's banner and its workspaces, inset from both edges.
  sourceDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border,
    marginTop: THEME.spacing.sm,
    marginBottom: THEME.spacing.sm,
    marginHorizontal: THEME.spacing.sm,
  },
  groupExpand: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: THEME.spacing.xs,
    paddingVertical: THEME.spacing.xs,
  },
  groupExpandText: {
    fontSize: 12,
  },
  sourceChildren: {
    gap: 2,
  },
  groupError: {
    gap: 3,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm + 2,
    borderRadius: 10,
    backgroundColor: theme.colors.errorSoft,
  },
  groupErrorText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.errorText,
    opacity: 0.85,
  },
  groupErrorAction: {
    alignSelf: "flex-start",
    paddingVertical: 3,
    marginTop: 1,
  },
  groupErrorActionText: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.errorText,
  },
  // A bare spinner, centred in the space it owns.
  loadingState: {
    flex: 1,
    minHeight: 160,
    alignItems: "center",
    justifyContent: "center",
  },
  groupLoading: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: THEME.spacing.xl,
  },
  loadingText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  error: {
    fontSize: 15,
    color: theme.colors.error,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
  },
  empty: {
    fontSize: 15,
    color: theme.colors.textMuted,
    padding: THEME.spacing.md,
    marginHorizontal: THEME.spacing.xs,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: THEME.spacing.xl,
    paddingVertical: THEME.spacing.sm,
    // The page background is the same canvas colour, so this gap reads as
    // part of the band. It matches the content's top padding above it, which
    // keeps the pill the same distance from the header and the first group.
    marginBottom: THEME.spacing.sm,
    backgroundColor: theme.colors.canvas,
  },
  addPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  addPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: THEME.spacing.xxl,
  },
  emptyText: {
    fontSize: 15,
    color: theme.colors.textMuted,
  },
  emptyAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: theme.colors.surface,
  },
  emptyActionPressed: {
    backgroundColor: theme.colors.borderMuted,
  },
  emptyActionText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
});

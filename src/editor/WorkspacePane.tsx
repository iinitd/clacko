import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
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
import { getBackendPreferences, hiddenWorkspaceKey, toggleBackendWorkspacePin, usePreferencesStore } from "../stores/preferences-store";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";
import { groupDirectoryWorkspaces, type DirectoryWorkspace } from "./directory-workspaces";
import { AddWorkspacePane } from "./AddWorkspacePane";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import MaskedView from "@react-native-masked-view/masked-view";
import { FAVORITE_RAMP, STATUS_DOT_RING, THEME } from "../styles/theme";
import { useResolvedAppearance } from "../styles/use-appearance";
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
}: {
  running: boolean;
  active: boolean;
  completed: boolean;
  // Favourited (pinned): the glyph warms to yellow with the name.
  favorite: boolean;
}) {
  const dotRing = STATUS_DOT_RING[useResolvedAppearance()];
  if (running) {
    return (
      <View style={styles.rowGlyph}>
        {/* A favourited workspace keeps its yellow while it runs, instead of
            falling back to the neutral accent. */}
        <RingSpinner size={14} color={favorite ? THEME.colors.favorite : undefined} />
      </View>
    );
  }

  return (
    <View style={styles.rowGlyph}>
      <Icon
        name="grid"
        size={16}
        color={
          favorite
            ? THEME.colors.favorite
            : active
              ? THEME.colors.text
              : THEME.colors.textSecondary
        }
      />
      {completed ? (
        <View style={[styles.rowDoneDot, { borderColor: dotRing }]} />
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
  const [pressed, setPressed] = useState(false);
  // Feedback without a fill: the count and the chevron fade while pressed.
  const color = pressed ? THEME.colors.textSubtle : THEME.colors.textMuted;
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
  const { t } = useI18n();
  const opening = useWriterOpeningStore((state) => state.opening);
  const openingError = useWriterOpeningStore((state) => state.error);
  const agentId = useSessionStore((state) => state.agentId);
  const { entries, loading } = useBackendCatalog({ enabled: Boolean(agentId || openingError) });
  const connections = useConnectionStore((state) => state.connections);
  const savedConnections = useConnectionStore((state) => state.savedConnections);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const currentCwd = useSessionStore((state) => state.cwd);
  const activeCwd = normalizeWorkspaceCwd(currentCwd ?? "");
  // Also subscribe to inactive preference snapshots so pins update immediately.
  const preferences = usePreferencesStore();
  const appearance = useResolvedAppearance();
  const ramp = useMemo(() => rampStrips(FAVORITE_RAMP[appearance], RAMP_STEPS), [appearance]);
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
  // One "Connections" control: the same pill adds a connection or edits an
  // existing one, instead of a second edit row at the bottom of the list.
  const [connectionMenuOpen, setConnectionMenuOpen] = useState(false);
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
    if (sameConnection && ws.cwd === activeCwd) {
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
  function confirmRemoveWorkspace(source: BackendCatalogEntry, ws: DirectoryWorkspace) {
    const label = ws.label;
    const active = source.connectionId === activeConnectionId && ws.cwd === activeCwd;
    Alert.alert(
      t("workspace.removeWorkspaceTitle", { name: label }),
      active ? t("workspace.removeWorkspaceActiveBody") : t("workspace.removeWorkspaceBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.remove"),
          style: "destructive",
          onPress: () => {
            hapticTap("warning");
            usePreferencesStore.getState().hideWorkspace(source.connectionId, ws.cwd);
          },
        },
      ],
    );
  }

  function renderRow(source: BackendCatalogEntry, contextKey: string | undefined, ws: DirectoryWorkspace) {
    const key = catalogItemKey(source.connectionId, ws.cwd);
    const active = source.connectionId === activeConnectionId && ws.cwd === activeCwd;
    const recent = getBackendPreferences(contextKey ?? null).recentWorkspaces.find((entry) => normalizeWorkspaceCwd(entry.cwd) === ws.cwd);
    const pinned = Boolean(recent?.pinnedAt);
    const workspaceRunning = ws.sessions.some(({ agent }) =>
      agent.status === "running" ||
      Boolean(runningSessions[agentActivityKey(source.connectionId, agent.id)]));
    const workspaceCompleted = ws.sessions.some(({ agent }) =>
      Boolean(completedSessions[agentActivityKey(source.connectionId, agent.id)]));
    // Favouriting a workspace paints it with the warm ramp; the star and the
    // name then agree instead of using two different yellows.
    return (
      <View key={key}>
        <PressableRow
          style={[styles.row, active && styles.rowActive]}
          onPress={() => void switchTo(source, ws)}
          onLongPress={() => confirmRemoveWorkspace(source, ws)}
          pressDelay={120}
          delayLongPress={350}
          haptic="selection"
          accessibilityLabel={ws.label}
          disabled={Boolean(busyKey) || opening || isSwitchingConnection}
        >
          <View style={styles.rowInner}>
            {pinned ? (
              <>
                {/* The glyph stays outside the mask: painted in the ramp's first
                    stop it joins the name seamlessly, and the status dot keeps
                    its own colour and ring instead of being masked away. */}
                <View style={styles.rowIcon}>
                  <WorkspaceGridIcon
                    running={workspaceRunning || busyKey === key}
                    active={active}
                    completed={workspaceCompleted}
                    favorite
                  />
                </View>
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
                <View style={styles.rowIcon}>
                  <WorkspaceGridIcon
                    running={workspaceRunning || busyKey === key}
                    active={active}
                    completed={workspaceCompleted}
                    favorite={false}
                  />
                </View>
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
                  color={pinned ? THEME.colors.annotationBorder : THEME.colors.pinInactive}
                />
              </Pressable>
            ) : null}
          </View>
        </PressableRow>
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
                setConnectionMenuOpen((open) => !open);
              }}
              haptic="light"
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={t("workspace.connections")}
              accessibilityState={{ expanded: connectionMenuOpen }}
            >
              <Icon name="sliders" size={12} color={THEME.colors.textSecondary} />
              <Text style={styles.addPillText}>{t("workspace.connections")}</Text>
              <Icon
                name={connectionMenuOpen ? "chevron-up" : "chevron-down"}
                size={12}
                color={THEME.colors.textMuted}
              />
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
              <Icon name="plus" size={12} color={THEME.colors.textSecondary} />
              <Text style={styles.addPillText}>{t("workspace.addConnection")}</Text>
            </PressableRow>
          )}
        </View>
      ) : null}
      {connectionMenuOpen ? (
        <View style={styles.connectionMenu}>
          <PressableRow
            style={styles.connectionMenuRow}
            onPress={() => {
              hapticTap("light");
              setConnectionMenuOpen(false);
              onAddConnection?.();
            }}
            haptic="light"
            scale={false}
            accessibilityRole="button"
            accessibilityLabel={t("workspace.addConnection")}
          >
            <Icon name="plus" size={14} color={THEME.colors.textSecondary} />
            <Text style={styles.connectionMenuText}>{t("workspace.addConnection")}</Text>
          </PressableRow>
          <View style={styles.connectionMenuDivider} />
          <PressableRow
            style={styles.connectionMenuRow}
            onPress={() => {
              hapticTap("light");
              setConnectionMenuOpen(false);
              if (onChooseConnection) {
                onChooseConnection();
                return;
              }
              if (activeConnectionId) onEditConnection?.(activeConnectionId);
            }}
            haptic="light"
            scale={false}
            accessibilityRole="button"
            accessibilityLabel={t("workspace.editConnection")}
          >
            <Icon name="settings" size={14} color={THEME.colors.textSecondary} />
            <Text style={styles.connectionMenuText}>{t("workspace.editConnection")}</Text>
          </PressableRow>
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
        const live = connections.find((connection) => connection.id === source.connectionId);
        const connected = live?.connectionState.status === "connected";
        const connecting = live?.connectionState.status === "connecting";
        // No live connection means the server is saved but offline: disconnected
        // by the user earlier, or not awake yet. The row stays so it can be
        // reconnected from here.
        const offline = !live;
        const addDisabled = Boolean(busyKey) || opening || isSwitchingConnection || !connected;
        // Only three states are worth naming: connected, still trying, and
        // failed. A plain disconnect reads as "Connecting" because the app will
        // keep retrying.
        const errored =
          live?.connectionState.status === "disposed" ||
          (live?.connectionState.status === "disconnected" &&
            Boolean(live.connectionState.reason));
        const statusLabel = connected ? "Connected" : offline ? "Offline" : errored ? "Error" : "Connecting";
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
        const alias = saved && isBuiltInLocalConnection(saved)
          ? "Clacko"
          : saved?.alias?.trim() || (saved ? t("workspace.connection") : "");
        // Without a usable key the built-in connection cannot start a chat, so
        // the "new workspace" button becomes the way to set one up.
        const builtInNeedsKey = builtInSource && !(saved?.localProviders ?? []).some(
          (provider) => provider.enabled !== false && Boolean(provider.apiKey?.trim()),
        );
        const headerActionDisabled = builtInNeedsKey
          ? Boolean(busyKey) || opening || isSwitchingConnection
          : addDisabled;

        // One card per group, deepest cause first: a failed action, then a
        // broken connection, then a failed workspace listing.
        const connectionReason =
          live?.connectionState.status === "disconnected"
            ? live.connectionState.reason ?? "The connection closed. Reconnect to continue."
            : live?.connectionState.status === "disposed"
              ? "The connection closed. Reconnect to continue."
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
              : connectionReason
                ? {
                    message: connectionReason,
                    actionLabel: t("workspace.reconnect"),
                    onAction: () => void openConnection(source),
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
            {/* The connection is the parent of its workspaces: one header, with
                its state, and the workspaces nested underneath. */}
            <View style={styles.sourceRow}>
              <PressableRow
                style={styles.sourceHeader}
                onPress={() =>
                  offline
                    ? void openConnection(source)
                    : preferences.toggleWorkspaceSource(source.connectionId)
                }
                haptic="light"
                // A gentle press-in instead of a tint: the row dips very
                // slightly, then settles when the list collapses or expands.
                scale={0.985}
                pressedStyle={styles.sourceHeaderPressed}
                accessibilityRole="button"
                accessibilityLabel={
                  offline
                    ? t("workspace.connectTo", { name: source.label })
                    : collapsed
                      ? t("workspace.expand", { name: source.label })
                      : t("workspace.collapse", { name: source.label })
                }
                accessibilityState={offline ? undefined : { expanded: !collapsed }}
              >
                <View style={styles.sourceHeaderInner}>
                <View style={styles.sourceHeaderText}>
                  {alias ? (
                    <Text style={styles.sourceLabel} numberOfLines={1}>
                      {alias}
                    </Text>
                  ) : null}
                  <View style={styles.sourceMeta}>
                    <View
                      style={[
                        styles.sourceDot,
                        offline
                          ? styles.sourceDotOff
                          : connected
                            ? styles.sourceDotOn
                            : errored
                              ? styles.sourceDotError
                              : styles.sourceDotPending,
                      ]}
                    />
                    <Text style={styles.sourceEndpoint} numberOfLines={1}>
                      {backendHost ? `${backendDisplayName} · ${backendHost}` : backendDisplayName}
                    </Text>
                    {connected ? null : (
                      <Text style={styles.sourceState}>
                        {offline
                          ? t("workspace.offline")
                          : errored
                            ? t("workspace.error")
                            : t("workspace.connecting")}
                      </Text>
                    )}
                  </View>
                </View>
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
                    color={headerActionDisabled ? THEME.colors.textMuted : THEME.colors.textSecondary}
                  />
                </Pressable>
                </View>
              </PressableRow>
            </View>

            {(!collapsed || pinnedWorkspaces.length > 0) ? <View style={styles.sourceDivider} /> : null}
            {groupCard}
            {!collapsed ? (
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
                {pinnedWorkspaces.length > 0 ? (
                  // A collapsed group keeps its pinned workspaces in reach: the
                  // collapse hides the rest of the list, not what was starred.
                  <View style={styles.sourceChildren}>
                    {pinnedWorkspaces.map((ws) => renderRow(source, contextKey, ws))}
                  </View>
                ) : null}
                {!offline && workspaces.length > pinnedWorkspaces.length ? (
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
              <Icon name="plus" size={13} color={THEME.colors.textSecondary} />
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
              <Icon name="close" size={18} color={THEME.colors.textSecondary} />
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

    </>
  );
}

const styles = StyleSheet.create({
  // The folder browser is its own native page sheet, presented on top of the
  // Workspace sheet rather than swapped into it, so its state survives the
  // transition.
  addSheetPage: {
    flex: 1,
    backgroundColor: THEME.colors.background,
  },
  addSheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    backgroundColor: THEME.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: THEME.colors.borderSoft,
  },
  addSheetTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: THEME.colors.text,
  },
  addSheetClose: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  container: {
    flex: 1,
    backgroundColor: THEME.colors.surface,
  },
  content: {
    flexGrow: 1,
    gap: 0,
  },
  // Each connection is a white band on the grey page: rules top and bottom,
  // nothing on the sides, so it spans the full width.
  sourceBlock: {
    gap: 6,
    paddingVertical: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.md,
    backgroundColor: THEME.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: THEME.colors.border,
    marginBottom: THEME.spacing.sm,
  },
  // Same geometry as a file row: a narrow icon column, and the open item gets
  // an outline rather than a filled block.
  // Only the workspace that is currently open has a grey fill; the others stay
  // transparent. No outline in either state.
  row: {
    borderRadius: 9,
    marginVertical: 1,
  },
  rowActive: {
    backgroundColor: THEME.colors.surface,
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

  rowDoneDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: THEME.colors.success,
    borderWidth: 1,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },

  rowTitle: {
    fontSize: 15,
    color: THEME.colors.textSecondary,
  },
  rowTitleActive: {
    fontWeight: "600",
    color: THEME.colors.text,
  },
  // Masked rows take the gradient; this is also the colour shown where the
  // mask cannot render (web).
  rowTitleFavorite: {
    color: THEME.colors.favorite,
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
  // A white button rather than another list row: this is the one action on the
  // screen, and the border + shadow make it read as something to press.
  // A quiet action on the group's top edge: no box, so it sits beside the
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
    color: THEME.colors.textMuted,
  },
  // Hierarchy through size and tone, not weight: the connection reads as a
  // heading because it is larger and darker than the workspace names below it.
  sourceLabel: {
    flexShrink: 1,
    fontSize: 16,
    letterSpacing: 0.2,
    color: THEME.colors.text,
  },
  sourceMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 1,
  },
  sourceState: {
    fontSize: 11,
    color: THEME.colors.textMuted,
  },
  sourceDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  sourceDotOn: { backgroundColor: THEME.colors.success },
  sourceDotPending: { backgroundColor: THEME.colors.warning },
  sourceDotError: { backgroundColor: THEME.colors.error },
  sourceDotOff: { backgroundColor: THEME.colors.textMuted },
  // A rule between the group's title and its workspaces, inset from both edges.
  sourceDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: THEME.colors.border,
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
    backgroundColor: THEME.colors.errorSoft,
  },
  groupErrorText: {
    fontSize: 12,
    lineHeight: 17,
    color: THEME.colors.errorText,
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
    color: THEME.colors.errorText,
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
    color: THEME.colors.textSecondary,
  },
  error: {
    fontSize: 15,
    color: THEME.colors.error,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
  },
  empty: {
    fontSize: 15,
    color: THEME.colors.textMuted,
    padding: THEME.spacing.md,
    marginHorizontal: THEME.spacing.xs,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: THEME.spacing.xl,
    paddingVertical: THEME.spacing.sm,
    backgroundColor: THEME.colors.surface,
  },
  addPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: THEME.colors.border,
    backgroundColor: THEME.colors.background,
  },
  addPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: THEME.colors.textSecondary,
  },
  // A small card under the toolbar: add, or pick an existing connection.
  connectionMenu: {
    marginHorizontal: THEME.spacing.xl,
    marginBottom: THEME.spacing.xs,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: THEME.colors.border,
    backgroundColor: THEME.colors.background,
    overflow: "hidden",
  },
  connectionMenuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
  },
  connectionMenuText: {
    fontSize: 14,
    color: THEME.colors.text,
  },
  connectionMenuDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: THEME.spacing.md,
    backgroundColor: THEME.colors.borderSoft,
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
    color: THEME.colors.textMuted,
  },
  emptyAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: THEME.colors.surface,
  },
  emptyActionPressed: {
    backgroundColor: THEME.colors.borderMuted,
  },
  emptyActionText: {
    fontSize: 13,
    fontWeight: "500",
    color: THEME.colors.textSecondary,
  },
});

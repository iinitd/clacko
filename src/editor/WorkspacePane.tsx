import { useEffect, useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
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
import { hasCachedSwitchTarget, useWriterOpeningStore } from "../stores/writer-opening-store";
import { localProviderPreset } from "../backend/local/presets";
import { agentActivityKey, useAgentActivityStore } from "../stores/agent-activity-store";
import {
  getBackendPreferences,
  hiddenWorkspaceKey,
  toggleBackendWorkspacePin,
  usePreferencesStore,
} from "../stores/preferences-store";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";
import { groupDirectoryWorkspaces, type DirectoryWorkspace } from "./directory-workspaces";
import { AddWorkspacePane } from "./AddWorkspacePane";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { Icon } from "../components/Icon";
import { RingSpinner } from "../components/RingSpinner";
import { BotCreateDialog } from "../components/BotCreateDialog";
import { BotEditDialog } from "../components/BotEditDialog";
import { BotAvatar, type BotAvatarId } from "../components/BotAvatar";
import { BotLoadingRing } from "../components/BotLoadingRing";
import type { BackendBot } from "../backend";
import { ConnectionBanner, type ConnectionBannerStatus } from "../components/ConnectionBanner";
import MaskedView from "@react-native-masked-view/masked-view";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, ThemeDefinition } from "../styles/use-appearance";
import { useI18n } from "../i18n";
import { dismissKeyboard } from "../utils/dismiss-keyboard";

const BOTS_CACHE_KEY = "clacko-local-bots-cache";

function cacheableBots(bots: BackendBot[]): BackendBot[] {
  return bots.map(({ id, name, avatar, createdAt }) => ({ id, name, avatar, createdAt }));
}

function parseCachedBots(raw: string): BackendBot[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry): BackendBot[] => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Partial<BackendBot>;
    if (typeof value.id !== "string" || typeof value.name !== "string") return [];
    return [{
      id: value.id,
      name: value.name,
      ...(typeof value.avatar === "string" ? { avatar: value.avatar } : {}),
      ...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
    }];
  });
}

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
  // Favourited (pinned): the glyph takes the favourite accent with the name.
  favorite: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const dotRing = useTheme().palette.statusDotRing;
  if (running) {
    return (
      <View style={styles.rowGlyph}>
        {/* A favourited workspace keeps its accent while it runs, instead of
            falling back to the neutral accent. */}
        <RingSpinner size={14} color={favorite ? theme.colors.favorite : undefined} />
      </View>
    );
  }

  const tint = favorite
    ? theme.colors.favorite
    : active
      ? theme.colors.text
      : theme.colors.textSecondary;
  return (
    <View style={styles.rowGlyph}>
      <Icon name="grid" size={16} color={tint} />
      {completed ? (
        <View
          style={[
            styles.rowDoneDot,
            {
              borderColor: dotRing,
              backgroundColor: theme.colors.success,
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
  scheduleSwitch,
  onAddConnection,
  onEditConnection,
  onChooseConnection,
}: {
  bottomInset?: number;
  onSwitched?: () => void;
  /** Host sheet: run the open after the sheet's dismissal animation. */
  scheduleSwitch?: (run: () => void) => void;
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
  const sessionKind = useSessionStore((state) => state.kind);
  const activeBotId = useSessionStore((state) => state.botId);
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
  const [bots, setBots] = useState<BackendBot[]>([]);
  const botsFromClient = useRef(false);
  const [newBotConnectionId, setNewBotConnectionId] = useState<string | null>(null);
  const [editingBot, setEditingBot] = useState<{
    connectionId: string;
    bot: BackendBot;
  } | null>(null);
  const [menuRowKey, setMenuRowKey] = useState<string | null>(null);
  const operationInFlight = useRef(false);
  const operationGeneration = useRef(0);
  const newWorkspaceRequest = useRef(0);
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
    // Pinned workspaces first, then by the name shown in the list.
    const labelOf = (ws: DirectoryWorkspace) => ws.label || directoryLabel(ws.cwd);
    workspaces.sort((a, b) => {
      const pinnedA = Boolean(recents.find((entry) => normalizeWorkspaceCwd(entry.cwd) === a.cwd)?.pinnedAt);
      const pinnedB = Boolean(recents.find((entry) => normalizeWorkspaceCwd(entry.cwd) === b.cwd)?.pinnedAt);
      const labelA = labelOf(a);
      const labelB = labelOf(b);
      return Number(pinnedB) - Number(pinnedA) ||
        labelA.localeCompare(labelB, undefined, { sensitivity: "base" }) ||
        labelA.localeCompare(labelB) ||
        a.cwd.localeCompare(b.cwd);
    });
    return { source, contextKey, workspaces };
  }), [entries, connections, preferences.recentWorkspaces, preferences.preferencesByBackend, preferences.hiddenWorkspaces, preferences.activeBackendKey]);
  const localEntry = entries.find(
    (entry) => savedConnections.find((saved) => saved.id === entry.connectionId)?.mode === "local",
  );
  const scrolledSources = sources.filter(({ source }) => {
    const saved = savedConnections.find((entry) => entry.id === source.connectionId);
    // The built-in local connection is rendered above; a remote connection
    // switched off in Manage connections stays out of the workspace sheet.
    return Boolean(saved && saved.mode !== "local" && saved.autoConnect);
  });

  async function openPersonal(source: BackendCatalogEntry) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    if (source.connectionId === activeConnectionId && sessionKind === "personal") {
      onSwitched?.();
      return;
    }
    if (source.connectionStatus === "connecting") {
      showToast(t("workspace.connectingWait"));
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    const key = `personal:${source.connectionId}`;
    setBusyKey(key);
    onSwitched?.();
    const proceed = async () => {
      try {
        const opened = await useWriterOpeningStore.getState().open({
          connectionId: source.connectionId,
          kind: "personal",
        });
        if (!mounted.current || generation !== operationGeneration.current) return;
        if (!opened) showToast(useWriterOpeningStore.getState().error ?? t("workspace.couldNotOpen"));
      } finally {
        if (generation === operationGeneration.current) {
          operationInFlight.current = false;
          if (mounted.current) setBusyKey(null);
        }
      }
    };
    if (scheduleSwitch) {
      scheduleSwitch(() => { void proceed(); });
      return;
    }
    await proceed();
  }

  // Show the last known bot list immediately while the local backend is still
  // hydrating; the live list replaces it as soon as the connection is up.
  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(BOTS_CACHE_KEY)
      .then((raw) => {
        if (cancelled || botsFromClient.current || !raw) return;
        const cached = parseCachedBots(raw);
        if (cached.length > 0) setBots(cached);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the Local connection's bots for the inline list under its card.
  useEffect(() => {
    const local = connections.find((entry) => entry.mode === "local");
    const client = local?.client;
    if (!client?.listBots) return;
    let cancelled = false;
    void client
      .listBots()
      .then((listed) => {
        if (cancelled) return;
        botsFromClient.current = true;
        setBots(listed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [connections]);

  useEffect(() => {
    if (!botsFromClient.current) return;
    void AsyncStorage.setItem(
      BOTS_CACHE_KEY,
      JSON.stringify(cacheableBots(bots)),
    ).catch(() => {});
  }, [bots]);

  async function openBot(
    connectionId: string,
    bot: BackendBot,
    options?: { closeSheet?: boolean },
  ) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    const closeSheet = options?.closeSheet !== false;
    const target = { connectionId, kind: "personal" as const, botId: bot.id };
    if (closeSheet) onSwitched?.();
    const proceed = async () => {
      try {
        const opened = await useWriterOpeningStore.getState().open(target);
        if (!mounted.current || generation !== operationGeneration.current) return;
        if (!opened) showToast(useWriterOpeningStore.getState().error ?? t("workspace.couldNotOpen"));
      } finally {
        if (generation === operationGeneration.current) {
          operationInFlight.current = false;
        }
      }
    };
    if (closeSheet && scheduleSwitch && !hasCachedSwitchTarget(target)) {
      scheduleSwitch(() => { void proceed(); });
      return;
    }
    await proceed();
  }

  async function openBotEditor(connectionId: string, bot: BackendBot) {
    setEditingBot({ connectionId, bot });
  }

  async function createBot(
    connectionId: string,
    rawName: string,
    avatar?: BotAvatarId,
  ) {
    const name = rawName.trim();
    if (!name || operationInFlight.current || opening || isSwitchingConnection) return;
    const local = connections.find((entry) => entry.id === connectionId);
    const client = local?.client;
    if (!client?.createBot) {
      showToast(t("bot.createFailed"));
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    try {
      const created = await client.createBot(name, avatar);
      if (generation !== operationGeneration.current) return;
      setBots((current) => [...current, created]);
      operationInFlight.current = false;
      await openBot(connectionId, created);
    } catch (error) {
      operationInFlight.current = false;
      showToast(error instanceof Error ? error.message : t("bot.createFailed"));
    }
  }

  async function updateBot(
    connectionId: string,
    botId: string,
    rawName: string,
    avatar: BotAvatarId,
  ) {
    const name = rawName.trim();
    if (!name || operationInFlight.current || opening || isSwitchingConnection) return;
    if (
      bots.some(
        (bot) =>
          bot.id !== botId &&
          bot.name.trim().toLowerCase() === name.toLowerCase(),
      )
    ) {
      showToast(t("bot.nameExists", { name }));
      return;
    }
    const local = connections.find((entry) => entry.id === connectionId);
    const client = local?.client;
    if (!client?.updateBot) {
      showToast(t("bot.updateFailed"));
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    try {
      const updated = await client.updateBot(botId, { name, avatar });
      if (generation !== operationGeneration.current) return;
      setBots((current) =>
        current.map((bot) => (bot.id === botId ? { ...bot, ...updated } : bot)),
      );
      void useBackendCatalogStore
        .getState()
        .refresh(connectionId, { workspaces: false });
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("bot.updateFailed"));
    } finally {
      if (generation === operationGeneration.current) {
        operationInFlight.current = false;
      }
    }
  }

  async function archiveBot(connectionId: string, bot: BackendBot) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    if (bots.filter((entry) => entry.id !== bot.id).length === 0) {
      showToast(t("bot.archiveLast"));
      return;
    }
    const local = connections.find((entry) => entry.id === connectionId);
    const client = local?.client;
    if (!client?.archiveBot) {
      showToast(t("bot.archiveFailed"));
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    try {
      await client.archiveBot(bot.id);
      if (generation !== operationGeneration.current) return;
      const remaining = bots.filter((entry) => entry.id !== bot.id);
      setBots(remaining);
      void useBackendCatalogStore
        .getState()
        .refresh(connectionId, { workspaces: false });
      const wasActive =
        connectionId === activeConnectionId &&
        sessionKind === "personal" &&
        activeBotId === bot.id;
      operationInFlight.current = false;
      if (wasActive && remaining[0]) {
        await openBot(connectionId, remaining[0], { closeSheet: false });
      }
    } catch (error) {
      if (generation === operationGeneration.current) {
        operationInFlight.current = false;
      }
      showToast(error instanceof Error ? error.message : t("bot.archiveFailed"));
    }
  }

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
    const target = {
      connectionId: source.connectionId, cwd: ws.cwd, workspaceId: ws.id, label: ws.label,
    };
    // Cached targets can start opening on the tap; uncached ones wait for the
    // sheet dismissal so the two animations do not fight on the JS thread.
    onSwitched?.();
    const proceed = async () => {
      try {
        const opened = await useWriterOpeningStore.getState().open(target);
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
    };
    if (scheduleSwitch && !hasCachedSwitchTarget(target)) {
      scheduleSwitch(() => { void proceed(); });
      return;
    }
    await proceed();
  }

  async function openFolder(source: BackendCatalogEntry, folder: string, label: string) {
    const key = catalogItemKey(source.connectionId, folder);
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    setBusyKey(key);
    const target = { connectionId: source.connectionId, cwd: folder, workspaceId: null, label };
    const proceed = async () => {
      try {
        const opened = await useWriterOpeningStore.getState().open(target);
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
    };
    onSwitched?.();
    if (scheduleSwitch && !hasCachedSwitchTarget(target)) {
      scheduleSwitch(() => { void proceed(); });
      return;
    }
    await proceed();
  }

  async function openConnection(source: BackendCatalogEntry) {
    if (operationInFlight.current || opening || isSwitchingConnection) return;
    dismissKeyboard();
    operationInFlight.current = true;
    const proceed = async () => {
      try {
        const opened = await useWriterOpeningStore.getState().open({
          connectionId: source.connectionId,
        });
        if (!opened) {
          // The connection's own banner already shows the failure and owns the
          // reconnect action; a second card for the same error would duplicate
          // it. The toast still reports why this attempt failed.
          showToast(
            useWriterOpeningStore.getState().error ?? t("workspace.couldNotOpen"),
          );
        }
      } finally {
        operationInFlight.current = false;
      }
    };
    onSwitched?.();
    if (scheduleSwitch) {
      scheduleSwitch(() => { void proceed(); });
      return;
    }
    await proceed();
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
    const request = ++newWorkspaceRequest.current;
    const root = newWorkspaceRootFor(source);
    setNewWorkspaceSource(source);
    setNewWorkspaceRoot(root);
    setNewWorkspaceVisible(true);
    if (root) return;
    // A fresh server may have no workspace or session yet (Codex derives its
    // workspace list from existing threads). Ask the backend for a known host
    // directory so the picker can still browse and create the first workspace.
    const client = connections.find((entry) => entry.id === source.connectionId)?.client;
    if (!client?.fetchDefaultDirectory) return;
    void client.fetchDefaultDirectory().then((cwd) => {
      if (newWorkspaceRequest.current !== request || !cwd) return;
      setNewWorkspaceRoot((current) => current ?? { cwd, label: labelForCwd(cwd) });
    }).catch(() => {});
  }

  function closeNewWorkspace() {
    newWorkspaceRequest.current += 1;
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
  function archiveWorkspace(source: BackendCatalogEntry, ws: DirectoryWorkspace) {
    setMenuRowKey(null);
    hapticTap("warning");
    usePreferencesStore.getState().hideWorkspace(source.connectionId, ws.cwd);
    showToast(t("workspace.archived"));
  }

  function renderPersonalRow(source: BackendCatalogEntry) {
    const key = `personal:${source.connectionId}`;
    const active = source.connectionId === activeConnectionId && sessionKind === "personal";
    return (
      <View key={key} style={[styles.row, active && styles.rowActive]}>
        <PressableRow
          onPress={() => void openPersonal(source)}
          accessibilityLabel={t("workspace.personal")}
          disabled={Boolean(busyKey) || opening || isSwitchingConnection}
        >
          <View style={styles.rowInner}>
            <View style={styles.rowIcon}>
              {busyKey === key || (active && activeStreaming) ? (
                <RingSpinner size={14} />
              ) : (
                <Icon name="robot" size={16} color={active ? theme.colors.text : theme.colors.textSecondary} />
              )}
            </View>
            <View style={styles.rowBody}>
              <Text style={[styles.rowTitle, active && styles.rowTitleActive]} numberOfLines={1}>
                {t("workspace.personal")}
              </Text>
            </View>
          </View>
        </PressableRow>
      </View>
    );
  }

  function renderRow(source: BackendCatalogEntry, contextKey: string | undefined, ws: DirectoryWorkspace) {
    const key = catalogItemKey(source.connectionId, ws.cwd);
    const menuOpen = menuRowKey === key;
    const active = source.connectionId === activeConnectionId && ws.cwds.includes(activeCwd);
    const recent = getBackendPreferences(contextKey ?? null).recentWorkspaces.find((entry) => normalizeWorkspaceCwd(entry.cwd) === ws.cwd);
    const pinned = Boolean(recent?.pinnedAt);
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
        />
      </View>
    );
    // Favouriting a workspace paints it with the favourite ramp; the star and
    // the name then share one accent.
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
          // A favourite row keeps its own wash while pressed; the scale is the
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
                  // Same box for both states so the filled star does not read
                  // larger than the outlined one.
                  size={14}
                  color={pinned ? theme.colors.favorite : theme.colors.pinInactive}
                />
              </Pressable>
            ) : null}
          </View>
        </PressableRow>
        {menuOpen ? (
          <View style={styles.rowActionBar}>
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
                color={pinned ? theme.colors.favorite : theme.colors.textSecondary}
              />
              <Text
                style={[
                  styles.rowActionText,
                  pinned && { color: theme.colors.favorite },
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

  const localBots = [...bots].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  const localForegroundBusy = Boolean(localEntry && opening && openingConnectionId === localEntry.connectionId);
  const localBannerStatus: ConnectionBannerStatus | null = localEntry
    ? localForegroundBusy
      ? localEntry.connectionStatus === "error"
        ? "error"
        : "connecting"
      : localEntry.connectionStatus
    : null;
  const localBannerMessage =
    localBannerStatus === "error"
      ? localEntry?.connectionMessage ?? t("workspace.connectionClosed")
      : undefined;

  return (
    <>
    <View style={styles.pane}>
    {localEntry ? (
      <View style={styles.localBlock}>
        {localBannerStatus &&
        localBannerStatus !== "connected" &&
        localBannerStatus !== "connecting" ? (
          <ConnectionBanner
            status={localBannerStatus}
            message={localBannerMessage}
            actionLabel={
              localBannerStatus === "offline" || localBannerStatus === "error"
                ? t("workspace.reconnect")
                : null
            }
            onAction={() => void openConnection(localEntry)}
          />
        ) : null}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.botRow}
        >
          {localBots.map((bot) => {
            const active =
              localEntry.connectionId === activeConnectionId &&
              sessionKind === "personal" &&
              activeBotId === bot.id;
            const catalogEntry = entries.find(
              (entry) => entry.connectionId === localEntry.connectionId,
            );
            const botAgent = catalogEntry?.sessions.find(
              ({ agent }) =>
                agent.kind === "personal" &&
                agent.agentId === bot.id &&
                !agent.archivedAt,
            )?.agent;
            const botActivityKey = botAgent
              ? agentActivityKey(localEntry.connectionId, botAgent.id)
              : null;
            const running = active
              ? activeStreaming
              : Boolean(
                  botAgent &&
                    (botAgent.status === "running" ||
                      (botActivityKey && runningSessions[botActivityKey])),
                );
            const unread = Boolean(
              !active &&
                !running &&
                botActivityKey &&
                completedSessions[botActivityKey],
            );
            return (
              <PressableRow
                key={bot.id}
                style={[styles.botTile, active && styles.botTileActive]}
                onPress={() => void openBot(localEntry.connectionId, bot)}
                onLongPress={() => {
                  hapticTap("warning");
                  void openBotEditor(localEntry.connectionId, bot);
                }}
                delayLongPress={350}
                haptic="light"
                scale={0.95}
                pressTint={false}
                accessibilityRole="button"
                accessibilityLabel={bot.name}
                disabled={Boolean(busyKey) || opening || isSwitchingConnection}
              >
                <View style={styles.botTileInner}>
                  <View style={styles.botAvatarWrap}>
                    <View
                      style={[
                        styles.botAvatar,
                        unread && styles.botAvatarUnread,
                      ]}
                    >
                      <BotAvatar
                        avatar={bot.avatar}
                        size={24}
                        color={theme.colors.text}
                        animated={active}
                      />
                    </View>
                    <BotLoadingRing
                      visible={running}
                      size={48}
                      strokeWidth={2.5}
                      duration={2400}
                    />
                  </View>
                  <Text
                    style={[styles.botName, active && styles.botNameActive]}
                    numberOfLines={1}
                  >
                    {bot.name}
                  </Text>
                </View>
              </PressableRow>
            );
          })}
          <PressableRow
            style={styles.botTile}
            onPress={() => {
              if (localBannerStatus === "connecting") return;
              setNewBotConnectionId(localEntry.connectionId);
            }}
            haptic="light"
            scale={0.95}
            pressTint={false}
            accessibilityRole="button"
            accessibilityLabel={t("bot.create")}
          >
            <View style={styles.botTileInner}>
              <View style={styles.botAvatarWrap}>
                <View style={styles.botAddCircle}>
                  <Icon name="plus" size={22} strokeWidth={1.6} color={theme.colors.textMuted} />
                </View>
              </View>
            </View>
          </PressableRow>
        </ScrollView>
      </View>
    ) : null}
    <ScrollView style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        styles.content,
        {
          paddingBottom: THEME.spacing.lg,
          paddingTop: THEME.spacing.sm,
        },
      ]}>
      {loading && entries.length === 0 ? (
        <View style={styles.loadingState}>
          <RingSpinner size={14} tone="muted" />
        </View>
      ) : null}
      {scrolledSources.map(({ source, contextKey, workspaces }) => {
        const saved = savedConnections.find((entry) => entry.id === source.connectionId);
        const builtInSource = saved ? isBuiltInLocalConnection(saved) : false;
        // The built-in Local connection is one personal assistant, not a list
        // of workspaces: only its personal row is shown.
        const isLocalOnly = saved?.mode === "local";
        const visibleWorkspaces = isLocalOnly ? [] : workspaces;
        const collapsed = isLocalOnly ? false : Boolean(preferences.collapsedWorkspaceSources[source.connectionId]);
        const recents = getBackendPreferences(contextKey ?? null).recentWorkspaces;
        const pinnedWorkspaces = visibleWorkspaces.filter((ws) =>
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
        const showChildren = isLocalOnly ? false : !collapsed && !hideWorkspaces;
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
        const connectionSubtitle = isLocalOnly
          ? "Built-in · Personal Agent"
          : backendHost
            ? `${backendDisplayName} · ${backendHost}`
            : backendDisplayName;
        const alias = saved?.alias?.trim()
          || (saved && isBuiltInLocalConnection(saved) ? "Clacko" : "");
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
          // When the connection itself is connecting, offline, or failed, the
          // banner above is the single status surface: no second error card
          // underneath it (including during a reconnect).
          if (bannerStatus !== "connected") return null;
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
          <View
            key={source.connectionId}
            style={styles.sourceBlock}
          >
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


                {saved?.mode === "clacko" ? renderPersonalRow(source) : null}
                {visibleWorkspaces.map((ws) => renderRow(source, contextKey, ws))}
                {source.workspacesLoaded && !source.workspacesError && !offline && visibleWorkspaces.length === 0 && saved?.mode !== "local" && saved?.mode !== "clacko" ? (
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
                {!hideWorkspaces && !offline && visibleWorkspaces.length > pinnedWorkspaces.length ? (
                  // A collapsed group ends in a chevron so the fold reads as
                  // "there is more here" instead of "this group is empty".
                  <GroupExpandRow
                    label={t("workspace.moreHidden", {
                      count: visibleWorkspaces.length - pinnedWorkspaces.length,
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
      {onAddConnection ? (
        <View style={styles.connectionsFooter}>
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
    </ScrollView>
    </View>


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

    <BotCreateDialog
      visible={newBotConnectionId !== null}
      onCancel={() => setNewBotConnectionId(null)}
      onSubmit={(name, avatar) => {
        const connectionId = newBotConnectionId;
        setNewBotConnectionId(null);
        if (connectionId) void createBot(connectionId, name, avatar);
      }}
    />

    <BotEditDialog
      visible={editingBot !== null}
      initialName={editingBot?.bot.name ?? ""}
      initialAvatar={editingBot?.bot.avatar}
      archiveDisabled={bots.length <= 1}
      onCancel={() => setEditingBot(null)}
      onSubmit={(name, avatar) => {
        const target = editingBot;
        setEditingBot(null);
        if (target) {
          void updateBot(
            target.connectionId,
            target.bot.id,
            name,
            avatar,
          );
        }
      }}
      onArchive={() => {
        const target = editingBot;
        setEditingBot(null);
        if (target) void archiveBot(target.connectionId, target.bot);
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
  pane: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  scroll: {
    flex: 1,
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
    borderColor: theme.colors.favorite,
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
  // The built-in personal assistant is a single white entry card in the same
  // language as the other cards, marked with the signature accent.
  // The Local assistant sits in the white top band with the sheet title; the
  // scrolling connection list below stays on the grey canvas.
  localBlock: {
    gap: 4,
    paddingTop: THEME.spacing.md,
    paddingBottom: 14,
    paddingHorizontal: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  // One horizontal strip of round bots + add tile.
  botRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 2,
    paddingLeft: 5,
    paddingTop: 4,
    paddingBottom: 2,
  },
  botTile: {
    width: 80,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 18,
  },
  botTileActive: {
    backgroundColor: theme.colors.surface,
  },
  botTileInner: {
    width: 64,
    alignItems: "center",
    gap: 6,
  },
  botAvatarWrap: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  botAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.backgroundSecondary,
    borderWidth: 1,
    borderColor: theme.mode === "dark" ? "rgba(255,255,255,0.26)" : "rgba(24,24,27,0.10)",
  },
  botAvatarUnread: {
    borderWidth: 2,
    borderColor: "#86efac",
  },
  botName: {
    width: 64,
    fontSize: 12,
    textAlign: "center",
    color: theme.colors.textSecondary,
  },
  botNameActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  botAddCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.mode === "dark" ? "rgba(255,255,255,0.26)" : "rgba(24,24,27,0.10)",
    backgroundColor: theme.mode === "dark" ? "rgba(255,255,255,0.04)" : "transparent",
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
    flexDirection: "row",
    alignItems: "flex-start",
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: theme.colors.errorSoft,
  },
  groupErrorText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.errorText,
    opacity: 0.85,
  },
  groupErrorAction: {
    flexShrink: 0,
    paddingVertical: 2,
    paddingHorizontal: 2,
    marginLeft: "auto",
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
  connectionsFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: THEME.spacing.xl,
    paddingTop: THEME.spacing.md,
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

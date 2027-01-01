import { create } from "zustand";
import { selectActiveConnectionState, useConnectionStore } from "./connection-store";
import { useBackendCatalogStore, type BackendCatalogEntry } from "./backend-catalog-store";
import { hiddenWorkspaceKey, usePreferencesStore } from "./preferences-store";
import { useProvidersStore } from "./providers-store";
import { composerScopeKeyFor, useComposerScopeStore } from "./composer-scope-store";
import { cachedSessionSwitchSnapshot, isSessionRestoreSuperseded, useSessionStore } from "./session-store";
import {
  cachedTranscriptForAgent,
  cachedTranscriptForTarget,
  cachedTranscriptSnapshotFor,
} from "./transcript-cache-store";
import { normalizeWorkspaceCwd, workspaceSessionKey } from "./workspace-session-key";
import { groupDirectoryWorkspaces } from "../editor/directory-workspaces";
import { measureStartupTrace, noteStartupTrace } from "../utils/startup-trace";
import { showToast } from "../components/Toast";
import { appWorkspaceRoot } from "../storage/app-paths";
import type { BackendBot } from "../backend";
import type { BackendProviderEntry } from "../backend";

/** Per-workspace/bot model memory; falls back to the default of the first usable provider. */
function chooseScopedProviderModel(
  usable: BackendProviderEntry[],
  scopeKey: string | null,
): { provider: string | undefined; model: string | undefined } {
  const scoped = scopeKey ? useComposerScopeStore.getState().models[scopeKey] : undefined;
  const chosen =
    (scoped ? usable.find((entry) => entry.provider === scoped.provider) : undefined) ??
    usable[0];
  if (!chosen) return { provider: undefined, model: undefined };
  const model =
    scoped?.model && chosen.models.some((candidate) => candidate.id === scoped.model)
      ? scoped.model
      : chosen.models.find((candidate) => candidate.isDefault)?.id;
  return { provider: chosen.provider, model };
}

/** Host navigation intent. Explicit sessions never fall back to another agent. */
export interface WriterOpenTarget {
  connectionId?: string;
  cwd?: string;
  workspaceId?: string | null;
  agentId?: string;
  kind?: "personal" | "workspace";
  /** Personal bot to open on multi-bot Local connections. */
  botId?: string;
  label?: string;
}

interface WriterOpeningStore {
  opening: boolean;
  error: string | null;
  target: WriterOpenTarget | null;
  open: (target?: WriterOpenTarget) => Promise<boolean>;
  retry: () => Promise<boolean>;
}

class OpeningSuperseded extends Error {}
/** The backend is mid-reconnect: worth a toast, not a persistent error. */
class OpeningTransient extends Error {}
let generation = 0;
let queue: Promise<unknown> = Promise.resolve();
let pending: { key: string; promise: Promise<boolean> } | null = null;

function directoryLabel(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
}

/** Whether the target has a remembered transcript we can paint on tap. */
export function hasCachedSwitchTarget(target: WriterOpenTarget): boolean {
  const connectionId = target.connectionId ?? useConnectionStore.getState().activeConnectionId ?? null;
  if (target.kind === "personal" && target.botId) {
    const lookup = { connectionId, cwd: appWorkspaceRoot(), botId: target.botId };
    return Boolean(
      cachedSessionSwitchSnapshot(lookup) ?? cachedTranscriptForTarget(lookup),
    );
  }
  if (target.cwd) {
    const lookup = {
      connectionId,
      cwd: target.cwd,
      workspaceId: target.workspaceId ?? null,
    };
    return Boolean(
      cachedSessionSwitchSnapshot(lookup)
      ?? cachedTranscriptForTarget(lookup)
      ?? cachedTranscriptSnapshotFor(lookup),
    );
  }
  return false;
}

/**
 * Lay in the cached shell for an explicit bot/workspace target right after its
 * connection is active, so the first frame of the restored session is the
 * remembered transcript/title/model instead of a blank "new session".
 */
function applyCachedSwitch(target: WriterOpenTarget): void {
  if (target.agentId) return;
  const preferences = usePreferencesStore.getState();
  const catalog = useBackendCatalogStore.getState().entries.find(
    (entry) => entry.connectionId === target.connectionId,
  );
  if (target.kind === "personal" && target.botId) {
    const lookup = {
      connectionId: target.connectionId ?? null,
      cwd: appWorkspaceRoot(),
      botId: target.botId,
    };
    const catalogHint = catalog?.sessions
      .filter(({ agent }) =>
        agent.kind === "personal" &&
        agent.agentId === target.botId &&
        !agent.archivedAt)
      .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))[0]?.agent.id
      ?? null;
    const direct = cachedSessionSwitchSnapshot(lookup);
    const cached = direct
      ?? cachedTranscriptForTarget(lookup)
      ?? cachedTranscriptForAgent(target.connectionId ?? null, catalogHint)
      ?? cachedTranscriptSnapshotFor(lookup);
    const agentIdHint = cached?.agentId ?? catalogHint ?? null;
    const exactAgent = catalog?.sessions.find(({ agent }) => agent.id === agentIdHint)?.agent;
    useSessionStore.getState().prepareSessionSwitch({
      cwd: appWorkspaceRoot(),
      workspaceId: null,
      kind: "personal",
      botId: target.botId,
      agentIdHint,
      seed: cached ? { tail: cached.tail, head: cached.head } : null,
      provider: cached?.provider ?? exactAgent?.provider ?? null,
      model: cached?.model ?? exactAgent?.model ?? null,
    });
    return;
  }
  if (!target.cwd) return;
  const normalized = normalizeWorkspaceCwd(target.cwd);
  let exactHint: string | null = null;
  if (catalog?.sessionsLoaded && !catalog.sessionsError) {
    const rememberedIds = preferences.recentSessions
      .filter((entry) => normalizeWorkspaceCwd(entry.cwd) === normalized)
      .map((entry) => entry.agentId);
    const workspaceIds = new Set<string | null>([
      null,
      target.workspaceId ?? null,
      ...catalog.sessions
        .filter(({ agent }) => normalizeWorkspaceCwd(agent.cwd) === normalized)
        .map(({ agent }) => agent.workspaceId ?? null),
    ]);
    for (const id of workspaceIds) {
      const remembered = preferences.agentIdByWorkspaceKey[
        workspaceSessionKey(id, target.cwd)
      ];
      if (remembered) rememberedIds.push(remembered);
    }
    const candidates = catalog.sessions
      .filter(({ agent }) =>
        !agent.archivedAt &&
        normalizeWorkspaceCwd(agent.cwd) === normalized)
      .sort((a, b) => {
        const rank = (id: string) => {
          const index = rememberedIds.indexOf(id);
          return index < 0 ? Infinity : index;
        };
        return rank(a.agent.id) - rank(b.agent.id)
          || b.agent.updatedAt.localeCompare(a.agent.updatedAt);
      });
    exactHint = candidates[0]?.agent.id ?? null;
  }
  const lookup = {
    connectionId: target.connectionId ?? null,
    cwd: target.cwd,
    workspaceId: target.workspaceId ?? null,
  };
  const cached = cachedSessionSwitchSnapshot(lookup)
    ?? cachedTranscriptForTarget(lookup)
    ?? cachedTranscriptForAgent(target.connectionId ?? null, exactHint)
    ?? cachedTranscriptSnapshotFor(lookup);
  const agentIdHint = cached?.agentId ?? exactHint ?? null;
  const exactAgent = catalog?.sessions.find(({ agent }) => agent.id === agentIdHint)?.agent;
  useSessionStore.getState().prepareSessionSwitch({
    cwd: target.cwd,
    workspaceId: target.workspaceId ?? null,
    kind: "workspace",
    botId: null,
    agentIdHint,
    seed: cached ? { tail: cached.tail, head: cached.head } : null,
    provider: cached?.provider ?? exactAgent?.provider ?? null,
    model: cached?.model ?? exactAgent?.model ?? null,
  });
}

export const useWriterOpeningStore = create<WriterOpeningStore>()((set, get) => ({
  opening: false,
  error: null,
  target: null,
  retry: () => get().open(get().target ?? undefined),
  open: (requested = {}) => {
    const target = { ...requested, connectionId: requested.connectionId ?? useConnectionStore.getState().activeConnectionId ?? undefined };
    const key = JSON.stringify(target);
    if (pending?.key === key) return pending.promise;
    const requestGeneration = ++generation;
    const previousConnectionId = useConnectionStore.getState().activeConnectionId;
    const previousCwd = useSessionStore.getState().cwd;
    // Publish before activation resets agentId, so the writer cannot auto-open
    // a remembered workspace in the middle of an explicit selection.
    set({ opening: true, error: null, target });
    const operation = queue.then(async () => {
      let activeClient = useConnectionStore.getState().client;
      const checkGeneration = () => {
        if (generation !== requestGeneration) throw new OpeningSuperseded();
      };
      const checkCurrent = () => {
        checkGeneration();
        const connection = useConnectionStore.getState();
        if (connection.activeConnectionId !== target.connectionId || connection.client !== activeClient) {
          throw new OpeningSuperseded();
        }
      };
      const finish = () => {
        checkCurrent();
        const session = useSessionStore.getState();
        const preferences = usePreferencesStore.getState();
        if (!session.agentId || !session.cwd) throw new Error("Could not open this workspace.");
        preferences.setLastProvider(session.provider);
        preferences.setLastModel(session.model);
        const scopeKey = composerScopeKeyFor({
          connectionId: target.connectionId,
          cwd: session.cwd,
          workspaceId: session.workspaceId,
          kind: session.kind,
          botId: session.botId,
        });
        if (scopeKey && session.provider) {
          useComposerScopeStore.getState().setModel(scopeKey, {
            provider: session.provider,
            model: session.model,
          });
        }
        if (session.kind === "personal") {
          // Personal conversations are global: they must not rewrite the last
          // workspace or enter the recent-workspaces list.
          return true;
        }
        // Opening a workspace is an explicit "I want this one", so it comes back
        // to the list even if the user removed it earlier.
        if (target.connectionId) preferences.showWorkspace(target.connectionId, session.cwd);
        preferences.setLastCwd(session.cwd);
        preferences.setLastWorkspaceId(session.workspaceId);
        if (previousConnectionId !== target.connectionId || normalizeWorkspaceCwd(previousCwd ?? "") !== normalizeWorkspaceCwd(session.cwd)) {
          preferences.addRecentWorkspace({ id: session.workspaceId, cwd: session.cwd,
            label: target.label || directoryLabel(session.cwd) });
        }
        return true;
      };
      try {
        checkGeneration();
        if (!target.connectionId) throw new Error("No backend connection is available.");
        const connection = useConnectionStore.getState();
        const live = connection.connections.find((entry) => entry.id === target.connectionId);
        if (!live || live.connectionState.status !== "connected") {
          await connection.connectSaved(target.connectionId);
          checkGeneration();
        }
        // Keep the visible session through the connection reset when we are
        // about to replace it with this bot/workspace's cached state; otherwise
        // resetBackendViews would paint a blank "new session" frame first.
        const keepSession = Boolean(target.botId || target.cwd) && !target.agentId;
        await useConnectionStore.getState().activateConnection(target.connectionId, {
          preserveSession: keepSession,
        });
        activeClient = useConnectionStore.getState().client;
        checkCurrent();
        // The active connection is now the target one: replace any blank state
        // from the connection reset with the target's cached transcript at once.
        applyCachedSwitch(target);
        const savedConnection = useConnectionStore
          .getState()
          .savedConnections.find((entry) => entry.id === target.connectionId);
        const personalRequested = target.kind === "personal" || (
          !target.agentId && !target.cwd &&
          (savedConnection?.mode === "local" || savedConnection?.mode === "clacko") &&
          useSessionStore.getState().kind !== "workspace"
        );
        if (
          personalRequested &&
          savedConnection?.mode === "local" &&
          activeClient &&
          !target.agentId
        ) {
          const status = selectActiveConnectionState(useConnectionStore.getState()).status;
          if (status === "connecting" || status === "idle") {
            const botId = target.botId ?? useSessionStore.getState().botId ?? undefined;
            if (botId) {
              // Enter the Bot shell immediately; the file tree works through the
              // local backend while chat waits for the connection to finish.
              applyCachedSwitch({ connectionId: target.connectionId, kind: "personal", botId });
              return true;
            }
          }
        }
        if (!activeClient || selectActiveConnectionState(useConnectionStore.getState()).status !== "connected") {
          throw new OpeningTransient("Reconnecting. Try again in a moment.");
        }
        const session = useSessionStore.getState();
        if (personalRequested && !target.agentId) {
          const listed = await activeClient.fetchAgents({ filter: { includeArchived: false } });
          const personalEntries = listed.entries
            .filter(({ agent }) => agent.kind === "personal" && !agent.archivedAt)
            .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt));
          let bots: BackendBot[] = [];
          if (activeClient.listBots) {
            try {
              bots = await activeClient.listBots();
            } catch {
              bots = [];
            }
          }
          let botId = target.botId ?? session.botId ?? undefined;
          if (bots.length > 0 && botId && !bots.some((bot) => bot.id === botId)) {
            botId = undefined;
          }
          if (!botId && bots.length > 0) {
            const latestBotId = personalEntries[0]?.agent.agentId;
            botId = bots.find((bot) => bot.id === latestBotId)?.id ?? bots[0]?.id;
          }
          const matching = personalEntries.filter(
            ({ agent }) => !botId || agent.agentId === botId,
          );
          const personal = matching[0]?.agent;
          if (personal && await session.restoreAgentById(personal.id, workspaceSessionKey(null, personal.cwd))) {
            return finish();
          }
          checkCurrent();
          await useProvidersStore.getState().loadProviders({ force: true });
          checkCurrent();
          const providers = useProvidersStore.getState();
          const usable = providers.entries.filter((entry) => entry.available);
          const personalScopeKey = composerScopeKeyFor({
            connectionId: target.connectionId,
            kind: "personal",
            botId,
          });
          const { provider: chosenProvider, model } = chooseScopedProviderModel(
            usable,
            personalScopeKey,
          );
          const provider = chosenProvider ?? "local-0";
          await useSessionStore.getState().createAgent(provider, "", {
            ...(model ? { model } : {}),
            kind: "personal",
            ...(botId ? { botId } : {}),
          });
          // A new bot's first conversation opens with a short onboarding
          // message instead of an empty transcript.
          const createdId = useSessionStore.getState().agentId;
          if (createdId && activeClient.appendAssistantMessage) {
            const botName = bots.find((bot) => bot.id === botId)?.name ?? "Clacko";
            const greeting = `你好，我是「${botName}」。现在我的性格设定还是默认的，来帮我完善一下人格吧：\n\n- 你希望我怎么称呼你？\n- 我说话是什么风格和性格？（比如简洁、直接、温柔、毒舌，爱不爱用表情）\n- 我主要负责或擅长什么？\n- 有哪些我绝对不要做的事？\n\n直接回复你的想法就行，我会把它们整理写进我的 SOUL.md；你也可以随时在 Files 里手动编辑它。`;
            try {
              await activeClient.appendAssistantMessage(createdId, greeting);
            } catch {
              // Onboarding copy is best-effort; the conversation still opens.
            }
          }
          if (target.connectionId) {
            await useBackendCatalogStore
              .getState()
              .refresh(target.connectionId, { workspaces: false })
              .catch(() => {});
          }
          return finish();
        }
        if (!target.agentId && !target.cwd && session.agentId && session.kind !== "personal") return finish();
        const preferences = usePreferencesStore.getState();
        let cwd = target.cwd ?? preferences.lastCwd;
        let workspaceId = target.cwd ? target.workspaceId ?? null : preferences.lastWorkspaceId;
        const workspaceKey = workspaceSessionKey(workspaceId, cwd);

        if (target.agentId) {
          if (!await session.restoreAgentById(target.agentId, workspaceKey)) {
            throw new Error("This session is no longer available. Choose another session.");
          }
          return finish();
        }

        // Cold starts restore metadata immediately; provider/catalog discovery
        // and history hydration must not hold up a remembered session.
        if (!target.cwd && cwd && await measureStartupTrace("session.restoreSavedAgent", () => session.restoreAgent(workspaceKey), { workspaceKey })) {
          return finish();
        }
        checkCurrent();
        const loadCatalog = async (): Promise<BackendCatalogEntry> => {
          await useBackendCatalogStore.getState().refresh(target.connectionId, { workspaces: true });
          checkCurrent();
          const source = useBackendCatalogStore.getState().entries.find((entry) => entry.connectionId === target.connectionId);
          if (!source?.sessionsLoaded || source.sessionsError) {
            throw new Error(source?.sessionsError ?? "Sessions are still loading. Try again in a moment.");
          }
          return source;
        };
        const cached = target.cwd ? useBackendCatalogStore.getState().entries.find((entry) =>
          entry.connectionId === target.connectionId && entry.sessionsLoaded && !entry.sessionsError) : undefined;
        let source = cached ?? await loadCatalog();
        if (!target.cwd) {
          const workspaces = groupDirectoryWorkspaces(source.workspaces, source.sessions)
            .filter((entry) => !target.connectionId ||
              !usePreferencesStore.getState().hiddenWorkspaces[hiddenWorkspaceKey(target.connectionId, entry.cwd)]);
          const workspace = workspaces.find((entry) => entry.cwd === normalizeWorkspaceCwd(cwd))
            ?? workspaces.find((entry) => workspaceId && entry.workspaceIds.includes(workspaceId))
            ?? workspaces[0];
          if (!workspace) throw new Error(source.workspacesError ?? "No workspace is available to open.");
          cwd = workspace.cwd;
          workspaceId = workspace.id;
          noteStartupTrace("opening default workspace", { cwd, workspaceId });
        }
        const missingIds = new Set<string>();
        const restoreCandidates = async () => {
          const prefs = usePreferencesStore.getState();
          const rememberedIds = prefs.recentSessions
            .filter((entry) => normalizeWorkspaceCwd(entry.cwd) === normalizeWorkspaceCwd(cwd))
            .map((entry) => entry.agentId);
          const workspaceIds = new Set([null, workspaceId, ...source.sessions
            .filter(({ agent }) => normalizeWorkspaceCwd(agent.cwd) === normalizeWorkspaceCwd(cwd))
            .map(({ agent }) => agent.workspaceId ?? null)]);
          for (const id of workspaceIds) {
            const remembered = prefs.agentIdByWorkspaceKey[workspaceSessionKey(id, cwd)];
            if (remembered) rememberedIds.push(remembered);
          }
          const candidates = source.sessions.filter(({ agent }) => !agent.archivedAt &&
            normalizeWorkspaceCwd(agent.cwd) === normalizeWorkspaceCwd(cwd) && !missingIds.has(agent.id));
          candidates.sort((a, b) => {
            const rank = (id: string) => { const index = rememberedIds.indexOf(id); return index < 0 ? Infinity : index; };
            return rank(a.agent.id) - rank(b.agent.id) || b.agent.updatedAt.localeCompare(a.agent.updatedAt);
          });
          for (const { agent } of candidates) {
            if (await useSessionStore.getState().restoreAgentById(agent.id, workspaceSessionKey(agent.workspaceId, agent.cwd))) return true;
            checkCurrent();
            missingIds.add(agent.id);
          }
          return false;
        };
        if (await restoreCandidates()) return finish();
        checkCurrent();
        // A deleted candidate requires fresh enumeration before creating.
        if (cached || missingIds.size) {
          source = await loadCatalog();
          if (await restoreCandidates()) return finish();
          checkCurrent();
        }
        if (source.sessions.some(({ agent }) => !agent.archivedAt && normalizeWorkspaceCwd(agent.cwd) === normalizeWorkspaceCwd(cwd))) {
          throw new Error("The session list is out of date. Try again to open this workspace.");
        }
        await useProvidersStore.getState().loadProviders({ force: true, cwd });
        checkCurrent();
        const providers = useProvidersStore.getState();
        if (providers.error) throw new Error(providers.error);
        const usable = providers.entries.filter((entry) => entry.available);
        const workspaceScopeKey = composerScopeKeyFor({
          connectionId: target.connectionId,
          cwd,
          workspaceId,
          kind: "workspace",
        });
        const { provider: chosenProvider, model } = chooseScopedProviderModel(
          usable,
          workspaceScopeKey,
        );
        if (!chosenProvider) {
          // The local workspace is usable without a model API; it still opens
          // files and existing sessions, with chat disabled.
          const connectionState = useConnectionStore.getState();
          const saved = connectionState.savedConnections.find(
            (entry) => entry.id === connectionState.activeConnectionId,
          );
          if (saved?.mode !== "local") {
            throw new Error("No AI provider is available to open this workspace.");
          }
          await useSessionStore.getState().createAgent("local-0", cwd, {
            workspaceId: workspaceId ?? undefined,
          });
          return finish();
        }
        await useSessionStore.getState().createAgent(chosenProvider, cwd, {
          model: model ?? undefined, workspaceId: workspaceId ?? undefined,
        });
        return finish();
      } catch (error) {
        if (generation !== requestGeneration || error instanceof OpeningSuperseded || isSessionRestoreSuperseded(error)) return false;
        if (error instanceof OpeningTransient) {
          showToast(error.message);
          return false;
        }
        set({ error: error instanceof Error ? error.message : "Could not open workspace." });
        return false;
      } finally {
        if (generation === requestGeneration) set({ opening: false });
      }
    });
    pending = { key, promise: operation };
    queue = operation;
    void operation.finally(() => { if (pending?.promise === operation) pending = null; });
    return operation;
  },
}));

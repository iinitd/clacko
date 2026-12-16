import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { BackendUsage } from "../backend";
import { persistStorage } from "./persist-storage";

/** Each token bucket stays separate in storage; totals are summed on display. */
export interface TokenCounts {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
}

export const EMPTY_TOKEN_COUNTS: TokenCounts = {
  input: 0,
  output: 0,
  cached: 0,
  reasoning: 0,
};

export function sumTokenCounts(counts: Partial<TokenCounts> | null | undefined): number {
  if (!counts) return 0;
  return (counts.input ?? 0) + (counts.output ?? 0) +
    (counts.cached ?? 0) + (counts.reasoning ?? 0);
}

interface TokenLedgerStore {
  totals: TokenCounts;
  sessions: Record<string, TokenCounts>;
  /** Tokens added per local calendar day, for the activity heatmap. */
  dailyTokens: Record<string, TokenCounts>;
  hasHydrated: boolean;
  /** Add only what this session has not already contributed. */
  observeSession: (
    connectionId: string,
    agentId: string,
    usage: BackendUsage | null | undefined,
  ) => void;
}

type PersistedTokenLedger = Pick<
  TokenLedgerStore,
  "totals" | "sessions" | "dailyTokens"
>;

type LegacyTokenLedger = {
  totalTokens?: number;
  totals?: TokenCounts;
  sessions?: Record<string, TokenCounts>;
  dailyTokens?: Record<string, number | TokenCounts>;
};

function sessionKey(connectionId: string, agentId: string): string {
  return `${connectionId}\u0000${agentId}`;
}

function dayKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addCounts(current: TokenCounts, patch: Partial<TokenCounts>): TokenCounts {
  return {
    input: current.input + (patch.input ?? 0),
    output: current.output + (patch.output ?? 0),
    cached: current.cached + (patch.cached ?? 0),
    reasoning: current.reasoning + (patch.reasoning ?? 0),
  };
}

// Catalog reads can finish before AsyncStorage rehydrates this store. Keep the
// observations until the persisted totals are in place, then apply them on top.
const pending: Array<{
  connectionId: string;
  agentId: string;
  usage: BackendUsage | null | undefined;
}> = [];

export const useTokenLedgerStore = create<TokenLedgerStore>()(
  persist(
    (set, get) => ({
      totals: { ...EMPTY_TOKEN_COUNTS },
      sessions: {},
      dailyTokens: {},
      hasHydrated: false,

      observeSession: (connectionId, agentId, usage) => {
        if (!get().hasHydrated) {
          pending.push({ connectionId, agentId, usage });
          return;
        }
        const key = sessionKey(connectionId, agentId);
        const existing = get().sessions[key];
        const firstSight = existing === undefined;

        // A session we have never seen contributes its current totals once, but
        // that history belongs to the baseline, not to today's heatmap. Keeping
        // an empty baseline when the session has no usage yet lets its first
        // real turn count as activity.
        if (firstSight && !usage) {
          set((state) => ({
            sessions: { ...state.sessions, [key]: { ...EMPTY_TOKEN_COUNTS } },
          }));
          return;
        }
        if (!usage) return;

        const previous = existing ?? EMPTY_TOKEN_COUNTS;
        const next = { ...previous };
        const delta: Partial<TokenCounts> = {};

        const observe = (field: keyof TokenCounts, value: number | undefined) => {
          if (typeof value !== "number" || !Number.isFinite(value)) return;
          if (value <= previous[field]) return;
          delta[field] = value - previous[field];
          next[field] = value;
        };

        observe("input", usage.inputTokens);
        observe("output", usage.outputTokens);
        observe("cached", usage.cachedTokens);
        observe("reasoning", usage.reasoningTokens);

        const deltaTotal = sumTokenCounts(delta);
        if (deltaTotal === 0 && !firstSight) return;
        const today = dayKey();
        set((state) => ({
          totals: addCounts(state.totals, delta),
          sessions: { ...state.sessions, [key]: next },
          dailyTokens: firstSight
            ? state.dailyTokens
            : deltaTotal > 0
              ? {
                  ...state.dailyTokens,
                  [today]: addCounts(state.dailyTokens[today] ?? EMPTY_TOKEN_COUNTS, delta),
                }
              : state.dailyTokens,
        }));
      },
    }),
    {
      name: "clacko-token-ledger",
      storage: persistStorage,
      version: 2,
      partialize: (state): PersistedTokenLedger => ({
        totals: state.totals,
        sessions: state.sessions,
        dailyTokens: state.dailyTokens,
      }),
      migrate: (persisted): PersistedTokenLedger => {
        const legacy = (persisted ?? {}) as LegacyTokenLedger;
        const dailyTokens: Record<string, TokenCounts> = {};
        for (const [day, value] of Object.entries(legacy.dailyTokens ?? {})) {
          if (typeof value === "number") {
            dailyTokens[day] = { ...EMPTY_TOKEN_COUNTS, input: value };
          } else if (value && typeof value === "object") {
            dailyTokens[day] = { ...EMPTY_TOKEN_COUNTS, ...value };
          }
        }
        return {
          totals: legacy.totals ?? {
            ...EMPTY_TOKEN_COUNTS,
            input: legacy.totalTokens ?? 0,
          },
          sessions: legacy.sessions ?? {},
          dailyTokens,
        };
      },
      onRehydrateStorage: () => () => {
        useTokenLedgerStore.setState({ hasHydrated: true });
        const queued = pending.splice(0);
        for (const item of queued) {
          useTokenLedgerStore.getState().observeSession(
            item.connectionId,
            item.agentId,
            item.usage,
          );
        }
      },
    },
  ),
);

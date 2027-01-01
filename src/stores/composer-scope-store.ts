import { create } from "zustand";
import type { CommentBarBridge } from "./editor-store";
import type { PendingImage } from "../components/ComposerField";
import { normalizeWorkspaceCwd } from "./workspace-session-key";

export interface ComposerModelChoice {
  provider: string;
  model: string | null;
}

/**
 * The composer block (draft, chip/reference, pending images, model choice)
 * belongs to a workspace or a bot, not to whichever workspace happened to be
 * open before it. Keys are stable across switches within the app session.
 */
export function composerScopeKeyFor(target: {
  connectionId?: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  kind?: "personal" | "workspace" | null;
  botId?: string | null;
}): string | null {
  const connectionId = target.connectionId?.trim();
  if (!connectionId) return null;
  if (target.kind === "personal") {
    const botId = target.botId?.trim();
    if (botId) return `${connectionId}|bot|${botId}`;
    const cwd = target.cwd?.trim();
    return `${connectionId}|bot|${cwd ? `cwd:${normalizeWorkspaceCwd(cwd)}` : ""}`;
  }
  const cwd = target.cwd?.trim();
  if (!cwd) return null;
  return `${connectionId}|workspace|${normalizeWorkspaceCwd(cwd)}`;
}

interface ComposerScopeStore {
  drafts: Record<string, string>;
  chips: Record<string, CommentBarBridge>;
  images: Record<string, PendingImage[]>;
  models: Record<string, ComposerModelChoice>;
  setDraft: (scopeKey: string, draft: string) => void;
  setChip: (scopeKey: string, bridge: CommentBarBridge) => void;
  clearChip: (scopeKey: string) => void;
  setImages: (scopeKey: string, images: PendingImage[]) => void;
  updateImages: (
    scopeKey: string,
    updater: (previous: PendingImage[]) => PendingImage[],
  ) => void;
  setModel: (scopeKey: string, choice: ComposerModelChoice) => void;
}

export const useComposerScopeStore = create<ComposerScopeStore>()((set, get) => ({
  drafts: {},
  chips: {},
  images: {},
  models: {},
  setDraft: (scopeKey, draft) =>
    set((state) => {
      if ((state.drafts[scopeKey] ?? "") === draft) return state;
      const drafts = { ...state.drafts };
      if (draft) drafts[scopeKey] = draft;
      else delete drafts[scopeKey];
      return { drafts };
    }),
  setChip: (scopeKey, bridge) =>
    set((state) => ({ chips: { ...state.chips, [scopeKey]: bridge } })),
  clearChip: (scopeKey) =>
    set((state) => {
      if (!(scopeKey in state.chips)) return state;
      const { [scopeKey]: _removed, ...chips } = state.chips;
      return { chips };
    }),
  setImages: (scopeKey, images) =>
    set((state) => {
      const next = { ...state.images };
      if (images.length > 0) next[scopeKey] = images;
      else delete next[scopeKey];
      return { images: next };
    }),
  updateImages: (scopeKey, updater) => {
    const previous = get().images[scopeKey] ?? [];
    get().setImages(scopeKey, updater(previous));
  },
  setModel: (scopeKey, choice) =>
    set((state) => ({ models: { ...state.models, [scopeKey]: choice } })),
}));

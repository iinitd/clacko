import { create } from "zustand";

/**
 * Dev-only breadcrumbs for the document intake, shown at the bottom of Settings.
 * The intake runs during launch, before anyone can look at Metro, and the phone
 * is not attached to the development machine, so the trace has to be readable
 * inside the app.
 */
interface IntakeTraceStore {
  lines: string[];
  push: (line: string) => void;
}

const MAX_LINES = 14;

export const useIntakeTraceStore = create<IntakeTraceStore>((set) => ({
  lines: [],
  push: (line) =>
    set((state) => ({
      lines: [...state.lines, line].slice(-MAX_LINES),
    })),
}));

import { create } from "zustand";

export type LeftNav = "folios" | "files" | "doc" | "git";

interface LeftNavStore {
  nav: LeftNav;
  setNav: (nav: LeftNav) => void;
}

// Mobile left-tab navigation shared between the session shell (auto-open,
// external document opens) and the Folio screens.
export const useLeftNavStore = create<LeftNavStore>()((set) => ({
  nav: "folios",
  setNav: (nav) => set({ nav }),
}));

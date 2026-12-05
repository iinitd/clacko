import { useEffect, useState } from "react";
import type { BackendSessionMode } from "../backend";
import { useConnectionStore } from "../stores/connection-store";

/**
 * The working modes a backend offers for a conversation (OpenCode: Build, Plan,
 * custom agents). They are not providers and not models: a mode says how the
 * session works, and every mode runs on the same model catalog.
 */
export function useSessionModes(cwd: string | null): BackendSessionMode[] {
  const client = useConnectionStore((state) => state.client);
  const supports = typeof client?.listSessionModes === "function";
  const [modes, setModes] = useState<BackendSessionMode[]>([]);

  useEffect(() => {
    if (!client || !supports) {
      setModes([]);
      return;
    }
    let alive = true;
    void client
      .listSessionModes!({ cwd: cwd ?? undefined })
      .then((next) => {
        if (alive) setModes(next);
      })
      .catch(() => {
        // A backend that cannot list modes simply shows none.
        if (alive) setModes([]);
      });
    return () => {
      alive = false;
    };
  }, [client, cwd, supports]);

  return modes;
}

import { useEffect, useState } from "react";
import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppState, Appearance, StyleSheet, Platform, View } from "react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { usePreferencesStore, type AppearancePreference } from "../src/stores/preferences-store";
import { useSessionStore } from "../src/stores/session-store";
import { useConnectionStore } from "../src/stores/connection-store";
import { useAgentActivityStore } from "../src/stores/agent-activity-store";
import { useTheme } from "../src/styles/use-appearance";
import { beginBackgroundRun, endBackgroundRun } from "../modules/clacko-background";
import { flushCatalogCache } from "../src/stores/backend-catalog-store";
import { flushDocumentCache } from "../src/stores/document-cache-store";
import { flushFilesPreview } from "../src/stores/files-store";
import { flushPersistedState } from "../src/stores/persist-storage";
import { flushTranscriptCache } from "../src/stores/transcript-cache-store";
import { openLastImportedDocument, sweepDocumentInbox } from "../src/storage/sweep-document-inbox";
import { THEMES } from "../src/styles/theme";
import { resolveThemeName } from "../src/styles/use-appearance";
import { setSelectionTint } from "../modules/clacko-appearance";
import { installDesktopShell } from "../src/platform/desktop-shell";
import { initializeStorageRoots } from "../src/storage/icloud-sync";

/**
 * Inject page-level CSS (web only) that pins the document to the viewport width
 * so nothing can produce a horizontal scrollbar on the page itself. Individual
 * scroll regions (the editor, chat list) opt back into their own vertical
 * scrolling; horizontal overflow is clipped everywhere at the root.
 */
function injectGlobalStyles(background: string) {
  if (Platform.OS !== "web") return;
  if (typeof document === "undefined") return;

  document.getElementById("puff-global-styles")?.remove();
  const id = "clacko-global-styles";
  // Re-injected when the theme changes, so replace the previous rule set.
  document.getElementById(id)?.remove();

  const style = document.createElement("style");
  style.id = id;
  style.textContent = `
    html, body, #root {
      margin: 0;
      width: 100%;
      height: 100%;
      max-width: 100%;
      overflow-x: hidden;
      overflow-y: hidden;
      overscroll-behavior: none;
      /* Match the app's main background so the safe-area / overscroll regions
         don't flash a different (default) colour than the content. */
      background-color: ${background};
    }
    /* Keep every app-owned scroll region scrollable, but stop it from handing
       boundary motion to Safari's viewport (rubber-band / pull-to-refresh). */
    #root * {
      overscroll-behavior: none;
    }
    /* Expo/React-Native-Web mounts the app into a full-height flex root. */
    #root {
      width: 100%;
    }
    /* React-Native-Web <View>s default to flex-shrink:0, so a wide child can
       push the app container past the viewport and produce a page-level
       horizontal scrollbar. Clamp the two wrapper divs RNW/Expo Router mount
       directly under #root so nothing can scroll the page sideways. */
    #root > div {
      max-width: 100%;
      overflow-x: hidden;
    }
    /* iOS Safari auto-zooms the viewport when a focused text field has a
       font-size below 16px, which then makes the page wider than the screen
       and forces the user to pinch back to 100%. Forcing >=16px on focusable
       fields at mobile widths prevents the zoom entirely. (iOS ignores
       maximum-scale / user-scalable, so this is the only robust fix.) Desktop
       keeps its smaller, denser type. */
    @media screen and (max-width: 576px) {
      /* Keep iOS Safari from resolving focused inputs with a keyboard-open page pan.
         The visual viewport may shrink, but the app shell and header stay pinned to
         the layout viewport; the composer handles the keyboard inset itself. */
      html, body {
        position: fixed;
        inset: 0;
      }
      #root {
        position: absolute;
        inset: 0;
      }
      #clacko-document-composer, #clacko-agent-composer {
        transition: padding-bottom 260ms cubic-bezier(0.32, 0.72, 0, 1);
      }
      input, textarea, select, [contenteditable="true"], .tiptap, .ProseMirror {
        font-size: 16px !important;
      }
    }
    @media screen and (max-width: 576px) and (prefers-reduced-motion: reduce) {
      #clacko-document-composer, #clacko-agent-composer {
        transition-duration: 0.01ms;
      }
    }
  `;
  document.head.appendChild(style);
}

/**
 * iOS only gained reliable `overscroll-behavior` support relatively recently.
 * On older mobile Safari versions, cancel a vertical drag only when no nested
 * app scroll container can consume it. This preserves editor/file/chat
 * scrolling while preventing the document viewport from bouncing or refreshing.
 */
function installMobileOverscrollGuard(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  if (typeof navigator === "undefined" || navigator.maxTouchPoints <= 0) return () => {};
  if (
    typeof CSS !== "undefined" &&
    CSS.supports("overscroll-behavior-y", "none")
  ) {
    // Modern Safari/Chrome can keep this path entirely off the main thread.
    // The non-passive JS fallback below is only for older touch browsers.
    return () => {};
  }

  let previousX = 0;
  let previousY = 0;
  let scrollAncestors: Array<{ element: HTMLElement; inverted: boolean }> = [];

  const isVerticallyInverted = (transform: string) => {
    if (transform.includes("scaleY(-1)")) return true;
    const matrix = transform.match(/^matrix\(([^)]+)\)$/);
    if (matrix) return Number(matrix[1]!.split(",")[3]) < 0;
    const matrix3d = transform.match(/^matrix3d\(([^)]+)\)$/);
    if (matrix3d) return Number(matrix3d[1]!.split(",")[5]) < 0;
    return false;
  };

  const findScrollAncestors = (target: EventTarget | null) => {
    const matches: Array<{ element: HTMLElement; inverted: boolean }> = [];
    let element = target instanceof Element ? target : null;
    while (element && element !== document.documentElement) {
      if (element instanceof HTMLElement) {
        const { overflowY, transform } = window.getComputedStyle(element);
        const scrollable =
          /^(auto|scroll|overlay)$/.test(overflowY) &&
          element.scrollHeight > element.clientHeight + 1;
        if (scrollable) {
          matches.push({ element, inverted: isVerticallyInverted(transform) });
        }
      }
      element = element.parentElement;
    }
    return matches;
  };

  const canScrollVertically = (fingerDeltaY: number) => {
    for (const { element, inverted } of scrollAncestors) {
      // React Native Web implements `FlatList inverted` (used by Agent Chat)
      // with scaleY(-1). Keep allowing that list to consume its gesture; CSS
      // overscroll containment prevents it chaining into Safari's viewport.
      if (inverted) {
        const maxScrollTop = element.scrollHeight - element.clientHeight;
        if (fingerDeltaY > 0 && element.scrollTop < maxScrollTop - 1) return true;
        if (fingerDeltaY < 0 && element.scrollTop > 1) return true;
        continue;
      }
      // Finger down reveals content above; finger up reveals content below.
      if (fingerDeltaY > 0 && element.scrollTop > 0) return true;
      if (
        fingerDeltaY < 0 &&
        element.scrollTop + element.clientHeight < element.scrollHeight - 1
      ) {
        return true;
      }
    }
    return false;
  };

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) return;
    previousX = event.touches[0]!.clientX;
    previousY = event.touches[0]!.clientY;
    // Computed-style reads are expensive on iOS. Resolve the scroll chain once
    // per gesture instead of walking and measuring the DOM on every move frame.
    scrollAncestors = findScrollAncestors(event.target);
  };

  const onTouchMove = (event: TouchEvent) => {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const deltaX = touch.clientX - previousX;
    const deltaY = touch.clientY - previousY;
    previousX = touch.clientX;
    previousY = touch.clientY;

    // Preserve horizontal gestures such as opening the files drawer.
    if (Math.abs(deltaX) > Math.abs(deltaY)) return;
    if (!canScrollVertically(deltaY) && event.cancelable) event.preventDefault();
  };

  const onTouchEnd = () => {
    scrollAncestors = [];
  };

  document.addEventListener("touchstart", onTouchStart, { passive: true });
  document.addEventListener("touchmove", onTouchMove, { passive: false });
  document.addEventListener("touchend", onTouchEnd, { passive: true });
  document.addEventListener("touchcancel", onTouchEnd, { passive: true });
  return () => {
    document.removeEventListener("touchstart", onTouchStart);
    document.removeEventListener("touchmove", onTouchMove);
    document.removeEventListener("touchend", onTouchEnd);
    document.removeEventListener("touchcancel", onTouchEnd);
  };
}

/**
 * RootLayout resolves whether the workspace lives in the local Documents
 * folder or in the iCloud container before any screen or store touches files.
 */
export default function RootLayout() {
  const [storageReady, setStorageReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void initializeStorageRoots()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setStorageReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  if (!storageReady) {
    return <View style={styles.container} />;
  }
  return <RootLayoutContent />;
}

function RootLayoutContent() {
  const theme = useTheme();
  // A run streams from inside this process, and iOS suspends a backgrounded
  // app within seconds. Hold the screen awake while any session is working, and
  // keep a background task open so a turn that is nearly done gets its ~30
  // second tail instead of being cut the moment the app leaves the foreground.
  // Neither keeps a multi-minute run alive; that has to live on a server.
  const activeStreaming = useSessionStore((state) => state.isStreaming);
  const runningSessions = useAgentActivityStore((state) => state.running);
  const anyTurnRunning = activeStreaming || Object.keys(runningSessions).length > 0;
  useEffect(() => {
    if (Platform.OS === "web" || !anyTurnRunning) return;
    void activateKeepAwakeAsync("clacko-agent-run");
    beginBackgroundRun();
    // Re-request at the moment the app actually leaves: iOS spends the window
    // from the transition, and a fresh task is the cleanest way to guarantee
    // the full grace period rather than whatever remained of an older one.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") beginBackgroundRun();
    });
    return () => {
      subscription.remove();
      void deactivateKeepAwake("clacko-agent-run");
      endBackgroundRun();
    };
  }, [anyTurnRunning]);
  // iOS hands documents opened from other apps to `Documents/Inbox`. Move them
  // into the workspace before the file tree loads, so the document the user
  // just tapped is already there.
  useEffect(() => {
    if (Platform.OS === "web") return;
    void sweepDocumentInbox();
    void openLastImportedDocument();
  }, []);

  // Paseo daemons close a socket after 45s without client frames. A short
  // background window keeps the 10s pings running through quick app switches;
  // longer suspends still reconnect on return, where Paseo checks liveness now
  // instead of waiting for the next heartbeat.
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const hasLivePaseo = () =>
      useConnectionStore.getState().connections.some(
        (connection) =>
          connection.client.kind === "paseo" &&
          connection.connectionState.status === "connected",
      );
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        if (hasLivePaseo()) beginBackgroundRun("paseo-keepalive");
        return;
      }
      if (state !== "active") return;
      endBackgroundRun("paseo-keepalive");
      for (const connection of useConnectionStore.getState().connections) {
        connection.client.onAppForeground?.();
      }
    });
    return () => {
      subscription.remove();
      endBackgroundRun("paseo-keepalive");
    };
  }, []);

  useEffect(() => {
    injectGlobalStyles(String(theme.colors.background));
    return installMobileOverscrollGuard();
  }, [theme]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    installDesktopShell();
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;
    setSelectionTint(theme.palette.selectionTint);
  }, [theme]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    // Text selection, carets and controls are drawn by UIKit and follow the
    // window tint, not any React style. Re-applied by the theme effect below.
    const applyAppearance = (preference: AppearancePreference) => {
      try {
        // UIKit controls follow the base appearance, so a theme that builds on
        // light or dark forces that; "system" leaves UIKit alone.
        const name = resolveThemeName(preference, Appearance.getColorScheme());
        Appearance.setColorScheme(preference === "system" ? "unspecified" : THEMES[name].mode);
      } catch {
        // Older runtimes may not expose the override.
      }
    };
    applyAppearance(usePreferencesStore.getState().appearance);
    const unsubscribeAppearance = usePreferencesStore.subscribe((state, previous) => {
      if (state.appearance !== previous.appearance) applyAppearance(state.appearance);
    });
    return unsubscribeAppearance;
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = AppState.addEventListener("change", (state) => {
      // Opening a document from another app foregrounds Clacko, so this is also
      // when staged files land in the workspace.
      if (state === "active") {
        void sweepDocumentInbox();
        void openLastImportedDocument();
        // iOS suspends the event stream while the app is in the background, so
        // a turn can finish there with part of its text never received. Once
        // back in front, reconcile a settled session from authoritative
        // history; running turns keep receiving live updates (or reconcile
        // through the transport's reconnect path).
        const session = useSessionStore.getState();
        const client = useConnectionStore.getState().client;
        const agentId = session.agentId;
        if (agentId && client) {
          void client
            .fetchAgent(agentId)
            .then((fetched) => {
              if (!fetched || fetched.agent.status === "running") return;
              const current = useSessionStore.getState();
              if (current.agentId !== agentId) return;
              return current.catchUpAgent();
            })
            .catch(() => {
              // A foreground refresh is best-effort; reconnect still rebases.
            });
        }
      }
      // Config writes are debounced; persist the last edit before iOS can
      // suspend the app.
      if (state !== "active") {
        void flushPersistedState();
        void flushCatalogCache();
        void flushTranscriptCache();
        void flushFilesPreview();
        void flushDocumentCache();
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={styles.container}>
        <StatusBar style={theme.mode === "dark" ? "light" : "dark"} />
        <Slot />
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    maxWidth: "100%",
    overflow: "hidden",
  },
});

# Clacko for macOS

The Mac app is the same app: the Expo web build, loaded by an Electron shell.
No UI is duplicated and no platform branches leak into shared code — the shell
publishes `window.clacko`, and `src/platform/desktop-*.ts` picks it up only when
it exists.

```
Expo app (iOS / Android / web / desktop)
                 │
        `expo export -p web`
                 │
   clacko://app  (custom protocol, dist/)
                 │
        Electron 38 · Chromium renderer · sandboxed preload
                 │
   Node main process: files, dialogs, menu, packaging
```

## Develop

```sh
npm install                 # repository root
npm install --prefix desktop
npm run web                 # terminal 1: Metro on :8081
npm run desktop:dev         # terminal 2: Electron pointed at :8081
```

`npm run desktop` exports the bundle and opens the production path
(`clacko://app/`), which is what a release run looks like.

## Build a disk image

```sh
npm run desktop:dist        # export + electron-builder → desktop/release
```

The dmg is a universal binary. `desktop/electron-builder.yml` sets
`identity: null` because this machine has no Developer ID Application
certificate; the app runs locally but Gatekeeper blocks it elsewhere. To ship:
create the certificate, drop `identity`, and add notarization credentials
(`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`).

## What the shell owns

| Concern | Where |
| --- | --- |
| Window, protocol, IPC, smoke test | `desktop/main.js` |
| `clacko://app` static server with SPA fallback | `desktop/lib/protocol.js` |
| `expo-file-system/legacy` over Node, rooted at the app container | `desktop/lib/fs.js` |
| Menu bar (Settings ⌘,, Open Folder ⌘O, View, Window) | `desktop/lib/menu.js` |
| Renderer bridge | `desktop/preload.js` |
| Renderer-side wiring (menu → routes, folder → workspace) | `src/platform/desktop-shell.ts` |
| `expo-file-system` replacement | `src/platform/desktop-file-system.ts` |

Files live under `~/Library/Application Support/Clacko`:

- `Documents/` — the local workspace (what iOS shows as *On My iPhone*)
- `app_Clacko/` — config, session cache
- `Library/Caches/` — derived data

The file bridge refuses paths outside the app container and folders the user
opened through a native dialog, so a compromised renderer cannot read the disk.

## Smoke test

```sh
CLACKO_SMOKE=1 CLACKO_SMOKE_OUT=/tmp/clacko.png npm --prefix desktop start
```

Loads the packaged bundle, prints renderer errors, writes a screenshot, exits.

## Not ported yet

- Long-image export (`ClackoCapture`) and the share sheet
- EPUB / PDF viewers (they use `react-native-webview`, which has no web target)
- Document intake from Finder, image picking, haptics

# Local iOS build → TestFlight

The release build runs on this Mac; it does not use GitHub Actions or an EAS cloud build.

## Requirements

- Xcode 26.3+ with the iOS SDK.
- Dependencies installed (`npm ci`) and EAS credentials configured for `lol.milio.puff`:
  - local EAS login (`npx eas-cli@latest login`, currently stored on this machine);
  - distribution certificate + App Store provisioning profile (team `CH854588A4`);
  - App Store Connect API credentials for non-interactive submission.
- App Store Connect app ID in `eas.json`: `6833494534`.

## Run

From the repository root:

```bash
scripts/testflight.sh                # build locally, then submit to TestFlight
scripts/testflight.sh --build-only   # build only -> build/Clacko.ipa
scripts/testflight.sh --submit-only  # submit an existing build/Clacko.ipa
scripts/testflight.sh --message "Release 1.1.7"
```

The script runs:

```bash
npx eas-cli@latest build --local --platform ios --profile production --non-interactive --output build/Clacko.ipa
npx eas-cli@latest submit --platform ios --path build/Clacko.ipa --profile production --non-interactive
```

`--local` uses this Mac's toolchain and the configured signing credentials; `autoIncrement` in `eas.json` manages the remotely tracked build number.

## Version

Bump `expo.version` in `app.json` before building a new marketing version; the build number comes from EAS (`appVersionSource: "remote"`, `autoIncrement: true`).

## Notes

- The IPA stays at `build/Clacko.ipa` so a failed upload can be retried with `--submit-only` without rebuilding.
- Build logs can be captured with `scripts/testflight.sh 2>&1 | tee build/testflight.log`.
- TestFlight builds expire after 90 days.

#!/usr/bin/env bash
# Build Clacko locally and submit the IPA to TestFlight.
#
# Usage:
#   scripts/testflight.sh                 # build locally, then submit
#   scripts/testflight.sh --build-only    # build only -> build/Clacko.ipa
#   scripts/testflight.sh --submit-only   # submit existing build/Clacko.ipa
#   scripts/testflight.sh --message "..." # EAS build message
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BUILD=1
SUBMIT=1
MESSAGE="Local TestFlight build $(date +%Y-%m-%d\ %H:%M)"
IPA="build/Clacko.ipa"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --build-only) SUBMIT=0; shift ;;
    --submit-only) BUILD=0; shift ;;
    --message) MESSAGE="${2:?--message needs a value}"; shift 2 ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

EAS="npx eas-cli@latest"
mkdir -p build

if [ "$BUILD" -eq 1 ]; then
  if ! command -v xcodebuild >/dev/null 2>&1; then
    echo "Xcode is required for a local iOS build." >&2
    exit 1
  fi
  echo "==> Xcode: $(xcodebuild -version | tr '\n' ' ')"
  if [ ! -d node_modules ]; then
    echo "==> Installing dependencies"
    npm ci --include=dev --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
  fi
  echo "==> Building production IPA locally (this takes a while)"
  $EAS build \
    --local \
    --platform ios \
    --profile production \
    --non-interactive \
    --message "$MESSAGE" \
    --output "$IPA"
  echo "==> IPA: $IPA"
fi

if [ "$SUBMIT" -eq 1 ]; then
  [ -f "$IPA" ] || { echo "IPA not found: $IPA" >&2; exit 1; }
  echo "==> Submitting to TestFlight"
  $EAS submit \
    --platform ios \
    --path "$IPA" \
    --profile production \
    --non-interactive
fi

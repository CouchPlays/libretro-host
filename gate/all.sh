#!/usr/bin/env bash
# The per-core gate in every environment: Node, Chromium, Chromium with 4x CPU throttling (the
# phone stand-in), Firefox, and Chromium under the app's production CSP/COOP/COEP headers.
# A release check for any core or core-version change (core/libretro/README.md).
#   core/libretro/gate/all.sh                          # mgba on its test cart
#   core/libretro/gate/all.sh "mgba:gbgate mgba:@roms/dist/homebrew-gb/tobu.gb"
# A pair is core:cart (a cart named in gate/cores.mjs) or core:@path (any ROM, path relative to
# the repo root). Results: core/libretro/results/<core>-<cart>-<env>.json; summary via summary.mjs.
# Exit status: the number of failed runs (0 = all passed).
set -uo pipefail
cd "$(dirname "$0")/../../.."
pairs=${1:-"mgba:gbgate"}
fail=0
run() { # label, command...
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then echo "$label ok"; else echo "$label FAILED"; fail=$((fail + 1)); fi
}
for p in $pairs; do
  c=${p%%:*}; k=${p#*:}
  if [ "${k#@}" != "$k" ]; then sel=(--rom "${k#@}"); else sel=(--cart "$k"); fi
  run "$p node" node core/libretro/gate/gate.mjs --core "$c" "${sel[@]}"
  run "$p chromium" node core/libretro/gate/browser.mjs --core "$c" "${sel[@]}" --browser chromium
  run "$p chromium x4" node core/libretro/gate/browser.mjs --core "$c" "${sel[@]}" --browser chromium --throttle 4
  run "$p firefox" timeout 1200 node core/libretro/gate/browser.mjs --core "$c" "${sel[@]}" --browser firefox
  run "$p chromium csp" node core/libretro/gate/browser.mjs --core "$c" "${sel[@]}" --browser chromium --csp
done
exit $fail

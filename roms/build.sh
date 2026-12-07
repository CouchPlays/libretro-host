#!/usr/bin/env bash
# Builds the gate's GB test ROMs with rgbds in the builder image (mm-backend-lrbuild:dev).
#   roms/gbgate.gb   our own cart (CC0), from gbgate.asm
#   roms/gbrtc.gb    our own MBC3+RTC cart (CC0), from gbrtc.asm
#   roms/dmg-acid2.gb  Matt Currie's dmg-acid2 (MIT), the v1.0 release binary (its 2020 source
#                      needs rgbds < 0.5; the binary is MIT like the source), checked by sha1
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cache="$here/../.cache/src"
mkdir -p "$cache"
[ -f "$here/dmg-acid2.gb" ] || curl -fsSL -o "$here/dmg-acid2.gb" https://github.com/mattcurrie/dmg-acid2/releases/download/v1.0/dmg-acid2.gb
docker run --rm --name mm-backend-lrbuild-roms -u "$(id -u):$(id -g)" -v "$here":/roms \
  mm-backend-lrbuild:dev bash -euc '
    cd /roms && rgbasm -o /tmp/gbgate.o gbgate.asm && rgblink -o gbgate.gb /tmp/gbgate.o && rgbfix -v -p 0xFF -t GBGATE gbgate.gb
    rgbasm -o /tmp/gbrtc.o gbrtc.asm && rgblink -o gbrtc.gb /tmp/gbrtc.o && rgbfix -v -p 0xFF -t GBRTC -m 0x10 -r 0x02 gbrtc.gb
  '
sha1sum "$here"/*.gb

#!/bin/sh
# Builds our own GBA test carts (CC0) for the gate's save-type coverage, in the GBA homebrew
# toolchain image (roms/homebrew-gba/Dockerfile, mm-backend-gbahb:dev; devkitARM r68), offline:
#   roms/gbagate-sram.gba   (SRAM_V113)      roms/gbagate-flash.gba (FLASH1M_V103, 128 KiB)
#   roms/gbagate-eeprom.gba (EEPROM_V124, 8 KiB)   roms/gbagate-auto.gba (no ID: SRAM autodetect)
#   roms/gbagate-fifo.gba   (no save; gbafifo.c: direct-sound FIFO resets, lr5)
#   roms/gbagate-rtc.gba    (no save; gbartc.c: the GPIO RTC read every frame, game code ZRTC, lr5)
# from roms/gbagate/ (gbagate.c, crt0.s, gbagate.ld, Makefile), then prints the sha1s (also in
# LICENSES.md). The build is reproducible: same sources, same bytes.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# Docker reads DOCKER_CONFIG from your environment if you set it (a registry login elsewhere); nothing here sets it.
img=mm-backend-gbahb:dev
docker build -q -t "$img" "$here/../../../roms/homebrew-gba" >/dev/null
docker run --rm --network none --name "mm-backend-gbahb-gbagate-$$" -u "$(id -u):$(id -g)" \
  -v "$here":/roms -w /roms/gbagate "$img" make -B
sha1sum "$here"/gbagate-*.gba

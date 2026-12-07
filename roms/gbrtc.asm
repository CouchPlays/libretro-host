; gbrtc.gb: MBC3 real-time clock test cart for the libretro gate. CC0 / public domain.
; Cart type $10 (MBC3+TIMER+RAM+BATTERY). Every loop: latch the RTC (write 0 then 1 to $6000), read seconds,
; minutes, hours and day-low (RTC registers $08-$0B through $A000) into WRAM $C000-$C003, the d-pad into $C004,
; and scroll the background by the seconds (SCX), so the picture and the state follow the clock.
SECTION "hdr", ROM0[$100]
  nop
  jp start
  ds $150 - @, 0

SECTION "main", ROM0[$150]
start:
  di
  ld sp, $FFFE
.wv:
  ldh a, [$FF44]
  cp 144
  jr c, .wv
  xor a
  ldh [$FF40], a          ; LCD off to fill VRAM
  ld hl, $8000
  ld bc, $2000
.clr:
  xor a
  ld [hl+], a
  dec bc
  ld a, b
  or c
  jr nz, .clr
  ld hl, $8010          ; tile 1: solid colour 3
  ld b, 16
.t:
  ld a, $FF
  ld [hl+], a
  dec b
  jr nz, .t
  ld hl, $9800          ; ten tile-1 cells on the first map row
  ld b, 10
.m:
  ld a, 1
  ld [hl+], a
  dec b
  jr nz, .m
  ld a, $E4
  ldh [$FF47], a
  ld a, $91
  ldh [$FF40], a          ; LCD on
  ld a, $0A
  ld [$0000], a         ; enable cart RAM / RTC registers
.loop:
  xor a
  ld [$6000], a
  inc a
  ld [$6000], a         ; latch
  ld a, $08
  ld [$4000], a
  ld a, [$A000]
  ld [$C000], a         ; seconds
  ld a, $09
  ld [$4000], a
  ld a, [$A000]
  ld [$C001], a         ; minutes
  ld a, $0A
  ld [$4000], a
  ld a, [$A000]
  ld [$C002], a         ; hours
  ld a, $0B
  ld [$4000], a
  ld a, [$A000]
  ld [$C003], a         ; day (low 8 bits)
  ld a, $20
  ldh [$FF00], a
  ldh a, [$FF00]
  ldh a, [$FF00]
  ld [$C004], a         ; d-pad
  ld a, [$C000]
  ldh [$FF43], a          ; SCX = seconds
  jr .loop

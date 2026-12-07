; gbgate.gb: Couch Plays' own Game Boy test cart for the libretro gate. CC0 / public domain,
; written by the team (backend), 2026-11-22. Not a game.
;
; Every frame (in vblank) it:
;   - reads the joypad, keeps a 16-bit LCG that mixes in the pad and the frame count;
;   - draws one tile at a cursor the D-pad moves, shade taken from the LCG (so the picture is a
;     record of the whole input history);
;   - scrolls the background with A/B;
;   - plays a square-wave blip on channel 1 on each new press, pitch from the LCG (audio path).
; The LCG starts from an XOR of 256 bytes of uninitialised WRAM, so it also catches cores whose
; power-on RAM differs between instances (wall clock or unseeded RNG).
; Build: rgbasm -o gbgate.o gbgate.asm && rgblink -o gbgate.gb gbgate.o && rgbfix -v -p 0xFF gbgate.gb

DEF rP1    EQU $FF00
DEF rNR10  EQU $FF10
DEF rNR11  EQU $FF11
DEF rNR12  EQU $FF12
DEF rNR13  EQU $FF13
DEF rNR14  EQU $FF14
DEF rNR50  EQU $FF24
DEF rNR51  EQU $FF25
DEF rNR52  EQU $FF26
DEF rLCDC  EQU $FF40
DEF rSCX   EQU $FF43
DEF rLY    EQU $FF44
DEF rBGP   EQU $FF47

DEF wSeed   EQU $C000 ; 2 bytes
DEF wX      EQU $C002
DEF wY      EQU $C003
DEF wPad    EQU $C004
DEF wPrev   EQU $C005
DEF wScroll EQU $C006
DEF wFrame  EQU $C007 ; 2 bytes

SECTION "Header", ROM0[$100]
    nop
    jp Start
    ds $150 - @, 0

SECTION "Main", ROM0[$150]
Start:
    di
    ld sp, $FFFE
    ; seed from uninitialised WRAM
    ld hl, $C100
    ld b, 0
    xor a
.seed:
    xor [hl]
    inc hl
    dec b
    jr nz, .seed
    ld [wSeed], a
    ld [wSeed+1], a
.waitvb:
    ldh a, [rLY]
    cp 144
    jr c, .waitvb
    xor a
    ldh [rLCDC], a
    ; tiles 0..3 = four solid shades
    ld hl, $8000
    ld b, 16
    xor a
.t0: ld [hl+], a
    dec b
    jr nz, .t0
    ld b, 8
.t1: ld a, $FF
    ld [hl+], a
    xor a
    ld [hl+], a
    dec b
    jr nz, .t1
    ld b, 8
.t2: xor a
    ld [hl+], a
    ld a, $FF
    ld [hl+], a
    dec b
    jr nz, .t2
    ld b, 16
    ld a, $FF
.t3: ld [hl+], a
    dec b
    jr nz, .t3
    ; clear the 32x32 map
    ld hl, $9800
    ld bc, 1024
.clr:
    xor a
    ld [hl+], a
    dec bc
    ld a, b
    or c
    jr nz, .clr
    ; state
    ld a, 10
    ld [wX], a
    ld a, 9
    ld [wY], a
    xor a
    ld [wPad], a
    ld [wPrev], a
    ld [wScroll], a
    ld [wFrame], a
    ld [wFrame+1], a
    ld a, %11100100
    ldh [rBGP], a
    ld a, $80
    ldh [rNR52], a
    ld a, $77
    ldh [rNR50], a
    ld a, $11
    ldh [rNR51], a
    ld a, $91
    ldh [rLCDC], a

MainLoop:
.w1: ldh a, [rLY]
    cp 144
    jr z, .w1
.w2: ldh a, [rLY]
    cp 144
    jr nz, .w2
    call Draw
    ld a, [wScroll]
    ldh [rSCX], a
    call ReadPad
    ld [wPad], a
    call Step
    jr MainLoop

; map[$9800 + y*32 + x] = seed_hi & 3
Draw:
    ld a, [wY]
    ld l, a
    ld h, 0
    add hl, hl
    add hl, hl
    add hl, hl
    add hl, hl
    add hl, hl
    ld a, [wX]
    ld e, a
    ld d, $98
    add hl, de
    ld a, [wSeed+1]
    and 3
    ld [hl], a
    ret

; returns a = Down Up Left Right Start Select B A (1 = pressed)
ReadPad:
    ld a, $20
    ldh [rP1], a
    ldh a, [rP1]
    ldh a, [rP1]
    cpl
    and $0F
    swap a
    ld b, a
    ld a, $10
    ldh [rP1], a
    ldh a, [rP1]
    ldh a, [rP1]
    ldh a, [rP1]
    ldh a, [rP1]
    ldh a, [rP1]
    ldh a, [rP1]
    cpl
    and $0F
    or b
    ld b, a
    ld a, $30
    ldh [rP1], a
    ld a, b
    ret

Step:
    ; frame++
    ld hl, wFrame
    inc [hl]
    jr nz, .nf
    inc hl
    inc [hl]
.nf:
    ; seed = seed * 5 + 0x3B + pad + frame_lo (16-bit)
    ld a, [wSeed]
    ld l, a
    ld a, [wSeed+1]
    ld h, a
    ld d, h
    ld e, l
    add hl, hl
    add hl, hl
    add hl, de
    ld a, [wPad]
    add a, $3B
    ld e, a
    ld d, 0
    add hl, de
    ld a, [wFrame]
    ld e, a
    add hl, de
    ld a, l
    ld [wSeed], a
    ld a, h
    ld [wSeed+1], a
    ; D-pad moves the cursor (wrap 20x18)
    ld a, [wPad]
    bit 4, a
    call nz, Right
    ld a, [wPad]
    bit 5, a
    call nz, Left
    ld a, [wPad]
    bit 6, a
    call nz, Up
    ld a, [wPad]
    bit 7, a
    call nz, Down
    ; A / B scroll
    ld a, [wPad]
    bit 0, a
    jr z, .na
    ld hl, wScroll
    inc [hl]
.na:
    ld a, [wPad]
    bit 1, a
    jr z, .nb
    ld hl, wScroll
    dec [hl]
.nb:
    ; new presses -> blip
    ld a, [wPrev]
    cpl
    ld b, a
    ld a, [wPad]
    ld [wPrev], a
    and b
    ret z
    xor a
    ldh [rNR10], a
    ld a, $80
    ldh [rNR11], a
    ld a, $F3
    ldh [rNR12], a
    ld a, [wSeed]
    ldh [rNR13], a
    ld a, [wSeed+1]
    and 7
    or $80 ; trigger, no length
    ldh [rNR14], a
    ret

Right:
    ld a, [wX]
    inc a
    cp 20
    jr c, .ok
    xor a
.ok: ld [wX], a
    ret
Left:
    ld a, [wX]
    dec a
    cp 20
    jr c, .ok
    ld a, 19
.ok: ld [wX], a
    ret
Up:
    ld a, [wY]
    dec a
    cp 18
    jr c, .ok
    ld a, 17
.ok: ld [wY], a
    ret
Down:
    ld a, [wY]
    inc a
    cp 18
    jr c, .ok
    xor a
.ok: ld [wY], a
    ret

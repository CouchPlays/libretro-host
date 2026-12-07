@ crt0.s: start-up code for gbagate (Couch Plays' own GBA test cart). CC0 / public domain.
@ Cart header (gbafix fills in the logo, title, code and checksum), then: set up the IRQ and
@ system stacks, copy .iwram/.data from ROM to IWRAM, clear .bss, call main (Thumb).
    .section .crt0, "ax"
    .arm
    .global _start
_start:
    b       start_vector
    .fill   156, 1, 0               @ Nintendo logo, written by gbafix
    .fill   12, 1, 0                @ title
    .ascii  "GGAT"                  @ game code
    .ascii  "00"                    @ maker code
    .byte   0x96                    @ fixed value
    .byte   0, 0                    @ unit code, device type
    .fill   7, 1, 0                 @ reserved
    .byte   0                       @ version
    .byte   0                       @ complement check (gbafix)
    .byte   0, 0                    @ reserved
start_vector:
    mov     r0, #0x12               @ IRQ mode
    msr     cpsr_c, r0
    ldr     sp, =0x03007FA0
    mov     r0, #0x1F               @ System mode
    msr     cpsr_c, r0
    ldr     sp, =0x03007F00
    ldr     r0, =__iwram_lma        @ copy .iwram + .data (one block in IWRAM)
    ldr     r1, =__iwram_start
    ldr     r2, =__data_end
1:  cmp     r1, r2
    ldrlo   r3, [r0], #4
    strlo   r3, [r1], #4
    blo     1b
    ldr     r1, =__bss_start        @ clear .bss
    ldr     r2, =__bss_end
    mov     r3, #0
2:  cmp     r1, r2
    strlo   r3, [r1], #4
    blo     2b
    ldr     r0, =main
    mov     lr, pc
    bx      r0
3:  b       3b
    .pool

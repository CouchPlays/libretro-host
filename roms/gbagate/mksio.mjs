// gbagate-sio.gba: our CC0 link-port test cart (1.22.4). No toolchain: hand-assembled
// ARM, written by this script. Each loop starts a normal-mode SIO transfer (internal clock, no partner) and polls it,
// mixing the poll count and KEYINPUT into EWRAM (and a pixel on screen), with the wave channel playing, so a machine that finishes a transfer a few cycles off ends in
// another state. Regenerate: node core/libretro/roms/gbagate/mksio.mjs core/libretro/roms/gbagate-sio.gba
// Hand-assembled ARM test cart: polls a normal-mode SIO transfer every loop, mixes the poll count
// and KEYINPUT into EWRAM. Live, SIOCNT bit7 clears ~64 cycles after start; a loaded machine
// restores sio.siocnt from the stale io[] shadow.
import fs from 'node:fs';
const code = [];
const at = () => 0xC0 + code.length * 4;
const B = (cond, target, from) => ((cond << 28) | (0b1010 << 24) | (((target - (from + 8)) >> 2) & 0xFFFFFF)) >>> 0;
code.push(0xE3A00301); // mov r0,#0x04000000
code.push(0xE3A01402); // mov r1,#0x02000000
code.push(0xE3A02000); // mov r2,#0
code.push(0xE2804C01); // add r4,r0,#0x100
code.push(0xE3A03000); // mov r3,#0
code.push(0xE1C433B4); // strh r3,[r4,#0x34]  RCNT=0
code.push(0xE3A03B01); // mov r3,#0x400
code.push(0xE3833003); // orr r3,r3,#3
code.push(0xE1C030B0); // strh r3,[r0]  DISPCNT = mode 3, BG2 on (so the gate sees colours)
code.push(0xE3A08406); // mov r8,#0x06000000  VRAM
// the wave channel, playing all the time (1.22.4 item 8: its RAM rotates as it plays, and a load used to rotate it again)
code.push(0xE3A03080); // mov r3,#0x80
code.push(0xE1C038B4); // strh r3,[r0,#0x84]  SOUNDCNT_X: sound on
code.push(0xE3A03040); // mov r3,#0x40
code.push(0xE1C037B0); // strh r3,[r0,#0x70]  SOUND3CNT_L: bank 1 selected (CPU writes go to bank 0)
code.push(0xE3A030A5); // mov r3,#0xA5
code.push(0xE1833403); // orr r3,r3,r3,lsl #8
code.push(0xE1833803); // orr r3,r3,r3,lsl #16
code.push(0xE5803090); // str r3,[r0,#0x90]  wave RAM
code.push(0xE2833011); // add r3,r3,#0x11
code.push(0xE5803094); // str r3,[r0,#0x94]
code.push(0xE2833011); // add r3,r3,#0x11
code.push(0xE5803098); // str r3,[r0,#0x98]
code.push(0xE2833011); // add r3,r3,#0x11
code.push(0xE580309C); // str r3,[r0,#0x9C]
code.push(0xE3A03080); // mov r3,#0x80
code.push(0xE1C037B0); // strh r3,[r0,#0x70]  SOUND3CNT_L: on, play bank 0
code.push(0xE3A03A02); // mov r3,#0x2000
code.push(0xE1C037B2); // strh r3,[r0,#0x72]  SOUND3CNT_H: volume 100 %
code.push(0xE3A03C44); // mov r3,#0x4400
code.push(0xE3833077); // orr r3,r3,#0x77
code.push(0xE1C038B0); // strh r3,[r0,#0x80]  SOUNDCNT_L: channel 3 left+right, full volume
code.push(0xE3A03C87); // mov r3,#0x8700
code.push(0xE1C037B4); // strh r3,[r0,#0x74]  SOUND3CNT_X: rate 0x700, start
const L0 = at();
code.push(0xE3A03081); // mov r3,#0x81
code.push(0xE1C432B8); // strh r3,[r4,#0x28]  SIOCNT = start|internal clock
code.push(0xE3A05000); // mov r5,#0
const L1 = at();
code.push(0xE1D462B8); // ldrh r6,[r4,#0x28]
code.push(0xE3160080); // tst r6,#0x80
const beqPos = code.length; code.push(0);
code.push(0xE2855001); // add r5,r5,#1
code.push(0xE3550A01); // cmp r5,#0x1000
code.push(B(0xB, L1, at())); // blt L1
const L2 = at(); code[beqPos] = B(0x0, L2, 0xC0 + beqPos * 4);
code.push(0xE1D473B0); // ldrh r7,[r4,#0x30] KEYINPUT
code.push(0xE0822005); // add r2,r2,r5
code.push(0xE0222007); // eor r2,r2,r7
code.push(0xE1A02FE2); // ror r2,#31
code.push(0xE5812000); // str r2,[r1]
code.push(0xE5815004); // str r5,[r1,#4]
code.push(0xE20590FE); // and r9,r5,#0xFE
code.push(0xE18820B9); // strh r2,[r8,r9]  a pixel of the top row
code.push(B(0xE, L0, at())); // b L0
const rom = Buffer.alloc(0x400);
rom.writeUInt32LE(B(0xE, 0xC0, 0), 0);
rom.write('SIOTEST', 0xA0, 'latin1'); rom.write('ZSIO', 0xAC, 'latin1'); rom.write('00', 0xB0, 'latin1');
rom[0xB2] = 0x96;
let c = 0; for (let i = 0xA0; i <= 0xBC; i++) c = (c - rom[i]) & 0xff; rom[0xBD] = (c - 0x19) & 0xff;
code.forEach((w, i) => rom.writeUInt32LE(w, 0xC0 + i * 4));
fs.writeFileSync(process.argv[2] || 'siotest.gba', rom);
console.log('ok', code.length, 'insns');

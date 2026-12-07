# Builds the four gbagate variants (Couch Plays' own GBA test cart, CC0) with devkitARM's
# arm-none-eabi-gcc and gbafix. No libraries: our own crt0.s and linker script, libgcc only.
#   make            -> ../gbagate-sram.gba ../gbagate-flash.gba ../gbagate-eeprom.gba ../gbagate-auto.gba
#                      ../gbagate-fifo.gba (gbafifo.c: direct-sound FIFO resets, cores/mgba-gba.c item 9; no save)
#                      ../gbagate-rtc.gba  (gbartc.c: GPIO RTC, game code ZRTC, cores/mgba-gba.c item 10; no save)
CC      := arm-none-eabi-gcc
OBJCOPY := arm-none-eabi-objcopy
CFLAGS  := -mcpu=arm7tdmi -mthumb -mthumb-interwork -O2 -std=gnu17 -Wall -Wextra -ffreestanding \
           -fno-builtin -fno-common -ffunction-sections -fdata-sections
LDFLAGS := -nostdlib -nostartfiles -T gbagate.ld -Wl,--gc-sections -Wl,--build-id=none
VARIANTS := sram flash eeprom auto
OUT := $(foreach v,$(VARIANTS),../gbagate-$(v).gba)

all: $(OUT) ../gbagate-fifo.gba ../gbagate-rtc.gba

../gbagate-rtc.gba: gbartc.c crt0.s gbagate.ld Makefile
	$(CC) $(CFLAGS) $(LDFLAGS) -o /tmp/gbagate-rtc.elf crt0.s gbartc.c -lgcc
	$(OBJCOPY) -O binary /tmp/gbagate-rtc.elf $@
	gbafix $@ -tGBAGATE-RTC -cZRTC -m00

../gbagate-fifo.gba: gbafifo.c crt0.s gbagate.ld Makefile
	$(CC) $(CFLAGS) $(LDFLAGS) -o /tmp/gbagate-fifo.elf crt0.s gbafifo.c -lgcc
	$(OBJCOPY) -O binary /tmp/gbagate-fifo.elf $@
	gbafix $@ -tGBAGATE-FIFO -cGGAI -m00

../gbagate-%.gba: gbagate.c crt0.s gbagate.ld Makefile
	$(CC) $(CFLAGS) -DSAVE_$(shell echo $* | tr a-z A-Z) $(LDFLAGS) -o /tmp/gbagate-$*.elf crt0.s gbagate.c -lgcc
	$(OBJCOPY) -O binary /tmp/gbagate-$*.elf $@
	gbafix $@ -tGBAGATE-$(shell echo $* | tr a-z A-Z | cut -c1-4) -cGGA$(shell echo $* | cut -c1 | tr a-z A-Z) -m00

.PHONY: all

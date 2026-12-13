# Makefile for UIAPduinoScratch CH32V003 VM + M3 Drivers (ch32v003fun)
TARGET := uaps_vm
ADDITIONAL_C_FILES += vm.c hal_ch32v003.c flash_proto.c
TARGET_MCU ?= CH32V003
CH32FUN ?= ./ch32v003fun/ch32v003fun

CFLAGS += -Os -ffunction-sections -fdata-sections -Wall -Wextra -Werror
LDFLAGS += -Wl,--gc-sections -T ch32v003_uaps.ld

include $(CH32FUN)/ch32v003fun.mk

flash_uiapduino: $(TARGET).bin
	minichlink -w $(TARGET).bin 0x08000800

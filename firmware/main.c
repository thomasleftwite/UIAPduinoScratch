/* main.c - CH32V003 (UIAPduino) Full VM + Drivers + Live Flash Receiver (M3) */
#include "ch32v003fun.h"
#include "vm.h"
#include "vm_hal.h"
#include "flash_proto.h"

static uaps_vm_t g_vm;

int main(void) {
    hal_init();
    proto_init();

    if (vm_run_selftest() != 0) {
        while (1) {
            hal_digital_toggle(2);
            Delay_Ms(80);
        }
    }

    const uint8_t *user_flash = (const uint8_t *)UAPS_USER_FLASH_BASE;
    uint8_t vm_active = (vm_init(&g_vm, user_flash, UAPS_USER_FLASH_SIZE) == 0) ? 1u : 0u;

    uint32_t last_idle_blink = 0;
    while (1) {
        /* Poll serial/USB host commands between VM slices */
        proto_poll(&g_vm, &vm_active);

        if (vm_active && g_vm.vm_fault == FAULT_NONE) {
            vm_tick(&g_vm);
        } else {
            uint32_t now = hal_millis();
            if (now - last_idle_blink >= 1000u) {
                last_idle_blink = now;
                hal_digital_toggle(2);
            }
        }
    }
}

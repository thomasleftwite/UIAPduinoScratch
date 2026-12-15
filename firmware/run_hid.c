/* UAPS R11. EP0 feature request/response, no report ID, one outstanding request. */
#include "ch32fun.h"
#include "rv003usb.h"
#include "flash_proto.h"
#include "vm_hal.h"

enum { HELLO=1, BEGIN, WRITE, READ, RUN, FRAME=72 };
static uint8_t rx[FRAME], tx[FRAME];
static volatile uint8_t receiving, ready;
static uaps_vm_t vm;
static uint8_t active, pages, remaining, verified;

void usb_handle_user_in_request(struct usb_endpoint *e, uint8_t *buf, int ep,
                                uint32_t tok, struct rv003usb_internal *usb) {
    usb_send_empty(tok);
}

void usb_handle_hid_set_report_start(struct usb_endpoint *e, int n, uint32_t id) {
    receiving = (!ready && n == FRAME && id == 0x300) ? FRAME : 0;
}

void usb_handle_user_data(struct usb_endpoint *e, int ep, uint8_t *data, int len,
                          struct rv003usb_internal *usb) {
    if (ep || !receiving || len <= 0 || len > receiving) return;
    for (int i=0; i<len; i++) rx[FRAME-receiving+i] = data[i];
    receiving -= len;
    if (!receiving) {
        asm volatile("" ::: "memory");
        ready = 1;
    }
}

void usb_handle_hid_get_report_start(struct usb_endpoint *e, int n, uint32_t id) {
    if (id != 0x300 || n < FRAME) return;
    /* A GET may interrupt page programming or response assembly. */
    static const uint8_t busy[FRAME] = {0};
    e->opaque = ready ? (uint8_t *)busy : tx;
    e->max_len = FRAME;
}

static uint8_t start_vm(void) {
    return vm_init(&vm, (const uint8_t *)UAPS_USER_FLASH_BASE, UAPS_USER_FLASH_SIZE) == 0;
}

static int process(void) {
    uint8_t page = rx[4];
    if (rx[2] == HELLO) return 0;
    if (rx[2] == BEGIN && page && page <= 64) {
        active = 0;
        pages = remaining = page;
        verified = 0;
        return 0;
    }
    if (!pages || active) return 1;
    if (rx[2] == RUN && !remaining && verified == pages) {
        const uint8_t *image = (const uint8_t *)UAPS_USER_FLASH_BASE;
        unsigned size = image[6] | (image[7]<<8);
        if ((size+63)/64 != pages) return 2;
        active = start_vm();
        pages = 0;
        return active ? 0 : 3;
    }
    if (page >= pages) return 4;
    uint32_t addr = UAPS_USER_FLASH_BASE + 64u*page;
    if (rx[2] == WRITE && remaining && page == remaining-1) {
        const int error = uaps_flash_write_page(addr,rx+6);
        if (error) {
            tx[6] = (uint8_t)-error;
            return 5;
        }
        remaining--;
        return 0;
    }
    if (rx[2] == READ && !remaining && page == verified) {
        for (int i=0;i<64;i++) tx[6+i] = ((const volatile uint8_t *)addr)[i];
        verified++;
        return 0;
    }
    return 6;
}

static void service(void) {
    asm volatile("" ::: "memory");
    tx[0]=0;
    if (rx[0]==85 && rx[1]==11 && vm_crc16_ccitt(rx,70)==(rx[70]|(rx[71]<<8))) {
        for (int i=0;i<70;i++) tx[i] = i<5 ? rx[i] : 0;
        tx[2] |= 128;
        tx[5] = process();
        uint16_t crc = vm_crc16_ccitt(tx,70);
        tx[70] = crc;
        tx[71] = crc>>8;
    }
    asm volatile("" ::: "memory");
    ready = 0;
}

int main(void) {
    /* One long pulse before PLL, VM or USB setup. No timer dependency. */
    RCC->APB2PCENR |= RCC_APB2Periph_GPIOC;
    GPIOC->CFGLR = (GPIOC->CFGLR & ~15u) | 3u;
    GPIOC->BSHR = 1;
    for (volatile unsigned n=0; n<1600000u; n++) {}
    GPIOC->BCR = 1;
    hal_init();
    Delay_Ms(300);
    for (int n=0; n<2; n++) {
        hal_digital_write(2,1);
        Delay_Ms(160);
        hal_digital_write(2,0);
        Delay_Ms(160);
    }
    /* UIAP_HID 1.2.13 uiapusb.c: release CC, present SE0 then attach.
     * PC4 and PD2 serve as CC pins on this board. */
    GPIOC->CFGLR = (GPIOC->CFGLR & ~0xf0000u) | 0x40000u;
    GPIOD->CFGLR = (GPIOD->CFGLR & ~0xfff00u) | 0x24400u;
    GPIOD->BCR = 1u<<4;
    Delay_Ms(1);
    GPIOC->CFGLR = (GPIOC->CFGLR & ~0xf0000u) | 0x20000u;
    GPIOC->BCR = 1u<<4;
    GPIOD->CFGLR = (GPIOD->CFGLR & ~0xf00u) | 0x200u;
    GPIOD->BCR = 1u<<2;
    Delay_Ms(1);
    usb_setup();
    Delay_Ms(1200); /* avoid NeoPixel IRQ masking during enumeration */
    active = start_vm();
    for (;;) {
        (void)hal_millis();
        if (ready) service();
        if (active) vm_tick(&vm);
    }
}

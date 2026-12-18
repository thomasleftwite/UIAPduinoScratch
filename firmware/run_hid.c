/* UAPS. EP0 feature request/response, no report ID, one outstanding request. */
#include "ch32fun.h"
#include "rv003usb.h"
#include "flash_proto.h"
#include "vm_hal.h"

#ifndef UAPS_RELEASE
#define UAPS_RELEASE 11
#endif
#if UAPS_RELEASE >= 12
#define UAPS_PROTOCOL 12
#else
#define UAPS_PROTOCOL 11
#endif

enum { HELLO=1, BEGIN, WRITE, READ, RUN, FRAME=72 };
static uint8_t rx[FRAME], tx[FRAME];
static volatile uint8_t receiving, ready;
static uaps_vm_t vm;
static uint8_t active, pages, remaining, verified, boot_window;
static volatile uint8_t pending_run;
static uint32_t deadline;

/* Word 0 binds the commit record to the validated image size and CRC.
 * Word 1 is its complement. Both erased and interrupted writes fail closed. */
static uint32_t image_record(void) {
    const uint32_t *image = (const uint32_t *)UAPS_USER_FLASH_BASE;
    return (image[2] & 0xffffu) << 16 | image[1] >> 16;
}

static uint8_t valid_boot_record(void) {
    const volatile uint32_t *record = (const volatile uint32_t *)UAPS_BOOT_RECORD_ADDR;
    uint32_t value = record[0];
    return record[1] == ~value && value == image_record();
}

static int write_boot_record(uint8_t committed) {
    volatile uint32_t record[UAPS_FLASH_PAGE_SIZE / sizeof(uint32_t)];
    for (unsigned i = 0; i < sizeof(record)/sizeof(record[0]); i++) record[i] = 0;
    if (committed) {
        record[0] = image_record();
        record[1] = ~record[0];
    }
    return uaps_flash_write_boot_record((const uint8_t *)record);
}

#ifdef UAPS_KEYBOARD
enum { KEY_IDLE, KEY_PRESS, KEY_PRESS_SENT, KEY_RELEASE, KEY_RELEASE_SENT, MOUSE_MOVE, MOUSE_MOVE_SENT };
static uint8_t keyboard_report[8], keyboard_toggle;
static volatile uint8_t keyboard_phase;

#ifdef UAPS_MOUSE
static uint8_t mouse_report[5];
static uint8_t mouse_next, mouse_second_button, mouse_drag_x, mouse_drag_y;
enum { MOUSE_DONE, MOUSE_UP, MOUSE_DRAG, MOUSE_SECOND_UP, MOUSE_SECOND_DOWN };

static uint8_t mouse_axis(int32_t position) {
    if (position < -127) position = -127;
    if (position > 127) position = 127;
    return (uint8_t)position;
}

int hal_mouse_action(uint8_t action, int32_t x, int32_t y) {
    if (keyboard_phase != KEY_IDLE) return 0;
    uint8_t kind = action & 0xf8u;
    uint8_t button = action & 7u;
    mouse_report[0] = 2;
    mouse_report[1] = (kind == 8 || kind == 16 || kind == 24) ? button : 0;
    mouse_report[2] = kind == 0 ? mouse_axis(x) : 0;
    mouse_report[3] = kind == 0 ? mouse_axis(y) : 0;
    mouse_report[4] = kind == 32 ? mouse_axis(x) : 0;
    mouse_next = MOUSE_DONE;
    if (kind == 8) mouse_next = MOUSE_UP;
    if (kind == 16) {
        mouse_second_button = button;
        mouse_next = MOUSE_SECOND_UP;
    }
    if (kind == 24) {
        mouse_drag_x = mouse_axis(x);
        mouse_drag_y = mouse_axis(y);
        mouse_next = MOUSE_DRAG;
    }
    asm volatile("" ::: "memory");
    keyboard_phase = MOUSE_MOVE;
    return 1;
}

/* Advance only after an ACK. Retries keep the same report and DATA toggle. */
static uint8_t mouse_after_ack(void) {
    switch (mouse_next) {
        case MOUSE_DRAG:
            mouse_report[2] = mouse_drag_x;
            mouse_report[3] = mouse_drag_y;
            mouse_next = MOUSE_UP;
            break;
        case MOUSE_SECOND_DOWN:
            mouse_report[1] = mouse_second_button;
            mouse_next = MOUSE_UP;
            break;
        case MOUSE_UP:
        case MOUSE_SECOND_UP:
            mouse_report[1] = mouse_report[2] = mouse_report[3] = mouse_report[4] = 0;
            mouse_next = mouse_next == MOUSE_SECOND_UP ? MOUSE_SECOND_DOWN : MOUSE_DONE;
            break;
        default:
            return KEY_IDLE;
    }
    return MOUSE_MOVE;
}
#endif

int hal_key_tap(uint8_t modifiers, uint8_t key) {
    if (key && (key < 4 || key > 0x65u)) return 1;
    if (keyboard_phase != KEY_IDLE) return 0;
    if (!key) {
        keyboard_phase = KEY_RELEASE;
        return 1;
    }
#ifdef UAPS_MOUSE
    keyboard_report[0] = 1;
    keyboard_report[1] = modifiers;
#else
    keyboard_report[0] = modifiers;
#endif
    keyboard_report[2] = key;
    asm volatile("" ::: "memory");
    keyboard_phase = KEY_PRESS;
    return 1;
}

static void keyboard_release_on_update(void) {
    __disable_irq();
    /* A transmitted press must remain unchanged until its ACK; then release it. */
#ifdef UAPS_MOUSE
    if (keyboard_phase == MOUSE_MOVE_SENT)
        mouse_next = mouse_report[1] ? MOUSE_UP : MOUSE_DONE;
#endif
    if (keyboard_phase == KEY_PRESS || keyboard_phase == KEY_IDLE
#ifdef UAPS_MOUSE
        || keyboard_phase == MOUSE_MOVE
#endif
    ) keyboard_phase = KEY_RELEASE;
    __enable_irq();
}
#endif

void usb_handle_user_in_request(struct usb_endpoint *e, uint8_t *buf, int ep,
                                uint32_t tok, struct rv003usb_internal *usb) {
#ifdef UAPS_KEYBOARD
    if (ep == 2) {
#ifdef UAPS_MOUSE
        static const uint8_t release_report[8] = {1};
#else
        static const uint8_t release_report[8] = {0};
#endif
        uint8_t phase = keyboard_phase;
        if (e->toggle_in != keyboard_toggle) {
            if (phase == KEY_PRESS_SENT) phase = KEY_RELEASE;
            if (phase == KEY_RELEASE_SENT) phase = KEY_IDLE;
#ifdef UAPS_MOUSE
            if (phase == MOUSE_MOVE_SENT) phase = mouse_after_ack();
#endif
        }
#ifdef UAPS_MOUSE
        if (phase == MOUSE_MOVE || phase == MOUSE_MOVE_SENT) {
            keyboard_toggle = e->toggle_in;
            keyboard_phase = MOUSE_MOVE_SENT;
            usb_send_data(mouse_report, sizeof(mouse_report), 0, tok);
            return;
        }
#endif
        if (phase != KEY_IDLE) {
            const int press = phase == KEY_PRESS || phase == KEY_PRESS_SENT;
            keyboard_toggle = e->toggle_in;
            keyboard_phase = press ? KEY_PRESS_SENT : KEY_RELEASE_SENT;
            usb_send_data(press ? keyboard_report : release_report, 8, 0, tok);
            return;
        }
        keyboard_phase = KEY_IDLE;
    }
#endif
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
    /* Arm VM activation only for the GET that serves the RUN reply. */
    if (!ready && pending_run == 1) pending_run = 2;
}

static uint8_t start_vm(void) {
#ifdef UAPS_SONAR
    hal_sonar_reset();
#endif
    return vm_init(&vm, (const uint8_t *)UAPS_USER_FLASH_BASE, UAPS_USER_FLASH_SIZE) == 0;
}

static int process(void) {
    uint8_t page = rx[4];
    if (rx[2] == HELLO) {
#if UAPS_PROTOCOL == 12
        if (page > 1) return 8;
        if (boot_window && page == 1) boot_window = 2;
        const uint32_t base = UAPS_USER_FLASH_BASE;
        const uint16_t size = UAPS_USER_FLASH_SIZE;
        static const uint8_t layout[] = {
            1, UAPS_RELEASE, UAPS_ISA_VERSION, UAPS_FLASH_PAGE_SIZE,
            (uint8_t)base, (uint8_t)(base >> 8), (uint8_t)(base >> 16), (uint8_t)(base >> 24),
            (uint8_t)size, (uint8_t)(size >> 8), UAPS_USER_PAGE_COUNT,
#ifdef UAPS_SPI
            243
#elif defined(UAPS_MOUSE)
            241
#elif defined(UAPS_KEYBOARD)
            49
#elif defined(UAPS_SONAR)
            15
#elif defined(UAPS_SERVO)
            7
#elif defined(UAPS_BUZZER)
            1
#else
            0
#endif
        };
        for (unsigned i = 0; i < sizeof(layout); i++) tx[6 + i] = layout[i];
#else
        if (boot_window) boot_window = 2;
#endif
        return 0;
    }
    if (rx[2] == BEGIN) {
        if (!page || page > UAPS_USER_PAGE_COUNT) return 8;
#ifdef UAPS_KEYBOARD
        if (rx[6] & ~UAPS_HID_IMAGE_FLAGS) return 8;
#ifdef UAPS_SPI
        if ((rx[6] & UAPS_SPI_IMAGE_FLAG) && rx[7] != UAPS_SPI_IMAGE_MARKER) return 8;
#endif
#endif
        boot_window = active = pages = 0;
#ifdef UAPS_SPI
        hal_spi_stop();
#endif
#ifdef UAPS_KEYBOARD
        keyboard_release_on_update();
#endif
#ifdef UAPS_BUZZER
        hal_tone_stop_all();
#endif
#ifdef UAPS_SERVO
        hal_servo_stop_all();
#endif
        if (write_boot_record(0)) return 7;
        pages = remaining = page;
        verified = 0;
        return 0;
    }
    if (!pages || active || (int32_t)(hal_millis() - deadline) >= 0) {
        pages = 0;
        return 1;
    }
    if (rx[2] == RUN && !remaining && verified == pages) {
        const uint8_t *image = (const uint8_t *)UAPS_USER_FLASH_BASE;
        unsigned size = image[6] | (image[7]<<8);
        if ((size+63)/64 != pages) return 2;
        pages = 0;
        if (!start_vm()) return 3;
        if (write_boot_record(1)) return 7;
        pending_run = 1;
        return 0;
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
    if (rx[0]==85 && rx[1]==UAPS_PROTOCOL && vm_crc16_ccitt(rx,70)==(rx[70]|(rx[71]<<8))) {
        for (int i=0;i<70;i++) tx[i] = i<5 ? rx[i] : 0;
        tx[2] |= 128;
        pending_run = 0;
        tx[5] = process();
        if (pages) {
            if (tx[5]) pages = 0;
            else deadline = hal_millis() + 5000u;
        }
        uint16_t crc = vm_crc16_ccitt(tx,70);
        tx[70] = crc;
        tx[71] = crc>>8;
    }
    asm volatile("" ::: "memory");
    ready = 0;
}

int main(void) {
    hal_init();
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
    boot_window = 1;
    uint32_t until = hal_millis() + 5000u;
    while (boot_window && (int32_t)(hal_millis() - until) < 0) {
        if (ready) service();
    }
    if (boot_window == 1 && valid_boot_record()) active = start_vm();
    boot_window = 0;
    for (;;) {
        const uint32_t now = hal_millis();
        if (ready) service();
#ifdef UAPS_BUZZER
        hal_tone_poll(now);
#else
        (void)now;
#endif
        if (active) vm_tick(&vm);
        else if (pending_run == 2 && ((volatile struct usb_endpoint *)&rv003usb_internal_data.eps[0])->count >= FRAME / 8u) {
            pending_run = 0;
            active = 1;
        }
    }
}

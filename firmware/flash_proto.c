/* flash_proto.c - Protected 64B Fast Flash Programming & Serial/USB Frame Parser */
#include "ch32v003fun.h"
#include "flash_proto.h"
#include "vm_hal.h"

void hal_uart_putc(uint8_t ch);
int  hal_uart_getc_nonblock(uint8_t *out);

#define UAPS_FLASH_KEY1      0x45670123u
#define UAPS_FLASH_KEY2      0xCDEF89ABu
#define UAPS_CR_PAGE_PG      (1u << 16)
#define UAPS_CR_PAGE_ER      (1u << 17)
#define UAPS_CR_BUF_LOAD     (1u << 18)
#define UAPS_CR_BUF_RST      (1u << 19)
#define UAPS_CR_STRT_Set     (1u << 6)
#define UAPS_SR_BSY          (1u << 0)
#define UAPS_CR_LOCKS        ((1u << 15) | (1u << 7))
#define UAPS_SR_WRPRTERR     (1u << 4)
#define UAPS_SR_EOP          (1u << 5)

static int flash_wait_busy(void) {
    uint32_t t = 100000u;
    while ((FLASH->STATR & UAPS_SR_BSY) && --t) {}
    return t ? 0 : -1;
}

static int flash_write_page(uint32_t addr, const uint8_t *page64) {
    /* Skip erase+program wear cycle if flash already matches */
    const volatile uint8_t *cur = (const volatile uint8_t *)addr;
    uint8_t diff = 0;
    for (uint8_t i = 0; i < UAPS_FLASH_PAGE_SIZE; i++) {
        if (cur[i] != page64[i]) { diff = 1u; break; }
    }
    if (!diff) return 0;

    __disable_irq();

    int error = -2;
    if (FLASH->CTLR & (1u << 7)) {
        FLASH->KEYR = UAPS_FLASH_KEY1;
        FLASH->KEYR = UAPS_FLASH_KEY2;
    }
    if (FLASH->CTLR & (1u << 15)) {
        FLASH->MODEKEYR = UAPS_FLASH_KEY1;
        FLASH->MODEKEYR = UAPS_FLASH_KEY2;
    }
    if (FLASH->CTLR & UAPS_CR_LOCKS) goto finish;

    FLASH->STATR = UAPS_SR_WRPRTERR | UAPS_SR_EOP;
    error = -4;
    FLASH->CTLR = UAPS_CR_PAGE_ER;
    FLASH->ADDR = addr;
    FLASH->CTLR = UAPS_CR_PAGE_ER | UAPS_CR_STRT_Set;
    if (flash_wait_busy() || (FLASH->STATR & UAPS_SR_WRPRTERR)) goto finish;
    for (uint8_t i = 0; i < UAPS_FLASH_PAGE_SIZE; ++i) {
        if (cur[i] != 0xff) goto finish;
    }

    error = -5;
    FLASH->STATR = UAPS_SR_EOP;
    FLASH->CTLR = UAPS_CR_PAGE_PG;
    FLASH->CTLR = UAPS_CR_PAGE_PG | UAPS_CR_BUF_RST;
    FLASH->ADDR = addr;
    if (flash_wait_busy()) goto finish;

    volatile uint32_t *dst = (volatile uint32_t *)addr;
    for (uint8_t i = 0; i < 16u; i++) {
        uint32_t w = (uint32_t)page64[i * 4u + 0u]
                   | ((uint32_t)page64[i * 4u + 1u] << 8)
                   | ((uint32_t)page64[i * 4u + 2u] << 16)
                   | ((uint32_t)page64[i * 4u + 3u] << 24);
        dst[i] = w;
        FLASH->CTLR = UAPS_CR_PAGE_PG | UAPS_CR_BUF_LOAD;
        if (flash_wait_busy()) goto finish;
    }

    error = -6;
    FLASH->CTLR = UAPS_CR_PAGE_PG | UAPS_CR_STRT_Set;
    if (flash_wait_busy() || (FLASH->STATR & UAPS_SR_WRPRTERR)) goto finish;
    error = 0;

finish:
    FLASH->CTLR = UAPS_CR_LOCKS;
    __enable_irq();
    if (error) return error;
    for (uint8_t i = 0; i < UAPS_FLASH_PAGE_SIZE; i++) {
        if (cur[i] != page64[i]) return -3;
    }
    return 0;
}

int uaps_flash_write_page(uint32_t addr, const uint8_t *page64) {
    if (addr < UAPS_USER_FLASH_BASE ||
        addr > UAPS_USER_FLASH_BASE + UAPS_USER_FLASH_SIZE - UAPS_FLASH_PAGE_SIZE ||
        (addr & (UAPS_FLASH_PAGE_SIZE - 1u))) return -1;
    return flash_write_page(addr, page64);
}

#ifdef UAPS_HID
int uaps_flash_write_boot_record(const uint8_t *record) {
    return flash_write_page(UAPS_BOOT_RECORD_ADDR, record);
}
#endif

/* --- UAPS-PROTO v1.0 Non-blocking Frame Receiver (72B static buffer) --- */
typedef enum {
    RX_SYNC0 = 0,
    RX_SYNC1,
    RX_CMD,
    RX_SEQ,
    RX_LEN,
    RX_PAYLOAD,
    RX_CRC_LO,
    RX_CRC_HI
} rx_state_t;

static uint8_t    g_rx_buf[72]; /* Holds [cmd, seq, len, payload[0..63]] */
static rx_state_t g_rx_state = RX_SYNC0;
static uint8_t    g_rx_idx = 0;
static uint8_t    g_rx_len = 0;
static uint16_t   g_rx_crc = 0;

void proto_init(void) {
    g_rx_state = RX_SYNC0;
    g_rx_idx = 0;
}

static void send_resp(uint8_t cmd, uint8_t status, uint8_t arg0, uint8_t arg1) {
    uint8_t frame[8];
    frame[0] = PROTO_SYNC_0;
    frame[1] = PROTO_SYNC_1;
    frame[2] = (uint8_t)(cmd | 0x80u);
    frame[3] = status;
    frame[4] = arg0;
    frame[5] = arg1;
    uint16_t crc = vm_crc16_ccitt(&frame[2], 4u);
    frame[6] = (uint8_t)(crc & 0xFFu);
    frame[7] = (uint8_t)(crc >> 8);
    for (uint8_t i = 0; i < 8u; i++) hal_uart_putc(frame[i]);
}

static void handle_packet(uaps_vm_t *vm, uint8_t *vm_active) {
    uint8_t cmd = g_rx_buf[0];
    uint8_t seq = g_rx_buf[1];
    uint8_t len = g_rx_buf[2];
    const uint8_t *payload = &g_rx_buf[3];

    switch (cmd) {
        case PROTO_CMD_PING:
            send_resp(cmd, PROTO_STAT_OK, UAPS_ISA_VERSION, *vm_active);
            break;

        case PROTO_CMD_INFO: {
            const uint8_t *uf = (const uint8_t *)UAPS_USER_FLASH_BASE;
            uint8_t valid = (vm_validate_image(uf, UAPS_USER_FLASH_SIZE) == 0) ? 1u : 0u;
            uint16_t sz = (uint16_t)uf[6] | ((uint16_t)uf[7] << 8);
            uint8_t pages = valid ? (uint8_t)((sz + 63u) / 64u) : 0u;
            send_resp(cmd, PROTO_STAT_OK, valid, pages);
            break;
        }

        case PROTO_CMD_WRITE_PAGE: {
            if (seq >= 64u || len != UAPS_FLASH_PAGE_SIZE) {
                send_resp(cmd, PROTO_STAT_RANGE_ERR, seq, len);
                break;
            }
            *vm_active = 0u; /* Pause VM while reflashing user space */
            uint32_t target_addr = UAPS_USER_FLASH_BASE + ((uint32_t)seq * UAPS_FLASH_PAGE_SIZE);
            int rc = uaps_flash_write_page(target_addr, payload);
            send_resp(cmd, rc == 0 ? PROTO_STAT_OK : PROTO_STAT_FLASH_ERR, seq, (uint8_t)(-rc));
            break;
        }

        case PROTO_CMD_COMMIT_RUN: {
            const uint8_t *uf = (const uint8_t *)UAPS_USER_FLASH_BASE;
            if (vm_init(vm, uf, UAPS_USER_FLASH_SIZE) == 0) {
                *vm_active = 1u;
                send_resp(cmd, PROTO_STAT_OK, vm->active_tasks, 0u);
            } else {
                *vm_active = 0u;
                send_resp(cmd, PROTO_STAT_BAD_IMAGE, vm->vm_fault, 0u);
            }
            break;
        }

        case PROTO_CMD_STOP_VM:
            *vm_active = 0u;
            hal_neo_clear();
            send_resp(cmd, PROTO_STAT_OK, 0u, 0u);
            break;

        case PROTO_CMD_REBOOT_BOOT:
            send_resp(cmd, PROTO_STAT_OK, 0u, 0u);
            Delay_Ms(10);
            /* Jump/reset into RV003USB bootloader on next reset */
            PFIC->SCTLR = (1u << 31); /* SYSRESET */
            break;

        default:
            send_resp(cmd, PROTO_STAT_RANGE_ERR, cmd, 0u);
            break;
    }
}

void proto_poll(uaps_vm_t *vm, uint8_t *vm_active) {
    uint8_t b = 0;
    uint8_t budget = 72u;
    while (budget-- && hal_uart_getc_nonblock(&b)) {
        switch (g_rx_state) {
            case RX_SYNC0:
                if (b == PROTO_SYNC_0) g_rx_state = RX_SYNC1;
                break;
            case RX_SYNC1:
                g_rx_state = (b == PROTO_SYNC_1) ? RX_CMD : (b == PROTO_SYNC_0 ? RX_SYNC1 : RX_SYNC0);
                break;
            case RX_CMD:
                g_rx_buf[0] = b;
                g_rx_state = RX_SEQ;
                break;
            case RX_SEQ:
                g_rx_buf[1] = b;
                g_rx_state = RX_LEN;
                break;
            case RX_LEN:
                if (b > UAPS_FLASH_PAGE_SIZE) {
                    g_rx_state = RX_SYNC0;
                } else {
                    g_rx_buf[2] = b;
                    g_rx_len = b;
                    g_rx_idx = 0;
                    g_rx_state = (b == 0u) ? RX_CRC_LO : RX_PAYLOAD;
                }
                break;
            case RX_PAYLOAD:
                g_rx_buf[3u + g_rx_idx++] = b;
                if (g_rx_idx >= g_rx_len) g_rx_state = RX_CRC_LO;
                break;
            case RX_CRC_LO:
                g_rx_crc = b;
                g_rx_state = RX_CRC_HI;
                break;
            case RX_CRC_HI: {
                g_rx_crc |= (uint16_t)b << 8;
                uint16_t calc = vm_crc16_ccitt(g_rx_buf, (uint16_t)(3u + g_rx_len));
                if (calc == g_rx_crc) {
                    handle_packet(vm, vm_active);
                } else {
                    send_resp(g_rx_buf[0], PROTO_STAT_CRC_ERR, 0u, 0u);
                }
                g_rx_state = RX_SYNC0;
                break;
            }
        }
    }
}

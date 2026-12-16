/* flash_proto.h - CH32V003 64B Flash Self-Write & UAPS-PROTO v1.0 Receiver */
#ifndef UAPS_FLASH_PROTO_H
#define UAPS_FLASH_PROTO_H

#include <stdint.h>
#include "vm.h"

#define PROTO_SYNC_0            0xAAu
#define PROTO_SYNC_1            0x55u

#define PROTO_CMD_PING          0x01u
#define PROTO_CMD_INFO          0x02u
#define PROTO_CMD_WRITE_PAGE    0x03u
#define PROTO_CMD_COMMIT_RUN    0x04u
#define PROTO_CMD_STOP_VM       0x05u
#define PROTO_CMD_REBOOT_BOOT   0x06u

#define PROTO_STAT_OK           0x00u
#define PROTO_STAT_CRC_ERR      0x01u
#define PROTO_STAT_RANGE_ERR    0x02u
#define PROTO_STAT_FLASH_ERR    0x03u
#define PROTO_STAT_BAD_IMAGE    0x04u

int  uaps_flash_write_page(uint32_t addr, const uint8_t *page64);
#ifdef UAPS_HID
#define UAPS_BOOT_RECORD_ADDR (UAPS_USER_FLASH_BASE - UAPS_FLASH_PAGE_SIZE)
int uaps_flash_write_boot_record(const uint8_t *record);
#endif
void proto_init(void);
void proto_poll(uaps_vm_t *vm, uint8_t *vm_active);

#endif /* UAPS_FLASH_PROTO_H */

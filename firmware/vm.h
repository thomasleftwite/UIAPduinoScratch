/* vm.h - UAPS-ISA v1.0 Cooperative 4-Task Stack VM for CH32V003 (2KB SRAM) */
#ifndef UAPS_VM_H
#define UAPS_VM_H

#include <stdint.h>
#include "isa_opcodes.h"

#define UAPS_SLICE_STEPS 32u

typedef enum {
    TASK_STOPPED    = 0,
    TASK_READY      = 1,
    TASK_WAIT_MS    = 2,
    TASK_WAIT_EVENT = 3,
    TASK_FAULT      = 4
} uaps_task_state_t;

typedef enum {
    FAULT_NONE            = 0,
    FAULT_STACK_OVERFLOW  = 1,
    FAULT_STACK_UNDERFLOW = 2,
    FAULT_BAD_OPCODE      = 3,
    FAULT_BAD_JUMP        = 4,
    FAULT_BAD_IMAGE       = 5
} uaps_fault_t;

/* Exactly 76 bytes per task (4 tasks = 304 bytes total) */
typedef struct {
    int32_t  stack[UAPS_STACK_DEPTH];
    uint32_t wait_until;
    uint16_t pc;
    uint8_t  sp;
    uint8_t  state;
    uint8_t  fault;
    uint8_t  trigger_type;
    uint8_t  trigger_param;
    uint8_t  prev_pin_state;
} uaps_task_t;

/* Static VM instance (no dynamic allocation, ~450 bytes total) */
typedef struct {
    uaps_task_t    tasks[UAPS_MAX_TASKS];
    int32_t        globals[UAPS_MAX_GLOBALS];
    const uint8_t *image;
    uint32_t       broadcast_pending;
    uint32_t       rng_state;
    uint16_t       code_size;
    uint8_t        active_tasks;
    uint8_t        current_task;
    uint8_t        vm_fault;
    uint8_t        selftest_passed;
} uaps_vm_t;

uint16_t vm_crc16_ccitt(const uint8_t *data, uint16_t len);
int      vm_validate_image(const uint8_t *image, uint16_t max_len);
int      vm_init(uaps_vm_t *vm, const uint8_t *image, uint16_t max_len);
void     vm_poll_triggers(uaps_vm_t *vm, uint32_t now_ms);
void     vm_step_task(uaps_vm_t *vm, uint8_t task_idx);
void     vm_tick(uaps_vm_t *vm);
int      vm_run_selftest(void);

#endif /* UAPS_VM_H */

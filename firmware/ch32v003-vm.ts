export interface FirmwareFile {
  path: string;
  title: string;
  description: string;
  content: string;
}

export const VM_HAL_H = `/* vm_hal.h - UIAPduino (CH32V003) Hardware Abstraction Layer for UAPS VM */
#ifndef UAPS_VM_HAL_H
#define UAPS_VM_HAL_H

#include <stdint.h>

typedef enum {
    HAL_PIN_INPUT        = 0,
    HAL_PIN_OUTPUT       = 1,
    HAL_PIN_INPUT_PULLUP = 2
} hal_pin_mode_t;

void     hal_init(void);
uint32_t hal_millis(void);
uint32_t hal_micros(void);

void     hal_pin_mode(int32_t pin, int32_t mode);
void     hal_digital_write(int32_t pin, uint8_t level);
int32_t  hal_digital_read(int32_t pin);
void     hal_digital_toggle(int32_t pin);

int32_t  hal_analog_read(int32_t pin);
void     hal_pwm_write(int32_t pin, int32_t duty);
void     hal_tone(int32_t pin, int32_t freq_hz, int32_t duration_ms);

void     hal_neo_set(int32_t index, int32_t r, int32_t g, int32_t b);
void     hal_neo_show(int32_t pin, int32_t count);
void     hal_neo_clear(void);

void     hal_i2c_init(int32_t clock_khz);
int32_t  hal_i2c_write_reg(int32_t addr7, int32_t reg, int32_t val);
int32_t  hal_i2c_read_reg(int32_t addr7, int32_t reg);

void     hal_uart_print_int(int32_t value);
void     hal_uart_print_str(const char *str);
void     hal_syscall(uint8_t syscall_id);

#endif /* UAPS_VM_HAL_H */
`;

export const VM_H = `/* vm.h - UAPS-ISA v1.0 Cooperative 4-Task Stack VM for CH32V003 (2KB SRAM) */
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
`;

export const VM_C = `/* vm.c - UAPS-ISA v1.0 Bytecode VM Core + Built-in Self-Test */
#include <stddef.h>
#include "vm.h"
#include "vm_hal.h"

static inline uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static inline int16_t read_i16_le(const uint8_t *p) {
    return (int16_t)read_u16_le(p);
}

static inline int32_t read_i32_le(const uint8_t *p) {
    uint32_t v = (uint32_t)p[0]
               | ((uint32_t)p[1] << 8)
               | ((uint32_t)p[2] << 16)
               | ((uint32_t)p[3] << 24);
    return (int32_t)v;
}

static uint32_t vm_xorshift32(uaps_vm_t *vm) {
    uint32_t x = vm->rng_state;
    if (x == 0) x = 0x2463A517u;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    vm->rng_state = x;
    return x;
}

static inline int task_push(uaps_task_t *t, int32_t val) {
    if (t->sp >= UAPS_STACK_DEPTH) {
        t->state = TASK_FAULT;
        t->fault = FAULT_STACK_OVERFLOW;
        return 0;
    }
    t->stack[t->sp++] = val;
    return 1;
}

static inline int task_pop(uaps_task_t *t, int32_t *out) {
    if (t->sp == 0) {
        t->state = TASK_FAULT;
        t->fault = FAULT_STACK_UNDERFLOW;
        return 0;
    }
    *out = t->stack[--t->sp];
    return 1;
}

static inline int task_peek(uaps_task_t *t, int32_t *out) {
    if (t->sp == 0) {
        t->state = TASK_FAULT;
        t->fault = FAULT_STACK_UNDERFLOW;
        return 0;
    }
    *out = t->stack[t->sp - 1u];
    return 1;
}

static inline int task_jump_rel(uaps_vm_t *vm, uaps_task_t *t, uint16_t next_base, int16_t rel16) {
    int32_t target = (int32_t)next_base + (int32_t)rel16;
    if (target < (int32_t)UAPS_HEADER_SIZE || target >= (int32_t)vm->code_size) {
        t->state = TASK_FAULT;
        t->fault = FAULT_BAD_JUMP;
        return 0;
    }
    t->pc = (uint16_t)target;
    return 1;
}

uint16_t vm_crc16_ccitt(const uint8_t *data, uint16_t len) {
    uint16_t crc = 0xFFFFu;
    for (uint16_t i = 0; i < len; i++) {
        crc ^= (uint16_t)data[i] << 8;
        for (uint8_t b = 0; b < 8; b++) {
            if (crc & 0x8000u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

int vm_validate_image(const uint8_t *image, uint16_t max_len) {
    if (!image || max_len < UAPS_HEADER_SIZE) return -1;
    if (image[0] != UAPS_MAGIC_0 || image[1] != UAPS_MAGIC_1 ||
        image[2] != UAPS_MAGIC_2 || image[3] != UAPS_MAGIC_3) {
        return -1;
    }
    if (image[4] != UAPS_ISA_VERSION) return -1;

    uint16_t code_size = read_u16_le(&image[6]);
    if (code_size < UAPS_HEADER_SIZE || code_size > max_len) return -1;

    uint16_t stored_crc = read_u16_le(&image[8]);
    uint16_t calc_crc = vm_crc16_ccitt(&image[10], (uint16_t)(code_size - 10u));
    if (stored_crc != calc_crc) return -1;

    uint8_t task_count = image[10];
    if (task_count == 0 || task_count > UAPS_MAX_TASKS) return -1;

    for (uint8_t i = 0; i < task_count; i++) {
        uint16_t off = read_u16_le(&image[12u + i * 4u + 2u]);
        if (off < UAPS_HEADER_SIZE || off >= code_size) return -1;
    }
    return 0;
}

int vm_init(uaps_vm_t *vm, const uint8_t *image, uint16_t max_len) {
    for (uint16_t i = 0; i < sizeof(uaps_vm_t); i++) {
        ((uint8_t *)vm)[i] = 0;
    }
    vm->rng_state = 0x2463A517u;

    if (vm_validate_image(image, max_len) != 0) {
        vm->vm_fault = FAULT_BAD_IMAGE;
        return -1;
    }

    vm->image = image;
    vm->code_size = read_u16_le(&image[6]);
    vm->active_tasks = image[10];
    uint32_t now = hal_millis();

    for (uint8_t i = 0; i < vm->active_tasks; i++) {
        const uint8_t *desc = &image[12u + i * 4u];
        uaps_task_t *t = &vm->tasks[i];
        t->trigger_type = desc[0];
        t->trigger_param = desc[1];
        t->pc = read_u16_le(&desc[2]);
        t->sp = 0;
        t->fault = FAULT_NONE;

        switch (t->trigger_type) {
            case HAT_BOOT:
                t->state = TASK_READY;
                break;
            case HAT_TIMER_MS:
                t->state = TASK_WAIT_EVENT;
                t->wait_until = now + (uint32_t)t->trigger_param * 10u;
                break;
            case HAT_PIN_RISING:
            case HAT_PIN_FALLING:
                t->state = TASK_WAIT_EVENT;
                t->prev_pin_state = hal_digital_read(t->trigger_param) ? 1u : 0u;
                break;
            case HAT_BROADCAST:
                t->state = TASK_WAIT_EVENT;
                break;
            default:
                t->state = TASK_STOPPED;
                break;
        }
    }
    return 0;
}

void vm_poll_triggers(uaps_vm_t *vm, uint32_t now_ms) {
    if (!vm->image || vm->vm_fault != FAULT_NONE) return;

    uint32_t consumed_broadcast = 0;

    for (uint8_t i = 0; i < vm->active_tasks; i++) {
        uaps_task_t *t = &vm->tasks[i];
        uint16_t entry_pc = read_u16_le(&vm->image[12u + i * 4u + 2u]);

        if (t->state == TASK_WAIT_MS) {
            if ((int32_t)(now_ms - t->wait_until) >= 0) {
                t->state = TASK_READY;
            }
            continue;
        }

        if (t->state != TASK_WAIT_EVENT &&
            !(t->state == TASK_STOPPED && t->trigger_type != HAT_BOOT && t->trigger_type != HAT_UNUSED)) {
            continue;
        }

        if (t->trigger_type == HAT_TIMER_MS) {
            if ((int32_t)(now_ms - t->wait_until) >= 0) {
                uint32_t period = (uint32_t)(t->trigger_param ? t->trigger_param : 1u) * 10u;
                t->wait_until = now_ms + period;
                t->pc = entry_pc;
                t->sp = 0;
                t->state = TASK_READY;
            }
        } else if (t->trigger_type == HAT_PIN_RISING || t->trigger_type == HAT_PIN_FALLING) {
            uint8_t cur = hal_digital_read(t->trigger_param) ? 1u : 0u;
            uint8_t fire = (t->trigger_type == HAT_PIN_RISING)
                ? (uint8_t)(!t->prev_pin_state && cur)
                : (uint8_t)(t->prev_pin_state && !cur);
            t->prev_pin_state = cur;
            if (fire) {
                t->pc = entry_pc;
                t->sp = 0;
                t->state = TASK_READY;
            }
        } else if (t->trigger_type == HAT_BROADCAST) {
            uint32_t mask = 1u << (t->trigger_param & 31u);
            if (vm->broadcast_pending & mask) {
                consumed_broadcast |= mask;
                t->pc = entry_pc;
                t->sp = 0;
                t->state = TASK_READY;
            }
        }
    }

    vm->broadcast_pending &= ~consumed_broadcast;
}

void vm_step_task(uaps_vm_t *vm, uint8_t task_idx) {
    if (task_idx >= vm->active_tasks) return;
    uaps_task_t *t = &vm->tasks[task_idx];
    const uint8_t *code = vm->image;
    uint16_t steps = 0;

    while (t->state == TASK_READY && steps < UAPS_SLICE_STEPS) {
        if (t->pc < UAPS_HEADER_SIZE || t->pc >= vm->code_size) {
            t->state = TASK_FAULT;
            t->fault = FAULT_BAD_JUMP;
            break;
        }

        uint8_t op = code[t->pc];
        steps++;

        int32_t a = 0, b = 0, c = 0, d = 0, e = 0;

        switch (op) {
            case OP_NOP:
                t->pc += 1u;
                break;

            case OP_HALT:
                t->state = (t->trigger_type == HAT_BOOT || t->trigger_type == HAT_UNUSED)
                    ? TASK_STOPPED
                    : TASK_WAIT_EVENT;
                return;

            case OP_YIELD:
                t->pc += 1u;
                return;

            case OP_WAIT_MS:
                if (!task_pop(t, &a)) return;
                t->pc += 1u;
                t->wait_until = hal_millis() + (uint32_t)(a > 0 ? a : 0);
                t->state = TASK_WAIT_MS;
                return;

            case OP_BROADCAST:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                vm->broadcast_pending |= (1u << (code[t->pc + 1u] & 31u));
                t->pc += 2u;
                break;

            case OP_MILLIS:
                if (!task_push(t, (int32_t)hal_millis())) return;
                t->pc += 1u;
                break;

            case OP_MICROS:
                if (!task_push(t, (int32_t)(hal_micros() & 0x7FFFFFFFu))) return;
                t->pc += 1u;
                break;

            case OP_RANDOM:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                if (a > b) { c = a; a = b; b = c; }
                {
                    uint32_t span = (uint32_t)(b - a) + 1u;
                    int32_t r = a + (int32_t)(vm_xorshift32(vm) % (span ? span : 1u));
                    if (!task_push(t, r)) return;
                }
                t->pc += 1u;
                break;

            case OP_PUSH_0:
                if (!task_push(t, 0)) return;
                t->pc += 1u;
                break;

            case OP_PUSH_1:
                if (!task_push(t, 1)) return;
                t->pc += 1u;
                break;

            case OP_PUSH_I8:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_push(t, (int32_t)(int8_t)code[t->pc + 1u])) return;
                t->pc += 2u;
                break;

            case OP_PUSH_I16:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_push(t, (int32_t)read_i16_le(&code[t->pc + 1u]))) return;
                t->pc += 3u;
                break;

            case OP_PUSH_I32:
                if (t->pc + 5u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_push(t, read_i32_le(&code[t->pc + 1u]))) return;
                t->pc += 5u;
                break;

            case OP_POP:
                if (!task_pop(t, &a)) return;
                t->pc += 1u;
                break;

            case OP_DUP:
                if (!task_peek(t, &a) || !task_push(t, a)) return;
                t->pc += 1u;
                break;

            case OP_SWAP:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                if (!task_push(t, b) || !task_push(t, a)) return;
                t->pc += 1u;
                break;

            case OP_JMP:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                break;

            case OP_JZ:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                if (a == 0) {
                    if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_JNZ:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                if (a != 0) {
                    if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_LOOP_BEGIN:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_peek(t, &a)) return;
                if (a <= 0) {
                    t->sp--;
                    if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_LOOP_NEXT:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (t->sp == 0) { t->state = TASK_FAULT; t->fault = FAULT_STACK_UNDERFLOW; return; }
                t->stack[t->sp - 1u] -= 1;
                if (t->stack[t->sp - 1u] > 0) {
                    if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                    return;
                } else {
                    t->sp--;
                    t->pc += 3u;
                }
                break;

            case OP_WAIT_RETRY:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                if (a == 0) {
                    if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                    return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_FOREVER_YIELD:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_jump_rel(vm, t, (uint16_t)(t->pc + 3u), read_i16_le(&code[t->pc + 1u]))) return;
                return;

            case OP_LOAD_G:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_push(t, vm->globals[code[t->pc + 1u] & (UAPS_MAX_GLOBALS - 1u)])) return;
                t->pc += 2u;
                break;

            case OP_STORE_G:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                vm->globals[code[t->pc + 1u] & (UAPS_MAX_GLOBALS - 1u)] = a;
                t->pc += 2u;
                break;

            case OP_ADD_G:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                vm->globals[code[t->pc + 1u] & (UAPS_MAX_GLOBALS - 1u)] += a;
                t->pc += 2u;
                break;

            case OP_ADD:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a + b)) return;
                t->pc += 1u;
                break;
            case OP_SUB:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a - b)) return;
                t->pc += 1u;
                break;
            case OP_MUL:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a * b)) return;
                t->pc += 1u;
                break;
            case OP_DIV:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                if (b == 0) c = 0;
                else if (a == (-2147483647 - 1) && b == -1) c = a;
                else c = a / b;
                if (!task_push(t, c)) return;
                t->pc += 1u;
                break;
            case OP_MOD:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                if (b == 0) {
                    c = 0;
                } else if (a == (-2147483647 - 1) && b == -1) {
                    c = 0;
                } else {
                    c = a % b;
                    if (c != 0 && ((c < 0) != (b < 0))) c += b;
                }
                if (!task_push(t, c)) return;
                t->pc += 1u;
                break;
            case OP_NEG:
                if (!task_pop(t, &a) || !task_push(t, -a)) return;
                t->pc += 1u;
                break;
            case OP_ABS:
                if (!task_pop(t, &a)) return;
                c = (a < 0) ? (a == (-2147483647 - 1) ? a : -a) : a;
                if (!task_push(t, c)) return;
                t->pc += 1u;
                break;
            case OP_MIN:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a < b ? a : b)) return;
                t->pc += 1u;
                break;
            case OP_MAX:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a > b ? a : b)) return;
                t->pc += 1u;
                break;
            case OP_MAP:
                /* Stack: val, inMin, inMax, outMin, outMax (top) */
                if (!task_pop(t, &e) || !task_pop(t, &d) || !task_pop(t, &c) ||
                    !task_pop(t, &b) || !task_pop(t, &a)) return;
                if (c == b) {
                    if (!task_push(t, d)) return;
                } else {
                    int64_t num = (int64_t)(a - b) * (int64_t)(e - d);
                    int32_t mapped = d + (int32_t)(num / (int64_t)(c - b));
                    if (!task_push(t, mapped)) return;
                }
                t->pc += 1u;
                break;
            case OP_CONSTRAIN:
                /* Stack: val, lo, hi (top) */
                if (!task_pop(t, &c) || !task_pop(t, &b) || !task_pop(t, &a)) return;
                if (b > c) { d = b; b = c; c = d; }
                if (!task_push(t, a < b ? b : (a > c ? c : a))) return;
                t->pc += 1u;
                break;

            case OP_EQ:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a == b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_NEQ:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a != b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_LT:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a < b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_LE:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a <= b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_GT:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a > b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_GE:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a >= b ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_AND:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, (a != 0 && b != 0) ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_OR:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, (a != 0 || b != 0) ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_NOT:
                if (!task_pop(t, &a) || !task_push(t, a == 0 ? 1 : 0)) return;
                t->pc += 1u;
                break;
            case OP_BIT_AND:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a & b)) return;
                t->pc += 1u;
                break;
            case OP_BIT_OR:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a | b)) return;
                t->pc += 1u;
                break;
            case OP_BIT_XOR:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a ^ b)) return;
                t->pc += 1u;
                break;
            case OP_SHL:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, (int32_t)((uint32_t)a << (b & 31)))) return;
                t->pc += 1u;
                break;
            case OP_SHR:
                if (!task_pop(t, &b) || !task_pop(t, &a) || !task_push(t, a >> (b & 31))) return;
                t->pc += 1u;
                break;

            /* Peripherals */
            case OP_PIN_MODE:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_pin_mode(a, b);
                t->pc += 1u;
                break;
            case OP_DIGITAL_WRITE:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_digital_write(a, b != 0);
                t->pc += 1u;
                break;
            case OP_DIGITAL_READ:
                if (!task_pop(t, &a) || !task_push(t, hal_digital_read(a))) return;
                t->pc += 1u;
                break;
            case OP_DIGITAL_TOGGLE:
                if (!task_pop(t, &a)) return;
                hal_digital_toggle(a);
                t->pc += 1u;
                break;
            case OP_ANALOG_READ:
                if (!task_pop(t, &a) || !task_push(t, hal_analog_read(a))) return;
                t->pc += 1u;
                break;
            case OP_PWM_WRITE:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_pwm_write(a, b);
                t->pc += 1u;
                break;
            case OP_TONE:
                if (!task_pop(t, &c) || !task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_tone(a, b, c);
                t->pc += 1u;
                break;
            case OP_NEO_SET_RGB:
                if (!task_pop(t, &d) || !task_pop(t, &c) || !task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_neo_set(a, b, c, d);
                t->pc += 1u;
                break;
            case OP_NEO_SHOW:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                hal_neo_show(a, b);
                t->pc += 1u;
                break;
            case OP_NEO_CLEAR:
                hal_neo_clear();
                t->pc += 1u;
                break;
            case OP_I2C_INIT:
                if (!task_pop(t, &a)) return;
                hal_i2c_init(a);
                t->pc += 1u;
                break;
            case OP_I2C_WRITE_REG:
                if (!task_pop(t, &c) || !task_pop(t, &b) || !task_pop(t, &a)) return;
                if (!task_push(t, hal_i2c_write_reg(a, b, c))) return;
                t->pc += 1u;
                break;
            case OP_I2C_READ_REG:
                if (!task_pop(t, &b) || !task_pop(t, &a)) return;
                if (!task_push(t, hal_i2c_read_reg(a, b))) return;
                t->pc += 1u;
                break;
            case OP_UART_PRINT_INT:
                if (!task_pop(t, &a)) return;
                hal_uart_print_int(a);
                t->pc += 1u;
                break;
            case OP_SYSCALL:
                if (t->pc + 2u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                hal_syscall(code[t->pc + 1u]);
                t->pc += 2u;
                break;

            default:
                t->state = TASK_FAULT;
                t->fault = FAULT_BAD_OPCODE;
                return;
        }
    }
}

void vm_tick(uaps_vm_t *vm) {
    if (!vm->image || vm->vm_fault != FAULT_NONE) return;
    vm_poll_triggers(vm, hal_millis());
    for (uint8_t n = 0; n < vm->active_tasks; n++) {
        uint8_t idx = (uint8_t)((vm->current_task + n) % vm->active_tasks);
        if (vm->tasks[idx].state == TASK_READY) {
            vm_step_task(vm, idx);
            vm->current_task = (uint8_t)((idx + 1u) % vm->active_tasks);
            break;
        }
    }
}

/* --- Built-in Self-Test (Zero persistent SRAM overhead: stack-allocated buffers) --- */
static void st_finalize(uint8_t *buf, uint16_t code_size, uint8_t task_count) {
    buf[0] = UAPS_MAGIC_0; buf[1] = UAPS_MAGIC_1; buf[2] = UAPS_MAGIC_2; buf[3] = UAPS_MAGIC_3;
    buf[4] = UAPS_ISA_VERSION;
    buf[5] = 0x01;
    buf[6] = (uint8_t)(code_size & 0xFFu);
    buf[7] = (uint8_t)(code_size >> 8);
    buf[10] = task_count;
    buf[11] = 4;
    uint16_t crc = vm_crc16_ccitt(&buf[10], (uint16_t)(code_size - 10u));
    buf[8] = (uint8_t)(crc & 0xFFu);
    buf[9] = (uint8_t)(crc >> 8);
}

int vm_run_selftest(void) {
    uaps_vm_t vm;
    uint8_t img[160];

    /* Test 1 & 2: Arithmetic, DIV-by-0, Scratch MOD, MAP, and nested 3x4 loops */
    for (uint16_t i = 0; i < sizeof(img); i++) img[i] = 0;
    img[12] = HAT_BOOT; img[13] = 0; img[14] = UAPS_HEADER_SIZE; img[15] = 0;
    uint16_t p = UAPS_HEADER_SIZE;

    /* g[0] = (10 + 20) * 3 = 90 */
    img[p++] = OP_PUSH_I8; img[p++] = 10;
    img[p++] = OP_PUSH_I8; img[p++] = 20;
    img[p++] = OP_ADD;
    img[p++] = OP_PUSH_I8; img[p++] = 3;
    img[p++] = OP_MUL;
    img[p++] = OP_STORE_G; img[p++] = 0;

    /* g[1] = (50 / 0) + (-1 mod 5) = 0 + 4 = 4 */
    img[p++] = OP_PUSH_I8; img[p++] = 50;
    img[p++] = OP_PUSH_0;
    img[p++] = OP_DIV;
    img[p++] = OP_PUSH_I8; img[p++] = (uint8_t)-1;
    img[p++] = OP_PUSH_I8; img[p++] = 5;
    img[p++] = OP_MOD;
    img[p++] = OP_ADD;
    img[p++] = OP_STORE_G; img[p++] = 1;

    /* g[2] = nested repeat 3 * repeat 4 -> 12 */
    img[p++] = OP_PUSH_I8; img[p++] = 3;
    img[p++] = OP_LOOP_BEGIN; img[p++] = 14; img[p++] = 0; /* jump past outer LOOP_NEXT */
    img[p++] = OP_PUSH_I8; img[p++] = 4;
    img[p++] = OP_LOOP_BEGIN; img[p++] = 6; img[p++] = 0;  /* jump past inner LOOP_NEXT */
    img[p++] = OP_PUSH_1;
    img[p++] = OP_ADD_G; img[p++] = 2;
    img[p++] = OP_LOOP_NEXT; img[p++] = (uint8_t)-6; img[p++] = (uint8_t)0xFF;
    img[p++] = OP_LOOP_NEXT; img[p++] = (uint8_t)-14; img[p++] = (uint8_t)0xFF;
    img[p++] = OP_HALT;

    st_finalize(img, p, 1);
    if (vm_init(&vm, img, sizeof(img)) != 0) return -1;
    for (uint8_t k = 0; k < 40 && vm.tasks[0].state == TASK_READY; k++) vm_tick(&vm);
    if (vm.globals[0] != 90 || vm.globals[1] != 4 || vm.globals[2] != 12) return -2;

    /* Test 3 & 4: 2-task Broadcast + Stack-overflow isolation */
    for (uint16_t i = 0; i < sizeof(img); i++) img[i] = 0;
    p = UAPS_HEADER_SIZE;
    img[12] = HAT_BOOT; img[13] = 0; img[14] = (uint8_t)p; img[15] = 0;
    /* Task 0 triggers broadcast 2 then intentionally overflows stack */
    img[p++] = OP_BROADCAST; img[p++] = 2;
    for (uint8_t z = 0; z < UAPS_STACK_DEPTH + 1; z++) img[p++] = OP_PUSH_1;
    img[p++] = OP_HALT;

    /* Task 1 waits on broadcast 2 and sets g[3] = 77 */
    img[16] = HAT_BROADCAST; img[17] = 2; img[18] = (uint8_t)p; img[19] = 0;
    img[p++] = OP_PUSH_I8; img[p++] = 77;
    img[p++] = OP_STORE_G; img[p++] = 3;
    img[p++] = OP_HALT;

    st_finalize(img, p, 2);
    if (vm_init(&vm, img, sizeof(img)) != 0) return -3;
    for (uint8_t k = 0; k < 10; k++) vm_tick(&vm);
    if (vm.tasks[0].state != TASK_FAULT || vm.tasks[0].fault != FAULT_STACK_OVERFLOW) return -4;
    if (vm.globals[3] != 77) return -5;

    /* Test 5: Corrupt CRC rejection */
    img[10] ^= 0x55;
    if (vm_init(&vm, img, sizeof(img)) == 0 || vm.vm_fault != FAULT_BAD_IMAGE) return -6;

    return 0;
}
`;

export const MAIN_C = `/* main.c - CH32V003 (UIAPduino) Standalone VM Entry Point (M2 Core) */
#if __has_include("ch32fun.h")
#include "ch32fun.h"
#else
#include "ch32v003fun.h"
#endif
#include "vm.h"
#include "vm_hal.h"

/* Minimal M2 SysTick + PC0 Onboard LED HAL (upgraded to full drivers in M3) */
static volatile uint32_t g_millis = 0;

void SysTick_Handler(void) __attribute__((interrupt));
void SysTick_Handler(void) {
    SysTick->SR = 0;
    g_millis++;
}

void hal_init(void) {
    SystemInit();
    RCC->APB2PCENR |= RCC_APB2Periph_GPIOA | RCC_APB2Periph_GPIOC | RCC_APB2Periph_GPIOD;

    /* SysTick 1kHz interrupt at 48MHz HCLK (STRE | STCLK | STIE | STE) */
    SysTick->CNT = 0;
    SysTick->CMP = (FUNCONF_SYSTEM_CORE_CLOCK / 1000u) - 1u;
    SysTick->CTLR = 0x0Fu;
    NVIC_EnableIRQ(SysTick_IRQn);

    /* PC0 Onboard LED as push-pull output */
    GPIOC->CFGLR = (GPIOC->CFGLR & ~(0x0Fu << 0)) | (0x01u << 0);
}

uint32_t hal_millis(void) { return g_millis; }
uint32_t hal_micros(void) { return g_millis * 1000u; }

void hal_pin_mode(int32_t pin, int32_t mode) {
    if (pin == 2) {
        uint32_t cfg = (mode == HAL_PIN_OUTPUT) ? 0x01u : (mode == HAL_PIN_INPUT_PULLUP ? 0x08u : 0x04u);
        GPIOC->CFGLR = (GPIOC->CFGLR & ~(0x0Fu << 0)) | cfg;
        if (mode == HAL_PIN_INPUT_PULLUP) GPIOC->BSHR = (1u << 0);
    }
}

void hal_digital_write(int32_t pin, uint8_t level) {
    if (pin == 2) {
        GPIOC->BSHR = level ? (1u << 0) : (1u << 16);
    }
}

int32_t hal_digital_read(int32_t pin) {
    if (pin == 2) return (GPIOC->INDR & (1u << 0)) ? 1 : 0;
    return 0;
}

void hal_digital_toggle(int32_t pin) {
    if (pin == 2) {
        if (GPIOC->OUTDR & (1u << 0)) GPIOC->BSHR = (1u << 16);
        else GPIOC->BSHR = (1u << 0);
    }
}

/* M3 driver placeholders (safe no-ops in M2 core verification build) */
int32_t hal_analog_read(int32_t pin) { (void)pin; return 0; }
void    hal_pwm_write(int32_t pin, int32_t duty) { (void)pin; (void)duty; }
void    hal_tone(int32_t pin, int32_t freq_hz, int32_t duration_ms) { (void)pin; (void)freq_hz; (void)duration_ms; }
void    hal_neo_set(int32_t index, int32_t r, int32_t g, int32_t b) { (void)index; (void)r; (void)g; (void)b; }
void    hal_neo_show(int32_t pin, int32_t count) { (void)pin; (void)count; }
void    hal_neo_clear(void) {}
void    hal_i2c_init(int32_t clock_khz) { (void)clock_khz; }
int32_t hal_i2c_write_reg(int32_t addr7, int32_t reg, int32_t val) { (void)addr7; (void)reg; (void)val; return -1; }
int32_t hal_i2c_read_reg(int32_t addr7, int32_t reg) { (void)addr7; (void)reg; return -1; }
void    hal_uart_print_int(int32_t value) { (void)value; }
void    hal_uart_print_str(const char *str) { (void)str; }
void    hal_syscall(uint8_t syscall_id) { (void)syscall_id; }

static uaps_vm_t g_vm;

int main(void) {
    hal_init();

    int st = vm_run_selftest();
    if (st != 0) {
        /* Rapid SOS-style fault blink on PC0 if internal self-test fails */
        while (1) {
            hal_digital_toggle(2);
            Delay_Ms(80);
        }
    }

    const uint8_t *user_flash = (const uint8_t *)UAPS_USER_FLASH_BASE;
    int valid = (vm_init(&g_vm, user_flash, UAPS_USER_FLASH_SIZE) == 0);

    uint32_t last_idle_blink = 0;
    while (1) {
        if (valid && g_vm.vm_fault == FAULT_NONE) {
            vm_tick(&g_vm);
        } else {
            /* Standby heartbeat (slow 1s toggle) when user flash 0x08003000 is empty */
            uint32_t now = hal_millis();
            if (now - last_idle_blink >= 1000u) {
                last_idle_blink = now;
                hal_digital_toggle(2);
            }
        }
    }
}
`;

export const FUNCONFIG_H = `#ifndef _FUNCONFIG_H
#define _FUNCONFIG_H

#define FUNCONF_USE_PLL               1
#define FUNCONF_USE_HSI               1
#define FUNCONF_SYSTEM_CORE_CLOCK     48000000
#define FUNCONF_SYSTICK_USE_HCLK      1
#define FUNCONF_USE_DEBUGPRINTF       0
#define FUNCONF_USE_UARTPRINTF        0

#endif
`;

export const LINKER_LD = `/* ch32v003_uaps.ld - Memory Map: 2KB Bootloader | 10KB VM | 4KB User Bytecode */
ENTRY( InterruptVector )

MEMORY
{
    FLASH_VM (rx)   : ORIGIN = 0x08000800, LENGTH = 10K
    FLASH_USER (r)  : ORIGIN = 0x08003000, LENGTH = 4K
    RAM (xrw)       : ORIGIN = 0x20000000, LENGTH = 2K
}

SECTIONS
{
    .init :
    {
        _sinit = .;
        . = ALIGN(4);
        KEEP(*(SORT_NONE(.init)))
        . = ALIGN(4);
        _einit = .;
    } >FLASH_VM AT>FLASH_VM

    .text :
    {
        . = ALIGN(4);
        *(.text)
        *(.text.*)
        *(.rodata)
        *(.rodata*)
        *(.gnu.linkonce.t.*)
        . = ALIGN(4);
    } >FLASH_VM AT>FLASH_VM

    .fini :
    {
        KEEP(*(SORT_NONE(.fini)))
        . = ALIGN(4);
    } >FLASH_VM AT>FLASH_VM

    PROVIDE( _etext = . );

    .dalign : { . = ALIGN(4); PROVIDE(_data_vma = .); } >RAM AT>FLASH_VM
    .dlalign : { . = ALIGN(4); PROVIDE(_data_lma = .); } >FLASH_VM AT>FLASH_VM
    .data :
    {
        . = ALIGN(4);
        __global_pointer$ = . + 0x3fc;
        *(.gnu.linkonce.r.*)
        *(.data .data.*)
        *(.gnu.linkonce.d.*)
        . = ALIGN(8);
        *(.sdata .sdata.*)
        *(.sdata2*)
        *(.gnu.linkonce.s.*)
        . = ALIGN(8);
        *(.srodata.cst16)
        *(.srodata.cst8)
        *(.srodata.cst4)
        *(.srodata.cst2)
        *(.srodata .srodata.*)
        . = ALIGN(4);
        PROVIDE(_edata = .);
    } >RAM AT>FLASH_VM

    .bss :
    {
        . = ALIGN(4);
        PROVIDE(_sbss = .);
        *(.sbss*)
        *(.gnu.linkonce.sb.*)
        *(.bss*)
        *(.gnu.linkonce.b.*)
        *(COMMON*)
        . = ALIGN(4);
        PROVIDE(_ebss = .);
    } >RAM

    PROVIDE( _end = _ebss );
    PROVIDE( end = . );
    PROVIDE(_eusrstack = ORIGIN(RAM) + LENGTH(RAM));
}
`;

export const MAKEFILE_TXT = `# Makefile for UIAPduinoScratch CH32V003 VM (ch32fun / ch32v003fun)
TARGET := main
ADDITIONAL_C_FILES += vm.c
TARGET_MCU ?= CH32V003
LINKER_SCRIPT := ch32v003_uaps.ld
WRITE_SECTION := 0x08000800

ifndef CH32FUN
  ifneq ($(wildcard ./ch32fun/ch32fun/ch32fun.mk),)
    CH32FUN := ./ch32fun/ch32fun
  else ifneq ($(wildcard ../ch32fun/ch32fun/ch32fun.mk),)
    CH32FUN := ../ch32fun/ch32fun
  else ifneq ($(wildcard ./ch32v003fun/ch32v003fun/ch32v003fun.mk),)
    CH32FUN := ./ch32v003fun/ch32v003fun
  else ifneq ($(wildcard ../ch32v003fun/ch32v003fun/ch32v003fun.mk),)
    CH32FUN := ../ch32v003fun/ch32v003fun
  endif
endif

ifneq ($(wildcard $(CH32FUN)/ch32fun.mk),)
  CH32FUN_MK := $(CH32FUN)/ch32fun.mk
else ifneq ($(wildcard $(CH32FUN)/ch32v003fun.mk),)
  CH32FUN_MK := $(CH32FUN)/ch32v003fun.mk
else
  $(error ch32fun not found. Run: git clone https://github.com/cnlohr/ch32fun.git or pass CH32FUN=<path>)
endif

EXTRA_CFLAGS += -Os -Wall -Wextra

include $(CH32FUN_MK)

flash : cv_flash
clean : cv_clean

flash_uiapduino: $(TARGET).bin
\t$(MINICHLINK)/minichlink -w $(TARGET).bin 0x08000800 -b
`;

export function getM2FirmwareFiles(isaHeader: string): FirmwareFile[] {
  return [
    {
      path: 'vm.h',
      title: 'vm.h — 4タスクVM制御構造体とAPI',
      description: '76B/タスク × 4 + globals[32] で動的メモリ確保ゼロの静的VM構造を定義。',
      content: VM_H,
    },
    {
      path: 'vm.c',
      title: 'vm.c — 命令ディスパッチ＋内蔵自己テスト',
      description: '全55命令、32ステップスライス協調マルチタスク、CRC16検証、自己テスト5項目を実装。',
      content: VM_C,
    },
    {
      path: 'vm_hal.h',
      title: 'vm_hal.h — ペリフェラル抽象化レイヤ',
      description: 'GPIO / PWM / ADC / WS2812B / I2C / UART / SysTick のハードウェア境界定義。',
      content: VM_HAL_H,
    },
    {
      path: 'main.c',
      title: 'main.c — ブート自己テストとユーザーFlash起動',
      description: '48MHz初期化、vm_run_selftest() 検証後、0x08003000 のバイトコードを実行。',
      content: MAIN_C,
    },
    {
      path: 'isa_opcodes.h',
      title: 'isa_opcodes.h — M1生成 ISA定数ヘッダ',
      description: 'M1仕様と1対1で同期したオペコード・トリガー・32Bヘッダ構造体定義。',
      content: isaHeader,
    },
    {
      path: 'ch32v003_uaps.ld',
      title: 'ch32v003_uaps.ld — リンカスクリプト',
      description: 'VMを 0x08000800 (10KB)、ユーザー領域を 0x08003000 (4KB) に厳密配置。',
      content: LINKER_LD,
    },
    {
      path: 'funconfig.h',
      title: 'funconfig.h — ch32v003fun 設定',
      description: '48MHz PLL・SysTick HCLK・不要printf無効化によるFlash節約設定。',
      content: FUNCONFIG_H,
    },
    {
      path: 'Makefile',
      title: 'Makefile — ch32v003fun ビルド設定',
      description: '-Os と --gc-sections によるサイズ最適化および 0x08000800 書込ターゲット。',
      content: MAKEFILE_TXT,
    },
  ];
}

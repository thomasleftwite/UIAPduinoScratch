/* vm.c - UAPS-ISA v1.0 Bytecode VM Core + Built-in Self-Test */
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

static int pop_pair(uaps_task_t *task, int32_t *left, int32_t *right) {
    return task_pop(task, right) && task_pop(task, left);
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

static int task_jump_rel(uaps_vm_t *vm, uaps_task_t *t) {
    int16_t offset = read_i16_le(&vm->image[t->pc + 1u]);
    int32_t target = (int32_t)t->pc + 3 + offset;
    if (target < (int32_t)UAPS_HEADER_SIZE || target >= (int32_t)vm->code_size) {
        t->state = TASK_FAULT;
        t->fault = FAULT_BAD_JUMP;
        return 0;
    }
    t->pc = (uint16_t)target;
    return 1;
}

UAPS_EARLY_FN uint16_t vm_crc16_ccitt(const uint8_t *data, uint16_t len) {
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
#ifdef UAPS_KEYBOARD
    if (image[5] & ~UAPS_HID_IMAGE_FLAGS) return -1;
#ifdef UAPS_SPI
    if ((image[5] & UAPS_SPI_IMAGE_FLAG) && image[UAPS_SPI_IMAGE_OFFSET] != UAPS_SPI_IMAGE_MARKER) return -1;
#endif
#endif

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

__attribute__((noinline)) void vm_poll_triggers(uaps_vm_t *vm, uint32_t now_ms) {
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

#ifdef UAPS_HID
/* OP_MAP needs only the low 32 quotient bits. Keep libgcc's large 64-bit
 * divider out of the 12 KiB build. |den| <= 2^31 so rem fits uint32_t. */
static int32_t map_quotient(int64_t num, int32_t den) {
    uint64_t bits = num < 0 ? 0u - (uint64_t)num : (uint64_t)num;
    uint32_t divisor = den < 0 ? 0u - (uint32_t)den : (uint32_t)den;
    uint32_t rem = 0, q = 0;
    for (int i = 0; i < 64; ++i) {
        rem = (rem << 1) | (uint32_t)(bits >> 63);
        bits <<= 1;
        q <<= 1;
        if (rem >= divisor) { rem -= divisor; q++; }
    }
    return (int32_t)((num < 0) != (den < 0) ? 0u - q : q);
}
#else
#define map_quotient(num, den) ((int32_t)((num) / (int64_t)(den)))
#endif

#ifdef UAPS_HID
/* A WS2812 frame masks interrupts. Bound bursts across all VM tasks so the
 * software USB interface has time to receive control packets between frames. */
#define NEO_USB_GAP_US 4000u
static uint32_t last_neo_end_us;

static int neo_bus_ready(void) {
    return (uint32_t)(hal_micros() - last_neo_end_us) >= NEO_USB_GAP_US;
}
#endif

#ifdef UAPS_SPI
__attribute__((optimize("no-jump-tables")))
#endif
__attribute__((noinline)) void vm_step_task(uaps_vm_t *vm, uint8_t task_idx) {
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
                if (!pop_pair(t, &a, &b)) return;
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
                if (!pop_pair(t, &a, &b)) return;
                if (!task_push(t, b) || !task_push(t, a)) return;
                t->pc += 1u;
                break;

            case OP_JMP:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_jump_rel(vm, t)) return;
                break;

            case OP_JZ:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                if (a == 0) {
                    if (!task_jump_rel(vm, t)) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_JNZ:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_pop(t, &a)) return;
                if (a != 0) {
                    if (!task_jump_rel(vm, t)) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_LOOP_BEGIN:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_peek(t, &a)) return;
                if (a <= 0) {
                    t->sp--;
                    if (!task_jump_rel(vm, t)) return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_LOOP_NEXT:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (t->sp == 0) { t->state = TASK_FAULT; t->fault = FAULT_STACK_UNDERFLOW; return; }
                t->stack[t->sp - 1u] -= 1;
                if (t->stack[t->sp - 1u] > 0) {
                    if (!task_jump_rel(vm, t)) return;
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
                    if (!task_jump_rel(vm, t)) return;
                    return;
                } else {
                    t->pc += 3u;
                }
                break;

            case OP_FOREVER_YIELD:
                if (t->pc + 3u > vm->code_size) { t->state = TASK_FAULT; t->fault = FAULT_BAD_JUMP; return; }
                if (!task_jump_rel(vm, t)) return;
                return;

            case OP_LOAD_G:
            case OP_STORE_G:
            case OP_ADD_G: {
                if (t->pc + 2u > vm->code_size) {
                    t->state = TASK_FAULT;
                    t->fault = FAULT_BAD_JUMP;
                    return;
                }
                int32_t *slot = &vm->globals[code[t->pc + 1u] & (UAPS_MAX_GLOBALS - 1u)];
                if (op == OP_LOAD_G) {
                    if (!task_push(t, *slot)) return;
                } else {
                    if (!task_pop(t, &a)) return;
                    if (op == OP_STORE_G) *slot = a;
                    else *slot += a;
                }
                t->pc += 2u;
                break;
            }
            case OP_DIV:
            case OP_MOD:
            case OP_ADD:
            case OP_SUB:
            case OP_MUL:
            case OP_MIN:
            case OP_MAX:
            case OP_EQ:
            case OP_NEQ:
            case OP_LT:
            case OP_LE:
            case OP_GT:
            case OP_GE:
            case OP_AND:
            case OP_OR:
            case OP_BIT_AND:
            case OP_BIT_OR:
            case OP_BIT_XOR:
            case OP_SHL:
            case OP_SHR:
                if (!pop_pair(t, &a, &b)) return;
                switch (op) {
                    case OP_DIV:
                        if (b == 0) c = 0;
                        else if (a == INT32_MIN && b == -1) c = a;
                        else c = a / b;
                        break;
                    case OP_MOD:
                        if (b == 0 || (a == INT32_MIN && b == -1)) c = 0;
                        else {
                            c = a % b;
                            if (c != 0 && ((c < 0) != (b < 0))) c += b;
                        }
                        break;
                    case OP_ADD: c = a + b; break;
                    case OP_SUB: c = a - b; break;
                    case OP_MUL: c = a * b; break;
                    case OP_MIN: c = a < b ? a : b; break;
                    case OP_MAX: c = a > b ? a : b; break;
                    case OP_EQ: c = a == b ? 1 : 0; break;
                    case OP_NEQ: c = a != b ? 1 : 0; break;
                    case OP_LT: c = a < b ? 1 : 0; break;
                    case OP_LE: c = a <= b ? 1 : 0; break;
                    case OP_GT: c = a > b ? 1 : 0; break;
                    case OP_GE: c = a >= b ? 1 : 0; break;
                    case OP_AND: c = (a != 0 && b != 0) ? 1 : 0; break;
                    case OP_OR: c = (a != 0 || b != 0) ? 1 : 0; break;
                    case OP_BIT_AND: c = a & b; break;
                    case OP_BIT_OR: c = a | b; break;
                    case OP_BIT_XOR: c = a ^ b; break;
                    case OP_SHL: c = (int32_t)((uint32_t)a << (b & 31)); break;
                    case OP_SHR: c = a >> (b & 31); break;
                    default: return;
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
            case OP_MAP:
                /* Stack: val, inMin, inMax, outMin, outMax (top) */
                if (!task_pop(t, &e) || !task_pop(t, &d) || !task_pop(t, &c) ||
                    !pop_pair(t, &a, &b)) return;
                if (c == b) {
                    if (!task_push(t, d)) return;
                } else {
                    int64_t num = (int64_t)(a - b) * (int64_t)(e - d);
                    int32_t mapped = d + map_quotient(num, c - b);
                    if (!task_push(t, mapped)) return;
                }
                t->pc += 1u;
                break;
            case OP_CONSTRAIN:
                /* Stack: val, lo, hi (top) */
                if (!task_pop(t, &c) || !pop_pair(t, &a, &b)) return;
                if (b > c) { d = b; b = c; c = d; }
                if (!task_push(t, a < b ? b : (a > c ? c : a))) return;
                t->pc += 1u;
                break;

            case OP_NOT:
                if (!task_pop(t, &a) || !task_push(t, a == 0 ? 1 : 0)) return;
                t->pc += 1u;
                break;

            /* Peripherals */
            case OP_PIN_MODE:
                if (!pop_pair(t, &a, &b)) return;
                hal_pin_mode(a, b);
                t->pc += 1u;
                break;
            case OP_DIGITAL_WRITE:
                if (!pop_pair(t, &a, &b)) return;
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
                if (!pop_pair(t, &a, &b)) return;
                hal_pwm_write(a, b);
                t->pc += 1u;
                break;
            case OP_TONE:
                if (!task_pop(t, &c) || !pop_pair(t, &a, &b)) return;
                hal_tone(a, b, c);
                t->pc += 1u;
#ifdef UAPS_BUZZER
                if (c > 0) {
                    t->wait_until = hal_millis() + (uint32_t)c;
                    t->state = TASK_WAIT_MS;
                    return;
                }
#endif
                break;
            case OP_NEO_SET_RGB:
                if (!task_pop(t, &d) || !task_pop(t, &c) || !pop_pair(t, &a, &b)) return;
                hal_neo_set(a, b, c, d);
                t->pc += 1u;
                break;
            case OP_NEO_SHOW:
#ifdef UAPS_HID
                if (!neo_bus_ready()) return;
#endif
                if (!pop_pair(t, &a, &b)) return;
                hal_neo_show(a, b);
                t->pc += 1u;
#ifdef UAPS_HID
                last_neo_end_us = hal_micros();
                return;
#else
                break;
#endif
            case OP_NEO_CLEAR:
#ifdef UAPS_HID
                if (!neo_bus_ready()) return;
#endif
                hal_neo_clear();
                t->pc += 1u;
#ifdef UAPS_HID
                last_neo_end_us = hal_micros();
                return;
#else
                break;
#endif
            case OP_I2C_INIT:
                if (!task_pop(t, &a)) return;
                hal_i2c_init(a);
                t->pc += 1u;
                break;
            case OP_I2C_WRITE_REG:
                if (!task_pop(t, &c) || !pop_pair(t, &a, &b)) return;
                if (!task_push(t, hal_i2c_write_reg(a, b, c))) return;
                t->pc += 1u;
                break;
            case OP_I2C_READ_REG:
                if (!pop_pair(t, &a, &b)) return;
                if (!task_push(t, hal_i2c_read_reg(a, b))) return;
                t->pc += 1u;
                break;
            case OP_UART_PRINT_INT:
                if (!task_pop(t, &a)) return;
                hal_uart_print_int(a);
                t->pc += 1u;
                break;
#ifdef UAPS_SERVO
            case OP_SERVO:
                if (!pop_pair(t, &a, &b)) return;
                hal_servo(a, b);
                t->pc += 1u;
                break;
            case OP_SERVO_US:
                if (!pop_pair(t, &a, &b)) return;
                hal_servo_us(a, b);
                t->pc += 1u;
                break;
#endif
#ifdef UAPS_SONAR
            case OP_SONAR_INIT:
                if (!pop_pair(t, &a, &b)) return;
                hal_sonar_init(a, b);
                t->pc += 1u;
                break;
            case OP_SONAR_CM:
                a = hal_sonar_cm(task_idx);
                if (a == HAL_SONAR_PENDING || !task_push(t, a)) return;
                t->pc += 1u;
                break;
#endif
#ifdef UAPS_KEYBOARD
            case OP_KEY_TAP:
                if (!pop_pair(t, &a, &b)) return;
                if (!hal_key_tap((uint8_t)a, (uint8_t)b)) {
                    task_push(t, a);
                    task_push(t, b);
                    return;
                }
                t->pc += 1u;
                return;
#endif
#ifdef UAPS_MOUSE
            case OP_MOUSE_MOVE:
            case OP_MOUSE_ACTION:
                if (op == OP_MOUSE_ACTION && t->pc + 2u > vm->code_size) {
                    t->state = TASK_FAULT;
                    t->fault = FAULT_BAD_JUMP;
                    return;
                }
                if (!pop_pair(t, &a, &b)) return;
                if (!hal_mouse_action(op == OP_MOUSE_ACTION ? code[t->pc + 1u] : 0, a, b)) {
                    task_push(t, a);
                    task_push(t, b);
                    return;
                }
                t->pc += op == OP_MOUSE_ACTION ? 2u : 1u;
                return;
#endif
#ifdef UAPS_SPI
            case OP_SPI_INIT:
                if (!pop_pair(t, &a, &b)) return;
                hal_spi_init(a, b);
                ++t->pc;
                break;
            case OP_SPI_WRITE:
            case OP_SPI_READ:
                a = 255;
                if (op == OP_SPI_WRITE && !task_pop(t, &a)) return;
                a = hal_spi_exchange(a);
                if (op == OP_SPI_READ && !task_push(t, a)) return;
                ++t->pc;
                return;
#endif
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
#ifdef UAPS_SONAR
    /* Poll the active Echo before other tasks can run timing-critical outputs. */
    int owner = hal_sonar_active_task();
    if (owner >= 0) {
        vm_step_task(vm, (uint8_t)owner);
        return;
    }
#endif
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

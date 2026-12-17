/* vm_hal.h - UIAPduino (CH32V003) Hardware Abstraction Layer for UAPS VM */
#ifndef UAPS_VM_HAL_H
#define UAPS_VM_HAL_H

#include <stdint.h>

/* R18 fits by placing selected functions before the fixed startup vector. */
#ifdef UAPS_SPI
#define UAPS_EARLY_FN __attribute__((noinline, section(".uaps_early")))
#define UAPS_EARLY_USB __attribute__((section(".uaps_early.usb")))
#else
#define UAPS_EARLY_FN
#define UAPS_EARLY_USB __attribute__((section(".usb_late")))
#endif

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

#ifdef UAPS_BUZZER
void     hal_tone_poll(uint32_t now);
void     hal_tone_stop_all(void);
#endif
#ifdef UAPS_SERVO
void     hal_servo(int32_t pin, int32_t degrees);
void     hal_servo_us(int32_t pin, int32_t pulse_us);
void     hal_servo_stop_all(void);
#endif
#ifdef UAPS_SONAR
#define HAL_SONAR_PENDING (-2)
void    hal_sonar_reset(void);
void    hal_sonar_init(int32_t trig, int32_t echo);
int32_t hal_sonar_cm(uint8_t task);
int     hal_sonar_active_task(void);
#endif
#ifdef UAPS_KEYBOARD
int      hal_key_tap(uint8_t modifiers, uint8_t key);
#endif
#ifdef UAPS_MOUSE
int      hal_mouse_action(uint8_t action, int32_t x, int32_t y);
#endif
#ifdef UAPS_SPI
void     hal_spi_init(int32_t hz, int32_t mode);
int32_t  hal_spi_exchange(int32_t byte);
void     hal_spi_stop(void);
#endif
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

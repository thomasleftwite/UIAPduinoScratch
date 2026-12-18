/* hal_ch32v003.c - UIAPduino (CH32V003F4U6) Register-Level Drivers (M3)
 * Drivers: GPIO (12 protected-safe pins), TIM1/TIM2 PWM & Tone, 10-bit ADC1,
 *          Hardware I2C1 (PC1/PC2), 800kHz WS2812B NeoPixel, UART1 115200bps
 */
#include "ch32v003fun.h"
#include "isa_opcodes.h"
#include "vm_hal.h"

#define ADC_NONE 0xFFu
#define PWM_NONE 0xFFu

typedef struct {
    GPIO_TypeDef *port;
    uint8_t       pin_bit;
    uint8_t       adc_ch;
    uint8_t       pwm_id;   /* 0..3: TIM1_CH1..4, 4: TIM2_CH3, 0xFF: none */
} uaps_pin_hw_t;

/* Flash-resident (.rodata) pin map matching UIAPduino 20-pin standard layout.
 * PD1 (SWIO), PD3 (USB D+), PD4 (USB D-), PD5/PD6 (UART1) are intentionally excluded.
 */
static const uaps_pin_hw_t g_pin_map[12] = {
    { GPIOA, 1u, 1u,       1u       }, /* 0:  PA1 (D0/A1,  ADC_CH1, TIM1_CH2) */
    { GPIOA, 2u, 0u,       PWM_NONE }, /* 1:  PA2 (D1/A0,  ADC_CH0) */
    { GPIOC, 0u, ADC_NONE, 4u       }, /* 2:  PC0 (D2/LED, TIM2_CH3) */
    { GPIOC, 1u, ADC_NONE, PWM_NONE }, /* 3:  PC1 (D3,     I2C1_SDA) */
    { GPIOC, 2u, ADC_NONE, PWM_NONE }, /* 4:  PC2 (D4,     I2C1_SCL) */
    { GPIOC, 3u, ADC_NONE, 2u       }, /* 5:  PC3 (D5,     TIM1_CH3) */
    { GPIOC, 4u, 2u,       3u       }, /* 6:  PC4 (D6/A2,  ADC_CH2, TIM1_CH4) */
    { GPIOC, 5u, ADC_NONE, PWM_NONE }, /* 7:  PC5 (D7,     GPIO / SPI_SCK) */
    { GPIOC, 6u, ADC_NONE, PWM_NONE }, /* 8:  PC6 (D8,     GPIO / SPI_MOSI) */
    { GPIOC, 7u, ADC_NONE, PWM_NONE }, /* 9:  PC7 (D9,     GPIO / SPI_MISO) */
    { GPIOD, 0u, ADC_NONE, PWM_NONE }, /* 10: PD0 (D10,    GPIO / WS2812B) */
    { GPIOD, 2u, 3u,       0u       }, /* 11: PD2 (D12/A3, ADC_CH3, TIM1_CH1) */
};

static volatile uint32_t g_millis = 0;
static uint8_t g_neo_buf[UAPS_MAX_NEOPIXELS * 3u];
/* Largest prefix sent per pin since power-on, including any still-lit tail. */
static uint8_t g_neo_sent_count[sizeof(g_pin_map) / sizeof(g_pin_map[0])];
static uint8_t g_pin_modes[12];
static uint8_t g_tim1_ready = 0;
static uint8_t g_tim2_ready = 0;
static uint8_t g_adc_ready = 0;

#ifndef UAPS_HID
void SysTick_Handler(void) __attribute__((interrupt));
void SysTick_Handler(void) {
    SysTick->SR = 0;
    g_millis++;
}

#endif
#ifdef UAPS_SPI
UAPS_EARLY_FN static void
#else
static inline void
#endif
set_pin_cfg(GPIO_TypeDef *port, uint8_t bit, uint8_t cfg4) {
    uint32_t shift = (uint32_t)bit * 4u;
    port->CFGLR = (port->CFGLR & ~(0x0Fu << shift)) | ((uint32_t)cfg4 << shift);
}

static void uart1_init_115200(void) {
    RCC->APB2PCENR |= RCC_APB2Periph_USART1;
    /* PD5 = TX (AF_PP 50MHz: 0x0B), PD6 = RX (IN_PU: 0x08) */
    set_pin_cfg(GPIOD, 5u, 0x0Bu);
    set_pin_cfg(GPIOD, 6u, 0x08u);
    GPIOD->BSHR = (1u << 6); /* Pull-up on PD6 */

    /* 48MHz / (16 * 115200) = 26.04 -> mantissa 26, fraction 1 (0x1A1) */
    USART1->BRR = (26u << 4) | 1u;
    USART1->CTLR1 = USART_CTLR1_TE | USART_CTLR1_RE | USART_CTLR1_UE;
}

void hal_uart_putc(uint8_t ch) {
    uint32_t timeout = 20000u;
    while (!(USART1->STATR & USART_STATR_TXE) && --timeout) {}
    if (timeout) USART1->DATAR = ch;
}

int hal_uart_getc_nonblock(uint8_t *out) {
    if (USART1->STATR & USART_STATR_RXNE) {
        *out = (uint8_t)(USART1->DATAR & 0xFFu);
        return 1;
    }
    /* Clear overrun error if any so RX never locks up */
    if (USART1->STATR & USART_STATR_ORE) {
        (void)USART1->DATAR;
    }
    return 0;
}

void hal_init(void) {
    SystemInit();
    RCC->APB2PCENR |= RCC_APB2Periph_GPIOA | RCC_APB2Periph_GPIOC |
                      RCC_APB2Periph_GPIOD | RCC_APB2Periph_AFIO
#ifdef UAPS_SPI
                      | RCC_SPI1EN
#endif
                      ;

#ifdef UAPS_HID
    /* The software USB ISR requires uninterrupted timing. */
    SysTick->CTLR = 5;
    SysTick->CNT = 0;
#else
    /* SysTick 1kHz tick at 48MHz HCLK */
    SysTick->CNT = 0;
    SysTick->CMP = (FUNCONF_SYSTEM_CORE_CLOCK / 1000u) - 1u;
    SysTick->CTLR = 0x0Fu;
    NVIC_EnableIRQ(SysTick_IRQn);
#endif

    uart1_init_115200();
    hal_pin_mode(2, HAL_PIN_OUTPUT);
    hal_neo_clear();
}

#ifdef UAPS_HID
static uint32_t tick_base;
UAPS_EARLY_FN uint32_t hal_millis(void) {
    uint32_t elapsed = (uint32_t)(SysTick->CNT - tick_base) / 48000u;
    tick_base += elapsed * 48000u;
    g_millis += elapsed;
    return g_millis;
}
UAPS_EARLY_FN uint32_t hal_micros(void) {
    return hal_millis() * 1000u + (uint32_t)(SysTick->CNT - tick_base) / 48u;
}
#else
uint32_t hal_millis(void) { return g_millis; }

uint32_t hal_micros(void) {
    uint32_t ms1, cnt, ms2;
    do {
        ms1 = g_millis;
        cnt = SysTick->CNT;
        ms2 = g_millis;
    } while (ms1 != ms2);
    return ms1 * 1000u + (cnt / (FUNCONF_SYSTEM_CORE_CLOCK / 1000000u));
}

#endif

#ifdef UAPS_BUZZER
/* One frequency per hardware timer. Track its owning pin until stop or expiry. */
static struct {
    uint32_t end;
    uint8_t pin_plus_one;
    uint8_t timed;
} tones[2];

#endif

#ifdef UAPS_SERVO
static uint8_t servo_channels;

static unsigned servo_timer_channels(uint8_t pwm_id) {
    return pwm_id == 4u ? 0x10u : 0x0fu;
}
#endif

static void disable_pwm_on_pin(uint8_t pwm_id) {
    if (pwm_id < 4u && g_tim1_ready) {
        TIM1->CCER &= ~(1u << (pwm_id * 4u));
    } else if (pwm_id == 4u && g_tim2_ready) {
        TIM2->CCER &= ~(1u << 8); /* CC3E */
    }
}

void hal_pin_mode(int32_t pin, int32_t mode) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    disable_pwm_on_pin(hw->pwm_id);
#ifdef UAPS_SERVO
    if (hw->pwm_id < 5u) servo_channels &= ~(1u << hw->pwm_id);
#endif
#ifdef UAPS_BUZZER
    if (tones[hw->pwm_id == 4u].pin_plus_one == pin + 1)
        tones[hw->pwm_id == 4u].pin_plus_one = 0;
#endif

    if (mode == HAL_PIN_OUTPUT) {
        set_pin_cfg(hw->port, hw->pin_bit, 0x03u); /* Output PP 50MHz */
        g_pin_modes[pin] = HAL_PIN_OUTPUT;
    } else if (mode == HAL_PIN_INPUT_PULLUP) {
        set_pin_cfg(hw->port, hw->pin_bit, 0x08u); /* Input PU/PD */
        hw->port->BSHR = (1u << hw->pin_bit);      /* Pull-up */
        g_pin_modes[pin] = HAL_PIN_INPUT_PULLUP;
    } else {
        set_pin_cfg(hw->port, hw->pin_bit, 0x04u); /* Floating Input */
        g_pin_modes[pin] = HAL_PIN_INPUT;
    }
}

void hal_digital_write(int32_t pin, uint8_t level) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (g_pin_modes[pin] != HAL_PIN_OUTPUT) {
        hal_pin_mode(pin, HAL_PIN_OUTPUT);
    }
    hw->port->BSHR = level ? (1u << hw->pin_bit) : (1u << (hw->pin_bit + 16u));
}

int32_t hal_digital_read(int32_t pin) {
    if (pin < 0 || pin >= 12) return 0;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    return (hw->port->INDR & (1u << hw->pin_bit)) ? 1 : 0;
}

void hal_digital_toggle(int32_t pin) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (g_pin_modes[pin] != HAL_PIN_OUTPUT) {
        hal_pin_mode(pin, HAL_PIN_OUTPUT);
    }
    if (hw->port->OUTDR & (1u << hw->pin_bit)) {
        hw->port->BSHR = (1u << (hw->pin_bit + 16u));
    } else {
        hw->port->BSHR = (1u << hw->pin_bit);
    }
}

/* --- 10-bit ADC1 Driver --- */
static void adc1_ensure_init(void) {
    if (g_adc_ready) return;
    RCC->APB2PCENR |= RCC_APB2Periph_ADC1;
    RCC->CFGR0 = (RCC->CFGR0 & ~RCC_ADCPRE) | RCC_ADCPRE_DIV4; /* 12MHz */

    ADC1->CTLR2 = ADC_ADON | ADC_EXTSEL; /* SWSTART */
    ADC1->CTLR2 |= ADC_RSTCAL;
    while (ADC1->CTLR2 & ADC_RSTCAL) {}
    ADC1->CTLR2 |= ADC_CAL;
    while (ADC1->CTLR2 & ADC_CAL) {}
    g_adc_ready = 1u;
}

int32_t hal_analog_read(int32_t pin) {
    if (pin < 0 || pin >= 12) return 0;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (hw->adc_ch == ADC_NONE) return 0;

    adc1_ensure_init();
    set_pin_cfg(hw->port, hw->pin_bit, 0x00u); /* Analog input */
    /* 241 cycles sample time for stability on high-Z pots */
    uint32_t s_shift = (uint32_t)hw->adc_ch * 3u;
    ADC1->SAMPTR2 = (ADC1->SAMPTR2 & ~(0x07u << s_shift)) | (0x07u << s_shift);
    ADC1->RSQR1 = 0; /* 1 conversion */
    ADC1->RSQR3 = hw->adc_ch;

    ADC1->CTLR2 |= ADC_SWSTART;
    uint32_t timeout = 20000u;
    while (!(ADC1->STATR & ADC_EOC) && --timeout) {}
    if (!timeout) return 0;
    return (int32_t)(ADC1->RDATAR & 0x3FFu);
}

/* --- Hardware PWM (TIM1 CH1..4 & TIM2 CH3) --- */
static void tim1_ensure_init(uint16_t psc, uint16_t arr) {
    if (!g_tim1_ready) {
        RCC->APB2PCENR |= RCC_APB2Periph_TIM1;
        TIM1->CHCTLR1 = (6u << 4) | (1u << 3) | (6u << 12) | (1u << 11); /* PWM1 + preload CH1/2 */
        TIM1->CHCTLR2 = (6u << 4) | (1u << 3) | (6u << 12) | (1u << 11); /* PWM1 + preload CH3/4 */
        TIM1->CTLR1 = TIM_ARPE;
        TIM1->BDTR = TIM_MOE; /* Mandatory for CH32V003 TIM1 outputs */
        g_tim1_ready = 1u;
    }
    TIM1->PSC = psc;
    TIM1->ATRLR = arr;
    TIM1->SWEVGR = TIM_UG;
    TIM1->CTLR1 |= TIM_CEN;
}

static void tim2_ensure_init(uint16_t psc, uint16_t arr) {
    if (!g_tim2_ready) {
        RCC->APB1PCENR |= RCC_APB1Periph_TIM2;
        /* Partial remap 1: TIM2_CH3 -> PC0 (without enabling CH1/CH2 on PD3/PD4) */
        AFIO->PCFR1 = (AFIO->PCFR1 & ~AFIO_PCFR1_TIM2_REMAP) | AFIO_PCFR1_TIM2_REMAP_PARTIALREMAP1;
        TIM2->CHCTLR2 = (6u << 4) | (1u << 3); /* PWM1 + preload CH3 */
        TIM2->CTLR1 = TIM_ARPE;
        g_tim2_ready = 1u;
    }
    TIM2->PSC = psc;
    TIM2->ATRLR = arr;
    TIM2->SWEVGR = TIM_UG;
    TIM2->CTLR1 |= TIM_CEN;
}

static void output_pwm(const uaps_pin_hw_t *hw, uint16_t psc, uint16_t arr, uint16_t compare) {
    if (hw->pwm_id < 4u) {
        tim1_ensure_init(psc, arr);
        if (hw->pwm_id == 0u) TIM1->CH1CVR = compare;
        else if (hw->pwm_id == 1u) TIM1->CH2CVR = compare;
        else if (hw->pwm_id == 2u) TIM1->CH3CVR = compare;
        else TIM1->CH4CVR = compare;
        TIM1->CCER |= (1u << (hw->pwm_id * 4u));
    } else {
        tim2_ensure_init(psc, arr);
        TIM2->CH3CVR = compare;
        TIM2->CCER |= (1u << 8);
    }
}

#ifdef UAPS_BUZZER
static void stop_tone(unsigned timer) {
    if (!tones[timer].pin_plus_one) return;
    const unsigned pin = tones[timer].pin_plus_one - 1u;
    tones[timer].pin_plus_one = 0;
    g_pin_map[pin].port->BCR = 1u << g_pin_map[pin].pin_bit;
    hal_pin_mode((int32_t)pin, HAL_PIN_OUTPUT);
}

void hal_tone_poll(uint32_t now) {
    for (unsigned timer = 0; timer < 2; ++timer) {
        if (tones[timer].pin_plus_one && tones[timer].timed &&
            (int32_t)(now - tones[timer].end) >= 0) stop_tone(timer);
    }
}

void hal_tone_stop_all(void) {
    stop_tone(0);
    stop_tone(1);
}
#endif

void hal_pwm_write(int32_t pin, int32_t duty) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (hw->pwm_id == PWM_NONE) return;

#ifdef UAPS_SERVO
    if (servo_channels & servo_timer_channels(hw->pwm_id)) return;
#endif
#ifdef UAPS_BUZZER
    if (tones[hw->pwm_id == 4u].pin_plus_one) return;
#endif

    if (duty < 0) duty = 0;
    if (duty > 255) duty = 255;

    set_pin_cfg(hw->port, hw->pin_bit, 0x0Bu); /* AF_PP 50MHz */

    /* 48 MHz / (187 * 256) gives approximately 1 kHz. */
    output_pwm(hw, 186u, 255u, (uint16_t)duty);
}

void hal_tone(int32_t pin, int32_t freq_hz, int32_t duration_ms) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (hw->pwm_id == PWM_NONE) return;

#ifdef UAPS_BUZZER
    /* D6 and D11 share the board's USB-C circuitry. */
    if (pin == 6 || pin == 11) return;
    const unsigned timer = hw->pwm_id == 4u;
#ifdef UAPS_SERVO
    if (servo_channels & servo_timer_channels(hw->pwm_id)) return;
#endif
    if (tones[timer].pin_plus_one && tones[timer].pin_plus_one != pin + 1) return;
    if (freq_hz <= 0 || duration_ms < 0) {
        stop_tone(timer);
        return;
    }

    /* Reconfiguring the timer would also change PWM on its other channels. */
    if (!timer && (g_tim1_ready && (TIM1->CCER & 0x1111u & ~(1u << (4u * hw->pwm_id))))) return;
    if (freq_hz < 50) freq_hz = 50;
    if (freq_hz > 10000) freq_hz = 10000;
    const uint16_t period = (uint16_t)((1000000u + (uint32_t)freq_hz / 2u) / (uint32_t)freq_hz);
    set_pin_cfg(hw->port, hw->pin_bit, 0x0Bu);
    output_pwm(hw, 47u, period - 1u, period / 2u);
    tones[timer].pin_plus_one = (uint8_t)(pin + 1);
    tones[timer].timed = duration_ms > 0;
    tones[timer].end = hal_millis() + (uint32_t)duration_ms;
#else
    if (freq_hz <= 0) {
        disable_pwm_on_pin(hw->pwm_id);
        return;
    }
    if (freq_hz < 50) freq_hz = 50;
    if (freq_hz > 10000) freq_hz = 10000;

    /* Timer clock = 48MHz / 48 = 1MHz -> arr = 1000000 / freq_hz */
    uint16_t arr = (uint16_t)(1000000u / (uint32_t)freq_hz);
    uint16_t half = arr >> 1;
    set_pin_cfg(hw->port, hw->pin_bit, 0x0Bu);

    output_pwm(hw, 47u, arr, half);

    if (duration_ms > 0) {
        if (duration_ms > 2000) duration_ms = 2000;
        uint32_t end = hal_millis() + (uint32_t)duration_ms;
        while ((int32_t)(hal_millis() - end) < 0) {}
        disable_pwm_on_pin(hw->pwm_id);
    }
#endif
}

#ifdef UAPS_SERVO
void hal_servo_us(int32_t pin, int32_t pulse_us) {
    if (pin != 0 && pin != 2 && pin != 5) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    const unsigned tim2 = hw->pwm_id == 4u;
    const unsigned channels = servo_channels & servo_timer_channels(hw->pwm_id);
    const unsigned bit = 1u << hw->pwm_id;

    /* Keep an active tone or conventional PWM undisturbed. */
    if (tones[tim2].pin_plus_one) return;
    if (!channels && (tim2 ? g_tim2_ready && (TIM2->CCER & TIM_CC3E)
                           : g_tim1_ready && (TIM1->CCER & 0x1111u))) return;

    if (pulse_us < 500) pulse_us = 500;
    if (pulse_us > 2500) pulse_us = 2500;
    const uint16_t pulse = (uint16_t)pulse_us;
    if (!channels) {
        set_pin_cfg(hw->port, hw->pin_bit, 0x0bu);
        /* 1 MHz counter, PWM period 20 ms. */
        output_pwm(hw, 47u, 19999u, pulse);
    } else {
        /* Write only the compare preload so updates do not restart the frame. */
        if (tim2) TIM2->CH3CVR = pulse;
        else if (pin == 0) TIM1->CH2CVR = pulse;
        else TIM1->CH3CVR = pulse;
        if (!(servo_channels & bit)) {
            set_pin_cfg(hw->port, hw->pin_bit, 0x0bu);
            TIM1->CCER |= 1u << (4u * hw->pwm_id);
        }
    }
    servo_channels |= bit;
}

void hal_servo(int32_t pin, int32_t degrees) {
    /* Compatibility for bytecode emitted by the angle-based R14 candidate. */
    if (degrees < 0) degrees = 0;
    if (degrees > 180) degrees = 180;
    hal_servo_us(pin, 1000 + (degrees * 1000 + 90) / 180);
}

void hal_servo_stop_all(void) {
    static const uint8_t pins[] = {0, 2, 5};
    for (unsigned i = 0; i < sizeof(pins); ++i) {
        const unsigned pin = pins[i];
        const uaps_pin_hw_t *hw = &g_pin_map[pin];
        if (!(servo_channels & (1u << hw->pwm_id))) continue;
        hw->port->BCR = 1u << hw->pin_bit;
        hal_pin_mode((int32_t)pin, HAL_PIN_OUTPUT);
    }
}
#endif

#ifdef UAPS_SONAR
enum { SONAR_IDLE, SONAR_RISING, SONAR_FALLING };
enum {
    SONAR_US_PER_CM = 58u,
    SONAR_MAX_ECHO_US = 400u * SONAR_US_PER_CM,
    SONAR_RISE_TIMEOUT_US = 3000u,
    SONAR_TIMEOUT_CM = 999
};
static uint32_t sonar_trigger_us, sonar_rise_us;
static uint8_t sonar_trig, sonar_echo, sonar_phase, sonar_owner, sonar_recent;

void hal_sonar_reset(void) {
    sonar_trig = 0xffu;
    sonar_phase = SONAR_IDLE;
    sonar_recent = 0;
}

void hal_sonar_init(int32_t trig, int32_t echo) {
    sonar_trig = 0xffu;
    sonar_phase = SONAR_IDLE;
    if ((uint32_t)trig >= 12u || (uint32_t)echo >= 12u || trig == echo ||
        trig == 6 || trig == 11 || echo == 6 || echo == 11) return;
    sonar_trig = (uint8_t)trig;
    sonar_echo = (uint8_t)echo;
    const uaps_pin_hw_t *output = &g_pin_map[trig];
    output->port->BCR = 1u << output->pin_bit;
    hal_pin_mode(trig, HAL_PIN_OUTPUT);
    hal_pin_mode(echo, HAL_PIN_INPUT);
}

int hal_sonar_active_task(void) {
    return sonar_phase == SONAR_IDLE ? -1 : (int)sonar_owner;
}

int32_t hal_sonar_cm(uint8_t task) {
    if (sonar_trig == 0xffu) return -1;
    uint32_t now = hal_micros();
    uint32_t age = now - sonar_trigger_us;
    if (sonar_phase == SONAR_IDLE) {
        if (sonar_recent && age < 60000u) return HAL_SONAR_PENDING;
        if (hal_digital_read(sonar_echo)) return SONAR_TIMEOUT_CM;
        hal_digital_write(sonar_trig, 1);
        Delay_Us(10);
        hal_digital_write(sonar_trig, 0);
        sonar_trigger_us = hal_micros();
        sonar_recent = 1;
        sonar_owner = task;
        sonar_phase = SONAR_RISING;
    } else if (sonar_phase == SONAR_RISING) {
        if (age >= SONAR_RISE_TIMEOUT_US) {
            sonar_phase = SONAR_IDLE;
            return SONAR_TIMEOUT_CM;
        }
        if (hal_digital_read(sonar_echo)) {
            sonar_rise_us = now;
            sonar_phase = SONAR_FALLING;
        }
    } else {
        uint32_t width = now - sonar_rise_us;
        int32_t high = hal_digital_read(sonar_echo);
        if (width > SONAR_MAX_ECHO_US || (high && width == SONAR_MAX_ECHO_US)) {
            sonar_phase = SONAR_IDLE;
            return SONAR_TIMEOUT_CM;
        }
        if (!high) {
            sonar_phase = SONAR_IDLE;
            if (width < 2u * SONAR_US_PER_CM) return -1;
            return (int32_t)((width + SONAR_US_PER_CM / 2u) / SONAR_US_PER_CM);
        }
    }
    return HAL_SONAR_PENDING;
}
#endif

/* --- WS2812B 800kHz NeoPixel Driver (48MHz cycle-exact) --- */
void hal_neo_set(int32_t index, int32_t r, int32_t g, int32_t b) {
    if (index < 0 || index >= (int32_t)UAPS_MAX_NEOPIXELS) return;
    uint32_t base = (uint32_t)index * 3u;
    g_neo_buf[base + 0u] = (uint8_t)(g < 0 ? 0 : (g > 255 ? 255 : g));
    g_neo_buf[base + 1u] = (uint8_t)(r < 0 ? 0 : (r > 255 ? 255 : r));
    g_neo_buf[base + 2u] = (uint8_t)(b < 0 ? 0 : (b > 255 ? 255 : b));
}

void hal_neo_clear(void) {
    for (uint16_t i = 0; i < sizeof(g_neo_buf); i++) g_neo_buf[i] = 0;
    for (uint8_t pin = 0; pin < sizeof(g_neo_sent_count); pin++) {
        if (g_neo_sent_count[pin]) hal_neo_show(pin, g_neo_sent_count[pin]);
    }
}

__attribute__((noinline))
static void ws2812_send_bytes(volatile uint32_t *bshr, uint32_t set_mask, uint32_t clr_mask,
                              const uint8_t *buf, uint16_t len) {
    for (uint16_t i = 0; i < len; i++) {
        uint8_t byte = buf[i];
        for (uint8_t bit = 0; bit < 8u; bit++) {
            *bshr = set_mask;
            if (byte & 0x80u) {
                /* ~700ns HIGH (~33 cycles at 48MHz) */
                asm volatile(
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\n"
                );
                *bshr = clr_mask;
                /* ~550ns LOW */
                asm volatile("nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n");
            } else {
                /* ~350ns HIGH (~16 cycles at 48MHz) */
                asm volatile("nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n");
                *bshr = clr_mask;
                /* ~900ns LOW */
                asm volatile(
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\nnop\nnop\nnop\nnop\n"
                    "nop\nnop\nnop\nnop\n"
                );
            }
            byte <<= 1;
        }
    }
}

void hal_neo_show(int32_t pin, int32_t count) {
    if (pin < 0 || pin >= 12 || count <= 0) return;
    if (count > (int32_t)UAPS_MAX_NEOPIXELS) count = (int32_t)UAPS_MAX_NEOPIXELS;
    if (count > g_neo_sent_count[pin]) g_neo_sent_count[pin] = (uint8_t)count;

    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    hal_pin_mode(pin, HAL_PIN_OUTPUT);
    uint32_t set_mask = (1u << hw->pin_bit);
    uint32_t clr_mask = (1u << (hw->pin_bit + 16u));

    __disable_irq();
    ws2812_send_bytes(&hw->port->BSHR, set_mask, clr_mask, g_neo_buf, (uint16_t)(count * 3));
    __enable_irq();
#ifdef UAPS_HID
    Delay_Us(60);
#else
    uint32_t start = SysTick->CNT;
    while ((SysTick->CNT + 48000u - start) % 48000u < 2880u) {} /* >50us reset latch */
#endif
}

/* --- Hardware I2C1 Driver (PC1=SDA, PC2=SCL) with bounded timeouts --- */
#define I2C_WAIT_TIMEOUT 10000u

static int i2c_wait_flag(uint32_t mask, uint8_t want_set) {
    uint32_t t = I2C_WAIT_TIMEOUT;
    while (--t) {
        uint32_t sr1 = I2C1->STAR1;
        if (sr1 & I2C_STAR1_AF) {
            I2C1->STAR1 &= ~I2C_STAR1_AF;
            return -1;
        }
        if (want_set ? (sr1 & mask) : !(sr1 & mask)) return 0;
    }
    return -1;
}

void hal_i2c_init(int32_t clock_khz) {
    RCC->APB1PCENR |= RCC_APB1Periph_I2C1;
    /* PC1 (SDA) and PC2 (SCL) as Alternate Function Open-Drain 50MHz (0x0F) */
    set_pin_cfg(GPIOC, 1u, 0x0Fu);
    set_pin_cfg(GPIOC, 2u, 0x0Fu);

    I2C1->CTLR1 = I2C_CTLR1_SWRST;
    I2C1->CTLR1 = 0;
    I2C1->CTLR2 = 48u; /* 48MHz APB1 */
    if (clock_khz >= 400) {
        I2C1->CKCFGR = I2C_CKCFGR_FS | 40u; /* 400kHz */
    } else {
        I2C1->CKCFGR = 240u; /* 100kHz */
    }
    I2C1->CTLR1 |= I2C_CTLR1_PE;
}

int32_t hal_i2c_write_reg(int32_t addr7, int32_t reg, int32_t val) {
    I2C1->CTLR1 |= I2C_CTLR1_START;
    if (i2c_wait_flag(I2C_STAR1_SB, 1u) != 0) goto err;
    I2C1->DATAR = (uint16_t)((addr7 & 0x7Fu) << 1);
    if (i2c_wait_flag(I2C_STAR1_ADDR, 1u) != 0) goto err;
    (void)I2C1->STAR2;

    if (i2c_wait_flag(I2C_STAR1_TXE, 1u) != 0) goto err;
    I2C1->DATAR = (uint8_t)(reg & 0xFFu);
    if (i2c_wait_flag(I2C_STAR1_TXE, 1u) != 0) goto err;
    I2C1->DATAR = (uint8_t)(val & 0xFFu);
    if (i2c_wait_flag(I2C_STAR1_BTF, 1u) != 0) goto err;

    I2C1->CTLR1 |= I2C_CTLR1_STOP;
    return 0;
err:
    I2C1->CTLR1 |= I2C_CTLR1_STOP;
    return -1;
}

int32_t hal_i2c_read_reg(int32_t addr7, int32_t reg) {
    I2C1->CTLR1 |= I2C_CTLR1_START;
    if (i2c_wait_flag(I2C_STAR1_SB, 1u) != 0) goto err;
    I2C1->DATAR = (uint16_t)((addr7 & 0x7Fu) << 1);
    if (i2c_wait_flag(I2C_STAR1_ADDR, 1u) != 0) goto err;
    (void)I2C1->STAR2;

    if (i2c_wait_flag(I2C_STAR1_TXE, 1u) != 0) goto err;
    I2C1->DATAR = (uint8_t)(reg & 0xFFu);
    if (i2c_wait_flag(I2C_STAR1_BTF, 1u) != 0) goto err;

    /* Repeated START for read */
    I2C1->CTLR1 |= I2C_CTLR1_START;
    if (i2c_wait_flag(I2C_STAR1_SB, 1u) != 0) goto err;
    I2C1->DATAR = (uint16_t)(((addr7 & 0x7Fu) << 1) | 1u);
    I2C1->CTLR1 &= ~I2C_CTLR1_ACK;
    if (i2c_wait_flag(I2C_STAR1_ADDR, 1u) != 0) goto err;
    (void)I2C1->STAR2;
    I2C1->CTLR1 |= I2C_CTLR1_STOP;

    if (i2c_wait_flag(I2C_STAR1_RXNE, 1u) != 0) return -1;
    return (int32_t)(I2C1->DATAR & 0xFFu);
err:
    I2C1->CTLR1 |= I2C_CTLR1_STOP;
    return -1;
}

/* --- Tiny Integer UART Logger (zero printf bloat) --- */
void hal_uart_print_str(const char *str) {
    while (str && *str) {
        hal_uart_putc((uint8_t)*str++);
    }
}

void hal_uart_print_int(int32_t value) {
    char buf[12];
    uint8_t idx = 0;
    uint32_t u;
    if (value < 0) {
        hal_uart_putc('-');
        u = (uint32_t)(-value);
    } else {
        u = (uint32_t)value;
    }
    do {
        buf[idx++] = (char)('0' + (u % 10u));
        u /= 10u;
    } while (u > 0);
    while (idx > 0) {
        hal_uart_putc((uint8_t)buf[--idx]);
    }
    hal_uart_putc('\r');
    hal_uart_putc('\n');
}

void hal_syscall(uint8_t syscall_id) {
    (void)syscall_id;
}

#ifdef UAPS_SPI
void hal_spi_stop(void) {
    SPI1->CTLR1 = 0;
}
UAPS_EARLY_FN void hal_spi_init(int32_t hz, int32_t mode) {
    hal_spi_stop();
    if (hz < 187500 || hz > 6000000 || (uint32_t)mode > 3u) return;

    uint32_t clock = 24000000;
    uint32_t prescaler = 0;
    while (clock > (uint32_t)hz) {
        clock >>= 1;
        ++prescaler;
    }
    RCC->APB2PRSTR |= RCC_SPI1RST;
    RCC->APB2PRSTR &= ~RCC_SPI1RST;
    SPI1->CTLR1 = SPI_CTLR1_MSTR | SPI_CTLR1_SSM | SPI_CTLR1_SSI |
                 (prescaler << 3) | (uint32_t)mode | SPI_CTLR1_SPE;
    /* PC5=SCK, PC6=MOSI alternate push-pull, PC7=MISO floating input. */
    GPIOC->CFGLR = (GPIOC->CFGLR & 0x000fffffu) | 0x4bb00000u;
    g_pin_modes[7] = g_pin_modes[8] = g_pin_modes[9] = 0;
}
UAPS_EARLY_FN int32_t hal_spi_exchange(int32_t byte) {
    if (!(SPI1->CTLR1 & SPI_CTLR1_SPE) || !(SPI1->STATR & SPI_STATR_TXE)) return -1;
    uint32_t start = SysTick->CNT;
    SPI1->DATAR = (uint8_t)byte;
    /* One byte at a time. Keep USB interrupts enabled while waiting. */
    while ((SPI1->STATR & (SPI_STATR_RXNE | SPI_STATR_BSY)) != SPI_STATR_RXNE)
        if (SysTick->CNT - start >= 4800u) goto timed_out;
    return (uint8_t)SPI1->DATAR;
timed_out:
    hal_spi_stop();
    return -1;
}
#endif

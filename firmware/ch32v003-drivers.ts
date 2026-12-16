import type {FirmwareFile} from './ch32v003-vm';

export const HAL_CH32V003_C = `/* hal_ch32v003.c - UIAPduino (CH32V003F4U6) Register-Level Drivers (M3)
 * Drivers: GPIO (12 protected-safe pins), TIM1/TIM2 PWM & Tone, 10-bit ADC1,
 *          Hardware I2C1 (PC1/PC2), 800kHz WS2812B NeoPixel, UART1 115200bps
 */
#if __has_include("ch32fun.h")
#include "ch32fun.h"
#else
#include "ch32v003fun.h"
#endif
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

void SysTick_Handler(void) __attribute__((interrupt));
void SysTick_Handler(void) {
    SysTick->SR = 0;
    g_millis++;
}

static inline void set_pin_cfg(GPIO_TypeDef *port, uint8_t bit, uint8_t cfg4) {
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
                      RCC_APB2Periph_GPIOD | RCC_APB2Periph_AFIO;

    /* SysTick 1kHz tick at 48MHz HCLK */
    SysTick->CNT = 0;
    SysTick->CMP = (FUNCONF_SYSTEM_CORE_CLOCK / 1000u) - 1u;
    SysTick->CTLR = 0x0Fu;
    NVIC_EnableIRQ(SysTick_IRQn);

    uart1_init_115200();
    hal_pin_mode(2, HAL_PIN_OUTPUT);
    hal_neo_clear();
}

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
        /* Default mapping (NOREMAP): TIM2_CH3 -> PC0 (without touching CH1/CH2 on PD3/PD4) */
        AFIO->PCFR1 = (AFIO->PCFR1 & ~AFIO_PCFR1_TIM2_REMAP) | AFIO_PCFR1_TIM2_REMAP_NOREMAP;
        TIM2->CHCTLR2 = (6u << 4) | (1u << 3); /* PWM1 + preload CH3 */
        TIM2->CTLR1 = TIM_ARPE;
        g_tim2_ready = 1u;
    }
    TIM2->PSC = psc;
    TIM2->ATRLR = arr;
    TIM2->SWEVGR = TIM_UG;
    TIM2->CTLR1 |= TIM_CEN;
}

void hal_pwm_write(int32_t pin, int32_t duty) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (hw->pwm_id == PWM_NONE) return;

    if (duty < 0) duty = 0;
    if (duty > 255) duty = 255;

    set_pin_cfg(hw->port, hw->pin_bit, 0x0Bu); /* AF_PP 50MHz */

    if (hw->pwm_id < 4u) {
        /* ~1kHz PWM: 48MHz / (187 * 256) = 1002 Hz */
        tim1_ensure_init(186u, 255u);
        if (hw->pwm_id == 0u) TIM1->CH1CVR = (uint16_t)duty;
        else if (hw->pwm_id == 1u) TIM1->CH2CVR = (uint16_t)duty;
        else if (hw->pwm_id == 2u) TIM1->CH3CVR = (uint16_t)duty;
        else TIM1->CH4CVR = (uint16_t)duty;
        TIM1->CCER |= (1u << (hw->pwm_id * 4u));
    } else {
        tim2_ensure_init(186u, 255u);
        TIM2->CH3CVR = (uint16_t)duty;
        TIM2->CCER |= (1u << 8);
    }
}

void hal_tone(int32_t pin, int32_t freq_hz, int32_t duration_ms) {
    if (pin < 0 || pin >= 12) return;
    const uaps_pin_hw_t *hw = &g_pin_map[pin];
    if (hw->pwm_id == PWM_NONE) return;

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

    if (hw->pwm_id < 4u) {
        tim1_ensure_init(47u, arr);
        if (hw->pwm_id == 0u) TIM1->CH1CVR = half;
        else if (hw->pwm_id == 1u) TIM1->CH2CVR = half;
        else if (hw->pwm_id == 2u) TIM1->CH3CVR = half;
        else TIM1->CH4CVR = half;
        TIM1->CCER |= (1u << (hw->pwm_id * 4u));
    } else {
        tim2_ensure_init(47u, arr);
        TIM2->CH3CVR = half;
        TIM2->CCER |= (1u << 8);
    }

    if (duration_ms > 0) {
        if (duration_ms > 2000) duration_ms = 2000;
        uint32_t end = hal_millis() + (uint32_t)duration_ms;
        while ((int32_t)(hal_millis() - end) < 0) {}
        disable_pwm_on_pin(hw->pwm_id);
    }
}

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
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\n"
                );
                *bshr = clr_mask;
                /* ~550ns LOW */
                asm volatile("nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n");
            } else {
                /* ~350ns HIGH (~16 cycles at 48MHz) */
                asm volatile("nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n");
                *bshr = clr_mask;
                /* ~900ns LOW */
                asm volatile(
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\nnop\\n"
                    "nop\\nnop\\nnop\\nnop\\n"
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
    Delay_Us(60); /* >50us reset latch */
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
    hal_uart_putc('\\r');
    hal_uart_putc('\\n');
}

void hal_syscall(uint8_t syscall_id) {
    (void)syscall_id;
}
`;

export const FLASH_PROTO_H = `/* flash_proto.h - CH32V003 64B Flash Self-Write & UAPS-PROTO v1.0 Receiver */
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
void proto_init(void);
void proto_poll(uaps_vm_t *vm, uint8_t *vm_active);

#endif /* UAPS_FLASH_PROTO_H */
`;

export const FLASH_PROTO_C = `/* flash_proto.c - Protected 64B Fast Flash Programming & Serial/USB Frame Parser */
#if __has_include("ch32fun.h")
#include "ch32fun.h"
#else
#include "ch32v003fun.h"
#endif
#include "flash_proto.h"
#include "vm_hal.h"

void hal_uart_putc(uint8_t ch);
int  hal_uart_getc_nonblock(uint8_t *out);

#define FLASH_KEY1      0x45670123u
#define FLASH_KEY2      0xCDEF89ABu
#define CR_PAGE_PG      (1u << 16)
#define CR_PAGE_ER      (1u << 17)
#define CR_BUF_LOAD     (1u << 18)
#define CR_BUF_RST      (1u << 19)
#define CR_STRT_Set     (1u << 6)
#define SR_BSY          (1u << 0)

static int flash_wait_busy(void) {
    uint32_t t = 100000u;
    while ((FLASH->STATR & SR_BSY) && --t) {}
    return t ? 0 : -1;
}

/* Address firewall: strictly permits ONLY 0x08003000..0x08003FFF (64B aligned) */
int uaps_flash_write_page(uint32_t addr, const uint8_t *page64) {
    if (addr < UAPS_USER_FLASH_BASE ||
        (addr + UAPS_FLASH_PAGE_SIZE) > (UAPS_USER_FLASH_BASE + UAPS_USER_FLASH_SIZE) ||
        (addr & (UAPS_FLASH_PAGE_SIZE - 1u)) != 0u) {
        return -1;
    }

    /* Skip erase+program wear cycle if flash already matches */
    const uint8_t *cur = (const uint8_t *)addr;
    uint8_t diff = 0;
    for (uint8_t i = 0; i < UAPS_FLASH_PAGE_SIZE; i++) {
        if (cur[i] != page64[i]) { diff = 1u; break; }
    }
    if (!diff) return 0;

    __disable_irq();

    /* Unlock standard + fast programming mode */
    FLASH->KEYR = FLASH_KEY1;
    FLASH->KEYR = FLASH_KEY2;
    FLASH->MODEKEYR = FLASH_KEY1;
    FLASH->MODEKEYR = FLASH_KEY2;

    if (FLASH->CTLR & (1u << 7)) { /* LOCK still set? */
        __enable_irq();
        return -2;
    }

    /* 1. Fast 64-byte page erase */
    FLASH->CTLR |= CR_PAGE_ER;
    FLASH->ADDR = addr;
    FLASH->CTLR |= CR_STRT_Set;
    if (flash_wait_busy() != 0) goto fail;
    FLASH->CTLR &= ~CR_PAGE_ER;

    /* 2. Reset internal 64-byte page write buffer */
    FLASH->CTLR |= CR_PAGE_PG | CR_BUF_RST;
    if (flash_wait_busy() != 0) goto fail;

    /* 3. Load 16 x 32-bit words into page buffer */
    volatile uint32_t *dst = (volatile uint32_t *)addr;
    for (uint8_t i = 0; i < 16u; i++) {
        uint32_t w = (uint32_t)page64[i * 4u + 0u]
                   | ((uint32_t)page64[i * 4u + 1u] << 8)
                   | ((uint32_t)page64[i * 4u + 2u] << 16)
                   | ((uint32_t)page64[i * 4u + 3u] << 24);
        dst[i] = w;
        FLASH->CTLR |= CR_BUF_LOAD;
        if (flash_wait_busy() != 0) goto fail;
    }

    /* 4. Commit page buffer to Flash */
    FLASH->ADDR = addr;
    FLASH->CTLR |= CR_STRT_Set;
    if (flash_wait_busy() != 0) goto fail;
    FLASH->CTLR &= ~CR_PAGE_PG;
    FLASH->CTLR |= (1u << 7); /* Re-lock */

    __enable_irq();

    /* 5. Read-back verification */
    for (uint8_t i = 0; i < UAPS_FLASH_PAGE_SIZE; i++) {
        if (cur[i] != page64[i]) return -3;
    }
    return 0;

fail:
    FLASH->CTLR &= ~(CR_PAGE_PG | CR_PAGE_ER);
    FLASH->CTLR |= (1u << 7);
    __enable_irq();
    return -2;
}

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
`;

export const MAIN_M3_C = `/* main.c - CH32V003 (UIAPduino) Full VM + Drivers + Live Flash Receiver (M3) */
#if __has_include("ch32fun.h")
#include "ch32fun.h"
#else
#include "ch32v003fun.h"
#endif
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
`;

export const MAKEFILE_M3_TXT = `# Makefile for UIAPduinoScratch CH32V003 VM + M3 Drivers (ch32fun / ch32v003fun)
TARGET := main
ADDITIONAL_C_FILES += vm.c hal_ch32v003.c flash_proto.c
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

export function getM3DriverFiles(): FirmwareFile[] {
  return [
    {
      path: 'hal_ch32v003.c',
      title: 'hal_ch32v003.c — 全ペリフェラルレジスタドライバ',
      description: 'GPIO保護マップ、TIM1/TIM2 PWM・Tone、10bit ADC1、I2C1、48MHz 800kHz WS2812B、UART1 115200bps。',
      content: HAL_CH32V003_C,
    },
    {
      path: 'flash_proto.h',
      title: 'flash_proto.h — 自己書換・通信プロトコル定義',
      description: 'UAPS-PROTO v1.0 コマンド定数・64B Flash 書換 API。',
      content: FLASH_PROTO_H,
    },
    {
      path: 'flash_proto.c',
      title: 'flash_proto.c — 64B高速Flash書換＋CRC16受信',
      description: '0x08003000-0x08003FFF アドレスファイアウォール付き高速ページ書換と72B非ブロッキング受信器。',
      content: FLASH_PROTO_C,
    },
    {
      path: 'main.c',
      title: 'main.c (M3統合版) — VM + ライブ受信ループ',
      description: '起動時自己テスト後、VM実行と proto_poll() によるライブ再書込をシームレスに両立。',
      content: MAIN_M3_C,
    },
    {
      path: 'Makefile',
      title: 'Makefile (M3統合版) — ch32v003fun ビルド',
      description: 'vm.c / hal_ch32v003.c / flash_proto.c を -Os + gc-sections で10KB領域へビルド。',
      content: MAKEFILE_M3_TXT,
    },
  ];
}

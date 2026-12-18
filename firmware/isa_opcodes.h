/* Auto-generated single source of truth from UAPS-ISA v1.0 */
#ifndef UAPS_ISA_OPCODES_H
#define UAPS_ISA_OPCODES_H

#include <stdint.h>

#define UAPS_MAGIC_0          'U'
#define UAPS_MAGIC_1          'A'
#define UAPS_MAGIC_2          'P'
#define UAPS_MAGIC_3          'S'
#define UAPS_ISA_VERSION      0x01u

#ifndef UAPS_USER_FLASH_BASE
#define UAPS_USER_FLASH_BASE  0x08003000u
#endif
#define UAPS_FLASH_END        0x08004000u
#define UAPS_USER_FLASH_SIZE  (UAPS_FLASH_END - UAPS_USER_FLASH_BASE)
#define UAPS_FLASH_PAGE_SIZE  64u
#define UAPS_USER_PAGE_COUNT  (UAPS_USER_FLASH_SIZE / UAPS_FLASH_PAGE_SIZE)
#if UAPS_USER_FLASH_BASE < 0x08003000u || UAPS_USER_FLASH_BASE > 0x08003400u || \
    UAPS_USER_FLASH_BASE % UAPS_FLASH_PAGE_SIZE
#error Invalid UAPS user Flash boundary
#endif
/* SPI uses an R18-only marker in the former reserved image header byte.
 * The flag also makes older HID profiles reject the image at BEGIN. */
#define UAPS_SPI_IMAGE_FLAG     0x10u
#define UAPS_SPI_IMAGE_OFFSET   28u
#define UAPS_SPI_IMAGE_MARKER   1u
#ifdef UAPS_SPI
#define UAPS_HID_IMAGE_FLAGS    (0xe3u | UAPS_SPI_IMAGE_FLAG)
#elif defined(UAPS_MOUSE)
#define UAPS_HID_IMAGE_FLAGS 0xe3u
#elif defined(UAPS_KEYBOARD)
#define UAPS_HID_IMAGE_FLAGS 0x63u
#endif
#define UAPS_HEADER_SIZE      32u

#define UAPS_MAX_TASKS        4u
#define UAPS_STACK_DEPTH      16u
#define UAPS_MAX_GLOBALS      32u
#define UAPS_MAX_NEOPIXELS    16u
#define UAPS_MAX_BROADCASTS   32u

typedef enum {
    HAT_UNUSED       = 0x00,
    HAT_BOOT         = 0x01,
    HAT_PIN_RISING   = 0x02,
    HAT_PIN_FALLING  = 0x03,
    HAT_TIMER_MS     = 0x04,
    HAT_BROADCAST    = 0x05,
} uaps_trigger_t;

typedef enum {
    OP_NOP              = 0x00, /* 1B: 何もしない */
    OP_HALT             = 0x01, /* 1B: 現在のタスクを終了・停止 */
    OP_YIELD            = 0x02, /* 1B: 協調マルチタスクの制御権を次タスクへ譲る */
    OP_WAIT_MS          = 0x03, /* 1B: ms だけタスクをスリープ待機 */
    OP_BROADCAST        = 0x04, /* 2B: メッセージ ID (0..31) を全タスクへ送信 */
    OP_MILLIS           = 0x05, /* 1B: 起動からの経過ミリ秒をプッシュ */
    OP_MICROS           = 0x06, /* 1B: 経過マイクロ秒（下位31bit）をプッシュ */
    OP_RANDOM           = 0x07, /* 1B: [min, max] の整数乱数を生成 */
    OP_PUSH_0           = 0x10, /* 1B: 定数 0 をプッシュ（1B最適化） */
    OP_PUSH_1           = 0x11, /* 1B: 定数 1 をプッシュ（1B最適化） */
    OP_PUSH_I8          = 0x12, /* 2B: 符号付 8bit 整数 (-128..127) をプッシュ */
    OP_PUSH_I16         = 0x13, /* 3B: 符号付 16bit LE 整数をプッシュ */
    OP_PUSH_I32         = 0x14, /* 5B: 符号付 32bit LE 整数をプッシュ */
    OP_POP              = 0x15, /* 1B: スタック先頭値を破棄 */
    OP_DUP              = 0x16, /* 1B: スタック先頭値を複製 */
    OP_SWAP             = 0x17, /* 1B: スタック上位2要素を入れ替え */
    OP_JMP              = 0x20, /* 3B: 相対16bitオフセットへ無条件分岐 */
    OP_JZ               = 0x21, /* 3B: 先頭が 0 (偽) なら相対分岐（if / if_else 用） */
    OP_JNZ              = 0x22, /* 3B: 先頭が非 0 (真) なら相対分岐（repeat_until 脱出用） */
    OP_LOOP_BEGIN       = 0x23, /* 3B: スタック先頭回数 <= 0 ならポップしてループ終端へ分岐 */
    OP_LOOP_NEXT        = 0x24, /* 3B: 先頭カウンタを減算し > 0 ならループ先頭へ戻り、0でポップ脱出 */
    OP_WAIT_RETRY       = 0x25, /* 3B: 先頭が 0 なら条件式先頭へ戻り他タスクへ譲る（wait_until用） */
    OP_FOREVER_YIELD    = 0x26, /* 3B: ループ先頭へ無条件分岐し必ず YIELD（forever 末尾用） */
    OP_LOAD_G           = 0x30, /* 2B: グローバル変数 [0..31] をプッシュ */
    OP_STORE_G          = 0x31, /* 2B: グローバル変数 [0..31] へ格納 */
    OP_ADD_G            = 0x32, /* 2B: グローバル変数 [0..31] に値を加算 */
    OP_ADD              = 0x40, /* 1B: 加算 (a + b) */
    OP_SUB              = 0x41, /* 1B: 減算 (a - b) */
    OP_MUL              = 0x42, /* 1B: 乗算 (a * b) */
    OP_DIV              = 0x43, /* 1B: 整数除算（b==0 は 0 を返しゼロ除算を安全回避） */
    OP_MOD              = 0x44, /* 1B: 剰余（Scratch準拠の正剰余、b==0 は 0） */
    OP_NEG              = 0x45, /* 1B: 符号反転 (-a) */
    OP_ABS              = 0x46, /* 1B: 絶対値 (|a|) */
    OP_MIN              = 0x47, /* 1B: 最小値 min(a, b) */
    OP_MAX              = 0x48, /* 1B: 最大値 max(a, b) */
    OP_MAP              = 0x49, /* 1B: 範囲線形変換 map(val, inMin, inMax, outMin, outMax) */
    OP_CONSTRAIN        = 0x4A, /* 1B: 範囲制限 clamp(val, lo, hi) */
    OP_EQ               = 0x50, /* 1B: 等価比較 (a == b ? 1 : 0) */
    OP_NEQ              = 0x51, /* 1B: 不等価比較 (a != b ? 1 : 0) */
    OP_LT               = 0x52, /* 1B: 小なり比較 (a < b ? 1 : 0) */
    OP_LE               = 0x53, /* 1B: 以下比較 (a <= b ? 1 : 0) */
    OP_GT               = 0x54, /* 1B: 大なり比較 (a > b ? 1 : 0) */
    OP_GE               = 0x55, /* 1B: 以上比較 (a >= b ? 1 : 0) */
    OP_AND              = 0x56, /* 1B: 論理積 (a && b) */
    OP_OR               = 0x57, /* 1B: 論理和 (a || b) */
    OP_NOT              = 0x58, /* 1B: 論理否定 (!a) */
    OP_BIT_AND          = 0x59, /* 1B: ビット論理積 (a & b) */
    OP_BIT_OR           = 0x5A, /* 1B: ビット論理和 (a | b) */
    OP_BIT_XOR          = 0x5B, /* 1B: ビット排他的論理和 (a ^ b) */
    OP_SHL              = 0x5C, /* 1B: 左シフト (a << (b & 31)) */
    OP_SHR              = 0x5D, /* 1B: 算術右シフト (a >> (b & 31)) */
    OP_PIN_MODE         = 0x60, /* 1B: GPIO モード設定 (pin, mode: 0=IN, 1=OUT, 2=IN_PULLUP) */
    OP_DIGITAL_WRITE    = 0x61, /* 1B: デジタル出力 (pin, val: 0/1) */
    OP_DIGITAL_READ     = 0x62, /* 1B: デジタル入力読取 (pin -> 0/1) */
    OP_DIGITAL_TOGGLE   = 0x63, /* 1B: デジタル出力反転 (pin) */
    OP_ANALOG_READ      = 0x64, /* 1B: 10bit ADC 読取 (pin -> 0..1023) */
    OP_PWM_WRITE        = 0x65, /* 1B: ハードウェア PWM 出力 (pin, duty: 0..255) */
    OP_TONE             = 0x66, /* 1B: ブザー/トーン出力 (pin, freqHz, durationMs) */
    OP_NEO_SET_RGB      = 0x67, /* 1B: WS2812B LED バッファ色設定 (idx, r, g, b) */
    OP_NEO_SHOW         = 0x68, /* 1B: WS2812B 800kHz シリアル送信 (pin, count) */
    OP_NEO_CLEAR        = 0x69, /* 1B: WS2812B 全消灯（送信済みピンへゼロ送信） */
    OP_I2C_INIT         = 0x6A, /* 1B: I2C 初期化 (clockKHz: 100 or 400 on PC1/PC2) */
    OP_I2C_WRITE_REG    = 0x6B, /* 1B: I2C 1バイト書込 (addr7, reg, val -> 0:OK, -1:NACK) */
    OP_I2C_READ_REG     = 0x6C, /* 1B: I2C 1バイト読込 (addr7, reg -> 0..255 or -1) */
    OP_UART_PRINT_INT   = 0x6D, /* 1B: デバッグシリアルへ整数値を送信 */
    OP_SERVO            = 0x6E, /* 1B: Servo位置 (pin, degrees) */
    OP_SERVO_US         = 0x6F, /* 1B: Servoパルス幅 (pin, pulseUs) */
    OP_SONAR_INIT       = 0x70, /* (Trig GPIO, Echo GPIO) */
    OP_SONAR_CM         = 0x71, /* ( -> integer cm; 999 timeout, -1 invalid) */
    OP_KEY_TAP          = 0x72, /* R16 Keyboard: (modifier mask, key usage; 0 releases all) */
    OP_MOUSE_MOVE       = 0x73, /* R17 Mouse: (relative X, relative Y) */
    OP_MOUSE_ACTION     = 0x74, /* R17 Mouse: immediate action/button, (X, Y) */
    OP_SPI_INIT         = 0x75, /* (Hz, mode), board SPI1 pins */
    OP_SPI_WRITE        = 0x76, /* (byte), discard returned byte */
    OP_SPI_READ         = 0x77, /* transmit 0xff, push byte or -1 */
    OP_SYSCALL          = 0xE0, /* 2B: 将来拡張用システムコールフック (HID / OLED / KV 等) */
} uaps_opcode_t;

typedef struct __attribute__((packed)) {
    uint8_t  trigger_type;
    uint8_t  trigger_param;
    uint16_t entry_offset;
} uaps_task_entry_t;

typedef struct __attribute__((packed)) {
    uint8_t           magic[4];
    uint8_t           isa_version;
    uint8_t           flags;
    uint16_t          code_size;
    uint16_t          crc16;
    uint8_t           task_count;
    uint8_t           var_count;
    uaps_task_entry_t tasks[UAPS_MAX_TASKS];
    uint8_t           reserved[4];
} uaps_header_t;

#endif /* UAPS_ISA_OPCODES_H */

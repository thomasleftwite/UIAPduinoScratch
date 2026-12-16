# UAPS-ISA v1.0 仕様書 (UIAPduinoScratch Stack Machine ISA)

- **ターゲットMCU**: WCH CH32V003F4U6 (RV32EC, 48MHz, Flash 16KB, SRAM 2KB, ページ消去単位 64B)
- **VM構成**: 協調マルチタスク最大 4 タスク / 各タスク計算スタック 16 段 (`int32_t`) / グローバル変数 32 スロット (`int32_t`)
- **エンディアン**: Little Endian

## 1. Flash メモリマップ

| 領域 | アドレス範囲 | サイズ | 役割 |
| :--- | :--- | :--- | :--- |
| USB ブートローダ (RV003USB) | `0x08000000` - `0x080007ff` | 2048 B (32 pages) | WebUSB 書き込みローダおよび USB Low-Speed 列挙処理 |
| バイトコード VM + ドライバ | `0x08000800` - `0x08002fff` | 10240 B (160 pages) | ch32v003fun 基盤、4タスクスケジューラ、GPIO/PWM/ADC/I2C/WS2812B、書換プロトコル |
| ユーザーバイトコード領域 | `0x08003000` - `0x08003fff` | 4096 B (64 pages) | 32B ヘッダ + Xcratch から転送されるバイトコード列 |

## 2. SRAM 2KB (2,048 B) 静的メモリ予算

| 項目 | サイズ | セクション | 備考 |
| :--- | ---: | :--- | :--- |
| タスク制御ブロック × 4 (各 stack[16], wait_until, pc, sp, state) | 304 B | .bss (VM Core) | 76B × 4 = 304B（ネストループも operand stack 上で処理し追加配列を排除） |
| グローバル変数領域 globals[32] (int32_t) | 128 B | .bss (VM Core) | 4B × 32 = 128B |
| VM ランタイム状態 (tick, broadcast_mask, rng_state, flags) | 16 B | .bss (VM Core) | スケジューラ・乱数・ブロードキャストビットマスク |
| WS2812B NeoPixel バッファ (最大16LED × GRB 3B) | 48 B | .bss (Driver) | DMA/タイマレス bit-bang 送信用フレームバッファ |
| I2C / GPIO / PWM キャッシュ状態 | 40 B | .bss (Driver) | i2c_buf[16] + pin_modes[16] + pwm_duty[4] |
| シリアル / USB パケット受信フレームバッファ | 72 B | .bss (Protocol) | 64B Flashページ + ヘッダ8B の受信バッファ |
| ch32v003fun ランタイム・システム変数 | 128 B | .data/.bss (SDK) | SysTick / USB / 割り込みベクタ周辺 |
| C コールスタック（最大見積） | 512 B | Stack (Top-down) | ドライバ呼び出し・Flash書込時のローカル変数含む安全枠 |
| **合計見積** | **1248 B / 2,048 B** | **安全余裕 800 B** | 動的メモリ確保 (malloc/GC) 完全禁止 |

## 3. ユーザーバイナリヘッダ (`0x08003000`, 固定 32 バイト)

- `0x00..0x03`: `magic` = `"UAPS"` (`0x55, 0x41, 0x50, 0x53`)
- `0x04`: `isa_version` = `0x01`
- `0x05`: `flags` (`bit0`: autostart, `bit1`: watchdog)
- `0x06..0x07`: `code_size` (`uint16_t` LE, 32Bヘッダ含む有効バイト数, 最大 4096)
- `0x08..0x09`: `crc16` (`uint16_t` LE, CRC16-CCITT poly=`0x1021`, init=`0xFFFF` over `[0x0A .. code_size-1]`)
- `0x0A`: `task_count` (`1..4`)
- `0x0B`: `var_count` (`0..32`)
- `0x0C..0x1B`: `task_entries[4]` (各 4B: `u8 trigger_type`, `u8 trigger_param`, `u16 entry_offset`)
- `0x1C..0x1F`: `reserved[4]` (`0x00`)
- `0x20..`: バイトコード命令列（終端以降は 64B 境界まで `0xFF` パディング）

### ハットトリガー種別

| ID | 定数名 | 用途 | `trigger_param` |
| :--- | :--- | :--- | :--- |
| `0x00` | `HAT_UNUSED` | 未使用 | 0 |
| `0x01` | `HAT_BOOT` | 電源ON / 緑の旗 | 0 |
| `0x02` | `HAT_PIN_RISING` | ピン立ち上がりエッジ | 論理ピン番号 (0..11) |
| `0x03` | `HAT_PIN_FALLING` | ピン立ち下がりエッジ | 論理ピン番号 (0..11) |
| `0x04` | `HAT_TIMER_MS` | 周期タイマー起動 | 周期 × 10ms (1..255) |
| `0x05` | `HAT_BROADCAST` | メッセージ受信 | メッセージID (0..31) |

## 4. 命令セット一覧 (1B オペコード + 可変長オペランド)

| Opcode | Mnemonic | 分類 | オペランド (命令長) | スタック (-pop/+push) | 動作概要 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `0x00` | `NOP` | system | none (1B) | -0 / +0 | 何もしない |
| `0x01` | `HALT` | system | none (1B) | -0 / +0 | 現在のタスクを終了・停止 |
| `0x02` | `YIELD` | system | none (1B) | -0 / +0 | 協調マルチタスクの制御権を次タスクへ譲る |
| `0x03` | `WAIT_MS` | system | none (1B) | -1 / +0 | ms だけタスクをスリープ待機 |
| `0x04` | `BROADCAST` | system | u8 (2B) | -0 / +0 | メッセージ ID (0..31) を全タスクへ送信 |
| `0x05` | `MILLIS` | system | none (1B) | -0 / +1 | 起動からの経過ミリ秒をプッシュ |
| `0x06` | `MICROS` | system | none (1B) | -0 / +1 | 経過マイクロ秒（下位31bit）をプッシュ |
| `0x07` | `RANDOM` | system | none (1B) | -2 / +1 | [min, max] の整数乱数を生成 |
| `0x10` | `PUSH_0` | stack | none (1B) | -0 / +1 | 定数 0 をプッシュ（1B最適化） |
| `0x11` | `PUSH_1` | stack | none (1B) | -0 / +1 | 定数 1 をプッシュ（1B最適化） |
| `0x12` | `PUSH_I8` | stack | i8 (2B) | -0 / +1 | 符号付 8bit 整数 (-128..127) をプッシュ |
| `0x13` | `PUSH_I16` | stack | i16 (3B) | -0 / +1 | 符号付 16bit LE 整数をプッシュ |
| `0x14` | `PUSH_I32` | stack | i32 (5B) | -0 / +1 | 符号付 32bit LE 整数をプッシュ |
| `0x15` | `POP` | stack | none (1B) | -1 / +0 | スタック先頭値を破棄 |
| `0x16` | `DUP` | stack | none (1B) | -1 / +2 | スタック先頭値を複製 |
| `0x17` | `SWAP` | stack | none (1B) | -2 / +2 | スタック上位2要素を入れ替え |
| `0x20` | `JMP` | control | rel16 (3B) | -0 / +0 | 相対16bitオフセットへ無条件分岐 |
| `0x21` | `JZ` | control | rel16 (3B) | -1 / +0 | 先頭が 0 (偽) なら相対分岐（if / if_else 用） |
| `0x22` | `JNZ` | control | rel16 (3B) | -1 / +0 | 先頭が非 0 (真) なら相対分岐（repeat_until 脱出用） |
| `0x23` | `LOOP_BEGIN` | control | rel16 (3B) | -0 / +0 | スタック先頭回数 <= 0 ならポップしてループ終端へ分岐 |
| `0x24` | `LOOP_NEXT` | control | rel16 (3B) | -0 / +0 | 先頭カウンタを減算し > 0 ならループ先頭へ戻り、0でポップ脱出 |
| `0x25` | `WAIT_RETRY` | control | rel16 (3B) | -1 / +0 | 先頭が 0 なら条件式先頭へ戻り他タスクへ譲る（wait_until用） |
| `0x26` | `FOREVER_YIELD` | control | rel16 (3B) | -0 / +0 | ループ先頭へ無条件分岐し必ず YIELD（forever 末尾用） |
| `0x30` | `LOAD_G` | variable | u8 (2B) | -0 / +1 | グローバル変数 [0..31] をプッシュ |
| `0x31` | `STORE_G` | variable | u8 (2B) | -1 / +0 | グローバル変数 [0..31] へ格納 |
| `0x32` | `ADD_G` | variable | u8 (2B) | -1 / +0 | グローバル変数 [0..31] に値を加算 |
| `0x40` | `ADD` | math | none (1B) | -2 / +1 | 加算 (a + b) |
| `0x41` | `SUB` | math | none (1B) | -2 / +1 | 減算 (a - b) |
| `0x42` | `MUL` | math | none (1B) | -2 / +1 | 乗算 (a * b) |
| `0x43` | `DIV` | math | none (1B) | -2 / +1 | 整数除算（b==0 は 0 を返しゼロ除算を安全回避） |
| `0x44` | `MOD` | math | none (1B) | -2 / +1 | 剰余（Scratch準拠の正剰余、b==0 は 0） |
| `0x45` | `NEG` | math | none (1B) | -1 / +1 | 符号反転 (-a) |
| `0x46` | `ABS` | math | none (1B) | -1 / +1 | 絶対値 (|a|) |
| `0x47` | `MIN` | math | none (1B) | -2 / +1 | 最小値 min(a, b) |
| `0x48` | `MAX` | math | none (1B) | -2 / +1 | 最大値 max(a, b) |
| `0x49` | `MAP` | math | none (1B) | -5 / +1 | 範囲線形変換 map(val, inMin, inMax, outMin, outMax) |
| `0x4a` | `CONSTRAIN` | math | none (1B) | -3 / +1 | 範囲制限 clamp(val, lo, hi) |
| `0x50` | `EQ` | logic | none (1B) | -2 / +1 | 等価比較 (a == b ? 1 : 0) |
| `0x51` | `NEQ` | logic | none (1B) | -2 / +1 | 不等価比較 (a != b ? 1 : 0) |
| `0x52` | `LT` | logic | none (1B) | -2 / +1 | 小なり比較 (a < b ? 1 : 0) |
| `0x53` | `LE` | logic | none (1B) | -2 / +1 | 以下比較 (a <= b ? 1 : 0) |
| `0x54` | `GT` | logic | none (1B) | -2 / +1 | 大なり比較 (a > b ? 1 : 0) |
| `0x55` | `GE` | logic | none (1B) | -2 / +1 | 以上比較 (a >= b ? 1 : 0) |
| `0x56` | `AND` | logic | none (1B) | -2 / +1 | 論理積 (a && b) |
| `0x57` | `OR` | logic | none (1B) | -2 / +1 | 論理和 (a || b) |
| `0x58` | `NOT` | logic | none (1B) | -1 / +1 | 論理否定 (!a) |
| `0x59` | `BIT_AND` | logic | none (1B) | -2 / +1 | ビット論理積 (a & b) |
| `0x5a` | `BIT_OR` | logic | none (1B) | -2 / +1 | ビット論理和 (a | b) |
| `0x5b` | `BIT_XOR` | logic | none (1B) | -2 / +1 | ビット排他的論理和 (a ^ b) |
| `0x5c` | `SHL` | logic | none (1B) | -2 / +1 | 左シフト (a << (b & 31)) |
| `0x5d` | `SHR` | logic | none (1B) | -2 / +1 | 算術右シフト (a >> (b & 31)) |
| `0x60` | `PIN_MODE` | peripheral | none (1B) | -2 / +0 | GPIO モード設定 (pin, mode: 0=IN, 1=OUT, 2=IN_PULLUP) |
| `0x61` | `DIGITAL_WRITE` | peripheral | none (1B) | -2 / +0 | デジタル出力 (pin, val: 0/1) |
| `0x62` | `DIGITAL_READ` | peripheral | none (1B) | -1 / +1 | デジタル入力読取 (pin -> 0/1) |
| `0x63` | `DIGITAL_TOGGLE` | peripheral | none (1B) | -1 / +0 | デジタル出力反転 (pin) |
| `0x64` | `ANALOG_READ` | peripheral | none (1B) | -1 / +1 | 10bit ADC 読取 (pin -> 0..1023) |
| `0x65` | `PWM_WRITE` | peripheral | none (1B) | -2 / +0 | ハードウェア PWM 出力 (pin, duty: 0..255) |
| `0x66` | `TONE` | peripheral | none (1B) | -3 / +0 | ブザー/トーン出力 (pin, freqHz, durationMs) |
| `0x67` | `NEO_SET_RGB` | peripheral | none (1B) | -4 / +0 | WS2812B LED バッファ色設定 (idx, r, g, b) |
| `0x68` | `NEO_SHOW` | peripheral | none (1B) | -2 / +0 | WS2812B 800kHz シリアル送信 (pin, count) |
| `0x69` | `NEO_CLEAR` | peripheral | none (1B) | -0 / +0 | WS2812B の色バッファをゼロにし、電源投入後に送信した全ピンへ消灯データを送る |
| `0x6a` | `I2C_INIT` | peripheral | none (1B) | -1 / +0 | I2C 初期化 (clockKHz: 100 or 400 on PC1/PC2) |
| `0x6b` | `I2C_WRITE_REG` | peripheral | none (1B) | -3 / +1 | I2C 1バイト書込 (addr7, reg, val -> 0:OK, -1:NACK) |
| `0x6c` | `I2C_READ_REG` | peripheral | none (1B) | -2 / +1 | I2C 1バイト読込 (addr7, reg -> 0..255 or -1) |
| `0x6d` | `UART_PRINT_INT` | peripheral | none (1B) | -1 / +0 | デバッグシリアルへ整数値を送信 |
| `0xe0` | `SYSCALL` | extension | u8 (2B) | -0 / +0 | 将来拡張用システムコールフック (HID / OLED / KV 等) |

## 5. UIAPduino 標準ピンマッピング (20ピン互換)

| 論理ピンID | Arduino表記 | MCUピン | ADC | PWM | 用途・保護状態 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 0 | D0 / A1 | PA1 | ADC_CH1 | - | 汎用GPIO / ADC入力 |
| 1 | D1 / A0 | PA2 | ADC_CH0 | - | 汎用GPIO / ADC入力 |
| 2 | D2 | PC0 | - | TIM2_CH3 | オンボードLED / PWM |
| 3 | D3 | PC1 | - | - | I2C SDA (標準) |
| 4 | D4 | PC2 | - | - | I2C SCL (標準) |
| 5 | D5 | PC3 | - | TIM1_CH3 | PWM出力 / トーン |
| 6 | D6 / A2 | PC4 | ADC_CH2 | TIM1_CH4 | ADC / PWM出力 |
| 7 | D7 | PC5 | - | - | 汎用GPIO (SPI SCK) |
| 8 | D8 | PC6 | - | - | 汎用GPIO (SPI MOSI) |
| 9 | D9 | PC7 | - | - | 汎用GPIO (SPI MISO) |
| 10 | D10 | PD0 | - | - | WS2812B 推奨 / GPIO |
| 11 | D12 / A3 | PD2 | ADC_CH3 | TIM1_CH1 | ADC / PWM出力 |
| 保護 | D11 (予約) | PD1 | - | - | SWIO デバッグ書込ピン（保護対象） |
| 保護 | USB D+ | PD3 | - | - | RV003USB D+（ユーザー変更不可） |
| 保護 | USB D- | PD4 | - | - | RV003USB D-（ユーザー変更不可） |

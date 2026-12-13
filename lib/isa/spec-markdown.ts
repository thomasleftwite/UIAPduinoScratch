import {
  ISA_OPCODES,
  MEMORY_MAP,
  SRAM_BUDGET,
  TRIGGER_TYPES,
  UIAPDUINO_PINS,
  VM_LIMITS,
} from './opcodes';

export function generateIsaMarkdown(): string {
  const totalSram = SRAM_BUDGET.reduce((acc, row) => acc + row.bytes, 0);

  const memRows = MEMORY_MAP.map(
    (m) =>
      `| ${m.region} | \`0x${m.startAddr.toString(16).padStart(8, '0')}\` - \`0x${m.endAddr.toString(16).padStart(8, '0')}\` | ${m.sizeBytes} B (${m.pages} pages) | ${m.role} |`,
  ).join('\n');

  const sramRows = SRAM_BUDGET.map(
    (s) => `| ${s.item} | ${s.bytes} B | ${s.section} | ${s.note} |`,
  ).join('\n');

  const triggerRows = TRIGGER_TYPES.map(
    (t) => `| \`0x${t.id.toString(16).padStart(2, '0')}\` | \`${t.name}\` | ${t.label} | ${t.paramDesc} |`,
  ).join('\n');

  const opcodeRows = ISA_OPCODES.map(
    (op) =>
      `| \`0x${op.code.toString(16).padStart(2, '0')}\` | \`${op.mnemonic}\` | ${op.category} | ${op.operandType} (${op.sizeBytes}B) | -${op.stackPop} / +${op.stackPush} | ${op.summary} |`,
  ).join('\n');

  const pinRows = UIAPDUINO_PINS.map(
    (p) =>
      `| ${p.logicalId !== null ? p.logicalId : '保護'} | ${p.arduinoPin} | ${p.mcuPin} | ${p.adcChannel} | ${p.pwmTimer} | ${p.specialRole} |`,
  ).join('\n');

  return `# UAPS-ISA v1.0 仕様書 (UIAPduinoScratch Stack Machine ISA)

- **ターゲットMCU**: WCH CH32V003F4U6 (RV32EC, 48MHz, Flash 16KB, SRAM 2KB, ページ消去単位 64B)
- **VM構成**: 協調マルチタスク最大 ${VM_LIMITS.MAX_TASKS} タスク / 各タスク計算スタック ${VM_LIMITS.STACK_DEPTH} 段 (\`int32_t\`) / グローバル変数 ${VM_LIMITS.MAX_GLOBALS} スロット (\`int32_t\`)
- **エンディアン**: Little Endian

## 1. Flash メモリマップ

| 領域 | アドレス範囲 | サイズ | 役割 |
| :--- | :--- | :--- | :--- |
${memRows}

## 2. SRAM 2KB (2,048 B) 静的メモリ予算

| 項目 | サイズ | セクション | 備考 |
| :--- | ---: | :--- | :--- |
${sramRows}
| **合計見積** | **${totalSram} B / 2,048 B** | **安全余裕 ${2048 - totalSram} B** | 動的メモリ確保 (malloc/GC) 完全禁止 |

## 3. ユーザーバイナリヘッダ (\`0x08003000\`, 固定 32 バイト)

- \`0x00..0x03\`: \`magic\` = \`"UAPS"\` (\`0x55, 0x41, 0x50, 0x53\`)
- \`0x04\`: \`isa_version\` = \`0x01\`
- \`0x05\`: \`flags\` (\`bit0\`: autostart, \`bit1\`: watchdog)
- \`0x06..0x07\`: \`code_size\` (\`uint16_t\` LE, 32Bヘッダ含む有効バイト数, 最大 4096)
- \`0x08..0x09\`: \`crc16\` (\`uint16_t\` LE, CRC16-CCITT poly=\`0x1021\`, init=\`0xFFFF\` over \`[0x0A .. code_size-1]\`)
- \`0x0A\`: \`task_count\` (\`1..4\`)
- \`0x0B\`: \`var_count\` (\`0..32\`)
- \`0x0C..0x1B\`: \`task_entries[4]\` (各 4B: \`u8 trigger_type\`, \`u8 trigger_param\`, \`u16 entry_offset\`)
- \`0x1C..0x1F\`: \`reserved[4]\` (\`0x00\`)
- \`0x20..\`: バイトコード命令列（終端以降は 64B 境界まで \`0xFF\` パディング）

### ハットトリガー種別

| ID | 定数名 | 用途 | \`trigger_param\` |
| :--- | :--- | :--- | :--- |
${triggerRows}

## 4. 命令セット一覧 (1B オペコード + 可変長オペランド)

| Opcode | Mnemonic | 分類 | オペランド (命令長) | スタック (-pop/+push) | 動作概要 |
| :--- | :--- | :--- | :--- | :--- | :--- |
${opcodeRows}

## 5. UIAPduino 標準ピンマッピング (20ピン互換)

| 論理ピンID | Arduino表記 | MCUピン | ADC | PWM | 用途・保護状態 |
| :--- | :--- | :--- | :--- | :--- | :--- |
${pinRows}
`;
}

export function generateIsaCHeader(): string {
  const enumEntries = ISA_OPCODES.map(
    (op) => `    OP_${op.mnemonic.padEnd(16, ' ')} = 0x${op.code.toString(16).padStart(2, '0').toUpperCase()}, /* ${op.sizeBytes}B: ${op.summary} */`,
  ).join('\n');

  const triggerEntries = TRIGGER_TYPES.map(
    (t) => `    ${t.name.padEnd(16, ' ')} = 0x${t.id.toString(16).padStart(2, '0').toUpperCase()},`,
  ).join('\n');

  return `/* Auto-generated single source of truth from UAPS-ISA v1.0 */
#ifndef UAPS_ISA_OPCODES_H
#define UAPS_ISA_OPCODES_H

#include <stdint.h>

#define UAPS_MAGIC_0          'U'
#define UAPS_MAGIC_1          'A'
#define UAPS_MAGIC_2          'P'
#define UAPS_MAGIC_3          'S'
#define UAPS_ISA_VERSION      0x01u

#define UAPS_USER_FLASH_BASE  0x08003000u
#define UAPS_USER_FLASH_SIZE  4096u
#define UAPS_FLASH_PAGE_SIZE  64u
#define UAPS_HEADER_SIZE      32u

#define UAPS_MAX_TASKS        ${VM_LIMITS.MAX_TASKS}u
#define UAPS_STACK_DEPTH      ${VM_LIMITS.STACK_DEPTH}u
#define UAPS_MAX_GLOBALS      ${VM_LIMITS.MAX_GLOBALS}u
#define UAPS_MAX_NEOPIXELS    ${VM_LIMITS.MAX_NEOPIXELS}u
#define UAPS_MAX_BROADCASTS   ${VM_LIMITS.MAX_BROADCASTS}u

typedef enum {
${triggerEntries}
} uaps_trigger_t;

typedef enum {
${enumEntries}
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
`;
}

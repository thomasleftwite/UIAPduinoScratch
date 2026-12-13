import {
  ISA_OPCODES,
  OPCODE_BY_CODE,
  OPCODE_BY_MNEMONIC,
  TRIGGER_TYPES,
  VM_LIMITS,
} from './opcodes';

export interface TaskHeaderEntry {
  triggerType: number;
  triggerParam: number;
  entryOffset: number;
}

export interface DecodedInstruction {
  offset: number;
  opcode: number;
  mnemonic: string;
  operand: number | null;
  targetOffset: number | null;
  bytes: number[];
  sizeBytes: number;
}

export interface DiagnosticItem {
  severity: 'info' | 'warning' | 'error';
  message: string;
}

export interface AssemblyTaskInput {
  triggerType: number;
  triggerParam: number;
  code: number[];
}

export interface AssemblyResult {
  ok: boolean;
  bytes: Uint8Array;
  rawCodeBytes: number;
  paddedBytes: number;
  pagesUsed: number;
  crc16: number;
  taskEntries: TaskHeaderEntry[];
  instructions: DecodedInstruction[];
  diagnostics: DiagnosticItem[];
  maxEstimatedStack: number;
}

export interface IsaPreset {
  id: string;
  title: string;
  description: string;
  source: string;
}

export function crc16Ccitt(data: Uint8Array, start = 0, end = data.length): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

export function buildUserBinary(
  tasks: AssemblyTaskInput[],
  flags = 0x01,
  varCount = 0,
): Uint8Array {
  const activeTasks = tasks.slice(0, VM_LIMITS.MAX_TASKS);
  let totalCodeLen = 0;
  for (const t of activeTasks) {
    totalCodeLen += t.code.length;
  }

  const rawSize = VM_LIMITS.HEADER_SIZE_BYTES + totalCodeLen;
  const pageCount = Math.max(
    1,
    Math.ceil(rawSize / VM_LIMITS.PAGE_SIZE_BYTES),
  );
  const paddedSize = pageCount * VM_LIMITS.PAGE_SIZE_BYTES;
  const out = new Uint8Array(paddedSize);
  out.fill(0xff);

  // 0x00..0x03: Magic 'UAPS'
  out[0] = VM_LIMITS.MAGIC_BYTES[0];
  out[1] = VM_LIMITS.MAGIC_BYTES[1];
  out[2] = VM_LIMITS.MAGIC_BYTES[2];
  out[3] = VM_LIMITS.MAGIC_BYTES[3];

  // 0x04: ISA version, 0x05: flags
  out[4] = VM_LIMITS.ISA_VERSION;
  out[5] = flags & 0xff;

  // 0x06..0x07: code_size (unpadded valid payload size including 32B header)
  out[6] = rawSize & 0xff;
  out[7] = (rawSize >> 8) & 0xff;

  // 0x0A: task_count, 0x0B: var_count
  out[10] = activeTasks.length & 0xff;
  out[11] = Math.min(VM_LIMITS.MAX_GLOBALS, Math.max(0, varCount));

  // 0x0C..0x1B: 4 task descriptors (4B each)
  let cursor = VM_LIMITS.HEADER_SIZE_BYTES;
  for (let i = 0; i < VM_LIMITS.MAX_TASKS; i++) {
    const base = 12 + i * 4;
    if (i < activeTasks.length) {
      const task = activeTasks[i];
      out[base] = task.triggerType & 0xff;
      out[base + 1] = task.triggerParam & 0xff;
      out[base + 2] = cursor & 0xff;
      out[base + 3] = (cursor >> 8) & 0xff;
      out.set(task.code, cursor);
      cursor += task.code.length;
    } else {
      out[base] = 0;
      out[base + 1] = 0;
      out[base + 2] = 0;
      out[base + 3] = 0;
    }
  }

  // 0x1C..0x1F: reserved 4 bytes zeroed
  out[28] = 0;
  out[29] = 0;
  out[30] = 0;
  out[31] = 0;

  // 0x08..0x09: CRC16-CCITT over [0x0A .. rawSize - 1]
  const crc = crc16Ccitt(out, 10, rawSize);
  out[8] = crc & 0xff;
  out[9] = (crc >> 8) & 0xff;

  return out;
}

function parseTriggerDirective(tokens: string[]): {type: number; param: number} | null {
  const kind = (tokens[1] ?? 'boot').toLowerCase();
  const param = tokens[2] ? Number.parseInt(tokens[2], 0) : 0;
  if (Number.isNaN(param)) return null;

  switch (kind) {
    case 'boot':
    case 'flag':
      return {type: 0x01, param: 0};
    case 'pin_rising':
    case 'rising':
      return {type: 0x02, param: param & 0xff};
    case 'pin_falling':
    case 'falling':
      return {type: 0x03, param: param & 0xff};
    case 'timer':
    case 'timer_ms':
      return {type: 0x04, param: Math.max(1, Math.min(255, Math.round(param / 10)))};
    case 'broadcast':
      return {type: 0x05, param: param & 31};
    default:
      return null;
  }
}

function pushSigned16(arr: number[], val: number) {
  const v = val & 0xffff;
  arr.push(v & 0xff, (v >> 8) & 0xff);
}

function pushSigned32(arr: number[], val: number) {
  arr.push(val & 0xff, (val >> 8) & 0xff, (val >> 16) & 0xff, (val >> 24) & 0xff);
}

export function assembleProgram(source: string): AssemblyResult {
  const diagnostics: DiagnosticItem[] = [];
  const lines = source.split(/\r?\n/);

  interface ParsedTask {
    triggerType: number;
    triggerParam: number;
    labels: Map<string, number>;
    items: Array<{
      lineNo: number;
      offset: number;
      mnemonic: string;
      rawArg: string | null;
    }>;
    byteLength: number;
  }

  const tasks: ParsedTask[] = [];
  let currentTask: ParsedTask | null = null;
  let maxVarUsed = 0;

  const ensureDefaultTask = () => {
    if (!currentTask) {
      currentTask = {
        triggerType: 0x01,
        triggerParam: 0,
        labels: new Map(),
        items: [],
        byteLength: 0,
      };
      tasks.push(currentTask);
    }
  };

  // Pass 1: parse directives, labels, instruction sizes
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const noComment = lines[idx].split(';')[0].trim();
    if (!noComment) continue;

    if (noComment.startsWith('.task')) {
      const tokens = noComment.split(/\s+/);
      const parsed = parseTriggerDirective(tokens);
      if (!parsed) {
        diagnostics.push({
          severity: 'error',
          message: `L${lineNo}: 不正な .task ディレクティブ "${noComment}"`,
        });
        continue;
      }
      if (tasks.length >= VM_LIMITS.MAX_TASKS) {
        diagnostics.push({
          severity: 'error',
          message: `L${lineNo}: タスク数が上限 (${VM_LIMITS.MAX_TASKS}) を超えています`,
        });
        continue;
      }
      currentTask = {
        triggerType: parsed.type,
        triggerParam: parsed.param,
        labels: new Map(),
        items: [],
        byteLength: 0,
      };
      tasks.push(currentTask);
      continue;
    }

    ensureDefaultTask();
    const active = currentTask!;

    if (noComment.endsWith(':')) {
      const labelName = noComment.slice(0, -1).trim();
      if (!labelName || active.labels.has(labelName)) {
        diagnostics.push({
          severity: 'error',
          message: `L${lineNo}: ラベル "${labelName}" が空または重複しています`,
        });
      } else {
        active.labels.set(labelName, active.byteLength);
      }
      continue;
    }

    const parts = noComment.split(/[\s,]+/).filter(Boolean);
    const mnemonic = parts[0].toUpperCase();
    const def = OPCODE_BY_MNEMONIC.get(mnemonic);
    if (!def) {
      diagnostics.push({
        severity: 'error',
        message: `L${lineNo}: 未知の命令 "${mnemonic}"`,
      });
      continue;
    }

    const rawArg = parts[1] ?? null;
    if (def.operandType !== 'none' && rawArg === null) {
      diagnostics.push({
        severity: 'error',
        message: `L${lineNo}: 命令 ${mnemonic} にはオペランドが必要です`,
      });
      continue;
    }

    active.items.push({
      lineNo,
      offset: active.byteLength,
      mnemonic,
      rawArg,
    });
    active.byteLength += def.sizeBytes;
  }

  if (tasks.length === 0) {
    diagnostics.push({
      severity: 'error',
      message: '命令が存在しません。少なくとも1つの命令を記述してください。',
    });
    return {
      ok: false,
      bytes: new Uint8Array(0),
      rawCodeBytes: 0,
      paddedBytes: 0,
      pagesUsed: 0,
      crc16: 0,
      taskEntries: [],
      instructions: [],
      diagnostics,
      maxEstimatedStack: 0,
    };
  }

  // Pass 2: encode bytes & resolve relative jumps
  const encodedTasks: AssemblyTaskInput[] = [];
  for (const task of tasks) {
    const code: number[] = [];
    for (const item of task.items) {
      const def = OPCODE_BY_MNEMONIC.get(item.mnemonic)!;
      code.push(def.code);

      if (def.operandType === 'none') continue;

      const argStr = item.rawArg!;
      if (def.operandType === 'rel16') {
        let rel = 0;
        if (task.labels.has(argStr)) {
          const target = task.labels.get(argStr)!;
          rel = target - (item.offset + def.sizeBytes);
        } else {
          const num = Number.parseInt(argStr, 0);
          if (Number.isNaN(num)) {
            diagnostics.push({
              severity: 'error',
              message: `L${item.lineNo}: 未定義のラベル "${argStr}"`,
            });
          } else {
            rel = num;
          }
        }
        if (rel < -32768 || rel > 32767) {
          diagnostics.push({
            severity: 'error',
            message: `L${item.lineNo}: 分岐オフセットが 16bit 範囲外です (${rel})`,
          });
        }
        pushSigned16(code, rel);
      } else {
        const val = Number.parseInt(argStr, 0);
        if (Number.isNaN(val)) {
          diagnostics.push({
            severity: 'error',
            message: `L${item.lineNo}: 数値オペランドが不正です "${argStr}"`,
          });
          continue;
        }
        if (def.operandType === 'u8') {
          if (val < 0 || val > 255) {
            diagnostics.push({
              severity: 'warning',
              message: `L${item.lineNo}: u8 値 (${val}) が 0..255 を超えています（下位8bit使用）`,
            });
          }
          if (def.code === 0x30 || def.code === 0x31 || def.code === 0x32) {
            maxVarUsed = Math.max(maxVarUsed, (val & 31) + 1);
          }
          code.push(val & 0xff);
        } else if (def.operandType === 'i8') {
          if (val < -128 || val > 127) {
            diagnostics.push({
              severity: 'warning',
              message: `L${item.lineNo}: i8 値 (${val}) が -128..127 を超えています`,
            });
          }
          code.push(val & 0xff);
        } else if (def.operandType === 'i16') {
          pushSigned16(code, val);
        } else if (def.operandType === 'i32') {
          pushSigned32(code, val);
        }
      }
    }
    encodedTasks.push({
      triggerType: task.triggerType,
      triggerParam: task.triggerParam,
      code,
    });
  }

  const bytes = buildUserBinary(encodedTasks, 0x01, maxVarUsed);
  const dis = disassembleBinary(bytes);
  const mergedDiagnostics = [...diagnostics, ...dis.diagnostics];
  const hasError = mergedDiagnostics.some((d) => d.severity === 'error');

  return {
    ok: !hasError,
    bytes,
    rawCodeBytes: dis.rawCodeBytes,
    paddedBytes: bytes.length,
    pagesUsed: bytes.length / VM_LIMITS.PAGE_SIZE_BYTES,
    crc16: dis.crc16,
    taskEntries: dis.taskEntries,
    instructions: dis.instructions,
    diagnostics: mergedDiagnostics,
    maxEstimatedStack: dis.maxEstimatedStack,
  };
}

export function disassembleBinary(bytes: Uint8Array): {
  rawCodeBytes: number;
  crc16: number;
  taskEntries: TaskHeaderEntry[];
  instructions: DecodedInstruction[];
  diagnostics: DiagnosticItem[];
  maxEstimatedStack: number;
} {
  const diagnostics: DiagnosticItem[] = [];
  const taskEntries: TaskHeaderEntry[] = [];
  const instructions: DecodedInstruction[] = [];

  if (bytes.length < VM_LIMITS.HEADER_SIZE_BYTES) {
    diagnostics.push({
      severity: 'error',
      message: 'バイナリサイズがヘッダ長 (32B) 未満です',
    });
    return {rawCodeBytes: 0, crc16: 0, taskEntries, instructions, diagnostics, maxEstimatedStack: 0};
  }

  if (bytes.length > VM_LIMITS.USER_FLASH_BYTES) {
    diagnostics.push({
      severity: 'error',
      message: `ユーザー領域上限 (4096B) を超過しています (${bytes.length}B)`,
    });
  }

  if (bytes.length % VM_LIMITS.PAGE_SIZE_BYTES !== 0) {
    diagnostics.push({
      severity: 'warning',
      message: `64B Flashページ境界に揃っていません (${bytes.length}B)`,
    });
  }

  const magicOk =
    bytes[0] === VM_LIMITS.MAGIC_BYTES[0] &&
    bytes[1] === VM_LIMITS.MAGIC_BYTES[1] &&
    bytes[2] === VM_LIMITS.MAGIC_BYTES[2] &&
    bytes[3] === VM_LIMITS.MAGIC_BYTES[3];

  if (!magicOk) {
    diagnostics.push({
      severity: 'error',
      message: 'マジックヘッダ "UAPS" が一致しません',
    });
  }

  const rawCodeBytes = bytes[6] | (bytes[7] << 8);
  const storedCrc = bytes[8] | (bytes[9] << 8);
  const taskCount = bytes[10];

  if (rawCodeBytes < VM_LIMITS.HEADER_SIZE_BYTES || rawCodeBytes > bytes.length) {
    diagnostics.push({
      severity: 'error',
      message: `header.code_size (${rawCodeBytes}B) が不正です`,
    });
  } else {
    const calcCrc = crc16Ccitt(bytes, 10, rawCodeBytes);
    if (calcCrc !== storedCrc) {
      diagnostics.push({
        severity: 'error',
        message: `CRC16不一致 (header=0x${storedCrc.toString(16).padStart(4, '0')}, calc=0x${calcCrc.toString(16).padStart(4, '0')})`,
      });
    }
  }

  for (let i = 0; i < Math.min(taskCount, VM_LIMITS.MAX_TASKS); i++) {
    const base = 12 + i * 4;
    taskEntries.push({
      triggerType: bytes[base],
      triggerParam: bytes[base + 1],
      entryOffset: bytes[base + 2] | (bytes[base + 3] << 8),
    });
  }

  const codeEnd = Math.min(rawCodeBytes, bytes.length);
  let pc = VM_LIMITS.HEADER_SIZE_BYTES;
  while (pc < codeEnd) {
    const op = bytes[pc];
    const def = OPCODE_BY_CODE.get(op);
    if (!def) {
      diagnostics.push({
        severity: 'error',
        message: `0x${pc.toString(16).padStart(4, '0')}: 未知のオペコード 0x${op.toString(16).padStart(2, '0')}`,
      });
      break;
    }
    if (pc + def.sizeBytes > codeEnd) {
      diagnostics.push({
        severity: 'error',
        message: `0x${pc.toString(16).padStart(4, '0')}: 命令 ${def.mnemonic} のオペランドが終端を超えています`,
      });
      break;
    }

    let operand: number | null = null;
    let targetOffset: number | null = null;

    if (def.operandType === 'u8') {
      operand = bytes[pc + 1];
    } else if (def.operandType === 'i8') {
      const u = bytes[pc + 1];
      operand = u >= 0x80 ? u - 0x100 : u;
    } else if (def.operandType === 'i16' || def.operandType === 'rel16') {
      const u = bytes[pc + 1] | (bytes[pc + 2] << 8);
      operand = u >= 0x8000 ? u - 0x10000 : u;
      if (def.operandType === 'rel16') {
        targetOffset = pc + def.sizeBytes + operand;
        if (targetOffset < VM_LIMITS.HEADER_SIZE_BYTES || targetOffset >= codeEnd) {
          diagnostics.push({
            severity: 'error',
            message: `0x${pc.toString(16).padStart(4, '0')}: ${def.mnemonic} の分岐先 (0x${targetOffset.toString(16)}) がコード領域外です`,
          });
        }
      }
    } else if (def.operandType === 'i32') {
      const u =
        bytes[pc + 1] |
        (bytes[pc + 2] << 8) |
        (bytes[pc + 3] << 16) |
        (bytes[pc + 4] << 24);
      operand = u | 0;
    }

    instructions.push({
      offset: pc,
      opcode: op,
      mnemonic: def.mnemonic,
      operand,
      targetOffset,
      bytes: Array.from(bytes.slice(pc, pc + def.sizeBytes)),
      sizeBytes: def.sizeBytes,
    });

    pc += def.sizeBytes;
  }

  // Static stack depth estimation per task slice (linear + loop invariants)
  let maxEstimatedStack = 0;
  for (let t = 0; t < taskEntries.length; t++) {
    const start = taskEntries[t].entryOffset;
    const end = t + 1 < taskEntries.length ? taskEntries[t + 1].entryOffset : codeEnd;
    let depth = 0;
    for (const instr of instructions) {
      if (instr.offset < start || instr.offset >= end) continue;
      const def = OPCODE_BY_CODE.get(instr.opcode)!;
      if (depth - def.stackPop < 0) {
        diagnostics.push({
          severity: 'warning',
          message: `Task${t} 0x${instr.offset.toString(16).padStart(4, '0')}: 静的解析でスタックアンダーフローの可能性 (${def.mnemonic})`,
        });
      }
      const exitPop = instr.opcode === 0x24 ? 1 : 0;
      depth = Math.max(0, depth - def.stackPop + def.stackPush - exitPop);
      if (depth > maxEstimatedStack) maxEstimatedStack = depth;
      if (depth > VM_LIMITS.STACK_DEPTH) {
        diagnostics.push({
          severity: 'error',
          message: `Task${t}: スタック深さ (${depth}) が上限 ${VM_LIMITS.STACK_DEPTH} を超えています`,
        });
      }
    }
  }

  if (diagnostics.length === 0) {
    diagnostics.push({
      severity: 'info',
      message: `検証合格: ${instructions.length} 命令 / ${rawCodeBytes}B (64B×${bytes.length / 64}ページ) / 最大スタック ${maxEstimatedStack}/${VM_LIMITS.STACK_DEPTH}`,
    });
  }

  return {
    rawCodeBytes,
    crc16: storedCrc,
    taskEntries,
    instructions,
    diagnostics,
    maxEstimatedStack,
  };
}

export function formatTriggerLabel(type: number, param: number): string {
  const def = TRIGGER_TYPES.find((t) => t.id === type);
  if (!def) return `UNKNOWN(0x${type.toString(16)})`;
  if (type === 0x04) return `${def.label} (${param * 10}ms)`;
  if (type === 0x02 || type === 0x03 || type === 0x05) return `${def.label} (#${param})`;
  return def.label;
}

export const ISA_PRESETS: IsaPreset[] = [
  {
    id: 'blink_pwm_dual',
    title: '2タスク並列: Lチカ(PC0) + PWM呼吸(PC3)',
    description: 'オンボードLEDの500ms点滅と、PC3へのPWM滑らか調光を独立2タスクで同時実行します。',
    source: `; タスク0: オンボードLED (論理ピン2 = PC0) を500msごとに反転
.task boot
  PUSH_I8 2
  PUSH_1
  PIN_MODE
loop_led:
  PUSH_I8 2
  DIGITAL_TOGGLE
  PUSH_I16 500
  WAIT_MS
  FOREVER_YIELD loop_led

; タスク1: PC3 (論理ピン5) PWM呼吸LED (0 -> 255 -> 0)
.task boot
  PUSH_0
  STORE_G 0
loop_pwm:
  ; 0..255 へ上昇 (5ステップ×51回)
  PUSH_I8 51
  LOOP_BEGIN fade_up_end
fade_up_body:
  PUSH_I8 5
  LOAD_G 0
  PWM_WRITE
  PUSH_I8 5
  ADD_G 0
  PUSH_I8 20
  WAIT_MS
  LOOP_NEXT fade_up_body
fade_up_end:
  ; 255..0 へ下降
  PUSH_I8 51
  LOOP_BEGIN fade_down_end
fade_down_body:
  PUSH_I8 5
  LOAD_G 0
  PWM_WRITE
  PUSH_I8 -5
  ADD_G 0
  PUSH_I8 20
  WAIT_MS
  LOOP_NEXT fade_down_body
fade_down_end:
  FOREVER_YIELD loop_pwm`,
  },
  {
    id: 'adc_map_neopixel',
    title: 'ADC連動 MAP変換 + WS2812B 制御',
    description: 'PA2 (論理ピン1) の10bit ADC値 (0..1023) を OP_MAP で 0..255 に線形変換し、PWMとNeoPixelに反映します。',
    source: `.task boot
  NEO_CLEAR
main_loop:
  ; val = analogRead(1) -> map(0..1023 -> 0..255) -> g[0]
  PUSH_1
  ANALOG_READ
  PUSH_0
  PUSH_I16 1023
  PUSH_0
  PUSH_I16 255
  MAP
  STORE_G 0

  ; PC3 (論理ピン5) へPWM反映
  PUSH_I8 5
  LOAD_G 0
  PWM_WRITE

  ; NeoPixel #0 の赤・青成分を連動させて PD0 (論理ピン10) へ送信
  PUSH_0
  LOAD_G 0
  PUSH_0
  PUSH_I16 255
  LOAD_G 0
  SUB
  NEO_SET_RGB
  PUSH_I8 10
  PUSH_1
  NEO_SHOW

  PUSH_I8 30
  WAIT_MS
  FOREVER_YIELD main_loop`,
  },
  {
    id: 'multitask_broadcast',
    title: '4タスク協調 + WAIT_RETRY + ブロードキャスト',
    description: 'ボタン押下待機、タイマー周期実行、ブロードキャスト受信を含む最大4タスク構成のテストプログラム。',
    source: `; タスク0: 起動後、ピン0がLOWになるまで待機しブロードキャスト#1送信
.task boot
  PUSH_0
  PUSH_I8 2
  PIN_MODE
wait_btn:
  PUSH_0
  DIGITAL_READ
  PUSH_0
  EQ
  WAIT_RETRY wait_btn
  BROADCAST 1
  HALT

; タスク1: ブロードキャスト#1を受けたらPC0を3回点滅
.task broadcast 1
  PUSH_I8 2
  PUSH_1
  PIN_MODE
  PUSH_I8 3
  LOOP_BEGIN blink_done
blink_body:
  PUSH_I8 2
  PUSH_1
  DIGITAL_WRITE
  PUSH_I8 120
  WAIT_MS
  PUSH_I8 2
  PUSH_0
  DIGITAL_WRITE
  PUSH_I8 120
  WAIT_MS
  LOOP_NEXT blink_body
blink_done:
  HALT

; タスク2: 100ms周期タイマーでカウンタ変数 g[2] を更新
.task timer 100
  PUSH_1
  ADD_G 2
  HALT

; タスク3: ピン立ち下がり割り込みタスク
.task pin_falling 7
  LOAD_G 2
  UART_PRINT_INT
  HALT`,
  },
  {
    id: 'i2c_sensor_branch',
    title: 'I2C 初期化 + レジスタ読取 + 条件分岐',
    description: 'PC1/PC2 で I2C 400kHz を初期化し、アドレス 0x3C / 0x48 のデバイスから値を読んで条件分岐します。',
    source: `.task boot
  PUSH_I16 400
  I2C_INIT
  PUSH_I8 2
  PUSH_1
  PIN_MODE
poll_i2c:
  ; I2C addr=0x48, reg=0x00 を読取
  PUSH_I8 72
  PUSH_0
  I2C_READ_REG
  DUP
  STORE_G 0
  ; 読取値 >= 30 ならオンボードLED点灯、それ以外は消灯
  PUSH_I8 30
  GE
  JZ led_off
  PUSH_I8 2
  PUSH_1
  DIGITAL_WRITE
  JMP next_cycle
led_off:
  PUSH_I8 2
  PUSH_0
  DIGITAL_WRITE
next_cycle:
  PUSH_I16 250
  WAIT_MS
  FOREVER_YIELD poll_i2c`,
  },
];

export {ISA_OPCODES};

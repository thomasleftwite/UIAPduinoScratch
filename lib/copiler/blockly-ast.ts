import {VM_LIMITS} from '@/lib/isa/opcodes';
import {
  buildUserBinary,
  disassembleBinary,
  type AssemblyTaskInput,
  type DecodedInstruction,
  type DiagnosticItem,
  type TaskHeaderEntry,
} from '@/lib/isa/binary';

/* --- Scratch 3.0 / Blockly AST Data Structures (blocks._blocks) --- */

export interface ScratchInputRef {
  name: string;
  block: string | null;
  shadow: string | null;
}

export interface ScratchFieldRef {
  name: string;
  value: string | number;
  id?: string;
}

export interface ScratchBlockNode {
  id: string;
  opcode: string;
  next: string | null;
  parent: string | null;
  topLevel?: boolean;
  shadow?: boolean;
  inputs: Record<string, ScratchInputRef>;
  fields: Record<string, ScratchFieldRef>;
}

export type BlockTreeMap = Record<string, ScratchBlockNode>;

export type AstNodeKind = 'hat' | 'statement' | 'substack' | 'reporter' | 'boolean';

export interface AstTraceNode {
  blockId: string;
  opcode: string;
  kind: AstNodeKind;
  offsetStart: number;
  offsetEnd: number;
  children: AstTraceNode[];
}

export interface TranspileResult {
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
  variableMap: Array<{name: string; slot: number}>;
  broadcastMap: Array<{name: string; id: number}>;
  astTrace: AstTraceNode[];
}

/* --- Extensible Transpiler Compiler Context & Registry --- */

export interface CompilerContext {
  readonly blocks: BlockTreeMap;
  emitU8(byte: number): void;
  emitI8(val: number): void;
  emitI16(val: number): void;
  emitI32(val: number): void;
  emitPushInt(val: number): void;
  emitJumpPlaceholder(opcode: number): number;
  patchJump(placeholderOffset: number, targetPc?: number): void;
  emitJumpBack(opcode: number, targetPc: number): void;
  currentOffset(): number;
  compileInputValue(block: ScratchBlockNode, inputName: string, defaultVal?: number): void;
  compileInputBoolean(block: ScratchBlockNode, inputName: string): void;
  compileSubstack(block: ScratchBlockNode, inputName: string): void;
  getFieldString(block: ScratchBlockNode, fieldName: string, fallback?: string): string;
  getFieldNumber(block: ScratchBlockNode, fieldName: string, fallback?: number): number;
  allocVariable(name: string): number;
  allocBroadcast(name: string): number;
  warn(message: string): void;
  error(message: string): void;
}

export type HatHandler = (
  block: ScratchBlockNode,
  ctx: CompilerContext,
) => {triggerType: number; triggerParam: number} | null;

export type StatementHandler = (block: ScratchBlockNode, ctx: CompilerContext) => void;
export type ReporterHandler = (block: ScratchBlockNode, ctx: CompilerContext) => void;

export class BlockCompilerRegistry {
  private hats = new Map<string, HatHandler>();
  private statements = new Map<string, StatementHandler>();
  private reporters = new Map<string, ReporterHandler>();

  public registerHat(opcode: string, handler: HatHandler): this {
    this.hats.set(opcode, handler);
    return this;
  }

  public registerStatement(opcode: string, handler: StatementHandler): this {
    this.statements.set(opcode, handler);
    return this;
  }

  public registerReporter(opcode: string, handler: ReporterHandler): this {
    this.reporters.set(opcode, handler);
    return this;
  }

  public getHat(opcode: string): HatHandler | undefined {
    return this.hats.get(opcode);
  }

  public getStatement(opcode: string): StatementHandler | undefined {
    return this.statements.get(opcode);
  }

  public getReporter(opcode: string): ReporterHandler | undefined {
    return this.reporters.get(opcode);
  }

  public listRegisteredOpcodes(): {
    hats: string[];
    statements: string[];
    reporters: string[];
  } {
    return {
      hats: Array.from(this.hats.keys()),
      statements: Array.from(this.statements.keys()),
      reporters: Array.from(this.reporters.keys()),
    };
  }
}

export function createDefaultRegistry(): BlockCompilerRegistry {
  const reg = new BlockCompilerRegistry();

  // 1. Hat (Event) Blocks
  reg
    .registerHat('event_whenflagclicked', () => ({triggerType: 0x01, triggerParam: 0}))
    .registerHat('uiapduino_whenBoot', () => ({triggerType: 0x01, triggerParam: 0}))
    .registerHat('event_whenbroadcastreceived', (b, ctx) => {
      const msgName = ctx.getFieldString(b, 'BROADCAST_OPTION', 'msg0');
      return {triggerType: 0x05, triggerParam: ctx.allocBroadcast(msgName)};
    })
    .registerHat('uiapduino_whenPinRising', (b, ctx) => ({
      triggerType: 0x02,
      triggerParam: ctx.getFieldNumber(b, 'PIN', 0) & 0xff,
    }))
    .registerHat('uiapduino_whenPinFalling', (b, ctx) => ({
      triggerType: 0x03,
      triggerParam: ctx.getFieldNumber(b, 'PIN', 0) & 0xff,
    }))
    .registerHat('uiapduino_whenTimerMs', (b, ctx) => {
      const ms = ctx.getFieldNumber(b, 'MS', 100);
      return {
        triggerType: 0x04,
        triggerParam: Math.max(1, Math.min(255, Math.round(ms / 10))),
      };
    });

  // 2. Standard Control & Statement Blocks (Backpatching C-Blocks)
  reg
    .registerStatement('control_wait', (b, ctx) => {
      ctx.compileInputValue(b, 'DURATION', 1);
      // Scratch wait uses seconds; UIAPduino extension waitMs uses ms
      ctx.emitPushInt(1000);
      ctx.emitU8(0x42); // MUL
      ctx.emitU8(0x03); // WAIT_MS
    })
    .registerStatement('uiapduino_waitMs', (b, ctx) => {
      ctx.compileInputValue(b, 'MS', 100);
      ctx.emitU8(0x03); // WAIT_MS
    })
    .registerStatement('control_forever', (b, ctx) => {
      const loopStart = ctx.currentOffset();
      ctx.compileSubstack(b, 'SUBSTACK');
      ctx.emitJumpBack(0x26, loopStart); // FOREVER_YIELD
    })
    .registerStatement('control_repeat', (b, ctx) => {
      ctx.compileInputValue(b, 'TIMES', 10);
      const loopBeginPatch = ctx.emitJumpPlaceholder(0x23); // LOOP_BEGIN -> end
      const bodyStart = ctx.currentOffset();
      ctx.compileSubstack(b, 'SUBSTACK');
      ctx.emitJumpBack(0x24, bodyStart); // LOOP_NEXT -> bodyStart
      ctx.patchJump(loopBeginPatch);
    })
    .registerStatement('control_if', (b, ctx) => {
      ctx.compileInputBoolean(b, 'CONDITION');
      const jzPatch = ctx.emitJumpPlaceholder(0x21); // JZ -> end
      ctx.compileSubstack(b, 'SUBSTACK');
      ctx.patchJump(jzPatch);
    })
    .registerStatement('control_if_else', (b, ctx) => {
      ctx.compileInputBoolean(b, 'CONDITION');
      const jzElsePatch = ctx.emitJumpPlaceholder(0x21); // JZ -> else
      ctx.compileSubstack(b, 'SUBSTACK');
      const jmpEndPatch = ctx.emitJumpPlaceholder(0x20); // JMP -> end
      ctx.patchJump(jzElsePatch);
      ctx.compileSubstack(b, 'SUBSTACK2');
      ctx.patchJump(jmpEndPatch);
    })
    .registerStatement('control_repeat_until', (b, ctx) => {
      const condStart = ctx.currentOffset();
      ctx.compileInputBoolean(b, 'CONDITION');
      const jnzExitPatch = ctx.emitJumpPlaceholder(0x22); // JNZ -> exit
      ctx.compileSubstack(b, 'SUBSTACK');
      ctx.emitJumpBack(0x26, condStart); // FOREVER_YIELD -> condStart
      ctx.patchJump(jnzExitPatch);
    })
    .registerStatement('control_wait_until', (b, ctx) => {
      const waitStart = ctx.currentOffset();
      ctx.compileInputBoolean(b, 'CONDITION');
      ctx.emitJumpBack(0x25, waitStart); // WAIT_RETRY -> waitStart
    })
    .registerStatement('event_broadcast', (b, ctx) => {
      const menuRef = b.inputs.BROADCAST_INPUT;
      const menuId = menuRef?.block ?? menuRef?.shadow ?? null;
      const menuNode = menuId ? ctx.blocks[menuId] : undefined;
      const msgName = menuNode
        ? ctx.getFieldString(menuNode, 'BROADCAST_OPTION', 'msg0')
        : ctx.getFieldString(b, 'BROADCAST_INPUT', 'msg0');
      const id = ctx.allocBroadcast(msgName);
      ctx.emitU8(0x04); // BROADCAST
      ctx.emitU8(id);
    })
    .registerStatement('data_setvariableto', (b, ctx) => {
      const varName = ctx.getFieldString(b, 'VARIABLE', 'var0');
      const slot = ctx.allocVariable(varName);
      ctx.compileInputValue(b, 'VALUE', 0);
      ctx.emitU8(0x31); // STORE_G
      ctx.emitU8(slot);
    })
    .registerStatement('data_changevariableby', (b, ctx) => {
      const varName = ctx.getFieldString(b, 'VARIABLE', 'var0');
      const slot = ctx.allocVariable(varName);
      ctx.compileInputValue(b, 'VALUE', 1);
      ctx.emitU8(0x32); // ADD_G
      ctx.emitU8(slot);
    })
    .registerStatement('control_stop', (b, ctx) => {
      const opt = ctx.getFieldString(b, 'STOP_OPTION', 'this script');
      if (opt === 'this script' || opt === 'all') {
        ctx.emitU8(0x01); // HALT
      }
    });

  // 3. UIAPduino Hardware Statement Blocks
  reg
    .registerStatement('uiapduino_pinMode', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 2);
      ctx.compileInputValue(b, 'MODE', 1);
      ctx.emitU8(0x60); // PIN_MODE
    })
    .registerStatement('uiapduino_digitalWrite', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 2);
      ctx.compileInputValue(b, 'VALUE', 1);
      ctx.emitU8(0x61); // DIGITAL_WRITE
    })
    .registerStatement('uiapduino_digitalToggle', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 2);
      ctx.emitU8(0x63); // DIGITAL_TOGGLE
    })
    .registerStatement('uiapduino_pwmWrite', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 5);
      ctx.compileInputValue(b, 'DUTY', 128);
      ctx.emitU8(0x65); // PWM_WRITE
    })
    .registerStatement('uiapduino_tone', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 5);
      ctx.compileInputValue(b, 'FREQ', 440);
      ctx.compileInputValue(b, 'DURATION', 200);
      ctx.emitU8(0x66); // TONE
    })
    .registerStatement('uiapduino_neoSetRgb', (b, ctx) => {
      ctx.compileInputValue(b, 'INDEX', 0);
      ctx.compileInputValue(b, 'R', 255);
      ctx.compileInputValue(b, 'G', 0);
      ctx.compileInputValue(b, 'B', 0);
      ctx.emitU8(0x67); // NEO_SET_RGB
    })
    .registerStatement('uiapduino_neoShow', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 10);
      ctx.compileInputValue(b, 'COUNT', 1);
      ctx.emitU8(0x68); // NEO_SHOW
    })
    .registerStatement('uiapduino_neoClear', (_b, ctx) => {
      ctx.emitU8(0x69); // NEO_CLEAR
    })
    .registerStatement('uiapduino_i2cInit', (b, ctx) => {
      ctx.compileInputValue(b, 'KHZ', 400);
      ctx.emitU8(0x6a); // I2C_INIT
    })
    .registerStatement('uiapduino_i2cWriteReg', (b, ctx) => {
      ctx.compileInputValue(b, 'ADDR', 0x3c);
      ctx.compileInputValue(b, 'REG', 0);
      ctx.compileInputValue(b, 'VALUE', 0);
      ctx.emitU8(0x6b); // I2C_WRITE_REG
      ctx.emitU8(0x15); // POP return status when used as statement
    })
    .registerStatement('uiapduino_uartPrint', (b, ctx) => {
      ctx.compileInputValue(b, 'VALUE', 0);
      ctx.emitU8(0x6d); // UART_PRINT_INT
    });

  // 4. Literals, Variables, Standard Math & Logic Reporters / Booleans
  const literalHandler: ReporterHandler = (b, ctx) => {
    const raw =
      b.fields.NUM?.value ??
      b.fields.TEXT?.value ??
      b.fields.VALUE?.value ??
      0;
    const num = Number.parseInt(String(raw), 10);
    ctx.emitPushInt(Number.isNaN(num) ? 0 : num);
  };

  reg
    .registerReporter('math_number', literalHandler)
    .registerReporter('math_whole_number', literalHandler)
    .registerReporter('math_positive_number', literalHandler)
    .registerReporter('math_integer', literalHandler)
    .registerReporter('math_angle', literalHandler)
    .registerReporter('text', literalHandler)
    .registerReporter('data_variable', (b, ctx) => {
      const varName = ctx.getFieldString(b, 'VARIABLE', 'var0');
      const slot = ctx.allocVariable(varName);
      ctx.emitU8(0x30); // LOAD_G
      ctx.emitU8(slot);
    })
    .registerReporter('operator_add', (b, ctx) => {
      ctx.compileInputValue(b, 'NUM1', 0);
      ctx.compileInputValue(b, 'NUM2', 0);
      ctx.emitU8(0x40);
    })
    .registerReporter('operator_subtract', (b, ctx) => {
      ctx.compileInputValue(b, 'NUM1', 0);
      ctx.compileInputValue(b, 'NUM2', 0);
      ctx.emitU8(0x41);
    })
    .registerReporter('operator_multiply', (b, ctx) => {
      ctx.compileInputValue(b, 'NUM1', 0);
      ctx.compileInputValue(b, 'NUM2', 0);
      ctx.emitU8(0x42);
    })
    .registerReporter('operator_divide', (b, ctx) => {
      ctx.compileInputValue(b, 'NUM1', 0);
      ctx.compileInputValue(b, 'NUM2', 1);
      ctx.emitU8(0x43);
    })
    .registerReporter('operator_mod', (b, ctx) => {
      ctx.compileInputValue(b, 'NUM1', 0);
      ctx.compileInputValue(b, 'NUM2', 1);
      ctx.emitU8(0x44);
    })
    .registerReporter('operator_random', (b, ctx) => {
      ctx.compileInputValue(b, 'FROM', 1);
      ctx.compileInputValue(b, 'TO', 10);
      ctx.emitU8(0x07); // RANDOM
    })
    .registerReporter('operator_mathop', (b, ctx) => {
      const op = ctx.getFieldString(b, 'OPERATOR', 'abs');
      ctx.compileInputValue(b, 'NUM', 0);
      if (op === 'abs') {
        ctx.emitU8(0x46); // ABS
      } else {
        ctx.warn(`operator_mathop "${op}" は整数VM上では恒等変換として扱います`);
      }
    })
    .registerReporter('operator_equals', (b, ctx) => {
      ctx.compileInputValue(b, 'OPERAND1', 0);
      ctx.compileInputValue(b, 'OPERAND2', 0);
      ctx.emitU8(0x50); // EQ
    })
    .registerReporter('operator_lt', (b, ctx) => {
      ctx.compileInputValue(b, 'OPERAND1', 0);
      ctx.compileInputValue(b, 'OPERAND2', 0);
      ctx.emitU8(0x52); // LT
    })
    .registerReporter('operator_gt', (b, ctx) => {
      ctx.compileInputValue(b, 'OPERAND1', 0);
      ctx.compileInputValue(b, 'OPERAND2', 0);
      ctx.emitU8(0x54); // GT
    })
    .registerReporter('operator_and', (b, ctx) => {
      ctx.compileInputBoolean(b, 'OPERAND1');
      ctx.compileInputBoolean(b, 'OPERAND2');
      ctx.emitU8(0x56); // AND
    })
    .registerReporter('operator_or', (b, ctx) => {
      ctx.compileInputBoolean(b, 'OPERAND1');
      ctx.compileInputBoolean(b, 'OPERAND2');
      ctx.emitU8(0x57); // OR
    })
    .registerReporter('operator_not', (b, ctx) => {
      ctx.compileInputBoolean(b, 'OPERAND');
      ctx.emitU8(0x58); // NOT
    });

  // 5. UIAPduino Hardware Reporters & Math Helpers
  reg
    .registerReporter('uiapduino_digitalRead', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 0);
      ctx.emitU8(0x62); // DIGITAL_READ
    })
    .registerReporter('uiapduino_analogRead', (b, ctx) => {
      ctx.compileInputValue(b, 'PIN', 1);
      ctx.emitU8(0x64); // ANALOG_READ
    })
    .registerReporter('uiapduino_millis', (_b, ctx) => {
      ctx.emitU8(0x05); // MILLIS
    })
    .registerReporter('sensing_timer', (_b, ctx) => {
      ctx.emitU8(0x05); // MILLIS
      ctx.emitPushInt(1000);
      ctx.emitU8(0x43); // DIV -> seconds
    })
    .registerReporter('uiapduino_map', (b, ctx) => {
      ctx.compileInputValue(b, 'VALUE', 0);
      ctx.compileInputValue(b, 'IN_MIN', 0);
      ctx.compileInputValue(b, 'IN_MAX', 1023);
      ctx.compileInputValue(b, 'OUT_MIN', 0);
      ctx.compileInputValue(b, 'OUT_MAX', 255);
      ctx.emitU8(0x49); // MAP
    })
    .registerReporter('uiapduino_constrain', (b, ctx) => {
      ctx.compileInputValue(b, 'VALUE', 0);
      ctx.compileInputValue(b, 'MIN', 0);
      ctx.compileInputValue(b, 'MAX', 255);
      ctx.emitU8(0x4a); // CONSTRAIN
    })
    .registerReporter('uiapduino_i2cReadReg', (b, ctx) => {
      ctx.compileInputValue(b, 'ADDR', 0x48);
      ctx.compileInputValue(b, 'REG', 0);
      ctx.emitU8(0x6c); // I2C_READ_REG
    })
    .registerReporter('uiapduino_bitOp', (b, ctx) => {
      const op = ctx.getFieldString(b, 'OP', 'AND');
      ctx.compileInputValue(b, 'A', 0);
      ctx.compileInputValue(b, 'B', 0);
      const map: Record<string, number> = {
        AND: 0x59,
        OR: 0x5a,
        XOR: 0x5b,
        SHL: 0x5c,
        SHR: 0x5d,
      };
      ctx.emitU8(map[op] ?? 0x59);
    });

  return reg;
}

/* --- Recursive 5-Node AST Transpiler --- */

export function transpileBlocklyAst(
  blocks: BlockTreeMap,
  registry: BlockCompilerRegistry = createDefaultRegistry(),
): TranspileResult {
  const diagnostics: DiagnosticItem[] = [];
  const variableSlots = new Map<string, number>();
  const broadcastSlots = new Map<string, number>();
  const astTrace: AstTraceNode[] = [];

  const allocVariable = (name: string): number => {
    const key = name.trim() || 'var0';
    if (variableSlots.has(key)) return variableSlots.get(key)!;
    if (variableSlots.size >= VM_LIMITS.MAX_GLOBALS) {
      diagnostics.push({
        severity: 'warning',
        message: `変数 "${key}" が上限 (${VM_LIMITS.MAX_GLOBALS}) を超えたためスロット0を再利用します`,
      });
      return 0;
    }
    const idx = variableSlots.size;
    variableSlots.set(key, idx);
    return idx;
  };

  const allocBroadcast = (name: string): number => {
    const key = name.trim() || 'msg0';
    if (broadcastSlots.has(key)) return broadcastSlots.get(key)!;
    const idx = broadcastSlots.size % VM_LIMITS.MAX_BROADCASTS;
    if (broadcastSlots.size >= VM_LIMITS.MAX_BROADCASTS) {
      diagnostics.push({
        severity: 'warning',
        message: `ブロードキャスト "${key}" が上限 (${VM_LIMITS.MAX_BROADCASTS}) を超えました`,
      });
    }
    broadcastSlots.set(key, idx);
    return idx;
  };

  // Identify top-level hat blocks deterministically
  const topBlocks = Object.values(blocks).filter((b) => !b.parent || b.topLevel);
  const compiledTasks: AssemblyTaskInput[] = [];

  for (const hatBlock of topBlocks) {
    const hatHandler = registry.getHat(hatBlock.opcode);
    if (!hatHandler) {
      // Ignore loose non-hat stacks cleanly with a diagnostic
      if (!hatBlock.shadow) {
        diagnostics.push({
          severity: 'warning',
          message: `開始ハットではない独立ブロック "${hatBlock.opcode}" (${hatBlock.id}) をスキップしました`,
        });
      }
      continue;
    }

    if (compiledTasks.length >= VM_LIMITS.MAX_TASKS) {
      diagnostics.push({
        severity: 'warning',
        message: `タスク数が上限 (${VM_LIMITS.MAX_TASKS}) に達したため "${hatBlock.opcode}" (${hatBlock.id}) を無視しました`,
      });
      continue;
    }

    const code: number[] = [];
    const visited = new Set<string>();

    const makeTraceNode = (
      block: ScratchBlockNode,
      kind: AstNodeKind,
      fn: (children: AstTraceNode[]) => void,
    ): AstTraceNode => {
      const offsetStart = code.length;
      const children: AstTraceNode[] = [];
      fn(children);
      return {
        blockId: block.id,
        opcode: block.opcode,
        kind,
        offsetStart,
        offsetEnd: code.length,
        children,
      };
    };

    const compileReporterOrBoolean = (
      blockId: string | null,
      expectedKind: 'reporter' | 'boolean',
      defaultVal: number,
      traceList: AstTraceNode[],
    ) => {
      if (!blockId || !blocks[blockId]) {
        ctx.emitPushInt(defaultVal);
        return;
      }
      const node = blocks[blockId];
      if (visited.has(node.id)) {
        diagnostics.push({
          severity: 'error',
          message: `ブロック "${node.id}" で循環参照を検出しました`,
        });
        ctx.emitPushInt(defaultVal);
        return;
      }
      visited.add(node.id);
      const handler = registry.getReporter(node.opcode);
      const trace = makeTraceNode(node, expectedKind, (children) => {
        const prevTrace = activeTraceList;
        activeTraceList = children;
        if (handler) {
          handler(node, ctx);
        } else {
          diagnostics.push({
            severity: 'warning',
            message: `未知の${expectedKind === 'boolean' ? '条件' : '値'}ブロック "${node.opcode}" を 0 にフォールバックしました`,
          });
          ctx.emitPushInt(defaultVal);
        }
        activeTraceList = prevTrace;
      });
      visited.delete(node.id);
      traceList.push(trace);
    };

    const compileStatementChain = (
      startId: string | null,
      traceList: AstTraceNode[],
    ) => {
      let curId = startId;
      let chainGuard = 0;
      while (curId && blocks[curId] && chainGuard++ < 512) {
        const node = blocks[curId];
        if (visited.has(node.id)) {
          diagnostics.push({
            severity: 'error',
            message: `ステートメント "${node.id}" で循環リンクを検出しました`,
          });
          break;
        }
        visited.add(node.id);
        const handler = registry.getStatement(node.opcode);
        const isCBlock = node.opcode.startsWith('control_') && Boolean(node.inputs.SUBSTACK);
        const trace = makeTraceNode(node, isCBlock ? 'substack' : 'statement', (children) => {
          const prevTrace = activeTraceList;
          activeTraceList = children;
          if (handler) {
            handler(node, ctx);
          } else {
            diagnostics.push({
              severity: 'warning',
              message: `未知の命令ブロック "${node.opcode}" を NOP としてスキップしました`,
            });
            ctx.emitU8(0x00); // OP_NOP
          }
          activeTraceList = prevTrace;
        });
        visited.delete(node.id);
        traceList.push(trace);
        curId = node.next;
      }
    };

    let activeTraceList: AstTraceNode[] = [];

    const ctx: CompilerContext = {
      blocks,
      emitU8(byte: number) {
        code.push(byte & 0xff);
      },
      emitI8(val: number) {
        code.push(val & 0xff);
      },
      emitI16(val: number) {
        const v = val & 0xffff;
        code.push(v & 0xff, (v >> 8) & 0xff);
      },
      emitI32(val: number) {
        code.push(val & 0xff, (val >> 8) & 0xff, (val >> 16) & 0xff, (val >> 24) & 0xff);
      },
      emitPushInt(val: number) {
        const v = val | 0;
        if (v === 0) {
          code.push(0x10);
        } else if (v === 1) {
          code.push(0x11);
        } else if (v >= -128 && v <= 127) {
          code.push(0x12, v & 0xff);
        } else if (v >= -32768 && v <= 32767) {
          code.push(0x13, v & 0xff, (v >> 8) & 0xff);
        } else {
          code.push(0x14, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
        }
      },
      emitJumpPlaceholder(opcode: number): number {
        code.push(opcode & 0xff);
        const patchOffset = code.length;
        code.push(0x00, 0x00);
        return patchOffset;
      },
      patchJump(placeholderOffset: number, targetPc?: number) {
        const dest = targetPc ?? code.length;
        const rel = dest - (placeholderOffset + 2);
        code[placeholderOffset] = rel & 0xff;
        code[placeholderOffset + 1] = (rel >> 8) & 0xff;
      },
      emitJumpBack(opcode: number, targetPc: number) {
        const rel = targetPc - (code.length + 3);
        code.push(opcode & 0xff, rel & 0xff, (rel >> 8) & 0xff);
      },
      currentOffset(): number {
        return code.length;
      },
      compileInputValue(block: ScratchBlockNode, inputName: string, defaultVal = 0) {
        const ref = block.inputs[inputName];
        const targetId = ref?.block ?? ref?.shadow ?? null;
        compileReporterOrBoolean(targetId, 'reporter', defaultVal, activeTraceList);
      },
      compileInputBoolean(block: ScratchBlockNode, inputName: string) {
        const ref = block.inputs[inputName];
        const targetId = ref?.block ?? ref?.shadow ?? null;
        compileReporterOrBoolean(targetId, 'boolean', 0, activeTraceList);
      },
      compileSubstack(block: ScratchBlockNode, inputName: string) {
        const ref = block.inputs[inputName];
        const startId = ref?.block ?? null;
        compileStatementChain(startId, activeTraceList);
      },
      getFieldString(block: ScratchBlockNode, fieldName: string, fallback = ''): string {
        const f = block.fields[fieldName];
        return f !== undefined && f.value !== undefined ? String(f.value) : fallback;
      },
      getFieldNumber(block: ScratchBlockNode, fieldName: string, fallback = 0): number {
        const f = block.fields[fieldName];
        if (f === undefined || f.value === undefined) return fallback;
        const n = Number(f.value);
        return Number.isFinite(n) ? n : fallback;
      },
      allocVariable,
      allocBroadcast,
      warn(message: string) {
        diagnostics.push({severity: 'warning', message});
      },
      error(message: string) {
        diagnostics.push({severity: 'error', message});
      },
    };

    const trig = hatHandler(hatBlock, ctx);
    if (!trig) continue;

    const hatTrace = makeTraceNode(hatBlock, 'hat', (children) => {
      activeTraceList = children;
      compileStatementChain(hatBlock.next, children);
    });
    astTrace.push(hatTrace);

    // Ensure every task terminates cleanly if control reaches the end
    const lastOp = code[code.length - 1];
    if (code.length === 0 || (lastOp !== 0x01 && lastOp !== 0x26)) {
      code.push(0x01); // OP_HALT
    }

    compiledTasks.push({
      triggerType: trig.triggerType,
      triggerParam: trig.triggerParam,
      code,
    });
  }

  if (compiledTasks.length === 0) {
    diagnostics.push({
      severity: 'error',
      message: 'コンパイル可能なイベントハットブロックがありません（緑の旗などを配置してください）',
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
      variableMap: [],
      broadcastMap: [],
      astTrace,
    };
  }

  const bytes = buildUserBinary(compiledTasks, 0x01, variableSlots.size);
  const dis = disassembleBinary(bytes);
  const merged = [...diagnostics, ...dis.diagnostics];
  const hasError = merged.some((d) => d.severity === 'error');

  return {
    ok: !hasError,
    bytes,
    rawCodeBytes: dis.rawCodeBytes,
    paddedBytes: bytes.length,
    pagesUsed: bytes.length / VM_LIMITS.PAGE_SIZE_BYTES,
    crc16: dis.crc16,
    taskEntries: dis.taskEntries,
    instructions: dis.instructions,
    diagnostics: merged,
    maxEstimatedStack: dis.maxEstimatedStack,
    variableMap: Array.from(variableSlots.entries()).map(([name, slot]) => ({name, slot})),
    broadcastMap: Array.from(broadcastSlots.entries()).map(([name, id]) => ({name, id})),
    astTrace,
  };
}

/* --- Workspace Presets (Authentic Scratch 3.0 blocks._blocks format) --- */

export interface BlocklyPreset {
  id: string;
  title: string;
  description: string;
  blocks: BlockTreeMap;
}

function numBlock(id: string, parent: string, value: number): ScratchBlockNode {
  return {
    id,
    opcode: 'math_number',
    next: null,
    parent,
    shadow: true,
    inputs: {},
    fields: {NUM: {name: 'NUM', value}},
  };
}

export const BLOCKLY_PRESETS: BlocklyPreset[] = [
  {
    id: 'scratch_blink_pwm',
    title: 'Lチカ(PC0) + PWM呼吸(PC3) 並列ブロック',
    description: '2つの「緑の旗」ハットから、PC0の点滅とPC3の繰り返しPWM調光を同時に走らせます。',
    blocks: {
      hat_led: {
        id: 'hat_led',
        opcode: 'event_whenflagclicked',
        next: 'forever_led',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {},
      },
      forever_led: {
        id: 'forever_led',
        opcode: 'control_forever',
        next: null,
        parent: 'hat_led',
        inputs: {
          SUBSTACK: {name: 'SUBSTACK', block: 'toggle_pc0', shadow: null},
        },
        fields: {},
      },
      toggle_pc0: {
        id: 'toggle_pc0',
        opcode: 'uiapduino_digitalToggle',
        next: 'wait_led',
        parent: 'forever_led',
        inputs: {PIN: {name: 'PIN', block: null, shadow: 'pin_2_s'}},
        fields: {},
      },
      pin_2_s: numBlock('pin_2_s', 'toggle_pc0', 2),
      wait_led: {
        id: 'wait_led',
        opcode: 'uiapduino_waitMs',
        next: null,
        parent: 'toggle_pc0',
        inputs: {MS: {name: 'MS', block: null, shadow: 'ms_500_s'}},
        fields: {},
      },
      ms_500_s: numBlock('ms_500_s', 'wait_led', 500),

      hat_pwm: {
        id: 'hat_pwm',
        opcode: 'event_whenflagclicked',
        next: 'set_bright_0',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {},
      },
      set_bright_0: {
        id: 'set_bright_0',
        opcode: 'data_setvariableto',
        next: 'forever_pwm',
        parent: 'hat_pwm',
        inputs: {VALUE: {name: 'VALUE', block: null, shadow: 'val_0_s'}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'brightness'}},
      },
      val_0_s: numBlock('val_0_s', 'set_bright_0', 0),
      forever_pwm: {
        id: 'forever_pwm',
        opcode: 'control_forever',
        next: null,
        parent: 'set_bright_0',
        inputs: {SUBSTACK: {name: 'SUBSTACK', block: 'repeat_up', shadow: null}},
        fields: {},
      },
      repeat_up: {
        id: 'repeat_up',
        opcode: 'control_repeat',
        next: 'repeat_down',
        parent: 'forever_pwm',
        inputs: {
          TIMES: {name: 'TIMES', block: null, shadow: 'times_51_u'},
          SUBSTACK: {name: 'SUBSTACK', block: 'pwm_up', shadow: null},
        },
        fields: {},
      },
      times_51_u: numBlock('times_51_u', 'repeat_up', 51),
      pwm_up: {
        id: 'pwm_up',
        opcode: 'uiapduino_pwmWrite',
        next: 'chg_up',
        parent: 'repeat_up',
        inputs: {
          PIN: {name: 'PIN', block: null, shadow: 'pin_5_u'},
          DUTY: {name: 'DUTY', block: 'var_b_u', shadow: null},
        },
        fields: {},
      },
      pin_5_u: numBlock('pin_5_u', 'pwm_up', 5),
      var_b_u: {
        id: 'var_b_u',
        opcode: 'data_variable',
        next: null,
        parent: 'pwm_up',
        inputs: {},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'brightness'}},
      },
      chg_up: {
        id: 'chg_up',
        opcode: 'data_changevariableby',
        next: 'wait_u',
        parent: 'pwm_up',
        inputs: {VALUE: {name: 'VALUE', block: null, shadow: 'step_5_u'}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'brightness'}},
      },
      step_5_u: numBlock('step_5_u', 'chg_up', 5),
      wait_u: {
        id: 'wait_u',
        opcode: 'uiapduino_waitMs',
        next: null,
        parent: 'chg_up',
        inputs: {MS: {name: 'MS', block: null, shadow: 'ms_20_u'}},
        fields: {},
      },
      ms_20_u: numBlock('ms_20_u', 'wait_u', 20),

      repeat_down: {
        id: 'repeat_down',
        opcode: 'control_repeat',
        next: null,
        parent: 'repeat_up',
        inputs: {
          TIMES: {name: 'TIMES', block: null, shadow: 'times_51_d'},
          SUBSTACK: {name: 'SUBSTACK', block: 'pwm_down', shadow: null},
        },
        fields: {},
      },
      times_51_d: numBlock('times_51_d', 'repeat_down', 51),
      pwm_down: {
        id: 'pwm_down',
        opcode: 'uiapduino_pwmWrite',
        next: 'chg_down',
        parent: 'repeat_down',
        inputs: {
          PIN: {name: 'PIN', block: null, shadow: 'pin_5_d'},
          DUTY: {name: 'DUTY', block: 'var_b_d', shadow: null},
        },
        fields: {},
      },
      pin_5_d: numBlock('pin_5_d', 'pwm_down', 5),
      var_b_d: {
        id: 'var_b_d',
        opcode: 'data_variable',
        next: null,
        parent: 'pwm_down',
        inputs: {},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'brightness'}},
      },
      chg_down: {
        id: 'chg_down',
        opcode: 'data_changevariableby',
        next: 'wait_d',
        parent: 'pwm_down',
        inputs: {VALUE: {name: 'VALUE', block: null, shadow: 'step_m5_d'}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'brightness'}},
      },
      step_m5_d: numBlock('step_m5_d', 'chg_down', -5),
      wait_d: {
        id: 'wait_d',
        opcode: 'uiapduino_waitMs',
        next: null,
        parent: 'chg_down',
        inputs: {MS: {name: 'MS', block: null, shadow: 'ms_20_d'}},
        fields: {},
      },
      ms_20_d: numBlock('ms_20_d', 'wait_d', 20),
    },
  },
  {
    id: 'scratch_adc_if_else',
    title: 'ADC読取 + ネスト数式 + もし〜なら/でなければ',
    description: 'PA2(A0)のアナログ値をMAP変換し、しきい値判定でPC0 LEDとNeoPixel色を動的に切り替えます。',
    blocks: {
      hat_main: {
        id: 'hat_main',
        opcode: 'event_whenflagclicked',
        next: 'forever_adc',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {},
      },
      forever_adc: {
        id: 'forever_adc',
        opcode: 'control_forever',
        next: null,
        parent: 'hat_main',
        inputs: {SUBSTACK: {name: 'SUBSTACK', block: 'set_level', shadow: null}},
        fields: {},
      },
      set_level: {
        id: 'set_level',
        opcode: 'data_setvariableto',
        next: 'if_high',
        parent: 'forever_adc',
        inputs: {VALUE: {name: 'VALUE', block: 'map_adc', shadow: null}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'level'}},
      },
      map_adc: {
        id: 'map_adc',
        opcode: 'uiapduino_map',
        next: null,
        parent: 'set_level',
        inputs: {
          VALUE: {name: 'VALUE', block: 'read_a0', shadow: null},
          IN_MIN: {name: 'IN_MIN', block: null, shadow: 'm_0'},
          IN_MAX: {name: 'IN_MAX', block: null, shadow: 'm_1023'},
          OUT_MIN: {name: 'OUT_MIN', block: null, shadow: 'm_0b'},
          OUT_MAX: {name: 'OUT_MAX', block: null, shadow: 'm_255'},
        },
        fields: {},
      },
      read_a0: {
        id: 'read_a0',
        opcode: 'uiapduino_analogRead',
        next: null,
        parent: 'map_adc',
        inputs: {PIN: {name: 'PIN', block: null, shadow: 'pin_1'}},
        fields: {},
      },
      pin_1: numBlock('pin_1', 'read_a0', 1),
      m_0: numBlock('m_0', 'map_adc', 0),
      m_1023: numBlock('m_1023', 'map_adc', 1023),
      m_0b: numBlock('m_0b', 'map_adc', 0),
      m_255: numBlock('m_255', 'map_adc', 255),

      if_high: {
        id: 'if_high',
        opcode: 'control_if_else',
        next: 'neo_show_10',
        parent: 'set_level',
        inputs: {
          CONDITION: {name: 'CONDITION', block: 'cmp_gt', shadow: null},
          SUBSTACK: {name: 'SUBSTACK', block: 'led_on', shadow: null},
          SUBSTACK2: {name: 'SUBSTACK2', block: 'led_off', shadow: null},
        },
        fields: {},
      },
      cmp_gt: {
        id: 'cmp_gt',
        opcode: 'operator_gt',
        next: null,
        parent: 'if_high',
        inputs: {
          OPERAND1: {name: 'OPERAND1', block: 'var_lvl', shadow: null},
          OPERAND2: {name: 'OPERAND2', block: null, shadow: 'thr_128'},
        },
        fields: {},
      },
      var_lvl: {
        id: 'var_lvl',
        opcode: 'data_variable',
        next: null,
        parent: 'cmp_gt',
        inputs: {},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'level'}},
      },
      thr_128: numBlock('thr_128', 'cmp_gt', 128),

      led_on: {
        id: 'led_on',
        opcode: 'uiapduino_digitalWrite',
        next: 'neo_red',
        parent: 'if_high',
        inputs: {
          PIN: {name: 'PIN', block: null, shadow: 'p2_a'},
          VALUE: {name: 'VALUE', block: null, shadow: 'v1_a'},
        },
        fields: {},
      },
      p2_a: numBlock('p2_a', 'led_on', 2),
      v1_a: numBlock('v1_a', 'led_on', 1),
      neo_red: {
        id: 'neo_red',
        opcode: 'uiapduino_neoSetRgb',
        next: null,
        parent: 'led_on',
        inputs: {
          INDEX: {name: 'INDEX', block: null, shadow: 'ni_0a'},
          R: {name: 'R', block: 'var_lvl_r', shadow: null},
          G: {name: 'G', block: null, shadow: 'ng_0a'},
          B: {name: 'B', block: null, shadow: 'nb_0a'},
        },
        fields: {},
      },
      ni_0a: numBlock('ni_0a', 'neo_red', 0),
      var_lvl_r: {
        id: 'var_lvl_r',
        opcode: 'data_variable',
        next: null,
        parent: 'neo_red',
        inputs: {},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'level'}},
      },
      ng_0a: numBlock('ng_0a', 'neo_red', 0),
      nb_0a: numBlock('nb_0a', 'neo_red', 0),

      led_off: {
        id: 'led_off',
        opcode: 'uiapduino_digitalWrite',
        next: 'neo_blue',
        parent: 'if_high',
        inputs: {
          PIN: {name: 'PIN', block: null, shadow: 'p2_b'},
          VALUE: {name: 'VALUE', block: null, shadow: 'v0_b'},
        },
        fields: {},
      },
      p2_b: numBlock('p2_b', 'led_off', 2),
      v0_b: numBlock('v0_b', 'led_off', 0),
      neo_blue: {
        id: 'neo_blue',
        opcode: 'uiapduino_neoSetRgb',
        next: null,
        parent: 'led_off',
        inputs: {
          INDEX: {name: 'INDEX', block: null, shadow: 'ni_0b'},
          R: {name: 'R', block: null, shadow: 'nr_0b'},
          G: {name: 'G', block: null, shadow: 'ng_20b'},
          B: {name: 'B', block: null, shadow: 'nb_180b'},
        },
        fields: {},
      },
      ni_0b: numBlock('ni_0b', 'neo_blue', 0),
      nr_0b: numBlock('nr_0b', 'neo_blue', 0),
      ng_20b: numBlock('ng_20b', 'neo_blue', 20),
      nb_180b: numBlock('nb_180b', 'neo_blue', 180),

      neo_show_10: {
        id: 'neo_show_10',
        opcode: 'uiapduino_neoShow',
        next: 'wait_loop',
        parent: 'if_high',
        inputs: {
          PIN: {name: 'PIN', block: null, shadow: 'p10_s'},
          COUNT: {name: 'COUNT', block: null, shadow: 'cnt_1s'},
        },
        fields: {},
      },
      p10_s: numBlock('p10_s', 'neo_show_10', 10),
      cnt_1s: numBlock('cnt_1s', 'neo_show_10', 1),
      wait_loop: {
        id: 'wait_loop',
        opcode: 'uiapduino_waitMs',
        next: null,
        parent: 'neo_show_10',
        inputs: {MS: {name: 'MS', block: null, shadow: 'ms_40_s'}},
        fields: {},
      },
      ms_40_s: numBlock('ms_40_s', 'wait_loop', 40),
    },
  },
  {
    id: 'scratch_wait_until_broadcast',
    title: '〜まで待つ + メッセージ送信 + 周期タイマー',
    description: 'ピン0がLOWになるまで wait_until で待機し、ブロードキャストで別タスクを起動します。',
    blocks: {
      hat_boot: {
        id: 'hat_boot',
        opcode: 'event_whenflagclicked',
        next: 'wait_btn_low',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {},
      },
      wait_btn_low: {
        id: 'wait_btn_low',
        opcode: 'control_wait_until',
        next: 'send_alert',
        parent: 'hat_boot',
        inputs: {CONDITION: {name: 'CONDITION', block: 'eq_pin0', shadow: null}},
        fields: {},
      },
      eq_pin0: {
        id: 'eq_pin0',
        opcode: 'operator_equals',
        next: null,
        parent: 'wait_btn_low',
        inputs: {
          OPERAND1: {name: 'OPERAND1', block: 'read_p0', shadow: null},
          OPERAND2: {name: 'OPERAND2', block: null, shadow: 'zero_s'},
        },
        fields: {},
      },
      read_p0: {
        id: 'read_p0',
        opcode: 'uiapduino_digitalRead',
        next: null,
        parent: 'eq_pin0',
        inputs: {PIN: {name: 'PIN', block: null, shadow: 'p0_s'}},
        fields: {},
      },
      p0_s: numBlock('p0_s', 'read_p0', 0),
      zero_s: numBlock('zero_s', 'eq_pin0', 0),
      send_alert: {
        id: 'send_alert',
        opcode: 'event_broadcast',
        next: null,
        parent: 'wait_btn_low',
        inputs: {},
        fields: {BROADCAST_INPUT: {name: 'BROADCAST_INPUT', value: 'alert'}},
      },

      hat_msg: {
        id: 'hat_msg',
        opcode: 'event_whenbroadcastreceived',
        next: 'rep_blink',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', value: 'alert'}},
      },
      rep_blink: {
        id: 'rep_blink',
        opcode: 'control_repeat',
        next: null,
        parent: 'hat_msg',
        inputs: {
          TIMES: {name: 'TIMES', block: null, shadow: 't_6'},
          SUBSTACK: {name: 'SUBSTACK', block: 'tog_2', shadow: null},
        },
        fields: {},
      },
      t_6: numBlock('t_6', 'rep_blink', 6),
      tog_2: {
        id: 'tog_2',
        opcode: 'uiapduino_digitalToggle',
        next: 'w_100',
        parent: 'rep_blink',
        inputs: {PIN: {name: 'PIN', block: null, shadow: 'p2_t'}},
        fields: {},
      },
      p2_t: numBlock('p2_t', 'tog_2', 2),
      w_100: {
        id: 'w_100',
        opcode: 'uiapduino_waitMs',
        next: null,
        parent: 'tog_2',
        inputs: {MS: {name: 'MS', block: null, shadow: 'ms_100'}},
        fields: {},
      },
      ms_100: numBlock('ms_100', 'w_100', 100),

      hat_timer: {
        id: 'hat_timer',
        opcode: 'uiapduino_whenTimerMs',
        next: 'inc_ticks',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {MS: {name: 'MS', value: 200}},
      },
      inc_ticks: {
        id: 'inc_ticks',
        opcode: 'data_changevariableby',
        next: null,
        parent: 'hat_timer',
        inputs: {VALUE: {name: 'VALUE', block: null, shadow: 'one_s'}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'ticks'}},
      },
      one_s: numBlock('one_s', 'inc_ticks', 1),
    },
  },
  {
    id: 'scratch_nested_unknown_guard',
    title: '深いネスト数式 + 未知ブロック混在耐性テスト',
    description: '((10 + 20) * (9 - 4)) の多段ネスト式と、未対応Scratchブロック(looks_say)の安全フォールバックを検証します。',
    blocks: {
      hat_s: {
        id: 'hat_s',
        opcode: 'event_whenflagclicked',
        next: 'unknown_say',
        parent: null,
        topLevel: true,
        inputs: {},
        fields: {},
      },
      unknown_say: {
        id: 'unknown_say',
        opcode: 'looks_say',
        next: 'calc_nested',
        parent: 'hat_s',
        inputs: {},
        fields: {MESSAGE: {name: 'MESSAGE', value: 'Hello'}},
      },
      calc_nested: {
        id: 'calc_nested',
        opcode: 'data_setvariableto',
        next: 'print_res',
        parent: 'unknown_say',
        inputs: {VALUE: {name: 'VALUE', block: 'mul_expr', shadow: null}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'result'}},
      },
      mul_expr: {
        id: 'mul_expr',
        opcode: 'operator_multiply',
        next: null,
        parent: 'calc_nested',
        inputs: {
          NUM1: {name: 'NUM1', block: 'add_expr', shadow: null},
          NUM2: {name: 'NUM2', block: 'sub_expr', shadow: null},
        },
        fields: {},
      },
      add_expr: {
        id: 'add_expr',
        opcode: 'operator_add',
        next: null,
        parent: 'mul_expr',
        inputs: {
          NUM1: {name: 'NUM1', block: null, shadow: 'n_10'},
          NUM2: {name: 'NUM2', block: null, shadow: 'n_20'},
        },
        fields: {},
      },
      n_10: numBlock('n_10', 'add_expr', 10),
      n_20: numBlock('n_20', 'add_expr', 20),
      sub_expr: {
        id: 'sub_expr',
        opcode: 'operator_subtract',
        next: null,
        parent: 'mul_expr',
        inputs: {
          NUM1: {name: 'NUM1', block: null, shadow: 'n_9'},
          NUM2: {name: 'NUM2', block: null, shadow: 'n_4'},
        },
        fields: {},
      },
      n_9: numBlock('n_9', 'sub_expr', 9),
      n_4: numBlock('n_4', 'sub_expr', 4),
      print_res: {
        id: 'print_res',
        opcode: 'uiapduino_uartPrint',
        next: null,
        parent: 'calc_nested',
        inputs: {VALUE: {name: 'VALUE', block: 'var_res', shadow: null}},
        fields: {},
      },
      var_res: {
        id: 'var_res',
        opcode: 'data_variable',
        next: null,
        parent: 'print_res',
        inputs: {},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'result'}},
      },
    },
  },
];

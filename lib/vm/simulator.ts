import {VM_LIMITS} from '@/lib/isa/opcodes';
import {assembleProgram, crc16Ccitt} from '@/lib/isa/binary';

export type SimTaskState = 'STOPPED' | 'READY' | 'WAIT_MS' | 'WAIT_EVENT' | 'FAULT';

export interface SimTaskSnapshot {
  id: number;
  state: SimTaskState;
  fault: string | null;
  pc: number;
  sp: number;
  stack: number[];
  triggerType: number;
  triggerParam: number;
  waitRemainingMs: number;
}

export interface SimPinState {
  logicalId: number;
  mode: 0 | 1 | 2; // 0=INPUT, 1=OUTPUT, 2=INPUT_PULLUP
  digitalValue: 0 | 1;
  pwmDuty: number; // 0..255
  adcValue: number; // 0..1023
  externalInput: 0 | 1;
}

export interface SimSnapshot {
  loaded: boolean;
  running: boolean;
  uptimeMs: number;
  totalInstructions: number;
  vmFault: string | null;
  tasks: SimTaskSnapshot[];
  globals: number[];
  pins: SimPinState[];
  neopixels: Array<{r: number; g: number; b: number}>;
  i2cClockKhz: number;
  uartLog: string[];
}

export interface SelfTestItem {
  name: string;
  passed: boolean;
  detail: string;
}

const SLICE_STEPS = 32;

function i32(v: number): number {
  return v | 0;
}

function readU16Le(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8);
}

function readI16Le(buf: Uint8Array, off: number): number {
  const u = readU16Le(buf, off);
  return u >= 0x8000 ? u - 0x10000 : u;
}

function readI32Le(buf: Uint8Array, off: number): number {
  return (
    buf[off] |
    (buf[off + 1] << 8) |
    (buf[off + 2] << 16) |
    (buf[off + 3] << 24)
  ) | 0;
}

interface InternalTask {
  id: number;
  stack: number[];
  waitUntil: number;
  pc: number;
  entryPc: number;
  state: SimTaskState;
  fault: string | null;
  triggerType: number;
  triggerParam: number;
  prevPinState: number;
}

export class UapsVmSimulator {
  private image: Uint8Array | null = null;
  private codeSize = 0;
  private tasks: InternalTask[] = [];
  private globals = new Int32Array(VM_LIMITS.MAX_GLOBALS);
  private pins: SimPinState[] = [];
  private neopixels: Array<{r: number; g: number; b: number}> = [];
  private i2cRegisters = new Map<number, number>();
  private i2cClockKhz = 0;
  private uartLog: string[] = [];
  private broadcastPending = 0;
  private rngState = 0x2463a517;
  private uptimeMs = 0;
  private totalInstructions = 0;
  private currentTask = 0;
  private vmFault: string | null = null;
  private sonarConfigured = false;
  private spiConfigured = false;
  public running = false;

  constructor() {
    this.resetHardware();
  }

  public resetHardware() {
    this.sonarConfigured = false;
    this.spiConfigured = false;
    this.pins = Array.from({length: 12}, (_, i) => ({
      logicalId: i,
      mode: 0,
      digitalValue: 0,
      pwmDuty: 0,
      adcValue: i === 1 ? 512 : i === 0 ? 256 : 0,
      externalInput: 1,
    }));
    this.neopixels = Array.from({length: VM_LIMITS.MAX_NEOPIXELS}, () => ({
      r: 0,
      g: 0,
      b: 0,
    }));
    this.i2cRegisters.clear();
    // Pre-seed typical I2C sensor register (addr 0x48 reg 0x00 -> 34)
    this.i2cRegisters.set((0x48 << 8) | 0x00, 34);
    this.i2cClockKhz = 0;
    this.uartLog = [];
  }

  public setPinExternalInput(logicalId: number, val: 0 | 1) {
    const p = this.pins[logicalId];
    if (!p) return;
    p.externalInput = val;
    if (p.mode !== 1) {
      p.digitalValue = val;
    }
  }

  public setPinAdc(logicalId: number, val: number) {
    const p = this.pins[logicalId];
    if (!p) return;
    p.adcValue = Math.max(0, Math.min(1023, Math.round(val)));
  }

  public loadImage(bytes: Uint8Array): boolean {
    this.resetHardware();
    this.globals.fill(0);
    this.tasks = [];
    this.broadcastPending = 0;
    this.rngState = 0x2463a517;
    this.uptimeMs = 0;
    this.totalInstructions = 0;
    this.currentTask = 0;
    this.vmFault = null;
    this.image = null;

    if (bytes.length < VM_LIMITS.HEADER_SIZE_BYTES) {
      this.vmFault = 'FAULT_BAD_IMAGE: ヘッダ長不足';
      return false;
    }
    if (
      bytes[0] !== VM_LIMITS.MAGIC_BYTES[0] ||
      bytes[1] !== VM_LIMITS.MAGIC_BYTES[1] ||
      bytes[2] !== VM_LIMITS.MAGIC_BYTES[2] ||
      bytes[3] !== VM_LIMITS.MAGIC_BYTES[3] ||
      bytes[4] !== VM_LIMITS.ISA_VERSION
    ) {
      this.vmFault = 'FAULT_BAD_IMAGE: マジックまたはISAバージョン不一致';
      return false;
    }
    const codeSize = readU16Le(bytes, 6);
    if (codeSize < VM_LIMITS.HEADER_SIZE_BYTES || codeSize > bytes.length) {
      this.vmFault = 'FAULT_BAD_IMAGE: code_size範囲外';
      return false;
    }
    const storedCrc = readU16Le(bytes, 8);
    const calcCrc = crc16Ccitt(bytes, 10, codeSize);
    if (storedCrc !== calcCrc) {
      this.vmFault = 'FAULT_BAD_IMAGE: CRC16不一致';
      return false;
    }
    const taskCount = bytes[10];
    if (taskCount < 1 || taskCount > VM_LIMITS.MAX_TASKS) {
      this.vmFault = 'FAULT_BAD_IMAGE: task_count不正';
      return false;
    }

    this.image = bytes;
    this.codeSize = codeSize;

    for (let i = 0; i < taskCount; i++) {
      const base = 12 + i * 4;
      const triggerType = bytes[base];
      const triggerParam = bytes[base + 1];
      const entryPc = readU16Le(bytes, base + 2);
      if (entryPc < VM_LIMITS.HEADER_SIZE_BYTES || entryPc >= codeSize) {
        this.vmFault = `FAULT_BAD_IMAGE: Task${i} エントリ範囲外`;
        this.image = null;
        return false;
      }

      let state: SimTaskState = 'STOPPED';
      let waitUntil = 0;
      let prevPinState = 0;

      if (triggerType === 0x01) {
        state = 'READY';
      } else if (triggerType === 0x04) {
        state = 'WAIT_EVENT';
        waitUntil = this.uptimeMs + Math.max(1, triggerParam) * 10;
      } else if (triggerType === 0x02 || triggerType === 0x03) {
        state = 'WAIT_EVENT';
        prevPinState = this.readPinDigital(triggerParam);
      } else if (triggerType === 0x05) {
        state = 'WAIT_EVENT';
      }

      this.tasks.push({
        id: i,
        stack: [],
        waitUntil,
        pc: entryPc,
        entryPc,
        state,
        fault: null,
        triggerType,
        triggerParam,
        prevPinState,
      });
    }

    return true;
  }

  private readPinDigital(pinId: number): 0 | 1 {
    const p = this.pins[pinId];
    if (!p) return 0;
    return p.mode === 1 ? p.digitalValue : p.externalInput;
  }

  private xorshift32(): number {
    let x = this.rngState >>> 0;
    if (x === 0) x = 0x2463a517;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.rngState = x >>> 0;
    return this.rngState;
  }

  private pollTriggers() {
    if (!this.image || this.vmFault) return;
    let consumed = 0;

    for (const t of this.tasks) {
      if (t.state === 'WAIT_MS') {
        if (this.uptimeMs >= t.waitUntil) {
          t.state = 'READY';
        }
        continue;
      }
      if (
        t.state !== 'WAIT_EVENT' &&
        !(t.state === 'STOPPED' && t.triggerType !== 0x01 && t.triggerType !== 0x00)
      ) {
        continue;
      }
      if (t.triggerType === 0x04) {
        if (this.uptimeMs >= t.waitUntil) {
          t.waitUntil = this.uptimeMs + Math.max(1, t.triggerParam) * 10;
          t.pc = t.entryPc;
          t.stack = [];
          t.state = 'READY';
        }
      } else if (t.triggerType === 0x02 || t.triggerType === 0x03) {
        const cur = this.readPinDigital(t.triggerParam);
        const fire =
          t.triggerType === 0x02
            ? t.prevPinState === 0 && cur === 1
            : t.prevPinState === 1 && cur === 0;
        t.prevPinState = cur;
        if (fire) {
          t.pc = t.entryPc;
          t.stack = [];
          t.state = 'READY';
        }
      } else if (t.triggerType === 0x05) {
        const mask = (1 << (t.triggerParam & 31)) >>> 0;
        if ((this.broadcastPending & mask) !== 0) {
          consumed = (consumed | mask) >>> 0;
          t.pc = t.entryPc;
          t.stack = [];
          t.state = 'READY';
        }
      }
    }

    this.broadcastPending = (this.broadcastPending & ~consumed) >>> 0;
  }

  private push(t: InternalTask, val: number): boolean {
    if (t.stack.length >= VM_LIMITS.STACK_DEPTH) {
      t.state = 'FAULT';
      t.fault = 'FAULT_STACK_OVERFLOW';
      return false;
    }
    t.stack.push(i32(val));
    return true;
  }

  private pop(t: InternalTask): number | null {
    if (t.stack.length === 0) {
      t.state = 'FAULT';
      t.fault = 'FAULT_STACK_UNDERFLOW';
      return null;
    }
    return t.stack.pop()!;
  }

  private peek(t: InternalTask): number | null {
    if (t.stack.length === 0) {
      t.state = 'FAULT';
      t.fault = 'FAULT_STACK_UNDERFLOW';
      return null;
    }
    return t.stack[t.stack.length - 1];
  }

  private jumpRel(t: InternalTask, nextBase: number, rel16: number): boolean {
    const target = nextBase + rel16;
    if (target < VM_LIMITS.HEADER_SIZE_BYTES || target >= this.codeSize) {
      t.state = 'FAULT';
      t.fault = 'FAULT_BAD_JUMP';
      return false;
    }
    t.pc = target;
    return true;
  }

  private stepTask(t: InternalTask, maxSteps = SLICE_STEPS) {
    if (!this.image) return;
    const code = this.image;
    let steps = 0;

    while (t.state === 'READY' && steps < maxSteps) {
      if (t.pc < VM_LIMITS.HEADER_SIZE_BYTES || t.pc >= this.codeSize) {
        t.state = 'FAULT';
        t.fault = 'FAULT_BAD_JUMP';
        return;
      }

      const op = code[t.pc];
      steps++;
      this.totalInstructions++;

      switch (op) {
        case 0x00: // NOP
          t.pc += 1;
          break;
        case 0x01: // HALT
          t.state = t.triggerType === 0x01 || t.triggerType === 0x00 ? 'STOPPED' : 'WAIT_EVENT';
          return;
        case 0x02: // YIELD
          t.pc += 1;
          return;
        case 0x03: { // WAIT_MS
          const ms = this.pop(t);
          if (ms === null) return;
          t.pc += 1;
          t.waitUntil = this.uptimeMs + Math.max(0, ms);
          t.state = 'WAIT_MS';
          return;
        }
        case 0x04: { // BROADCAST
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const id = code[t.pc + 1] & 31;
          this.broadcastPending = (this.broadcastPending | (1 << id)) >>> 0;
          t.pc += 2;
          break;
        }
        case 0x05: // MILLIS
          if (!this.push(t, this.uptimeMs)) return;
          t.pc += 1;
          break;
        case 0x06: // MICROS
          if (!this.push(t, (this.uptimeMs * 1000) & 0x7fffffff)) return;
          t.pc += 1;
          break;
        case 0x07: { // RANDOM
          const hiRaw = this.pop(t);
          const loRaw = this.pop(t);
          if (hiRaw === null || loRaw === null) return;
          const lo = Math.min(loRaw, hiRaw);
          const hi = Math.max(loRaw, hiRaw);
          const span = (hi - lo + 1) >>> 0;
          const val = lo + (this.xorshift32() % (span || 1));
          if (!this.push(t, val)) return;
          t.pc += 1;
          break;
        }

        case 0x10: // PUSH_0
          if (!this.push(t, 0)) return;
          t.pc += 1;
          break;
        case 0x11: // PUSH_1
          if (!this.push(t, 1)) return;
          t.pc += 1;
          break;
        case 0x12: { // PUSH_I8
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const u = code[t.pc + 1];
          if (!this.push(t, u >= 0x80 ? u - 0x100 : u)) return;
          t.pc += 2;
          break;
        }
        case 0x13: { // PUSH_I16
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          if (!this.push(t, readI16Le(code, t.pc + 1))) return;
          t.pc += 3;
          break;
        }
        case 0x14: { // PUSH_I32
          if (t.pc + 5 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          if (!this.push(t, readI32Le(code, t.pc + 1))) return;
          t.pc += 5;
          break;
        }
        case 0x15: // POP
          if (this.pop(t) === null) return;
          t.pc += 1;
          break;
        case 0x16: { // DUP
          const v = this.peek(t);
          if (v === null || !this.push(t, v)) return;
          t.pc += 1;
          break;
        }
        case 0x17: { // SWAP
          const b = this.pop(t);
          const a = this.pop(t);
          if (b === null || a === null) return;
          if (!this.push(t, b) || !this.push(t, a)) return;
          t.pc += 1;
          break;
        }

        case 0x20: { // JMP
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
          break;
        }
        case 0x21: { // JZ
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const v = this.pop(t);
          if (v === null) return;
          if (v === 0) {
            if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
          } else {
            t.pc += 3;
          }
          break;
        }
        case 0x22: { // JNZ
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const v = this.pop(t);
          if (v === null) return;
          if (v !== 0) {
            if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
          } else {
            t.pc += 3;
          }
          break;
        }
        case 0x23: { // LOOP_BEGIN
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const v = this.peek(t);
          if (v === null) return;
          if (v <= 0) {
            t.stack.pop();
            if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
          } else {
            t.pc += 3;
          }
          break;
        }
        case 0x24: { // LOOP_NEXT
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          if (t.stack.length === 0) { t.state = 'FAULT'; t.fault = 'FAULT_STACK_UNDERFLOW'; return; }
          const nextCnt = i32(t.stack[t.stack.length - 1] - 1);
          t.stack[t.stack.length - 1] = nextCnt;
          if (nextCnt > 0) {
            if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
            return;
          } else {
            t.stack.pop();
            t.pc += 3;
          }
          break;
        }
        case 0x25: { // WAIT_RETRY
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const cond = this.pop(t);
          if (cond === null) return;
          if (cond === 0) {
            if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
            return;
          } else {
            t.pc += 3;
          }
          break;
        }
        case 0x26: { // FOREVER_YIELD
          if (t.pc + 3 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          if (!this.jumpRel(t, t.pc + 3, readI16Le(code, t.pc + 1))) return;
          return;
        }

        case 0x30: { // LOAD_G
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const idx = code[t.pc + 1] & 31;
          if (!this.push(t, this.globals[idx])) return;
          t.pc += 2;
          break;
        }
        case 0x31: { // STORE_G
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const v = this.pop(t);
          if (v === null) return;
          this.globals[code[t.pc + 1] & 31] = i32(v);
          t.pc += 2;
          break;
        }
        case 0x32: { // ADD_G
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          const v = this.pop(t);
          if (v === null) return;
          const idx = code[t.pc + 1] & 31;
          this.globals[idx] = i32(this.globals[idx] + v);
          t.pc += 2;
          break;
        }

        case 0x40: { // ADD
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a + b)) return;
          t.pc += 1; break;
        }
        case 0x41: { // SUB
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a - b)) return;
          t.pc += 1; break;
        }
        case 0x42: { // MUL
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, Math.imul(a, b))) return;
          t.pc += 1; break;
        }
        case 0x43: { // DIV
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null) return;
          const q = b === 0 ? 0 : Math.trunc(a / b);
          if (!this.push(t, q)) return;
          t.pc += 1; break;
        }
        case 0x44: { // MOD (Scratch positive modulo)
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null) return;
          let r = 0;
          if (b !== 0) {
            r = a % b;
            if (r !== 0 && (r < 0) !== (b < 0)) r += b;
          }
          if (!this.push(t, r)) return;
          t.pc += 1; break;
        }
        case 0x45: { // NEG
          const a = this.pop(t);
          if (a === null || !this.push(t, -a)) return;
          t.pc += 1; break;
        }
        case 0x46: { // ABS
          const a = this.pop(t);
          if (a === null || !this.push(t, a < 0 ? -a : a)) return;
          t.pc += 1; break;
        }
        case 0x47: { // MIN
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, Math.min(a, b))) return;
          t.pc += 1; break;
        }
        case 0x48: { // MAX
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, Math.max(a, b))) return;
          t.pc += 1; break;
        }
        case 0x49: { // MAP
          const oMax = this.pop(t);
          const oMin = this.pop(t);
          const iMax = this.pop(t);
          const iMin = this.pop(t);
          const v = this.pop(t);
          if (oMax === null || oMin === null || iMax === null || iMin === null || v === null) return;
          const mapped =
            iMax === iMin
              ? oMin
              : oMin + Math.trunc(((v - iMin) * (oMax - oMin)) / (iMax - iMin));
          if (!this.push(t, mapped)) return;
          t.pc += 1; break;
        }
        case 0x4a: { // CONSTRAIN
          const hi = this.pop(t); const lo = this.pop(t); const v = this.pop(t);
          if (hi === null || lo === null || v === null) return;
          const minV = Math.min(lo, hi);
          const maxV = Math.max(lo, hi);
          if (!this.push(t, Math.max(minV, Math.min(maxV, v)))) return;
          t.pc += 1; break;
        }

        case 0x50: case 0x51: case 0x52: case 0x53: case 0x54: case 0x55: {
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null) return;
          let res = 0;
          if (op === 0x50) res = a === b ? 1 : 0;
          if (op === 0x51) res = a !== b ? 1 : 0;
          if (op === 0x52) res = a < b ? 1 : 0;
          if (op === 0x53) res = a <= b ? 1 : 0;
          if (op === 0x54) res = a > b ? 1 : 0;
          if (op === 0x55) res = a >= b ? 1 : 0;
          if (!this.push(t, res)) return;
          t.pc += 1; break;
        }
        case 0x56: { // AND
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a !== 0 && b !== 0 ? 1 : 0)) return;
          t.pc += 1; break;
        }
        case 0x57: { // OR
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a !== 0 || b !== 0 ? 1 : 0)) return;
          t.pc += 1; break;
        }
        case 0x58: { // NOT
          const a = this.pop(t);
          if (a === null || !this.push(t, a === 0 ? 1 : 0)) return;
          t.pc += 1; break;
        }
        case 0x59: { // BIT_AND
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a & b)) return;
          t.pc += 1; break;
        }
        case 0x5a: { // BIT_OR
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a | b)) return;
          t.pc += 1; break;
        }
        case 0x5b: { // BIT_XOR
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a ^ b)) return;
          t.pc += 1; break;
        }
        case 0x5c: { // SHL
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a << (b & 31))) return;
          t.pc += 1; break;
        }
        case 0x5d: { // SHR
          const b = this.pop(t); const a = this.pop(t);
          if (b === null || a === null || !this.push(t, a >> (b & 31))) return;
          t.pc += 1; break;
        }

        // Peripherals
        case 0x60: { // PIN_MODE
          const mode = this.pop(t); const pin = this.pop(t);
          if (mode === null || pin === null) return;
          const p = this.pins[pin];
          if (p) {
            p.mode = mode === 1 ? 1 : mode === 2 ? 2 : 0;
            if (p.mode !== 1) p.digitalValue = p.externalInput;
          }
          t.pc += 1; break;
        }
        case 0x61: { // DIGITAL_WRITE
          const val = this.pop(t); const pin = this.pop(t);
          if (val === null || pin === null) return;
          const p = this.pins[pin];
          if (p) {
            p.digitalValue = val !== 0 ? 1 : 0;
            p.pwmDuty = val !== 0 ? 255 : 0;
          }
          t.pc += 1; break;
        }
        case 0x62: { // DIGITAL_READ
          const pin = this.pop(t);
          if (pin === null) return;
          if (!this.push(t, this.readPinDigital(pin))) return;
          t.pc += 1; break;
        }
        case 0x63: { // DIGITAL_TOGGLE
          const pin = this.pop(t);
          if (pin === null) return;
          const p = this.pins[pin];
          if (p) {
            p.digitalValue = p.digitalValue === 0 ? 1 : 0;
            p.pwmDuty = p.digitalValue ? 255 : 0;
          }
          t.pc += 1; break;
        }
        case 0x64: { // ANALOG_READ
          const pin = this.pop(t);
          if (pin === null) return;
          const p = this.pins[pin];
          if (!this.push(t, p ? p.adcValue : 0)) return;
          t.pc += 1; break;
        }
        case 0x65: { // PWM_WRITE
          const duty = this.pop(t); const pin = this.pop(t);
          if (duty === null || pin === null) return;
          const p = this.pins[pin];
          if (p) {
            p.mode = 1;
            p.pwmDuty = Math.max(0, Math.min(255, duty));
            p.digitalValue = p.pwmDuty >= 128 ? 1 : 0;
          }
          t.pc += 1; break;
        }
        case 0x66: { // TONE
          const dur = this.pop(t); const freq = this.pop(t); const pin = this.pop(t);
          if (dur === null || freq === null || pin === null) return;
          this.uartLog = [...this.uartLog.slice(-19), `[TONE] pin=${pin} ${freq}Hz ${dur}ms`];
          t.pc += 1;
          if (dur > 0) {
            t.waitUntil = this.uptimeMs + dur;
            t.state = 'WAIT_MS';
            return;
          }
          break;
        }
        case 0x67: { // NEO_SET_RGB
          const b = this.pop(t); const g = this.pop(t); const r = this.pop(t); const idx = this.pop(t);
          if (b === null || g === null || r === null || idx === null) return;
          if (idx >= 0 && idx < this.neopixels.length) {
            this.neopixels[idx] = {
              r: Math.max(0, Math.min(255, r)),
              g: Math.max(0, Math.min(255, g)),
              b: Math.max(0, Math.min(255, b)),
            };
          }
          t.pc += 1; break;
        }
        case 0x68: { // NEO_SHOW
          const count = this.pop(t); const pin = this.pop(t);
          if (count === null || pin === null) return;
          t.pc += 1; break;
        }
        case 0x69: // NEO_CLEAR
          for (const led of this.neopixels) { led.r = 0; led.g = 0; led.b = 0; }
          t.pc += 1; break;
        case 0x6a: { // I2C_INIT
          const khz = this.pop(t);
          if (khz === null) return;
          this.i2cClockKhz = khz >= 400 ? 400 : 100;
          t.pc += 1; break;
        }
        case 0x6b: { // I2C_WRITE_REG
          const val = this.pop(t); const reg = this.pop(t); const addr = this.pop(t);
          if (val === null || reg === null || addr === null) return;
          this.i2cRegisters.set(((addr & 0x7f) << 8) | (reg & 0xff), val & 0xff);
          if (!this.push(t, 0)) return;
          t.pc += 1; break;
        }
        case 0x6c: { // I2C_READ_REG
          const reg = this.pop(t); const addr = this.pop(t);
          if (reg === null || addr === null) return;
          const key = ((addr & 0x7f) << 8) | (reg & 0xff);
          const v = this.i2cRegisters.has(key) ? this.i2cRegisters.get(key)! : 0;
          if (!this.push(t, v)) return;
          t.pc += 1; break;
        }
        case 0x6d: { // UART_PRINT_INT
          const v = this.pop(t);
          if (v === null) return;
          this.uartLog = [...this.uartLog.slice(-19), `${this.uptimeMs}ms> ${v}`];
          t.pc += 1; break;
        }
        case 0x6e: { // SERVO
          const degrees = this.pop(t);
          const pin = this.pop(t);
          if (degrees === null || pin === null) return;
          if (pin === 0 || pin === 2 || pin === 5) {
            const angle = Math.max(0, Math.min(180, degrees));
            this.uartLog = [...this.uartLog.slice(-19), `[SERVO] pin=${pin} ${angle}deg`];
          }
          t.pc += 1;
          break;
        }
        case 0x6f: { // SERVO_US
          const requested = this.pop(t);
          const pin = this.pop(t);
          if (requested === null || pin === null) return;
          if (pin === 0 || pin === 2 || pin === 5) {
            const pulse = Math.max(500, Math.min(2500, requested));
            this.uartLog = [...this.uartLog.slice(-19), `[SERVO] pin=${pin} ${pulse}us`];
          }
          t.pc += 1;
          break;
        }
        case 0x70: { // SONAR_INIT
          const echo = this.pop(t);
          const trig = this.pop(t);
          if (echo === null || trig === null) return;
          const valid = (pin: number) => pin >= 0 && pin < 12 && pin !== 6 && pin !== 11;
          this.sonarConfigured = trig !== echo && valid(trig) && valid(echo);
          t.pc += 1;
          break;
        }
        case 0x71: { // SONAR_CM
          // The workbench has no simulated Echo source.
          if (!this.push(t, this.sonarConfigured ? 999 : -1)) return;
          t.pc += 1;
          break;
        }
        case 0x72: { // KEY_TAP
          const key = this.pop(t);
          const modifiers = this.pop(t);
          if (key === null || modifiers === null) return;
          this.uartLog = [...this.uartLog.slice(-19), `[KEY_TAP] modifiers=${modifiers} key=${key}`];
          t.pc += 1;
          break;
        }
        case 0x73: // MOUSE_MOVE
        case 0x74: { // MOUSE_ACTION
          if (op === 0x74 && t.pc + 2 > this.codeSize) {
            t.state = 'FAULT';
            t.fault = 'FAULT_BAD_JUMP';
            return;
          }
          const y = this.pop(t); const x = this.pop(t);
          if (x === null || y === null) return;
          const clip = (n: number) => Math.max(-127, Math.min(127, n));
          const action = op === 0x74 ? code[t.pc + 1] : 0;
          const message = op === 0x73 ? '[MOUSE_MOVE]' : `[MOUSE_ACTION] action=${action & 0xf8} buttons=${action & 7}`;
          this.uartLog = [...this.uartLog.slice(-19), `${message} x=${clip(x)} y=${clip(y)}`];
          t.pc += op === 0x74 ? 2 : 1;
          break;
        }
        case 0x75: { // SPI_INIT
          const mode = this.pop(t);
          const hz = this.pop(t);
          if (mode === null || hz === null) return;
          this.spiConfigured = hz >= 187500 && hz <= 6000000 && mode >= 0 && mode <= 3;
          t.pc += 1;
          break;
        }
        case 0x76: { // SPI_WRITE
          const byte = this.pop(t);
          if (byte === null) return;
          if (this.spiConfigured) {
            this.uartLog = [...this.uartLog.slice(-19), `[SPI_WRITE] byte=${byte & 0xff}`];
          }
          t.pc += 1;
          break;
        }
        case 0x77: // SPI_READ
          // The workbench has no SPI peripheral. A configured bus reads idle-high.
          if (!this.push(t, this.spiConfigured ? 255 : -1)) return;
          t.pc += 1;
          break;
        case 0xe0: // SYSCALL
          if (t.pc + 2 > this.codeSize) { t.state = 'FAULT'; t.fault = 'FAULT_BAD_JUMP'; return; }
          t.pc += 2;
          break;

        default:
          t.state = 'FAULT';
          t.fault = `FAULT_BAD_OPCODE (0x${op.toString(16)})`;
          return;
      }
    }
  }

  public advanceMs(deltaMs: number) {
    if (!this.image || this.vmFault) return;
    const stepMs = 10;
    const ticks = Math.max(1, Math.round(deltaMs / stepMs));
    for (let i = 0; i < ticks; i++) {
      this.uptimeMs += stepMs;
      this.pollTriggers();
      if (this.tasks.length === 0) continue;
      for (let round = 0; round < this.tasks.length; round++) {
        const idx = (this.currentTask + round) % this.tasks.length;
        if (this.tasks[idx].state === 'READY') {
          this.stepTask(this.tasks[idx], SLICE_STEPS);
        }
      }
      this.currentTask = (this.currentTask + 1) % this.tasks.length;
    }
  }

  public stepSingleInstruction() {
    if (!this.image || this.vmFault || this.tasks.length === 0) return;
    this.uptimeMs += 1;
    this.pollTriggers();
    for (let n = 0; n < this.tasks.length; n++) {
      const idx = (this.currentTask + n) % this.tasks.length;
      if (this.tasks[idx].state === 'READY') {
        this.stepTask(this.tasks[idx], 1);
        this.currentTask = (idx + 1) % this.tasks.length;
        break;
      }
    }
  }

  public getSnapshot(): SimSnapshot {
    return {
      loaded: this.image !== null,
      running: this.running,
      uptimeMs: this.uptimeMs,
      totalInstructions: this.totalInstructions,
      vmFault: this.vmFault,
      tasks: this.tasks.map((t) => ({
        id: t.id,
        state: t.state,
        fault: t.fault,
        pc: t.pc,
        sp: t.stack.length,
        stack: [...t.stack],
        triggerType: t.triggerType,
        triggerParam: t.triggerParam,
        waitRemainingMs: t.state === 'WAIT_MS' ? Math.max(0, t.waitUntil - this.uptimeMs) : 0,
      })),
      globals: Array.from(this.globals),
      pins: this.pins.map((p) => ({...p})),
      neopixels: this.neopixels.map((n) => ({...n})),
      i2cClockKhz: this.i2cClockKhz,
      uartLog: [...this.uartLog],
    };
  }
}

export function runVmSelfTests(): SelfTestItem[] {
  const results: SelfTestItem[] = [];
  const sim = new UapsVmSimulator();

  // 1. Arithmetic + Zero-div + Scratch positive MOD + MAP
  const arithAsm = assembleProgram(`
.task boot
  PUSH_I8 10
  PUSH_I8 20
  ADD
  PUSH_I8 3
  MUL
  STORE_G 0
  PUSH_I8 50
  PUSH_0
  DIV
  PUSH_I8 -1
  PUSH_I8 5
  MOD
  ADD
  STORE_G 1
  PUSH_I16 512
  PUSH_0
  PUSH_I16 1024
  PUSH_0
  PUSH_I16 255
  MAP
  STORE_G 2
  HALT`);
  sim.loadImage(arithAsm.bytes);
  sim.advanceMs(20);
  const s1 = sim.getSnapshot();
  results.push({
    name: '演算・ゼロ除算回避・Scratch正剰余・MAP変換',
    passed: s1.globals[0] === 90 && s1.globals[1] === 4 && s1.globals[2] === 127,
    detail: `g[0]=${s1.globals[0]} (期待90), g[1]=${s1.globals[1]} (期待4), g[2]=${s1.globals[2]} (期待127)`,
  });

  // 2. Nested 3 x 4 loops + 0-count skip
  const loopAsm = assembleProgram(`
.task boot
  PUSH_I8 3
  LOOP_BEGIN outer_end
outer_body:
  PUSH_I8 4
  LOOP_BEGIN inner_end
inner_body:
  PUSH_1
  ADD_G 0
  LOOP_NEXT inner_body
inner_end:
  LOOP_NEXT outer_body
outer_end:
  PUSH_0
  LOOP_BEGIN skip_end
skip_body:
  PUSH_I8 99
  STORE_G 0
  LOOP_NEXT skip_body
skip_end:
  HALT`);
  sim.loadImage(loopAsm.bytes);
  sim.advanceMs(50);
  const s2 = sim.getSnapshot();
  results.push({
    name: 'ネストループ (3×4回) ＆ 0回ループスキップ',
    passed: s2.globals[0] === 12 && s2.tasks[0].sp === 0,
    detail: `g[0]=${s2.globals[0]} (期待12), 終了時SP=${s2.tasks[0].sp}`,
  });

  // 3. Multi-task Broadcast + Stack-overflow isolation
  const faultAsm = assembleProgram(`
.task boot
  BROADCAST 2
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  PUSH_1
  HALT
.task broadcast 2
  PUSH_I8 77
  STORE_G 3
  HALT`);
  sim.loadImage(faultAsm.bytes);
  sim.advanceMs(30);
  const s3 = sim.getSnapshot();
  results.push({
    name: 'ブロードキャスト連携 ＆ タスク単位スタック異常隔離',
    passed: s3.tasks[0].state === 'FAULT' && s3.globals[3] === 77 && s3.tasks[1].state === 'WAIT_EVENT',
    detail: `Task0=${s3.tasks[0].state}(${s3.tasks[0].fault}), Task1完了値 g[3]=${s3.globals[3]}`,
  });

  // 4. Corrupt CRC rejection
  const badBytes = new Uint8Array(arithAsm.bytes);
  badBytes[12] ^= 0xff;
  const loadedBad = sim.loadImage(badBytes);
  const s4 = sim.getSnapshot();
  results.push({
    name: '破損バイナリ / CRC16 不一致の安全拒否',
    passed: !loadedBad && s4.vmFault !== null,
    detail: s4.vmFault ?? '拒否失敗',
  });

  return results;
}

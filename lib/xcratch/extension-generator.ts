export function generateXcratchExtensionMjs(): string {
  return `/**
 * UIAPduinoScratch - Xcratch / Scratch 3.0 Extensible Extension (.mjs)
 * Generic Blockly AST (blocks._blocks) -> UAPS-ISA v1.0 Bytecode Transpiler
 * + Dual Transport Flasher (WebSerial UAPS-PROTO v1.0 / WebUSB RV003USB)
 */

const MAGIC = [0x55, 0x41, 0x50, 0x53]; // "UAPS"
const ISA_VERSION = 0x01;
const HEADER_SIZE = 32;
const PAGE_SIZE = 64;
const USER_FLASH_BASE = 0x08003000;
const USER_FLASH_BYTES = 4096;
const MAX_TASKS = 4;
const MAX_GLOBALS = 32;

const EXTENSION_ID = 'uiapduino';
const ICON_DATA_URI =
    'data:image/svg+xml,' +
    encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="8" fill="#0F766E"/><rect x="11" y="13" width="18" height="14" rx="2" fill="none" stroke="#FFFFFF" stroke-width="2.2"/><path d="M16 9v4M24 9v4M16 27v4M24 27v4M7 20h4M29 20h4" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/></svg>'
    );
let extensionURL = 'https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs';

const Scratch = (typeof globalThis !== 'undefined' && globalThis.Scratch) || {
    ArgumentType: {
        NUMBER: 'number',
        STRING: 'string',
        BOOLEAN: 'Boolean',
    },
    BlockType: {
        COMMAND: 'command',
        REPORTER: 'reporter',
        BOOLEAN: 'Boolean',
        HAT: 'hat',
    },
};

function crc16Ccitt(data, start = 0, end = data.length) {
    let crc = 0xffff;
    for (let i = start; i < end; i++) {
        crc ^= data[i] << 8;
        for (let b = 0; b < 8; b++) {
            crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }
    return crc;
}

/**
 * Extensible Registry mapping Scratch/Blockly opcodes to UAPS-ISA bytecode emitters.
 * Add new hardware blocks by calling registry.registerStatement / registerReporter / registerHat.
 */
export class UapsBlockRegistry {
    constructor() {
        this.hats = new Map();
        this.statements = new Map();
        this.reporters = new Map();
    }

    registerHat(opcode, fn) {
        this.hats.set(opcode, fn);
        return this;
    }

    registerStatement(opcode, fn) {
        this.statements.set(opcode, fn);
        return this;
    }

    registerReporter(opcode, fn) {
        this.reporters.set(opcode, fn);
        return this;
    }
}

export function createDefaultUapsRegistry() {
    const reg = new UapsBlockRegistry();

    // --- Hats ---
    reg.registerHat('event_whenflagclicked', () => ({ type: 0x01, param: 0 }))
       .registerHat('uiapduino_whenBoot', () => ({ type: 0x01, param: 0 }))
       .registerHat('event_whenbroadcastreceived', (b, ctx) => ({
           type: 0x05,
           param: ctx.allocBroadcast(ctx.getField(b, 'BROADCAST_OPTION', 'msg0')),
       }))
       .registerHat('uiapduino_whenPinRising', (b, ctx) => ({
           type: 0x02,
           param: Number(ctx.getField(b, 'PIN', 0)) & 0xff,
       }))
       .registerHat('uiapduino_whenPinFalling', (b, ctx) => ({
           type: 0x03,
           param: Number(ctx.getField(b, 'PIN', 0)) & 0xff,
       }))
       .registerHat('uiapduino_whenTimerMs', (b, ctx) => {
           const ms = Number(ctx.getField(b, 'MS', 100)) || 100;
           return { type: 0x04, param: Math.max(1, Math.min(255, Math.round(ms / 10))) };
       });

    // --- Control & Standard Statements ---
    reg.registerStatement('control_wait', (b, ctx) => {
        ctx.compileInputValue(b, 'DURATION', 1);
        ctx.emitPushInt(1000);
        ctx.emitU8(0x42); // MUL
        ctx.emitU8(0x03); // WAIT_MS
    }).registerStatement('uiapduino_waitMs', (b, ctx) => {
        ctx.compileInputValue(b, 'MS', 100);
        ctx.emitU8(0x03); // WAIT_MS
    }).registerStatement('control_forever', (b, ctx) => {
        const start = ctx.currentOffset();
        ctx.compileSubstack(b, 'SUBSTACK');
        ctx.emitJumpBack(0x26, start); // FOREVER_YIELD
    }).registerStatement('control_repeat', (b, ctx) => {
        ctx.compileInputValue(b, 'TIMES', 10);
        const endPatch = ctx.emitJumpPlaceholder(0x23); // LOOP_BEGIN
        const bodyStart = ctx.currentOffset();
        ctx.compileSubstack(b, 'SUBSTACK');
        ctx.emitJumpBack(0x24, bodyStart); // LOOP_NEXT
        ctx.patchJump(endPatch);
    }).registerStatement('control_if', (b, ctx) => {
        ctx.compileInputBoolean(b, 'CONDITION');
        const jz = ctx.emitJumpPlaceholder(0x21);
        ctx.compileSubstack(b, 'SUBSTACK');
        ctx.patchJump(jz);
    }).registerStatement('control_if_else', (b, ctx) => {
        ctx.compileInputBoolean(b, 'CONDITION');
        const jzElse = ctx.emitJumpPlaceholder(0x21);
        ctx.compileSubstack(b, 'SUBSTACK');
        const jmpEnd = ctx.emitJumpPlaceholder(0x20);
        ctx.patchJump(jzElse);
        ctx.compileSubstack(b, 'SUBSTACK2');
        ctx.patchJump(jmpEnd);
    }).registerStatement('control_repeat_until', (b, ctx) => {
        const condStart = ctx.currentOffset();
        ctx.compileInputBoolean(b, 'CONDITION');
        const jnzExit = ctx.emitJumpPlaceholder(0x22);
        ctx.compileSubstack(b, 'SUBSTACK');
        ctx.emitJumpBack(0x26, condStart);
        ctx.patchJump(jnzExit);
    }).registerStatement('control_wait_until', (b, ctx) => {
        const waitStart = ctx.currentOffset();
        ctx.compileInputBoolean(b, 'CONDITION');
        ctx.emitJumpBack(0x25, waitStart); // WAIT_RETRY
    }).registerStatement('event_broadcast', (b, ctx) => {
        const ref = b.inputs?.BROADCAST_INPUT;
        const menuId = ref?.block ?? ref?.shadow ?? null;
        const menuNode = menuId ? ctx.blocks?.[menuId] : null;
        const msgName = menuNode
            ? ctx.getField(menuNode, 'BROADCAST_OPTION', 'msg0')
            : ctx.getField(b, 'BROADCAST_INPUT', 'msg0');
        const id = ctx.allocBroadcast(msgName);
        ctx.emitU8(0x04);
        ctx.emitU8(id);
    }).registerStatement('data_setvariableto', (b, ctx) => {
        const slot = ctx.allocVariable(ctx.getField(b, 'VARIABLE', 'var0'));
        ctx.compileInputValue(b, 'VALUE', 0);
        ctx.emitU8(0x31);
        ctx.emitU8(slot);
    }).registerStatement('data_changevariableby', (b, ctx) => {
        const slot = ctx.allocVariable(ctx.getField(b, 'VARIABLE', 'var0'));
        ctx.compileInputValue(b, 'VALUE', 1);
        ctx.emitU8(0x32);
        ctx.emitU8(slot);
    }).registerStatement('control_stop', (b, ctx) => {
        const opt = ctx.getField(b, 'STOP_OPTION', 'this script');
        if (opt === 'this script' || opt === 'all') ctx.emitU8(0x01);
    });

    // --- UIAPduino Hardware Statements ---
    reg.registerStatement('uiapduino_pinMode', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 2);
        ctx.compileInputValue(b, 'MODE', 1);
        ctx.emitU8(0x60);
    }).registerStatement('uiapduino_digitalWrite', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 2);
        ctx.compileInputValue(b, 'VALUE', 1);
        ctx.emitU8(0x61);
    }).registerStatement('uiapduino_digitalToggle', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 2);
        ctx.emitU8(0x63);
    }).registerStatement('uiapduino_pwmWrite', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 5);
        ctx.compileInputValue(b, 'DUTY', 128);
        ctx.emitU8(0x65);
    }).registerStatement('uiapduino_tone', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 5);
        ctx.compileInputValue(b, 'FREQ', 440);
        ctx.compileInputValue(b, 'DURATION', 200);
        ctx.emitU8(0x66);
    }).registerStatement('uiapduino_neoSetRgb', (b, ctx) => {
        ctx.compileInputValue(b, 'INDEX', 0);
        ctx.compileInputValue(b, 'R', 255);
        ctx.compileInputValue(b, 'G', 0);
        ctx.compileInputValue(b, 'B', 0);
        ctx.emitU8(0x67);
    }).registerStatement('uiapduino_neoShow', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 10);
        ctx.compileInputValue(b, 'COUNT', 1);
        ctx.emitU8(0x68);
    }).registerStatement('uiapduino_neoClear', (_b, ctx) => {
        ctx.emitU8(0x69);
    }).registerStatement('uiapduino_i2cInit', (b, ctx) => {
        ctx.compileInputValue(b, 'KHZ', 400);
        ctx.emitU8(0x6a);
    }).registerStatement('uiapduino_i2cWriteReg', (b, ctx) => {
        ctx.compileInputValue(b, 'ADDR', 0x3c);
        ctx.compileInputValue(b, 'REG', 0);
        ctx.compileInputValue(b, 'VALUE', 0);
        ctx.emitU8(0x6b);
        ctx.emitU8(0x15);
    }).registerStatement('uiapduino_uartPrint', (b, ctx) => {
        ctx.compileInputValue(b, 'VALUE', 0);
        ctx.emitU8(0x6d);
    });

    // --- Reporters & Booleans ---
    const literal = (b, ctx) => {
        const raw = b.fields?.NUM?.value ?? b.fields?.TEXT?.value ?? b.fields?.VALUE?.value ?? 0;
        const n = parseInt(String(raw), 10);
        ctx.emitPushInt(Number.isNaN(n) ? 0 : n);
    };
    ['math_number', 'math_whole_number', 'math_positive_number', 'math_integer', 'math_angle', 'text']
        .forEach((op) => reg.registerReporter(op, literal));

    reg.registerReporter('data_variable', (b, ctx) => {
        ctx.emitU8(0x30);
        ctx.emitU8(ctx.allocVariable(ctx.getField(b, 'VARIABLE', 'var0')));
    }).registerReporter('operator_add', (b, ctx) => {
        ctx.compileInputValue(b, 'NUM1', 0);
        ctx.compileInputValue(b, 'NUM2', 0);
        ctx.emitU8(0x40);
    }).registerReporter('operator_subtract', (b, ctx) => {
        ctx.compileInputValue(b, 'NUM1', 0);
        ctx.compileInputValue(b, 'NUM2', 0);
        ctx.emitU8(0x41);
    }).registerReporter('operator_multiply', (b, ctx) => {
        ctx.compileInputValue(b, 'NUM1', 0);
        ctx.compileInputValue(b, 'NUM2', 0);
        ctx.emitU8(0x42);
    }).registerReporter('operator_divide', (b, ctx) => {
        ctx.compileInputValue(b, 'NUM1', 0);
        ctx.compileInputValue(b, 'NUM2', 1);
        ctx.emitU8(0x43);
    }).registerReporter('operator_mod', (b, ctx) => {
        ctx.compileInputValue(b, 'NUM1', 0);
        ctx.compileInputValue(b, 'NUM2', 1);
        ctx.emitU8(0x44);
    }).registerReporter('operator_random', (b, ctx) => {
        ctx.compileInputValue(b, 'FROM', 1);
        ctx.compileInputValue(b, 'TO', 10);
        ctx.emitU8(0x07);
    }).registerReporter('operator_mathop', (b, ctx) => {
        const op = ctx.getField(b, 'OPERATOR', 'abs');
        ctx.compileInputValue(b, 'NUM', 0);
        if (op === 'abs') ctx.emitU8(0x46);
    }).registerReporter('operator_equals', (b, ctx) => {
        ctx.compileInputValue(b, 'OPERAND1', 0);
        ctx.compileInputValue(b, 'OPERAND2', 0);
        ctx.emitU8(0x50);
    }).registerReporter('operator_lt', (b, ctx) => {
        ctx.compileInputValue(b, 'OPERAND1', 0);
        ctx.compileInputValue(b, 'OPERAND2', 0);
        ctx.emitU8(0x52);
    }).registerReporter('operator_gt', (b, ctx) => {
        ctx.compileInputValue(b, 'OPERAND1', 0);
        ctx.compileInputValue(b, 'OPERAND2', 0);
        ctx.emitU8(0x54);
    }).registerReporter('operator_and', (b, ctx) => {
        ctx.compileInputBoolean(b, 'OPERAND1');
        ctx.compileInputBoolean(b, 'OPERAND2');
        ctx.emitU8(0x56);
    }).registerReporter('operator_or', (b, ctx) => {
        ctx.compileInputBoolean(b, 'OPERAND1');
        ctx.compileInputBoolean(b, 'OPERAND2');
        ctx.emitU8(0x57);
    }).registerReporter('operator_not', (b, ctx) => {
        ctx.compileInputBoolean(b, 'OPERAND');
        ctx.emitU8(0x58);
    }).registerReporter('uiapduino_digitalRead', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 0);
        ctx.emitU8(0x62);
    }).registerReporter('uiapduino_analogRead', (b, ctx) => {
        ctx.compileInputValue(b, 'PIN', 1);
        ctx.emitU8(0x64);
    }).registerReporter('uiapduino_millis', (_b, ctx) => {
        ctx.emitU8(0x05);
    }).registerReporter('sensing_timer', (_b, ctx) => {
        ctx.emitU8(0x05);
        ctx.emitPushInt(1000);
        ctx.emitU8(0x43);
    }).registerReporter('uiapduino_map', (b, ctx) => {
        ctx.compileInputValue(b, 'VALUE', 0);
        ctx.compileInputValue(b, 'IN_MIN', 0);
        ctx.compileInputValue(b, 'IN_MAX', 1023);
        ctx.compileInputValue(b, 'OUT_MIN', 0);
        ctx.compileInputValue(b, 'OUT_MAX', 255);
        ctx.emitU8(0x49);
    }).registerReporter('uiapduino_constrain', (b, ctx) => {
        ctx.compileInputValue(b, 'VALUE', 0);
        ctx.compileInputValue(b, 'MIN', 0);
        ctx.compileInputValue(b, 'MAX', 255);
        ctx.emitU8(0x4a);
    }).registerReporter('uiapduino_i2cReadReg', (b, ctx) => {
        ctx.compileInputValue(b, 'ADDR', 0x48);
        ctx.compileInputValue(b, 'REG', 0);
        ctx.emitU8(0x6c);
    }).registerReporter('uiapduino_bitOp', (b, ctx) => {
        const op = ctx.getField(b, 'OP', 'AND');
        ctx.compileInputValue(b, 'A', 0);
        ctx.compileInputValue(b, 'B', 0);
        const map = { AND: 0x59, OR: 0x5a, XOR: 0x5b, SHL: 0x5c, SHR: 0x5d };
        ctx.emitU8(map[op] ?? 0x59);
    });

    return reg;
}

/**
 * Generic 5-Node Blockly AST Transpiler
 * Walks Scratch VM target.blocks._blocks directly.
 */
export function transpileScratchBlocks(blocks, registry = createDefaultUapsRegistry()) {
    const warnings = [];
    const vars = new Map();
    const broadcasts = new Map();

    const allocVariable = (name) => {
        const key = String(name || 'var0');
        if (vars.has(key)) return vars.get(key);
        const idx = vars.size < MAX_GLOBALS ? vars.size : 0;
        vars.set(key, idx);
        return idx;
    };

    const allocBroadcast = (name) => {
        const key = String(name || 'msg0');
        if (broadcasts.has(key)) return broadcasts.get(key);
        const idx = broadcasts.size & 31;
        broadcasts.set(key, idx);
        return idx;
    };

    const topHats = Object.values(blocks).filter((b) => (!b.parent || b.topLevel) && registry.hats.has(b.opcode));
    const tasks = [];

    for (const hat of topHats.slice(0, MAX_TASKS)) {
        const code = [];
        const visited = new Set();

        const ctx = {
            blocks,
            emitU8: (v) => code.push(v & 0xff),
            emitPushInt: (n) => {
                const v = n | 0;
                if (v === 0) code.push(0x10);
                else if (v === 1) code.push(0x11);
                else if (v >= -128 && v <= 127) code.push(0x12, v & 0xff);
                else if (v >= -32768 && v <= 32767) code.push(0x13, v & 0xff, (v >> 8) & 0xff);
                else code.push(0x14, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
            },
            emitJumpPlaceholder: (op) => {
                code.push(op & 0xff);
                const pos = code.length;
                code.push(0, 0);
                return pos;
            },
            patchJump: (pos, target) => {
                const dest = target ?? code.length;
                const rel = dest - (pos + 2);
                code[pos] = rel & 0xff;
                code[pos + 1] = (rel >> 8) & 0xff;
            },
            emitJumpBack: (op, target) => {
                const rel = target - (code.length + 3);
                code.push(op & 0xff, rel & 0xff, (rel >> 8) & 0xff);
            },
            currentOffset: () => code.length,
            getField: (b, k, fb) => (b.fields?.[k]?.value !== undefined ? String(b.fields[k].value) : fb),
            allocVariable,
            allocBroadcast,
            compileInputValue: (b, name, defVal = 0) => {
                const ref = b.inputs?.[name];
                const id = ref?.block ?? ref?.shadow ?? null;
                compileReporter(id, defVal);
            },
            compileInputBoolean: (b, name) => {
                const ref = b.inputs?.[name];
                const id = ref?.block ?? ref?.shadow ?? null;
                compileReporter(id, 0);
            },
            compileSubstack: (b, name) => {
                const ref = b.inputs?.[name];
                compileChain(ref?.block ?? null);
            },
        };

        const compileReporter = (id, defVal) => {
            if (!id || !blocks[id] || visited.has(id)) {
                ctx.emitPushInt(defVal);
                return;
            }
            visited.add(id);
            const b = blocks[id];
            const fn = registry.reporters.get(b.opcode);
            if (fn) fn(b, ctx);
            else {
                warnings.push(\`Unknown reporter: \${b.opcode}\`);
                ctx.emitPushInt(defVal);
            }
            visited.delete(id);
        };

        const compileChain = (startId) => {
            let cur = startId;
            let guard = 0;
            while (cur && blocks[cur] && !visited.has(cur) && guard++ < 512) {
                visited.add(cur);
                const b = blocks[cur];
                const fn = registry.statements.get(b.opcode);
                if (fn) fn(b, ctx);
                else {
                    warnings.push(\`Unknown statement: \${b.opcode}\`);
                    ctx.emitU8(0x00);
                }
                visited.delete(cur);
                cur = b.next;
            }
        };

        const trig = registry.hats.get(hat.opcode)(hat, ctx);
        compileChain(hat.next);
        if (code.length === 0 || (code[code.length - 1] !== 0x01 && code[code.length - 1] !== 0x26)) {
            code.push(0x01);
        }
        tasks.push({ triggerType: trig.type, triggerParam: trig.param, code });
    }

    if (tasks.length === 0) {
        throw new Error('No hat blocks found in Scratch workspace.');
    }

    const rawSize = HEADER_SIZE + tasks.reduce((s, t) => s + t.code.length, 0);
    if (rawSize > USER_FLASH_BYTES) {
        throw new Error(\`Bytecode exceeds 4096B limit (\${rawSize}B)\`);
    }
    const paddedSize = Math.ceil(rawSize / PAGE_SIZE) * PAGE_SIZE;
    const bin = new Uint8Array(paddedSize);
    bin.fill(0xff);
    bin.set(MAGIC, 0);
    bin[4] = ISA_VERSION;
    bin[5] = 0x01;
    bin[6] = rawSize & 0xff;
    bin[7] = (rawSize >> 8) & 0xff;
    bin[10] = tasks.length;
    bin[11] = vars.size;

    let cursor = HEADER_SIZE;
    for (let i = 0; i < MAX_TASKS; i++) {
        const base = 12 + i * 4;
        if (i < tasks.length) {
            bin[base] = tasks[i].triggerType;
            bin[base + 1] = tasks[i].triggerParam;
            bin[base + 2] = cursor & 0xff;
            bin[base + 3] = (cursor >> 8) & 0xff;
            bin.set(tasks[i].code, cursor);
            cursor += tasks[i].code.length;
        } else {
            bin[base] = bin[base + 1] = bin[base + 2] = bin[base + 3] = 0;
        }
    }
    bin[28] = bin[29] = bin[30] = bin[31] = 0;
    const crc = crc16Ccitt(bin, 10, rawSize);
    bin[8] = crc & 0xff;
    bin[9] = (crc >> 8) & 0xff;

    return { binary: bin, rawSize, paddedSize, taskCount: tasks.length, warnings };
}

export const entry = {
    name: 'UIAPduino (CH32V003)',
    extensionId: EXTENSION_ID,
    extensionURL,
    collaborator: 'UIAPduinoScratch',
    iconURL: ICON_DATA_URI,
    insetIconURL: ICON_DATA_URI,
    description: 'Generic Blockly AST -> CH32V003 Bytecode VM (UAPS-ISA v1.0)',
    tags: ['hardware', 'microcontroller'],
    featured: true,
    disabled: false,
    bluetoothRequired: false,
    internetConnectionRequired: false,
    helpLink: 'https://github.com/thomasleftwite/UIAPduinoScratch',
};

export class UIAPduinoScratchExtension {
    static get EXTENSION_ID() {
        return EXTENSION_ID;
    }

    static get EXTENSION_NAME() {
        return 'UIAPduino (CH32V003)';
    }

    static get extensionURL() {
        return extensionURL;
    }

    static set extensionURL(url) {
        extensionURL = url;
    }

    constructor(runtime) {
        this.runtime = runtime;
        this.registry = createDefaultUapsRegistry();
        this.lastStatus = 'Ready';
    }

    getInfo() {
        return {
            id: EXTENSION_ID,
            name: 'UIAPduino (CH32V003)',
            extensionURL: UIAPduinoScratchExtension.extensionURL,
            blockIconURI: ICON_DATA_URI,
            showStatusButton: false,
            color1: '#0F766E',
            color2: '#115E59',
            blocks: [
                {
                    opcode: 'flashWorkspaceSerial',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ワークスペースを UIAPduino へ書込 (WebSerial)',
                },
                {
                    opcode: 'flashWorkspaceUsb',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ワークスペースを UIAPduino へ書込 (WebUSB)',
                },
                {
                    opcode: 'whenBoot',
                    blockType: Scratch.BlockType.HAT,
                    text: 'UIAPduino が起動・リセットされたとき',
                },
                {
                    opcode: 'whenPinRising',
                    blockType: Scratch.BlockType.HAT,
                    text: 'ピン [PIN] が HIGH になったとき',
                    arguments: { PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 } },
                },
                {
                    opcode: 'whenPinFalling',
                    blockType: Scratch.BlockType.HAT,
                    text: 'ピン [PIN] が LOW になったとき',
                    arguments: { PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 } },
                },
                {
                    opcode: 'whenTimerMs',
                    blockType: Scratch.BlockType.HAT,
                    text: '[MS] ミリ秒ごとに実行',
                    arguments: { MS: { type: Scratch.ArgumentType.NUMBER, defaultValue: 100 } },
                },
                {
                    opcode: 'waitMs',
                    blockType: Scratch.BlockType.COMMAND,
                    text: '[MS] ミリ秒待つ',
                    arguments: { MS: { type: Scratch.ArgumentType.NUMBER, defaultValue: 200 } },
                },
                {
                    opcode: 'pinMode',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ピン [PIN] のモードを [MODE] にする',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 2 },
                        MODE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 },
                    },
                },
                {
                    opcode: 'digitalWrite',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ピン [PIN] を [VALUE] に出力する',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 2 },
                        VALUE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 },
                    },
                },
                {
                    opcode: 'digitalToggle',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ピン [PIN] の出力を反転する',
                    arguments: { PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 2 } },
                },
                {
                    opcode: 'pwmWrite',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ピン [PIN] に PWM [DUTY] を出力する',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        DUTY: { type: Scratch.ArgumentType.NUMBER, defaultValue: 128 },
                    },
                },
                {
                    opcode: 'tone',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ピン [PIN] で [FREQ] Hz を [DURATION] ms 鳴らす',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        FREQ: { type: Scratch.ArgumentType.NUMBER, defaultValue: 440 },
                        DURATION: { type: Scratch.ArgumentType.NUMBER, defaultValue: 200 },
                    },
                },
                {
                    opcode: 'neoSetRgb',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'NeoPixel [INDEX] 番の色を R:[R] G:[G] B:[B] に設定',
                    arguments: {
                        INDEX: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        R: { type: Scratch.ArgumentType.NUMBER, defaultValue: 255 },
                        G: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        B: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                    },
                },
                {
                    opcode: 'neoShow',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'NeoPixel をピン [PIN] に [COUNT] 個点灯する',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 10 },
                        COUNT: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 },
                    },
                },
                {
                    opcode: 'neoClear',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'NeoPixel をすべて消灯する',
                },
                {
                    opcode: 'i2cInit',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'I2C を [KHZ] kHz で初期化する',
                    arguments: { KHZ: { type: Scratch.ArgumentType.NUMBER, defaultValue: 400 } },
                },
                {
                    opcode: 'i2cWriteReg',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'I2C [ADDR] のレジスタ [REG] に [VALUE] を書く',
                    arguments: {
                        ADDR: { type: Scratch.ArgumentType.NUMBER, defaultValue: 60 },
                        REG: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        VALUE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                    },
                },
                {
                    opcode: 'uartPrint',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'シリアルへ整数 [VALUE] を送信する',
                    arguments: { VALUE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 } },
                },
                {
                    opcode: 'digitalRead',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'ピン [PIN] のデジタル入力',
                    arguments: { PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 } },
                },
                {
                    opcode: 'analogRead',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'ピン [PIN] のアナログ値 (0-1023)',
                    arguments: { PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 } },
                },
                {
                    opcode: 'map',
                    blockType: Scratch.BlockType.REPORTER,
                    text: '[VALUE] を [IN_MIN]..[IN_MAX] から [OUT_MIN]..[OUT_MAX] へ変換',
                    arguments: {
                        VALUE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 512 },
                        IN_MIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        IN_MAX: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1023 },
                        OUT_MIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        OUT_MAX: { type: Scratch.ArgumentType.NUMBER, defaultValue: 255 },
                    },
                },
                {
                    opcode: 'constrain',
                    blockType: Scratch.BlockType.REPORTER,
                    text: '[VALUE] を [MIN] 〜 [MAX] の範囲に制限',
                    arguments: {
                        VALUE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 128 },
                        MIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                        MAX: { type: Scratch.ArgumentType.NUMBER, defaultValue: 255 },
                    },
                },
                {
                    opcode: 'i2cReadReg',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'I2C [ADDR] のレジスタ [REG] の値',
                    arguments: {
                        ADDR: { type: Scratch.ArgumentType.NUMBER, defaultValue: 72 },
                        REG: { type: Scratch.ArgumentType.NUMBER, defaultValue: 0 },
                    },
                },
                {
                    opcode: 'millis',
                    blockType: Scratch.BlockType.REPORTER,
                    text: '起動経過時間 (ms)',
                },
                {
                    opcode: 'bitOp',
                    blockType: Scratch.BlockType.REPORTER,
                    text: '[A] [OP] [B] (ビット演算)',
                    arguments: {
                        A: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 },
                        OP: { type: Scratch.ArgumentType.STRING, defaultValue: 'SHL' },
                        B: { type: Scratch.ArgumentType.NUMBER, defaultValue: 2 },
                    },
                },
            ],
        };
    }

    compileWorkspace() {
        const merged = {};
        const targets = this.runtime?.targets || [];
        for (const t of targets) {
            if (t?.blocks?._blocks) Object.assign(merged, t.blocks._blocks);
        }
        return transpileScratchBlocks(merged, this.registry);
    }

    async flashWorkspaceSerial() {
        const result = this.compileWorkspace();
        if (!('serial' in navigator)) {
            this.lastStatus = 'WebSerial unsupported in this browser';
            return;
        }
        const port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
        const writer = port.writable.getWriter();
        try {
            const ping = new Uint8Array([0xaa, 0x55, 0x01, 0x00, 0x00, 0x00, 0x00]);
            const pCrc = crc16Ccitt(ping, 2, 5);
            ping[5] = pCrc & 0xff; ping[6] = (pCrc >> 8) & 0xff;
            await writer.write(ping);
            await new Promise((r) => setTimeout(r, 15));

            const pages = result.binary.length / PAGE_SIZE;
            for (let p = 0; p < pages; p++) {
                const chunk = result.binary.subarray(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
                const frame = new Uint8Array(71);
                frame[0] = 0xaa; frame[1] = 0x55; frame[2] = 0x03; frame[3] = p; frame[4] = 64;
                frame.set(chunk, 5);
                const crc = crc16Ccitt(frame, 2, 69);
                frame[69] = crc & 0xff; frame[70] = (crc >> 8) & 0xff;
                await writer.write(frame);
                await new Promise((r) => setTimeout(r, 15));
            }
            const commit = new Uint8Array(7);
            commit[0] = 0xaa; commit[1] = 0x55; commit[2] = 0x04; commit[3] = 0; commit[4] = 0;
            const cCrc = crc16Ccitt(commit, 2, 5);
            commit[5] = cCrc & 0xff; commit[6] = (cCrc >> 8) & 0xff;
            await writer.write(commit);
            this.lastStatus = \`Flashed \${result.rawSize}B (\${pages} pages)\`;
        } finally {
            writer.releaseLock();
            await port.close();
        }
    }

    async flashWorkspaceUsb() {
        const result = this.compileWorkspace();
        if (!('usb' in navigator)) {
            this.lastStatus = 'WebUSB unsupported in this browser';
            return;
        }
        const dev = await navigator.usb.requestDevice({
            filters: [{ vendorId: 0x1209, productId: 0xb803 }, { vendorId: 0x1209 }],
        });
        await dev.open();
        if (dev.configuration === null) await dev.selectConfiguration(1);
        await dev.claimInterface(0);
        try {
            const pages = result.binary.length / PAGE_SIZE;
            for (let p = 0; p < pages; p++) {
                const addr = USER_FLASH_BASE + p * PAGE_SIZE;
                const chunk = result.binary.subarray(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
                const pkt = new Uint8Array(72);
                pkt[0] = 0xaa; pkt[1] = 0x55;
                pkt[2] = addr & 0xff; pkt[3] = (addr >> 8) & 0xff;
                pkt[4] = (addr >> 16) & 0xff; pkt[5] = (addr >> 24) & 0xff;
                pkt.set(chunk, 6);
                const crc = crc16Ccitt(pkt, 2, 70);
                pkt[70] = crc & 0xff; pkt[71] = (crc >> 8) & 0xff;
                await dev.controlTransferOut({
                    requestType: 'class', recipient: 'interface',
                    request: 0x09, value: 0x03aa, index: 0,
                }, pkt);
                await new Promise((r) => setTimeout(r, 12));
            }
            await dev.controlTransferOut({
                requestType: 'class', recipient: 'interface',
                request: 0x09, value: 0x03aa, index: 0,
            }, new Uint8Array([0xaa, 0x5a, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
            this.lastStatus = \`USB Flashed \${result.rawSize}B (\${pages} pages)\`;
        } finally {
            await dev.close();
        }
    }

    // Fallback runtime stubs when previewed inside browser Scratch stage
    whenBoot() { return false; }
    whenPinRising() { return false; }
    whenPinFalling() { return false; }
    whenTimerMs() { return false; }
    waitMs() {}
    pinMode() {}
    digitalWrite() {}
    digitalToggle() {}
    pwmWrite() {}
    tone() {}
    neoSetRgb() {}
    neoShow() {}
    neoClear() {}
    i2cInit() {}
    i2cWriteReg() {}
    uartPrint() {}
    digitalRead() { return 0; }
    analogRead() { return 0; }
    map(args) {
        const v = Number(args.VALUE), i0 = Number(args.IN_MIN), i1 = Number(args.IN_MAX);
        const o0 = Number(args.OUT_MIN), o1 = Number(args.OUT_MAX);
        return i1 === i0 ? o0 : Math.trunc(o0 + ((v - i0) * (o1 - o0)) / (i1 - i0));
    }
    constrain(args) {
        return Math.max(Number(args.MIN), Math.min(Number(args.MAX), Number(args.VALUE)));
    }
    i2cReadReg() { return 0; }
    millis() { return Math.trunc(performance.now()); }
    bitOp(args) {
        const a = Number(args.A) | 0;
        const b = Number(args.B) | 0;
        switch (String(args.OP || 'AND')) {
            case 'OR': return a | b;
            case 'XOR': return a ^ b;
            case 'SHL': return a << (b & 31);
            case 'SHR': return a >> (b & 31);
            default: return a & b;
        }
    }
}

if (typeof globalThis !== 'undefined' && typeof globalThis.Scratch?.extensions?.register === 'function') {
    globalThis.Scratch.extensions.register(new UIAPduinoScratchExtension(globalThis.Scratch.vm?.runtime));
}

export { UIAPduinoScratchExtension as blockClass };
export default UIAPduinoScratchExtension;
`;
}

import {PREBUILT_VM_BIN_BASE64, PREBUILT_VM_META} from '../firmware/prebuilt-vm';

export function generateXcratchExtensionMjs(): string {
  return `/**
 * UIAPduinoScratch - Xcratch / Scratch 3.0 Extensible Extension (.mjs)
 * Generic Blockly AST (blocks._blocks) -> UAPS-ISA v1.0 Bytecode Transpiler
 * + Prebuilt CH32V003 VM Firmware (0x08000800, ${PREBUILT_VM_META.sizeBytes}B)
 * + Dual Transport Flasher (WebSerial UAPS-PROTO v1.0 / WebHID RV003USB)
 */

const MAGIC = [0x55, 0x41, 0x50, 0x53]; // "UAPS"
const ISA_VERSION = 0x01;
const HEADER_SIZE = 32;
const PAGE_SIZE = 64;
const VM_FLASH_BASE = 0x08000800;
const USER_FLASH_BYTES = 4096;
const MAX_TASKS = 4;
const MAX_GLOBALS = 32;
const PREBUILT_VM_BIN_BASE64 = '${PREBUILT_VM_BIN_BASE64}';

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
        CONDITIONAL: 'conditional',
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

function decodePrebuiltVmBinary() {
    const raw = atob(PREBUILT_VM_BIN_BASE64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

function buildIntelHex(bin, baseAddr = VM_FLASH_BASE) {
    const lines = [];
    let currentHigh = -1;
    for (let offset = 0; offset < bin.length; offset += 16) {
        const addr = baseAddr + offset;
        const high = (addr >>> 16) & 0xffff;
        if (high !== currentHigh) {
            currentHigh = high;
            const hi = (high >> 8) & 0xff;
            const lo = high & 0xff;
            const csum = (0 - (6 + hi + lo)) & 0xff;
            lines.push(':02000004' + high.toString(16).toUpperCase().padStart(4, '0') + csum.toString(16).toUpperCase().padStart(2, '0'));
        }
        const chunkLen = Math.min(16, bin.length - offset);
        const loAddr = addr & 0xffff;
        let sum = chunkLen + ((loAddr >> 8) & 0xff) + (loAddr & 0xff);
        let hex = '';
        for (let i = 0; i < chunkLen; i++) {
            const b = bin[offset + i];
            sum += b;
            hex += b.toString(16).toUpperCase().padStart(2, '0');
        }
        const csum = (0 - sum) & 0xff;
        lines.push(':' + chunkLen.toString(16).toUpperCase().padStart(2, '0') + loAddr.toString(16).toUpperCase().padStart(4, '0') + '00' + hex + csum.toString(16).toUpperCase().padStart(2, '0'));
    }
    lines.push(':00000001FF');
    return lines.join('\\n') + '\\n';
}

function triggerDownload(filename, data, mime) {
    if (typeof document === 'undefined') return;
    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function showUiToast(message, isError = false) {
    if (typeof document === 'undefined' || !document.body) return;
    let el = document.getElementById('uiapduino-flash-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'uiapduino-flash-toast';
        el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;max-width:360px;padding:10px 14px;border-radius:8px;font:600 12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,0.2);transition:opacity 0.2s;';
        document.body.appendChild(el);
    }
    el.style.background = isError ? '#b91c1c' : '#0f766e';
    el.style.opacity = '1';
    el.textContent = message;
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => { el.style.opacity = '0'; }, 5000);
}

/*
 * minichlink USB routines, https://github.com/YuukiUmeta-UIAP/ch32fun/tree/2982dfd
 * MIT License
 * Copyright (c) 2023-2024 CNLohr, et. al.
 * Copyright (c) 2021 Nanjing Qinheng Microelectronics Co., Ltd.
 * Copyright (c) 2023-2024 E. Brombaugh
 * Copyright (c) 2023-2024 A. Mandera
 * Copyright (c) 2005-2020 Rich Felker, et al.
 * Copyright (c) 2013,2014 Michal Ludvig
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const B003_HALT_WAIT_BLOB = [0x81, 0x46, 0x94, 0xc1, 0xfd, 0x56, 0x14, 0xc1, 0x82, 0x80];
const B003_WORD_WRITE_BLOB = [
    0x23, 0xa0, 0x05, 0x00, 0x13, 0x07, 0x45, 0x03, 0x0c, 0x43, 0x50, 0x43,
    0x2e, 0x96, 0x21, 0x07, 0x14, 0x43, 0x94, 0xc1, 0x91, 0x05, 0x11, 0x07,
    0xe3, 0xcc, 0xc5, 0xfe, 0x93, 0x06, 0xf0, 0xff, 0x14, 0xc1, 0x82, 0x80,
];
const B003_WRITE64_FLASH_BLOB = [
    0x13, 0x07, 0x45, 0x03, 0x0c, 0x43, 0x13, 0x86, 0x05, 0x04, 0x5c, 0x43,
    0x8c, 0xc7, 0x14, 0x47, 0x94, 0xc1, 0xb7, 0x06, 0x05, 0x00, 0xd4, 0xc3,
    0x94, 0x41, 0x91, 0x05, 0x11, 0x07, 0xe3, 0xc8, 0xc5, 0xfe, 0xc1, 0x66,
    0x93, 0x86, 0x06, 0x04, 0xd4, 0xc3, 0xfd, 0x56, 0x14, 0xc1, 0x82, 0x80,
];
function putU32Le(buf, off, val) {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
    buf[off + 2] = (val >>> 16) & 0xff;
    buf[off + 3] = (val >>> 24) & 0xff;
}

// R09. UIAPduino minichlink 2982dfd, pgm-b003fun.c (MIT).
// Offsets include the feature report ID. Raw Flash writes are for firmware installation.
const READ_WORDS = [
    0x23,0xa0,0x05,0x00,0x13,0x07,0x45,0x03,0x0c,0x43,0x50,0x43,
    0x2e,0x96,0x21,0x07,0x94,0x41,0x14,0xc3,0x91,0x05,0x11,0x07,
    0xe3,0xcc,0xc5,0xfe,0x93,0x06,0xf0,0xff,0x14,0xc1,0x82,0x80
];
const BOOT_APP = [
    0x37,0x07,0x67,0x45,0xb7,0x27,0x02,0x40,0x13,0x07,0x37,0x12,
    0x98,0xd7,0x37,0x97,0xef,0xcd,0x13,0x07,0xb7,0x9a,0x98,0xd7,
    0x23,0xa6,0x07,0x00,0x13,0x07,0x00,0x08,0x98,0xcb,0xb7,0xf7,
    0x00,0xe0,0x37,0x07,0x00,0x80,0x23,0xa8,0xe7,0xd0,0x82,0x80
];

function bounded(promise, label, ms = 2000) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' タイムアウト')), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function command(code, addr, size) {
    const bytes = new Uint8Array(128);
    bytes.set(code, 4);
    if (addr !== undefined) {
        putU32Le(bytes, 52, addr);
        putU32Le(bytes, 56, size);
    }
    putU32Le(bytes, 124, 0x1234abcd);
    return bytes;
}

async function exchange(device, bytes, delay = 0) {
    await bounded(device.sendFeatureReport(0xaa, bytes.subarray(1)), 'HID送信');
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
        const view = await bounded(device.receiveFeatureReport(0xaa), 'HID受信');
        // Some backends include the ID, others strip it. The bootloader
        // writes 0xffffffff into word zero, including the ID position.
        const start = view.byteLength === 128 ? 1 : 0;
        if (view.byteLength - start !== 127) throw new Error('HID応答長が不正です');
        const reply = new Uint8Array(view.buffer, view.byteOffset + start, 127);
        if (reply[0] === 255 && reply[1] === 255 && reply[2] === 255 &&
            bytes.subarray(4, 60).every((v, i) => reply[i + 3] === v)) {
            return reply.slice(59, 123);
        }
        await new Promise(resolve => setTimeout(resolve, 4));
    }
    throw new Error('HID応答不一致。フラッシュモードを確認してください');
}

const BUZZER_FEATURE = 1;
const BUZZER_REQUIRED = 2;
const SERVO_FEATURE = 2;
const SERVO_REQUIRED = 4;
const SERVO_US_FEATURE = 4;
const SERVO_US_REQUIRED = 8;
const SONAR_REQUIRED = 16;
const KEYBOARD_REQUIRED = 32;
const KEYBOARD_BLOCKS_REQUIRED = 64;
const MOUSE_REQUIRED = 128;
const SPI_REQUIRED = 256; // Compiler-only flag, encoded with an image marker.
const SPI_IMAGE_FLAG = 16;
const SPI_IMAGE_OFFSET = 28;
const SPI_IMAGE_MARKER = 1;
const SPI_FEATURE = 2;
const SPI_MODES = ['0', '1', '2', '3'];
const MOUSE_ACTIONS_FEATURE = 128;
const MOUSE_BUTTONS = {Left: 1, Center: 4, Right: 2};
const MODIFIERS = Object.freeze({CTRL: 1, Shift: 2, Alt: 4, Windows: 8});
const SPECIAL_KEYS = Object.freeze({
    '右矢印': 0x4f, '左矢印': 0x50, '下矢印': 0x51, '上矢印': 0x52,
    Enter: 0x28, Tab: 0x2b, BS: 0x2a, Del: 0x4c, ESC: 0x29,
    Home: 0x4a, End: 0x4d, Ins: 0x49, CapsLock: 0x39, NumLock: 0x53,
    PageUp: 0x4b, PageDown: 0x4e, PrintScreen: 0x46,
    ...Object.fromEntries(Array.from({length:12}, (_, i) => ['F' + (i + 1), 0x3a + i])),
});

// Physical key usages for a US keyboard layout, plus Left Shift where needed.
const TEXT_KEYS = new Map([[32, [0, 0x2c]], [10, [0, 0x28]], [9, [0, 0x2b]]]);
for (let i = 0; i < 26; i++) {
    TEXT_KEYS.set(97 + i, [0, 4 + i]);
    TEXT_KEYS.set(65 + i, [2, 4 + i]);
}
for (let i = 0; i < 10; i++) {
    TEXT_KEYS.set(i === 9 ? 48 : 49 + i, [0, 0x1e + i]);
    TEXT_KEYS.set([33,64,35,36,37,94,38,42,40,41][i], [2, 0x1e + i]);
}
[
    [45,95,0x2d], [61,43,0x2e], [91,123,0x2f], [93,125,0x30], [92,124,0x31],
    [59,58,0x33], [39,34,0x34], [96,126,0x35], [44,60,0x36], [46,62,0x37], [47,63,0x38]
].forEach(([plain,shifted,usage]) => {
    TEXT_KEYS.set(plain, [0,usage]);
    TEXT_KEYS.set(shifted, [2,usage]);
});

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BUZZER_NOTES = ['_*', ...Array.from({length:61}, (_, index) =>
    NOTE_NAMES[index % 12] + (2 + Math.floor(index / 12)))];

function requiredImageFeatures(binary) {
    return binary[SPI_IMAGE_OFFSET] === SPI_IMAGE_MARKER && (binary[5] & SPI_IMAGE_FLAG)
        ? (binary[5] & ~SPI_IMAGE_FLAG) | SPI_REQUIRED
        : binary[5];
}

function userCapacity(layout, release, required) {
    if ((required & SPI_REQUIRED) && release !== 18)
        throw new Error('SPIにはHID開発版R18が必要です');
    if ((required & MOUSE_REQUIRED) && release < 17)
        throw new Error('MouseにはHID開発版R17以降が必要です');
    if ((required & (KEYBOARD_REQUIRED | KEYBOARD_BLOCKS_REQUIRED | MOUSE_REQUIRED)) && release < 16)
        throw new Error('Keyboard試験にはHID開発版R16が必要です');
    if (release >= 16 && (required & (SERVO_REQUIRED | SERVO_US_REQUIRED | SONAR_REQUIRED)))
        throw new Error('ServoとHC-SR04のプログラムには電子工作版R15を使ってください');
    if ((required & SONAR_REQUIRED) && release < 15) throw new Error('HC-SR04にはR15以降が必要です');
    if ((required & (SERVO_REQUIRED | SERVO_US_REQUIRED)) && release < 14) throw new Error('ServoにはR14以降が必要です');
    if ((required & BUZZER_REQUIRED) && release < 13) throw new Error('Buzzer PlayにはR13以降が必要です');
    if (release === 11) {
        if (layout.some(Boolean)) throw new Error('R11の配置情報が不正です');
        return USER_FLASH_BYTES;
    }
    const expectedFeatures = release === 18 ? 113 | MOUSE_ACTIONS_FEATURE | SPI_FEATURE
        : release === 17 ? 113 | MOUSE_ACTIONS_FEATURE : release === 16 ? 17 : release >= 15 ? 15
        : release >= 14 ? BUZZER_FEATURE | SERVO_FEATURE
        : release >= 13 ? BUZZER_FEATURE : 0;
    const knownFeatureSet = layout[11] === expectedFeatures ||
        (release === 16 && layout[11] === 49) ||
        (release === 17 && layout[11] === 113) ||
        (release === 14 && layout[11] === (expectedFeatures | SERVO_US_FEATURE));
    const view = new DataView(layout.buffer, layout.byteOffset, layout.byteLength);
    const base = view.getUint32(4, true);
    const bytes = view.getUint16(8, true);
    if (layout[0] !== 1 || layout[1] !== release || layout[2] !== ISA_VERSION ||
        layout[3] !== PAGE_SIZE || base < 0x08003000 || base > 0x08003400 ||
        (release === 18 && bytes !== USER_FLASH_BYTES) ||
        base % PAGE_SIZE || base + bytes !== 0x08004000 || layout[10] * PAGE_SIZE !== bytes ||
        !knownFeatureSet || layout.subarray(12).some(Boolean)) throw new Error('Firmwareの配置情報が不正です');
    if ((required & SERVO_US_REQUIRED) && !(layout[11] & SERVO_US_FEATURE))
        throw new Error('パルス幅指定に対応するR14へ更新してください');
    if ((required & KEYBOARD_BLOCKS_REQUIRED) && !(layout[11] & 32))
        throw new Error('Keyboardブロックに対応する更新版R16を導入してください');
    if ((required & MOUSE_REQUIRED) && !(layout[11] & MOUSE_ACTIONS_FEATURE))
        throw new Error('Mouseブロックに対応する更新版R17を導入してください');
    return bytes;
}

// Application HID addresses only the pages exposed by the connected firmware.
async function flashRunningHid(binary, status) {
    if (!navigator.hid) throw new Error('WebHID非対応');
    const filter = { vendorId: 0x1209, productId: 0xd004, usagePage: 0xff00 };
    const devices = await navigator.hid.requestDevice({filters:[filter]});
    const dev = devices[0];
    const hidRelease = /^UIAPduino UAPS HID R(16|17|18)$/.exec(dev?.productName || '')?.[1];
    const release = hidRelease ? Number(hidRelease)
        : Number(/^UIAPduino UAPS R(11|12|13|14|15)$/.exec(dev?.productName || '')?.[1] || 0);
    const protocol = release >= 12 ? 12 : release;
    if (devices.length !== 1 || dev.opened || dev.vendorId !== filter.vendorId ||
        dev.productId !== filter.productId || !protocol ||
        (release >= 16 && !dev.collections?.some(collection => collection.usagePage === 0xff00)))
        throw new Error('通常モードの UIAPduino UAPS の書込用機器を選択してください');
    let seq = crypto.getRandomValues(new Uint8Array(1))[0];
    async function request(op, page = 0, payload) {
        const frame = new Uint8Array(72);
        frame.set([85,protocol,op,++seq & 255,page]);
        if (payload) frame.set(payload,6);
        new DataView(frame.buffer).setUint16(70,crc16Ccitt(frame,0,70),true);
        const phase = ['','接続確認','VM停止','書き込み','読み戻し照合','VM起動'][op] +
            (op === 3 || op === 4 ? ' ページ ' + (page + 1) : '');
        try {
            await bounded(dev.sendFeatureReport(0,frame),'WebHID送信');
        } catch (error) {
            throw new Error('[' + phase + '・送信] ' + error.message, {cause: error});
        }
        let receiveFailures = 0;
        for (let n=0;n<30;n++) {
            let view;
            try {
                view = await bounded(dev.receiveFeatureReport(0),'WebHID受信');
                receiveFailures = 0;
            } catch (error) {
                // Retry only the GET. The device may already have executed the SET.
                if (++receiveFailures >= 3 || !/Failed to receive (?:the )?feature report/i.test(error.message))
                    throw new Error('[' + phase + '・受信] ' + error.message, {cause: error});
                await new Promise(resolve=>setTimeout(resolve,20));
                continue;
            }
            const data = new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
            const r = data.length===73 && data[0]===0 ? data.subarray(1) : data;
            if (r.length!==72) throw new Error('WebHID応答長不正');
            if (r[0]===85 && r[1]===protocol && r[2]===(op|128) && r[3]===frame[3] && r[4]===page) {
                if (crc16Ccitt(r,0,70)!==(r[70]|r[71]<<8)) throw new Error('WebHID応答CRC不一致');
                if (r[5]) {
                    const flashErrors = ['','範囲外','ロック解除','照合','消去','バッファ準備・転送','プログラム'];
                    const detail = r[5] === 5 && flashErrors[r[6]] ? ' (' + flashErrors[r[6]] + ')' :
                        r[5] === 7 ? ' (更新状態を保存できませんでした)' : '';
                    throw new Error('[' + phase + '] R' + protocol + 'エラー ' + r[5] + detail);
                }
                return r.slice(6,70);
            }
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        throw new Error('[' + phase + '・受信] WebHID応答なし。再接続して再転送してください');
    }
    const count = binary.length/PAGE_SIZE;
    if (!Number.isInteger(count) || count<1 || count>64) throw new Error('転送サイズ不正');
    await bounded(dev.open(),'WebHID接続');
    try {
        const layout = await request(1, protocol === 12 ? 1 : 0);
        const capacity = userCapacity(layout, release, requiredImageFeatures(binary));
        if (binary.length > capacity) {
            throw new Error('容量超過。必要 ' + binary.length + ' B、使用可能 ' + capacity +
                ' B、超過 ' + (binary.length - capacity) + ' B');
        }
        status('VM一時停止・書込中');
        const profile = release === 18 ? Uint8Array.of(binary[5], binary[SPI_IMAGE_OFFSET])
            : release >= 16 ? binary.subarray(5,6) : undefined;
        await request(2,count,profile);
        for (let p=count-1;p>=0;p--) await request(3,p,binary.subarray(p*64,p*64+64));
        status('全ページ照合中');
        for (let p=0;p<count;p++) {
            const data = await request(4,p);
            if (data.some((v,i)=>v!==binary[p*64+i])) throw new Error('照合不一致 ページ '+p+'。再転送してください');
        }
        try {
            await request(5);
        } catch (error) {
            throw new Error('起動応答を確認できませんでした。' + error.message, {cause:error});
        }
        return '通常WebHID '+binary.length+' B 照合一致・VM開始応答あり';
    } finally {
        await bounded(dev.close(),'切断').catch(()=>{});
    }
}

const R11_SHA256 = '735b48c75c42553d86384f3f9387d5404a7a42b0954a35f8bbe559e1e1ab5f87';

const R12_SHA256 = '4178ab8fe80154bff056559442c21d899f483fadf754801ff0b03d226e08da9f';
const R13_SHA256 = '8c02ce404e55e1507b710c94e23b56974e370c5d108d43ced6935c8139387b9a';
const R14_SHA256 = '7eafef20dd73f2567bcf77f2937e437bc437f355310073a30daba586f0991482';
const R15_SHA256 = '1ffcba77f38b0dbb4023d44d08e8210974bdc0a788726b7b8f3def84bbc3c98b';
const R16_SHA256 = 'cdb8ca4740aefa776b7607798ffe3a54e2037947561936cae2d09b370c07b62c';
const R18_SHA256 = '4d50bc51d88dc1e8fbfc60c4a3a0d1626e7c6ceb03634612e26205e3daab4cf5';
const R17_SHA256 = '88726f84e515ef547445df653ff303b4ef69df3498ae13287365086489514cdd';
const firmwareImages = [
    {bytes: 12288, sha256: R18_SHA256},
    {bytes: 12288, sha256: R17_SHA256},
    {bytes: 12288, sha256: R16_SHA256},
    {bytes: 12288, sha256: R15_SHA256},
    {bytes: 12288, sha256: R14_SHA256},
    {bytes: 12288, sha256: R13_SHA256},
    {bytes: 12288, sha256: R11_SHA256},
    {bytes: 12288, sha256: R12_SHA256},
];

async function installFirmwareImage(status) {
    // The Flash button provides user activation for the WebHID chooser.
    return new Promise((resolve, reject) => {
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-label', 'ファームウェアをフラッシュ');
        const heading = document.createElement('h2');
        heading.textContent = 'ファームウェアをフラッシュ';
        const steps = document.createElement('ol');
        for (const instruction of [
            'UIAPduinoのUSBケーブルを抜きます。リセットボタンを押したままUSBを接続し、ボタンを離します。',
            'ファームウェアファイル UIAPduinoXcratch_R11.bin、R12、R13、R14、R15、HID開発版R16、R17、またはR18のファイルを選択します。',
            '「フラッシュ」を押し、機器一覧から「32V003」を選んで接続します。',
            '照合と起動の結果が表示されるまで、USBケーブルを抜かないでください。',
        ]) {
            const item = document.createElement('li');
            item.textContent = instruction;
            steps.append(item);
        }
        const file = document.createElement('input');
        file.type = 'file';
        file.accept = '.bin';
        file.setAttribute('aria-label', 'ファームウェアファイル UIAPduinoXcratch_R11.bin');
        const start = document.createElement('button');
        start.textContent = 'フラッシュ';
        start.disabled = true;
        const close = document.createElement('button');
        close.textContent = '中止';
        const message = document.createElement('p');
        message.setAttribute('role', 'status');
        message.textContent = 'UIAPduinoXcratch_R11.bin、R12、R13、R14、R15、HID開発版R16、R17、またはR18のファイルを選択してください。';
        dialog.append(heading, steps, file, start, close, message);
        document.body.append(dialog);

        let image;
        let flashing = false;
        let finished = false;
        const closeDialog = () => {
            if (flashing) return;
            dialog.remove();
            if (!finished) reject(new Error('フラッシュを中止しました'));
        };
        close.onclick = closeDialog;
        dialog.oncancel = event => {
            event.preventDefault();
            closeDialog();
        };
        file.onchange = async () => {
            start.disabled = true;
            image = undefined;
            const chosen = file.files[0];
            if (!chosen) {
                message.textContent = 'UIAPduinoXcratch_R11.bin、R12、R13、R14、R15、HID開発版R16、R17、またはR18のファイルを選択してください。';
                return;
            }
            message.textContent = 'ファイルを確認中…';
            try {
                if (!firmwareImages.some(entry => entry.bytes === chosen.size)) throw new Error('対応する12 KBのFirmwareを選択してください。');
                const buffer = await chosen.arrayBuffer();
                const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
                const hash = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
                const approved = firmwareImages.find(entry => entry.bytes === chosen.size && entry.sha256 === hash);
                if (!approved) throw new Error('SHA-256不一致。対応するFirmwareを選択してください。');
                if (finished || chosen !== file.files[0]) return;
                image = {binary: new Uint8Array(buffer), bytes: approved.bytes};
                message.textContent = 'ファイル確認済み。「フラッシュ」を押してください。';
                start.disabled = false;
            } catch (error) {
                if (!finished && chosen === file.files[0]) message.textContent = error.message;
            }
        };
        start.onclick = async () => {
            if (start.disabled || !image) return;
            flashing = true;
            start.disabled = file.disabled = close.disabled = true;
            message.textContent = '機器一覧から「32V003」を選んでください。';
            try {
                const result = await flashBootHid(image.binary, progress => {
                    message.textContent = progress;
                    status(progress);
                }, image.bytes);
                message.textContent = result;
                resolve(result);
            } catch (error) {
                message.textContent = 'フラッシュ中止 ' + error.message;
                reject(error);
            } finally {
                flashing = false;
                finished = true;
                close.textContent = '閉じる';
                close.disabled = false;
                close.focus();
            }
        };
        dialog.showModal();
        file.focus();
    });
}

async function flashBootHid(binary, status, expectedBytes) {
    const base = 0x08000000;
    if (binary.length !== expectedBytes || binary.length < 12288 ||
        binary.length > 13312 || binary.length % PAGE_SIZE)
        throw new Error('書込範囲が不正です');
    if (!navigator.hid) throw new Error('WebHID対応のChromeまたはEdgeを使用してください');
    const filter = { vendorId: 0x1209, productId: 0xb803 };
    const selected = await navigator.hid.requestDevice({filters: [filter]});
    if (selected.length !== 1) throw new Error('WebHIDの選択結果 ' + selected.length + ' 件。機器を取得できず、転送前に停止しました');
    const dev = selected[0];
    status('機器選択完了 1209:B803');
    if (dev.vendorId !== filter.vendorId || dev.productId !== filter.productId || dev.opened)
        throw new Error('対象機器を確認し、他の接続を閉じてください');
    await bounded(dev.open(), 'HID接続');
    let stage = 'ブートローダー待機要求（転送前）';
    try {
        const read = (addr, size) => exchange(dev, command(READ_WORDS, addr, size));
        const write = (addr, value, delay) => {
            const frame = command(B003_WORD_WRITE_BLOB, addr, 4);
            putU32Le(frame, 60, value);
            return exchange(dev, frame, delay);
        };
        const CTLR = 0x40022010;
        const control = async () => new DataView((await read(CTLR, 4)).buffer).getUint32(0, true);
        status('接続確認中');
        await exchange(dev, command(B003_HALT_WAIT_BLOB));
        stage = 'VM確認（転送前）';

        stage = 'Flashロック確認・解除（消去前）';
        if (await control() & 0x8080) {
            for (const reg of [0x40022004, 0x40022008, 0x40022024]) {
                await write(reg, 0x45670123);
                await write(reg, 0xcdef89ab);
            }
            if (await control() & 0x8080) throw new Error('Flashロック解除失敗');
        }
        // Write the page containing the header last.
        for (let off = binary.length - PAGE_SIZE; off >= 0; off -= PAGE_SIZE) {
            const addr = base + off;
            status('書込中 ' + ((binary.length - off) / PAGE_SIZE) + '/' + binary.length / PAGE_SIZE);
            if ((await read(addr, PAGE_SIZE)).every((v,i)=>v===binary[off+i])) continue;
            stage = '消去 0x' + addr.toString(16);
            await write(CTLR, 0x20000);
            await write(0x40022014, addr);
            await write(CTLR, 0x20040, 5);
            if (!(await read(addr, PAGE_SIZE)).every(v => v === 255))
                throw new Error('消去失敗 0x' + addr.toString(16));
            stage = '書込 0x' + addr.toString(16);
            await write(CTLR, 0x10000);
            await write(CTLR, 0x90000);
            const frame = command(B003_WRITE64_FLASH_BLOB, addr, 0x4002200c);
            frame.set(binary.subarray(off, off + PAGE_SIZE), 60);
            await exchange(dev, frame, 5);
        }
        status('全書込ページを照合中');
        for (let off = 0; off < binary.length; off += PAGE_SIZE) {
            stage = '照合 0x' + (base + off).toString(16);
            const page = await read(base + off, PAGE_SIZE);
            const diff = page.findIndex((v, i) => binary[off + i] !== v);
            if (diff >= 0) throw new Error('照合不一致 0x' + (base + off + diff).toString(16));
        }
        stage = '照合一致・起動要求';
        status('照合一致、起動要求中');
        await bounded(dev.sendFeatureReport(0xaa, command(BOOT_APP).subarray(1)), '起動要求');
        return 'WebHID ' + binary.length + ' B 照合一致・起動命令送信済み';
    } catch (err) {
        throw new Error('[' + stage + '] ' + (err?.message || String(err)));
    } finally {
        await bounded(dev.close(), 'HID切断').catch(() => {});
    }
}

async function flashUserSerial(binary, status) {
    if (binary[5] & (BUZZER_REQUIRED | SERVO_REQUIRED | SERVO_US_REQUIRED | SONAR_REQUIRED | KEYBOARD_REQUIRED | KEYBOARD_BLOCKS_REQUIRED | MOUSE_REQUIRED)) throw new Error('このブロック構成は通常WebHIDで書き込んでください');
    if (!navigator.serial) throw new Error('WebSerial非対応です');
    const port = await navigator.serial.requestPort();
    await port.open({baudRate: 115200});
    let writer, reader;
    try {
        writer = port.writable.getWriter();
        reader = port.readable.getReader();
        const queue = [];
        async function request(cmd, seq, payload = []) {
            const packet = new Uint8Array(7 + payload.length);
            packet.set([0xaa, 0x55, cmd, seq, payload.length, ...payload]);
            new DataView(packet.buffer).setUint16(packet.length - 2, crc16Ccitt(packet, 2, packet.length - 2), true);
            await bounded(writer.write(packet), 'UART送信');
            const deadline = Date.now() + 1500;
            while (Date.now() < deadline) {
                while (queue.length >= 8) {
                    if (queue[0] !== 0xaa || queue[1] !== 0x55) { queue.shift(); continue; }
                    const ack = queue.splice(0, 8);
                    if (crc16Ccitt(ack, 2, 6) !== (ack[6] | (ack[7] << 8))) throw new Error('UART応答CRC不一致');
                    if (ack[2] !== (cmd | 0x80) || ack[3] !== 0 ||
                        (cmd === 1 && ack[4] !== ISA_VERSION) || (cmd === 3 && ack[4] !== seq) ||
                        (cmd === 4 && ack[4] !== binary[10])) throw new Error('UART応答異常 cmd=' + cmd + ' status=' + ack[3]);
                    return;
                }
                const {value, done} = await bounded(reader.read(), 'UART応答', deadline - Date.now());
                if (done) throw new Error('UART切断');
                for (const v of value) queue.push(v);
            }
            throw new Error('UART応答タイムアウト');
        }
        await request(1, 0);
        for (let off = 0; off < binary.length; off += PAGE_SIZE) {
            status('UART送信中 ' + (1 + off / PAGE_SIZE) + '/' + binary.length / PAGE_SIZE);
            await request(3, off / PAGE_SIZE, binary.subarray(off, off + PAGE_SIZE));
        }
        await request(4, 0);
        return 'UART 全ページと実行要求のACK確認済み（読戻しなし）';
    } finally {
        if (reader) {
            await bounded(reader.cancel(), 'UART受信終了').catch(() => {});
            reader.releaseLock();
        }
        writer?.releaseLock();
        await bounded(port.close(), 'UART切断').catch(() => {});
    }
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
    const buttonAction = (b, ctx, action) => {
        const button = ctx.getField(b, 'BUTTON', 'Left');
        if (!Object.hasOwn(MOUSE_BUTTONS, button)) throw new Error('Mouseボタンを選択してください');
        ctx.emitU8(0x74);
        ctx.emitU8(action | MOUSE_BUTTONS[button]);
    };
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
           const input = b.inputs?.MS;
           const node = ctx.blocks[input?.block ?? input?.shadow];
           const raw = node?.fields?.NUM?.value ?? node?.fields?.TEXT?.value;
           if (node && raw === undefined) throw new Error('タイマーには固定の数値を指定してください');
           const ms = Number(raw ?? ctx.getField(b, 'MS', 100));
           if (!Number.isFinite(ms)) throw new Error('タイマーの値が不正です');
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
    }).registerStatement('uiapduino_buzzerPlay', (b, ctx) => {
        const note = ctx.getNote(b);
        const index = BUZZER_NOTES.indexOf(note);
        if (index < 0) throw new Error('Buzzer Playの音名をメニューから選択してください');
        ctx.requireBuzzer();
        if (index === 0) {
            ctx.compileInputValue(b, 'DURATION', 200);
            ctx.emitU8(0x03);
            return;
        }
        ctx.compileInputValue(b, 'PIN', 5);
        ctx.emitPushInt(Math.round(440 * 2 ** ((index - 34) / 12)));
        ctx.compileInputValue(b, 'DURATION', 200);
        ctx.emitPushInt(1);
        ctx.emitU8(0x48);
        ctx.emitU8(0x66);
    }).registerStatement('uiapduino_servo', (b, ctx) => {
        ctx.requireServo();
        ctx.compileInputValue(b, 'PIN', 5);
        ctx.compileInputValue(b, 'ANGLE', 90);
        ctx.emitU8(0x6e);
    }).registerStatement('uiapduino_servoPulse', (b, ctx) => {
        ctx.requireServoPulse();
        ctx.compileInputValue(b, 'PIN', 5);
        ctx.compileInputValue(b, 'PULSE', 1500);
        ctx.emitU8(0x6f);
    }).registerStatement('uiapduino_keyboardTest', (_b, ctx) => {
        ctx.requireKeyboard();
        ctx.emitPushInt(0);
        ctx.emitPushInt(4);
        ctx.emitU8(0x72);
    }).registerStatement('uiapduino_keyboardType', (b, ctx) => {
        ctx.requireKeyboardBlocks();
        for (const char of ctx.getKeyboardText(b)) {
            const entry = TEXT_KEYS.get(char.codePointAt(0));
            if (!entry) throw new Error('Keyboard文字列入力に対応していない文字です: ' + char);
            ctx.emitKey(entry[0], entry[1]);
        }
    }).registerStatement('uiapduino_keyboardModifier', (b, ctx) => {
        const name = ctx.getField(b, 'MOD', 'CTRL');
        if (!Object.hasOwn(MODIFIERS, name)) throw new Error('修飾キーを選択してください');
        ctx.compileModifiedKeys(b, MODIFIERS[name]);
    }).registerStatement('uiapduino_keyboardSpecial', (b, ctx) => {
        const key = ctx.getField(b, 'KEY', 'Enter');
        if (!Object.hasOwn(SPECIAL_KEYS, key)) throw new Error('特殊キーを選択してください');
        ctx.requireKeyboardBlocks();
        ctx.emitKey(0, SPECIAL_KEYS[key]);
    }).registerStatement('uiapduino_keyboardRelease', (_b, ctx) => {
        ctx.requireKeyboardBlocks();
        ctx.emitPushInt(0);
        ctx.emitPushInt(0);
        ctx.emitU8(0x72);
    }).registerStatement('uiapduino_mouseMove', (b, ctx) => {
        ctx.requireMouse();
        ctx.compileInputValue(b, 'X', 40);
        ctx.compileInputValue(b, 'Y', 0);
        ctx.emitU8(0x73);
    }).registerStatement('uiapduino_mouseClick', (b, ctx) => {
        ctx.requireMouse();
        ctx.emitPushInt(0);
        ctx.emitPushInt(0);
        buttonAction(b, ctx, 8);
    }).registerStatement('uiapduino_mouseDoubleClick', (b, ctx) => {
        ctx.requireMouse();
        ctx.emitPushInt(0);
        ctx.emitPushInt(0);
        buttonAction(b, ctx, 16);
    }).registerStatement('uiapduino_mouseClickDrag', (b, ctx) => {
        ctx.requireMouse();
        ctx.compileInputValue(b, 'X', 40);
        ctx.compileInputValue(b, 'Y', 0);
        buttonAction(b, ctx, 24);
    }).registerStatement('uiapduino_mouseScroll', (b, ctx) => {
        ctx.requireMouse();
        ctx.compileInputValue(b, 'AMOUNT', 1);
        ctx.emitPushInt(0);
        ctx.emitU8(0x74);
        ctx.emitU8(32);
    }).registerStatement('uiapduino_mouseRelease', (_b, ctx) => {
        ctx.requireMouse();
        ctx.emitPushInt(0);
        ctx.emitPushInt(0);
        ctx.emitU8(0x73);
    }).registerStatement('uiapduino_spiInit', (b, ctx) => {
        ctx.requireSpi();
        const mode = ctx.getField(b, 'MODE', '0');
        if (!SPI_MODES.includes(mode)) throw new Error('SPIモードは0～3から選択してください');
        ctx.compileInputValue(b, 'HZ', 1000000);
        ctx.emitPushInt(Number(mode));
        ctx.emitU8(0x75);
    }).registerStatement('uiapduino_spiWrite', (b, ctx) => {
        ctx.requireSpi();
        ctx.compileInputValue(b, 'DATA', 0);
        ctx.emitU8(0x76);
    }).registerStatement('uiapduino_sonarInit', (b, ctx) => {
        ctx.requireSonar();
        ctx.compileInputValue(b, 'TRIG', 7);
        ctx.compileInputValue(b, 'ECHO', 8);
        ctx.emitU8(0x70);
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
    }).registerReporter('uiapduino_spiRead', (_b, ctx) => {
        ctx.requireSpi();
        ctx.emitU8(0x77);
    }).registerReporter('uiapduino_sonarCm', (_b, ctx) => {
        ctx.requireSonar();
        ctx.emitU8(0x71);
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
export function transpileScratchBlocks(blocks, registry = createDefaultUapsRegistry(), owners = new Map()) {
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

    const topHats = Object.entries(blocks).filter(([, b]) =>
        (!b.parent || b.topLevel) && registry.hats.has(b.opcode));
    if (topHats.length > MAX_TASKS) throw new Error("開始ブロックは4個までです");
    const tasks = [];
    let requiredFeatures = 0;

    const describe = (id) => {
        const owner = owners.get(id);
        const block = Object.hasOwn(blocks, id) ? blocks[id] : null;
        return (owner ? owner + ' / ' : '') + (block?.opcode ? block.opcode + ' [' + id + ']' : '[' + id + ']');
    };
    let rawSize = HEADER_SIZE;

    for (const [hatId, hat] of topHats) {
        const code = [];
        const active = new Set();
        let currentId = hatId;

        const emit = (...bytes) => {
            rawSize += bytes.length;
            if (rawSize > USER_FLASH_BYTES)
                throw new Error('容量超過。変換途中で ' + rawSize + ' B、上限 ' + USER_FLASH_BYTES +
                    ' B（' + describe(currentId) + '）');
            code.push(...bytes);
        };

        const withBlock = (id, fn, sourceId = currentId) => {
            if (active.has(id))
                throw new Error('ブロックの接続が循環しています（' + describe(id) + '）');
            if (!Object.hasOwn(blocks, id) || !blocks[id])
                throw new Error('接続先のブロックが見つかりません（' + describe(sourceId) + ' → ' + describe(id) + '）');
            const block = blocks[id];
            for (const ref of Object.values(block.inputs || {})) {
                const inputId = ref?.block ?? ref?.shadow;
                if (inputId && (!Object.hasOwn(blocks, inputId) || !blocks[inputId]))
                    throw new Error('入力先のブロックが見つかりません（' + describe(id) + ' → ' + describe(inputId) + '）');
            }
            const previousId = currentId;
            currentId = id;
            active.add(id);
            try { return fn(block); }
            finally {
                active.delete(id);
                currentId = previousId;
            }
        };
        let keyModifiers = 0;

        const ctx = {
            blocks,
            emitU8: (v) => emit(v & 0xff),
            emitPushInt: (n) => {
                const v = n | 0;
                if (v === 0) emit(0x10);
                else if (v === 1) emit(0x11);
                else if (v >= -128 && v <= 127) emit(0x12, v & 0xff);
                else if (v >= -32768 && v <= 32767) emit(0x13, v & 0xff, (v >> 8) & 0xff);
                else emit(0x14, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
            },
            emitJumpPlaceholder: (op) => {
                const pos = code.length + 1;
                emit(op & 0xff, 0, 0);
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
                emit(op & 0xff, rel & 0xff, (rel >> 8) & 0xff);
            },
            currentOffset: () => code.length,
            requireBuzzer: () => { requiredFeatures |= BUZZER_REQUIRED; },
            requireServo: () => { requiredFeatures |= SERVO_REQUIRED; },
            requireServoPulse: () => { requiredFeatures |= SERVO_US_REQUIRED; },
            requireMouse: () => { requiredFeatures |= MOUSE_REQUIRED; },
            requireSpi: () => { requiredFeatures |= SPI_REQUIRED; },
            requireSonar: () => { requiredFeatures |= SONAR_REQUIRED; },
            requireKeyboard: () => { requiredFeatures |= KEYBOARD_REQUIRED; },
            requireKeyboardBlocks: () => { requiredFeatures |= KEYBOARD_BLOCKS_REQUIRED; },
            emitKey: (modifiers, usage) => {
                ctx.emitPushInt(keyModifiers | modifiers);
                ctx.emitPushInt(usage);
                ctx.emitU8(0x72);
            },
            getKeyboardText: b => {
                const ref = b.inputs?.TEXT;
                const id = ref?.block ?? ref?.shadow;
                if (!id) return String(b.fields?.TEXT?.value ?? '');
                const node = blocks[id];
                if (node?.opcode !== 'text')
                    throw new Error('Keyboardの文字列はブロックの文字欄に直接入力してください');
                return String(node.fields?.TEXT?.value ?? '').replaceAll(String.fromCharCode(13,10), String.fromCharCode(10));
            },
            compileModifiedKeys: (b, mask) => {
                const previous = keyModifiers;
                keyModifiers |= mask;
                try { ctx.compileSubstack(b, 'SUBSTACK'); }
                finally { keyModifiers = previous; }
            },
            getNote: b => {
                const ref = b.inputs?.NOTE;
                const shadow = blocks[ref?.block ?? ref?.shadow];
                return String(b.fields?.NOTE?.value ?? shadow?.fields?.buzzerNote?.value ??
                    shadow?.fields?.NOTE?.value ?? 'A4');
            },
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
            if (!id) {
                ctx.emitPushInt(defVal);
                return;
            }
            withBlock(id, (block) => {
                const fn = registry.reporters.get(block.opcode);
                if (!fn)
                    throw new Error('対応していない値ブロックです（' + describe(id) + '）');
                fn(block, ctx);
            });
        };

        const compileChain = (startId) => {
            const seen = new Set();
            let cur = startId;
            let sourceId = currentId;
            while (cur) {
                const id = cur;
                if (seen.has(id))
                    throw new Error('ブロックの接続が循環しています（' + describe(id) + '）');
                seen.add(id);
                cur = withBlock(id, (block) => {
                    const fn = registry.statements.get(block.opcode);
                    if (!fn)
                        throw new Error('対応していない処理ブロックです（' + describe(id) + '）');
                    fn(block, ctx);
                    return block.next;
                }, sourceId);
                sourceId = id;
            }
        };

        const trig = withBlock(hatId, () => {
            const trigger = registry.hats.get(hat.opcode)(hat, ctx);
            compileChain(hat.next);
            if (code.length === 0 || (code[code.length - 1] !== 0x01 && code[code.length - 1] !== 0x26)) {
                emit(0x01);
            }
            return trigger;
        });
        tasks.push({ triggerType: trig.type, triggerParam: trig.param, code });
    }

    if (tasks.length === 0) {
        throw new Error('No hat blocks found in Scratch workspace.');
    }

    const paddedSize = Math.ceil(rawSize / PAGE_SIZE) * PAGE_SIZE;
    const bin = new Uint8Array(paddedSize);
    bin.fill(0xff);
    bin.set(MAGIC, 0);
    bin[4] = ISA_VERSION;
    const usesSpi = Boolean(requiredFeatures & SPI_REQUIRED);
    if (usesSpi && (requiredFeatures & (SERVO_REQUIRED | SERVO_US_REQUIRED | SONAR_REQUIRED)))
        throw new Error('SPIとServo・HC-SR04は同じプログラムで使えません');
    bin[5] = 0x01 | (requiredFeatures & 0xff) | (usesSpi ? SPI_IMAGE_FLAG : 0);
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
    bin[SPI_IMAGE_OFFSET] = usesSpi ? SPI_IMAGE_MARKER : 0;
    bin[29] = bin[30] = bin[31] = 0;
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
                    opcode: 'flashFirmware',
                    hideFromPalette: true,
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'UIAPduino に VM ファームウェアを書き込む [METHOD]',
                    arguments: {
                        METHOD: {
                            type: Scratch.ArgumentType.STRING,
                            menu: 'firmwareMethod',
                            defaultValue: 'webhid',
                        },
                    },
                },
                {
                    opcode: 'flashWorkspaceSerial',
                    hideFromPalette: true,
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ワークスペースを UIAPduino へ書込 (WebSerial)',
                },
                {
                    opcode: 'flashWorkspaceUsb',
                    hideFromPalette: true,
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'UIAPduino へ書込・照合 (WebHID R10)',
                },
                {
                    opcode: 'flashRunning',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ブロックコードを書込み（WebHID）',
                },
                {
                    opcode: 'installFirmware',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'ファームウェアをフラッシュ',
                },
                {
                    opcode: 'flashStatus',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'UIAPduino 書込ステータス',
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
                    text: 'Buzzer Tone ピン [PIN] で [FREQ] Hz を [DURATION] ms 鳴らす',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        FREQ: { type: Scratch.ArgumentType.NUMBER, defaultValue: 440 },
                        DURATION: { type: Scratch.ArgumentType.NUMBER, defaultValue: 200 },
                    },
                },
                {
                    opcode: 'buzzerPlay',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Buzzer Play ピン [PIN] で [NOTE] を [DURATION] ms 演奏する',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        NOTE: { type: Scratch.ArgumentType.STRING, menu: 'buzzerNote', defaultValue: 'A4' },
                        DURATION: { type: Scratch.ArgumentType.NUMBER, defaultValue: 200 },
                    },
                },
                {
                    opcode: 'servo',
                    hideFromPalette: true,
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Servo ピン [PIN] を [ANGLE] 度にする',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        ANGLE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 90 },
                    },
                },
                {
                    opcode: 'servoPulse',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Servo ピン [PIN] のパルス幅を [PULSE] µs にする',
                    arguments: {
                        PIN: { type: Scratch.ArgumentType.NUMBER, defaultValue: 5 },
                        PULSE: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1500 },
                    },
                },
                {
                    opcode: 'keyboardTest',
                    hideFromPalette: true,
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Keyboard試験 «a» を1回入力（HID開発版）',
                },
                {
                    opcode: 'keyboardType',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Keyboard 文字列 [TEXT] を入力する',
                    arguments: {TEXT: {type: Scratch.ArgumentType.STRING, defaultValue: 'Hello'}},
                },
                {
                    opcode: 'keyboardModifier',
                    blockType: Scratch.BlockType.CONDITIONAL,
                    branchCount: 1,
                    text: 'Keyboard 修飾キー [MOD] を使う',
                    arguments: {MOD: {type: Scratch.ArgumentType.STRING, menu: 'keyboardModifier', defaultValue: 'Shift'}},
                },
                {
                    opcode: 'keyboardSpecial',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Keyboard 特殊キー [KEY] を押す',
                    arguments: {KEY: {type: Scratch.ArgumentType.STRING, menu: 'keyboardSpecial', defaultValue: 'Enter'}},
                },
                {
                    opcode: 'keyboardRelease',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Keyboard すべてのキーを離す',
                },
                {
                    opcode: 'mouseMove',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse X [X] Y [Y] 動かす（HID開発版）',
                    arguments: {
                        X: {type: Scratch.ArgumentType.NUMBER, defaultValue: 40},
                        Y: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0},
                    },
                },
                {
                    opcode: 'mouseClick',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse [BUTTON] をクリック',
                    arguments: {BUTTON: {type: Scratch.ArgumentType.STRING, menu: 'mouseButton', defaultValue: 'Left'}},
                },
                {
                    opcode: 'mouseDoubleClick',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse [BUTTON] をダブルクリック',
                    arguments: {BUTTON: {type: Scratch.ArgumentType.STRING, menu: 'mouseButton', defaultValue: 'Left'}},
                },
                {
                    opcode: 'mouseClickDrag',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse [BUTTON] を押して X [X] Y [Y] ドラッグ',
                    arguments: {
                        BUTTON: {type: Scratch.ArgumentType.STRING, menu: 'mouseButton', defaultValue: 'Left'},
                        X: {type: Scratch.ArgumentType.NUMBER, defaultValue: 40},
                        Y: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0},
                    },
                },
                {
                    opcode: 'mouseScroll',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse [AMOUNT] スクロール',
                    arguments: {AMOUNT: {type: Scratch.ArgumentType.NUMBER, defaultValue: 1}},
                },
                {
                    opcode: 'mouseRelease',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'Mouse すべてのボタンを離す',
                },
                {
                    opcode: 'spiInit',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'SPI 初期化 SCK D7 MOSI D8 MISO D9 クロック [HZ] Hz モード [MODE]',
                    arguments: {
                        HZ: {type: Scratch.ArgumentType.NUMBER, defaultValue: 1000000},
                        MODE: {type: Scratch.ArgumentType.STRING, menu: 'spiMode', defaultValue: '0'},
                    },
                },
                {
                    opcode: 'spiWrite',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'SPI に [DATA] を書き込む',
                    arguments: {DATA: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0}},
                },
                {
                    opcode: 'spiRead',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'SPI から1バイト読む',
                },
                {
                    opcode: 'sonarInit',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'HC-SR04 を初期化 Trig [TRIG] Echo [ECHO]',
                    arguments: {
                        TRIG: { type: Scratch.ArgumentType.NUMBER, defaultValue: 7 },
                        ECHO: { type: Scratch.ArgumentType.NUMBER, defaultValue: 8 },
                    },
                },
                {
                    opcode: 'sonarCm',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'HC-SR04 の距離 (cm)',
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
            menus: {
                keyboardModifier: {acceptReporters: false, items: Object.keys(MODIFIERS)},
                keyboardSpecial: {acceptReporters: false, items: Object.keys(SPECIAL_KEYS)},
                mouseButton: {acceptReporters: false, items: Object.keys(MOUSE_BUTTONS)},
                spiMode: {acceptReporters: false, items: SPI_MODES},
                buzzerNote: {
                    acceptReporters: false,
                    items: BUZZER_NOTES.map(value => ({text: value === '_*' ? '_*（休符）' : value, value})),
                },

                firmwareMethod: {
                    acceptReporters: false,
                    items: [
                        { text: 'USB直結 (WebHID / 0x08000800)', value: 'webhid' },
                        { text: '.bin 保存 (minichlink用)', value: 'bin' },
                        { text: '.hex 保存', value: 'hex' },
                    ],
                },
            },
        };
    }

    _setStatus(msg, isError = false) {
        this.lastStatus = msg;
        showUiToast(msg, isError);
    }

    flashStatus() {
        return this.lastStatus;
    }

    async flashFirmware(args) {
        const method = String(args?.METHOD || 'webhid');
        if (method === 'webhid') return this.installFirmware();
        const vmBin = decodePrebuiltVmBinary();
        if (method === 'bin') {
            triggerDownload('uaps_vm.bin', vmBin, 'application/octet-stream');
            this._setStatus(\`uaps_vm.bin (\${vmBin.length}B) を保存しました\`);
            return;
        }
        if (method === 'hex') {
            const hex = buildIntelHex(vmBin, VM_FLASH_BASE);
            triggerDownload('uaps_vm.hex', hex, 'text/plain;charset=utf-8');
            this._setStatus(\`uaps_vm.hex (\${vmBin.length}B) を保存しました\`);
            return;
        }
        return this.installFirmware();
    }

    compileWorkspace() {
        const merged = Object.create(null);
        const owners = new Map();
        for (const t of this.runtime?.targets || []) {
            if (t?.isOriginal === false) continue;
            const name = t?.getName?.() || t?.sprite?.name;
            for (const [id, block] of Object.entries(t?.blocks?._blocks || {})) {
                merged[id] = block;
                if (name) owners.set(id, name);
            }
        }
        return transpileScratchBlocks(merged, this.registry, owners);
    }

    async _flashWorkspace(transport) {
        if (this._busy) return;
        this._busy = true;
        let compiled = '';
        try {
            const {binary, warnings} = this.compileWorkspace();
            if (warnings.length) throw new Error(warnings[0]);
            const size = binary[6] | (binary[7] << 8);
            if (binary.length > USER_FLASH_BYTES || size <= HEADER_SIZE ||
                Math.ceil(size / PAGE_SIZE) * PAGE_SIZE !== binary.length ||
                !MAGIC.every((b, i) => binary[i] === b) || binary[4] !== ISA_VERSION ||
                !binary[10] || binary[10] > MAX_TASKS ||
                crc16Ccitt(binary, 10, size) !== (binary[8] | (binary[9] << 8)))
                throw new Error('UAPSイメージが不正です');
            compiled = '変換完了 ' + size + ' / ' + USER_FLASH_BYTES + ' B';
            this._setStatus(compiled + '。機器を選択してください');
            const result = await transport(binary, msg => this._setStatus(msg));
            this._setStatus(compiled + '。' + result);
        } catch (err) {
            const retry = compiled && transport === flashRunningHid
                ? ' もう一度「ブロックコードを書込み（WebHID）」を実行してください。最初から書き込みます。'
                : '';
            this._setStatus('書込中止 ' + (err?.message || String(err)) + retry, true);
        } finally {
            this._busy = false;
        }
    }

    flashRunning() {
        return this._flashWorkspace(flashRunningHid);
    }

    async installFirmware() {
        if (this._busy) return;
        this._busy = true;
        try {
            this._setStatus(await installFirmwareImage(msg=>this._setStatus(msg)));
        } catch (e) {
            this._setStatus('導入中止 '+e.message,true);
        } finally { this._busy=false; }
    }

    flashWorkspaceSerial() {
        return this._flashWorkspace(flashUserSerial);
    }

    // Preserve the original opcode in existing .sb3 projects.
    flashWorkspaceUsb() {
        return this.flashRunning();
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
    buzzerPlay() {}
    servo() {}
    servoPulse() {}
    keyboardTest() {}
    keyboardType() {}
    keyboardModifier() {}
    keyboardSpecial() {}
    keyboardRelease() {}
    mouseMove() {}
    mouseClick() {}
    mouseDoubleClick() {}
    mouseClickDrag() {}
    mouseScroll() {}
    mouseRelease() {}
    spiInit() {}
    spiWrite() {}
    spiRead() { return -1; }
    sonarInit() {}
    sonarCm() { return -1; }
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

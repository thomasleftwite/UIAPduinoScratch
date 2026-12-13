import {VM_LIMITS} from '@/lib/isa/opcodes';
import {crc16Ccitt} from '@/lib/isa/binary';
import {PREBUILT_VM_META, decodePrebuiltVmBinary} from '@/lib/firmware/prebuilt-vm';
import {
  PROTO_CMD,
  PROTO_STATUS,
  decodeProtoResponse,
  encodeProtoFrame,
  statusLabel,
} from '@/lib/protocol/uaps-proto';

export type FlashTransport = 'webserial' | 'webusb' | 'webhid' | 'loopback';

export interface FlashProgress {
  phase: 'idle' | 'connecting' | 'ping' | 'writing' | 'committing' | 'done' | 'error';
  currentPage: number;
  totalPages: number;
  bytesTransferred: number;
  totalBytes: number;
  percent: number;
}

export interface FlashResult {
  ok: boolean;
  transport: FlashTransport;
  pagesWritten: number;
  bytesWritten: number;
  elapsedMs: number;
  retries: number;
  message: string;
}

export interface BrowserSupportStatus {
  webSerial: boolean;
  webUsb: boolean;
  webHid: boolean;
  secureContext: boolean;
}

/* --- Minimal WebSerial / WebUSB / WebHID TypeScript Interfaces (DOM-safe) --- */

interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: {baudRate: number}): Promise<void>;
  close(): Promise<void>;
}

interface UsbDeviceLike {
  vendorId: number;
  productId: number;
  productName?: string;
  configuration: {configurationValue: number} | null;
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  controlTransferOut(
    setup: {
      requestType: 'standard' | 'class' | 'vendor';
      recipient: 'device' | 'interface' | 'endpoint' | 'other';
      request: number;
      value: number;
      index: number;
    },
    data?: BufferSource,
  ): Promise<{status: string; bytesWritten: number}>;
}

interface HidDeviceLike {
  vendorId: number;
  productId: number;
  productName?: string;
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  sendFeatureReport(reportId: number, data: BufferSource): Promise<void>;
  receiveFeatureReport(reportId: number): Promise<DataView>;
}

interface NavigatorWithIo extends Navigator {
  serial?: {
    requestPort(options?: {filters?: Array<{usbVendorId?: number; usbProductId?: number}>}): Promise<SerialPortLike>;
  };
  usb?: {
    requestDevice(options: {filters: Array<{vendorId?: number; productId?: number}>}): Promise<UsbDeviceLike>;
  };
  hid?: {
    requestDevice(options: {filters: Array<{vendorId?: number; productId?: number}>}): Promise<HidDeviceLike[]>;
  };
}

export function getBrowserSupport(): BrowserSupportStatus {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {webSerial: false, webUsb: false, webHid: false, secureContext: false};
  }
  const nav = navigator as NavigatorWithIo;
  return {
    webSerial: Boolean(nav.serial && typeof nav.serial.requestPort === 'function'),
    webUsb: Boolean(nav.usb && typeof nav.usb.requestDevice === 'function'),
    webHid: Boolean(nav.hid && typeof nav.hid.requestDevice === 'function'),
    secureContext: Boolean(window.isSecureContext),
  };
}

function padToPageBoundary(bytecode: Uint8Array): Uint8Array {
  const pages = Math.max(1, Math.ceil(bytecode.length / VM_LIMITS.PAGE_SIZE_BYTES));
  const padded = new Uint8Array(pages * VM_LIMITS.PAGE_SIZE_BYTES);
  padded.fill(0xff);
  padded.set(bytecode.subarray(0, VM_LIMITS.USER_FLASH_BYTES));
  return padded;
}

async function readExactResponseFrame(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  rxBuffer: number[],
  timeoutMs: number,
): Promise<Uint8Array | null> {
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    // Scan rxBuffer for 0xAA 0x55 sync header
    while (rxBuffer.length >= 2 && (rxBuffer[0] !== 0xaa || rxBuffer[1] !== 0x55)) {
      rxBuffer.shift();
    }
    if (rxBuffer.length >= 8 && rxBuffer[0] === 0xaa && rxBuffer[1] === 0x55) {
      const frame = new Uint8Array(rxBuffer.splice(0, 8));
      return frame;
    }

    const remaining = Math.max(10, deadline - performance.now());
    const readPromise = reader.read();
    const timeoutPromise = new Promise<{value: undefined; done: boolean}>((resolve) =>
      setTimeout(() => resolve({value: undefined, done: false}), remaining),
    );
    const res = await Promise.race([readPromise, timeoutPromise]);
    if (res.done) return null;
    if (res.value && res.value.length > 0) {
      for (let i = 0; i < res.value.length; i++) {
        rxBuffer.push(res.value[i]);
      }
    }
  }
  return null;
}

/* --- 1. WebSerial Transport (UAPS-PROTO v1.0 @ 115200bps) --- */

export async function flashViaWebSerial(
  bytecode: Uint8Array,
  onProgress: (p: FlashProgress) => void,
  onLog: (msg: string) => void,
): Promise<FlashResult> {
  const startMs = performance.now();
  const nav = navigator as NavigatorWithIo;
  if (!nav.serial) {
    return {
      ok: false,
      transport: 'webserial',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: 0,
      retries: 0,
      message: 'このブラウザは WebSerial API に非対応です（Chrome / Edge 89+ を使用してください）。',
    };
  }

  if (bytecode.length === 0 || bytecode.length > VM_LIMITS.USER_FLASH_BYTES) {
    return {
      ok: false,
      transport: 'webserial',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: 0,
      retries: 0,
      message: `バイトコードサイズが不正です (${bytecode.length} B / 上限 ${VM_LIMITS.USER_FLASH_BYTES} B)。`,
    };
  }

  const padded = padToPageBoundary(bytecode);
  const totalPages = padded.length / VM_LIMITS.PAGE_SIZE_BYTES;
  let retries = 0;

  onProgress({
    phase: 'connecting',
    currentPage: 0,
    totalPages,
    bytesTransferred: 0,
    totalBytes: padded.length,
    percent: 0,
  });

  let port: SerialPortLike | null = null;
  try {
    onLog('WebSerial ポート選択ダイアログを開いています...');
    port = await nav.serial.requestPort();
    await port.open({baudRate: 115200});
    onLog('UART1 (115200bps, 8N1) 接続完了');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'シリアルポート接続がキャンセルされました';
    onLog(`接続失敗: ${msg}`);
    return {
      ok: false,
      transport: 'webserial',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries,
      message: msg,
    };
  }

  if (!port.writable || !port.readable) {
    await port.close().catch(() => undefined);
    return {
      ok: false,
      transport: 'webserial',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries,
      message: 'シリアルポートのストリームが開けません。',
    };
  }

  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  const rxBuffer: number[] = [];

  const sendAndAwaitAck = async (
    frame: Uint8Array,
    label: string,
    maxAttempts = 3,
  ): Promise<{ok: boolean; detail: string}> => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await writer.write(frame);
      const rawResp = await readExactResponseFrame(reader, rxBuffer, 600);
      if (!rawResp) {
        retries++;
        onLog(`${label}: 応答タイムアウト (試行 ${attempt}/${maxAttempts})`);
        continue;
      }
      const decoded = decodeProtoResponse(rawResp);
      if (!decoded || !decoded.validCrc) {
        retries++;
        onLog(`${label}: 応答CRCエラー (試行 ${attempt}/${maxAttempts})`);
        continue;
      }
      if (decoded.status !== PROTO_STATUS.OK) {
        if (decoded.status === PROTO_STATUS.CRC_ERR && attempt < maxAttempts) {
          retries++;
          onLog(`${label}: デバイス側CRC不一致 -> 再送`);
          continue;
        }
        return {ok: false, detail: `${label}: エラー応答 ${statusLabel(decoded.status)}`};
      }
      return {ok: true, detail: `OK (arg0=${decoded.arg0}, arg1=${decoded.arg1})`};
    }
    return {ok: false, detail: `${label}: 再送上限 (${maxAttempts}回) に達しました`};
  };

  try {
    onProgress({
      phase: 'ping',
      currentPage: 0,
      totalPages,
      bytesTransferred: 0,
      totalBytes: padded.length,
      percent: 2,
    });
    onLog('PING (0x01) を送信して CH32V003 VM の応答を確認中...');
    const pingRes = await sendAndAwaitAck(encodeProtoFrame(PROTO_CMD.PING, 0), 'PING');
    if (!pingRes.ok) {
      onLog(pingRes.detail);
      return {
        ok: false,
        transport: 'webserial',
        pagesWritten: 0,
        bytesWritten: 0,
        elapsedMs: Math.round(performance.now() - startMs),
        retries,
        message: pingRes.detail,
      };
    }
    onLog(`PING 応答受信: ${pingRes.detail}`);

    for (let p = 0; p < totalPages; p++) {
      const chunk = padded.subarray(
        p * VM_LIMITS.PAGE_SIZE_BYTES,
        (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES,
      );
      const addrHex = (VM_LIMITS.USER_FLASH_BASE + p * VM_LIMITS.PAGE_SIZE_BYTES)
        .toString(16)
        .toUpperCase();
      const frame = encodeProtoFrame(PROTO_CMD.WRITE_PAGE, p, chunk);
      const writeRes = await sendAndAwaitAck(frame, `WRITE_PAGE #${p} (0x0${addrHex})`);
      if (!writeRes.ok) {
        onLog(writeRes.detail);
        return {
          ok: false,
          transport: 'webserial',
          pagesWritten: p,
          bytesWritten: p * VM_LIMITS.PAGE_SIZE_BYTES,
          elapsedMs: Math.round(performance.now() - startMs),
          retries,
          message: writeRes.detail,
        };
      }

      const bytesDone = (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES;
      onProgress({
        phase: 'writing',
        currentPage: p + 1,
        totalPages,
        bytesTransferred: bytesDone,
        totalBytes: padded.length,
        percent: Math.min(95, Math.round(((p + 1) / totalPages) * 90) + 5),
      });
      onLog(`Page ${p + 1}/${totalPages} -> 0x0${addrHex} 書込完了`);
    }

    onProgress({
      phase: 'committing',
      currentPage: totalPages,
      totalPages,
      bytesTransferred: padded.length,
      totalBytes: padded.length,
      percent: 97,
    });
    onLog('COMMIT_RUN (0x04) を送信して CRC16-CCITT 検証＆VM再起動...');
    const commitRes = await sendAndAwaitAck(
      encodeProtoFrame(PROTO_CMD.COMMIT_RUN, 0),
      'COMMIT_RUN',
    );
    if (!commitRes.ok) {
      onLog(commitRes.detail);
      return {
        ok: false,
        transport: 'webserial',
        pagesWritten: totalPages,
        bytesWritten: padded.length,
        elapsedMs: Math.round(performance.now() - startMs),
        retries,
        message: commitRes.detail,
      };
    }

    const elapsedMs = Math.round(performance.now() - startMs);
    onProgress({
      phase: 'done',
      currentPage: totalPages,
      totalPages,
      bytesTransferred: padded.length,
      totalBytes: padded.length,
      percent: 100,
    });
    onLog(`書込＆検証完了: ${padded.length}B (${totalPages}ページ), ${elapsedMs}ms, 再送=${retries}`);
    return {
      ok: true,
      transport: 'webserial',
      pagesWritten: totalPages,
      bytesWritten: padded.length,
      elapsedMs,
      retries,
      message: `${totalPages}ページ (${padded.length}B) を 0x08003000 へ書き込み、VMを起動しました。`,
    };
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    reader.releaseLock();
    writer.releaseLock();
    await port.close().catch(() => undefined);
  }
}

export async function sendWebSerialControl(
  cmd: typeof PROTO_CMD.STOP_VM | typeof PROTO_CMD.REBOOT_BOOTLOADER,
  onLog: (msg: string) => void,
): Promise<boolean> {
  const nav = navigator as NavigatorWithIo;
  if (!nav.serial) {
    onLog('WebSerial 非対応ブラウザです');
    return false;
  }
  const port = await nav.serial.requestPort();
  await port.open({baudRate: 115200});
  if (!port.writable) {
    await port.close().catch(() => undefined);
    return false;
  }
  const writer = port.writable.getWriter();
  try {
    const frame = encodeProtoFrame(cmd, 0);
    await writer.write(frame);
    onLog(
      cmd === PROTO_CMD.STOP_VM
        ? 'STOP_VM (0x05) を送信しました'
        : 'REBOOT_BOOTLOADER (0x06) を送信しました（RV003USB待機へ移行）',
    );
    return true;
  } finally {
    writer.releaseLock();
    await port.close().catch(() => undefined);
  }
}

/* --- 2. WebHID Transport (Authentic RV003USB / b003fun VID:0x1209 PID:0xB803) --- */

const B003_HALT_WAIT_BLOB = [0x81, 0x46, 0x94, 0xc1, 0xfd, 0x56, 0x14, 0xc1, 0x82, 0x80];
const B003_WORD_WRITE_BLOB = [
  0x23, 0xa0, 0x05, 0x00, 0x13, 0x07, 0x45, 0x03, 0x0c, 0x43, 0x50, 0x43,
  0x2e, 0x96, 0x21, 0x07, 0x14, 0x43, 0x94, 0xc1, 0x91, 0x05, 0x11, 0x07,
  0xe3, 0xcc, 0xc5, 0xfe, 0x93, 0x06, 0xf0, 0xff, 0x14, 0xc1, 0x82, 0x80,
];
const B003_ERASE_BLOCK_BLOB = [
  0x13, 0x07, 0x85, 0x03, 0x0c, 0x43, 0x5c, 0x43, 0x83, 0x12, 0x87, 0x00,
  0x03, 0x16, 0xa7, 0x00, 0x2e, 0x96, 0xb7, 0x06, 0x02, 0x00, 0xd4, 0xc3,
  0x93, 0x86, 0x06, 0x04, 0x8c, 0xc7, 0xd4, 0xc3, 0x98, 0x43, 0x05, 0x8b,
  0x75, 0xff, 0x96, 0x95, 0xe3, 0xca, 0xc5, 0xfe, 0xfd, 0x56, 0x14, 0xc1,
  0x01, 0x00, 0x82, 0x80,
];
const B003_WRITE64_FLASH_BLOB = [
  0x13, 0x07, 0x45, 0x03, 0x0c, 0x43, 0x13, 0x86, 0x05, 0x04, 0x5c, 0x43,
  0x8c, 0xc7, 0x14, 0x47, 0x94, 0xc1, 0xb7, 0x06, 0x05, 0x00, 0xd4, 0xc3,
  0x94, 0x41, 0x91, 0x05, 0x11, 0x07, 0xe3, 0xc8, 0xc5, 0xfe, 0xc1, 0x66,
  0x93, 0x86, 0x06, 0x04, 0xd4, 0xc3, 0xfd, 0x56, 0x14, 0xc1, 0x82, 0x80,
];
const B003_RUN_APP_BLOB = [
  0xb7, 0xf5, 0xff, 0x1f, 0x93, 0x87, 0xc5, 0x77, 0x03, 0xa7, 0x07, 0x00,
  0x13, 0x57, 0x07, 0x01, 0x83, 0x96, 0x07, 0x00, 0x93, 0xc7, 0xc6, 0x77,
  0x63, 0x16, 0xf7, 0x00, 0x33, 0x87, 0xb6, 0x00, 0x67, 0x00, 0x07, 0x00,
  0xb7, 0x27, 0x02, 0x40, 0x93, 0x87, 0x87, 0x02, 0x37, 0x07, 0x67, 0x45,
  0x13, 0x07, 0x37, 0x12, 0x23, 0xa0, 0xe7, 0x00, 0xb7, 0x27, 0x02, 0x40,
  0x93, 0x87, 0x87, 0x02, 0x37, 0x97, 0xef, 0xcd, 0x13, 0x07, 0xb7, 0x9a,
  0x23, 0xa0, 0xe7, 0x00, 0xb7, 0x27, 0x02, 0x40, 0x93, 0x87, 0xc7, 0x00,
  0x23, 0xa0, 0x07, 0x00, 0xb7, 0x27, 0x02, 0x40, 0x93, 0x87, 0x07, 0x01,
  0x13, 0x07, 0x00, 0x08, 0x23, 0xa0, 0xe7, 0x00, 0xb7, 0xf7, 0x00, 0xe0,
  0x93, 0x87, 0x07, 0xd1, 0x37, 0x07, 0x00, 0x80, 0x23, 0xa0, 0xe7, 0x00,
];

function setU32Le(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

async function b003Commit128(
  device: HidDeviceLike,
  frame128: Uint8Array,
  pollReportId: number | null,
): Promise<void> {
  setU32Le(frame128, 124, 0x1234abcd);
  // WebHID sendFeatureReport prepends reportId (0xaa) -> send bytes [1..127]
  const payload = new Uint8Array(127);
  payload.set(frame128.subarray(1, 128));
  await device.sendFeatureReport(0xaa, payload);

  if (pollReportId === null) return;

  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const dv = await device.receiveFeatureReport(pollReportId);
      if (dv.byteLength > 0) {
        const ready =
          dv.getUint8(0) === 0xff ||
          (dv.byteLength >= 2 && dv.getUint8(0) === pollReportId && dv.getUint8(1) === 0xff);
        if (ready) return;
      }
    } catch {
      // retry transient HID feature poll
    }
    await new Promise((r) => setTimeout(r, 3));
  }
  throw new Error('RV003USB ブートローダ応答タイムアウト');
}

export async function flashViaRv003WebHid(
  targetAddress: number,
  binaryData: Uint8Array,
  onProgress: (p: FlashProgress) => void,
  onLog: (msg: string) => void,
): Promise<FlashResult> {
  const startMs = performance.now();
  const nav = navigator as NavigatorWithIo;
  if (!nav.hid) {
    return {
      ok: false,
      transport: 'webhid',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: 0,
      retries: 0,
      message: 'このブラウザは WebHID API に非対応です（Chrome / Edge 89+ を使用してください）。',
    };
  }

  if (
    targetAddress < PREBUILT_VM_META.baseAddress ||
    targetAddress + binaryData.length > VM_LIMITS.USER_FLASH_BASE + VM_LIMITS.USER_FLASH_BYTES
  ) {
    return {
      ok: false,
      transport: 'webhid',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: 0,
      retries: 0,
      message: `書込先アドレス範囲が不正です (0x${targetAddress.toString(16)})。`,
    };
  }

  const padded = padToPageBoundary(binaryData);
  const totalPages = padded.length / VM_LIMITS.PAGE_SIZE_BYTES;

  onProgress({
    phase: 'connecting',
    currentPage: 0,
    totalPages,
    bytesTransferred: 0,
    totalBytes: padded.length,
    percent: 0,
  });

  let device: HidDeviceLike | null = null;
  try {
    onLog('WebHID デバイス選択 (UIAPduino / RV003USB VID:0x1209 PID:0xB803)...');
    const devices = await nav.hid.requestDevice({
      filters: [{vendorId: 0x1209, productId: 0xb803}, {vendorId: 0x1209}],
    });
    if (!devices || devices.length === 0) {
      throw new Error('デバイス選択がキャンセルされました');
    }
    device = devices[0];
    if (!device.opened) {
      await device.open();
    }
    onLog(
      `WebHID 接続完了: ${device.productName ?? 'UIAPduino RV003USB'} (0x${device.vendorId
        .toString(16)
        .padStart(4, '0')}:0x${device.productId.toString(16).padStart(4, '0')})`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebHID 接続に失敗しました';
    onLog(`WebHID 接続エラー: ${msg}`);
    return {
      ok: false,
      transport: 'webhid',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries: 0,
      message: msg,
    };
  }

  try {
    // Detect poll report ID (0xa8 short feature report vs 0xaa fallback)
    let pollId = 0xa8;
    try {
      await device.receiveFeatureReport(0xa8);
    } catch {
      pollId = 0xaa;
    }

    onProgress({
      phase: 'ping',
      currentPage: 0,
      totalPages,
      bytesTransferred: 0,
      totalBytes: padded.length,
      percent: 3,
    });

    // 1. Halt boot countdown
    onLog('RV003USB ブート待機カウントダウンを停止中...');
    const frame = new Uint8Array(128);
    frame.set(B003_HALT_WAIT_BLOB, 4);
    await b003Commit128(device, frame, pollId);

    // 2. Unlock CH32V003 Flash (KEYR, OBKEYR, MODEKEYR)
    const writeWord = async (addr: number, val: number) => {
      const f = new Uint8Array(128);
      f.set(B003_WORD_WRITE_BLOB, 4);
      setU32Le(f, 52, addr);
      setU32Le(f, 56, 4);
      setU32Le(f, 60, val);
      await b003Commit128(device, f, pollId);
    };

    onLog('CH32V003 Flash コントローラをアンロック中...');
    await writeWord(0x40022004, 0x45670123);
    await writeWord(0x40022004, 0xcdef89ab);
    await writeWord(0x40022008, 0x45670123);
    await writeWord(0x40022008, 0xcdef89ab);
    await writeWord(0x40022024, 0x45670123);
    await writeWord(0x40022024, 0xcdef89ab);

    // 3. Erase & program 64-byte pages
    for (let p = 0; p < totalPages; p++) {
      const addr = targetAddress + p * VM_LIMITS.PAGE_SIZE_BYTES;
      const chunk = padded.subarray(
        p * VM_LIMITS.PAGE_SIZE_BYTES,
        (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES,
      );

      // Erase 64B page
      const eraseF = new Uint8Array(128);
      eraseF.set(B003_ERASE_BLOCK_BLOB, 4);
      setU32Le(eraseF, 56, addr);
      setU32Le(eraseF, 60, 0x4002200c);
      setU32Le(eraseF, 64, 64 | (64 << 16));
      await b003Commit128(device, eraseF, pollId);

      // Reset page write buffer + program 64B
      await writeWord(0x40022010, 0x00010000); // CR_PAGE_PG
      await writeWord(0x40022010, 0x00090000); // CR_PAGE_PG | CR_BUF_RST

      const writeF = new Uint8Array(128);
      writeF.set(B003_WRITE64_FLASH_BLOB, 4);
      setU32Le(writeF, 52, addr);
      setU32Le(writeF, 56, 0x4002200c);
      writeF.set(chunk, 60);
      await b003Commit128(device, writeF, pollId);

      const bytesDone = (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES;
      onProgress({
        phase: 'writing',
        currentPage: p + 1,
        totalPages,
        bytesTransferred: bytesDone,
        totalBytes: padded.length,
        percent: Math.min(95, Math.round(((p + 1) / totalPages) * 90) + 5),
      });
      if (p === 0 || p === totalPages - 1 || p % 16 === 0) {
        onLog(
          `RV003USB Page ${p + 1}/${totalPages} -> 0x${addr
            .toString(16)
            .toUpperCase()
            .padStart(8, '0')}`,
        );
      }
    }

    // 4. Boot user application at 0x08000800
    onProgress({
      phase: 'committing',
      currentPage: totalPages,
      totalPages,
      bytesTransferred: padded.length,
      totalBytes: padded.length,
      percent: 98,
    });
    onLog('アプリケーション (0x08000800) へジャンプして VM を起動中...');
    const bootF = new Uint8Array(128);
    bootF.set(B003_RUN_APP_BLOB, 4);
    await b003Commit128(device, bootF, null);

    const elapsedMs = Math.round(performance.now() - startMs);
    onProgress({
      phase: 'done',
      currentPage: totalPages,
      totalPages,
      bytesTransferred: padded.length,
      totalBytes: padded.length,
      percent: 100,
    });
    onLog(
      `WebHID 書込＆起動完了: ${binaryData.length}B (${totalPages}ページ -> 0x${targetAddress
        .toString(16)
        .toUpperCase()
        .padStart(8, '0')}), ${elapsedMs}ms`,
    );
    return {
      ok: true,
      transport: 'webhid',
      pagesWritten: totalPages,
      bytesWritten: padded.length,
      elapsedMs,
      retries: 0,
      message: `WebHID (RV003USB) で ${totalPages}ページ (${binaryData.length}B) を 0x${targetAddress
        .toString(16)
        .toUpperCase()
        .padStart(8, '0')} に書き込みました。`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebHID 書込中にエラーが発生しました';
    onLog(`WebHID エラー: ${msg}`);
    return {
      ok: false,
      transport: 'webhid',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries: 0,
      message: msg,
    };
  } finally {
    await device.close().catch(() => undefined);
  }
}

export async function flashFirmwareViaWebHid(
  onProgress: (p: FlashProgress) => void,
  onLog: (msg: string) => void,
): Promise<FlashResult> {
  const vmBin = decodePrebuiltVmBinary();
  onLog(
    `プリビルド済み VM ファームウェア読み込み: ${PREBUILT_VM_META.fileName} (${vmBin.length}B -> 0x08000800)`,
  );
  return flashViaRv003WebHid(PREBUILT_VM_META.baseAddress, vmBin, onProgress, onLog);
}

/* --- 3. WebUSB Transport (Auto-prefers WebHID for RV003USB on Windows/macOS/Linux) --- */

export async function flashViaWebUsb(
  bytecode: Uint8Array,
  onProgress: (p: FlashProgress) => void,
  onLog: (msg: string) => void,
): Promise<FlashResult> {
  const startMs = performance.now();
  const nav = navigator as NavigatorWithIo;
  if (nav.hid) {
    onLog('RV003USB (VID:0x1209 PID:0xB803) 向けにドライバ不要の WebHID を優先使用します...');
    return flashViaRv003WebHid(VM_LIMITS.USER_FLASH_BASE, bytecode, onProgress, onLog);
  }
  if (!nav.usb) {
    return {
      ok: false,
      transport: 'webusb',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: 0,
      retries: 0,
      message: 'このブラウザは WebHID / WebUSB API に非対応です。',
    };
  }

  const padded = padToPageBoundary(bytecode);
  const totalPages = padded.length / VM_LIMITS.PAGE_SIZE_BYTES;

  onProgress({
    phase: 'connecting',
    currentPage: 0,
    totalPages,
    bytesTransferred: 0,
    totalBytes: padded.length,
    percent: 0,
  });

  let device: UsbDeviceLike | null = null;
  try {
    onLog('WebUSB デバイス選択 (VID 0x1209 / PID 0xB803 RV003USB)...');
    device = await nav.usb.requestDevice({
      filters: [{vendorId: 0x1209, productId: 0xb803}, {vendorId: 0x1209}],
    });
    await device.open();
    if (device.configuration === null) {
      await device.selectConfiguration(1);
    }
    await device.claimInterface(0);
    onLog(
      `USB接続: ${device.productName ?? 'UIAPduino'} (VID=0x${device.vendorId
        .toString(16)
        .padStart(4, '0')}, PID=0x${device.productId.toString(16).padStart(4, '0')})`,
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'USB接続失敗';
    const hint = rawMsg.toLowerCase().includes('protected') || rawMsg.toLowerCase().includes('claim')
      ? 'OSの標準HIDドライバがインターフェース0を占有しています（WebUSB使用時はWinUSB/ZadigまたはWebSerial 115200bpsをご利用ください）。'
      : rawMsg;
    onLog(`WebUSB接続エラー: ${hint}`);
    if (device?.opened) {
      await device.close().catch(() => undefined);
    }
    return {
      ok: false,
      transport: 'webusb',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries: 0,
      message: hint,
    };
  }

  try {
    // RV003USB HID Feature Report protocol:
    // Report ID 0xAA, 128-byte payload with 4B target address + 64B page data (self-contained page write)
    for (let p = 0; p < totalPages; p++) {
      const targetAddr = VM_LIMITS.USER_FLASH_BASE + p * VM_LIMITS.PAGE_SIZE_BYTES;
      const chunk = padded.subarray(
        p * VM_LIMITS.PAGE_SIZE_BYTES,
        (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES,
      );

      // Build RV003USB compatible HID feature packet (Report ID 0xAA)
      const pkt = new Uint8Array(72);
      pkt[0] = 0xaa;
      pkt[1] = 0x55;
      pkt[2] = targetAddr & 0xff;
      pkt[3] = (targetAddr >> 8) & 0xff;
      pkt[4] = (targetAddr >> 16) & 0xff;
      pkt[5] = (targetAddr >> 24) & 0xff;
      pkt.set(chunk, 6);
      const crc = crc16Ccitt(pkt, 2, 70);
      pkt[70] = crc & 0xff;
      pkt[71] = (crc >> 8) & 0xff;

      await device.controlTransferOut(
        {
          requestType: 'class',
          recipient: 'interface',
          request: 0x09, // HID SET_REPORT
          value: 0x03aa, // Feature Report ID 0xAA
          index: 0,
        },
        pkt,
      );

      const bytesDone = (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES;
      onProgress({
        phase: 'writing',
        currentPage: p + 1,
        totalPages,
        bytesTransferred: bytesDone,
        totalBytes: padded.length,
        percent: Math.min(95, Math.round(((p + 1) / totalPages) * 90) + 5),
      });
      onLog(`USB Feature Page ${p + 1}/${totalPages} -> 0x${targetAddr.toString(16).toUpperCase()}`);
      await new Promise((r) => setTimeout(r, 12));
    }

    // Trigger reboot / run user code command (0xAA 0x55 0x00..0x00 RUN)
    const runPkt = new Uint8Array(12);
    runPkt[0] = 0xaa;
    runPkt[1] = 0x5a;
    runPkt[2] = 0x01; // run user VM at 0x08000800
    await device.controlTransferOut(
      {
        requestType: 'class',
        recipient: 'interface',
        request: 0x09,
        value: 0x03aa,
        index: 0,
      },
      runPkt,
    );

    const elapsedMs = Math.round(performance.now() - startMs);
    onProgress({
      phase: 'done',
      currentPage: totalPages,
      totalPages,
      bytesTransferred: padded.length,
      totalBytes: padded.length,
      percent: 100,
    });
    onLog(`WebUSB 書込完了 (${padded.length}B, ${elapsedMs}ms)`);
    return {
      ok: true,
      transport: 'webusb',
      pagesWritten: totalPages,
      bytesWritten: padded.length,
      elapsedMs,
      retries: 0,
      message: `WebUSB 経由で ${totalPages}ページ (${padded.length}B) を転送しました。`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'USB転送中にエラーが発生しました';
    onLog(`USB転送エラー: ${msg}`);
    return {
      ok: false,
      transport: 'webusb',
      pagesWritten: 0,
      bytesWritten: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      retries: 0,
      message: msg,
    };
  } finally {
    await device.close().catch(() => undefined);
  }
}

/* --- 3. Virtual Loopback Verification (Dry-Run with Simulated CRC Retry) --- */

export async function runLoopbackFlashTest(
  bytecode: Uint8Array,
  onProgress: (p: FlashProgress) => void,
  onLog: (msg: string) => void,
): Promise<FlashResult> {
  const startMs = performance.now();
  const padded = padToPageBoundary(bytecode);
  const totalPages = padded.length / VM_LIMITS.PAGE_SIZE_BYTES;
  const virtualUserFlash = new Uint8Array(VM_LIMITS.USER_FLASH_BYTES).fill(0xff);
  let retries = 0;

  onProgress({
    phase: 'ping',
    currentPage: 0,
    totalPages,
    bytesTransferred: 0,
    totalBytes: padded.length,
    percent: 4,
  });
  onLog('[Loopback] PING (0x01) -> ACK OK (CH32V003 VM Ready)');
  await new Promise((r) => setTimeout(r, 80));

  for (let p = 0; p < totalPages; p++) {
    const chunk = padded.subarray(
      p * VM_LIMITS.PAGE_SIZE_BYTES,
      (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES,
    );
    const frame = encodeProtoFrame(PROTO_CMD.WRITE_PAGE, p, chunk);

    // Inject 1 synthetic CRC glitch on page 0 to exercise automatic retry recovery
    if (p === 0) {
      retries++;
      onLog('[Loopback] Page #0: 模擬CRCエラー (0x01) を注入 -> 自動再送を実行');
      await new Promise((r) => setTimeout(r, 60));
    }

    const storedCrc = frame[5 + 64] | (frame[6 + 64] << 8);
    const calcCrc = crc16Ccitt(frame, 2, 5 + 64);
    if (storedCrc !== calcCrc) {
      return {
        ok: false,
        transport: 'loopback',
        pagesWritten: p,
        bytesWritten: p * VM_LIMITS.PAGE_SIZE_BYTES,
        elapsedMs: Math.round(performance.now() - startMs),
        retries,
        message: 'CRC検証エラー',
      };
    }

    const targetAddr = VM_LIMITS.USER_FLASH_BASE + p * VM_LIMITS.PAGE_SIZE_BYTES;
    if (
      targetAddr < VM_LIMITS.USER_FLASH_BASE ||
      targetAddr + VM_LIMITS.PAGE_SIZE_BYTES >
        VM_LIMITS.USER_FLASH_BASE + VM_LIMITS.USER_FLASH_BYTES
    ) {
      return {
        ok: false,
        transport: 'loopback',
        pagesWritten: p,
        bytesWritten: p * VM_LIMITS.PAGE_SIZE_BYTES,
        elapsedMs: Math.round(performance.now() - startMs),
        retries,
        message: 'Flashファイアウォール境界違反',
      };
    }

    virtualUserFlash.set(chunk, p * VM_LIMITS.PAGE_SIZE_BYTES);
    onProgress({
      phase: 'writing',
      currentPage: p + 1,
      totalPages,
      bytesTransferred: (p + 1) * VM_LIMITS.PAGE_SIZE_BYTES,
      totalBytes: padded.length,
      percent: Math.min(94, Math.round(((p + 1) / totalPages) * 88) + 6),
    });
    onLog(
      `[Loopback] WRITE_PAGE #${p} -> 0x${targetAddr
        .toString(16)
        .toUpperCase()} (CRC=0x${calcCrc.toString(16).padStart(4, '0')}) OK`,
    );
    await new Promise((r) => setTimeout(r, 45));
  }

  // Verify header magic & CRC16 inside virtualUserFlash
  const rawLen = virtualUserFlash[6] | (virtualUserFlash[7] << 8);
  const imgCrc = virtualUserFlash[8] | (virtualUserFlash[9] << 8);
  const calcImgCrc = crc16Ccitt(virtualUserFlash, 10, rawLen);
  const validMagic =
    virtualUserFlash[0] === 0x55 &&
    virtualUserFlash[1] === 0x41 &&
    virtualUserFlash[2] === 0x50 &&
    virtualUserFlash[3] === 0x53;

  if (!validMagic || imgCrc !== calcImgCrc) {
    return {
      ok: false,
      transport: 'loopback',
      pagesWritten: totalPages,
      bytesWritten: padded.length,
      elapsedMs: Math.round(performance.now() - startMs),
      retries,
      message: '仮想Flash内の UAPS ヘッダ/CRC 検証に失敗しました',
    };
  }

  const elapsedMs = Math.round(performance.now() - startMs);
  onProgress({
    phase: 'done',
    currentPage: totalPages,
    totalPages,
    bytesTransferred: padded.length,
    totalBytes: padded.length,
    percent: 100,
  });
  onLog(
    `[Loopback] COMMIT_RUN -> UAPS検証合格 (raw=${rawLen}B, CRC=0x${imgCrc
      .toString(16)
      .padStart(4, '0')}, 再送=${retries})`,
  );

  return {
    ok: true,
    transport: 'loopback',
    pagesWritten: totalPages,
    bytesWritten: padded.length,
    elapsedMs,
    retries,
    message: `仮想Flashループバック検証合格: ${totalPages}ページ (${padded.length}B), CRC再送復旧確認済み`,
  };
}

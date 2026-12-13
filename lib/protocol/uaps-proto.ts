import {VM_LIMITS} from '@/lib/isa/opcodes';
import {crc16Ccitt} from '@/lib/isa/binary';

export const PROTO_SYNC_0 = 0xaa;
export const PROTO_SYNC_1 = 0x55;

export const PROTO_CMD = {
  PING: 0x01,
  INFO: 0x02,
  WRITE_PAGE: 0x03,
  COMMIT_RUN: 0x04,
  STOP_VM: 0x05,
  REBOOT_BOOTLOADER: 0x06,
} as const;

export const PROTO_STATUS = {
  OK: 0x00,
  CRC_ERR: 0x01,
  RANGE_ERR: 0x02,
  FLASH_ERR: 0x03,
  BAD_IMAGE: 0x04,
} as const;

export interface ProtoPacketSummary {
  step: number;
  cmdName: string;
  cmd: number;
  seq: number;
  targetAddr: number | null;
  payloadLen: number;
  crc16: number;
  frameBytes: Uint8Array;
}

export interface ProtoResponse {
  cmd: number;
  status: number;
  arg0: number;
  arg1: number;
  validCrc: boolean;
}

export function encodeProtoFrame(
  cmd: number,
  seq: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const len = Math.min(VM_LIMITS.PAGE_SIZE_BYTES, payload.length);
  const frame = new Uint8Array(7 + len);
  frame[0] = PROTO_SYNC_0;
  frame[1] = PROTO_SYNC_1;
  frame[2] = cmd & 0xff;
  frame[3] = seq & 0xff;
  frame[4] = len & 0xff;
  if (len > 0) {
    frame.set(payload.subarray(0, len), 5);
  }
  const crc = crc16Ccitt(frame, 2, 5 + len);
  frame[5 + len] = crc & 0xff;
  frame[6 + len] = (crc >> 8) & 0xff;
  return frame;
}

export function decodeProtoResponse(frame: Uint8Array): ProtoResponse | null {
  if (frame.length < 8) return null;
  if (frame[0] !== PROTO_SYNC_0 || frame[1] !== PROTO_SYNC_1) return null;
  const storedCrc = frame[6] | (frame[7] << 8);
  const calcCrc = crc16Ccitt(frame, 2, 6);
  return {
    cmd: frame[2] & 0x7f,
    status: frame[3],
    arg0: frame[4],
    arg1: frame[5],
    validCrc: storedCrc === calcCrc,
  };
}

export function buildUploadSequence(paddedBinary: Uint8Array): ProtoPacketSummary[] {
  const packets: ProtoPacketSummary[] = [];
  let step = 0;

  const ping = encodeProtoFrame(PROTO_CMD.PING, 0);
  packets.push({
    step: step++,
    cmdName: 'PING',
    cmd: PROTO_CMD.PING,
    seq: 0,
    targetAddr: null,
    payloadLen: 0,
    crc16: ping[5] | (ping[6] << 8),
    frameBytes: ping,
  });

  const pageCount = Math.ceil(paddedBinary.length / VM_LIMITS.PAGE_SIZE_BYTES);
  for (let p = 0; p < pageCount && p < VM_LIMITS.USER_FLASH_PAGES; p++) {
    const start = p * VM_LIMITS.PAGE_SIZE_BYTES;
    const chunk = new Uint8Array(VM_LIMITS.PAGE_SIZE_BYTES);
    chunk.fill(0xff);
    chunk.set(paddedBinary.subarray(start, start + VM_LIMITS.PAGE_SIZE_BYTES));

    const frame = encodeProtoFrame(PROTO_CMD.WRITE_PAGE, p, chunk);
    packets.push({
      step: step++,
      cmdName: `WRITE_PAGE #${p}`,
      cmd: PROTO_CMD.WRITE_PAGE,
      seq: p,
      targetAddr: VM_LIMITS.USER_FLASH_BASE + start,
      payloadLen: VM_LIMITS.PAGE_SIZE_BYTES,
      crc16: frame[5 + 64] | (frame[6 + 64] << 8),
      frameBytes: frame,
    });
  }

  const commit = encodeProtoFrame(PROTO_CMD.COMMIT_RUN, 0);
  packets.push({
    step: step++,
    cmdName: 'COMMIT_RUN',
    cmd: PROTO_CMD.COMMIT_RUN,
    seq: 0,
    targetAddr: VM_LIMITS.USER_FLASH_BASE,
    payloadLen: 0,
    crc16: commit[5] | (commit[6] << 8),
    frameBytes: commit,
  });

  return packets;
}

export function statusLabel(status: number): string {
  switch (status) {
    case PROTO_STATUS.OK:
      return 'OK (0x00)';
    case PROTO_STATUS.CRC_ERR:
      return 'CRC_ERR (0x01)';
    case PROTO_STATUS.RANGE_ERR:
      return 'RANGE_ERR (0x02)';
    case PROTO_STATUS.FLASH_ERR:
      return 'FLASH_ERR (0x03)';
    case PROTO_STATUS.BAD_IMAGE:
      return 'BAD_IMAGE (0x04)';
    default:
      return `UNKNOWN (0x${status.toString(16)})`;
  }
}

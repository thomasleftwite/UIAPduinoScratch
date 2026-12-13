'use client';

import {useMemo, useState} from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {getM3DriverFiles} from '@/lib/firmware/ch32v003-drivers';
import {
  PROTO_CMD,
  PROTO_STATUS,
  buildUploadSequence,
  decodeProtoResponse,
  encodeProtoFrame,
} from '@/lib/protocol/uaps-proto';
import {crc16Ccitt} from '@/lib/isa/binary';
import {VM_LIMITS} from '@/lib/isa/opcodes';

interface FirmwareDriversM3Props {
  bytecode: Uint8Array;
  binaryOk: boolean;
}

interface ProtoAuditResult {
  name: string;
  passed: boolean;
  detail: string;
}

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function makeSimulatedResponse(cmd: number, status: number, arg0 = 0, arg1 = 0): Uint8Array {
  const frame = new Uint8Array(8);
  frame[0] = 0xaa;
  frame[1] = 0x55;
  frame[2] = (cmd | 0x80) & 0xff;
  frame[3] = status & 0xff;
  frame[4] = arg0 & 0xff;
  frame[5] = arg1 & 0xff;
  const crc = crc16Ccitt(frame, 2, 6);
  frame[6] = crc & 0xff;
  frame[7] = (crc >> 8) & 0xff;
  return frame;
}

export default function FirmwareDriversM3({
  bytecode,
  binaryOk,
}: FirmwareDriversM3Props) {
  const files = useMemo(() => getM3DriverFiles(), []);
  const [selectedPath, setSelectedPath] = useState<string>(files[0].path);
  const [copied, setCopied] = useState<boolean>(false);
  const [auditResults, setAuditResults] = useState<ProtoAuditResult[] | null>(null);

  const activeFile = useMemo(
    () => files.find((f) => f.path === selectedPath) ?? files[0],
    [files, selectedPath],
  );

  const packets = useMemo(() => {
    if (!binaryOk || bytecode.length === 0) return [];
    return buildUploadSequence(bytecode);
  }, [binaryOk, bytecode]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRunProtocolAudit = () => {
    const out: ProtoAuditResult[] = [];

    // 1. Verify Bootloader / VM Flash address firewall boundaries
    const checkFirewall = (addr: number) =>
      addr >= VM_LIMITS.USER_FLASH_BASE &&
      addr + VM_LIMITS.PAGE_SIZE_BYTES <=
        VM_LIMITS.USER_FLASH_BASE + VM_LIMITS.USER_FLASH_BYTES &&
      (addr & (VM_LIMITS.PAGE_SIZE_BYTES - 1)) === 0;

    const bootBlocked = !checkFirewall(0x08000000);
    const vmBlocked = !checkFirewall(0x08002fc0);
    const unalignedBlocked = !checkFirewall(0x08003004);
    const userFirstOk = checkFirewall(0x08003000);
    const userLastOk = checkFirewall(0x08003fc0);

    out.push({
      name: 'Flash アドレスファイアウォール境界判定',
      passed: bootBlocked && vmBlocked && unalignedBlocked && userFirstOk && userLastOk,
      detail: `0x08000000/0x08002FC0/非整列=拒否, 0x08003000..0x08003FC0=許可`,
    });

    // 2. Verify WRITE_PAGE frame CRC16 encoding & corruption rejection
    const samplePage = new Uint8Array(64).fill(0x5a);
    const frame = encodeProtoFrame(PROTO_CMD.WRITE_PAGE, 0, samplePage);
    const calcCrc = crc16Ccitt(frame, 2, 5 + 64);
    const storedCrc = frame[69] | (frame[70] << 8);
    const corrupt = new Uint8Array(frame);
    corrupt[10] ^= 0xff;
    const corruptCrc = crc16Ccitt(corrupt, 2, 5 + 64);
    out.push({
      name: '71B WRITE_PAGE フレーム CRC16 検証',
      passed: frame.length === 71 && calcCrc === storedCrc && corruptCrc !== storedCrc,
      detail: `Frame=${frame.length}B, CRC=0x${storedCrc.toString(16).padStart(4, '0')}, 改ざん検出=${corruptCrc !== storedCrc}`,
    });

    // 3. Verify response frame decoder & status handling
    const ackBytes = makeSimulatedResponse(PROTO_CMD.WRITE_PAGE, PROTO_STATUS.OK, 3, 0);
    const ack = decodeProtoResponse(ackBytes);
    const badResp = makeSimulatedResponse(PROTO_CMD.WRITE_PAGE, PROTO_STATUS.CRC_ERR, 0, 0);
    badResp[7] ^= 0x01;
    const badDecoded = decodeProtoResponse(badResp);
    out.push({
      name: 'デバイス応答フレーム (8B) デコード ＆ 異常CRC検出',
      passed:
        ack !== null &&
        ack.validCrc &&
        ack.status === PROTO_STATUS.OK &&
        ack.arg0 === 3 &&
        badDecoded !== null &&
        !badDecoded.validCrc,
      detail: `正常応答 validCrc=${String(ack?.validCrc)}, 改ざん応答 validCrc=${String(badDecoded?.validCrc)}`,
    });

    // 4. Verify packet sequence page coverage
    const expectedPackets =
      binaryOk && bytecode.length > 0
        ? 1 + Math.ceil(bytecode.length / 64) + 1
        : 0;
    out.push({
      name: '現行バイトコードの 64B チャンク分割網羅性',
      passed: packets.length > 0 && packets.length === expectedPackets,
      detail: `PING + WRITE_PAGE×${Math.max(0, packets.length - 2)} + COMMIT_RUN = 計${packets.length}パケット`,
    });

    setAuditResults(out);
  };

  return (
    <section id="drivers-m3" className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            04. CH32V003 ペリフェラルドライバ ＆ Flash 自己書換プロトコル (M3)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            GPIO保護マップ、TIM1/TIM2 PWM・Tone、ADC1、I2C1、WS2812B 800kHz、および 0x08003000 保護付き 64B 高速 Flash 書換プロトコルです。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRunProtocolAudit}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>プロトコル＆Flash境界テスト</span>
          </button>
          <button
            type="button"
            onClick={() => downloadText(activeFile.path, activeFile.content)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{activeFile.path} を保存</span>
          </button>
        </div>
      </div>

      {/* Audit Result Panel */}
      {auditResults && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
            <span>M3 Flash自己書換・プロトコル検証結果</span>
            <span className="font-mono text-emerald-700 tabular-nums">
              {auditResults.filter((r) => r.passed).length} / {auditResults.length} 合格
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {auditResults.map((r) => (
              <div
                key={r.name}
                className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              >
                {r.passed ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div>
                  <div className="font-medium text-slate-900">{r.name}</div>
                  <div className="font-mono text-slate-600 mt-0.5">{r.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Upload Packet Sequence Preview */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
          <span className="font-semibold text-slate-900">
            UAPS-PROTO v1.0 転送シーケンス（現行バイトコード → 64B ページ単位フレーム）
          </span>
          <span className="font-mono text-slate-600 tabular-nums">
            総パケット数: {packets.length} · 115200bps UART1 / WebUSB互換
          </span>
        </div>
        <div className="max-h-56 overflow-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">#</th>
                <th className="px-4 py-2 font-medium">コマンド</th>
                <th className="px-4 py-2 font-medium">対象Flashアドレス</th>
                <th className="px-4 py-2 font-medium text-right">長</th>
                <th className="px-4 py-2 font-medium text-right">CRC16</th>
                <th className="px-4 py-2 font-medium">フレーム先頭</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {packets.map((p) => (
                <tr key={p.step} className="hover:bg-slate-50">
                  <td className="px-4 py-1.5 text-slate-500">{p.step}</td>
                  <td className="px-4 py-1.5 font-semibold text-slate-900">{p.cmdName}</td>
                  <td className="px-4 py-1.5 text-teal-800">
                    {p.targetAddr !== null
                      ? `0x${p.targetAddr.toString(16).padStart(8, '0')}`
                      : '-'}
                  </td>
                  <td className="px-4 py-1.5 text-right text-slate-700">{p.payloadLen}B</td>
                  <td className="px-4 py-1.5 text-right text-slate-700">
                    0x{p.crc16.toString(16).padStart(4, '0').toUpperCase()}
                  </td>
                  <td className="px-4 py-1.5 text-slate-500">
                    {Array.from(p.frameBytes.slice(0, 8))
                      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
                      .join(' ')}
                    {p.frameBytes.length > 8 ? ' ...' : ''}
                  </td>
                </tr>
              ))}
              {packets.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    有効なバイトコードが生成されると 64B 転送フレーム列がここに表示されます。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* M3 C Source Explorer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
          {files.map((file) => {
            const active = file.path === activeFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                  active ? 'bg-slate-900 text-white' : 'bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold">{file.path}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {file.content.split('\n').length} 行
                  </span>
                </div>
                <p
                  className={`mt-1 text-xs line-clamp-2 ${
                    active ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {file.description}
                </p>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-slate-600" aria-hidden="true" />
              <span className="font-mono text-xs font-semibold text-slate-900">
                {activeFile.title}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? 'コピー完了' : 'ソースをコピー'}</span>
            </button>
          </div>
          <pre className="max-h-[480px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-800">
            {activeFile.content}
          </pre>
        </div>
      </div>
    </section>
  );
}

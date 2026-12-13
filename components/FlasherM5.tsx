'use client';

import {useEffect, useMemo, useState} from 'react';
import {
  Cpu,
  Cable,
  CheckCircle2,
  Download,
  Package,
  Play,
  RefreshCw,
  ShieldCheck,
  StopCircle,
  Usb,
  XCircle,
} from 'lucide-react';
import {VM_LIMITS} from '@/lib/isa/opcodes';
import {crc16Ccitt} from '@/lib/isa/binary';
import {PREBUILT_VM_META} from '@/lib/firmware/prebuilt-vm';
import {PROTO_CMD} from '@/lib/protocol/uaps-proto';
import {
  flashFirmwareViaWebHid,
  flashViaWebSerial,
  flashViaWebUsb,
  getBrowserSupport,
  runLoopbackFlashTest,
  sendWebSerialControl,
  type BrowserSupportStatus,
  type FlashProgress,
  type FlashResult,
  type FlashTransport,
} from '@/lib/flasher/device-flasher';
import {
  E2E_VERIFICATION_STEPS,
  generateE2EGuideMarkdown,
  generateProjectBundleScript,
} from '@/lib/flasher/e2e-guide';

interface FlasherM5Props {
  bytecode: Uint8Array;
  binaryOk: boolean;
  sourceLabel: string;
}

const CHECKLIST_STORAGE_KEY = 'uiapduinoScratch.e2eChecklist.v1';

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const INITIAL_PROGRESS: FlashProgress = {
  phase: 'idle',
  currentPage: 0,
  totalPages: 0,
  bytesTransferred: 0,
  totalBytes: 0,
  percent: 0,
};

export default function FlasherM5({
  bytecode,
  binaryOk,
  sourceLabel,
}: FlasherM5Props) {
  const [transport, setTransport] = useState<FlashTransport>('webserial');
  const [support, setSupport] = useState<BrowserSupportStatus>({
    webSerial: false,
    webUsb: false,
    webHid: false,
    secureContext: false,
  });
  const [isFlashing, setIsFlashing] = useState<boolean>(false);
  const [progress, setProgress] = useState<FlashProgress>(INITIAL_PROGRESS);
  const [result, setResult] = useState<FlashResult | null>(null);
  const [logs, setLogs] = useState<string[]>([
    '待機中: 転送方式（WebSerial / WebUSB / ループバック検証）を選択してください。',
  ]);
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});

  // Detect browser WebSerial / WebUSB support & restore checklist on mount
  useEffect(() => {
    const detected = getBrowserSupport();
    let restored: Record<string, boolean> = {};
    try {
      const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          restored = parsed as Record<string, boolean>;
        }
      }
    } catch {
      // ignore storage parse error
    }

    const id = window.setTimeout(() => {
      setSupport(detected);
      setCheckedSteps(restored);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const binarySummary = useMemo(() => {
    const pages = Math.ceil(bytecode.length / VM_LIMITS.PAGE_SIZE_BYTES);
    const rawLen =
      bytecode.length >= 10 ? bytecode[6] | (bytecode[7] << 8) : bytecode.length;
    const crc16 =
      bytecode.length >= 10
        ? bytecode[8] | (bytecode[9] << 8)
        : crc16Ccitt(bytecode);
    return {
      pages,
      rawLen,
      paddedLen: bytecode.length,
      crc16,
    };
  }, [bytecode]);

  const appendLog = (line: string) => {
    const ts = new Date().toLocaleTimeString('ja-JP', {hour12: false});
    setLogs((prev) => [...prev.slice(-80), `[${ts}] ${line}`]);
  };

  const handleToggleChecklist = (id: string) => {
    setCheckedSteps((prev) => {
      const next = {...prev, [id]: !prev[id]};
      try {
        window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota error
      }
      return next;
    });
  };

  const handleStartFlash = async (overrideTransport?: FlashTransport) => {
    if (!binaryOk || bytecode.length === 0 || isFlashing) return;
    const activeTransport = overrideTransport ?? transport;
    setIsFlashing(true);
    setResult(null);
    setLogs([]);
    appendLog(`転送開始: ${sourceLabel} (${bytecode.length}B, 方式=${activeTransport})`);

    try {
      let res: FlashResult;
      if (activeTransport === 'webserial') {
        res = await flashViaWebSerial(bytecode, setProgress, appendLog);
      } else if (activeTransport === 'webusb' || activeTransport === 'webhid') {
        res = await flashViaWebUsb(bytecode, setProgress, appendLog);
      } else {
        res = await runLoopbackFlashTest(bytecode, setProgress, appendLog);
      }
      setResult(res);
    } finally {
      setIsFlashing(false);
    }
  };

  const handleFlashVmFirmware = async () => {
    if (isFlashing) return;
    setIsFlashing(true);
    setResult(null);
    setLogs([]);
    appendLog(
      `VM ファームウェア本体書込開始: ${PREBUILT_VM_META.fileName} (${PREBUILT_VM_META.sizeBytes}B -> 0x08000800)`,
    );
    try {
      const res = await flashFirmwareViaWebHid(setProgress, appendLog);
      setResult(res);
    } finally {
      setIsFlashing(false);
    }
  };

  const handleControlCmd = async (
    cmd: typeof PROTO_CMD.STOP_VM | typeof PROTO_CMD.REBOOT_BOOTLOADER,
  ) => {
    if (isFlashing) return;
    try {
      await sendWebSerialControl(cmd, appendLog);
    } catch (err) {
      appendLog(err instanceof Error ? err.message : '制御コマンド送信に失敗しました');
    }
  };

  const completedCount = useMemo(
    () => E2E_VERIFICATION_STEPS.filter((s) => Boolean(checkedSteps[s.id])).length,
    [checkedSteps],
  );

  return (
    <section id="flasher-m5" className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            06. ブラウザ実機書込 (WebSerial / WebUSB) ＆ E2E 検証手順 (M5)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            生成されたバイトコードをブラウザから直接 CH32V003 の 0x08003000 領域へ転送し、PC切断後も自律実行するまでの統合書込・検証コンソールです。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              downloadTextFile('README_E2E.md', generateE2EGuideMarkdown(), 'text/markdown;charset=utf-8')
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>実機検証手順書 (.md)</span>
          </button>
          <button
            type="button"
            onClick={() =>
              downloadTextFile(
                'export-uiapduino-fw.sh',
                generateProjectBundleScript(),
                'text/x-shellscript;charset=utf-8',
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Package className="h-3.5 w-3.5" aria-hidden="true" />
            <span>FW + .mjs 一式スクリプト (.sh)</span>
          </button>
        </div>
      </div>

      {/* Prebuilt Ready-to-Flash VM Firmware Banner (0x08000800) */}
      <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Cpu className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span className="font-display text-sm font-semibold text-slate-900">
                事前ビルド済み VM ファームウェア本体 (0x08000800)
              </span>
              <span className="font-mono text-xs text-teal-800 bg-white border border-teal-200 rounded px-2 py-0.5 tabular-nums">
                Flash {PREBUILT_VM_META.sizeBytes} B / 10 KB · RAM {PREBUILT_VM_META.ramBytes} B / 2 KB
              </span>
            </div>
            <p className="text-xs text-slate-600">
              RISC-V GCC + cnlohr/ch32fun でビルド済みのバイナリです。Windows に GCC を入れなくてもブラウザ（WebHID / RV003USB）または minichlink から直接書き込めます。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleFlashVmFirmware}
              disabled={isFlashing || !support.webHid}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Usb className="h-3.5 w-3.5" aria-hidden="true" />
              <span>VM本体を直接書込 (WebHID)</span>
            </button>
            <a
              href="/api/firmware?format=bin"
              download={PREBUILT_VM_META.fileName}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>uaps_vm.bin</span>
            </a>
            <a
              href="/api/firmware?format=hex"
              download={PREBUILT_VM_META.hexFileName}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>uaps_vm.hex</span>
            </a>
          </div>
        </div>
        <div className="font-mono text-[11px] text-slate-700 bg-white border border-teal-200/80 rounded px-3 py-1.5 overflow-x-auto">
          minichlink 直接書込例: .\ch32fun\minichlink\minichlink.exe -w prebuilt\uaps_vm.bin 0x08000800 -b · SHA256={PREBUILT_VM_META.sha256.slice(0, 16)}...
        </div>
      </div>

      {/* Main Split: Left Flasher Controls & Log | Right E2E Verification Checklist */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Dual-Transport Browser Flasher */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              書込ターゲット ＆ トランスポート選択
            </h3>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              0x08003000+ ({binarySummary.pages} / 64 頁)
            </span>
          </div>

          {/* Active Bytecode Metadata Strip */}
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div>
              <dt className="text-slate-500">入力ソース</dt>
              <dd className="font-mono font-semibold text-slate-900 truncate mt-0.5">
                {sourceLabel}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">有効 / 64B整列</dt>
              <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {binarySummary.rawLen} / {binarySummary.paddedLen} B
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">CRC16-CCITT</dt>
              <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                0x{binarySummary.crc16.toString(16).padStart(4, '0').toUpperCase()}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">バイナリ検証</dt>
              <dd
                className={`font-semibold mt-0.5 ${
                  binaryOk ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {binaryOk ? '書込可能 (OK)' : 'エラーあり'}
              </dd>
            </div>
          </dl>

          {/* Transport Tabs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setTransport('webserial')}
              className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                transport === 'webserial'
                  ? 'border-teal-700 bg-teal-50/40'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <Cable className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span className="font-mono text-[11px] text-slate-500">
                  {support.webSerial ? '利用可' : '非対応'}
                </span>
              </div>
              <div className="mt-1.5 text-xs font-semibold text-slate-900">WebSerial</div>
              <div className="text-[11px] text-slate-600">UART1 115200bps</div>
            </button>

            <button
              type="button"
              onClick={() => setTransport('webusb')}
              className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                transport === 'webusb'
                  ? 'border-teal-700 bg-teal-50/40'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <Usb className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span className="font-mono text-[11px] text-slate-500">
                  {support.webHid || support.webUsb ? '利用可' : '非対応'}
                </span>
              </div>
              <div className="mt-1.5 text-xs font-semibold text-slate-900">WebHID / USB</div>
              <div className="text-[11px] text-slate-600">RV003USB 1209:B803</div>
            </button>

            <button
              type="button"
              onClick={() => setTransport('loopback')}
              className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                transport === 'loopback'
                  ? 'border-teal-700 bg-teal-50/40'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span className="font-mono text-[11px] text-emerald-700">常時可</span>
              </div>
              <div className="mt-1.5 text-xs font-semibold text-slate-900">ループバック</div>
              <div className="text-[11px] text-slate-600">CRC再送含む仮想検証</div>
            </button>
          </div>

          {!support.secureContext && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              WebSerial / WebUSB を使用するには HTTPS または localhost のセキュアコンテキストが必要です。
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleStartFlash()}
              disabled={!binaryOk || bytecode.length === 0 || isFlashing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isFlashing
                  ? '書込実行中...'
                  : transport === 'loopback'
                    ? 'ループバック検証を実行'
                    : 'UIAPduino へ書き込む'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleStartFlash('loopback')}
              disabled={!binaryOk || bytecode.length === 0 || isFlashing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Dry-Run検証</span>
            </button>

            <button
              type="button"
              onClick={() => handleControlCmd(PROTO_CMD.STOP_VM)}
              disabled={!support.webSerial || isFlashing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>VM停止</span>
            </button>

            <button
              type="button"
              onClick={() => handleControlCmd(PROTO_CMD.REBOOT_BOOTLOADER)}
              disabled={!support.webSerial || isFlashing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bootloader再起動</span>
            </button>
          </div>

          {/* Transfer Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-mono text-slate-600 tabular-nums">
              <span>
                状態: {progress.phase} ({progress.currentPage}/{progress.totalPages} 頁)
              </span>
              <span>
                {progress.bytesTransferred} / {progress.totalBytes} B ({progress.percent}%)
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full transition-all duration-150 ${
                  result && !result.ok ? 'bg-red-600' : 'bg-teal-700'
                }`}
                style={{width: `${progress.percent}%`}}
              />
            </div>
          </div>

          {result && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                result.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-red-200 bg-red-50 text-red-900'
              }`}
            >
              {result.ok ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" aria-hidden="true" />
              ) : (
                <XCircle className="h-4 w-4 text-red-600 mt-0.5 shrink-0" aria-hidden="true" />
              )}
              <div>
                <div className="font-semibold">{result.message}</div>
                <div className="font-mono text-[11px] opacity-80 mt-0.5 tabular-nums">
                  elapsed={result.elapsedMs}ms · retries={result.retries} · pages={result.pagesWritten}
                </div>
              </div>
            </div>
          )}

          {/* Transfer Log */}
          <div className="rounded-lg border border-slate-200 bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-slate-100 h-44 overflow-auto">
            {logs.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>

        {/* Right: Step-by-Step Hardware E2E Verification Checklist */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              実機エンドツーエンド検証チェックリスト
            </h3>
            <span className="font-mono text-xs font-semibold text-teal-700 tabular-nums">
              {completedCount} / {E2E_VERIFICATION_STEPS.length} 完了
            </span>
          </div>

          <div className="space-y-3">
            {E2E_VERIFICATION_STEPS.map((item) => {
              const checked = Boolean(checkedSteps[item.id]);
              return (
                <label
                  key={item.id}
                  className={`block rounded-lg border p-3.5 transition-colors cursor-pointer ${
                    checked
                      ? 'border-emerald-300 bg-emerald-50/40'
                      : 'border-slate-200 bg-slate-50/60 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleChecklist(item.id)}
                      className="mt-1 h-4 w-4 accent-teal-700 shrink-0"
                    />
                    <div className="space-y-1 text-xs min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-teal-800">
                          {item.stepNo}
                        </span>
                        <span className="font-semibold text-slate-900">{item.title}</span>
                      </div>
                      <p className="text-slate-600 leading-relaxed">{item.detail}</p>
                      <div className="font-mono text-[11px] text-slate-800 bg-white border border-slate-200 rounded px-2 py-1">
                        実行: {item.commandOrTarget}
                      </div>
                      <div className="text-[11px] text-emerald-800">
                        合格基準: {item.expectedOutcome}
                      </div>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

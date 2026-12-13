'use client';

import {useMemo, useState} from 'react';
import {motion} from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  HardDrive,
  Search,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  ISA_OPCODES,
  MEMORY_MAP,
  SRAM_BUDGET,
  UIAPDUINO_PINS,
  VM_LIMITS,
  type OpcodeCategory,
} from '@/lib/isa/opcodes';
import {
  ISA_PRESETS,
  assembleProgram,
  formatTriggerLabel,
} from '@/lib/isa/binary';
import {generateIsaCHeader, generateIsaMarkdown} from '@/lib/isa/spec-markdown';
import VmSimulatorPanel from '@/components/VmSimulatorPanel';
import FirmwareViewerM2 from '@/components/FirmwareViewerM2';
import FirmwareDriversM3 from '@/components/FirmwareDriversM3';
import BlockTranspilerM4 from '@/components/BlockTranspilerM4';
import FlasherM5 from '@/components/FlasherM5';

type OutputViewTab = 'disasm' | 'hex' | 'cheader';

const CATEGORY_OPTIONS: Array<{id: 'all' | OpcodeCategory; label: string}> = [
  {id: 'all', label: 'すべて'},
  {id: 'system', label: 'システム'},
  {id: 'stack', label: 'スタック'},
  {id: 'control', label: '制御・分岐'},
  {id: 'variable', label: '変数'},
  {id: 'math', label: '算術・変換'},
  {id: 'logic', label: '比較・論理'},
  {id: 'peripheral', label: 'ペリフェラル'},
  {id: 'extension', label: '拡張'},
];

const MILESTONES = [
  {id: 'M1', title: '汎用スタックVM ISA策定', status: '完了'},
  {id: 'M2', title: 'CH32V003 VMコア実装', status: '完了'},
  {id: 'M3', title: 'ペリフェラル＆Flash書換', status: '完了'},
  {id: 'M4', title: 'Xcratch .mjs & AST変換', status: '完了'},
  {id: 'M5', title: 'WebUSB/WebSerial実機検証', status: '完了'},
] as const;

function downloadBlob(filename: string, data: Uint8Array | string, mime: string) {
  const payload =
    typeof data === 'string' ? data : new Uint8Array(data).buffer;
  const blob = new Blob([payload], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function WorkbenchM1() {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(ISA_PRESETS[0].id);
  const [asmSource, setAsmSource] = useState<string>(ISA_PRESETS[0].source);
  const [outputTab, setOutputTab] = useState<OutputViewTab>('disasm');
  const [opcodeCategory, setOpcodeCategory] = useState<'all' | OpcodeCategory>('all');
  const [opcodeQuery, setOpcodeQuery] = useState<string>('');
  const [copiedHex, setCopiedHex] = useState<boolean>(false);
  const [astOverride, setAstOverride] = useState<{
    bytes: Uint8Array;
    ok: boolean;
    label: string;
  } | null>(null);

  const assembly = useMemo(() => assembleProgram(asmSource), [asmSource]);
  const cHeaderSource = useMemo(() => generateIsaCHeader(), []);
  const activeBytes = astOverride ? astOverride.bytes : assembly.bytes;
  const activeBinaryOk = astOverride ? astOverride.ok : assembly.ok;
  const activeSourceLabel = astOverride
    ? astOverride.label
    : `アセンブラ (.uasm: ${selectedPresetId})`;

  const filteredOpcodes = useMemo(() => {
    const q = opcodeQuery.trim().toLowerCase();
    return ISA_OPCODES.filter((op) => {
      const catMatch = opcodeCategory === 'all' || op.category === opcodeCategory;
      if (!catMatch) return false;
      if (!q) return true;
      const hex = `0x${op.code.toString(16).padStart(2, '0')}`;
      return (
        op.mnemonic.toLowerCase().includes(q) ||
        op.summary.toLowerCase().includes(q) ||
        hex.includes(q)
      );
    });
  }, [opcodeCategory, opcodeQuery]);

  const totalSramUsed = useMemo(
    () => SRAM_BUDGET.reduce((sum, item) => sum + item.bytes, 0),
    [],
  );

  const hexRows = useMemo(() => {
    const rows: Array<{addr: number; hex: string[]; ascii: string}> = [];
    for (let i = 0; i < assembly.bytes.length; i += 16) {
      const slice = assembly.bytes.slice(i, i + 16);
      const hex = Array.from(slice).map((b) => b.toString(16).padStart(2, '0').toUpperCase());
      const ascii = Array.from(slice)
        .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
        .join('');
      rows.push({addr: VM_LIMITS.USER_FLASH_BASE + i, hex, ascii});
    }
    return rows;
  }, [assembly.bytes]);

  const handleSelectPreset = (presetId: string) => {
    const found = ISA_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setSelectedPresetId(found.id);
    setAsmSource(found.source);
    setAstOverride(null);
  };

  const handleCopyHex = async () => {
    const text = Array.from(assembly.bytes)
      .map((b) => `0x${b.toString(16).padStart(2, '0')}`)
      .join(', ');
    await navigator.clipboard.writeText(text);
    setCopiedHex(true);
    setTimeout(() => setCopiedHex(false), 1800);
  };

  const handleExportIsaMarkdown = () => {
    downloadBlob('UAPS_ISA_v1.md', generateIsaMarkdown(), 'text/markdown;charset=utf-8');
  };

  const handleDownloadBin = () => {
    if (!assembly.ok || assembly.bytes.length === 0) return;
    downloadBlob(`${selectedPresetId}.uaps.bin`, assembly.bytes, 'application/octet-stream');
  };

  const handleDownloadHeader = () => {
    downloadBlob('isa_opcodes.h', cHeaderSource, 'text/plain;charset=utf-8');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-3.5">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            UIAPduinoScratch
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#assembler"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              アセンブラ
            </a>
            <a
              href="#simulator"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              VMシミュレータ
            </a>
            <a
              href="#drivers-m3"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              ドライバ・書換
            </a>
            <a
              href="#xcratch-m4"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Xcratch変換
            </a>
            <a
              href="#flasher-m5"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              実機書込 (M5)
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleExportIsaMarkdown}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>ISA仕様書を出力</span>
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1440px] px-6 py-8 space-y-10">
        {/* Hero / Architecture Summary + KPI Strip */}
        <section className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-center space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
                <span>マイルストーン M5 (M1–M5 統合完成)</span>
                <span aria-hidden="true">·</span>
                <span>UAPS-ISA v1.0</span>
                <span aria-hidden="true">·</span>
                <span>ターゲット: WCH CH32V003F4U6 (RV32EC)</span>
              </div>
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance leading-tight">
                自由なScratchブロックを、16KBマイコンの汎用バイトコードVMへ。
              </h1>
              <p className="max-w-2xl text-base text-slate-600 leading-relaxed">
                Xcratch の標準ブロック・ネスト数式・制御構文・マルチイベントを汎用スタックマシン命令セット（UAPS-ISA v1.0）へ変換し、ch32v003fun ベースの協調4タスクVMコアへ WebSerial / WebUSB で直接書き込みます。
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="#flasher-m5"
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Terminal className="h-4 w-4" aria-hidden="true" />
                  <span>実機書込コンソールへ</span>
                </a>
                <button
                  type="button"
                  onClick={handleDownloadHeader}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileCode2 className="h-4 w-4" aria-hidden="true" />
                  <span>isa_opcodes.h を保存</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  CH32V003 VM アーキテクチャ仕様
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  Little Endian
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
                <div>
                  <dt className="text-xs text-slate-500">同時実行タスク数</dt>
                  <dd className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {VM_LIMITS.MAX_TASKS} タスク
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">計算スタック深さ</dt>
                  <dd className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {VM_LIMITS.STACK_DEPTH} 段 (int32)
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">グローバル変数</dt>
                  <dd className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {VM_LIMITS.MAX_GLOBALS} スロット
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">ユーザーFlash領域</dt>
                  <dd className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    4,096 B (64頁)
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">静的SRAM使用見積</dt>
                  <dd className="font-mono text-lg font-semibold text-teal-700 tabular-nums">
                    {totalSramUsed} / 2,048 B
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">定義済み命令数</dt>
                  <dd className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {ISA_OPCODES.length} 命令
                  </dd>
                </div>
              </dl>
              <div className="border-t border-slate-200 pt-3 text-xs text-slate-500">
                WebUSB (RV003USB互換) · WebSerial · 64Bページアライメント + CRC16-CCITT
              </div>
            </div>
          </div>

          {/* M1-M5 Milestone Strip */}
          <div
            id="roadmap"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 border-t border-b border-slate-200 py-4"
          >
            {MILESTONES.map((m) => {
              const isCurrent = m.id === 'M5';
              const isDone = m.id !== 'M5';
              return (
                <div
                  key={m.id}
                  className={`rounded-lg border px-4 py-3 ${
                    isCurrent
                      ? 'border-teal-700 bg-white'
                      : isDone
                        ? 'border-emerald-700/40 bg-white'
                        : 'border-slate-200 bg-slate-100/70'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span
                      className={`font-mono font-semibold ${
                        isCurrent
                          ? 'text-teal-700'
                          : isDone
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {m.id}
                    </span>
                    <span
                      className={
                        isCurrent
                          ? 'font-medium text-teal-700'
                          : isDone
                            ? 'font-medium text-emerald-700'
                            : 'text-slate-500'
                      }
                    >
                      {m.status}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-slate-900 truncate">
                    {m.title}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Interactive Assembler & Binary Validator Studio */}
        <section id="assembler" className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                01. 対話型アセンブラ ＆ バイナリ検証スタジオ
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                UAPS-ISA 命令を即座にバイトコードへ変換し、32Bヘッダ・CRC16・64Bページ境界・静的スタック深度を検証します。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {ISA_PRESETS.map((preset) => {
                const active = preset.id === selectedPresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.title.split(':')[0]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Assembly Editor */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                <span className="text-xs font-semibold text-slate-700">
                  アセンブリソース (.uasm)
                </span>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {asmSource.split('\n').length} 行
                </span>
              </div>
              <textarea
                value={asmSource}
                onChange={(e) => {
                  setAsmSource(e.target.value);
                  setAstOverride(null);
                }}
                spellCheck={false}
                aria-label="UAPS-ISA アセンブリソース入力"
                className="h-[440px] w-full resize-none bg-white p-4 font-mono text-xs leading-relaxed text-slate-900 focus:outline-none"
              />
              <div className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                {ISA_PRESETS.find((p) => p.id === selectedPresetId)?.description ??
                  'カスタムアセンブリを編集中'}
              </div>
            </div>

            {/* Right: Binary Inspector, Header, Page Grid, Disassembly */}
            <div className="lg:col-span-7 space-y-4">
              {/* Diagnostics Banner */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    {assembly.ok ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />
                    )}
                    <span className="text-sm font-semibold text-slate-900">
                      {assembly.ok ? 'バイナリ検証: 正常' : 'バイナリ検証: エラー検出'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyHex}
                      disabled={!assembly.ok}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {copiedHex ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{copiedHex ? 'コピー完了' : 'Hex配列コピー'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadBin}
                      disabled={!assembly.ok}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>.uaps.bin 保存</span>
                    </button>
                  </div>
                </div>

                {/* Diagnostic list */}
                <ul className="space-y-1.5 text-xs">
                  {assembly.diagnostics.map((d, idx) => (
                    <li
                      key={`${d.severity}-${idx}`}
                      className="flex items-start gap-2 text-slate-700"
                    >
                      {d.severity === 'error' && (
                        <XCircle
                          className="h-3.5 w-3.5 text-red-600 mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {d.severity === 'warning' && (
                        <AlertTriangle
                          className="h-3.5 w-3.5 text-amber-600 mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {d.severity === 'info' && (
                        <CheckCircle2
                          className="h-3.5 w-3.5 text-emerald-600 mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span className="font-mono">{d.message}</span>
                    </li>
                  ))}
                </ul>

                {/* Header Metadata & 64B Page Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-slate-200 pt-3 text-xs">
                  <div>
                    <span className="text-slate-500">有効コードサイズ</span>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {assembly.rawCodeBytes} B / 4,096 B
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">64B 境界パディング後</span>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {assembly.paddedBytes} B ({assembly.pagesUsed} 頁)
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">CRC16-CCITT</span>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      0x{assembly.crc16.toString(16).padStart(4, '0').toUpperCase()}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">推定最大スタック</span>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {assembly.maxEstimatedStack} / {VM_LIMITS.STACK_DEPTH} 段
                    </div>
                  </div>
                </div>

                {/* Task Entries & 64-Page Map */}
                {assembly.taskEntries.length > 0 && (
                  <div className="border-t border-slate-200 pt-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-700">
                        ヘッダ内タスクエントリ ({assembly.taskEntries.length}/4)
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        Flash ページ使用率: {assembly.pagesUsed}/64 pages (0x08003000+)
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {assembly.taskEntries.map((entry, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
                        >
                          <span className="font-medium text-slate-800">
                            Task {idx}: {formatTriggerLabel(entry.triggerType, entry.triggerParam)}
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums">
                            +0x{entry.entryOffset.toString(16).padStart(4, '0')}
                          </span>
                        </div>
                      ))}
                    </div>
                    {/* 64 Flash Pages Occupancy Bar */}
                    <div
                      className="grid grid-cols-32 gap-0.5 pt-1"
                      aria-label="ユーザーFlash 64ページ占有マップ"
                    >
                      {Array.from({length: VM_LIMITS.USER_FLASH_PAGES}).map((_, pageIdx) => {
                        const used = pageIdx < assembly.pagesUsed;
                        return (
                          <div
                            key={pageIdx}
                            title={`Page ${pageIdx}: 0x${(
                              VM_LIMITS.USER_FLASH_BASE +
                              pageIdx * 64
                            )
                              .toString(16)
                              .toUpperCase()}`}
                            className={`h-2.5 rounded-[2px] ${
                              used ? 'bg-teal-700' : 'bg-slate-200'
                            }`}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Disassembly / Hex / C Header Tabs */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2">
                  <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5">
                    {(
                      [
                        {id: 'disasm', label: '逆アセンブリ'},
                        {id: 'hex', label: 'Hex ダンプ (64B整列)'},
                        {id: 'cheader', label: 'isa_opcodes.h'},
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setOutputTab(tab.id)}
                        className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          outputTab === tab.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    {assembly.instructions.length} ops
                  </span>
                </div>

                <motion.div
                  key={outputTab}
                  initial={{opacity: 0, y: 3}}
                  animate={{opacity: 1, y: 0}}
                  transition={{duration: 0.15}}
                  className="max-h-[300px] overflow-auto"
                >
                  {outputTab === 'disasm' && (
                    <table className="w-full text-left font-mono text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="px-4 py-2 font-medium">オフセット</th>
                          <th className="px-4 py-2 font-medium">機械語</th>
                          <th className="px-4 py-2 font-medium">命令</th>
                          <th className="px-4 py-2 font-medium">オペランド / 分岐先</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {assembly.instructions.map((ins) => (
                          <tr key={ins.offset} className="hover:bg-slate-50">
                            <td className="px-4 py-1.5 text-slate-500">
                              0x{ins.offset.toString(16).padStart(4, '0')}
                            </td>
                            <td className="px-4 py-1.5 text-slate-600">
                              {ins.bytes
                                .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
                                .join(' ')}
                            </td>
                            <td className="px-4 py-1.5 font-semibold text-slate-900">
                              {ins.mnemonic}
                            </td>
                            <td className="px-4 py-1.5 text-teal-800">
                              {ins.targetOffset !== null
                                ? `rel=${ins.operand} (-> 0x${ins.targetOffset
                                    .toString(16)
                                    .padStart(4, '0')})`
                                : ins.operand !== null
                                  ? ins.operand
                                  : '-'}
                            </td>
                          </tr>
                        ))}
                        {assembly.instructions.length === 0 && (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                              有効な命令がありません。ソースコードを確認してください。
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {outputTab === 'hex' && (
                    <div className="p-4 font-mono text-xs space-y-1 tabular-nums">
                      {hexRows.map((row) => (
                        <div key={row.addr} className="flex items-center gap-4">
                          <span className="text-slate-500 shrink-0">
                            0x{row.addr.toString(16).padStart(8, '0')}
                          </span>
                          <span className="text-slate-800 flex-1">
                            {row.hex.join(' ')}
                          </span>
                          <span className="text-slate-400 hidden sm:inline">
                            |{row.ascii}|
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {outputTab === 'cheader' && (
                    <pre className="p-4 font-mono text-xs leading-relaxed text-slate-800">
                      {cHeaderSource}
                    </pre>
                  )}
                </motion.div>
              </div>
            </div>
          </div>
        </section>

        {astOverride && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-700/40 bg-white px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-slate-800">
              <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" aria-hidden="true" />
              <span>
                現在の VM シミュレータ・書込パケット対象: <strong className="font-mono text-teal-800">{astOverride.label}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAstOverride(null)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              アセンブラ出力へ戻す
            </button>
          </div>
        )}

        {/* M2 VM Simulator & Virtual Board */}
        <VmSimulatorPanel bytecode={activeBytes} binaryOk={activeBinaryOk} />

        {/* M2 CH32V003 C Firmware Sources */}
        <FirmwareViewerM2 />

        {/* M3 Peripheral Drivers & Flash Protocol */}
        <FirmwareDriversM3 bytecode={activeBytes} binaryOk={activeBinaryOk} />

        {/* M4 Xcratch .mjs & Generic Blockly AST Transpiler */}
        <BlockTranspilerM4
          onApplyBytecode={(bytes, ok, label) => {
            setAstOverride({bytes, ok, label});
          }}
        />

        {/* M5 Browser WebSerial / WebUSB Flasher & E2E Hardware Guide */}
        <FlasherM5
          bytecode={activeBytes}
          binaryOk={activeBinaryOk}
          sourceLabel={activeSourceLabel}
        />

        {/* ISA Opcode Table */}
        <section id="isa-spec" className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                07. UAPS-ISA v1.0 命令セット仕様（{ISA_OPCODES.length} 命令）
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                すべての Blockly 制御構文・ネスト数式・論理式・ペリフェラル操作をカバーする1バイト命令体系です。
              </p>
            </div>

            <div className="relative w-full md:w-72">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={opcodeQuery}
                onChange={(e) => setOpcodeQuery(e.target.value)}
                placeholder="命令名・Hex・動作で検索"
                aria-label="命令セット検索"
                className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>

          {/* Category Filter Tabs */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit">
            {CATEGORY_OPTIONS.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setOpcodeCategory(cat.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  opcodeCategory === cat.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Opcode</th>
                  <th className="px-4 py-2.5 font-medium">ニーモニック</th>
                  <th className="px-4 py-2.5 font-medium">オペランド</th>
                  <th className="px-4 py-2.5 font-medium text-right">長</th>
                  <th className="px-4 py-2.5 font-medium text-right">スタック</th>
                  <th className="px-4 py-2.5 font-medium">動作概要</th>
                  <th className="px-4 py-2.5 font-medium">C VM セマンティクス</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOpcodes.map((op) => (
                  <tr key={op.code} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-mono text-xs font-semibold text-teal-800 tabular-nums">
                      0x{op.code.toString(16).padStart(2, '0').toUpperCase()}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs font-semibold text-slate-900">
                      {op.mnemonic}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-600">
                      {op.operandType}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-700 text-right tabular-nums">
                      {op.sizeBytes}B
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-700 text-right tabular-nums">
                      -{op.stackPop} / +{op.stackPush}
                    </td>
                    <td className="px-4 py-2 text-xs text-slate-800">{op.summary}</td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-500">
                      {op.cSemantics}
                    </td>
                  </tr>
                ))}
                {filteredOpcodes.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                      条件に一致する命令はありません。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Flash Memory Map, SRAM 2KB Budget, UIAPduino Pinout */}
        <section id="memory-pins" className="space-y-8">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              08. CH32V003 メモリマップ ＆ UIAPduino ピン配置
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Flash 16KB / SRAM 2KB の厳格な静的配分と、UIAPduino Pro Micro 互換ボードの保護ピン設計です。
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Flash Map */}
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4 text-slate-600" aria-hidden="true" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Flash 16KB (64B × 256頁) パーティション
                  </h3>
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  16,384 B
                </span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">領域</th>
                    <th className="px-4 py-2.5 font-medium">アドレス</th>
                    <th className="px-4 py-2.5 font-medium text-right">容量</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {MEMORY_MAP.map((row) => (
                    <tr key={row.region}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{row.region}</div>
                        <div className="text-slate-500 mt-0.5">{row.role}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        0x{row.startAddr.toString(16).padStart(8, '0')}
                        <br />
                        0x{row.endAddr.toString(16).padStart(8, '0')}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 text-right tabular-nums whitespace-nowrap">
                        {row.sizeBytes.toLocaleString()} B
                        <div className="font-normal text-slate-500">{row.pages} pages</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* SRAM Budget */}
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-slate-600" aria-hidden="true" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    SRAM 2KB (2,048B) 静的確保内訳
                  </h3>
                </div>
                <span className="font-mono text-xs font-semibold text-teal-700 tabular-nums">
                  残余 {2048 - totalSramUsed} B
                </span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">メモリ用途</th>
                    <th className="px-4 py-2.5 font-medium">区分</th>
                    <th className="px-4 py-2.5 font-medium text-right">消費</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {SRAM_BUDGET.map((s) => (
                    <tr key={s.item}>
                      <td className="px-4 py-2">
                        <div className="font-medium text-slate-900">{s.item}</div>
                        <div className="text-slate-500">{s.note}</div>
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600 whitespace-nowrap">
                        {s.section}
                      </td>
                      <td className="px-4 py-2 font-mono font-semibold text-slate-900 text-right tabular-nums whitespace-nowrap">
                        {s.bytes} B
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-semibold">
                    <td className="px-4 py-2.5 text-slate-900">合計消費見込 / 上限 2,048 B</td>
                    <td className="px-4 py-2.5 font-mono text-teal-700">
                      {Math.round((totalSramUsed / 2048) * 100)}% 使用
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-900 text-right tabular-nums">
                      {totalSramUsed} B
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* UIAPduino Standard Pinout Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                UIAPduino 標準ピンマッピング (20ピン互換 · 保護ピン分離)
              </h3>
              <span className="text-xs text-slate-500">
                ユーザー開放 12 ピン (ID 0..11) · システム保護 3 ピン (PD1, PD3, PD4)
              </span>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">論理ID</th>
                  <th className="px-4 py-2.5 font-medium">ボード表記</th>
                  <th className="px-4 py-2.5 font-medium">MCUピン</th>
                  <th className="px-4 py-2.5 font-medium">ADC</th>
                  <th className="px-4 py-2.5 font-medium">PWMタイマ</th>
                  <th className="px-4 py-2.5 font-medium">機能・保護ルール</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {UIAPDUINO_PINS.map((pin) => (
                  <tr
                    key={pin.mcuPin}
                    className={pin.protected ? 'bg-amber-50/40' : 'hover:bg-slate-50'}
                  >
                    <td className="px-4 py-2 font-mono font-semibold tabular-nums">
                      {pin.logicalId !== null ? (
                        <span className="text-teal-800">{pin.logicalId}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700">
                          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                          保護
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 font-mono text-slate-800">{pin.arduinoPin}</td>
                    <td className="px-4 py-2 font-mono font-semibold text-slate-900">
                      {pin.mcuPin}
                    </td>
                    <td className="px-4 py-2 font-mono text-slate-600">{pin.adcChannel}</td>
                    <td className="px-4 py-2 font-mono text-slate-600">{pin.pwmTimer}</td>
                    <td className="px-4 py-2 text-slate-700">{pin.specialRole}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="mt-12 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-col sm:flex-row items-center justify-between gap-4 px-6 py-5 text-xs text-slate-500">
          <span>UIAPduinoScratch — CH32V003 汎用バイトコードVM 開発環境</span>
          <span>UAPS-ISA v1.0 · マイルストーン M1–M5 統合完成</span>
        </div>
      </footer>
    </div>
  );
}

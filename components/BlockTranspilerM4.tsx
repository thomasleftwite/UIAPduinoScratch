'use client';

import {useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Blocks,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Play,
  Plus,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  BLOCKLY_PRESETS,
  createDefaultRegistry,
  transpileBlocklyAst,
  type AstTraceNode,
  type BlockTreeMap,
} from '@/lib/compiler/blockly-ast';
import {generateXcratchExtensionMjs} from '@/lib/xcratch/extension-generator';

interface BlockTranspilerM4Props {
  onApplyBytecode: (bytes: Uint8Array, ok: boolean, label: string) => void;
}

const STORAGE_KEY = 'uiapduinoScratch.workspace.v1';

function downloadMjs(filename: string, content: string) {
  const blob = new Blob([content], {type: 'application/javascript;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const KIND_LABELS: Record<string, string> = {
  hat: 'HAT',
  statement: 'STMT',
  substack: 'C-BLK',
  reporter: 'RPT',
  boolean: 'BOOL',
};

function AstTreeView({nodes, depth = 0}: {nodes: AstTraceNode[]; depth?: number}) {
  return (
    <ul className={depth === 0 ? 'space-y-1.5' : 'mt-1 ml-4 border-l border-slate-200 pl-3 space-y-1'}>
      {nodes.map((node) => (
        <li key={`${node.blockId}-${node.offsetStart}`} className="text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono text-[11px] font-semibold text-teal-800 shrink-0">
                {KIND_LABELS[node.kind] ?? node.kind}
              </span>
              <span className="font-mono text-slate-900 truncate">{node.opcode}</span>
              <span className="font-mono text-[11px] text-slate-400">({node.blockId})</span>
            </div>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
              +0x{node.offsetStart.toString(16).padStart(2, '0')}..0x
              {node.offsetEnd.toString(16).padStart(2, '0')} ({node.offsetEnd - node.offsetStart}B)
            </span>
          </div>
          {node.children.length > 0 && (
            <AstTreeView nodes={node.children} depth={depth + 1} />
          )}
        </li>
      ))}
    </ul>
  );
}

export default function BlockTranspilerM4({
  onApplyBytecode,
}: BlockTranspilerM4Props) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(BLOCKLY_PRESETS[0].id);
  const [jsonText, setJsonText] = useState<string>(() =>
    JSON.stringify(BLOCKLY_PRESETS[0].blocks, null, 2),
  );
  const [viewMode, setViewMode] = useState<'ast' | 'json' | 'mjs' | 'registry'>('ast');
  const [customBlockEnabled, setCustomBlockEnabled] = useState<boolean>(false);
  const [copiedMjs, setCopiedMjs] = useState<boolean>(false);
  const [appliedFlash, setAppliedFlash] = useState<boolean>(false);
  const [newPin, setNewPin] = useState<number>(2);
  const [newWaitMs, setNewWaitMs] = useState<number>(250);

  const mjsSource = useMemo(() => generateXcratchExtensionMjs(), []);

  // Load persisted workspace JSON if present
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as {presetId?: string; json?: string};
        if (parsed.json && typeof parsed.json === 'string') {
          const id = window.setTimeout(() => {
            if (parsed.presetId) setSelectedPresetId(parsed.presetId);
            setJsonText(parsed.json!);
          }, 0);
          return () => window.clearTimeout(id);
        }
      }
    } catch {
      // Ignore malformed localStorage
    }
  }, []);

  const persistWorkspace = (presetId: string, json: string) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({presetId, json}));
    } catch {
      // Ignore quota errors
    }
  };

  const parsedBlocks = useMemo<{blocks: BlockTreeMap | null; parseError: string | null}>(() => {
    try {
      const obj = JSON.parse(jsonText) as unknown;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return {blocks: null, parseError: 'blocks._blocks はオブジェクト形式である必要があります'};
      }
      return {blocks: obj as BlockTreeMap, parseError: null};
    } catch (e) {
      return {
        blocks: null,
        parseError: e instanceof Error ? e.message : 'JSONパースエラー',
      };
    }
  }, [jsonText]);

  const registry = useMemo(() => {
    const reg = createDefaultRegistry();
    if (customBlockEnabled) {
      reg.registerStatement('custom_oled_clear', (_b, ctx) => {
        ctx.emitU8(0xe0); // OP_SYSCALL
        ctx.emitU8(0x10); // OLED clear hook
      });
    }
    return reg;
  }, [customBlockEnabled]);

  const transpileResult = useMemo(() => {
    if (!parsedBlocks.blocks) return null;
    return transpileBlocklyAst(parsedBlocks.blocks, registry);
  }, [parsedBlocks, registry]);

  const registeredOpcodes = useMemo(() => registry.listRegisteredOpcodes(), [registry]);

  const handleSelectPreset = (presetId: string) => {
    const found = BLOCKLY_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    const text = JSON.stringify(found.blocks, null, 2);
    setSelectedPresetId(found.id);
    setJsonText(text);
    persistWorkspace(found.id, text);
  };

  const handleResetWorkspace = () => {
    handleSelectPreset(BLOCKLY_PRESETS[0].id);
  };

  const handleAppendToggleWait = () => {
    if (!parsedBlocks.blocks) return;
    const clone: BlockTreeMap = structuredClone(parsedBlocks.blocks);
    const hat = Object.values(clone).find((b) => (!b.parent || b.topLevel) && b.opcode === 'event_whenflagclicked');
    if (!hat) return;

    // Find tail of the top-level hat chain
    let tail = hat;
    let guard = 0;
    while (tail.next && clone[tail.next] && guard++ < 256) {
      tail = clone[tail.next];
    }

    const suffix = Date.now().toString(36).slice(-4);
    const togId = `tog_${suffix}`;
    const pinId = `pin_${suffix}`;
    const waitId = `wait_${suffix}`;
    const msId = `ms_${suffix}`;

    tail.next = togId;
    clone[togId] = {
      id: togId,
      opcode: 'uiapduino_digitalToggle',
      next: waitId,
      parent: tail.id,
      inputs: {PIN: {name: 'PIN', block: null, shadow: pinId}},
      fields: {},
    };
    clone[pinId] = {
      id: pinId,
      opcode: 'math_number',
      next: null,
      parent: togId,
      shadow: true,
      inputs: {},
      fields: {NUM: {name: 'NUM', value: newPin}},
    };
    clone[waitId] = {
      id: waitId,
      opcode: 'uiapduino_waitMs',
      next: null,
      parent: togId,
      inputs: {MS: {name: 'MS', block: null, shadow: msId}},
      fields: {},
    };
    clone[msId] = {
      id: msId,
      opcode: 'math_number',
      next: null,
      parent: waitId,
      shadow: true,
      inputs: {},
      fields: {NUM: {name: 'NUM', value: newWaitMs}},
    };

    const nextText = JSON.stringify(clone, null, 2);
    setJsonText(nextText);
    persistWorkspace(selectedPresetId, nextText);
  };

  const handleAppendCustomBlock = () => {
    if (!parsedBlocks.blocks) return;
    setCustomBlockEnabled(true);
    const clone: BlockTreeMap = structuredClone(parsedBlocks.blocks);
    const hat = Object.values(clone).find((b) => (!b.parent || b.topLevel));
    if (!hat) return;
    let tail = hat;
    let guard = 0;
    while (tail.next && clone[tail.next] && guard++ < 256) {
      tail = clone[tail.next];
    }
    const id = `oled_${Date.now().toString(36).slice(-4)}`;
    tail.next = id;
    clone[id] = {
      id,
      opcode: 'custom_oled_clear',
      next: null,
      parent: tail.id,
      inputs: {},
      fields: {},
    };
    const nextText = JSON.stringify(clone, null, 2);
    setJsonText(nextText);
    persistWorkspace(selectedPresetId, nextText);
  };

  const handleApplyToVm = () => {
    if (!transpileResult || !transpileResult.ok) return;
    onApplyBytecode(
      transpileResult.bytes,
      true,
      `Blockly AST (${transpileResult.taskEntries.length}タスク / ${transpileResult.rawCodeBytes}B)`,
    );
    setAppliedFlash(true);
    setTimeout(() => setAppliedFlash(false), 1800);
  };

  const handleCopyMjs = async () => {
    await navigator.clipboard.writeText(mjsSource);
    setCopiedMjs(true);
    setTimeout(() => setCopiedMjs(false), 1800);
  };

  return (
    <section id="xcratch-m4" className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            05. Xcratch 拡張機能 (.mjs) ＆ 汎用 Blockly AST トランスパイラ (M4)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Scratch VM の `blocks._blocks` を5種の汎用構文ノードとして再帰走査し、バックパッチ方式で任意のネスト式・制御構文をバイトコードへ変換します。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleApplyToVm}
            disabled={!transpileResult?.ok}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {appliedFlash ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{appliedFlash ? 'VMへ転送済み' : 'AST変換結果をVMへ読込'}</span>
          </button>

          <button
            type="button"
            onClick={() => downloadMjs('uiapduino-scratch.mjs', mjsSource)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>uiapduino-scratch.mjs 保存</span>
          </button>
        </div>
      </div>

      {/* Presets & Quick Block Append Toolbar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {BLOCKLY_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedPresetId === p.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {p.title}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleResetWorkspace}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>初期状態に戻す</span>
          </button>
        </div>

        {/* Interactive Block Append Controls */}
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 text-xs">
          <span className="font-medium text-slate-700">ブロック追記操作:</span>
          <label className="inline-flex items-center gap-1.5 text-slate-600">
            <span>ピン</span>
            <input
              type="number"
              min={0}
              max={11}
              value={newPin}
              onChange={(e) => setNewPin(Number(e.target.value))}
              className="w-14 rounded border border-slate-300 px-2 py-1 font-mono text-slate-900"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-600">
            <span>待機(ms)</span>
            <input
              type="number"
              min={10}
              max={5000}
              step={10}
              value={newWaitMs}
              onChange={(e) => setNewWaitMs(Number(e.target.value))}
              className="w-20 rounded border border-slate-300 px-2 py-1 font-mono text-slate-900"
            />
          </label>
          <button
            type="button"
            onClick={handleAppendToggleWait}
            disabled={!parsedBlocks.blocks}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>反転＋待機ブロック追加</span>
          </button>

          <button
            type="button"
            onClick={handleAppendCustomBlock}
            disabled={!parsedBlocks.blocks}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Blocks className="h-3.5 w-3.5" aria-hidden="true" />
            <span>レジストリ拡張ブロック追加 (SYSCALL)</span>
          </button>
        </div>
      </div>

      {/* Main Split: Transpiler Summary + View Tabs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Diagnostics, Allocations & Xcratch Endpoint */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <div className="flex items-center gap-2">
                {parsedBlocks.parseError || !transpileResult?.ok ? (
                  <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                )}
                <span className="text-sm font-semibold text-slate-900">
                  AST トランスパイル結果
                </span>
              </div>
              {transpileResult && (
                <span className="font-mono text-xs text-slate-600 tabular-nums">
                  {transpileResult.rawCodeBytes} B ({transpileResult.pagesUsed} 頁)
                </span>
              )}
            </div>

            {parsedBlocks.parseError && (
              <div className="rounded border border-red-200 bg-red-50 px-3 py-2 font-mono text-xs text-red-700">
                {parsedBlocks.parseError}
              </div>
            )}

            {transpileResult && (
              <>
                <ul className="space-y-1.5 text-xs">
                  {transpileResult.diagnostics.map((d, idx) => (
                    <li key={idx} className="flex items-start gap-2 text-slate-700">
                      {d.severity === 'error' && (
                        <XCircle className="h-3.5 w-3.5 text-red-600 mt-0.5 shrink-0" aria-hidden="true" />
                      )}
                      {d.severity === 'warning' && (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600 mt-0.5 shrink-0" aria-hidden="true" />
                      )}
                      {d.severity === 'info' && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 mt-0.5 shrink-0" aria-hidden="true" />
                      )}
                      <span className="font-mono">{d.message}</span>
                    </li>
                  ))}
                </ul>

                <div className="grid grid-cols-2 gap-3 border-t border-slate-200 pt-3 text-xs">
                  <div>
                    <div className="text-slate-500">自動割当変数 (globals)</div>
                    <div className="font-mono text-slate-800 mt-1">
                      {transpileResult.variableMap.length > 0
                        ? transpileResult.variableMap
                            .map((v) => `${v.name}->g[${v.slot}]`)
                            .join(', ')
                        : 'なし'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">ブロードキャスト ID</div>
                    <div className="font-mono text-slate-800 mt-1">
                      {transpileResult.broadcastMap.length > 0
                        ? transpileResult.broadcastMap
                            .map((b) => `${b.name}->#${b.id}`)
                            .join(', ')
                        : 'なし'}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between font-semibold text-slate-900">
              <span>Xcratch 拡張モジュール読込エンドポイント</span>
              <a
                href="/api/xcratch-extension"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-teal-700 hover:underline"
              >
                <span>.mjs を開く</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
            <p className="text-slate-600 leading-relaxed">
              Xcratch では <code className="font-mono text-slate-800">github.com/.../blob/...</code> や <code className="font-mono text-slate-800">raw.githubusercontent.com</code>（MIME: text/plain）は読み込めません。本アプリの <code className="font-mono text-slate-800">/api/xcratch-extension</code> または jsDelivr CDN URL（<code className="font-mono text-slate-800">https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs</code>）を指定してください。
            </p>
          </div>
        </div>

        {/* Right: Tabbed AST Tree / Raw Blockly JSON / .mjs Source / Registry */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5">
              {(
                [
                  {id: 'ast', label: '5ノード AST構造'},
                  {id: 'json', label: 'blocks._blocks JSON'},
                  {id: 'mjs', label: 'uiapduino-scratch.mjs'},
                  {id: 'registry', label: '命令レジストリ'},
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setViewMode(t.id)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    viewMode === t.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {viewMode === 'mjs' && (
              <button
                type="button"
                onClick={handleCopyMjs}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
              >
                {copiedMjs ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedMjs ? 'コピー完了' : '.mjs コピー'}</span>
              </button>
            )}
          </div>

          <div className="max-h-[460px] overflow-auto p-4">
            {viewMode === 'ast' && (
              <div>
                {transpileResult && transpileResult.astTrace.length > 0 ? (
                  <AstTreeView nodes={transpileResult.astTrace} />
                ) : (
                  <div className="py-8 text-center text-xs text-slate-500">
                    解析可能な AST ノードがありません。
                  </div>
                )}
              </div>
            )}

            {viewMode === 'json' && (
              <textarea
                value={jsonText}
                onChange={(e) => {
                  setJsonText(e.target.value);
                  persistWorkspace(selectedPresetId, e.target.value);
                }}
                spellCheck={false}
                aria-label="Scratch blocks._blocks JSON エディタ"
                className="h-[410px] w-full resize-none font-mono text-xs leading-relaxed text-slate-800 focus:outline-none"
              />
            )}

            {viewMode === 'mjs' && (
              <pre className="font-mono text-xs leading-relaxed text-slate-800">
                {mjsSource}
              </pre>
            )}

            {viewMode === 'registry' && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <span className="font-medium text-slate-800">
                    拡張可能マッピングテーブル (登録済みブロック種別)
                  </span>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={customBlockEnabled}
                      onChange={(e) => setCustomBlockEnabled(e.target.checked)}
                      className="accent-teal-700"
                    />
                    <span className="text-slate-700">custom_oled_clear (SYSCALL 0x10) 有効</span>
                  </label>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono">
                  <div>
                    <div className="font-sans font-semibold text-slate-700 mb-1.5">
                      Hat ({registeredOpcodes.hats.length})
                    </div>
                    <ul className="space-y-1 text-slate-600">
                      {registeredOpcodes.hats.map((op) => (
                        <li key={op}>{op}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-sans font-semibold text-slate-700 mb-1.5">
                      Statement / C-Block ({registeredOpcodes.statements.length})
                    </div>
                    <ul className="space-y-1 text-slate-600">
                      {registeredOpcodes.statements.map((op) => (
                        <li key={op}>{op}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-sans font-semibold text-slate-700 mb-1.5">
                      Reporter / Boolean ({registeredOpcodes.reporters.length})
                    </div>
                    <ul className="space-y-1 text-slate-600">
                      {registeredOpcodes.reporters.map((op) => (
                        <li key={op}>{op}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

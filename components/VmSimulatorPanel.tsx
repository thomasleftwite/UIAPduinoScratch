'use client';

import {useCallback, useEffect, useRef, useState} from 'react';
import {
  CheckCircle2,
  Cpu,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  StepForward,
  XCircle,
} from 'lucide-react';
import {UIAPDUINO_PINS} from '@/lib/isa/opcodes';
import {formatTriggerLabel} from '@/lib/isa/binary';
import {
  UapsVmSimulator,
  runVmSelfTests,
  type SelfTestItem,
  type SimSnapshot,
} from '@/lib/vm/simulator';

interface VmSimulatorPanelProps {
  bytecode: Uint8Array;
  binaryOk: boolean;
}

const STATE_LABEL: Record<string, {text: string; cls: string}> = {
  STOPPED: {text: '停止', cls: 'text-slate-500'},
  READY: {text: '実行中', cls: 'text-emerald-700 font-semibold'},
  WAIT_MS: {text: '時間待機', cls: 'text-amber-700'},
  WAIT_EVENT: {text: 'イベント待機', cls: 'text-teal-700'},
  FAULT: {text: '例外停止', cls: 'text-red-700 font-semibold'},
};

export default function VmSimulatorPanel({
  bytecode,
  binaryOk,
}: VmSimulatorPanelProps) {
  const simRef = useRef<UapsVmSimulator | null>(null);

  const [snapshot, setSnapshot] = useState<SimSnapshot>(() => {
    const sim = new UapsVmSimulator();
    if (binaryOk && bytecode.length > 0) {
      sim.loadImage(bytecode);
    }
    return sim.getSnapshot();
  });
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [selfTests, setSelfTests] = useState<SelfTestItem[] | null>(null);
  const [showAllGlobals, setShowAllGlobals] = useState<boolean>(false);

  const syncSnapshot = useCallback(() => {
    if (!simRef.current) return;
    setSnapshot(simRef.current.getSnapshot());
  }, []);

  const handleLoadAndReset = useCallback(() => {
    if (!simRef.current) return;
    setIsRunning(false);
    simRef.current.running = false;
    if (binaryOk && bytecode.length > 0) {
      simRef.current.loadImage(bytecode);
    }
    syncSnapshot();
  }, [binaryOk, bytecode, syncSnapshot]);

  // Reload VM image whenever compiled bytecode changes
  useEffect(() => {
    if (!simRef.current) {
      simRef.current = new UapsVmSimulator();
    }
    simRef.current.running = false;
    if (binaryOk && bytecode.length > 0) {
      simRef.current.loadImage(bytecode);
    }
    const nextSnap = simRef.current.getSnapshot();
    const id = window.setTimeout(() => {
      setIsRunning(false);
      setSnapshot(nextSnap);
    }, 0);
    return () => window.clearTimeout(id);
  }, [binaryOk, bytecode]);

  // Cooperative 40ms simulation loop when running
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      if (!simRef.current) return;
      simRef.current.advanceMs(40);
      setSnapshot(simRef.current.getSnapshot());
    }, 40);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  const handleToggleRun = () => {
    if (!simRef.current || !snapshot.loaded) return;
    const next = !isRunning;
    simRef.current.running = next;
    setIsRunning(next);
  };

  const handleStep = () => {
    if (!simRef.current || !snapshot.loaded) return;
    setIsRunning(false);
    simRef.current.stepSingleInstruction();
    syncSnapshot();
  };

  const handleTogglePinInput = (logicalId: number, currentVal: 0 | 1) => {
    if (!simRef.current) return;
    simRef.current.setPinExternalInput(logicalId, currentVal === 1 ? 0 : 1);
    syncSnapshot();
  };

  const handleAdcChange = (logicalId: number, val: number) => {
    if (!simRef.current) return;
    simRef.current.setPinAdc(logicalId, val);
    syncSnapshot();
  };

  const handleRunSelfTests = () => {
    setSelfTests(runVmSelfTests());
  };

  const onboardLedPin = snapshot.pins[2]; // PC0 = logical pin 2
  const ledBrightness = onboardLedPin ? onboardLedPin.pwmDuty / 255 : 0;
  const visibleGlobalsCount = showAllGlobals ? 32 : 12;

  return (
    <section id="simulator" className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            02. CH32V003 バイトコードVM シミュレータ ＆ 仮想ボード
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            実機 `vm.c` と同一の 4 タスク協調スケジューラ・`stack[16]`・`globals[32]`・安全保護ガードをブラウザ上で再現します。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleRun}
            disabled={!snapshot.loaded}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
              isRunning
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-teal-700 hover:bg-teal-800'
            }`}
          >
            {isRunning ? (
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{isRunning ? '一時停止' : 'VM 実行'}</span>
          </button>

          <button
            type="button"
            onClick={handleStep}
            disabled={!snapshot.loaded || isRunning}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
            <span>1命令ステップ</span>
          </button>

          <button
            type="button"
            onClick={handleLoadAndReset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>リセット読込</span>
          </button>

          <button
            type="button"
            onClick={handleRunSelfTests}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>内蔵自己テスト検証</span>
          </button>
        </div>
      </div>

      {/* Built-in Self-Test Results */}
      {selfTests && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
            <span>VM コアエッジケース自己テスト結果 (ブラウザVM 検証)</span>
            <span className="font-mono text-emerald-700 tabular-nums">
              {selfTests.filter((t) => t.passed).length} / {selfTests.length} 合格
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {selfTests.map((t) => (
              <div
                key={t.name}
                className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              >
                {t.passed ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div>
                  <div className="font-medium text-slate-900">{t.name}</div>
                  <div className="font-mono text-slate-600 mt-0.5">{t.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Virtual UIAPduino Board + Peripherals */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-slate-700" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                仮想 UIAPduino (CH32V003F4U6) ボード
              </h3>
            </div>
            <div className="flex items-center gap-3 font-mono text-xs text-slate-600 tabular-nums">
              <span>{snapshot.uptimeMs} ms</span>
              <span aria-hidden="true">·</span>
              <span>{snapshot.totalInstructions} ops</span>
            </div>
          </div>

          {/* Onboard PC0 LED + I2C + WS2812B Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-slate-700">オンボード LED (PC0 / ピン2)</div>
                <div className="font-mono text-xs text-slate-500 mt-0.5 tabular-nums">
                  {onboardLedPin?.digitalValue ? 'HIGH' : 'LOW'} · PWM {onboardLedPin?.pwmDuty ?? 0}/255
                </div>
              </div>
              <div
                aria-label="オンボードオレンジLED"
                className="h-7 w-7 rounded-full border border-slate-300 transition-opacity"
                style={{
                  backgroundColor: ledBrightness > 0.02 ? '#F59E0B' : '#E2E8F0',
                  opacity: ledBrightness > 0.02 ? Math.max(0.25, ledBrightness) : 1,
                }}
              />
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 flex flex-col justify-center">
              <div className="text-xs font-medium text-slate-700">I2C バス (PC1 SDA / PC2 SCL)</div>
              <div className="font-mono text-xs text-slate-600 mt-0.5 tabular-nums">
                {snapshot.i2cClockKhz > 0
                  ? `有効 (${snapshot.i2cClockKhz} kHz · 仮想センサ 0x48=34)`
                  : '未初期化 (I2C_INIT 待機)'}
              </div>
            </div>
          </div>

          {/* WS2812B 16-LED Strip */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">WS2812B NeoPixel バッファ (最大16LED)</span>
              <span className="font-mono text-slate-500">48B GRB配列</span>
            </div>
            <div className="grid grid-cols-8 sm:grid-cols-16 gap-1.5">
              {snapshot.neopixels.map((led, idx) => {
                const lit = led.r > 0 || led.g > 0 || led.b > 0;
                return (
                  <div
                    key={idx}
                    title={`LED #${idx}: rgb(${led.r}, ${led.g}, ${led.b})`}
                    className="h-6 rounded border border-slate-300 flex items-center justify-center font-mono text-[10px] tabular-nums"
                    style={{
                      backgroundColor: lit ? `rgb(${led.r}, ${led.g}, ${led.b})` : '#F1F5F9',
                      color: lit ? '#FFFFFF' : '#64748B',
                    }}
                  >
                    {idx}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 12 Logical Pins Control & Monitor */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-700">
              ユーザー GPIO / PWM / ADC ピン状態（入力トグル・ADC模擬操作可）
            </div>
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">ピン</th>
                    <th className="px-3 py-2 font-medium">方向</th>
                    <th className="px-3 py-2 font-medium">値 / PWM</th>
                    <th className="px-3 py-2 font-medium">外部入力 / ADC操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {UIAPDUINO_PINS.filter((p) => p.logicalId !== null).map((meta) => {
                    const id = meta.logicalId!;
                    const st = snapshot.pins[id];
                    const hasAdc = meta.adcChannel !== '-';
                    return (
                      <tr key={id} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-mono">
                          <span className="font-semibold text-teal-800">{id}</span>
                          <span className="text-slate-500 ml-1.5">{meta.mcuPin}</span>
                        </td>
                        <td className="px-3 py-1.5 font-mono text-slate-600">
                          {st?.mode === 1 ? 'OUT' : st?.mode === 2 ? 'IN_PU' : 'IN'}
                        </td>
                        <td className="px-3 py-1.5 font-mono">
                          <span
                            className={
                              st?.digitalValue ? 'font-semibold text-emerald-700' : 'text-slate-500'
                            }
                          >
                            {st?.digitalValue ? 'HIGH' : 'LOW'}
                          </span>
                          {st && st.pwmDuty > 0 && st.pwmDuty < 255 && (
                            <span className="ml-1.5 text-slate-500">({st.pwmDuty})</span>
                          )}
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleTogglePinInput(id, st?.externalInput ?? 1)}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              IN={st?.externalInput ?? 1}
                            </button>
                            {hasAdc && (
                              <label className="flex items-center gap-1.5 flex-1 min-w-[110px]">
                                <input
                                  type="range"
                                  min={0}
                                  max={1023}
                                  value={st?.adcValue ?? 0}
                                  onChange={(e) => handleAdcChange(id, Number(e.target.value))}
                                  aria-label={`${meta.mcuPin} アナログ入力`}
                                  className="w-20 accent-teal-700"
                                />
                                <span className="font-mono text-[11px] text-slate-600 w-9 text-right">
                                  {st?.adcValue ?? 0}
                                </span>
                              </label>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: 4-Task Scheduler State, Globals, UART Console */}
        <div className="lg:col-span-6 space-y-4">
          {/* 4-Task Scheduler */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                4タスク協調マルチタスク状態 (各 76B)
              </h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                アクティブ {snapshot.tasks.length} / 4
              </span>
            </div>

            {snapshot.vmFault && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-mono text-xs text-red-700">
                {snapshot.vmFault}
              </div>
            )}

            <div className="space-y-2.5">
              {snapshot.tasks.map((task) => {
                const st = STATE_LABEL[task.state] ?? STATE_LABEL.STOPPED;
                return (
                  <div
                    key={task.id}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900">
                        Task {task.id} · {formatTriggerLabel(task.triggerType, task.triggerParam)}
                      </span>
                      <span className={`font-mono ${st.cls}`}>
                        {st.text}
                        {task.state === 'WAIT_MS' ? ` (${task.waitRemainingMs}ms)` : ''}
                        {task.fault ? ` (${task.fault})` : ''}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-xs text-slate-600 tabular-nums">
                      <span>
                        PC=0x{task.pc.toString(16).padStart(4, '0')} · SP={task.sp}/16
                      </span>
                      <span className="truncate max-w-full">
                        Stack: [{task.stack.join(', ')}]
                      </span>
                    </div>
                  </div>
                );
              })}

              {snapshot.tasks.length === 0 && (
                <div className="py-6 text-center text-xs text-slate-500">
                  有効なバイトコードがロードされていません。アセンブラで正常コンパイル後に自動読込されます。
                </div>
              )}
            </div>
          </div>

          {/* Global Variables */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                グローバル変数 globals[32] (int32_t)
              </h3>
              <button
                type="button"
                onClick={() => setShowAllGlobals((v) => !v)}
                className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
              >
                {showAllGlobals ? '主要12スロット表示' : '全32スロット表示'}
              </button>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 font-mono text-xs tabular-nums">
              {snapshot.globals.slice(0, visibleGlobalsCount).map((val, idx) => (
                <div
                  key={idx}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5 flex items-center justify-between"
                >
                  <span className="text-slate-500">g{idx}</span>
                  <span className={val !== 0 ? 'font-semibold text-slate-900' : 'text-slate-400'}>
                    {val}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* UART / Debug Output */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
              <span>シリアル / トーン出力ログ</span>
              <span className="font-mono text-slate-500 tabular-nums">
                {snapshot.uartLog.length} 行
              </span>
            </div>
            <div className="h-28 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700 space-y-1">
              {snapshot.uartLog.length === 0 ? (
                <div className="text-slate-400">
                  UART_PRINT_INT / TONE 命令の出力がここに表示されます。
                </div>
              ) : (
                snapshot.uartLog.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

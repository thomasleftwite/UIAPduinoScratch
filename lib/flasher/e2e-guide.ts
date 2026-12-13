import {generateIsaCHeader, generateIsaMarkdown} from '@/lib/isa/spec-markdown';
import {
  FUNCONFIG_H,
  LINKER_LD,
  VM_C,
  VM_H,
  VM_HAL_H,
} from '@/lib/firmware/ch32v003-vm';
import {
  FLASH_PROTO_C,
  FLASH_PROTO_H,
  HAL_CH32V003_C,
  MAIN_M3_C,
  MAKEFILE_M3_TXT,
} from '@/lib/firmware/ch32v003-drivers';
import {generateXcratchExtensionMjs} from '@/lib/xcratch/extension-generator';

export interface E2EChecklistItem {
  id: string;
  stepNo: string;
  title: string;
  detail: string;
  commandOrTarget: string;
  expectedOutcome: string;
}

export const E2E_VERIFICATION_STEPS: E2EChecklistItem[] = [
  {
    id: 'step_build_vm',
    stepNo: 'STEP 1',
    title: 'CH32V003 バイトコードVM ファームウェアのビルドと書き込み',
    detail:
      'ch32v003fun 環境で riscv64-unknown-elf-gcc を実行し、Flash サイズが 10KB (0x08000800..0x08002FFF) 以内に収まることを確認して WCH-LinkE または RV003USB (minichlink) で書き込みます。',
    commandOrTarget: 'make flash && riscv64-unknown-elf-size uaps_vm.elf',
    expectedOutcome: 'text + data <= 10,240 B、bss <= 1,536 B、起動時に UART1 (115200bps) へ "[UAPS] VM Ready" を出力。',
  },
  {
    id: 'step_selftest',
    stepNo: 'STEP 2',
    title: 'マイコン内蔵 5項目自己テスト (vm_run_selftest) のパス確認',
    detail:
      '起動直後に vm.c 内の 5つの自己テスト（算術優先度、ネストループ、if/else分岐、ゼロ除算/境界ガード、UART起動メッセージ）が自動実行されます。',
    commandOrTarget: 'シリアルモニタ 115200bps (PD5 TX / PD6 RX)',
    expectedOutcome: '[SELFTEST] PASS 5/5 が表示され、ユーザー領域未書込時は待機状態でアイドル動作。',
  },
  {
    id: 'step_xcratch_load',
    stepNo: 'STEP 3',
    title: 'Xcratch へ uiapduino-scratch.mjs を読み込み、任意ブロックを組む',
    detail:
      'Xcratch (https://xcratch.github.io/) の拡張機能読み込みから /api/xcratch-extension またはダウンロードした uiapduino-scratch.mjs を追加し、Scratch標準ブロックと UIAPduino ブロックを自由に組み合わせます。',
    commandOrTarget: 'GET /api/xcratch-extension (または uiapduino-scratch.mjs)',
    expectedOutcome: '緑の旗、ずっと、もし〜なら、変数、ネスト演算、GPIO/PWM/ADC/NeoPixel ブロックが混在したままエラーなく AST 変換可能。',
  },
  {
    id: 'step_browser_flash',
    stepNo: 'STEP 4',
    title: 'ブラウザから WebSerial / WebUSB で 0x08003000 へ転送',
    detail:
      'USB-UART (PD5/PD6) 経由の WebSerial (UAPS-PROTO v1.0)、または BOOT ボタン押下による RV003USB モードの WebUSB でバイトコードを転送します。',
    commandOrTarget: '本ページ Section 06「実機書込」-> 書込開始 (PING -> WRITE_PAGE x N -> COMMIT_RUN)',
    expectedOutcome: '全 64B ページの CRC16-CCITT 検証が成功し、COMMIT_RUN 後に即座に PC0 LED / PWM / NeoPixel が自律動作開始。',
  },
  {
    id: 'step_autonomous_reboot',
    stepNo: 'STEP 5',
    title: 'PC切断・電源再投入後の自律実行と保護ピン安全検証',
    detail:
      'USB-UARTやブラウザを完全に切り離し、UIAPduino へ 5V/3.3V 電源のみを再投入して Flash 0x08003000 のプログラムが自動起動するか確認します。',
    commandOrTarget: '電源 OFF -> ON (スタンドアロン動作) & PD1/PD3/PD4 保護確認',
    expectedOutcome: 'PCレスで即座に前回書き込んだ Scratch ロジックが再開し、SWIO (PD1) と USB (PD3/PD4) は保護されたまま維持。',
  },
];

export function generateE2EGuideMarkdown(): string {
  return `# UIAPduinoScratch 実機エンドツーエンド検証手順書 (M5)

## 1. 全体メモリマップとシステム構成
- **ターゲットMCU**: WCH CH32V003F4U6 (RV32EC, 48 MHz, Flash 16KB / SRAM 2KB)
- **Flash 構成**:
  - \`0x08000000 - 0x080007FF\` (2KB): RV003USB ブートローダ (VID \`0x1209\` / PID \`0xB803\`)
  - \`0x08000800 - 0x08002FFF\` (10KB): UAPS-ISA v1.0 バイトコードVM + ペリフェラルドライバ
  - \`0x08003000 - 0x08003FFF\` (4KB): Xcratch バイトコード格納領域 (64B × 64ページ)
- **SRAM 2KB 配分**: 4タスク × 76B + 32グローバル変数(128B) + 通信/NeoPixelバッファ + スタック = 約 1,248B（余裕約 800B）

---

## 2. E2E 検証ステップ

${E2E_VERIFICATION_STEPS.map(
  (s) => `### ${s.stepNo}: ${s.title}
- **作業内容**: ${s.detail}
- **コマンド / 対象**: \`${s.commandOrTarget}\`
- **合格基準**: ${s.expectedOutcome}
`,
).join('\n')}

---

## 3. トラブルシューティング（WebUSB / WebSerial）
1. **WebUSB で "Unable to claim interface" が出る場合**:
   - OS の標準 HID ドライバが RV003USB (VID \`0x1209\`, PID \`0xB803\`) を占有しています。
   - 対策 A: **WebSerial (115200bps / UART1 PD5-PD6)** タブを使用する（ドライバ不要で最も確実です）。
   - 対策 B: Windows の場合は Zadig で WinUSB を割り当てるか、Linux の場合は \`udev\` ルールで非root権限を付与します。
2. **PING 応答がタイムアウトする場合**:
   - \`PD5\` (CH32V003 TX) <-> USB-UART の \`RX\`、\`PD6\` (CH32V003 RX) <-> USB-UART の \`TX\` がクロス接続されているか確認してください。
3. **書き込み後に特定のピンが反応しない場合**:
   - UIAPduino のシステム保護ピン（\`PD1\` SWIO / \`PD3\` USB D+ / \`PD4\` USB D-）は VM 側ファイアウォールで無効化されています。ユーザー開放ピン ID \`0..11\`（例: \`PC0 = ID 2\`, \`PC3 = ID 5\`, \`PD0 = ID 10\`）を使用してください。
`;
}

/**
 * Generates a single self-contained bash bundle script that recreates the entire
 * firmware directory, Xcratch .mjs file, and ISA documentation locally.
 */
export function generateProjectBundleScript(): string {
  const files: Array<{name: string; content: string}> = [
    {name: 'isa_opcodes.h', content: generateIsaCHeader()},
    {name: 'vm_hal.h', content: VM_HAL_H},
    {name: 'vm.h', content: VM_H},
    {name: 'vm.c', content: VM_C},
    {name: 'hal_ch32v003.c', content: HAL_CH32V003_C},
    {name: 'flash_proto.h', content: FLASH_PROTO_H},
    {name: 'flash_proto.c', content: FLASH_PROTO_C},
    {name: 'main.c', content: MAIN_M3_C},
    {name: 'funconfig.h', content: FUNCONFIG_H},
    {name: 'ch32v003_uaps.ld', content: LINKER_LD},
    {name: 'Makefile', content: MAKEFILE_M3_TXT},
    {name: 'uiapduino-scratch.mjs', content: generateXcratchExtensionMjs()},
    {name: 'UAPS_ISA_v1.md', content: generateIsaMarkdown()},
    {name: 'README_E2E.md', content: generateE2EGuideMarkdown()},
  ];

  const blocks = files.map(
    (f) => `cat <<'__UAPS_EOF_${f.name.replace(/[^A-Za-z0-9]/g, '_')}__' > "uiapduino-scratch-fw/${f.name}"
${f.content.trimEnd()}
__UAPS_EOF_${f.name.replace(/[^A-Za-z0-9]/g, '_')}__`,
  );

  return `#!/usr/bin/env bash
set -euo pipefail
mkdir -p uiapduino-scratch-fw

${blocks.join('\n\n')}

echo "Generated uiapduino-scratch-fw/ (${files.length} files)."
echo "Next: cd uiapduino-scratch-fw && make flash"
`;
}

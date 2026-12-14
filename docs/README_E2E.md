# UIAPduinoScratch 実機エンドツーエンド検証手順書 (M5)

> 旧設計の試験計画です。以下のFlash先頭の配置、ビルド手順、UART起動メッセージ、WebUSB転送はR02〜R09の実機確認と異なります。現行の[検証結果](verification-r01-r09.md)と[WebHID手順](R09.md)を参照してください。

## 1. 全体メモリマップとシステム構成
- **ターゲットMCU**: WCH CH32V003F4U6 (RV32EC, 48 MHz, Flash 16KB / SRAM 2KB)
- **Flash 構成**:
  - `0x08000000 - 0x080007FF` (2KB): RV003USB ブートローダ (VID `0x1209` / PID `0xB803`)
  - `0x08000800 - 0x08002FFF` (10KB): UAPS-ISA v1.0 バイトコードVM + ペリフェラルドライバ
  - `0x08003000 - 0x08003FFF` (4KB): Xcratch バイトコード格納領域 (64B × 64ページ)
- **SRAM 2KB 配分**: 4タスク × 76B + 32グローバル変数(128B) + 通信/NeoPixelバッファ + スタック = 約 1,248B（余裕約 800B）

---

## 2. E2E 検証ステップ

### STEP 1: CH32V003 バイトコードVM ファームウェアのビルドと書き込み
- **作業内容**: ch32v003fun 環境で riscv64-unknown-elf-gcc を実行し、Flash サイズが 10KB (0x08000800..0x08002FFF) 以内に収まることを確認して WCH-LinkE または RV003USB (minichlink) で書き込みます。
- **コマンド / 対象**: `make flash && riscv64-unknown-elf-size uaps_vm.elf`
- **合格基準**: text + data <= 10,240 B、bss <= 1,536 B、起動時に UART1 (115200bps) へ "[UAPS] VM Ready" を出力。

### STEP 2: マイコン内蔵 5項目自己テスト (vm_run_selftest) のパス確認
- **作業内容**: 起動直後に vm.c 内の 5つの自己テスト（算術優先度、ネストループ、if/else分岐、ゼロ除算/境界ガード、UART起動メッセージ）が自動実行されます。
- **コマンド / 対象**: `シリアルモニタ 115200bps (PD5 TX / PD6 RX)`
- **合格基準**: [SELFTEST] PASS 5/5 が表示され、ユーザー領域未書込時は待機状態でアイドル動作。

### STEP 3: Xcratch へ uiapduino-scratch.mjs を読み込み、任意ブロックを組む
- **作業内容**: Xcratch (https://xcratch.github.io/) の拡張機能読み込みから /api/xcratch-extension またはダウンロードした uiapduino-scratch.mjs を追加し、Scratch標準ブロックと UIAPduino ブロックを自由に組み合わせます。
- **コマンド / 対象**: `GET /api/xcratch-extension (または uiapduino-scratch.mjs)`
- **合格基準**: 緑の旗、ずっと、もし〜なら、変数、ネスト演算、GPIO/PWM/ADC/NeoPixel ブロックが混在したままエラーなく AST 変換可能。

### STEP 4: ブラウザから WebSerial / WebUSB で 0x08003000 へ転送
- **作業内容**: USB-UART (PD5/PD6) 経由の WebSerial (UAPS-PROTO v1.0)、または BOOT ボタン押下による RV003USB モードの WebUSB でバイトコードを転送します。
- **コマンド / 対象**: `本ページ Section 06「実機書込」-> 書込開始 (PING -> WRITE_PAGE x N -> COMMIT_RUN)`
- **合格基準**: 全 64B ページの CRC16-CCITT 検証が成功し、COMMIT_RUN 後に即座に PC0 LED / PWM / NeoPixel が自律動作開始。

### STEP 5: PC切断・電源再投入後の自律実行と保護ピン安全検証
- **作業内容**: USB-UARTやブラウザを完全に切り離し、UIAPduino へ 5V/3.3V 電源のみを再投入して Flash 0x08003000 のプログラムが自動起動するか確認します。
- **コマンド / 対象**: `電源 OFF -> ON (スタンドアロン動作) & PD1/PD3/PD4 保護確認`
- **合格基準**: PCレスで即座に前回書き込んだ Scratch ロジックが再開し、SWIO (PD1) と USB (PD3/PD4) は保護されたまま維持。


---

## 3. トラブルシューティング（WebUSB / WebSerial）
1. **WebUSB で "Unable to claim interface" が出る場合**:
   - OS の標準 HID ドライバが RV003USB (VID `0x1209`, PID `0xB803`) を占有しています。
   - 対策 A: **WebSerial (115200bps / UART1 PD5-PD6)** タブを使用する（ドライバ不要で最も確実です）。
   - 対策 B: Windows の場合は Zadig で WinUSB を割り当てるか、Linux の場合は `udev` ルールで非root権限を付与します。
2. **PING 応答がタイムアウトする場合**:
   - `PD5` (CH32V003 TX) <-> USB-UART の `RX`、`PD6` (CH32V003 RX) <-> USB-UART の `TX` がクロス接続されているか確認してください。
3. **書き込み後に特定のピンが反応しない場合**:
   - UIAPduino のシステム保護ピン（`PD1` SWIO / `PD3` USB D+ / `PD4` USB D-）は VM 側ファイアウォールで無効化されています。ユーザー開放ピン ID `0..11`（例: `PC0 = ID 2`, `PC3 = ID 5`, `PD0 = ID 10`）を使用してください。

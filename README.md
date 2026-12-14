# UIAPduinoScratch

[R01〜R09の検証結果](docs/verification-r01-r09.md) ・ [R09の転送手順](docs/R09.md)

2026年12月14日、Windows版EdgeとChromeのローカル確認ページから、R08の256バイトをWebHIDで再転送し、読み戻しとLEDの動作を確認しました。Xcratchエディタ内で組んだプログラムの転送は未検証です。

ブラウザベースのビジュアルプログラミング環境 **Xcratch** 上でユーザーが自由に組み合わせた Scratch 3.0 / Blockly ブロックを、汎用スタックマシン命令セット（**UAPS-ISA v1.0**）へ AST トランスパイルし、超小型 RISC-V マイコン **UIAPduino（WCH CH32V003F4U6: Flash 16KB / SRAM 2KB）** へ直接書き込んで自律実行させる統合開発環境です。

## ディレクトリ構成

- `app/`, `components/`, `lib/`: Next.js 統合ワークベンチ（対話型アセンブラ・仮想 CH32V003 VM シミュレータ・5ノード Blockly AST トランスパイラ・WebSerial / WebUSB フラッシャ・`.mjs` 配信 API）
- `firmware/`: `ch32v003fun` ベースの CH32V003 バイトコード VM 本体＆ペリフェラルドライバ（GPIO / TIM1・TIM2 PWM・Tone / 10bit ADC1 / I2C1 / WS2812B 800kHz / UART1 自己書換プロトコル）
- `xcratch/uiapduino-scratch.mjs`: Xcratch / Scratch 3.0 から直接読み込み可能な拡張モジュール
- `docs/UAPS_ISA_v1.md`: UAPS-ISA v1.0 命令セット仕様書（55命令・32Bヘッダ・ピン配置）
- `docs/README_E2E.md`: CH32V003 実機エンドツーエンド検証手順書

## R02実機のメモリマップ（CH32V003: Flash 16KB / SRAM 2KB）

| 領域 | アドレス範囲 | 容量 | 用途 |
| :--- | :--- | :--- | :--- |
| 起動コード用領域 | `0x08000000 - 0x080007FF` | 2,048 B (32頁) | 先頭8バイトでVMに分岐。USBブートローダーは別のBOOT領域 |
| VM + Drivers | `0x08000800 - 0x08002FFF` | 10,240 B (160頁) | UAPS VM コア ＋ ペリフェラルドライバ ＋ ライブ受信 |
| User Bytecode | `0x08003000 - 0x08003FFF` | 4,096 B (64頁) | Xcratch バイトコード格納領域（64B整列 + CRC16） |

## クイックスタート

### 1. Web ワークベンチの起動
```bash
npm install
npm run dev
```

### 2. CH32V003 VM ファームウェアの前提
今回の実機試験では起動コード付きのR02 VMを使用しました。起動コードとビルド済みVMはこのリポジトリに含まれません。VM本体だけを `0x08000800` に書き込んでも起動位置は設定されません。従来の `make flash` 手順による再現は未確認です。ビルド依存関係とワークベンチの既知の問題は[検証記録](docs/verification-r01-r09.md)を参照してください。

### 3. Xcratch からの読み込みと書き込み
1. GitHub の `blob/` や `raw.githubusercontent.com` ではなく、jsDelivr CDN 経由の URL を使用して Xcratch を開きます（または「拡張機能を追加」で同 URL を入力します）：
   - 拡張機能 URL: `https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs`
   - 直接起動リンク: `https://xcratch.github.io/editor/?extension=https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs`
2. R02 VM導入済みの機器では、[R09の書き込み手順](docs/R09.md)に従い、Xcratchの **WebHID R09** または **WebSerial (115200bps UART1)** で `0x08003000` へ転送します。CDNで旧WebUSB表示が出る場合は旧版です。

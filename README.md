# UIAPduinoScratch

[R15 HC-SR04の仕様と実機試験](docs/R15.md) · [R14 Servoの仕様と実機試験](docs/R14.md) · [R13 Buzzerの仕様と実機試験](docs/R13.md) · [R12共通基盤と実機検証](docs/R12.md) · [機能追加の開発計画](docs/UIAPduinoXcratch_機能追加計画.md)

## 版を選ぶ

| 版 | 用途 | Xcratch拡張 | Firmware |
| --- | --- | --- | --- |
| **電子工作版 R15** | Servo・HC-SR04を使う電子工作。Buzzer・NeoPixelにも対応。 | [R15固定版の拡張URL](https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@08ce229b8885f4309063be230a998e17740de6c2/xcratch/uiapduino-scratch.mjs) | [UIAPduinoXcratch_R15.bin](https://raw.githubusercontent.com/thomasleftwite/UIAPduinoScratch/1c45176735b6a253d5765ab3b222afacec9c238b/firmware/UIAPduinoXcratch_R15.bin) |
| **HID開発版 R18** | USB Keyboard・MouseやSPIを使う機器開発。Buzzer・NeoPixelにも対応。 | [R18固定版の拡張URL](https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@1c77f639c019adfd55344e2baa68fa1693e15197/xcratch/uiapduino-scratch.mjs) | [UIAPduinoXcratch_R18.bin](https://raw.githubusercontent.com/thomasleftwite/UIAPduinoScratch/7496d2e2dda17ae73b96a0d080d8edc8efb44b03/firmware/UIAPduinoXcratch_R18.bin) |

どちらもブロックコード領域は4,096 Bです。ServoまたはHC-SR04を使うプロジェクトには電子工作版、Keyboard・Mouse・SPIを使うプロジェクトにはHID開発版を選びます。[ブロック機能一覧](#ブロック機能一覧)

## 導入手順

1. 上の表で選んだ版のFirmwareを保存し、同じ行の拡張URLの**リンク先アドレス**をコピーします。
2. Windows版Chromeで [通常のXcratchエディター](https://xcratch.github.io/editor/) を開き、左側の「拡張機能を追加」からコピーしたURLを指定します。UIAPduinoのブロックが表示されます。
3. UIAPduinoのUSBケーブルを抜き、リセットボタンを押したまま接続してからボタンを離します。
4. UIAPduinoカテゴリの「ファームウェアをフラッシュ」をクリックします。画面の手順どおりに保存した `.bin` を選び、「フラッシュ」を押して「32V003」を選択します。**12,288 B 照合一致**を確認します。
5. USBを抜き、リセットボタンを押さずに接続し直します。ブロックコードを転送するときは、電子工作版なら `UIAPduino UAPS R15`、HID開発版なら `UIAPduino UAPS HID R18` を選びます。

R15またはR18を導入済みの場合は、手順2で該当する固定版URLの拡張を読み込みます。Firmwareの再フラッシュは不要です。

## ブロックコードの使い方

Xcratchで試験用SB3を開くか、「UIAPduino が起動・リセットされたとき」などの開始ブロックの下に処理を組みます。書き込むときは「ブロックコードを書込み（WebHID）」をクリックし、通常モードの機器を選択します。サンプルにスペースキーの転送スクリプトがある場合は、ステージをクリックしてからスペースキーでも転送できます。「照合一致・VM開始応答あり」が表示されると実機が新しいコードを実行します。

「変換完了 3,620 / 4,096 B」は、実機向けのコードを変換した後のサイズです。「照合一致・VM開始応答あり」は転送後の結果です。4,096 Bの上限に含まれるのは、生成されたバイトコードとヘッダーです。直列512個での打ち切りは廃止しました。容量超過、循環、接続先の欠落、未対応ブロックがあると、機器選択の前に「書込中止」を表示します。

### 電子工作版 R15のサンプル

| 試す機能 | サンプル | 確認する動作 |
| --- | --- | --- |
| NeoPixel | [D9の緑点滅](examples/R11_D9_Green_Blink.sb3) | D9のNeoPixelが緑に点滅します。 |
| Servo | [D5のパルス幅指定](examples/R14_Servo_D5.sb3) | D5のパルス幅を順に変えます。 [配線とパルス幅の条件](docs/R14.md) |
| HC-SR04 | [D7/D8の距離検出](examples/R15_HC-SR04_D7_D8.sb3) | 30 cm以内でD2の状態が変わり、Echoが返らないと点滅します。 [配線と入力電圧の条件](docs/R15.md) |

### HID開発版 R18のサンプル

| 試す機能 | サンプル | 確認する動作 |
| --- | --- | --- |
| Keyboard・Mouse | [共存試験](examples/R17_Mouse_WebHID.sb3) | 転送後は空のメモ帳を前面にします。約8秒後に `a` が1文字入り、ポインターが右、左の順に動きます。 |
| Buzzer・NeoPixel | [D5とD9の回帰試験](examples/R16_Buzzer_NeoPixel.sb3) | D5でブザーが鳴り、D9のNeoPixel 12個が緑に点滅します。 |
| SPI・SDCard | [SDCard.sb3](examples/SDCard.sb3) | SDカードに書いた文字を読み戻し、メモ帳に入力します。 [配線と操作手順](#sdcardサンプル) |

## ブロック機能一覧

UIAPduino拡張の主なブロックを、実機で使える版ごとに示します。○は対応、—は対象外です。パレットにブロックが表示される場合も、接続したFirmwareの対応を確認してください。

| 分類 | ブロック | 動作 | 電子工作版 R15 | HID開発版 R18 |
| --- | --- | --- | :---: | :---: |
| 導入・転送 | ファームウェアをフラッシュ | フラッシュモードでFirmwareを書込み・照合 | ○ | ○ |
| 導入・転送 | ブロックコードを書込み（WebHID） | 通常モードでコードを書込み・照合し、VMを起動 | ○ | ○ |
| 導入・転送 | UIAPduino 書込ステータス | 最後の転送状態を表示 | ○ | ○ |
| 開始条件 | 起動・リセットされたとき | 基板の起動時に処理を開始 | ○ | ○ |
| 開始条件 | ピンがHIGH／LOWになったとき | デジタル入力の立上り／立下りで開始 | ○ | ○ |
| 開始条件 | ミリ秒ごとに実行 | 指定間隔で処理を起動 | ○ | ○ |
| 時間 | ミリ秒待つ／起動経過時間 | 指定時間待つ／起動からの時間を返す | ○ | ○ |
| GPIO | ピンのモードを設定 | 入力・出力などを設定 | ○ | ○ |
| GPIO | デジタル出力／出力を反転 | HIGH・LOWを出力／出力状態を切り替える | ○ | ○ |
| GPIO | デジタル入力／アナログ値 | デジタル値／10ビットADC値を読む | ○ | ○ |
| GPIO | PWMを出力 | 対応ピンにPWMを出力 | ○ | ○ |
| 計算 | 範囲変換／範囲制限／ビット演算 | 値域を変換・制限／AND、OR、XOR、シフト | ○ | ○ |
| Buzzer | Tone | 周波数と時間を指定して鳴らす | ○ | ○ |
| Buzzer | Play | 音名または休符と長さを指定 | ○ | ○ |
| NeoPixel | 番号とRGBで色を設定 | 指定したLEDの色を設定 | ○ | ○ |
| NeoPixel | 指定ピンに点灯／すべて消灯 | 指定個数へ反映／全消灯 | ○ | ○ |
| I2C | 初期化／レジスタ書込み／レジスタ読取り | クロックを設定し、機器のレジスタを操作 | ○ | ○ |
| UART | シリアルへ整数を送信 | 基板のUARTへ整数を送る | ○ | ○ |
| Servo | パルス幅を指定 | 対応ピンへ500～2,500 µsのパルスを出力 | ○ | — |
| HC-SR04 | 初期化／距離 (cm) | Trig・Echoを設定／距離を取得。タイムアウトは999 cm | ○ | — |
| Keyboard | 文字列入力／修飾キー | ASCII文字列を入力／CTRL・Shift・Alt・Windowsを組み合わせる | — | ○ |
| Keyboard | 特殊キー／すべてのキーを離す | Enter・矢印・ファンクションキーなどを送る／解放する | — | ○ |
| Mouse | 移動／クリック／ダブルクリック | 相対移動／左・中・右ボタンを操作 | — | ○ |
| Mouse | ドラッグ／スクロール／すべてのボタンを離す | ボタンを押して移動／ホイールを操作／解放 | — | ○ |
| SPI | 初期化 | D7＝SCK、D8＝MOSI、D9＝MISO。Hzとモード0～3を指定 | — | ○ |
| SPI | 1バイト書込み／1バイト読取り | 下位8ビットを送信／`0xFF` を送りながら1バイト受信 | — | ○ |

USBシリアル機能は両版とも対象外です。SDCardサンプルはSPI・GPIO・Keyboardブロックを組み合わせた例です。[R15の仕様と検証](docs/R15.md) · [R18の仕様と検証](docs/R18.md)

## SDCardサンプル

[SDCard.sb3](examples/SDCard.sb3)は、試験用SDHCカードの **LBA 16,000,000の1セクタを上書きします**。保存したいデータがあるカードでは使わないでください。

1. 電源を切ってSDモジュールとUIAPduinoのGNDを共通にし、D7をSCK、D8をMOSI、D9をMISO、D3をCSへ接続します。モジュールの電源とSPI信号レベルを確認してから接続してください。CSピンを変更する場合は、サンプル先頭の「CS を 3 にする」の値を配線に合わせます。
2. R18を通常モードで起動し、Xcratchで `SDCard.sb3` を開きます。スペースキーを押して「UIAPduino UAPS HID R18」を選び、3,584 Bの照合一致とVM開始応答を確認します。
3. 転送後は空のテキストエディタを前面にします。コードは `This is a test text.` を512 Bのセクタに書き、読み戻した全バイトとCRC16を照合します。合格すると約12秒待って、SDから読み取った20文字をHID Keyboardで入力します。
4. 試験後はブロックコードを書き換えます。サンプルが残っている間は、UIAPduinoが起動するたびに同じセクタへの書込みとHID入力を実行します。

SDへの書込み・読戻しとHIDによる文字出力は、試験を分けて実機確認しました。この統合サンプルはPC模擬試験で確認済みです。[検証記録](docs/R18.md#実機試験)

## 旧版の利用手順

### HID開発版 R17

1. [R17 Firmware](firmware/UIAPduinoXcratch_R17.bin)を保存します。[Xcratch](https://xcratch.github.io/editor/)の「拡張機能を追加」で [R17対応UIAPduino拡張](https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs) を指定します。
2. リセットボタンを押しながらUSBを接続し、ボタンを離します。「ファームウェアをフラッシュ」でR17を選び、「32V003」に書き込んで12,288 Bの照合一致を確認します。
3. 通常モードの「UIAPduino UAPS HID R17」に「ブロックコードを書込み（WebHID）」で転送します。Mouseは移動、クリック、ダブルクリック、ドラッグ、スクロール、全ボタン解放に対応します。Keyboard・Buzzer・NeoPixelも使えます。ブロックコード領域は4 KBです。[R17の仕様・実機検証](docs/R17.md)

### HID開発版 R16

1. [R16 Firmware](firmware/UIAPduinoXcratch_R16.bin)を保存します。[Xcratch](https://xcratch.github.io/editor/)の「拡張機能を追加」で [R16対応UIAPduino拡張](https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs) を指定します。
2. リセットボタンを押しながらUSBを接続し、ボタンを離します。「ファームウェアをフラッシュ」でR16を選び、「32V003」に書き込んで12,288 Bの照合一致を確認します。
3. 通常モードの「UIAPduino UAPS HID R16」に「ブロックコードを書込み（WebHID）」で転送します。[Keyboard試験SB3](examples/R16_Keyboard_Blocks.sb3)は開始約8秒後に入力するため、転送後は空のメモ帳を選びます。試験後は別コードへ書き換えます。[R16の仕様・実機検証](docs/R16.md)

### R14 Servo

1. [R14 Firmware](firmware/UIAPduinoXcratch_R14.bin)を保存します。[Xcratch](https://xcratch.github.io/editor/)の「拡張機能を追加」で [UIAPduino拡張URL](https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs) を指定します。
2. UIAPduinoのUSBを抜き、リセットボタンを押したまま接続してから離します。「ファームウェアをフラッシュ」でR14のファイルを選び、「32V003」に書き込んで12,288 Bの照合一致を確認します。
3. 通常モードの「UIAPduino UAPS R14」に「ブロックコードを書込み（WebHID）」で転送します。Servoの指定範囲は500～2,500 µs、周期は20 msです。[D5試験用SB3](examples/R14_Servo_D5.sb3)はスペースキーで転送できます。

### R13 Buzzer

1. [R13 Firmware](firmware/UIAPduinoXcratch_R13.bin)を保存します。[Xcratch](https://xcratch.github.io/editor/)の「拡張機能を追加」で、拡張URLに `https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@main/xcratch/uiapduino-scratch.mjs` を指定します。
2. UIAPduinoのUSBを一度抜き、リセットボタンを押したまま接続してから離します。「ファームウェアをフラッシュ」でR13のファイルを選び、「フラッシュ」を押して「32V003」を選択します。12,288 Bの照合一致を確認します。
3. 通常モードの「UIAPduino UAPS R13」に「ブロックコードを書込み（WebHID）」で転送します。[D5 Buzzerの試験用SB3](examples/R13_Buzzer_D5.sb3)はスペースキーで転送できます。

R12の[配布バイナリ](firmware/UIAPduinoXcratch_R12.bin)とR11の利用手順も参照できます。

[R11の開発経緯と実機検証](docs/R11.md) · [通常モード転送の復旧仕様](docs/R11_WebHID_Recovery.md) · [R10の実機試験とサンプル](docs/R10.md) · [R01〜R09の検証結果](docs/verification-r01-r09.md)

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

## R11のクイックスタート

Windows版ChromeとUIAPduino CH32V003で、通常モードから最大4,096 B（64ページ）のユーザーコード書き込み・照合・実行を確認済みです。[64ページ試験用SB3](examples/R11_Normal_WebHID_64pages.sb3)

### ファームウェアをフラッシュする

1. [UIAPduinoXcratch_R11.bin](firmware/UIAPduinoXcratch_R11.bin) をダウンロードします。
2. [Xcratchエディター](https://xcratch.github.io/editor/)を開きます。左側の「拡張機能を追加」を選び、次のR11固定版URLを入力して拡張機能を追加します。追加したUIAPduinoカテゴリの「ファームウェアをフラッシュ」ブロックをクリックします。

   ```text
   https://cdn.jsdelivr.net/gh/thomasleftwite/UIAPduinoScratch@f0d1cffd709a485190edc6115a0c56f53c7bce11/xcratch/uiapduino-scratch.mjs
   ```

3. UIAPduinoのUSBケーブルを抜きます。リセットボタンを押したままUSBをつなぎ、接続したらボタンを離します。
4. 画面の案内に従って `UIAPduinoXcratch_R11.bin` を選び、「フラッシュ」を押して機器一覧の「32V003」を選びます。
5. 「WebHID 12288 B 照合一致・起動命令送信済み」を確認します。Firmwareの先頭12 KBを対象とし、ユーザーコード領域と専用USBブートローダーは保持されます。

配布バイナリは、NeoPixelの全消灯と通常モード転送の復旧を実機で確認したR11です。導入直後は通常モードのUSB待機に入り、ブロックコードを一度転送すると実行を開始します。Xcratchの導入ブロックでは、旧R11dの同一イメージを指定した全12 KB照合と再起動を実機で確認しました。[R11の検証記録](docs/R11.md)

### ブロックコードを書き込む

1. R11を導入したUIAPduinoを通常モードで接続します。USBをつなぎ直す場合はリセットボタンを押さずに接続します。
2. Xcratchでブロックを組み、「ブロックコードを書込み（WebHID）」をクリックします。「スペースキーが押されたとき」にこのブロックをつないで実行することもできます。
3. 機器一覧で「UIAPduino UAPS R11」を選びます。「通常WebHID … B 照合一致・VM開始応答あり」を確認します。通知が消えたら「UIAPduino 書込ステータス」ブロックで確認できます。
4. 実機がブロックどおりに動くことを確認します。ユーザーコードはフラッシュモードへの切り替えなしで更新されます。

転送中断や照合失敗時は、表示されたエラーを確認し、書き込みブロックをもう一度実行します。全ページを最初から送って再照合します。中断後に電源を入れ直した場合、更新中の記録があるとVMはコードを起動せずUSB転送を待ちます。[復旧仕様と実機結果](docs/R11_WebHID_Recovery.md)

### Webワークベンチを開発する

```bash
npm install
npm run dev
```

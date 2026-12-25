# IC-705 APRS

**▶ 使う（公開ページ）: https://nqf18003.github.io/ic705-aprs-beacon/**

**▶ 簡易説明（図付き。受信と位置情報の送信だけ）: https://nqf18003.github.io/ic705-aprs-beacon/guide.html**

[English is below](#ic-705-aprs-english)

アイコム IC-705 に USB ケーブル 1 本でつなぎ、ブラウザーから APRS を送信・受信する実験的なウェブページです。インストールは要りません。
IC-705 には APRS の機能がないので、ページが APRS の音（1200 bps）を作って USB で IC-705 に入れ、受信の音もページで解読します。

アイコムとは関係のない、個人が作った非公式のページです。アマチュア無線の免許が必要です。送信は自分の責任で行ってください。

## 使えるもの
- パソコンの Chrome・Edge（Web Serial）
- Android の Chrome（WebUSB）
- Firefox・Safari・iPhone・iPad では使えません。
- IC-9700 も使えます（APRS の送信と D-PRS の送信・レピーター応答はパソコン・Android とも、APRS の受信はパソコンで確かめました）。本体の設定は下の「IC-9700 で使うとき」を見てください。

## できること
- **送信**: 位置情報やメッセージを APRS（144.660 MHz・FM-D）で送信します。D-STAR のレピーターを使う D-PRS でも送信できます。
- **受信**: 144.660 MHz の音を解読して、まわりの局（位置・気象・状態・どこを通って来たか）を一覧にします。
- **ack**: 自分あてのメッセージには、受け取ったという返事（ack）を自動で返します。
- メッセージの定型文 5 つ、位置の登録地点 5 か所。

## 画面の見方
画面は左右 2 列です（スマホの縦向きなどでは 1 列）。
- 左: **無線機**（接続・音の出力先と入力元）／**基本設定**（コールサイン・SSID・経路・記号・コメント）／**送信設定・受信設定**
- 右: **位置情報**（取得と送信）／**メッセージ送信**（To・Message・定型文）／**受信メッセージ**
- 見出しを押すと、その欄を開け閉めできます。
- 右上の一覧で、画面の言葉を日本語・英語に切り替えられます（初めはブラウザーの言葉に合わせます）。

## はじめに IC-705 で設定すること
1. MENU → SET → 外部端子 → MOD 入力 → **DATA MOD を USB** にします。
2. 同じ所の **USB MOD Level（変調入力レベル）を 8%** にします（IC-705 の入口はとても敏感です）。
3. パソコンには、アイコムの USB ドライバーを入れておきます（アイコムのホームページから。**版 1.91 以上**。古い版では Chrome が固まることがありました）。
4. 本体の CI-V アドレスは初期値の A4 のままにしてください。

## つなぎ方
1. IC-705 とパソコン（または Android）を USB ケーブルでつなぎます。
2. 「無線機」の欄で **「接続」** を押します。
   - パソコン: COM ポートの一覧から **「IC-705 Serial Port A (CI-V)」** を選びます（2 つ表示されるときは番号の小さい方）。
   - Android: IC-705 を選び、USB の使用を許可します。IC-9700 は同じ名前が 2 つ出ます。かっこの中に「IC-9700…」と出ているほうを選びます（違っていたら、何も送らずに案内が出ます）。
3. 周波数が表示されれば接続できています。
4. **出力（送信の音）**: パソコンでは「出力先の一覧」を押し、「スピーカー (USB Audio CODEC)」を選びます。Android は何も選ばなくても IC-705 に行きます。
5. **入力（受信の音）**: 「入力元の一覧」を押し、IC-705 の USB の音（パソコンでは「マイク (USB Audio CODEC)」など）を選びます。マイクの使用の許可を聞かれたら許可してください。

- 同じ COM ポートは 1 つのソフトしか使えません。WSJT-X・RS-BA1 などが使っている間はつながりません。
- つないだとき、ページは DTR・RTS をオフにします（USB SEND などの設定で送信にならないように）。
- Android では、IC-705 をつなぐと端末の音がすべて IC-705 へ行きます。**メディアの音量は最大**にしてください（小さいと電波に音が載りません）。

## 基本設定
- **コールサイン**: SSID を付けずに入れ、SSID は一覧から選びます（-7 ハンディ機、-9 車 など）。
- **経路**: ふつうは WIDE1-1（近くのデジピーターに 1 回中継してもらう）。試験でデジピーターを使わないときは「なし」。
- **記号**: 地図に出るマーク（人・車・家・自転車・バイク・キャンプ）。
- **コメント**: 位置情報に付ける短い文（半角の英数字）。

## 送信設定
- **音量**: おすすめは、USB MOD Level 8%・ページの音量 50%・端末の音量は最大です。
- **APRS 周波数**: 初めは日本の 144.660 MHz。海外では一覧（北米など 144.390・ヨーロッパなど 144.800・オーストラリア 145.175・ニュージーランド 144.575・中国と台湾 144.640・ウルグアイとパナマ 144.930・ブラジル 145.570）から選ぶか、「その他」で MHz を入れます。送信・固定・受信開始はこの周波数を使います。
- **方式**: APRS（APRS 周波数・FM-D・音）か D-PRS（D-STAR のレピーター）。位置情報もメッセージも、ここで選んだ方式で送信します。
- **切り替え**（無線機は VFO にしておきます）
  - **送信の前に切り替え、送信後に戻す**（初め）: 送信のときだけ APRS 周波数・FM-D にし、終わったら元の周波数・モードに戻します。
  - **APRS 周波数・FM-D に固定**: 約 1 秒ごとに確かめ、ダイヤルなどで変わっても戻します。APRS で待ち受け続けるとき向けです。
  - **切り替えない**: 無線機の今の設定のまま送信します。
- **送信許可**: 周波数・出力・アンテナを確かめてからチェックします。チェックがないと送信しません。

## 受信する
1. 「入力元」に IC-705 の USB の音を選んでおきます。
2. 「受信設定」の **「受信開始」** を押します。IC-705 が APRS 周波数（日本は 144.660 MHz）・FM-D・FIL1 に切り替わり、待ち受けます。
3. 解読したパケットは右の **「受信メッセージ」** に出ます。「表示」で 3 つから選べます。
   - 「自分あてのみ」: 自分あてのメッセージ（From）と、送信したメッセージ（To）。
   - 「局ごとにまとめる」: ほかの局も、最新の内容を 1 局 1 行で（種類・距離と方角・気象・コメント・どこを通って来たか）。距離と方角は「位置情報」の緯度・経度から出します。
   - 「すべて表示」: ほかの局も、受信した順に 1 件ずつ（300 件まで。同じ内容が 30 秒以内に届いたときは 1 件）。
- 「自分あてのメッセージに ack を返す」と「送信許可」にチェックしてあれば、自分あての番号付きメッセージに ack を自動で返します。
- 受信の音は、IC-705 のスケルチに関係なく USB に流れます。
- **受信中は画面を自動で OFF にしない**: チェックすると、受信中に画面が自動で消えるのを防ぎます（スマホ向け。初めはオフ）。電源ボタンで消したとき・ほかのアプリに切り替えたときは効きません。電池は早く減ります。
- FX.25（誤り訂正を付けた送り方）で出している局の電波は、途中が崩れても直して読みます。設定は要りません（受信だけ。送信はふつうの APRS です）。

## 位置情報を送信する
1. **取得元** を選びます: 無線機の GPS（IC-705）／この端末の GPS／下の緯度・経度（手で入れる）。
2. 「位置情報を取得」を押すと、緯度・経度が入ります。
3. 「送信」を押します。
- **登録地点**: 5 つの枠に、よく使う位置を名前を付けて覚えられます（「保存」）。枠を押すとその位置が入ります。自宅の位置をそのまま出したくないとき（近くの公園にずらす）や、GPS が取れないときに使えます。

## メッセージを送信する
1. **To** に相手のコールサイン（例: APRS2SOTA）、**Message** に本文を入れて「送信」を押します。
2. 相手から ack が届くと、受信メッセージの欄に「✓届いた」と出ます。
3. 「aprs.fi のメッセージ」のリンクから、aprs.fi で届いたかを確かめられます（着くまで 1〜2 分）。
- **定型文**: 5 つの枠。押すと Message に入り、「保存」で今の Message を覚えます。
- APRS2SOTA に送ると、SOTAwatch にスポットを出したり、時刻（/time）を聞いたりできます（APRS2SOTA への登録が必要です）。

## D-PRS で送信する
1. IC-705 の「USB(B)端子機能」を **DVデータ**、GPS の「GPS TX Mode」を **OFF** にします（IC-9700 は下の「IC-9700 で使うとき」）。
2. 送信設定の「方式」を D-PRS にし、レピーターを選びます。選び方は 2 つあります。
   - **一覧から選ぶ**: 先に、下の「レピーターリストを読み込む」をします。「近いレピーターを探す」で、位置情報から近い順にも選べます。
   - **無線機で選ぶ**: 「レピーター」を「本体の今の設定のまま」にして、無線機の DR モードで選びます（「切り替え」の「固定」は使えません）。
3. パソコンでは、「DV データ」の「COM に接続」で **「IC-705 Serial Port B」** を選びます（IC-9700 は CI-V と違うほうの COM。2 つのうち番号の大きいほう）。Android は「接続」のときに自動でつながります（IC-9700 で初めてのときは「USB で接続」で、かっこの中が空のほうを選びます）。
4. 送信します。一覧から選んだときは、レピーターに切り替えて送り、終わったら元に戻します。レピーターから応答があったかも表示します（送信のあと最長 8 秒待ちます）。
   - 「応答あり」は、レピーターまで電波が届いたという意味です。aprs.fi に載るかは、レピーターのゲートウェイしだいです。

### レピーターリストを読み込む
このページにはレピーターの一覧は入っていません。無線機に入っているリストを書き出して使います（最初と、リストを更新したときだけ）。
1. IC-705 に microSD カードを入れ、`SET > SD Card > Import/Export > Export` でレピータリストを選んで書き出します。
2. SD カードの CSV ファイル（`RptList` フォルダー）を、パソコンやスマホで開けるようにします。
3. ページの「リストを読み込む」で、そのファイルを選びます。
- 読むのは、144・430 MHz 帯の DV のレピーターのうち、無線機で「使う」になっている局だけです。
- リストはこの端末のブラウザーの中だけに保存します。どこにも送りません。「リストを消す」で消せます。

## IC-9700 で使うとき
- 送信はメインバンドで行います。サブが 144 MHz 帯だと APRS を送信できないので、MAIN/SUB を入れ替えてください。
- CI-V アドレスは A2 のままにします（ページが自動で A2 にします）。
- D-PRS には、本体の SET > Connectors で次の設定が必要です:
  - 「USB (B)/DATA Function」= **DV Data**
  - 「DV Data/GPS Out Baud Rate」= **9600**
- SET > DV/DD Set の「DV Data TX」は **PTT** にしてください（Auto だと、DV データの口に文字が届いただけで送信になることがあります）。
- パソコンでは COM が 2 つ出ます。番号の小さいほうが CI-V、大きいほうが DV データです。

## うまくいかないとき
- **受信を開始できない（NotAllowedError）**: アドレスバーの左のアイコンからマイクを許可します。Windows のマイクの設定で Chrome が止められていることもあります。
- **電波は出るのに音が載らない**: 出力先が IC-705 になっているか、端末の音量（Android はメディアの音量）が最大か、DATA MOD が USB かを確かめます。パソコンで USB を抜き差ししたあとは、Chrome を再起動しないと直らないことがあります。
- **古い画面が出る**: ページを再読み込みしてください。ページの上に版の番号が出ています。
- **無線機がなくても画面を試したい**: URL の後ろに `?debug` を付けて開くと「デモ」ボタン（偽の無線機。電波は出ません）が出ます。

## データの行き先
- 無線機へ USB で CI-V の命令と音を送るだけです。外のサービスへは何も送りません（aprs.fi は、リンクを押したときに開くだけです）。
- コールサイン・定型文・登録地点・設定は、この端末のブラウザーの中（localStorage）だけに覚えます。

## ほかのページ
- 音の試験: https://nqf18003.github.io/ic705-aprs-beacon/soundtest.html （APRS の音を作って IC-705 に入るかを試す）
- Android の USB の確かめ: https://nqf18003.github.io/ic705-aprs-beacon/usbcheck.html

## ライセンス
MIT License（[LICENSE](LICENSE)）

FX.25 の受信は、Stensat Group LLC の仕様書「FX.25 FEC Extension to AX.25 Link Protocol for Amateur Packet Radio」（0.01.06 DRAFT、2006 年）をもとに書きました。目印（Correlation Tag）の値はこの仕様書によるものです。

受信の解読では、[Dire Wolf](https://github.com/wb2osz/direwolf)（WB2OSZ）の考え方を参考にしました。コードは含んでいません。

---

# IC-705 APRS (English)

**▶ Open the page: https://nqf18003.github.io/ic705-aprs-beacon/** (Japanese / English: choose the language at the top right of the page; it follows your browser language at first)

Quick guide with pictures: https://nqf18003.github.io/ic705-aprs-beacon/guide-en.html

An experimental web page that sends and receives APRS with an Icom IC-705 over one USB cable. The IC-705 has no APRS function, so the page makes the 1200 bps APRS audio, sends it to the radio over USB audio, and decodes the received audio.
Unofficial, not related to Icom. An amateur radio license is required.

- Supported: Chrome / Edge on a PC (Web Serial), Chrome on Android (WebUSB). IC-9700 also works on both (APRS and D-PRS). For IC-9700 D-PRS set USB (B)/DATA Function = DV Data, DV Data/GPS Out Baud Rate = 9600, and DV Data TX = PTT.
- APRS frequency is selectable: 144.660 (Japan, default), 144.390 (North America, Argentina, Chile, Colombia, Southeast Asia), 144.800 (Europe, South Africa, Russia), 145.175 (Australia), 144.575 (New Zealand), 144.640 (China/Taiwan), 144.930 (Uruguay/Panama), 145.570 (Brazil), or any value you enter.
- Send position and messages by APRS (FM-D on the selected frequency) or D-PRS (D-STAR repeater; shows whether the repeater replied).
- Receive: decodes the APRS frequency and lists stations; replies ack automatically to messages for you.
- Radio settings: DATA MOD = USB, USB MOD Level about 8%. On a PC, use Icom USB driver 1.91 or later and choose "IC-705 Serial Port A (CI-V)".
- Add `?debug` to the URL for a demo radio (no RF).
- Nothing is sent to outside services. Settings are stored only in this browser (localStorage).

## License
MIT License ([LICENSE](LICENSE))

FX.25 reception (error correction, receive only) was written from the specification "FX.25 FEC Extension to AX.25 Link Protocol for Amateur Packet Radio" (0.01.06 DRAFT, 2006) by Stensat Group LLC. The correlation tag values come from that document.

The receive decoder was informed by ideas from [Dire Wolf](https://github.com/wb2osz/direwolf) by WB2OSZ. It contains no Dire Wolf code.

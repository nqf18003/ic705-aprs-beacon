// 音の試験ページの「5. 受信の試験（実験）」: 入り口（IC-705 の USB の音）を聞いて rx.js で解読し、表に出す。電波は出さない。
// app.js の $・log・load・save を使う（先に読む）。
'use strict';

const rx = { starting: null, ctx: null, stream: null, node: null, demod: null, seen: new Map(), count: 0, meter: null, demo: false,
  mon: null, rec: null, recPos: 0, recFull: false };
const REC_SEC = 30;   // いつも直前の 30 秒を覚えておき、「保存」で WAV にする

async function rxListInputs() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) { log(L('この端末は入力元の一覧を読めません', 'This device cannot list input devices')); return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((tr) => tr.stop());
  } catch (e) { log(L(`マイクの許可がないので、名前が表示されないことがあります（${e.name}）`, `Without microphone permission, device names may not be shown (${e.name})`)); }
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  const sel = $('rxDev');
  // 無線機ごとに覚える（APRS のページは rigKey がある。IC-9700 は rxDev.9700）
  const key = typeof rigKey === 'function' ? rigKey('rxDev') : 'rxDev';
  const want9700 = typeof rigIs9700 === 'function' && rigIs9700();
  const keep = load(key, '');
  sel.replaceChildren(new Option(L('既定の入力元', 'Default input'), ''));
  for (const d of devs) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    sel.appendChild(new Option(d.label || L(`（名前なし ${d.deviceId.slice(0, 6)}）`, `(no name ${d.deviceId.slice(0, 6)})`), d.deviceId));
  }
  // IC-705 は番号なしの USB、IC-9700 は「2- USB Audio CODEC」（このパソコン）
  const usb = devs.find((d) => d.deviceId && d.deviceId !== 'default' && /usb/i.test(d.label) && /^2-/.test(d.label.replace(/^[^(]*\(/, '')) === want9700);
  sel.value = devs.some((d) => d.deviceId === keep) ? keep : usb ? usb.deviceId : '';
  if (!keep && usb) { save(key, usb.deviceId); log(L(`入力元に「${usb.label}」を選びました（ちがえば選び直してください）`, `Selected "${usb.label}" as the input (choose again if wrong)`)); }
  log(L(`入力元 ${devs.length} 個`, `${devs.length} input device(s)`));
  // モニターの出し先（パソコンのスピーカーを選ぶ。IC-705 をつなぐと「いつもの出し先」が IC-705 になることがある）
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  const os = $('rxOut');
  const keepOut = load('rxOut', '');
  os.replaceChildren(new Option(L('既定の出力先', 'Default output'), ''));
  for (const d of outs) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    os.appendChild(new Option(d.label || L(`（名前なし ${d.deviceId.slice(0, 6)}）`, `(no name ${d.deviceId.slice(0, 6)})`), d.deviceId));
  }
  os.value = outs.some((d) => d.deviceId === keepOut) ? keepOut : '';
  if (devs.some((d) => /usb audio codec/i.test(d.label))) log(L('「USB Audio CODEC」が無線機の受信の音です（無線機が 2 台なら、番号の付いていないほうが IC-705 のことが多い）', '"USB Audio CODEC" is the radio\'s receive audio (with two radios, the one without a number is often the IC-705)'));
}

function rxShow(p, mine) {
  const d = new Date();
  // デモの音から出たものには「（デモ）」と付ける（本物の電波と見間違えないように。2026-12-16）
  const t = L(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}${rx.demo ? '（デモ）' : ''}`, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}${rx.demo ? ' (demo)' : ''}`);
  const all = $('rxAll');
  all.textContent = `${t} ${p.text}\n` + all.textContent.slice(0, 20000);
  if (mine && $('rxMine')) $('rxMine').textContent = `${t} ${mine}\n` + $('rxMine').textContent;
}

// 解読できたフレーム 1 つ
function rxFrame(bytes) {
  const p = RX.parseFrame(bytes);
  if (!p) return;
  // デジピーターの中継で同じものが何度も来るので、送り主と中身が同じなら 30 秒は 1 回だけ
  const key = `${p.src}|${p.info}`;
  const now = Date.now();
  for (const [k, at] of rx.seen) if (now - at > 30000) rx.seen.delete(k);
  if (rx.seen.has(key)) return;
  rx.seen.set(key, now);
  rx.count++;
  $('rxCount').textContent = String(rx.count);
  // ページに係があれば、すべてのパケットを渡す（APRS のページの「受信メッセージ」の「すべて」。2026-12-19）
  if (typeof window.rxOnFrame === 'function') { try { window.rxOnFrame(p); } catch (e) { log(L(`受信したものを表に出せませんでした（${e.message}）`, `Could not show the received packet in the list (${e.message})`)); } }
  const me = APRS.parseCall($('call').value);
  // iGate がネットから流したもの（}…）は、中の送り主と中身で見る（APRS2SOTA の返事など。2026-12-17）
  const tp = RX.parseThirdParty(p.info);
  const from = tp ? tp.src : p.src;
  const m = RX.parseMessage(tp ? tp.info : p.info);
  let mine = null;
  if (m && me && m.to.toUpperCase() === APRS.callText(me)) {
    const via = tp ? L(`（${p.src} がネットから流したもの）`, ` (relayed from the Internet by ${p.src})`) : '';
    mine = m.ack ? L(`${from} から ack${m.ack}${via}`, `ack${m.ack} from ${from}${via}`)
      : m.rej ? L(`${from} から rej${m.rej}${via}`, `rej${m.rej} from ${from}${via}`)
        : L(`${from} から: ${m.body}${m.msgNo ? `（番号 ${m.msgNo}）` : ''}${via}`, `From ${from}: ${m.body}${m.msgNo ? ` (no. ${m.msgNo})` : ''}${via}`);
    log(L(`${rx.demo ? '（デモ）' : ''}自分あてのメッセージ: ${mine}`, `${rx.demo ? '(demo) ' : ''}Message for me: ${mine}`));
  }
  rxShow(p, mine);
  // 自分あてなら、ページに係があれば知らせる（APRS のページ: やりとりに出し、ack を返す。音の試験ページには係がないので返さない）
  if (mine && typeof window.rxOnMine === 'function') {
    window.rxOnMine({ from, body: m.body, msgNo: m.msgNo || null, ack: m.ack || null, rej: m.rej || null, igate: tp ? p.src : null, demo: rx.demo });
  }
}

async function rxStart() {
  if (rx.ctx || rx.starting) return;
  // 準備中（周波数の切り替え・マイクの許可待ち）にもう一度押されても二重に始めない。準備中に「受信停止」を押したらやめる（2026-12-22）
  const my = rx.starting = {};
  const cancelled = () => rx.starting !== my;
  $('rxStartBtn').disabled = true; $('rxStopBtn').disabled = false;
  // ページに係があれば、受信の前に無線機を切り替える（APRS のページ: 144.660 MHz・FM-D・FIL1）
  if (typeof window.rxBeforeStart === 'function') { try { await window.rxBeforeStart(); } catch (e) { log(L(`周波数・モードの切り替えで止まりました（${e.message}）`, `Stopped while switching frequency/mode (${e.message})`)); } }
  if (cancelled()) return;
  try {
    const devId = $('rxDev').value;
    if (!devId) log(L('入力元が「既定の入力元」です。何も読めないときは「入力元の一覧」で IC-705 の USB の音を選んでください', 'The input is "Default input". If nothing is decoded, use "List inputs" to choose the radio\'s USB audio'));
    // 音の加工（エコー消し・雑音消し・自動の大きさ）は APRS の音を壊すので切る
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: devId ? { exact: devId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    if (cancelled()) { stream.getTracks().forEach((tr) => tr.stop()); return; }
    rx.stream = stream;
    // 入力が切れた（USB が抜けたなど）ら受信を止めて知らせる。別のマイクで始めてしまわないよう、自動では再開しない（2026-12-22）
    const track = stream.getAudioTracks()[0];
    if (track) track.addEventListener('ended', () => { if (rx.stream === stream) rxLost(); });
    rx.ctx = new AudioContext();
    if (rx.ctx.state === 'suspended') { try { await rx.ctx.resume(); } catch (e) { /* 無視 */ } }
    if (cancelled()) return;
    const srcNode = rx.ctx.createMediaStreamSource(rx.stream);
    rx.node = rx.ctx.createScriptProcessor(4096, 1, 1);
    rx.demod = new RX.AfskDemod(rx.ctx.sampleRate, rxFrame);
    rx.rec = new Float32Array(Math.round(rx.ctx.sampleRate * REC_SEC)); rx.recPos = 0; rx.recFull = false;
    rx.node.onaudioprocess = (ev) => {
      const x = ev.inputBuffer.getChannelData(0);
      rx.demod.push(x);
      // 直前の 30 秒を輪にして覚える
      for (let i = 0; i < x.length; i++) { rx.rec[rx.recPos++] = x[i]; if (rx.recPos >= rx.rec.length) { rx.recPos = 0; rx.recFull = true; } }
    };
    const mute = rx.ctx.createGain();
    mute.gain.value = 0;   // 聞いた音は鳴らさない（つながないと動かないブラウザーがあるので 0 でつなぐ）
    srcNode.connect(rx.node); rx.node.connect(mute); mute.connect(rx.ctx.destination);
    // モニター: 入ってきた音をそのまま鳴らす（チェックのときだけ大きさ 1）
    rx.mon = rx.ctx.createGain();
    rx.mon.gain.value = $('rxMon').checked ? 1 : 0;
    srcNode.connect(rx.mon); rx.mon.connect(rx.ctx.destination);
    await rxSetOut();
    if (cancelled()) return;
    rx.meter = setInterval(() => {
      const v = Math.sqrt(rx.demod ? rx.demod.level : 0);
      $('rxLevel').value = Math.min(1, v * 3);
      $('rxLevelText').textContent = v > 0.0001 ? `${(20 * Math.log10(v)).toFixed(0)} dB` : L('音なし', 'no audio');
    }, 200);
    const label = rx.stream.getAudioTracks()[0]?.label || '';
    log(L(`受信を開始しました（${label || '既定の入力元'}・${rx.ctx.sampleRate} Hz）`, `Started receiving (${label || 'default input'}, ${rx.ctx.sampleRate} Hz)`));
    rx.starting = null;
  } catch (e) {
    if (cancelled()) return;   // 準備中に止めた
    log(L(`受信を開始できませんでした（${e.name || ''} ${e.message}）${rxErrorHint(e)}`, `Could not start receiving (${e.name || ''} ${e.message})${rxErrorHint(e)}`));
    await rxStop(true);
  }
}

async function rxSetOut() {
  const id = $('rxOut').value;
  if (!rx.ctx || !rx.ctx.setSinkId) { if (id) log(L('この端末はモニターの出力先を選べません（既定の出力先で鳴らします）', 'This device cannot choose the monitor output (plays on the default output)')); return; }
  try { await rx.ctx.setSinkId(id || ''); } catch (e) { log(L(`モニターの出力先を選べませんでした（${e.name}）`, `Could not select the monitor output (${e.name})`)); }
}

// 直前の 30 秒を WAV で保存する（ダウンロードのフォルダーへ）
function rxSave() {
  if (!rx.rec || !rx.ctx) { log(L('「受信開始」を押してから保存してください', 'Press "Start RX" before saving')); return; }
  const n = rx.recFull ? rx.rec.length : rx.recPos;
  if (n < 100) { log(L('まだ音がありません', 'No audio yet')); return; }
  const out = new Float32Array(n);
  if (rx.recFull) { out.set(rx.rec.subarray(rx.recPos)); out.set(rx.rec.subarray(0, rx.recPos), rx.rec.length - rx.recPos); }
  else out.set(rx.rec.subarray(0, n));
  const d = new Date();
  const two = (v) => String(v).padStart(2, '0');
  const name = `aprs-rx-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.wav`;
  const url = URL.createObjectURL(new Blob([APRS.toWav(out, rx.ctx.sampleRate)], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  log(L(`直前の ${(n / rx.ctx.sampleRate).toFixed(0)} 秒を保存しました: ${name}（ダウンロードのフォルダー）`, `Saved the last ${(n / rx.ctx.sampleRate).toFixed(0)} s: ${name} (in your Downloads folder)`));
}

// 受信を始められなかったときの直し方（2026-12-19 ユーザーの希望。Windows の Chrome でマイクが「ブロック」になっていて NotAllowedError が出た）
function rxErrorHint(e) {
  const n = (e && e.name) || '', m = (e && e.message) || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') {
    if (/system/i.test(m)) return L(' → Windows の「設定 → プライバシーとセキュリティ → マイク」で、マイクへのアクセスとデスクトップ アプリのアクセスをオンにしてください。', ' → In Windows "Settings → Privacy & security → Microphone", turn on microphone access and "Let desktop apps access your microphone".');
    return L(' → アドレスバーの左のアイコンを押し、「マイク」を「許可」にしてから再読み込みしてください。', ' → Click the icon at the left of the address bar, set "Microphone" to "Allow", then reload the page.');
  }
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return L(' → 入力元が見つかりません。無線機の USB を接続し直し、「入力元の一覧」で選び直してください。', ' → Input device not found. Reconnect the radio\'s USB and choose it again with "List inputs".');
  if (n === 'NotReadableError' || n === 'AbortError') return L(' → 入力元を使えませんでした。ほかのアプリ（WSJT-X など）が使っていないか確かめ、無線機の USB を接続し直してください。', ' → Could not use the input device. Make sure no other app (such as WSJT-X) is using it, and reconnect the radio\'s USB.');
  return '';
}

// 受信中に入力が切れた
async function rxLost() {
  await rxStop(true);
  $('rxLevelText').textContent = L('入力が切れました', 'Input lost');
  log(L('入力が切れたので受信を停止しました。無線機の USB を確かめて、「受信開始」を押してください', 'The input was lost, so receiving stopped. Check the radio\'s USB and press "Start RX"'));
}

async function rxStop(quiet) {
  rx.starting = null;
  if (rx.meter) { clearInterval(rx.meter); rx.meter = null; }
  if (rx.node) { rx.node.onaudioprocess = null; try { rx.node.disconnect(); } catch (e) { /* 無視 */ } rx.node = null; }
  if (rx.stream) { rx.stream.getTracks().forEach((tr) => tr.stop()); rx.stream = null; }
  const ctx = rx.ctx;
  rx.ctx = null; rx.demod = null; rx.mon = null;
  $('rxStartBtn').disabled = false; $('rxStopBtn').disabled = true;
  $('rxLevel').value = 0; $('rxLevelText').textContent = '　';
  if (ctx) { try { await ctx.close(); } catch (e) { /* 無視 */ } }
  if (!quiet) log(L('受信を停止しました', 'Stopped receiving'));
}

// デモ: 作った音（位置 1 つと自分あてのメッセージ 1 つ）に雑音をのせて解読する。入り口も電波も使わない
function rxDemo() {
  const me = APRS.parseCall($('call').value) || APRS.parseCall('JA1ABC-7');
  const rate = 48000;
  const frames = [
    APRS.buildFrame(APRS.parseCall('JA3XYZ-9'), [APRS.parseCall('WIDE1-1')], APRS.positionInfo(34.69, 135.5, '/>', 'demo')),
    APRS.buildFrame(APRS.parseCall('APRS2S'), [], APRS.messageInfo(APRS.callText(me), `${new Date().toUTCString().slice(5, 22)} UTC`, '1')),
  ];
  const d = new RX.AfskDemod(rate, rxFrame);
  rx.demo = true;
  try {
  for (const f of frames) {
    const s = APRS.bitsToAfsk(APRS.frameToBits(f, 30, 3), rate);
    const all = new Float32Array(s.length + rate / 5);
    all.set(s, rate / 10);
    for (let i = 0; i < all.length; i++) all[i] = all[i] * 0.4 + (Math.random() * 2 - 1) * 0.08;
    d.push(all);
  }
  } finally { rx.demo = false; }
  log(L(`（デモ）2 つの文を音にして解読しました（自分あて = ${APRS.callText(me)}）`, `(demo) Encoded two packets as audio and decoded them (me = ${APRS.callText(me)})`));
}

function rxInit() {
  $('rxListBtn').addEventListener('click', rxListInputs);
  $('rxDev').addEventListener('change', () => save(typeof rigKey === 'function' ? rigKey('rxDev') : 'rxDev', $('rxDev').value));
  $('rxStartBtn').addEventListener('click', rxStart);
  $('rxStopBtn').addEventListener('click', () => rxStop(false));
  $('rxDemoBtn').addEventListener('click', rxDemo);
  $('rxSaveBtn').addEventListener('click', rxSave);
  $('rxMon').addEventListener('change', () => { if (rx.mon) rx.mon.gain.value = $('rxMon').checked ? 1 : 0; });
  $('rxOut').addEventListener('change', () => { save('rxOut', $('rxOut').value); rxSetOut(); });
  $('rxStopBtn').disabled = true;
  window.addEventListener('pagehide', () => rxStop(true));
}
rxInit();

// 音の試験ページの「5. 受信の試験（実験）」: 入り口（IC-705 の USB の音）を聞いて rx.js で解読し、表に出す。電波は出さない。
// app.js の $・log・load・save を使う（先に読む）。
'use strict';

const rx = { starting: null, ctx: null, stream: null, node: null, demod: null, seen: new Map(), count: 0, meter: null, demo: false,
  mon: null, ring: null, worker: null, proc: null, direct: false, level: 0, total: 0, rate: 0, recWait: null,
  lost: null, lostMs: 0 };
// 別スレッドの部品（rxthread.js）。このファイルと同じ場所・同じ ?v=版 で読む
const RX_THREAD = new URL('rxthread.js' + new URL(document.currentScript.src).search, document.currentScript.src).href;
const RX_LATENCY = 0.5;   // 直接受け取れない端末で、音をためておく長さ（秒）。小さいと、端末が忙しいときに音が消える（2026-12-24）
const REC_SEC = 30;   // いつも直前の 30 秒を覚えておき、「保存」で WAV にする

// 入力元・モニターの出力先の選択肢を作り、want を選ぶ。覚えているものが無ければ、そのことが分かる項目を出す（黙って既定のマイクで受信しないように。2026-12-24）
function rxFill(sel, first, devs, want, gone) {
  sel.replaceChildren(new Option(first, ''));
  for (const d of devs) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    sel.appendChild(new Option(d.label || L(`（名前なし ${d.deviceId.slice(0, 6)}）`, `(no name ${d.deviceId.slice(0, 6)})`), d.deviceId));
  }
  if (want && !devs.some((d) => d.deviceId === want)) sel.appendChild(new Option(gone, want));
  sel.value = want;
}
const rxFillIn = (devs, want, gone) => rxFill($('rxDev'), L('既定の入力元', 'Default input'), devs, want, gone);
const rxFillOut = (devs, want, gone) => rxFill($('rxOut'), L('既定の出力先', 'Default output'), devs, want, gone);
// 無線機ごとに覚える（APRS のページは rigKey がある。IC-9700 は rxDev.9700）
const rxDevKey = () => (typeof rigKey === 'function' ? rigKey('rxDev') : 'rxDev');
let rxListed = 0;   // 一覧を作った回数（待っている間に「入力元の一覧」が押されたら、そちらを優先する）

// 前に選んだ入力元・モニターの出力先を戻す（ページを開いたとき・無線機に接続したとき・USB を抜き差ししたとき。2026-12-24）。
// マイクの許可は求めない。許可がまだなら機器の名前が分からないので「前に選んだ入力元」と出す
async function rxRestoreInputs() {
  if (rx.ctx || rx.starting) return;   // 受信中・準備中は触らない
  const my = rxListed;
  let all = [];
  try { all = await navigator.mediaDevices.enumerateDevices(); } catch (e) { /* 一覧を読めない端末 */ }
  if (my !== rxListed || rx.ctx || rx.starting) return;
  const known = (kind) => all.filter((d) => d.kind === kind && d.deviceId && d.label);
  const ins = known('audioinput'), outs = known('audiooutput');
  const pick = (sel, devs, keep) => (sel.value && devs.some((d) => d.deviceId === sel.value) ? sel.value : keep);
  rxFillIn(ins, pick($('rxDev'), ins, load(rxDevKey(), '')), ins.length ? L('前に選んだ入力元（見つかりません）', 'Previously selected input (not found)') : L('前に選んだ入力元', 'Previously selected input'));
  rxFillOut(outs, pick($('rxOut'), outs, load('rxOut', '')), outs.length ? L('前に選んだ出力先（見つかりません）', 'Previously selected output (not found)') : L('前に選んだ出力先', 'Previously selected output'));
}

// 初めて使うとき、無線機の USB の音を選ぶ（2026-12-24。前は「USB」と付く最初のもので、FTDX10 を選ぶことがあった）。
// 1. 名前に IC-705（IC-9700）と付くもの 2. 標準の名前「USB Audio CODEC」（IC-9700 は「2-」が付くほう。このパソコン） 3. ほかの USB の音（Android など）。
// ほかの無線機の名前が付いたものと、FTDX10 などの「USB AUDIO  CODEC」（大文字・空白 2 つ）は選ばない。無ければ undefined
function rxPickRadio(devs, want9700) {
  const list = devs.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const inner = (d) => d.label.replace(/^[^(]*\(/, '');
  const other = (d) => /\b(IC-?\d|FT-?\d|FT-?DX|TS-?\d|TH-?D)/i.test(d.label) || /USB AUDIO  CODEC/.test(d.label);
  const side = (d) => /^\d+-/.test(inner(d)) === want9700;
  return list.find((d) => (want9700 ? /IC-?9700/i : /IC-?705/i).test(d.label))
    || list.find((d) => !other(d) && side(d) && /USB Audio CODEC/.test(d.label))
    || list.find((d) => !other(d) && side(d) && /usb/i.test(d.label));
}

async function rxListInputs() {
  rxListed++;
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) { log(L('この端末は入力元の一覧を読めません', 'This device cannot list input devices')); return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((tr) => tr.stop());
  } catch (e) { log(L(`マイクの許可がないので、名前が表示されないことがあります（${e.name}）`, `Without microphone permission, device names may not be shown (${e.name})`)); }
  rxListed++;
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  const key = rxDevKey();
  const want9700 = typeof rigIs9700 === 'function' && rigIs9700();
  const keep = load(key, '');
  const usb = rxPickRadio(devs, want9700);
  rxFillIn(devs, devs.some((d) => d.deviceId === keep) ? keep : usb ? usb.deviceId : keep, L('前に選んだ入力元（見つかりません）', 'Previously selected input (not found)'));
  if (!keep && usb) { save(key, usb.deviceId); log(L(`入力元に「${usb.label}」を選びました（ちがえば選び直してください）`, `Selected "${usb.label}" as the input (choose again if wrong)`)); }
  log(L(`入力元 ${devs.length} 個`, `${devs.length} input device(s)`));
  // モニターの出し先（パソコンのスピーカーを選ぶ。IC-705 をつなぐと「いつもの出し先」が IC-705 になることがある）
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  const keepOut = load('rxOut', '');
  rxFillOut(outs, outs.some((d) => d.deviceId === keepOut) ? keepOut : '', '');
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

// 解読の係（別スレッド。rxthread.js）を起こす
async function rxWorker() {
  if (typeof Worker === 'undefined') throw new Error(L('この端末は未対応', 'not supported on this device'));
  const w = new Worker(RX_THREAD);
  rx.worker = w;
  try {
    await new Promise((ok, ng) => {
      const timer = setTimeout(() => ng(new Error(L('時間切れ', 'timed out'))), 10000);
      w.onmessage = (e) => { if (e.data.k === 'ready') { clearTimeout(timer); ok(); } };
      w.onerror = (e) => { clearTimeout(timer); ng(new Error(e.message || L('読み込みに失敗', 'failed to load'))); };
    });
  } catch (e) { rxDropWorker(w); throw e; }
  return w;
}
function rxDropWorker(w) { w.terminate(); if (rx.worker === w) rx.worker = null; }
// 解読の係から届くものを受ける。onAudio は音が届くたびに呼ぶ
function rxListen(w, onAudio) {
  w.onmessage = (e) => {
    if (rx.worker !== w) return;   // 止めたあとに届いたもの
    const d = e.data;
    if (d.k === 'level') { rx.level = d.level; rx.total = d.total; rx.rate = d.rate; if (onAudio) onAudio(); }
    else if (d.k === 'frame') rxFrame(d.bytes);
    else if (d.k === 'rec' && rx.recWait) { rx.recWait(d.x); rx.recWait = null; }
  };
  // 受信の途中で止まったら、気づけるように受信を止めて知らせる
  w.onerror = (e) => { if (rx.worker === w) { rxStop(true); log(L(`受信の処理が止まりました（${e.message || ''}）。「受信開始」を押し直してください`, `The receiver stopped working (${e.message || ''}). Press "Start RX" again`)); } };
}

// ブラウザーが受けた音を、AudioContext を通さずに直接読む（2026-12-24。パソコンが忙しくても音が消えない）。
// Chrome・Edge だけが持つ機能。3 秒待っても音が来なければ例外を出す（rxThread に切り替える）
const rxCanDirect = () => typeof MediaStreamTrackProcessor !== 'undefined' && typeof Worker !== 'undefined';
async function rxDirect(track, cancelled) {
  const w = await rxWorker();
  if (cancelled()) { rxDropWorker(w); return; }
  const proc = new MediaStreamTrackProcessor({ track, maxBufferSize: 500 });   // 10 ms × 500 = 約 5 秒分までためられる
  rx.proc = proc;
  try {
    await new Promise((ok, ng) => {
      const timer = setTimeout(() => ng(new Error(L('音が届かない', 'no audio arrived'))), 3000);
      let live = false;   // 音が 1 度でも届いたか
      rxListen(w, () => { live = true; clearTimeout(timer); ok(); });
      const broke = w.onerror;
      w.onerror = (e) => { if (live) broke(e); else { clearTimeout(timer); ng(new Error(e.message || '')); } };
      w.postMessage({ k: 'direct', readable: proc.readable, sec: REC_SEC }, [proc.readable]);
    });
    if (rx.worker === w) rx.direct = true;
  } catch (e) { if (rx.proc === proc) rx.proc = null; rxDropWorker(w); throw e; }
}

// 直接読めない端末: AudioWorklet で受けて、別スレッドで解読する。始められなければ例外を出す
async function rxThread(ctx, srcNode, mute, cancelled) {
  if (!ctx.audioWorklet) throw new Error(L('この端末は未対応', 'not supported on this device'));
  const w = await rxWorker();
  try {
    await ctx.audioWorklet.addModule(RX_THREAD);
    if (cancelled()) { rxDropWorker(w); return; }
    const node = new AudioWorkletNode(ctx, 'rx-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const ch = new MessageChannel();
    rxListen(w);
    w.postMessage({ k: 'start', rate: ctx.sampleRate, sec: REC_SEC, port: ch.port1 }, [ch.port1]);
    node.port.postMessage(ch.port2, [ch.port2]);
    rx.node = node;
    srcNode.connect(node); node.connect(mute);
  } catch (e) { rxDropWorker(w); throw e; }
}

// 消えた音を数える: ブラウザーが受けた長さ（track.stats）と、解読に届いた長さの差。届くまでの遅れは揺れるので、5 秒ごとの一番小さい差で比べる。
// AudioContext の時計は音が消えると一緒に遅れるので、音の番号では見つけられない（2026-12-24 の受信テストで分かった）。track.stats のない端末では数えない
function rxCountLost() {
  const track = rx.stream && rx.stream.getAudioTracks()[0];
  const got = track && track.stats && track.stats.totalFramesDuration;
  if (typeof got !== 'number' || !rx.rate || !rx.total) return;
  const now = Date.now(), diff = got - rx.total / rx.rate * 1000;
  const c = rx.lost || (rx.lost = { from: now, min: Infinity, base: null, told: 0, toldAt: 0 });
  c.min = Math.min(c.min, diff);
  if (now - c.from < 5000) return;
  if (c.base === null) c.base = c.min;
  else rx.lostMs = Math.max(rx.lostMs, Math.round(c.min - c.base));
  c.from = now; c.min = Infinity;
  if (rx.lostMs - c.told >= 100 && now - c.toldAt >= 60000) {   // 知らせるのは 1 分に 1 回まで
    log(L(`受信の音が ${((rx.lostMs - c.told) / 1000).toFixed(1)} 秒分消えました（端末が忙しいと起きます。その間の電波は読めないことがあります）`, `${((rx.lostMs - c.told) / 1000).toFixed(1)} s of receive audio was lost (this happens when the device is busy; packets during that time may be missed)`));
    c.told = rx.lostMs; c.toldAt = now;
  }
}

// 今までの受け方（画面と同じスレッド）。別スレッドが使えない端末のために残す
function rxSameThread(ctx, srcNode, mute) {
  rx.node = ctx.createScriptProcessor(4096, 1, 1);
  rx.demod = new RX.AfskDemod(ctx.sampleRate, rxFrame);
  rx.ring = new RX.Ring(Math.round(ctx.sampleRate * REC_SEC));
  rx.node.onaudioprocess = (ev) => {
    const x = ev.inputBuffer.getChannelData(0);
    rx.demod.push(x);
    rx.ring.push(x);
  };
  srcNode.connect(rx.node); rx.node.connect(mute);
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
    rx.level = 0; rx.total = 0; rx.rate = 0; rx.direct = false; rx.lost = null; rx.lostMs = 0;
    // モニターの音・直接読めない端末の受信に使う。解読で使うときは、音が消えないようにためを大きくする
    const open = async (opt) => {
      rx.ctx = new AudioContext(opt);
      if (rx.ctx.state === 'suspended') { try { await rx.ctx.resume(); } catch (e) { /* 無視 */ } }
    };
    if (rxCanDirect()) {
      await open();
      if (cancelled()) return;
      try { await rxDirect(track, cancelled); }
      catch (e) {
        if (cancelled()) return;
        log(L(`音を直接受け取れないので、別の受け方で受信します（${e.message}）`, `Cannot read the audio directly, so using another way (${e.message})`));
        const old = rx.ctx; rx.ctx = null;
        try { await old.close(); } catch (e2) { /* 無視 */ }
      }
      if (cancelled()) return;
    }
    if (!rx.direct) await open({ latencyHint: RX_LATENCY });
    if (cancelled()) return;
    const srcNode = rx.ctx.createMediaStreamSource(rx.stream);
    if (!rx.direct) {
      const mute = rx.ctx.createGain();
      mute.gain.value = 0;   // 聞いた音は鳴らさない（つながないと動かないブラウザーがあるので 0 でつなぐ）
      mute.connect(rx.ctx.destination);
      try { await rxThread(rx.ctx, srcNode, mute, cancelled); }
      catch (e) {
        if (cancelled()) return;
        log(L(`別スレッドで受信できないので、画面と同じスレッドで受信します（${e.message}）`, `Cannot receive in a separate thread, so using the page thread (${e.message})`));
        rxSameThread(rx.ctx, srcNode, mute);
      }
    }
    if (cancelled()) return;
    // モニター: 入ってきた音をそのまま鳴らす（チェックのときだけ大きさ 1）
    rx.mon = rx.ctx.createGain();
    rx.mon.gain.value = $('rxMon').checked ? 1 : 0;
    srcNode.connect(rx.mon); rx.mon.connect(rx.ctx.destination);
    await rxSetOut();
    if (cancelled()) return;
    rx.meter = setInterval(() => {
      const v = Math.sqrt(rx.demod ? rx.demod.level : rx.level);
      $('rxLevel').value = Math.min(1, v * 3);
      $('rxLevelText').textContent = v > 0.0001 ? `${(20 * Math.log10(v)).toFixed(0)} dB` : L('音なし', 'no audio');
      rxCountLost();
    }, 200);
    const label = rx.stream.getAudioTracks()[0]?.label || '';
    log(L(`受信を開始しました（${label || '既定の入力元'}・${rx.rate || rx.ctx.sampleRate} Hz）`, `Started receiving (${label || 'default input'}, ${rx.rate || rx.ctx.sampleRate} Hz)`));
    rx.starting = null;
    rxAwake();
  } catch (e) {
    if (cancelled()) return;   // 準備中に止めた
    log(L(`受信を開始できませんでした（${e.name || ''} ${e.message}）${rxErrorHint(e)}`, `Could not start receiving (${e.name || ''} ${e.message})${rxErrorHint(e)}`));
    await rxStop(true);
  }
}

// 受信中に画面が自動で消えないようにする（「受信中は画面を自動で OFF にしない」。Wake Lock。2026-12-25 ユーザーの希望）。
// ページが隠れるとブラウザーが勝手に外すので、表に戻ったときにかけ直す。音の試験ページにはチェックがないので何もしない
let rxWake = null, rxWaking = false;
const rxWantAwake = () => !!($('rxAwake') && $('rxAwake').checked && rx.ctx && !rx.starting && document.visibilityState === 'visible');
async function rxAwake() {
  if (!rxWantAwake()) {
    const w = rxWake; rxWake = null;
    if (w) { try { await w.release(); } catch (e) { /* 無視 */ } }
    return;
  }
  if (rxWake || rxWaking || !navigator.wakeLock) return;
  rxWaking = true;
  try {
    const w = await navigator.wakeLock.request('screen');
    rxWake = w;
    w.addEventListener('release', () => { if (rxWake === w) rxWake = null; });
  } catch (e) {
    if (rxWantAwake()) log(L(`画面を OFF にしない設定が効きませんでした（${e.name}）。電池の節約（省電力）モードを切るか、端末の設定で画面が消えるまでの時間を長くしてください`, `Could not keep the screen on (${e.name}). Turn off battery saver, or set a longer screen timeout on the device`));
  }
  rxWaking = false;
  if (rxWake && !rxWantAwake()) rxAwake();   // 待っている間に受信を止めた・チェックを外した
}

async function rxSetOut() {
  const id = $('rxOut').value;
  if (!rx.ctx || !rx.ctx.setSinkId) { if (id) log(L('この端末はモニターの出力先を選べません（既定の出力先で鳴らします）', 'This device cannot choose the monitor output (plays on the default output)')); return; }
  try { await rx.ctx.setSinkId(id || ''); } catch (e) { log(L(`モニターの出力先を選べませんでした（${e.name}）`, `Could not select the monitor output (${e.name})`)); }
}

// 直前の 30 秒を WAV で保存する（ダウンロードのフォルダーへ）
async function rxSave() {
  const ctx = rx.ctx;
  if (!ctx || (!rx.worker && !rx.ring)) { log(L('「受信開始」を押してから保存してください', 'Press "Start RX" before saving')); return; }
  if (rx.recWait) return;   // 受け取り待ち
  const out = rx.worker ? await new Promise((ok) => { rx.recWait = ok; rx.worker.postMessage({ k: 'rec' }); }) : rx.ring.read();
  const n = out ? out.length : 0, rate = rx.rate || ctx.sampleRate;
  if (n < 100) { log(L('まだ音がありません', 'No audio yet')); return; }
  const d = new Date();
  const two = (v) => String(v).padStart(2, '0');
  const name = `aprs-rx-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.wav`;
  const url = URL.createObjectURL(new Blob([APRS.toWav(out, rate)], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  log(L(`直前の ${(n / rate).toFixed(0)} 秒を保存しました: ${name}（ダウンロードのフォルダー）`, `Saved the last ${(n / rate).toFixed(0)} s: ${name} (in your Downloads folder)`));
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
  if (rx.worker) { rx.worker.terminate(); rx.worker = null; }
  if (rx.recWait) { rx.recWait(null); rx.recWait = null; }
  if (rx.node) { rx.node.onaudioprocess = null; try { rx.node.disconnect(); } catch (e) { /* 無視 */ } rx.node = null; }
  if (rx.stream) { rx.stream.getTracks().forEach((tr) => tr.stop()); rx.stream = null; }
  const ctx = rx.ctx;
  rx.ctx = null; rx.demod = null; rx.ring = null; rx.mon = null; rx.proc = null; rx.direct = false;
  rxAwake();   // 画面を OFF にしない設定を外す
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
  $('rxDev').addEventListener('change', () => save(rxDevKey(), $('rxDev').value));
  $('rxStartBtn').addEventListener('click', rxStart);
  $('rxStopBtn').addEventListener('click', () => rxStop(false));
  $('rxDemoBtn').addEventListener('click', rxDemo);
  $('rxSaveBtn').addEventListener('click', rxSave);
  $('rxMon').addEventListener('change', () => { if (rx.mon) rx.mon.gain.value = $('rxMon').checked ? 1 : 0; });
  $('rxOut').addEventListener('change', () => { save('rxOut', $('rxOut').value); rxSetOut(); });
  if ($('rxAwake')) {
    $('rxAwake').checked = load('rxAwake', '0') === '1';
    $('rxAwake').addEventListener('change', () => { save('rxAwake', $('rxAwake').checked ? '1' : '0'); rxAwake(); });
    document.addEventListener('visibilitychange', rxAwake);
    if (!navigator.wakeLock) {
      $('rxAwake').checked = false; $('rxAwake').disabled = true;
      $('rxAwakeNote').textContent = L('このブラウザーでは使えません。端末の設定で、画面が消えるまでの時間を長くしてください。', 'Not supported by this browser. Set a longer screen timeout on the device.');
    }
  }
  $('rxStopBtn').disabled = true;
  window.addEventListener('pagehide', () => rxStop(true));
  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    rxRestoreInputs();
    navigator.mediaDevices.addEventListener('devicechange', rxRestoreInputs);
  }
}
rxInit();

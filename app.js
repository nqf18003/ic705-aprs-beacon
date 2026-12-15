// IC-705 APRS 音の試験: 画面・音を出す・USB の CI-V（Web Serial）で送信の切り替え
'use strict';

const $ = (id) => document.getElementById(id);
const LS = 'ic705aprs.';
const RATE = 48000;
const CTRL_ADDR = 0xE0;
const ICOM_VID = 0x0C26;   // IC-705 の USB（COM の A・B）
const CP210X = { usbVendorId: 0x10C4, usbProductId: 0xEA60 };   // IC-9700 の USB（Silicon Labs CP210x）
const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load(k, d) { try { const v = localStorage.getItem(LS + k); return v == null ? d : v; } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem(LS + k, v); } catch (e) { /* 覚えられなくても動く */ } }

function log(msg) {
  const d = new Date();
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  const el = $('log');
  el.textContent += `${t} ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}
// 接続の手順をローカルのサーバーの記録に残す（ブラウザーが固まっても、どこまで進んだか分かるように。localhost のときだけ）
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
function step(name) {
  if (LOCAL) fetch(`/__step/${name}?t=${Date.now()}`, { cache: 'no-store' }).catch(() => {});
}
const hex = (arr) => Array.from(arr, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

// ---- 1. この端末でできること ----
const hasSerial = 'serial' in navigator;
const hasSink = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
function showEnv() {
  const items = [
    [window.isSecureContext, 'https か localhost で開いている', 'https か localhost で開いていない（GPS・USB が使えない）'],
    [hasSink, '音の出し先を選べる', '音の出し先を選べない（いつもの出し先に出る。スマホは USB をつなぐと IC-705 に出ることが多い）'],
    [hasSerial, 'USB の COM ポート（Web Serial）が使える → 4 で送信の切り替えができる', 'USB の COM ポート（Web Serial）が使えない → 送信は本体の PTT で'],
    ['geolocation' in navigator, '位置情報（GPS）が使える', '位置情報が使えない（緯度・経度を手で入れる）'],
  ];
  $('envList').replaceChildren(...items.map(([ok, y, n]) => {
    const li = document.createElement('li');
    li.className = ok ? 'ok' : 'ng';
    li.textContent = ok ? y : n;
    return li;
  }));
}

// ---- 2. 音の出し先・大きさ・音を出す ----
let devId = load('devId', '');
let current = null;   // 鳴らしている Audio

async function listDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) { log('この端末は音の機器の一覧を読めません'); return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((tr) => tr.stop());
  } catch (e) { log(`マイクの許可がないので、名前が出ないことがあります（${e.name}）`); }
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  const sel = $('devSel');
  sel.replaceChildren(new Option('いつもの出し先', ''));
  for (const d of devs) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    sel.appendChild(new Option(d.label || `（名前なし ${d.deviceId.slice(0, 6)}）`, d.deviceId));
  }
  sel.value = devs.some((d) => d.deviceId === devId) ? devId : '';
  log(`音の出し先 ${devs.length} 個`);
  const usb = devs.find((d) => /usb audio codec/i.test(d.label));
  if (usb && !devId) log('「USB Audio CODEC」が IC-705 です');
}

function stopAudio() {
  if (current) { const a = current; current = null; a.pause(); a.dispatchEvent(new Event('ended')); }
}

// 音を鳴らし、終わる（または止める）まで待つ
async function playSamples(samples) {
  stopAudio();
  const url = URL.createObjectURL(new Blob([APRS.toWav(samples, RATE)], { type: 'audio/wav' }));
  const a = new Audio(url);
  a.volume = Number($('vol').value) / 100;
  if (devId && a.setSinkId) {
    try { await a.setSinkId(devId); } catch (e) { log(`出し先を選べませんでした（${e.name}）。いつもの出し先に出します`); }
  }
  current = a;
  const done = new Promise((r) => a.addEventListener('ended', r, { once: true }));
  try { await a.play(); } catch (e) { log(`音を出せませんでした（${e.message}）`); current = null; URL.revokeObjectURL(url); return; }
  await done;
  if (current === a) current = null;
  URL.revokeObjectURL(url);
}

function toneOf(kind, sec) {
  if (kind === 'flag') return APRS.flagSamples(sec, RATE);
  return APRS.toneSamples(Number(kind), sec, RATE);
}

// ---- 3. APRS の文 ----
function buildPacket() {
  const src = APRS.parseCall($('call').value);
  if (!src) return { err: 'コールサインを入れてください（例 JA1ABC-7。SSID は 0〜15）' };
  const lat = Number($('lat').value), lon = Number($('lon').value);
  if ($('lat').value.trim() === '' || $('lon').value.trim() === '') return { err: '緯度・経度を入れるか、GPS で測ってください' };
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return { err: '緯度は -90〜90、経度は -180〜180 の数で入れてください' };
  const comment = $('comment').value;
  if (!/^[\x20-\x7E]*$/.test(comment)) return { err: 'コメントは半角の英数字・記号だけにしてください' };
  const path = $('path').value ? $('path').value.split(',').map(APRS.parseCall) : [];
  const info = APRS.positionInfo(lat, lon, $('sym').value, comment);
  const frame = APRS.buildFrame(src, path, info);
  const pre = Math.ceil(Number($('txd').value) / 1000 * APRS.AFSK_BAUD / 8);
  const samples = APRS.bitsToAfsk(APRS.frameToBits(frame, pre, 3), RATE);
  return { text: APRS.monitorText(src, path, info), frame, samples };
}

let packet = null;
function updatePacket() {
  const p = buildPacket();
  packet = p.err ? null : p;
  $('pkt').textContent = p.err ? p.err
    : `${p.text}\n\n${p.frame.length} バイト・音の長さ ${(p.samples.length / RATE).toFixed(2)} 秒\n${hex(p.frame)}`;
  $('playBtn').disabled = !packet;
  updateTxButtons();
}

function measureGps() {
  if (!('geolocation' in navigator)) return;
  $('gpsNote').textContent = '測っています…';
  navigator.geolocation.getCurrentPosition((pos) => {
    $('lat').value = pos.coords.latitude.toFixed(5);
    $('lon').value = pos.coords.longitude.toFixed(5);
    $('gpsNote').textContent = `誤差 約 ${Math.round(pos.coords.accuracy)} m`;
    if ($('keepPos').checked) { save('lat', $('lat').value); save('lon', $('lon').value); }
    updatePacket();
  }, (e) => {
    $('gpsNote').textContent = `測れませんでした（${e.message}）`;
  }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}

// ---- 4. USB の CI-V（Web Serial） ----
let port = null, writer = null, reader = null, rxBuf = [], waiters = [];
let txing = false, txGuard = null;

function radioAddr() {
  const v = parseInt($('addr').value, 16);
  return Number.isInteger(v) && v >= 0 && v <= 0xDF ? v : 0xA4;
}

async function connect() {
  if (port) { await disconnect(); return; }
  try {
    // 一覧は Icom の USB の機器（0C26）だけにする。Bluetooth の COM ポートを選ぶと、開くときに長く固まるため
    step('1-chooser');
    port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ICOM_VID }, CP210X] });
    const info = port.getInfo ? port.getInfo() : {};
    // IC-9700 を選んで、アドレスが IC-705 の初期値のままなら IC-9700 の初期値 A2 にする
    if (info.usbVendorId === CP210X.usbVendorId && $('addr').value.toUpperCase() === 'A4') {
      $('addr').value = 'A2';
      log('IC-9700 なので CI-V アドレスを A2 にしました');
    }
    log(`選んだポート: USB ${(info.usbVendorId || 0).toString(16).padStart(4, '0')}:${(info.usbProductId || 0).toString(16).padStart(4, '0')}`);
    step(`2-open-start-${$('baud').value}bps`);
    await port.open({ baudRate: Number($('baud').value), bufferSize: 4096 });
    step('3-open-done');
    // DTR・RTS をオフ（本体の USB SEND・USB キーイングに使われていると、送信やキーになってしまうため）
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); step('4-signals-off'); }
    catch (e) { log(`DTR・RTS をオフにできませんでした（${e.message}）`); step('4-signals-fail'); }
    writer = port.writable.getWriter();
    reader = port.readable.getReader();
    step('5-streams');
    log(`接続しました（${$('baud').value} bps）`);
    setConnUi(true);
    readLoop();
    await readFreq();
    step('7-freq-done');
  } catch (e) {
    log(`接続できませんでした（${e.message}）`);
    port = null; writer = null; reader = null;
    setConnUi(false);
  }
}

async function readLoop() {
  let first = true;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length) {
        if (first) { first = false; step('6-first-bytes'); }
        onBytes(value);
      } else {
        await sleep(20);   // 空のまま返ってきても空回りしない
      }
    }
  } catch (e) { log(`読めなくなりました（${e.message}）`); }
  if (port) await disconnect();
}

async function disconnect() {
  const p = port;
  if (!p) return;
  if (txing) await pttOff();
  port = null;
  try { await reader.cancel(); } catch (e) { /* 無視 */ }
  try { reader.releaseLock(); } catch (e) { /* 無視 */ }
  try { writer.releaseLock(); } catch (e) { /* 無視 */ }
  try { await p.close(); } catch (e) { /* 無視 */ }
  writer = null; reader = null;
  log('切断しました');
  setConnUi(false);
}

function onBytes(bytes) {
  for (const b of bytes) {
    rxBuf.push(b);
    if (b !== 0xFD) continue;
    const s = rxBuf.lastIndexOf(0xFE, rxBuf.length - 2);
    const frame = s >= 1 && rxBuf[s - 1] === 0xFE ? rxBuf.slice(s - 1) : null;
    rxBuf = [];
    if (!frame || frame.length < 6) continue;
    if (frame[2] !== CTRL_ADDR) continue;   // 自分の送ったもののこだまは見ない
    log(`受信 ${hex(frame)}`);
    const body = frame.slice(4, -1);
    waiters = waiters.filter((w) => { if (w.match(body)) { w.resolve(body); return false; } return true; });
  }
}

async function civ(cmd) {
  if (!writer) throw new Error('接続していません');
  const bytes = [0xFE, 0xFE, radioAddr(), CTRL_ADDR, ...cmd, 0xFD];
  log(`送信 ${hex(bytes)}`);
  await writer.write(new Uint8Array(bytes));
}

// 返事を待つ（来なければ null）
function waitReply(match, ms) {
  return new Promise((resolve) => {
    const w = { match, resolve };
    waiters.push(w);
    setTimeout(() => { if (waiters.includes(w)) { waiters = waiters.filter((x) => x !== w); resolve(null); } }, ms);
  });
}

async function readFreq() {
  try {
    const wait = waitReply((b) => b[0] === 0x03 && b.length >= 6, 1000);
    await civ([0x03]);
    const b = await wait;
    if (!b) { $('freq').textContent = '返事がありません'; log('返事がありません（速さ・CI-V アドレス・つないだ COM ポートを確かめてください）'); return; }
    let hz = 0;
    for (let i = 5; i >= 1; i--) hz = hz * 100 + (b[i] >> 4) * 10 + (b[i] & 0x0F);
    $('freq').textContent = `${(hz / 1e6).toFixed(6).replace(/(\d{3})(\d{3})$/, '$1.$2')} MHz`;
  } catch (e) { log(`周波数を読めませんでした（${e.message}）`); }
}

async function pttOff() {
  try {
    const wait = waitReply((b) => b[0] === 0xFB || b[0] === 0xFA, 500);
    await civ([0x1C, 0x00, 0x00]);
    await wait;
  } catch (e) { log(`受信に戻せませんでした（${e.message}）。本体を確かめてください`); }
}

async function transmit(samples, what) {
  if (txing || !writer) return;
  txing = true;
  document.body.classList.add('txing');
  updateTxButtons();
  const ms = samples.length / RATE * 1000;
  txGuard = setTimeout(() => { log('時間になったので音を止めます'); stopAudio(); }, ms + 2000);
  log(`${what}を送信します`);
  try {
    const wait = waitReply((b) => b[0] === 0xFB || b[0] === 0xFA, 500);
    await civ([0x1C, 0x00, 0x01]);
    const r = await wait;
    if (r && r[0] === 0xFA) throw new Error('本体が送信を受け付けませんでした');
    await sleep(80);
    await playSamples(samples);
    await sleep(60);
  } catch (e) {
    log(`送信の途中で止めました（${e.message}）`);
  } finally {
    clearTimeout(txGuard);
    stopAudio();
    await pttOff();
    txing = false;
    document.body.classList.remove('txing');
    log('受信に戻しました');
    updateTxButtons();
  }
}

function setConnUi(on) {
  $('connBtn').textContent = on ? '切断' : '接続';
  $('freqBtn').disabled = !on;
  $('baud').disabled = on;
  $('addr').disabled = on;
  if (!on) $('freq').textContent = '--- MHz';
  updateTxButtons();
}

function updateTxButtons() {
  const can = !!writer && $('txOk').checked && !txing;
  $('txFlagBtn').disabled = !can;
  $('txPktBtn').disabled = !can || !packet;
  $('txStopBtn').disabled = !txing;
}

// ---- はじめに ----
function init() {
  showEnv();

  // 2. 出し先・大きさ・試しの音
  if (!hasSink) { $('devBtn').disabled = true; $('devSel').disabled = true; }
  $('devBtn').addEventListener('click', listDevices);
  $('devSel').addEventListener('change', () => { devId = $('devSel').value; save('devId', devId); });
  $('vol').value = load('vol', '50');
  $('volVal').textContent = `${$('vol').value}%`;
  $('vol').addEventListener('input', () => {
    $('volVal').textContent = `${$('vol').value}%`;
    save('vol', $('vol').value);
    if (current) current.volume = Number($('vol').value) / 100;
  });
  for (const b of document.querySelectorAll('button.tone')) {
    b.addEventListener('click', () => playSamples(toneOf(b.dataset.kind, Number($('toneSec').value))));
  }
  $('stopBtn').addEventListener('click', stopAudio);

  // 3. APRS の文（位置は覚えない）
  for (const k of ['call', 'path', 'sym', 'comment', 'txd']) {
    $(k).value = load(k, $(k).value);
    $(k).addEventListener(k === 'call' || k === 'comment' ? 'input' : 'change', () => { save(k, $(k).value); updatePacket(); });
  }
  // 位置は「この位置を覚える」にチェックしたときだけ、この端末に覚える（コードには書かない）
  const savePos = () => {
    if ($('keepPos').checked) { save('lat', $('lat').value); save('lon', $('lon').value); save('keepPos', '1'); }
  };
  if (load('keepPos', '') === '1') {
    $('keepPos').checked = true;
    $('lat').value = load('lat', '');
    $('lon').value = load('lon', '');
  }
  $('keepPos').addEventListener('change', () => {
    if ($('keepPos').checked) savePos();
    else { try { for (const k of ['lat', 'lon', 'keepPos']) localStorage.removeItem(LS + k); } catch (e) { /* 無視 */ } }
  });
  for (const k of ['lat', 'lon']) $(k).addEventListener('input', () => { savePos(); updatePacket(); });
  $('gpsBtn').disabled = !('geolocation' in navigator);
  $('gpsBtn').addEventListener('click', measureGps);
  $('playBtn').addEventListener('click', () => { if (packet) playSamples(packet.samples); });
  updatePacket();

  // 4. 送信
  $('serialNote').textContent = hasSerial
    ? 'パソコンの Chrome・Edge で、一覧の「IC-705 Serial Port A (CI-V)」を選びます（B は GPS などの出力用）。一覧には IC-705 と IC-9700（Silicon Labs CP210x）の USB のポートだけが出ます。IC-9700 は番号の小さいほうが CI-V です。'
    : 'この端末は Web Serial が使えないので、ここからは送信できません。本体の PTT を押しながら「試しの音」を出して確かめてください。';
  for (const b of BAUDS) $('baud').appendChild(new Option(`${b} bps`, String(b)));
  $('baud').value = load('baud', '115200');
  $('baud').addEventListener('change', () => save('baud', $('baud').value));
  $('addr').value = load('addr', 'A4');
  $('addr').addEventListener('change', () => { $('addr').value = radioAddr().toString(16).toUpperCase(); save('addr', $('addr').value); });
  $('connBtn').disabled = !hasSerial;
  $('connBtn').addEventListener('click', connect);
  $('freqBtn').addEventListener('click', readFreq);
  $('txOk').addEventListener('change', updateTxButtons);
  $('txFlagBtn').addEventListener('click', () => transmit(APRS.flagSamples(3, RATE), 'フラグの音'));
  $('txPktBtn').addEventListener('click', () => { if (packet) transmit(packet.samples, `「${packet.text}」`); });
  $('txStopBtn').addEventListener('click', () => { log('止めます'); stopAudio(); });
  if (hasSerial) navigator.serial.addEventListener('disconnect', (e) => { if (e.target === port) disconnect(); });

  // ページを閉じるときに送信中なら受信に戻す
  window.addEventListener('pagehide', () => {
    if (txing && writer) writer.write(new Uint8Array([0xFE, 0xFE, radioAddr(), CTRL_ADDR, 0x1C, 0x00, 0x00, 0xFD])).catch(() => {});
  });
  updateTxButtons();
}

init();

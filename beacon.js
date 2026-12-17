// IC-705 APRS: 山頂などで位置と APRS のメッセージを送り、返事を受ける（2026-12-17 に「ビーコン」（決まった間隔で送る）をやめた）
'use strict';

const $ = (id) => document.getElementById(id);
const LS = 'ic705beacon.';
const RATE = 48000;
const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
const { sleep } = Radio;
// デバッグ表示（beacon.html?debug）: デモ・ログ・WAV 保存・実験の機能を出す。ふだんは隠し、実験の機能は動かさない（2026-12-17）
const DEBUG = new URLSearchParams(location.search).has('debug');
if (DEBUG) document.body.classList.add('debug');

function load(k, d) { try { const v = localStorage.getItem(LS + k); return v == null ? d : v; } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem(LS + k, v); } catch (e) { /* 覚えられなくても動く */ } }
function forget(k) { try { localStorage.removeItem(LS + k); } catch (e) { /* 無視 */ } }

const two = (n) => String(n).padStart(2, '0');
const clock = (d = new Date()) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
function log(msg) {
  const el = $('log');
  if ($('lastLog')) $('lastLog').textContent = `${clock()} ${msg}`;   // 最新の 1 行は、ふだんのページにも出す
  el.textContent += `${clock()} ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}
function sentLog(msg) {
  const el = $('sent');
  el.textContent += `${clock()} ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}

const radio = new Radio.CivLink({ log, onClose: () => { log('切断しました'); if (summitRun) summitStop = true; setConnUi(false); } });
const audio = new Radio.AudioOut({ log });
const dvPort = new Radio.DataPort({ log, onClose: () => { log('DV データの COM を切断しました'); setDvUi(); } });

// ---- 1. 接続 ----
function radioAddr() {
  const v = parseInt($('addr').value, 16);
  return Number.isInteger(v) && v >= 0 && v <= 0xDF ? v : 0xA4;
}

const isAndroid = /Android/i.test(navigator.userAgent);
const hasSerial = 'serial' in navigator;
const hasUsb = Radio.UsbSerial.available();
// WebUSB を使うか（自動: Android か、Web Serial が無いとき）
function useUsb() {
  const v = $('via').value;
  if (v === 'usb') return true;
  if (v === 'serial') return false;
  return hasUsb && (isAndroid || !hasSerial);
}
function connNote() {
  const demo = DEBUG ? '「デモ」は偽の無線機で、電波は出ません。' : '';
  if (!hasSerial && !hasUsb) return `この端末は USB の機器が使えません（Chrome・Edge で開いてください）。${DEBUG ? '「デモ」で動きだけ試せます。' : ''}`;
  if (useUsb()) return `IC-705 を選びます（Android は初めの 1 回だけ許可を聞かれます）。FT8TW など IC-705 を使うアプリは先に閉じてください。${demo}`;
  return `一覧から IC-705 の「Serial Port A (CI-V)」（IC-9700 は番号の小さいほう）を選びます。${demo}`;
}

async function connect() {
  if (radio.connected) { if (dvPort.demo || dvPort.isUsb) await dvPort.close(); await radio.close(); return; }
  try {
    const baud = Number($('baud').value);
    if (useUsb()) {
      await radio.openUsb(baud);
      log('USB（WebUSB）で CI-V に接続しました');
      // DV データ（USB(B)）も同じ機器なので、続けてつなぐ（選ぶ画面は出ない）
      if (!dvPort.connected) {
        try { await dvPort.openUsb(baud); log('USB（WebUSB）で DV データにも接続しました'); }
        catch (e) { log(`DV データには接続できませんでした（${e.message}）。APRS は送信できます`); }
        setDvUi();
      }
    } else {
      await radio.openSerial(baud);
    }
    if (radio.isIc9700 && $('addr').value.toUpperCase() === 'A4') { $('addr').value = 'A2'; log('IC-9700 なので CI-V アドレスを A2 にしました'); }
    radio.addr = radioAddr();
    log(`接続しました（${$('baud').value} bps・アドレス ${$('addr').value.toUpperCase()}）`);
    setConnUi(true);
    await refreshFreq();
  } catch (e) {
    log(`接続できませんでした（${e.message}）`);
    await radio.close();
    setConnUi(false);
  }
}

async function connectDemo() {
  if (radio.connected) return;
  radio.openDemo();
  radio.addr = 0xA4;
  if (!dvPort.connected) { dvPort.openDemo(); setDvUi(); }
  setConnUi(true);
  await refreshFreq();
}

let lastHz = null;
async function refreshFreq() {
  const hz = await radio.readFreq();
  lastHz = hz;
  if (hz == null) { $('freq').textContent = '返事なし'; $('freqNote').textContent = '速さ・CI-V アドレス・COM ポートを確かめてください'; return; }
  $('freq').textContent = `${(hz / 1e6).toFixed(6).replace(/(\d{3})(\d{3})$/, '$1.$2')} MHz`;
  $('freqNote').textContent = hz === 144_660_000 ? 'APRS の周波数です' : '注意: APRS の 144.660 MHz ではありません';
}

function setDvUi() {
  $('dvBtn').textContent = dvPort.connected ? '切断' : (useUsb() ? 'USB で接続' : 'COM に接続');
  $('dvNote').textContent = dvPort.demo ? 'デモ（電波は出ません）' : dvPort.isUsb ? 'USB で接続中' : dvPort.connected ? '接続中'
    : useUsb() ? '「接続」で自動で接続します（接続されなければ押してください）' : 'IC-705 の「Serial Port B」（今は COM17）を選びます';
}

function setConnUi(on) {
  $('connBtn').textContent = on ? '切断' : '接続';
  $('demoBtn').disabled = on;
  $('baud').disabled = on;
  $('via').disabled = on;
  $('addr').disabled = on;
  if (!on) { $('freq').textContent = '--- MHz'; $('freqNote').textContent = ''; lastHz = null; }
  updateButtons();
}

// ---- 3. 位置と文 ----
// 位置を 1 回読む。{ lat, lon, note } か、読めなければ { err }
async function readPosition() {
  const src = $('src').value;
  if (src === 'radio') {
    if (!radio.connected) return { err: '無線機に接続していません' };
    const g = await radio.readGps();
    if (g == null) return { err: '無線機から GPS の返事がありません' };
    if (g === 'none') return { err: 'この無線機は GPS の命令に対応していません（IC-9700 など）。位置を「この端末の GPS」か「緯度・経度のまま」に' };
    if (g === 'nofix') return { err: '無線機の GPS がまだ位置を測れていません（空の見える所で待つ）' };
    return { lat: g.lat, lon: g.lon, note: `無線機の GPS（UTC ${g.utc}）` };
  }
  if (src === 'device') {
    if (!('geolocation' in navigator)) return { err: 'この端末は位置情報が使えません' };
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, note: `この端末の GPS（誤差 約 ${Math.round(pos.coords.accuracy)} m）` }),
        (e) => resolve({ err: `この端末の GPS で測れませんでした（${e.message}）` }),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
    });
  }
  const lat = Number($('lat').value), lon = Number($('lon').value);
  if ($('lat').value.trim() === '' || $('lon').value.trim() === '' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
    return { err: '緯度・経度を入れてください（緯度 -90〜90、経度 -180〜180）' };
  }
  return { lat, lon, note: '入れた緯度・経度' };
}

function showPosition(p) {
  $('lat').value = p.lat.toFixed(5);
  $('lon').value = p.lon.toFixed(5);
  savePos();
}

// 文と音を作る。{ text, frame, samples } か { err }
// msgInfo を渡すと、位置の代わりにその文（メッセージなど）を送る
function buildPacket(lat, lon, msgInfo) {
  const src = APRS.parseCall($('call').value);
  if (!src) return { err: 'コールサインを入れてください（例 JA1ABC-7。SSID は 0〜15）' };
  const comment = $('comment').value;
  if (!/^[\x20-\x7E]*$/.test(comment)) return { err: 'コメントは半角の英数字・記号だけにしてください' };
  if (!msgInfo && !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { err: '位置がありません' };
  const path = $('path').value ? $('path').value.split(',').map(APRS.parseCall) : [];
  const info = msgInfo || APRS.positionInfo(lat, lon, $('sym').value, comment);
  const frame = APRS.buildFrame(src, path, info);
  const pre = Math.ceil(Number($('txd').value) / 1000 * APRS.AFSK_BAUD / 8);
  const line = APRS.dprsLine(src, info);
  return { text: APRS.monitorText(src, path, info), frame, samples: APRS.bitsToAfsk(APRS.frameToBits(frame, pre, 3), RATE), line };
}

const isDprs = () => $('kind').value === 'dprs';

// 画面の欄から文の見本を出す（位置は欄の緯度・経度）
function preview() {
  const lat = Number($('lat').value), lon = Number($('lon').value);
  const haveLatLon = $('lat').value.trim() !== '' && $('lon').value.trim() !== '';
  const p = haveLatLon ? buildPacket(lat, lon) : { err: '位置がまだありません（「今の位置を読む」か、緯度・経度を入れる）' };
  if (p.err) { $('pkt').textContent = p.err; return; }
  $('pkt').textContent = isDprs()
    ? `${p.line.trim()}\n（D-PRS の文。${p.line.length} 文字。経路の欄は使いません）`
    : `${p.text}\n（音の長さ ${(p.samples.length / RATE).toFixed(2)} 秒）`;
}

function savePos() {
  if (!$('keepPos').checked) return;
  save('lat', $('lat').value); save('lon', $('lon').value); save('keepPos', '1');
}

// ---- 4. 送り方: 周波数とモードを合わせて、あとで戻す ----
// [コールサイン, 場所, 出てくる周波数 MHz, 送る側のずれ（- は 5 MHz 下で送る、+ は上）, ゲートウェイ（G）あり]
// アイコムの D-STAR のページ（2026 年 11 月更新）より。IC-705 は 1200 MHz が出ないので 430 MHz だけ
const REPEATERS = [
  ['JP3YIC', '和歌山 田辺', 439.49, '-', true, 33.728, 135.378],
  ['JP3YIH', '和歌山 串本', 439.27, '-', true, 33.473, 135.781],
  ['JP2YDV', '三重 熊野', 439.47, '-', true, 33.889, 136.100],
  ['JP3YHJ', '大阪 東大阪（生駒山）', 439.01, '-', false, 34.678, 135.678],
  ['JP3YHH', '大阪 平野区（アイコム本社）', 439.39, '-', true, 34.617, 135.547],
  ['JR3VG', '大阪 天王寺区', 434.40, '+', true, 34.654, 135.519],
  ['JP3YID', '大阪 浪速区（日本橋）', 439.49, '-', true, 34.659, 135.506],
  ['JP3YIN', '大阪 中央区大手前', 434.44, '+', true, 34.686, 135.522],
  ['JR3VH', '大阪 中央区谷町', 439.23, '-', true, 34.678, 135.517],
  ['JP3YHT', '大阪 堺市南区', 439.31, '-', true, 34.488, 135.497],
  ['JP3YDH', '大阪 池田市', 439.09, '-', true, 34.822, 135.428],
  ['JP3YEN', '大阪 泉大津市', 434.20, '+', true, 34.504, 135.410],
  ['JP3YHX', '大阪 寝屋川市', 439.43, '-', true, 34.766, 135.628],
  ['JP3YIB', '大阪 阪南市', 439.07, '-', true, 34.360, 135.240],
];
const APRS_HZ = 144_660_000;
const FM = 0x05, DV = 0x17;
const rptCall = (call, module) => (call + '       ').slice(0, 7) + module;   // 7 文字目までコールサイン、8 文字目がモジュール

// 近いレピーター。位置（lat, lon）から距離の近い順に [{ i, rep, km }]。G（ゲートウェイ）の無い局は後ろ
// 局の位置は市区町村（生駒山などは山）のおおよその位置で、数 km ずれることがある（2026-12-16）
function distKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
function nearRepeaters(lat, lon) {
  return REPEATERS.map((rep, i) => ({ i, rep, km: distKm(lat, lon, rep[5], rep[6]) }))
    .sort((a, b) => (b.rep[4] - a.rep[4]) || (a.km - b.km));
}
const FAR_KM = 60;   // これより遠ければ「近くに一覧の局がない」
// 位置から近い局を選んで 4 の一覧を合わせる。選んだ局か null
function pickNearRepeater(lat, lon) {
  const list = nearRepeaters(lat, lon);
  const top = list.slice(0, 3).map((x) => `${x.rep[0]} ${x.rep[1]} ${x.km.toFixed(0)} km`).join('、');
  $('repNear').textContent = `近い順: ${top}`;
  const best = list[0];
  if (!best || best.km > FAR_KM) {
    $('repNear').textContent += `（${FAR_KM} km 以内に一覧の局がありません）`;
    return null;
  }
  $('rep').value = String(best.i);
  save('rep', $('rep').value);
  return best;
}

function chosenRepeater() {
  const i = $('rep').value;
  return i === '' ? null : REPEATERS[Number(i)];
}

// 送る前の周波数などを覚えて、送る用に合わせる。戻す情報（合わせなかったときは null）か、{ err }
async function tuneFor(dprs) {
  if (!$('autoTune').checked) return null;
  const rep = dprs ? chosenRepeater() : null;
  if (dprs && !rep) {
    // 本体で選んだ局のまま。DV になっているかだけ見る
    const m = await radio.readMode();
    if (m && m[0] !== DV) return { err: '無線機が DV モードではありません（DR モードでレピーターを選ぶか、レピーターを一覧から選ぶ）' };
    return null;
  }
  const saved = { hz: await radio.readFreq(), mode: await radio.readMode(), dup: await radio.readDuplex() };
  if (dprs) { saved.off = await radio.readOffset(); saved.calls = await radio.readDvCalls(); }
  if (saved.hz == null || !saved.mode) return { err: '今の周波数・モードが読めないので、切り替えずにやめました' };
  const fail = (what) => ({ err: `${what}を変えられませんでした（無線機を VFO にしてください）`, restore: saved });
  if (!dprs) {
    if (saved.dup !== 0x10 && !await retry(() => radio.setDuplex(0x10))) return fail('シフト');
    if (!await retry(() => radio.setFreq(APRS_HZ))) return fail('周波数');
    if (!await retry(() => radio.setMode(FM, 0x01, 0x01))) return fail('モード（FM-D）');
    log('144.660 MHz・FM-D に切り替えました');
  } else {
    const [call, , mhz, shift, gw] = rep;
    if (!await retry(() => radio.setFreq(Math.round(mhz * 1e6)))) return fail('周波数');
    if (!await retry(() => radio.setModeOnly(DV))) return fail('モード（DV）');
    if (!await retry(() => radio.setDuplex(shift === '-' ? 0x11 : 0x12))) return fail('シフト');
    if (saved.off !== 5_000_000 && !await retry(() => radio.setOffset(5_000_000))) return fail('送信のずれ（5 MHz）');
    if (!await retry(() => radio.setDvCalls('CQCQCQ', rptCall(call, 'A'), gw ? rptCall(call, 'G') : ''))) return fail('D-STAR のコールサイン');
    log(`${call}（${mhz.toFixed(2)} MHz・DV・${shift}5 MHz）に切り替えました`);
  }
  await sleep(300);
  return saved;
}

// 設定の命令を、受け付けるまで 3 回まで送る（送信を終えた直後の IC-705 は返事が遅れることがある。2026-12-15）
async function retry(fn) {
  for (let i = 0; i < 3; i++) {
    if (await fn()) return true;
    await sleep(400);
  }
  return false;
}

// 覚えておいた周波数・モードに戻す。シフトを先に戻し、最後に読み直して確かめる
async function restoreTune(saved) {
  if (!saved) return;
  await sleep(1000);   // 送信が終わり切ってから（送信中に周波数を変えると、送信の側に入ってしまうため）
  const sameMode = (m) => m && m[0] === saved.mode[0] && m[1] === saved.mode[1];
  let bad = [];
  for (let round = 0; round < 2; round++) {
    bad = [];
    if (saved.dup != null && !await retry(() => radio.setDuplex(saved.dup))) bad.push('シフト');
    if (!await retry(() => radio.setMode(...saved.mode.slice(0, 3)))) bad.push('モード');
    if (!await retry(() => radio.setFreq(saved.hz))) bad.push('周波数');
    if (saved.off != null && saved.off !== 5_000_000 && !await retry(() => radio.setOffset(saved.off))) bad.push('送信のずれ');
    if (saved.calls && !await retry(() => radio.setDvCalls(saved.calls.slice(0, 8), saved.calls.slice(8, 16), saved.calls.slice(16, 24)))) bad.push('D-STAR のコールサイン');
    // 読み直して確かめる
    await sleep(200);
    const hz = await radio.readFreq(), m = await radio.readMode(), dup = await radio.readDuplex();
    if (hz !== saved.hz && !bad.includes('周波数')) bad.push('周波数');
    if (!sameMode(m) && !bad.includes('モード')) bad.push('モード');
    if (saved.dup != null && dup !== saved.dup && !bad.includes('シフト')) bad.push('シフト');
    if (!bad.length) break;
    if (round === 0) { log(`戻り切らなかったので、もう一度戻します（${bad.join('・')}）`); await sleep(800); }
  }
  if (bad.length) log(`元に戻せなかったもの: ${bad.join('・')}（無線機で確かめてください）`);
  else log('元の周波数・モードに戻しました');
  await refreshFreq();
}

// ---- 5. 送る ----
let busy = false, txing = false, msgRun = false;

// 1 回送る。送れたら true
// force: true = D-PRS、false = APRS、それ以外（ボタンの押し下げなど）= 4 の「種類」のとおり
async function sendOnce(force, msgInfo) {
  if (busy) return false;
  busy = true;
  updateButtons();
  let saved = null;
  try {
    const dprs = typeof force === 'boolean' ? force : isDprs();
    if (dprs && !dvPort.connected) { log('送信しませんでした: D-PRS には「DV データ」の COM（COM17）に接続してください'); return false; }
    // APRS のメッセージ（スポット・/time・ack）は位置が要らないので読まない（2026-12-17。D-PRS は近いレピーターを選ぶのに使う）
    const needPos = !msgInfo || dprs;
    const pos = needPos ? await readPosition() : { note: 'メッセージ' };
    if (pos.err) { log(`送信しませんでした: ${pos.err}`); return false; }
    if (needPos) showPosition(pos);
    if (dprs && $('autoRep').checked && $('autoTune').checked) {
      const near = pickNearRepeater(pos.lat, pos.lon);
      if (!near) { log(`送信しませんでした: ${FAR_KM} km 以内に一覧のレピーターがありません（本体の DR モードで選び、「本体の今の設定のまま」で送ってください）`); return false; }
      log(`近いレピーター: ${near.rep[0]} ${near.rep[1]}（約 ${near.km.toFixed(0)} km）`);
    }
    const p = buildPacket(pos.lat, pos.lon, msgInfo);
    if (p.err) { log(`送信しませんでした: ${p.err}`); return false; }
    if (!msgInfo) preview();

    const t = await tuneFor(dprs);
    if (t && t.err) { saved = t.restore || null; log(`送信しませんでした: ${t.err}`); return false; }
    saved = t;

    // だれかが送信中なら空くまで待つ（最大 15 秒）
    if ($('waitClear').checked) {
      let waited = 0;
      for (;;) {
        const sq = await radio.squelchOpen();
        if (sq !== true) { if (sq == null && waited === 0) log('スケルチの状態が読めないので、待たずに送ります'); break; }
        if (waited >= 15000) { log('15 秒待っても空かないので、今回は送信しませんでした'); return false; }
        if (waited === 0) log('だれかが送信中なので待ちます');
        await sleep(1000); waited += 1000;
      }
    }

    if (!$('txOk').checked) { log('送信許可が外れたので送信しませんでした'); return false; }
    return dprs ? await transmitDprs(p, pos.note) : await transmit(p, pos.note);
  } finally {
    try { await restoreTune(saved); } catch (e) { log(`元に戻す途中で止まりました（${e.message}）`); }
    busy = false;
    updateButtons();
  }
}

function txStart() { txing = true; document.body.classList.add('txing'); showState(); }
async function txEnd() {
  if (!await radio.ptt(false) && !await radio.ptt(false)) { log('受信に戻す返事がありません。もう一度送ります'); radio.pttOffNow(); }
  txing = false;
  document.body.classList.remove('txing');
}

async function transmit(p, note) {
  txStart();
  const ms = p.samples.length / RATE * 1000;
  const guard = setTimeout(() => { log('時間になったので音を止めます'); audio.stop(); }, ms + 2000);
  let ok = false;
  try {
    if (!await radio.ptt(true) && !await radio.ptt(true)) throw new Error('本体が送信を受け付けませんでした');
    await sleep(80);
    if (!await audio.play(p.samples, RATE)) throw new Error('音を出せませんでした');
    await sleep(60);
    ok = true;
  } catch (e) {
    log(`送信の途中で止めました（${e.message}）`);
  } finally {
    clearTimeout(guard);
    audio.stop();
    await txEnd();
  }
  if (ok) sentLog(`APRS ${p.text}　[${note}]`);
  return ok;
}

// D-PRS: 送信して、頭（ヘッダー）が出たあとに文を DV データへ流し、載り切るまで待って受信へ
async function transmitDprs(p, note) {
  txStart();
  let ok = false;
  try {
    if (!await radio.ptt(true) && !await radio.ptt(true)) throw new Error('本体が送信を受け付けませんでした');
    await sleep(500);
    await dvPort.write(p.line);
    // 遅いデータはとても遅い。文が全部載るように、余裕を見て待つ（60 文字で約 4 秒。2026-12-15 に延ばした）
    await sleep(1200 + p.line.length * 50);
    ok = true;
  } catch (e) {
    log(`送信の途中で止めました（${e.message}）`);
  } finally {
    await txEnd();
  }
  if (ok && DEBUG && $('repAck').checked) await readRepeaterReply();
  const rep = chosenRepeater();
  if (ok) sentLog(`D-PRS ${p.line.trim()}　[${rep && $('autoTune').checked ? rep[0] : '本体で選んだ局'}・${note}]`);
  return ok;
}

// 実験（2026-12-16）: D-PRS を送ったあと、レピーターの返事（IC-705 の画面の「UR?」など）を CI-V で読めるか調べる。
// IC-705 CI-V リファレンス: 20 00 02 = 受けた DV のコールサイン（38 バイト）、20 01 02 = 受けたメッセージ、20 02 02 = 受信の状態（1 バイト）。
// 最初の版は 20 00 などと読んで返事がなかった（2026-12-16 実機）。3 秒の間に本体から来た知らせも出す。
const civHex = (arr) => Array.from(arr, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const civText = (arr) => Array.from(arr, (b) => (b >= 0x20 && b < 0x7F ? String.fromCharCode(b) : '.')).join('');
// 旗 2 の下 3 ビット（リファレンスの英語に近い言い方）。2026-12-16 実機: CQ を JP3YIN に送ると 010（No reply）が返り、そのまま APRS2SOTA まで届いた → 010 は失敗ではない
const DV_FLAG2 = ['NULL', 'Repeater disabled', 'No reply（CQ へのふつうの返事）', 'Acknowledge', 'Re-transmit の求め', '（使わない）', 'Auto acknowledge', 'Repeater control'];
function dvCallsText(b) {
  if (b.length < 38) return null;
  if (b.slice(2).every((x) => x === 0xFF)) return '電源を入れてから何も受けていない';
  const t = (from, n) => civText(b.slice(from, from + n)).trim() || '-';
  return `送り主 ${t(2, 8)}/${t(10, 4)}・あて先 ${t(14, 8)}・RPT1 ${t(22, 8)}・RPT2 ${t(30, 8)}・`
    + `${b[0] & 0x08 ? 'レピーター経由' : '直接'}・${DV_FLAG2[b[1] & 7]}`;
}
function dvStatusText(v) {
  const on = [[6, '声を受信中'], [5, '最後の送信は自分'], [4, '信号あり'], [3, 'BK'], [2, 'EMR'], [1, 'DV 以外の信号'], [0, 'パケットの抜け']]
    .filter(([bit]) => v & (1 << bit)).map(([, s]) => s);
  return on.length ? on.join('・') : '特になし';
}
async function readRepeaterReply() {
  const seen = [];
  // 自分の送った命令のこだま（あて先 = 本体）と、自分への返事（あて先 = E0）以外 = 本体からの知らせ（00 あてなど）
  radio.tap = (f) => { if (f[2] !== radio.addr && f[2] !== 0xE0) seen.push(f); };
  try {
    await sleep(1500);   // 返事が届くまで
    const calls = await radio.read([0x20, 0x00, 0x02], 900);
    log(`レピーターの返事（実験）コールサイン: ${calls ? `${dvCallsText(calls) || ''}　[${civHex(calls)}]` : '返事なし'}`);
    const msg = await radio.read([0x20, 0x01, 0x02], 900);
    log(`レピーターの返事（実験）メッセージ: ${msg && msg.length === 1 && msg[0] === 0xFF ? '受けたメッセージなし' : msg ? `「${civText(msg.slice(0, 20))}」${civText(msg.slice(20, 28)).trim()}　[${civHex(msg)}]` : '返事なし'}`);
    const st = await radio.read([0x20, 0x02, 0x02], 900);
    log(`レピーターの返事（実験）状態: ${st && st.length ? `${dvStatusText(st[0])}　[${civHex(st)}]` : '返事なし'}`);
    await sleep(300);
  } finally { radio.tap = null; }
  if (seen.length) for (const f of seen.slice(0, 8)) log(`本体からの知らせ（実験）: ${civHex(f)}「${civText(f.slice(4, -1))}」`);
  else log('本体からの知らせ（実験）: なし');
}

function showState() {
  $('state').textContent = txing ? '送信中' : busy ? '準備中…' : '　';
}

// ---- 登頂記録（APRS と D-PRS を続けて、決まった回数だけ） ----
let summitRun = false, summitStop = false;
let summitLock = null;
// 送っている間は画面を消さない（スマホは画面が消えると止まるため）
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock) summitLock = await navigator.wakeLock.request('screen');
    else if (!on && summitLock) { await summitLock.release(); summitLock = null; }
  } catch (e) { /* 無くても動く */ }
}
async function summitRecord() {
  if (summitRun) { summitStop = true; log('登頂記録をやめます（送信中なら、それが終わってから）'); return; }
  if (busy || !radio.connected || !$('txOk').checked) return;
  const doAprs = $('sumAprs').checked, doDprs = $('sumDprs').checked;
  if (!doAprs && !doDprs) { $('sumState').textContent = 'APRS か D-PRS にチェックしてください'; return; }
  const rounds = Number($('sumCount').value);
  const doSpot = $('spotOn').checked;
  if (doSpot) { const t = spotText(); if (t.err) { $('sumState').textContent = t.err; return; } }
  summitRun = true; summitStop = false;
  updateButtons();
  await keepAwake(true);
  const results = [];
  log(`登頂記録を始めます（${[doAprs && 'APRS', doDprs && 'D-PRS'].filter(Boolean).join('・')}、${rounds} 回）`);
  try {
    for (let r = 1; r <= rounds && !summitStop && radio.connected; r++) {
      if (r > 1) {
        for (let s = 60; s > 0 && !summitStop; s--) { $('sumState').textContent = `次まで ${s} 秒（${r} / ${rounds} 回目）`; await sleep(1000); }
        if (summitStop) break;
      }
      if (doAprs && !summitStop) {
        $('sumState').textContent = `APRS を送信中（${r} / ${rounds} 回目）`;
        results.push(await sendOnce(false));
      }
      if (doDprs && !summitStop && radio.connected) {
        if (!dvPort.connected) { log('D-PRS は送信しませんでした: DV データに接続していません'); results.push(false); }
        else { $('sumState').textContent = `D-PRS を送信中（${r} / ${rounds} 回目）`; results.push(await sendOnce(true)); }
      }
      // SOTAwatch のスポットは 1 回目のあとに 1 度だけ（何度も出ないように）
      if (r === 1 && doSpot && !summitStop && radio.connected) await sendSpot(doAprs, doDprs);
    }
  } finally {
    summitRun = false;
    await keepAwake(false);
    updateButtons();
  }
  const ok = results.filter(Boolean).length;
  $('sumState').textContent = summitStop ? `中止しました（送信 ${ok} 回）` : `終了しました（送信 ${ok} / ${results.length} 回）`;
  log(`登頂記録: 送信 ${ok} / ${results.length} 回`);
  showAprsLink(ok > 0);
}

// ---- メッセージを送る（To・Message）と、やりとり（2026-12-17） ----
// スポット（APRS2SOTA）・/time・自分あての試しも、ここから送る。返事は 6 の受信で受け、やりとりに出す
function spotText() {
  return APRS.sotaSpotText($('spotRef').value, $('spotFreq').value, $('spotMode').value, $('spotCmt').value);
}
function nextMsgNo() {
  const n = (Number(load('msgNo', '0')) % 99) + 1;
  save('msgNo', String(n));
  return String(n);
}
function showSpot() {
  const t = spotText();
  $('spotPrev').textContent = t.err ? t.err : t.text;
}
// 無線機の今の周波数・モード → スポットの欄（送る前の、運用しているバンドの値）。読めたら true
// モードの番号は CI-V の 26 00（00 LSB・01 USB・02 AM・03 CW・04 RTTY・05 FM・06 WFM・07 CW-R・08 RTTY-R・17 DV）。データモードは DATA
function spotMode(m) {
  if (!m || m[0] == null) return null;
  if (m[0] === 0x03 || m[0] === 0x07) return 'CW';
  if (m[0] === 0x17) return 'DV';
  if (m[0] === 0x04 || m[0] === 0x08 || m[1]) return 'DATA';
  if (m[0] === 0x00 || m[0] === 0x01) return 'SSB';
  if (m[0] === 0x02) return 'AM';
  if (m[0] === 0x05 || m[0] === 0x06) return 'FM';
  return 'OTHER';
}
function mhzText(hz) {
  let t = (hz / 1e6).toFixed(4);
  if (t.endsWith('0')) t = t.slice(0, -1);   // 433.5000 → 433.500、7.0325 はそのまま
  return t;
}
async function spotFromRig() {
  if (!radio.connected) { log('無線機に接続していないので、周波数・モードは読めません'); return false; }
  const hz = await radio.readFreq(), m = spotMode(await radio.readMode());
  if (hz == null || !m) { log('無線機の周波数・モードが読めませんでした（スポットの欄はそのまま）'); return false; }
  $('spotFreq').value = mhzText(hz); $('spotMode').value = m;
  for (const k of ['spotFreq', 'spotMode']) save(k, $(k).value);
  showSpot();
  log(`スポットの周波数・モードを無線機から読みました: ${$('spotFreq').value} MHz ${m}`);
  return true;
}

// やりとり: { t, dir: 'to'|'from', call, text, no, via, acked, rej, replied }
const talk = [];
const myCall = () => { const c = APRS.parseCall($('call').value); return c ? APRS.callText(c) : ''; };
function talkAdd(e) {
  e.t = clock();
  talk.unshift(e);
  if (talk.length > 200) talk.pop();
  showTalk();
  return e;
}
function showTalk() {
  const box = $('talk');
  if (!talk.length) return;
  box.replaceChildren(...talk.map((e) => {
    const row = document.createElement('div');
    row.className = `msg ${e.dir}`;
    const cell = (cls, text) => { const c = document.createElement('span'); c.className = cls; c.textContent = text; return c; };
    const body = cell('body', e.text);
    const marks = [];
    if (e.dir === 'to') {
      if (e.acked) marks.push(['✓届いた', '']);
      else if (e.rej) marks.push(['×断られた', 'ng']);
      if (e.via) marks.push([e.via, 'via']);
    } else {
      if (e.replied) marks.push(['↩ack', '']);
      if (e.igate) marks.push([`${e.igate} 経由`, 'via']);
      if (e.demo) marks.push(['デモ', 'ng']);
    }
    for (const [m, c] of marks) { const s = cell(`mark ${c}`, m); if (c === 'via') s.style.color = 'var(--fg2)'; body.appendChild(s); }
    row.append(cell('t', e.t), cell('dir', e.dir === 'to' ? 'To' : 'From'), cell('call', e.call), body);
    return row;
  }));
}

// 1 つのメッセージを、チェックした道で送る。送れた道の名前の並びを返す
// 同じ文・同じ番号なら APRS-IS は 30 秒以内の重なりを 1 つにまとめる。/time などの命令は D-PRS では ?time にする（3 分以内の同じ命令は捨てられるため）。
// 自分あてで両方の道なら、どちらが着いたか分かるように「via …」を付けて別々に送る
async function sendMessage(to, text, viaAprs, viaDprs) {
  to = to.trim().toUpperCase();
  const toSelf = to === myCall();
  const plans = [];
  if (viaAprs) plans.push({ dprs: false, name: 'APRS', text });
  if (viaDprs) plans.push({ dprs: true, name: 'D-PRS', text: /^\/\w/.test(text) && viaAprs ? `?${text.slice(1)}` : text });
  if (toSelf && plans.length === 2) { plans[0].text += ' via APRS'; plans[1].text += ' via DPRS'; }
  const sameAll = plans.length === 2 && plans[0].text === plans[1].text;
  const shared = sameAll ? nextMsgNo() : null;
  const got = [];
  for (const pl of plans) {
    if (pl.dprs && !dvPort.connected) { log('D-PRS では送信しませんでした: DV データに接続していません'); continue; }
    const no = shared || nextMsgNo();
    $('msgState').textContent = `${pl.name} で送信中`;
    if (await sendOnce(pl.dprs, APRS.messageInfo(to, pl.text, no))) {
      got.push(pl.name);
      const same = sameAll && talk.find((e) => e.dir === 'to' && e.no === no && e.call === to);
      if (same) { same.via += `・${pl.name}`; showTalk(); }
      else talkAdd({ dir: 'to', call: to, text: pl.text, no, via: pl.name });
    }
  }
  $('msgState').textContent = got.length ? `送信しました（${got.join('・')}）` : '送信できませんでした';
  if (got.length) {
    $('testLink').href = `https://aprs.fi/?c=message&call=${encodeURIComponent(myCall())}`;
    $('testLinkRow').hidden = false;
  }
  return got;
}

// スポットの文の欄から Message に入れたか（そのまま送るときは、送る直前に周波数・モードを読み直す）
let msgFromSpot = false;
function fillMessage(to, text, fromSpot) {
  $('msgTo').value = to; $('msgText').value = text;
  save('msgTo', to);
  msgFromSpot = !!fromSpot;
  updateButtons();
}

async function msgSend() {
  if (msgRun || busy || summitRun || !radio.connected || !$('txOk').checked) return;
  const to = $('msgTo').value.trim().toUpperCase();
  const viaAprs = $('msgAprs').checked, viaDprs = $('msgDprs').checked;
  if (!/^[A-Z0-9-]{1,9}$/.test(to)) { $('msgState').textContent = 'To にあて先を入れてください（9 文字まで）'; return; }
  if (!viaAprs && !viaDprs) { $('msgState').textContent = 'APRS か D-PRS にチェックしてください'; return; }
  if (!myCall()) { $('msgState').textContent = '3 にコールサインを入れてください'; return; }
  msgRun = true; updateButtons();
  try {
    if (msgFromSpot && to === 'APRS2SOTA' && $('spotRig').checked) {
      await spotFromRig();
      const t = spotText();
      if (t.err) { $('msgState').textContent = t.err; return; }
      $('msgText').value = t.text;
    }
    const text = $('msgText').value.trim();
    if (!text) { $('msgState').textContent = 'Message を入れてください'; return; }
    if (!/^[\x20-\x7E]+$/.test(text) || /[|~{]/.test(text)) { $('msgState').textContent = 'Message は半角の英数字・記号だけ（| ~ { は使えない）'; return; }
    const got = await sendMessage(to, text, viaAprs, viaDprs);
    if (got.length && msgFromSpot) $('spotLinkRow').hidden = false;
  } finally { msgRun = false; updateButtons(); }
}

// 登頂記録のスポット（1 回目のあとに 1 度だけ）
async function sendSpot(viaAprs, viaDprs) {
  if ($('spotRig').checked) await spotFromRig();
  const t = spotText();
  if (t.err) { log(`スポットは送信しませんでした: ${t.err}`); return false; }
  $('sumState').textContent = 'SOTAwatch のスポットを送信中';
  const got = await sendMessage('APRS2SOTA', t.text, viaAprs, viaDprs && radio.connected);
  log(got.length ? `スポットを送信しました: ${t.text}（SOTAwatch に出るまで 1〜2 分）` : 'スポットは送信できませんでした');
  $('spotLinkRow').hidden = !got.length;
  return got.length > 0;
}

// ---- 6. 受信: 自分あてのメッセージ（rxui.js が呼ぶ） ----
// ack・rej → 送ったものに印。ふつうのメッセージ → やりとりに出し、番号付きなら APRS で ack を返す。
// デジピーターの中継・相手の送り直しで同じものが続けて届くので、やりとりには 10 分に 1 回、ack は 20 秒に 1 回だけ（送り直されたものには、また返す）
const acked = new Map();   // 「送り主|番号」→ 返した時刻
let ackChain = Promise.resolve();
function rxOnMine(m) {
  const from = m.from.toUpperCase();
  if (m.ack || m.rej) {
    const no = m.ack || m.rej;
    const e = talk.find((x) => x.dir === 'to' && x.call === from && x.no === no);
    if (e) { if (m.ack) e.acked = true; else e.rej = true; showTalk(); }
    log(`${from} から ${m.ack ? 'ack' : 'rej'}${no}${e ? '' : '（送信した覚えのない番号）'}`);
    return;
  }
  const now = Date.now();
  let e = talk.find((x) => x.dir === 'from' && x.call === from && x.text === m.body && x.no === (m.msgNo || null) && now - x.at < 10 * 60000);
  if (!e) e = talkAdd({ dir: 'from', call: from, text: m.body, no: m.msgNo || null, igate: m.igate, demo: m.demo, at: now });
  if (!m.msgNo || !$('rxAck').checked) return;
  const key = `${from}|${m.msgNo}`;
  for (const [k, at] of acked) if (now - at > 10 * 60000) acked.delete(k);
  if (acked.has(key) && now - acked.get(key) < 20000) return;
  acked.set(key, now);
  if (m.demo && !radio.demo) { log(`（デモ）${from} に ack${m.msgNo} を返すところです（電波は出しません。デモの無線機に接続したときは送信します）`); return; }
  ackChain = ackChain.then(() => sendAck(from, m.msgNo, e)).catch((err) => log(`ack の途中で止まりました（${err.message}）`));
}
window.rxOnMine = rxOnMine;

async function sendAck(to, no, entry) {
  const what = `${to} に ack${no}`;
  if (!radio.connected) { log(`${what} は返せませんでした: 無線機に接続していません`); return; }
  if (!$('txOk').checked) { log(`${what} は返しませんでした: 送信許可がありません`); return; }
  await sleep(1500 + Math.random() * 1500);   // デジピーターの中継が終わるのを少し待つ
  for (let w = 0; busy; w += 500) {   // ほかの送信の最中なら終わるまで待つ（最大 30 秒）
    if (w >= 30000) { log(`${what} は返せませんでした: ほかの送信が終わらない`); return; }
    await sleep(500);
  }
  const ok = await sendOnce(false, APRS.messageInfo(to, `ack${no}`));
  log(ok ? `${what} を返しました` : `${what} は返せませんでした`);
  if (ok && entry) { entry.replied = true; showTalk(); }
}

// aprs.fi の自分のページ（コールサインは入れたものから、その場で作る）
function showAprsLink(show) {
  const call = $('call').value.trim().toUpperCase();
  const okCall = /^[A-Z0-9]{3,7}(-([0-9]|1[0-5]))?$/.test(call);
  $('sumLink').href = okCall ? `https://aprs.fi/#!call=a%2F${encodeURIComponent(call)}` : '#';
  $('sumLinkRow').hidden = !(show && okCall);
}

function updateButtons() {
  const can = radio.connected && $('txOk').checked;
  const idle = !busy && !summitRun && !msgRun;
  $('nowBtn').disabled = !can || !idle;
  $('sumBtn').disabled = summitRun ? false : (!can || busy || msgRun);
  $('sumBtn').textContent = summitRun ? '中止' : '登頂記録を送信';
  $('msgSendBtn').disabled = !can || !idle;
  $('spotReadBtn').disabled = !radio.connected || !idle;
  $('sumTxOk').checked = $('txOk').checked;
  $('posBtn').disabled = busy;
  showState();
}

// ---- はじめに ----
function init() {
  // 1. 接続
  $('via').value = load('via', 'auto');
  const showVia = () => { $('serialNote').textContent = connNote(); $('connBtn').disabled = useUsb() ? !hasUsb : !hasSerial; setDvUi(); };
  $('via').addEventListener('change', () => { save('via', $('via').value); showVia(); });
  showVia();
  for (const b of BAUDS) $('baud').appendChild(new Option(`${b} bps`, String(b)));
  $('baud').value = load('baud', '115200');
  $('baud').addEventListener('change', () => save('baud', $('baud').value));
  $('addr').value = load('addr', 'A4');
  $('addr').addEventListener('change', () => { $('addr').value = radioAddr().toString(16).toUpperCase(); save('addr', $('addr').value); });
  $('connBtn').addEventListener('click', connect);
  $('demoBtn').addEventListener('click', connectDemo);
  $('freq').addEventListener('click', () => { if (radio.connected && !busy) refreshFreq(); });

  // 2. 音
  if (!Radio.AudioOut.canPickDevice()) { $('devBtn').disabled = true; $('devSel').disabled = true; }
  audio.devId = load('devId', '');
  $('devBtn').addEventListener('click', async () => {
    const devs = await audio.listDevices();
    $('devSel').replaceChildren(new Option('既定の出力先', ''), ...devs.map((d) => new Option(d.label, d.id)));
    $('devSel').value = devs.some((d) => d.id === audio.devId) ? audio.devId : '';
    log(`出力先 ${devs.length} 個`);
  });
  $('devSel').addEventListener('change', () => { audio.devId = $('devSel').value; save('devId', audio.devId); });
  $('vol').value = load('vol', '50');
  const setVol = () => { $('volVal').textContent = `${$('vol').value}%`; audio.volume = Number($('vol').value) / 100; };
  setVol();
  $('vol').addEventListener('input', () => { setVol(); save('vol', $('vol').value); });

  // 3. 中身（位置は「覚える」にチェックしたときだけ覚える）
  for (const k of ['call', 'path', 'src', 'sym', 'comment', 'txd']) {
    $(k).value = load(k, $(k).value);
    $(k).addEventListener(k === 'call' || k === 'comment' ? 'input' : 'change', () => { save(k, $(k).value); preview(); });
  }
  if (load('keepPos', '') === '1') { $('keepPos').checked = true; $('lat').value = load('lat', ''); $('lon').value = load('lon', ''); }
  $('keepPos').addEventListener('change', () => { if ($('keepPos').checked) savePos(); else ['lat', 'lon', 'keepPos'].forEach(forget); });
  for (const k of ['lat', 'lon']) $(k).addEventListener('input', () => { savePos(); preview(); });
  $('posBtn').addEventListener('click', async () => {
    $('posNote').textContent = '読んでいます…';
    const p = await readPosition();
    if (p.err) { $('posNote').textContent = p.err; return; }
    showPosition(p);
    $('posNote').textContent = p.note;
    preview();
  });
  preview();

  // 4. 送り方
  REPEATERS.forEach(([call, place, mhz, shift, gw], i) => {
    $('rep').appendChild(new Option(`${call}　${place}　${mhz.toFixed(2)} MHz（${shift}5）${gw ? '' : '　ゲートなし'}`, String(i)));
  });
  $('rep').appendChild(new Option('本体の今の設定のまま（DR モードで選んだ局）', ''));
  for (const k of ['kind', 'rep']) { $(k).value = load(k, $(k).value); }
  $('autoTune').checked = load('autoTune', '1') === '1';
  const showKind = () => { $('dprsBox').hidden = !isDprs(); preview(); };
  $('kind').addEventListener('change', () => { save('kind', $('kind').value); showKind(); });
  $('rep').addEventListener('change', () => save('rep', $('rep').value));
  $('autoRep').checked = load('autoRep', '1') === '1';
  $('autoRep').addEventListener('change', () => save('autoRep', $('autoRep').checked ? '1' : '0'));
  $('repAck').checked = load('repAck', '0') === '1';
  $('repAck').addEventListener('change', () => save('repAck', $('repAck').checked ? '1' : '0'));
  $('nearBtn').addEventListener('click', async () => {
    $('repNear').textContent = '位置を読んでいます…';
    const p = await readPosition();
    if (p.err) { $('repNear').textContent = p.err; return; }
    showPosition(p);
    const near = pickNearRepeater(p.lat, p.lon);
    if (near) log(`近いレピーターを選びました: ${near.rep[0]} ${near.rep[1]}（約 ${near.km.toFixed(0)} km）`);
  });
  $('autoTune').addEventListener('change', () => save('autoTune', $('autoTune').checked ? '1' : '0'));
  $('dvBtn').disabled = !hasSerial && !hasUsb;
  $('dvBtn').addEventListener('click', async () => {
    if (dvPort.connected) { await dvPort.close(); return; }
    try {
      if (useUsb()) await dvPort.openUsb(Number($('baud').value));
      else await dvPort.open(Number($('baud').value));
      log('DV データの COM に接続しました');
    } catch (e) { log(`DV データの COM に接続できませんでした（${e.message}）`); await dvPort.close(); }
    setDvUi();
  });
  showKind();

  // 5. 送信
  $('waitClear').checked = load('waitClear', '1') === '1';
  $('waitClear').addEventListener('change', () => save('waitClear', $('waitClear').checked ? '1' : '0'));
  $('txOk').addEventListener('change', () => {
    if (!$('txOk').checked && summitRun) { summitStop = true; log('送信許可を外したので登頂記録をやめます'); }
    updateButtons();
  });
  $('nowBtn').addEventListener('click', async () => { if (await sendOnce()) log('位置情報を 1 回送信しました'); });
  // 登頂記録
  for (const k of ['sumAprs', 'sumDprs']) { $(k).checked = load(k, '1') === '1'; $(k).addEventListener('change', () => save(k, $(k).checked ? '1' : '0')); }
  $('sumCount').value = load('sumCount', '2');
  $('sumCount').addEventListener('change', () => save('sumCount', $('sumCount').value));
  $('sumTxOk').addEventListener('change', () => { $('txOk').checked = $('sumTxOk').checked; $('txOk').dispatchEvent(new Event('change')); });
  $('sumBtn').addEventListener('click', summitRecord);
  $('spotOn').checked = load('spotOn', '0') === '1';
  $('spotOn').addEventListener('change', () => save('spotOn', $('spotOn').checked ? '1' : '0'));
  // メッセージ（To・Message）とスポットの文
  $('msgTo').value = load('msgTo', 'APRS2SOTA');
  $('msgTo').addEventListener('input', () => { save('msgTo', $('msgTo').value); msgFromSpot = false; });
  $('msgText').addEventListener('input', () => { msgFromSpot = false; });
  for (const k of ['msgAprs', 'msgDprs']) { $(k).checked = load(k, k === 'msgAprs' ? '1' : '0') === '1'; $(k).addEventListener('change', () => save(k, $(k).checked ? '1' : '0')); }
  const selfOpt = () => { const c = myCall(); $('msgToList').replaceChildren(new Option('', 'APRS2SOTA'), ...(c ? [new Option('', c)] : [])); };
  selfOpt();
  $('call').addEventListener('input', selfOpt);
  $('msgTimeBtn').addEventListener('click', () => fillMessage('APRS2SOTA', '/time'));
  $('msgTestBtn').addEventListener('click', () => {
    if (!myCall()) { $('msgState').textContent = '3 にコールサインを入れてください'; return; }
    fillMessage(myCall(), `TEST ${new Date().toISOString().slice(11, 16).replace(':', '')}z`);
  });
  $('msgSendBtn').addEventListener('click', msgSend);
  for (const k of ['spotRef', 'spotFreq', 'spotMode', 'spotCmt']) {
    $(k).value = load(k, $(k).value);
    $(k).addEventListener('input', () => { save(k, $(k).value); showSpot(); });
    $(k).addEventListener('change', () => { save(k, $(k).value); showSpot(); });
  }
  showSpot();
  $('spotFillBtn').addEventListener('click', () => {
    const t = spotText();
    if (t.err) { $('msgState').textContent = t.err; return; }
    fillMessage('APRS2SOTA', t.text, true);
  });
  $('spotRig').checked = load('spotRig', '1') === '1';
  $('spotRig').addEventListener('change', () => save('spotRig', $('spotRig').checked ? '1' : '0'));
  $('spotReadBtn').addEventListener('click', async () => { if (!busy && !summitRun && !msgRun) await spotFromRig(); });

  // ページを閉じるときに送信中なら受信に戻す
  window.addEventListener('pagehide', () => { if (txing) radio.pttOffNow(); });
  updateButtons();
}

init();

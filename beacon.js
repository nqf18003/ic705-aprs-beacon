// IC-705 APRS: 山頂などで位置と APRS のメッセージを送り、返事を受ける（2026-12-17 に「ビーコン」（決まった間隔で送る）をやめた）
'use strict';

const $ = (id) => document.getElementById(id);
const LS = 'ic705beacon.';
const RATE = 48000;
const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
const { sleep } = Radio;
// デバッグ表示（index.html?debug。前の名前は beacon.html）: デモ・ログ・WAV 保存・実験の機能を出す。ふだんは隠し、実験の機能は動かさない（2026-12-17）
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

const radio = new Radio.CivLink({ log, onClose: () => { log(L('切断しました', 'Disconnected')); setConnUi(false); if (busy) requestStop(); } });
const audio = new Radio.AudioOut({ log });
const dvPort = new Radio.DataPort({ log, onClose: () => { log(L('DV データの COM を切断しました', 'Disconnected the DV data COM port')); setDvUi(); } });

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
  const demo = DEBUG ? L('「デモ」は偽の無線機で、電波は出ません。', '"Demo" is a fake radio; no RF is transmitted. ') : '';
  if (!hasSerial && !hasUsb) return L(`この端末は USB の機器が使えません（Chrome・Edge で開いてください）。${DEBUG ? '「デモ」で動きだけ試せます。' : ''}`, `This device cannot use USB devices (open this page in Chrome or Edge).${DEBUG ? ' You can try the behavior with "Demo".' : ''}`);
  // 2026-12-20 ユーザーの指摘: 「IC-705 か IC-9700 を選びます」は、どちらかに決めなければならないと読める → 一覧で自分の無線機を選ぶ、と書く
  const same = L('速度・CI-V アドレスは通常はそのままでかまいません（アドレスは IC-705 なら A4、IC-9700 なら A2 に自動で合わせます）。', 'Speed and CI-V address can usually be left as they are (the address is set automatically: A4 for the IC-705, A2 for the IC-9700). ');
  if (useUsb()) return L(`「接続」を押すと表示される一覧から、USB で接続した無線機を選びます（IC-705・IC-9700 のどちらでも使えます。許可を聞かれるのは最初の 1 回だけ）。IC-9700 は同じ名前が 2 つ表示されます。どちらを選んでも、違っていれば選び直しを案内します。FT8TW など無線機を使うアプリは先に閉じてください。${same}${demo}`, `Press "Connect" and choose the radio connected by USB from the list (works with both the IC-705 and IC-9700; permission is asked only the first time). The IC-9700 shows two entries with the same name; whichever you choose, you will be guided if it is the wrong one. Close apps that use the radio (such as FT8TW) first. ${same}${demo}`);
  return L(`「接続」を押すと表示される一覧から、無線機の COM ポートを選びます（IC-705・IC-9700 のどちらでも使えます）。同じ無線機が 2 つ表示されるときは、番号の小さいほう（CI-V）を選びます。${same}${demo}`, `Press "Connect" and choose the radio's COM port from the list (works with both the IC-705 and IC-9700). If the same radio appears twice, choose the lower number (CI-V). ${same}${demo}`);
}

// 切断。送信中・準備中なら、止める → 受信に戻す → 元の周波数に戻す のが終わってから切る
// （前はすぐ切っていて、受信に戻すコマンドを送れず無線機が送信のまま残った。2026-12-22）
let closing = false;
async function disconnect() {
  if (closing) return;
  closing = true;
  $('connBtn').disabled = true;
  try {
    if (busy) {
      log(L('止めて、受信に戻してから切断します', 'Stopping and returning to RX before disconnecting'));
      $('connBtn').textContent = L('切断中…', 'Disconnecting…');
      requestStop();
      while (busy) await sleep(50);
    }
    if (dvPort.demo || dvPort.isUsb) await dvPort.close();
    await radio.close();
  } finally { closing = false; $('connBtn').disabled = false; }
}

// 受信に戻ったか確かめられないときの大きな注意（2026-12-22）
function showTxWarn(on) { $('txWarn').hidden = !on; }
// つなぎ直したとき、注意が出ていれば受信に戻っているか確かめ、送信のままなら戻す
async function checkTxWarn() {
  if ($('txWarn').hidden) return;
  if (await radio.readTx() === false || await radio.ptt(false)) { showTxWarn(false); log(L('無線機が受信に戻っているのを確かめました', 'Confirmed that the radio is back in RX')); }
}

async function connect() {
  if (radio.connected) { await disconnect(); return; }
  try {
    const baud = Number($('baud').value);
    if (useUsb()) {
      await radio.openUsb(baud);
      log(L('USB（WebUSB）で CI-V に接続しました', 'Connected to CI-V via USB (WebUSB)'));
      // DV データ（USB(B)）も同じ機器なので、続けてつなぐ（選ぶ画面は出ない）
      if (!dvPort.connected) {
        try { await dvPort.openUsb(dvBaud()); log(L(`USB（WebUSB）で DV データにも接続しました${radio.isIc9700 ? `（${dvBaud()} bps）` : ''}`, `Also connected to DV data via USB (WebUSB)${radio.isIc9700 ? ` (${dvBaud()} bps)` : ''}`)); }
        catch (e) { log(L(`DV データには接続できませんでした（${e.message}）。APRS は送信できます`, `Could not connect to DV data (${e.message}). APRS can still be sent`)); }
        setDvUi();
      }
    } else {
      await radio.openSerial(baud);
    }
    if (radio.isIc9700 && $('addr').value.toUpperCase() === 'A4') { $('addr').value = 'A2'; log(L('IC-9700 なので CI-V アドレスを A2 にしました', 'IC-9700 detected, so the CI-V address was set to A2')); }
    // 逆も（2026-12-20。IC-9700 で使ったあと A2 が残ったまま IC-705 をつなぐと返事がないため）
    else if (!radio.isIc9700 && $('addr').value.toUpperCase() === 'A2') { $('addr').value = 'A4'; log(L('IC-705 なので CI-V アドレスを A4 にしました', 'IC-705 detected, so the CI-V address was set to A4')); }
    save('addr', $('addr').value.toUpperCase());
    radio.addr = radioAddr();
    setDvUi();
    log(L(`接続しました（${$('baud').value} bps・アドレス ${$('addr').value.toUpperCase()}）`, `Connected (${$('baud').value} bps, address ${$('addr').value.toUpperCase()})`));
    txFail.now = txFail.msg = null;
    setConnUi(true);
    await checkTxWarn();
    await useRigAudio();
    await refreshFreq();
  } catch (e) {
    log(L(`接続できませんでした（${e.message}）`, `Could not connect (${e.message})`));
    await radio.close();
    setConnUi(false);
  }
}

async function connectDemo(kind, sub144) {
  if (radio.connected) return;
  radio.openDemo(kind, sub144);
  radio.addr = 0xA4;
  if (!dvPort.connected) { dvPort.openDemo(); setDvUi(); }
  txFail.now = txFail.msg = null;
  setConnUi(true);
  await checkTxWarn();
  await useRigAudio();
  await refreshFreq();
}

// ---- IC-9700 にも使う（2026-12-19。パソコンの Web Serial だけ） ----
// 出力先・入力元は無線機ごとに覚える（IC-9700 は devId.9700・rxDev.9700）。rxui.js も rigKey を使う
function rigKey(k) { return radio.isIc9700 ? `${k}.9700` : k; }
function rigIs9700() { return !!radio.isIc9700; }
let rigAudioKind = '';   // 今の出力先・入力元がどちらの無線機のものか（'' = IC-705）
// 出力先の一覧。覚えている出力先が無ければ、そのことが分かる項目を出す（「既定」に見えて送れない、とならないように。2026-12-22）
function fillDevSel(devs, listed) {
  const opts = [new Option(L('既定の出力先', 'Default output'), ''), ...devs.map((d) => new Option(d.label, d.id))];
  if (audio.devId && !devs.some((d) => d.id === audio.devId)) opts.push(new Option(listed ? L('前に選んだ出力先（見つかりません）', 'Previously selected output (not found)') : L('前に選んだ出力先', 'Previously selected output'), audio.devId));
  $('devSel').replaceChildren(...opts);
  $('devSel').value = audio.devId;
}
async function useRigAudio() {
  const kind = radio.isIc9700 ? '9700' : '';
  if (kind === rigAudioKind) { if (typeof rxRestoreInputs === 'function') await rxRestoreInputs(); return; }
  rigAudioKind = kind;
  audio.devId = load(rigKey('devId'), '');
  if (Radio.AudioOut.canPickDevice()) {
    const devs = await audio.listDevices();
    // IC-9700 は「2- USB Audio CODEC」（このパソコン。IC-705 は番号なし）
    if (!audio.devId && kind) {
      const d = devs.find((x) => /\(2- USB Audio CODEC/i.test(x.label));
      if (d) { audio.devId = d.id; save(rigKey('devId'), d.id); log(L(`出力先に「${d.label}」を選びました（ちがえば選び直してください）`, `Selected "${d.label}" as the output (choose again if wrong)`)); }
    }
    fillDevSel(devs, true);
  }
  if (typeof rxListInputs === 'function') await rxListInputs();
  log(kind ? L('IC-9700 用の出力先・入力元にしました', 'Switched to the IC-9700 output/input devices') : L('IC-705 用の出力先・入力元にしました', 'Switched to the IC-705 output/input devices'));
}

// IC-9700 はメインバンドで送信する。切り替えの前にメインを選ぶ
async function mainBand() {
  if (!radio.isIc9700) return true;
  if (await retry(() => radio.selectMain())) return true;
  log(L('IC-9700 のメインバンドを選べませんでした', 'Could not select the IC-9700 main band'));
  return false;
}
const IC9700_BAND = L('IC-9700 のメインバンドを 144 MHz 帯にしてください（サブバンドが 144 MHz 帯だとメインを 144 にできません。MAIN/SUB を入れ替えるか、サブを別のバンドに）', 'Set the IC-9700 main band to the 144 MHz band (the main band cannot be set to 144 while the sub band is on 144 MHz. Swap MAIN/SUB or move the sub band to another band)');

let lastHz = null;
async function refreshFreq() {
  const hz = await radio.readFreq();
  lastHz = hz;
  if (hz == null) { $('freq').textContent = L('応答なし', 'No reply'); $('freqNote').textContent = L('速さ・CI-V アドレス・COM ポートを確かめてください', 'Check the speed, CI-V address and COM port'); return; }
  $('freq').textContent = `${(hz / 1e6).toFixed(6).replace(/(\d{3})(\d{3})$/, '$1.$2')} MHz`;
  $('freqNote').textContent = hz === aprsHz() ? L('APRS の周波数です', 'This is the APRS frequency') : L(`注意: APRS の ${aprsMhz()} MHz ではありません`, `Note: not the APRS frequency of ${aprsMhz()} MHz`);
}

// DV データの口の速さ。IC-705 は USB の中だけなので CI-V と同じでよい。
// IC-9700 は CP210x が本当にその速さで本体とやり取りするので、本体の「DV Data/GPS Out Baud Rate」（4800/9600）に合わせる → 9600（2026-12-19）
const IC9700_DV_BAUD = 9600;
function dvBaud() { return radio.isIc9700 ? IC9700_DV_BAUD : Number($('baud').value); }

function setDvUi() {
  $('dvBtn').textContent = dvPort.connected ? L('切断', 'Disconnect') : (useUsb() ? L('USB で接続', 'Connect via USB') : L('COM に接続', 'Connect COM'));
  $('dvNote').textContent = dvPort.demo ? L('デモ（電波は出ません）', 'Demo (no RF is transmitted)') : dvPort.isUsb ? L('USB で接続中', 'Connected via USB') : dvPort.connected ? L('接続中', 'Connected')
    : useUsb() ? (radio.isIc9700 ? L('IC-9700 は「USB で接続」を押して、CI-V と違うほう（同じ名前のもう一方）を選びます', 'For the IC-9700, press "Connect via USB" and choose the one that is not CI-V (the other one with the same name)') : L('「接続」で自動で接続します（接続されなければ押してください）', 'Connected automatically by "Connect" (press this if it does not connect)'))
    : radio.isIc9700 ? L('IC-9700 の 2 つ目の COM（番号の大きいほう）を選びます', 'Choose the second COM port of the IC-9700 (the higher number)') : L('IC-705 の「Serial Port B」（CI-V とは別の、番号の大きいほうの COM）を選びます', 'Choose the IC-705 "Serial Port B" (the COM port separate from CI-V, with the higher number)');
}

function setConnUi(on) {
  $('connBtn').textContent = on ? L('切断', 'Disconnect') : L('接続', 'Connect');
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
    if (!radio.connected) return { err: L('無線機に接続していません', 'Not connected to the radio') };
    const g = await radio.readGps();
    if (g == null) return { err: L('無線機から GPS の応答がありません', 'No GPS reply from the radio') };
    if (g === 'none') return { err: L('この無線機は GPS のコマンドに対応していません（IC-9700 など）。取得元を「この端末の GPS」か「下の緯度・経度」に', 'This radio does not support the GPS command (e.g. IC-9700). Set the position source to "This device\'s GPS" or "Latitude/longitude below"') };
    if (g === 'nofix') return { err: L('無線機の GPS がまだ位置を測れていません（空の見える所で待つ）', 'The radio\'s GPS has no fix yet (wait where the sky is visible)') };
    return { lat: g.lat, lon: g.lon, note: L(`無線機の GPS（UTC ${g.utc}）`, `Radio GPS (UTC ${g.utc})`) };
  }
  if (src === 'device') {
    if (!('geolocation' in navigator)) return { err: L('この端末は位置情報が使えません', 'This device cannot use location') };
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, note: L(`この端末の GPS（誤差 約 ${Math.round(pos.coords.accuracy)} m）`, `This device's GPS (accuracy about ${Math.round(pos.coords.accuracy)} m)`) }),
        (e) => resolve({ err: L(`この端末の GPS で測れませんでした（${e.message}）`, `This device's GPS could not get a position (${e.message})`) }),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
    });
  }
  const lat = Number($('lat').value), lon = Number($('lon').value);
  if ($('lat').value.trim() === '' || $('lon').value.trim() === '' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
    return { err: L('緯度・経度を入力してください（緯度 -90〜90、経度 -180〜180）', 'Enter latitude and longitude (latitude -90 to 90, longitude -180 to 180)') };
  }
  return { lat, lon, note: L('入力した緯度・経度', 'Entered latitude/longitude') };
}

function showPosition(p) {
  $('lat').value = p.lat.toFixed(5);
  $('lon').value = p.lon.toFixed(5);
}

// 文と音を作る。{ text, frame, samples } か { err }
// msgInfo を渡すと、位置の代わりにその文（メッセージなど）を送る
function buildPacket(lat, lon, msgInfo) {
  const src = APRS.parseCall($('call').value);
  if (!src) return { err: L('コールサインを入力してください（例 JA1ABC-7。SSID は 0〜15）', 'Enter your callsign (e.g. JA1ABC-7; SSID 0 to 15)') };
  const comment = $('comment').value;
  if (!/^[\x20-\x7E]*$/.test(comment)) return { err: L('コメントは半角の英数字・記号だけにしてください', 'The comment must contain only ASCII letters, digits and symbols') };
  if (!msgInfo && !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { err: L('位置がありません', 'No position') };
  const path = $('path').value ? $('path').value.split(',').map(APRS.parseCall) : [];
  const info = msgInfo || APRS.positionInfo(lat, lon, $('sym').value, comment);
  const frame = APRS.buildFrame(src, path, info);
  const pre = Math.ceil(Number($('txd').value) / 1000 * APRS.AFSK_BAUD / 8);
  const line = APRS.dprsLine(src, info);
  return { text: APRS.monitorText(src, path, info), frame, samples: APRS.bitsToAfsk(APRS.frameToBits(frame, pre, 3), RATE), line };
}

const isDprs = () => $('kind').value === 'dprs';
const NO_DV = () => L(`方式が D-PRS ですが、DV データに接続していません。送信設定の「DV データ」で${useUsb() ? '「USB で接続」' : '「COM に接続」'}を押すか、方式を APRS にしてください`, `The method is D-PRS but DV data is not connected. Press ${useUsb() ? '"Connect via USB"' : '"Connect COM"'} at "DV data" in TX settings, or change the method to APRS`);

// 画面の欄から文の見本を出す（位置は欄の緯度・経度）
function preview() {
  const lat = Number($('lat').value), lon = Number($('lon').value);
  const haveLatLon = $('lat').value.trim() !== '' && $('lon').value.trim() !== '';
  const p = haveLatLon ? buildPacket(lat, lon) : { err: L('位置情報がまだありません（「位置情報を取得」か、緯度・経度を入力する）', 'No position yet ("Get position" or enter latitude/longitude)') };
  if (p.err) { $('pkt').textContent = p.err; return; }
  $('pkt').textContent = isDprs()
    ? L(`${p.line.trim()}\n（D-PRS の文。${p.line.length} 文字。経路の欄は使いません）`, `${p.line.trim()}\n(D-PRS text, ${p.line.length} chars. The path setting is not used)`)
    : L(`${p.text}\n（音の長さ ${(p.samples.length / RATE).toFixed(2)} 秒）`, `${p.text}\n(audio length ${(p.samples.length / RATE).toFixed(2)} s)`);
}

// ---- 登録地点（5 か所。localStorage place.0〜4 に {name, lat, lon}。2026-12-19） ----
const PLACE_N = 5;
function loadPlace(i) { try { const v = JSON.parse(load(`place.${i}`, 'null')); return v && v.name != null ? v : null; } catch (e) { return null; } }
// 定型文と同じ形: 枠を押すと緯度・経度に入り、「保存」で今の緯度・経度を覚える（空なら枠を空ける）
function placeText(i) {
  const p = loadPlace(i);
  return p ? L(`${p.name || `地点 ${i + 1}`}　${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`, `${p.name || `Location ${i + 1}`}  ${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`) : L(`${i + 1}.（空き）`, `${i + 1}. (empty)`);
}
function usePlace(i) {
  const p = loadPlace(i);
  if (!p) { $('posNote').textContent = L(`${i + 1} 番は空きです（緯度・経度を入力して「保存」）`, `Slot ${i + 1} is empty (enter latitude/longitude and press "Save")`); return; }
  $('lat').value = p.lat; $('lon').value = p.lon;
  $('src').value = 'fixed'; save('src', 'fixed');
  save('placeCur', String(i));
  preview();
  $('posNote').textContent = L(`登録地点「${p.name || `地点 ${i + 1}`}」`, `Saved location "${p.name || `Location ${i + 1}`}"`);
}
function keepPlace(i) {
  const la = $('lat').value.trim(), lo = $('lon').value.trim();
  if (la === '' && lo === '') {
    forget(`place.${i}`);
    if (load('placeCur', '') === String(i)) forget('placeCur');
    showPlaces(); $('posNote').textContent = L(`登録地点 ${i + 1} を空けました`, `Cleared saved location ${i + 1}`); return;
  }
  const lat = Number(la), lon = Number(lo);
  if (la === '' || lo === '' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) { $('posNote').textContent = L('緯度・経度を正しく入力してから「保存」してください', 'Enter a valid latitude/longitude before pressing "Save"'); return; }
  const old = loadPlace(i);
  const name = window.prompt(L(`登録地点 ${i + 1} の名前`, `Name for saved location ${i + 1}`), old ? old.name : L(`地点 ${i + 1}`, `Location ${i + 1}`));
  if (name == null) return;   // やめた
  save(`place.${i}`, JSON.stringify({ name: name.trim() || L(`地点 ${i + 1}`, `Location ${i + 1}`), lat: la, lon: lo }));
  save('placeCur', String(i));
  showPlaces(); $('posNote').textContent = L(`登録地点 ${i + 1} に「${name.trim() || `地点 ${i + 1}`}」を覚えました`, `Saved "${name.trim() || `Location ${i + 1}`}" as location ${i + 1}`);
}
function showPlaces() {
  const box = $('places');
  box.replaceChildren(...Array.from({ length: PLACE_N }, (_, i) => {
    const row = document.createElement('div');
    row.className = 'row tpl';
    const use = document.createElement('button');
    use.type = 'button'; use.className = 'tplUse'; use.textContent = placeText(i);
    use.addEventListener('click', () => usePlace(i));
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = L('保存', 'Save');
    keep.addEventListener('click', () => keepPlace(i));
    row.append(use, keep);
    return row;
  }));
}

// ---- 4. 送り方: 周波数とモードを合わせて、あとで戻す ----
// レピーターの一覧（2026-12-23 から）: ページには入れず、使う人が無線機から書き出した CSV を読み込む（replist.js）。
// localStorage の repList に { file, date, list } で覚える（この端末だけ。どこにも送らない）
let repBook = null;
try {
  const b = JSON.parse(load('repList', 'null'));
  if (b && Array.isArray(b.list) && b.list.length) repBook = b;
} catch (e) { /* こわれていたら、無いものとして扱う */ }
const repList = () => repBook ? repBook.list : [];
// APRS の周波数（2026-12-20 ユーザーの依頼で選べるように。前は 144.660 MHz に決め打ち）。
// 送信設定の #aprsFreq（一覧）か、「その他」なら #aprsFreqOther（MHz）。localStorage の aprsMhz に "144.660" の形で覚える
const APRS_MHZ_MIN = 144, APRS_MHZ_MAX = 148;
function aprsHz() {
  const v = $('aprsFreq').value === 'other' ? $('aprsFreqOther').value.trim() : $('aprsFreq').value;
  const mhz = Number(v);
  if (v === '' || !Number.isFinite(mhz) || mhz < APRS_MHZ_MIN || mhz > APRS_MHZ_MAX) return null;
  return Math.round(mhz * 1000) * 1000;   // kHz 単位にそろえる
}
const aprsMhz = () => { const hz = aprsHz(); return hz == null ? '?' : (hz / 1e6).toFixed(3); };
const APRS_FREQ_ERR = () => L(`APRS の周波数を正しく入力してください（${APRS_MHZ_MIN}〜${APRS_MHZ_MAX} MHz）`, `Enter a valid APRS frequency (${APRS_MHZ_MIN} to ${APRS_MHZ_MAX} MHz)`);
const FM = 0x05, DV = 0x17;

// ---- シフト（DUP）の記録（2026-12-19 ユーザーの希望。IC-705 にいつの間にか DUP が入っていた件を追うため） ----
// 送る前・戻したあと・受信開始の前の 周波数・モード・シフト を動作ログに出し、最新 50 件を localStorage（rigHist）に残す。
// デバッグ表示（?debug）では、開いたときに残っている記録を動作ログの頭に出す
const MODE_NAME = { 0x00: 'LSB', 0x01: 'USB', 0x02: 'AM', 0x03: 'CW', 0x04: 'RTTY', 0x05: 'FM', 0x07: 'CW-R', 0x08: 'RTTY-R', 0x17: 'DV' };
const DUP_NAME = { 0x10: L('シフトなし', 'simplex'), 0x00: L('シフトなし（00）', 'simplex (00)'), 0x11: 'DUP-', 0x12: 'DUP+' };
// IC-705 はシフトなしのとき 0F を読むと 00 を返すことがある（2026-12-20 実機のログ「シフト 0」）。
// 00 を書くと「スプリットを切る」の意味になり DUP は消えない → DUP-（11）・DUP+（12）以外はシフトなし（10）として扱う
const dupKind = (d) => d == null ? null : d === 0x11 || d === 0x12 ? d : 0x10;
function rigText(hz, mode, dup) {
  const f = hz == null ? L('周波数 ?', 'freq ?') : `${(hz / 1e6).toFixed(3)} MHz`;
  const m = !mode ? L('モード ?', 'mode ?') : (MODE_NAME[mode[0]] || L(`モード ${mode[0].toString(16)}`, `mode ${mode[0].toString(16)}`)) + (mode[1] ? '-D' : '');
  const d = dup == null ? L('シフト ?', 'shift ?') : (DUP_NAME[dup] || L(`シフト ${dup.toString(16)}`, `shift ${dup.toString(16)}`));
  return L(`${f}・${m}・${d}`, `${f}, ${m}, ${d}`);
}
function rigNote(what, hz, mode, dup) {
  const line = `${what}: ${rigText(hz, mode, dup)}`;
  log(line);
  try {
    const h = JSON.parse(load('rigHist', '[]'));
    h.push(`${new Date().toLocaleString('ja-JP')} ${line}`);
    save('rigHist', JSON.stringify(h.slice(-50)));
  } catch (e) { /* 記録できなくても送信は続ける */ }
}

// 近いレピーター。位置（lat, lon）から距離の近い順に [{ rep, km }]。ゲートウェイの無い局は後ろ、位置の分からない局は出さない
function distKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
function nearRepeaters(lat, lon) {
  return repList().filter((rep) => rep.lat != null).map((rep) => ({ rep, km: distKm(lat, lon, rep.lat, rep.lon) }))
    .sort((a, b) => (!!b.rep.gw - !!a.rep.gw) || (a.km - b.km));
}
const FAR_KM = 60;   // これより遠ければ「近くに一覧の局がない」
// 位置から近い局を選んで 4 の一覧を合わせる。選んだ局か null
function pickNearRepeater(lat, lon) {
  const list = nearRepeaters(lat, lon);
  const top = list.slice(0, 3).map((x) => `${x.rep.id} ${x.rep.name} ${x.km.toFixed(0)} km`).join(L('、', ', '));
  if (!list.length) { $('repNear').textContent = L('リストに位置の分かる局がありません', 'No repeater in the list has a position'); return null; }
  $('repNear').textContent = L(`近い順: ${top}`, `Nearest: ${top}`);
  const best = list[0];
  if (!best || best.km > FAR_KM) {
    $('repNear').textContent += L(`（${FAR_KM} km 以内に一覧の局がありません）`, ` (no listed repeater within ${FAR_KM} km)`);
    return null;
  }
  $('rep').value = best.rep.id;
  save('rep', $('rep').value);
  clearTxFail();
  return best;
}

function chosenRepeater() {
  const i = $('rep').value;
  return i === '' ? null : repList().find((r) => r.id === i) || null;
}

// 読み込んだ一覧を選ぶ欄に出す（地域ごと。順番はファイルのとおり）。先頭は「本体の今の設定のまま」
function showRepList() {
  const sel = $('rep'), groups = new Map();
  sel.replaceChildren(new Option(L('本体の今の設定のまま（DR モードで選んだ局）', 'As currently set on the radio (repeater selected in DR mode)'), ''));
  for (const r of repList()) {
    if (!groups.has(r.area)) {
      const g = document.createElement('optgroup');
      g.label = r.area || L('（グループ名なし）', '(no group name)');
      groups.set(r.area, g);
      sel.appendChild(g);
    }
    const place = r.sub ? L(`${r.name}（${r.sub}）`, `${r.name} (${r.sub})`) : r.name;
    groups.get(r.area).appendChild(new Option(`${r.id}　${place}　${RepList.mhz(r.hz)} MHz${r.gw ? '' : L('　ゲートなし', '  no gateway')}`, r.id));
  }
  // 前に選んだ局。2026-12-22 までの版はモジュール（A）なしのコールサインで覚えていた
  const v = load('rep', ''), hit = v && (repList().find((r) => r.id === v) || repList().find((r) => r.id === (v + '       ').slice(0, 7) + 'A'));
  sel.value = hit ? hit.id : '';
  const n = repList().length;
  $('nearBtn').hidden = $('repClear').hidden = !n;
  $('repInfo').textContent = n ? L(`${n} 局（${repBook.file}、${repBook.date} に読み込み）`, `${n} repeaters (${repBook.file}, loaded ${repBook.date})`) : L('まだ読み込んでいません', 'Not loaded yet');
  showTxInfo();
}

async function loadRepFile(f) {
  const say = (t) => { $('repInfo').textContent = t; log(t); };
  if (f.size > 5_000_000) { say(L('ファイルが大きすぎます（レピーターリストの CSV を選んでください）', 'The file is too large (choose the repeater list CSV)')); return; }
  let r;
  try { r = RepList.parse(RepList.decode(await f.arrayBuffer())); } catch (e) { say(L(`ファイルを読めませんでした（${e.message}）`, `Could not read the file (${e.message})`)); return; }
  if (r.err) {
    say(r.err === 'format' ? L('レピーターリストの CSV ではないようです（前のリストのままです）', 'This does not look like a repeater list CSV (the previous list is kept)')
      : L('使える局がありませんでした（144・430 MHz 帯の DV で、無線機で「使う」にした局だけを読みます。前のリストのままです）', 'No usable repeaters found (only DV repeaters on 144/430 MHz that are set to be used on the radio; the previous list is kept)'));
    return;
  }
  repBook = { file: f.name, date: new Date().toLocaleDateString(EN ? 'en-CA' : 'ja-JP'), list: r.list };
  const text = JSON.stringify(repBook);
  save('repList', text);
  showRepList();
  const notes = [];
  if (r.bad) notes.push(L(`読めなかった行 ${r.bad}`, `${r.bad} unreadable rows`));
  if (load('repList', '') !== text) notes.push(L('この端末に保存できませんでした。ページを閉じると消えます', 'could not be saved on this device; it will be lost when the page is closed'));
  if (notes.length) $('repInfo').textContent += `　${notes.join(L('。', '; '))}`;
  log(L(`レピーターリストを読み込みました: ${$('repInfo').textContent}`, `Loaded the repeater list: ${$('repInfo').textContent}`));
}

// 送る前の周波数などを覚えて、送る用に合わせる。戻す情報（合わせなかったときは null）か、{ err }
async function tuneFor(dprs) {
  if (tuneMode() === 'off') return null;
  const rep = dprs ? chosenRepeater() : null;
  if (dprs && !rep) {
    // 本体で選んだ局のまま。DV になっているかだけ見る
    const m = await radio.readMode();
    if (m && m[0] !== DV) return { err: L('無線機が DV モードではありません（レピーターを一覧から選ぶか、無線機の DR モードで選んでから送信してください。DR モードで選ぶときは、「切り替え」の「固定」は使えません）', 'The radio is not in DV mode (choose a repeater from the list, or select one in DR mode on the radio before sending; with DR mode, do not set Switching to Lock)') };
    return null;
  }
  await mainBand();
  const saved = { hz: await radio.readFreq(), mode: await radio.readMode(), dup: await radio.readDuplex() };
  if (dprs) { saved.off = await radio.readOffset(); saved.calls = await radio.readDvCalls(); }
  // シフトが読めないと元に戻すときにシフトだけ戻さず、確かめもしない → DUP が残る（IC-705 の DUP の件の候補。2026-12-19）。
  // IC-705 は読み直し、それでも読めなければ切り替えない。IC-9700 はいつも読めない（00）ので、戻すときシフトなしにする（restoreTune）
  for (let i = 0; i < 2 && saved.dup == null && !radio.isIc9700; i++) { await sleep(300); saved.dup = await radio.readDuplex(); }
  rigNote(L('送る前', 'Before TX'), saved.hz, saved.mode, saved.dup);
  if (saved.hz == null || !saved.mode) return { err: L('今の周波数・モードが読めないので、切り替えずにやめました', 'Could not read the current frequency/mode, so nothing was switched and TX was cancelled') };
  if (saved.dup == null && !radio.isIc9700) return { err: L('今のシフト（DUP）が読めないので、切り替えずにやめました（もう一度送ってください）', 'Could not read the current shift (DUP), so nothing was switched and TX was cancelled (please send again)') };
  const fail = (what) => ({ err: L(`${what}を変えられませんでした（無線機を VFO にしてください）`, `Could not change the ${what} (set the radio to VFO)`), restore: saved });
  if (!dprs) {
    if (aprsHz() == null) return { err: APRS_FREQ_ERR() };
    if (saved.dup !== 0x10 && !await retry(() => radio.setDuplex(0x10))) return fail(L('シフト', 'shift'));
    if (!await retry(() => radio.setFreq(aprsHz()))) return radio.isIc9700 ? { err: IC9700_BAND, restore: saved } : fail(L('周波数', 'frequency'));
    if (!await retry(() => radio.setMode(FM, 0x01, 0x01))) return fail(L('モード（FM-D）', 'mode (FM-D)'));
    log(L(`${aprsMhz()} MHz・FM-D に切り替えました`, `Switched to ${aprsMhz()} MHz FM-D`));
  } else {
    if (!await retry(() => radio.setFreq(rep.hz))) return fail(L('周波数', 'frequency'));
    if (!await retry(() => radio.setModeOnly(DV))) return fail(L('モード（DV）', 'mode (DV)'));
    if (!await retry(() => radio.setDuplex(rep.shift === '-' ? 0x11 : 0x12))) return fail(L('シフト', 'shift'));
    saved.usedOff = rep.off;   // 戻すときに、ずれを変えたかどうかを見る
    if (saved.off !== rep.off && !await retry(() => radio.setOffset(rep.off))) return fail(L(`送信のずれ（${rep.off / 1e6} MHz）`, `TX offset (${rep.off / 1e6} MHz)`));
    if (!await retry(() => radio.setDvCalls('CQCQCQ', rep.id, rep.gw))) return fail(L('D-STAR のコールサイン', 'D-STAR callsigns'));
    log(L(`${rep.id}（${RepList.mhz(rep.hz)} MHz・DV・${rep.shift}${rep.off / 1e6} MHz）に切り替えました`, `Switched to ${rep.id} (${RepList.mhz(rep.hz)} MHz, DV, ${rep.shift}${rep.off / 1e6} MHz)`));
  }
  await sleep(300);
  return saved;
}

// 設定の命令を、受け付けるまで 3 回まで送る（送信を終えた直後の IC-705 は返事が遅れることがある。2026-12-15）
async function retry(fn) {
  for (let i = 0; i < 3; i++) {
    if (await fn()) return true;
    if (!radio.connected) return false;   // 切断したら繰り返さない
    await sleep(400);
  }
  return false;
}

// 覚えておいた周波数・モードに戻す。シフトを先に戻し、最後に読み直して確かめる
async function restoreTune(saved) {
  if (!saved) return;
  const lost = () => log(L('接続が切れたので、元の周波数・モードに戻せませんでした（無線機で確かめてください）', 'The connection was lost, so the original frequency/mode could not be restored (check the radio)'));
  if (!radio.connected) { lost(); return; }
  await sleep(1000);   // 送信が終わり切ってから（送信中に周波数を変えると、送信の側に入ってしまうため）
  const sameMode = (m) => m && m[0] === saved.mode[0] && m[1] === saved.mode[1];
  let bad = [];
  for (let round = 0; round < 2; round++) {
    bad = [];
    if (saved.dup != null && !await retry(() => radio.setDuplex(dupKind(saved.dup)))) bad.push(L('シフト', 'shift'));
    // IC-9700 はシフトが読めないので、元の値が分からない。APRS の 144.660 はシンプレックスなのでシフトなしに戻す（確かめはできない）
    if (saved.dup == null && radio.isIc9700 && !await retry(() => radio.setDuplex(0x10))) bad.push(L('シフト', 'shift'));
    if (!await retry(() => radio.setMode(...saved.mode.slice(0, 3)))) bad.push(L('モード', 'mode'));
    if (!await retry(() => radio.setFreq(saved.hz))) bad.push(L('周波数', 'frequency'));
    if (saved.off != null && saved.usedOff != null && saved.off !== saved.usedOff && !await retry(() => radio.setOffset(saved.off))) bad.push(L('送信のずれ', 'TX offset'));
    if (saved.calls && !await retry(() => radio.setDvCalls(saved.calls.slice(0, 8), saved.calls.slice(8, 16), saved.calls.slice(16, 24)))) bad.push(L('D-STAR のコールサイン', 'D-STAR callsigns'));
    if (!radio.connected) { lost(); return; }
    // 読み直して確かめる
    await sleep(200);
    const hz = await radio.readFreq(), m = await radio.readMode(), dup = await radio.readDuplex();
    if (hz !== saved.hz && !bad.includes(L('周波数', 'frequency'))) bad.push(L('周波数', 'frequency'));
    if (!sameMode(m) && !bad.includes(L('モード', 'mode'))) bad.push(L('モード', 'mode'));
    if (saved.dup != null && dupKind(dup) !== dupKind(saved.dup) && !bad.includes(L('シフト', 'shift'))) bad.push(L('シフト', 'shift'));
    if (!bad.length) break;
    if (round === 0) { log(L(`戻り切らなかったので、もう一度戻します（${bad.join('・')}）`, `Not fully restored, restoring again (${bad.join(', ')})`)); await sleep(800); }
  }
  rigNote(L('戻したあと', 'After restore'), await radio.readFreq(), await radio.readMode(), await radio.readDuplex());
  if (bad.length) log(L(`元に戻せなかったもの: ${bad.join('・')}（無線機で確かめてください）`, `Could not restore: ${bad.join(', ')} (check the radio)`));
  else log(L('元の周波数・モードに戻しました', 'Restored the original frequency and mode'));
  await refreshFreq();
}

// ---- 5. 送る ----
let busy = false, txing = false, msgRun = false;
// 送信を途中で止める（切断を押した・接続が切れた）。sendOnce のたびに armStop で用意し、待っている所は stopP で起こす
let stopReq = false, stopP = null, stopRes = null;
function armStop() { stopReq = false; stopP = new Promise((r) => { stopRes = r; }); }
armStop();
function requestStop() { stopReq = true; stopRes(); audio.stop(); }
const sleepOrStop = (ms) => Promise.race([sleep(ms), stopP]);
// 止められていたら例外にする（transmit・transmitDprs の中で使う）
function throwIfStopped() {
  if (!radio.connected) throw new Error(L('接続が切れました', 'connection lost'));
  if (stopReq) throw new Error(L('切断を押したため', '"Disconnect" was pressed'));
}

// ---- 144.660 MHz・FM-D に固定（2026-12-19 ユーザーの希望） ----
// 1 秒ごとに 周波数・モード・シフト を読み、違えば戻す。送信の準備中・送信中・手で送信中（1C 00）は触らない。
// 戻せなかったとき（メモリーモードなど）は 10 秒休み、同じ知らせは続けて出さない
function tuneMode() { return $('tuneMode').value; }
let fixing = false, fixErrAt = 0, fixLastErr = '';
async function fixTick() {
  if (tuneMode() !== 'fix' || !radio.connected || busy || txing || msgRun || fixing) return;
  if (Date.now() - fixErrAt < 10_000) return;
  fixing = true;
  try {
    if (radio.isIc9700 && !await radio.selectMain()) return;
    const hz = await radio.readFreq();
    const m = await radio.readMode();
    const dup = await radio.readDuplex();
    if (hz == null || !m) return;   // 返事がないときは何もしない
    const want = aprsHz();
    if (want == null) return;   // 周波数の欄が正しくないときは触らない
    const ok = hz === want && m[0] === FM && m[1] === 0x01 && m[2] === 0x01 && (dup == null || dupKind(dup) === 0x10);
    if (ok) { fixLastErr = ''; return; }
    if (await radio.readTx()) return;   // 手で送信中
    if (busy || txing || msgRun) return;
    const bad = [];
    if (dup != null && dupKind(dup) !== 0x10 && !await retry(() => radio.setDuplex(0x10))) bad.push(L('シフト', 'shift'));
    if (hz !== want && !await retry(() => radio.setFreq(want))) bad.push(L('周波数', 'frequency'));
    if (!(m[0] === FM && m[1] === 0x01 && m[2] === 0x01) && !await retry(() => radio.setMode(FM, 0x01, 0x01))) bad.push(L('モード', 'mode'));
    if (bad.length) {
      fixErrAt = Date.now();
      const msg = radio.isIc9700 && bad.includes(L('周波数', 'frequency')) ? IC9700_BAND : L(`${aprsMhz()} MHz・FM-D に戻せませんでした（${bad.join('・')}。無線機を VFO にしてください）`, `Could not return to ${aprsMhz()} MHz FM-D (${bad.join(', ')}. Set the radio to VFO)`);
      if (msg !== fixLastErr) log(msg);
      fixLastErr = msg;
    } else {
      fixLastErr = '';
      log(L(`${aprsMhz()} MHz・FM-D に戻しました（${rigText(hz, m, dup)} だったため）`, `Returned to ${aprsMhz()} MHz FM-D (it was ${rigText(hz, m, dup)})`));
    }
    await refreshFreq();
  } catch (e) { /* 切断の途中など。次の回にまた見る */ }
  finally { fixing = false; }
}

// ---- 送信ボタンの横の表示（2026-12-26 ユーザーの依頼。方式が D-PRS のままで送れず、理由が分からなかったため） ----
// 今の方式・ボタンが押せない理由・送れなかった理由を、位置情報（now）とメッセージ（msg）の両方のボタンの近くに出す
let lastFail = null;                       // 直前の sendOnce が送れなかった理由 { text, dprs }
const txFail = { now: null, msg: null };   // それぞれの欄に出している理由（{ text, dprs } か { info }）
// 送れなかった理由を動作ログに出し、覚える。stop: 自分で止めたときなど（方式の切り替えは勧めない）
function failTx(line, text, dprs, stop) { log(line); lastFail = { text, dprs: dprs && !stop }; return false; }
const notSent = (text, dprs) => failTx(L(`送信しませんでした: ${text}`, `Not sent: ${text}`), text, dprs);
function clearTxFail() { txFail.now = txFail.msg = null; showTxInfo(); }
function txViaText() {
  const off = tuneMode() === 'off';
  if (!isDprs()) return off ? L('APRS・無線機の今の周波数のまま', 'APRS, radio\'s current frequency') : aprsHz() == null ? L('APRS・周波数が未入力', 'APRS, frequency not set') : `APRS ${aprsMhz()} MHz`;
  const rep = off ? null : chosenRepeater();
  return rep ? `D-PRS ${rep.id} ${RepList.mhz(rep.hz)} MHz` : L('D-PRS・無線機で選んだ局', 'D-PRS, repeater set on the radio');
}
function showTxInfo() {
  const block = !radio.connected ? L('無線機に接続していません。「無線機」の欄の「接続」を押してください', 'Not connected to the radio. Press "Connect" in the "Radio" section')
    : !$('txOk').checked ? L('送信許可にチェックがありません。「送信設定・受信設定」の「送信許可」にチェックしてください', '"TX allowed" is not checked. Check it in "TX / RX settings"') : '';
  for (const k of ['now', 'msg']) {
    $(`${k}Via`).textContent = txViaText();
    $(`${k}Via`).classList.toggle('dprs', isDprs());
    const f = txFail[k], lines = [];
    if (f) lines.push(f.info || L(`送信できませんでした: ${f.text}`, `Could not send: ${f.text}`));
    if (block) lines.push(block);
    $(`${k}WhyText`).textContent = lines.join('\n');
    $(`${k}Why`).hidden = !lines.length || busy;
    $(`${k}ToAprs`).hidden = !(f && f.dprs && isDprs());
  }
}
// 方式だけを APRS に変える。送信はしない（もう一度「送信」を押してもらう）
function switchToAprs(k) {
  $('kind').value = 'aprs';
  $('kind').dispatchEvent(new Event('change'));
  txFail[k] = { info: L('方式を APRS に切り替えました。まだ送信していません。もう一度「送信」を押してください', 'Switched to APRS. Nothing has been sent yet. Press "Send" again') };
  showTxInfo();
}

// 1 回送る。送れたら true（送れなかった理由は lastFail）
// force: true = D-PRS、false = APRS、それ以外（ボタンの押し下げなど）= 4 の「種類」のとおり
async function sendOnce(force, msgInfo) {
  while (fixing) await sleep(50);   // 固定の確かめ・戻す途中なら終わるまで待つ
  lastFail = null;
  if (busy || closing) { lastFail = { text: L('ほかの送信や切り替えの途中です。少し待ってから送信してください', 'Another operation is in progress. Wait a moment and send again') }; return false; }
  if (!radio.connected) return notSent(L('無線機に接続していません', 'not connected to the radio'));
  busy = true;
  armStop();
  updateButtons();
  let saved = null;
  try {
    const dprs = typeof force === 'boolean' ? force : isDprs();
    if (dprs && !dvPort.connected) return notSent(NO_DV(), true);
    // メッセージは位置が要らないので読まない（APRS は 2026-12-17-3 から、D-PRS は近いレピーターの自動選択をやめた 2026-12-17-13 から）
    const needPos = !msgInfo;
    const stopped = () => { if (stopReq) { const s = L('送信する前に止めました', 'Stopped before transmitting'); failTx(s, s, dprs, true); } return stopReq; };
    const pos = needPos ? await Promise.race([readPosition(), stopP]) : { note: L('メッセージ', 'Message') };
    if (stopped()) return false;
    if (pos.err) return notSent(pos.err, dprs);
    if (needPos) showPosition(pos);
    const p = buildPacket(pos.lat, pos.lon, msgInfo);
    if (p.err) return notSent(p.err, dprs);
    if (!msgInfo) preview();

    // 音の出力先は電波を出す前（周波数を変える前）に確かめる（2026-12-22。前は別の所から音が出て、無線機は音のない電波を出していた）
    if (!dprs && !await audio.ready()) return notSent(L('選んだ出力先が見つかりません。無線機の USB を確かめ、「出力先の一覧」を押して選び直してください', 'the selected output device was not found. Check the radio\'s USB, press "List outputs" and choose it again'));

    const t = await tuneFor(dprs);
    if (t && t.err) { saved = t.restore || null; return notSent(t.err, dprs); }
    saved = t;
    if (stopped()) return false;

    if (!$('txOk').checked) return notSent(L('送信許可のチェックが外れました', '"TX allowed" was unchecked'), false);
    return dprs ? await transmitDprs(p, pos.note) : await transmit(p, pos.note);
  } finally {
    try { await restoreTune(saved); } catch (e) { log(L(`元に戻す途中で止まりました（${e.message}）`, `Stopped while restoring (${e.message})`)); }
    busy = false;
    updateButtons();
  }
}

function txStart() { txing = true; document.body.classList.add('txing'); showState(); }
async function txEnd() {
  let ok = await radio.ptt(false) || await radio.ptt(false);
  if (!ok && radio.connected) {
    log(L('受信に戻すコマンドへの応答がありません。もう一度送ります', 'No reply to the return-to-RX command. Sending again'));
    radio.pttOffNow();
    await sleep(200);
    ok = await radio.readTx() === false;
  }
  if (!ok) log(L('受信に戻ったか確かめられませんでした。無線機が送信のままかもしれません', 'Could not confirm the return to RX. The radio may still be transmitting'));
  showTxWarn(!ok);
  txing = false;
  document.body.classList.remove('txing');
}

async function transmit(p, note) {
  txStart();
  const ms = p.samples.length / RATE * 1000;
  const guard = setTimeout(() => { log(L('時間になったので音を止めます', 'Time is up, stopping the audio')); audio.stop(); }, ms + 2000);
  let ok = false;
  try {
    throwIfStopped();
    if (!await radio.ptt(true) && !await radio.ptt(true)) throw new Error(L('本体が送信を受け付けませんでした', 'The radio did not accept TX'));
    await sleepOrStop(80);
    throwIfStopped();
    const played = await audio.play(p.samples, RATE);
    throwIfStopped();
    if (!played) throw new Error(L('音を最後まで出せませんでした', 'Could not play the audio to the end'));
    await sleep(60);
    ok = true;
  } catch (e) {
    failTx(L(`送信の途中で止めました（${e.message}）`, `Stopped during TX (${e.message})`), e.message, false);
  } finally {
    clearTimeout(guard);
    audio.stop();
    await txEnd();
  }
  if (ok) sentLog(L(`APRS ${p.text}　[${note}]`, `APRS ${p.text}  [${note}]`));
  return ok;
}

// D-PRS: 送信して、頭（ヘッダー）が出たあとに文を DV データへ流し、載り切るまで待って受信へ
async function transmitDprs(p, note) {
  lastRep = null;
  if (radio.isIc9700 && !dvPort.isUsb && !dvPort.demo) log(L('IC-9700 の D-PRS はパソコンではまだ試していません（DV データの COM は 2 つ目・9600 bps。本体は USB (B)/DATA Function を DV Data に）', 'D-PRS on the IC-9700 has not yet been tested on a PC (the DV data COM is the second one at 9600 bps; set USB (B)/DATA Function to DV Data on the radio)'));
  // 受けたコールサインの自動出力（20 00 00）を ON にする。IC-9700 の CI-V リファレンス: 20 00 02 は「Auto DV RX Call signs」を読む命令で、
  // 出力の設定は電源を切ると OFF に戻る。OFF のままだと IC-9700 は記録を空白のまま返すことがあった（2026-12-19）。
  // ON にすると、DV の呼び出しを受けるたびに本体が 20 00 01 で知らせてくる（checkRepeaterReply で待ち受ける）。終わったら元に戻す
  const autoWas = await radio.read([0x20, 0x00, 0x00], 600);
  if (!(autoWas && autoWas[0] === 0x01)) await radio.cmdOk([0x20, 0x00, 0x00, 0x01]);
  // 送信の前に「最後に受けた DV のコールサイン」を読んでおく（あとで変わったかで、今回の返事かを見分ける）
  const before = await radio.read([0x20, 0x00, 0x02], 900);
  txStart();
  let ok = false;
  try {
    throwIfStopped();
    if (!await radio.ptt(true) && !await radio.ptt(true)) throw new Error(L('本体が送信を受け付けませんでした', 'The radio did not accept TX'));
    await sleepOrStop(500);
    throwIfStopped();
    await dvPort.write(p.line);
    // 遅いデータはとても遅い。文が全部載るように、余裕を見て待つ（60 文字で約 4 秒。2026-12-15 に延ばした）
    await sleepOrStop(1200 + p.line.length * 50);
    throwIfStopped();
    ok = true;
  } catch (e) {
    failTx(L(`送信の途中で止めました（${e.message}）`, `Stopped during TX (${e.message})`), e.message, true, stopReq);
  } finally {
    await txEnd();
  }
  if (ok) lastRep = await checkRepeaterReply(before);
  if (ok && !stopReq && DEBUG && $('repAck').checked) await readRepeaterReply();
  if (autoWas && autoWas[0] === 0x00) await radio.cmdOk([0x20, 0x00, 0x00, 0x00]);   // 元が OFF なら戻す
  const rep = chosenRepeater();
  if (ok) sentLog(L(`D-PRS ${p.line.trim()}　[${rep && tuneMode() !== 'off' ? rep.id : '本体で選んだ局'}・${note}]`, `D-PRS ${p.line.trim()}  [${rep && tuneMode() !== 'off' ? rep.id : 'repeater set on the radio'}, ${note}]`));
  return ok;
}

// 実験（2026-12-16）: D-PRS を送ったあと、レピーターの返事（IC-705 の画面の「UR?」など）を CI-V で読めるか調べる。
// IC-705 CI-V リファレンス: 20 00 02 = 受けた DV のコールサイン（38 バイト）、20 01 02 = 受けたメッセージ、20 02 02 = 受信の状態（1 バイト）。
// 最初の版は 20 00 などと読んで返事がなかった（2026-12-16 実機）。3 秒の間に本体から来た知らせも出す。
const civHex = (arr) => Array.from(arr, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const civText = (arr) => Array.from(arr, (b) => (b >= 0x20 && b < 0x7F ? String.fromCharCode(b) : '.')).join('');
// 旗 2 の下 3 ビット（リファレンスの英語に近い言い方）。2026-12-16 実機: CQ を JP3YIN に送ると 010（No reply）が返り、そのまま APRS2SOTA まで届いた → 010 は失敗ではない
const DV_FLAG2 = ['NULL', 'Repeater disabled', L('No reply（CQ への通常の応答）', 'No reply (the normal reply to CQ)'), 'Acknowledge', L('Re-transmit の求め', 'Request to re-transmit'), L('（使わない）', '(unused)'), 'Auto acknowledge', 'Repeater control'];
function dvCallsText(b) {
  if (b.length < 38) return null;
  if (b.slice(2).every((x) => x === 0xFF)) return L('電源を入れてから何も受信していない', 'nothing received since power on');
  const t = (from, n) => civText(b.slice(from, from + n)).trim() || '-';
  return L(`送り主 ${t(2, 8)}/${t(10, 4)}・あて先 ${t(14, 8)}・RPT1 ${t(22, 8)}・RPT2 ${t(30, 8)}・`, `From ${t(2, 8)}/${t(10, 4)}, to ${t(14, 8)}, RPT1 ${t(22, 8)}, RPT2 ${t(30, 8)}, `)
    + L(`${b[0] & 0x08 ? 'レピーター経由' : '直接'}・${DV_FLAG2[b[1] & 7]}`, `${b[0] & 0x08 ? 'via repeater' : 'direct'}, ${DV_FLAG2[b[1] & 7]}`);
}
function dvStatusText(v) {
  const on = [[6, L('声を受信中', 'receiving voice')], [5, L('最後の送信は自分', 'last TX was mine')], [4, L('信号あり', 'signal present')], [3, 'BK'], [2, 'EMR'], [1, L('DV 以外の信号', 'non-DV signal')], [0, L('パケットの抜け', 'packet loss')]]
    .filter(([bit]) => v & (1 << bit)).map(([, s]) => s);
  return on.length ? on.join(L('・', ', ')) : L('特になし', 'nothing special');
}
async function readRepeaterReply() {
  const seen = [];
  // 自分の送った命令のこだま（あて先 = 本体）と、自分への返事（あて先 = E0）以外 = 本体からの知らせ（00 あてなど）
  radio.tap = (f) => { if (f[2] !== radio.addr && f[2] !== 0xE0) seen.push(f); };
  try {
    await sleep(1500);   // 返事が届くまで
    const calls = await radio.read([0x20, 0x00, 0x02], 900);
    log(L(`レピーターの応答（実験）コールサイン: ${calls ? `${dvCallsText(calls) || ''}　[${civHex(calls)}]` : '応答なし'}`, `Repeater reply (experimental) callsigns: ${calls ? `${dvCallsText(calls) || ''}  [${civHex(calls)}]` : 'no reply'}`));
    const msg = await radio.read([0x20, 0x01, 0x02], 900);
    log(L(`レピーターの応答（実験）メッセージ: ${msg && msg.length === 1 && msg[0] === 0xFF ? '受信したメッセージなし' : msg ? `「${civText(msg.slice(0, 20))}」${civText(msg.slice(20, 28)).trim()}　[${civHex(msg)}]` : '応答なし'}`, `Repeater reply (experimental) message: ${msg && msg.length === 1 && msg[0] === 0xFF ? 'no message received' : msg ? `"${civText(msg.slice(0, 20))}" ${civText(msg.slice(20, 28)).trim()}  [${civHex(msg)}]` : 'no reply'}`));
    const st = await radio.read([0x20, 0x02, 0x02], 900);
    log(L(`レピーターの応答（実験）状態: ${st && st.length ? `${dvStatusText(st[0])}　[${civHex(st)}]` : '応答なし'}`, `Repeater reply (experimental) status: ${st && st.length ? `${dvStatusText(st[0])}  [${civHex(st)}]` : 'no reply'}`));
    await sleep(300);
  } finally { radio.tap = null; }
  if (seen.length) for (const f of seen.slice(0, 8)) log(L(`本体からの通知（実験）: ${civHex(f)}「${civText(f.slice(4, -1))}」`, `Notice from the radio (experimental): ${civHex(f)} "${civText(f.slice(4, -1))}"`));
  else log(L('本体からの通知（実験）: なし', 'Notice from the radio (experimental): none'));
}

// D-PRS を送信したあと、レピーターの返事（IC-705 の画面に出るもの）を CI-V の 20 00 02 で読んで、届いたかを決める（2026-12-17）
// 2026-12-16 実機: JP3YIN に送ると 送り主 JP3YIN A・あて先 = 自分・旗 00 02（No reply）が返り、APRS2SOTA まで届いた。
// 20 00 02 は「最後に受けたもの」なので、送信の前と同じ中身なら今回の返事か分からない（同じ局に続けて送ると同じ中身になる）。
// 返す値 { mark: 'ok' | 'same' | 'none' | 'unknown', text }
let lastRep = null;
const REP_MARK = { ok: L('レピーター応答あり', 'Repeater replied'), same: L('レピーター応答（前と同じ・不確か）', 'Repeater reply (same as before, uncertain)'), none: L('レピーター応答なし', 'No repeater reply'), unknown: L('レピーター応答は分かりません', 'Repeater reply unknown') };
// 2026-12-19: 1.5 秒で 1 回だけ読んでいたのを、0.5 秒ごとに読み直して最長 5 秒待つ形に（ユーザーの希望。IC-9700 は返事が遅いかもしれないため）。
// 応答あり（ok）になったらすぐやめる。上限までに ok でなければ、最後に読んだもので決める
// 2026-12-20: Android＋IC-9700 で知らせが 4.6 秒後に来た（5 秒ぎりぎり）→ 上限を 8 秒に（ユーザーの希望）
const REP_WAIT_MS = 8000, REP_POLL_MS = 500;
// 前と同じ中身（same）でも、待っている間に受信の状態（20 02 02）が「信号あり」「声を受信中」になれば今回の返事と見る（2026-12-19。
// 同じレピーターに続けて送ると、返事の記録が毎回同じ中身になり見分けられないため。IC-9700 で「前と同じ」が出た）
// 2026-12-19 実機（IC-9700）: 送信を止めて 1 秒後から読んだら、5 秒の間ずっと 00（信号なし）だった → 返事は送信を止めた直後に短く来て終わる。
// 初めの 3 秒は待たずに 0.15 秒ごと（状態とコールサインの記録）、そのあと 0.5 秒ごと
const REP_FAST_MS = 3000, REP_FAST_POLL_MS = 150;
async function checkRepeaterReply(before) {
  const me = APRS.parseCall($('call').value);
  const start = Date.now();
  let r = null, sawSig = false, sigAt = null, pushed = null;
  // 本体からの知らせ（20 00 01。自動出力を ON にしたとき、DV の呼び出しを受けるたびに来る）を待ち受ける
  const prevTap = radio.tap;
  radio.tap = (f) => { if (prevTap) prevTap(f); if (f.length > 8 && f[4] === 0x20 && f[5] === 0x00 && f[6] === 0x01) pushed = { b: f.slice(7, -1), at: Date.now() - start }; };
  try {
    for (;;) {
      if (pushed) {
        const p = pushed; pushed = null;
        const pr = judgeRepeaterReply(p.b, null, me);   // 知らせは今受けたものなので、前と比べない
        if (pr.mark === 'ok') { r = { mark: 'ok', pushed: true, text: L(`レピーター ${civText(p.b.slice(2, 10)).trim()} から応答がありました（${DV_FLAG2[p.b[1] & 7]}。送信のあと ${(p.at / 1000).toFixed(1)} 秒で本体から通知）`, `Reply from repeater ${civText(p.b.slice(2, 10)).trim()} (${DV_FLAG2[p.b[1] & 7]}; notice from the radio ${(p.at / 1000).toFixed(1)} s after TX)`) }; break; }
      }
      const st = await radio.read([0x20, 0x02, 0x02], 400);
      if (st && st.length && (st[0] & 0x50) && !sawSig) { sawSig = true; sigAt = Date.now() - start; }
      r = judgeRepeaterReply(await radio.read([0x20, 0x00, 0x02], 600), before, me);
      if (r.mark === 'same' && sawSig) r = { mark: 'ok', text: L(`レピーター ${r.from} から応答がありました（記録は前と同じ中身ですが、送信のあと ${(sigAt / 1000).toFixed(1)} 秒で信号を受けました）`, `Reply from repeater ${r.from} (the record is the same as before, but a signal was received ${(sigAt / 1000).toFixed(1)} s after TX)`) };
      if (r.mark === 'ok' || stopReq || Date.now() - start >= REP_WAIT_MS) break;
      await sleepOrStop(Date.now() - start < REP_FAST_MS ? REP_FAST_POLL_MS : REP_POLL_MS);
    }
  } finally { radio.tap = prevTap; }
  r.text += L(`（${((Date.now() - start) / 1000).toFixed(1)} 秒${sawSig || r.pushed ? '' : '・信号は見ませんでした'}）`, ` (${((Date.now() - start) / 1000).toFixed(1)} s${sawSig || r.pushed ? '' : ', no signal seen'})`);
  log(r.text);
  return r;
}

function judgeRepeaterReply(b, before, me) {
  const t = (from, n) => (b ? civText(b.slice(from, from + n)).trim() : '');
  // IC-9700 は受けたコールサインを空白（20）で返し、レピーターの返事が読めない（2026-12-19 実機。aprs.fi には載った）
  const blank = b && b.length >= 38 && b.slice(2).every((x) => x === 0x20 || x === 0x00);
  if (radio.isIc9700 && (!b || b.length < 38 || blank)) return { mark: 'unknown', text: L('IC-9700 はレピーターの応答をまだ記録していません（空白のまま）。届いたかは aprs.fi などで確かめてください', 'The IC-9700 has not recorded a repeater reply yet (still blank). Check on aprs.fi etc. whether it got through') };
  if (!b || b.length < 38) return { mark: 'none', text: L('レピーターの応答を読めませんでした', 'Could not read the repeater reply') };
  if (b.slice(2).every((x) => x === 0xFF)) return { mark: 'none', text: L('レピーターの応答はありません', 'No reply from the repeater') };
  if (!me || t(14, 8).split(/\s+/)[0] !== me.call) return { mark: 'none', text: L(`レピーターの応答はありません（最後に受信したのは ${t(2, 8)} から ${t(14, 8)} あて）`, `No reply from the repeater (last received: from ${t(2, 8)} to ${t(14, 8)})`) };
  if (before && before.length === b.length && before.every((x, i) => x === b[i])) return { mark: 'same', from: t(2, 8), text: L(`レピーターの応答は前と同じ中身です（${t(2, 8)}。今回届いたかは分かりません）`, `The repeater record is the same as before (${t(2, 8)}; cannot tell whether this TX got through)`) };
  return { mark: 'ok', text: L(`レピーター ${t(2, 8)} から応答がありました（${DV_FLAG2[b[1] & 7]}）`, `Reply from repeater ${t(2, 8)} (${DV_FLAG2[b[1] & 7]})`) };
}

function showState() {
  $('state').textContent = txing ? L('送信中', 'Transmitting') : busy ? L('準備中…', 'Preparing…') : '　';
}

// ---- メッセージを送る（To・Message）と、やりとり（2026-12-17） ----
// スポット（APRS2SOTA）・/time・自分あての試しも、ここから送る。返事は 6 の受信で受け、やりとりに出す
function nextMsgNo() {
  const n = (Number(load('msgNo', '0')) % 99) + 1;
  save('msgNo', String(n));
  return String(n);
}
// 受信メッセージ（もとの名前は「やりとり」）: { t, at, dir: 'to'|'from', call, text, no, via, acked, rej, replied }
const talk = [];
// ほかの局。どちらも { call, t, at, pos, status, msg, other, by, via }
// stations = 「局ごとにまとめる」（表示 all）: 局 → 最新の中身を重ねた 1 行。packets = 「すべて表示」（表示 each）: 受信した 1 件ずつ（新しいものが上）
const stations = new Map();
const packets = [];
const LIST_MAX = 300;                                // 覚える・表示する最大の数
const myCall = () => { const c = APRS.parseCall($('call').value); return c ? APRS.callText(c) : ''; };
function talkAdd(e) {
  e.t = clock(); e.at = Date.now();
  talk.unshift(e);
  if (talk.length > 200) talk.pop();
  showTalk();
  return e;
}
// 受信したパケットを 1 つ受け取る（rxui.js が呼ぶ）。局ごとに最新の中身を覚える
function rxOnFrame(p) {
  if (typeof APRSP === 'undefined') return;
  const r = APRSP.parse(p);
  // 自分あてのメッセージは From の行に出るので、ここでは数えない
  if (r.kind === 'msg' && r.to.toUpperCase() === myCall()) return;
  const key = r.kind === 'object' || r.kind === 'item' ? `obj:${r.name}` : r.src;
  const now = { call: r.kind === 'object' || r.kind === 'item' ? r.name : r.src, t: clock(), at: Date.now() };
  if (r.kind === 'object' || r.kind === 'item') now.by = r.src;
  if (['pos', 'wx', 'object', 'item'].includes(r.kind)) { now.pos = r; if (r.status) now.status = r.status; }
  else if (r.kind === 'status') now.status = r.status;
  else if (r.kind === 'msg') now.msg = `→ ${r.to}: ${r.body}`;
  else if (r.comment) now.other = r.comment;
  // どこを通って来たか（最後に中継したデジピーター。iGate がネットから流したものはその iGate）
  // WIDE2* などはデジピーターの名前ではないので、印の付いた局のうち最後の実際の局を取る
  const used = [...(p.path || [])].filter((x) => x.endsWith('*')).map((x) => x.slice(0, -1));
  const named = used.filter((x) => !/^(WIDE|TRACE|RELAY|TCPIP|qA)/i.test(x));
  const digi = named.length ? `${named[named.length - 1]}*` : used.length ? `${used[used.length - 1]}*` : null;
  now.via = r.igate ? L(`${r.igate} がネットから`, `from the Internet via ${r.igate}`) : digi ? L(`${digi.slice(0, -1)} 経由`, `via ${digi.slice(0, -1)}`) : L('直接', 'direct');
  packets.unshift(now);
  if (packets.length > LIST_MAX) packets.pop();
  stations.set(key, { ...stations.get(key), ...now });   // 前の中身に、今回来たものだけを上書きする
  if (stations.size > LIST_MAX) { const old = [...stations.entries()].sort((a, b) => a[1].at - b[1].at)[0]; stations.delete(old[0]); }
  if ($('talkView').value !== 'mine') showTalk();
}
window.rxOnFrame = rxOnFrame;

// 1 局の 1 行の中身
function stationText(st) {
  const r = st.pos;
  const a = [];
  if (r) {
    if (r.label) a.push(r.label);
    const lat = Number($('lat').value), lon = Number($('lon').value);
    if (r.lat != null && $('lat').value && $('lon').value && Number.isFinite(lat) && Number.isFinite(lon)) {
      const d = APRSP.distance(lat, lon, r.lat, r.lon);
      a.push(`${d.km < 10 ? d.km.toFixed(1) : Math.round(d.km)} km ${d.dir}`);
    }
    if (r.kind === 'wx') { const w = APRSP.weatherText(r.wx); if (w) a.push(w); }
    else {
      if (r.speed) a.push(L(`${r.speed} km/h${r.course != null ? ` ${APRSP.dirName(r.course)}へ` : ''}`, `${r.speed} km/h${r.course != null ? ` heading ${APRSP.dirName(r.course)}` : ''}`));
      if (r.alt != null) a.push(`${r.alt} m`);
    }
    if (r.killed) a.push(L('（消えた）', '(killed)'));
    if (st.by) a.push(`by ${st.by}`);
    if (r.comment) a.push(r.comment);
  }
  if (st.status) a.push(st.status);
  if (st.msg) a.push(st.msg);
  if (!r && st.other) a.push(st.other);
  return a.join(L('・', ', '));
}

function showTalk() {
  const box = $('talk');
  const view = $('talkView') ? $('talkView').value : 'mine';
  const items = talk.map((e) => ({ at: e.at || 0, e }));
  for (const st of view === 'all' ? stations.values() : view === 'each' ? packets : []) items.push({ at: st.at, st });
  if (!items.length) { box.replaceChildren(Object.assign(document.createElement('p'), { className: 'note', textContent: L('まだありません（受信するには「受信開始」）', 'Nothing yet (press "Start RX" to receive)') })); return; }
  items.sort((a, b) => b.at - a.at);
  const cell = (cls, text) => { const c = document.createElement('span'); c.className = cls; c.textContent = text; return c; };
  box.replaceChildren(...items.slice(0, LIST_MAX).map(({ e, st }) => {
    if (st) {
      const row = document.createElement('div');
      row.className = 'msg st';
      const icon = st.pos ? st.pos.emoji : st.status ? '💬' : st.msg ? '✉️' : '📍';
      const body = cell('body', stationText(st));
      const v = cell('mark via', st.via); v.style.color = 'var(--fg2)'; body.appendChild(v);
      row.append(cell('t', st.t), cell('dir sym', icon), cell('call', st.call), body);
      return row;
    }
    const row = document.createElement('div');
    row.className = `msg ${e.dir}`;
    const body = cell('body', e.text);
    const marks = [];
    if (e.dir === 'to') {
      if (e.acked) marks.push([L('✓届いた', '✓ delivered'), '']);
      else if (e.rej) marks.push([L('×断られた', '× rejected'), 'ng']);
      if (e.via) marks.push([e.via, 'via']);
      if (e.rep) marks.push([REP_MARK[e.rep], e.rep === 'ok' || e.rep === 'unknown' ? '' : 'ng']);
    } else {
      if (e.replied) marks.push(['↩ack', '']);
      if (e.igate) marks.push([L(`${e.igate} 経由`, `via ${e.igate}`), 'via']);
      if (e.demo) marks.push([L('デモ', 'demo'), 'ng']);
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
    if (pl.dprs && !dvPort.connected) { notSent(NO_DV(), true); continue; }
    const no = shared || nextMsgNo();
    $('msgState').textContent = L(`${pl.name} で送信中`, `Sending via ${pl.name}`);
    if (await sendOnce(pl.dprs, APRS.messageInfo(to, pl.text, no))) {
      got.push(pl.name);
      const same = sameAll && talk.find((e) => e.dir === 'to' && e.no === no && e.call === to);
      const e = same || talkAdd({ dir: 'to', call: to, text: pl.text, no, via: pl.name });
      if (same) same.via += L(`・${pl.name}`, `, ${pl.name}`);
      if (pl.dprs && lastRep) e.rep = lastRep.mark;
      showTalk();
    }
  }
  $('msgState').textContent = got.length ? L(`送信しました（${got.join('・')}）`, `Sent (${got.join(', ')})`) : '　';
  if (!got.length) txFail.msg = lastFail;   // 理由はボタンの下に出す（msgSend の終わりの updateButtons で表示）
  if (got.length) {
    $('testLink').href = `https://aprs.fi/?c=message&call=${encodeURIComponent(myCall())}`;
    $('testLinkRow').hidden = false;
  }
  return got;
}

function fillMessage(to, text) {
  if (to) { $('msgTo').value = to; save('msgTo', to); }
  $('msgText').value = text;
  updateButtons();
}

// 定型文の枠 5 つ（押すと Message に入る。「保存」で今の Message を覚える。2026-12-17 ユーザーの希望）
// 初めの文は APRS2SOTA の書き方の見本（スポット 4 つと /spots 1 つ）。localStorage の tpl.0〜tpl.4
const TPL_DEFAULT = [
  '<callsign> <Ass/Ref> <Freq> <Mode> [comment]',
  '<callsign> <Ass/Ref> <Freq> <Mode> [comment]',
  '<callsign> <Ass/Ref> <Freq> <Mode> [comment]',
  '<callsign> <Ass/Ref> <Freq> <Mode> [comment]',
  '/spots(/number)(/name)(/ref)(/full)(/[band])(/[mode])(/by)',
];
const tplText = (i) => load(`tpl.${i}`, TPL_DEFAULT[i]);
function showTpls() {
  const box = $('tpls');
  box.replaceChildren(...TPL_DEFAULT.map((d, i) => {
    const row = document.createElement('div');
    row.className = 'row tpl';
    const use = document.createElement('button');
    use.type = 'button'; use.className = 'tplUse'; use.textContent = tplText(i);
    use.addEventListener('click', () => fillMessage('', tplText(i)));
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = L('保存', 'Save');
    keep.addEventListener('click', () => {
      const t = $('msgText').value.trim();
      if (t) save(`tpl.${i}`, t); else forget(`tpl.${i}`);
      showTpls();
      log(t ? L(`定型文 ${i + 1} に保存しました: ${t}`, `Saved to template ${i + 1}: ${t}`) : L(`定型文 ${i + 1} を初期の文に戻しました`, `Reset template ${i + 1} to the default text`));
    });
    row.append(use, keep);
    return row;
  }));
}

async function msgSend() {
  if (msgRun || busy || !radio.connected || !$('txOk').checked) return;
  const to = $('msgTo').value.trim().toUpperCase();
  const viaDprs = isDprs(), viaAprs = !viaDprs;   // 送信設定の「方式」で送る（2026-12-17）
  if (!/^[A-Z0-9-]{1,9}$/.test(to)) { $('msgState').textContent = L('To にあて先を入力してください（9 文字まで）', 'Enter the addressee in To (up to 9 characters)'); return; }
  if (!myCall()) { $('msgState').textContent = L('基本設定にコールサインを入力してください', 'Enter your callsign in Basic settings'); return; }
  txFail.msg = null;
  msgRun = true; updateButtons();
  try {
    const text = $('msgText').value.trim();
    if (!text) { $('msgState').textContent = L('Message を入力してください', 'Enter a Message'); return; }
    if (!/^[\x20-\x7E]+$/.test(text) || /[|~{]/.test(text)) { $('msgState').textContent = L('Message は半角の英数字・記号だけ（| ~ { は使えない）', 'Message must be ASCII letters, digits and symbols only (| ~ { not allowed)'); return; }
    await sendMessage(to, text, viaAprs, viaDprs);
  } finally { msgRun = false; updateButtons(); }
}

// ---- 受信開始の前に、IC-705 を 144.660 MHz・FM-D・FIL1・シンプレックスに切り替える（rxui.js が呼ぶ。2026-12-17） ----
// 送信と同じ FM-D にそろえた（2026-12-18。一晩の比べで FM と FM-D の受かり方に差はなかった）。FIL2・3 は試していない
async function rxBeforeStart() {
  if (!radio.connected) { log(L('無線機に接続していないので、周波数・モードは切り替えずに受信します', 'Not connected to the radio, so receiving without switching frequency/mode')); return; }
  while (fixing) await sleep(50);
  if (busy) { log(L('送信の準備中なので、周波数・モードは切り替えずに受信します', 'Preparing to transmit, so receiving without switching frequency/mode')); return; }
  if (aprsHz() == null) { log(`${APRS_FREQ_ERR()}${L('。周波数・モードは切り替えずに受信します', '. Receiving without switching frequency/mode')}`); return; }
  log(L(`受信のため、${aprsMhz()} MHz・FM-D・FIL1 に切り替えます`, `Switching to ${aprsMhz()} MHz FM-D FIL1 for receiving`));
  busy = true; updateButtons();
  try {
    const bad = [];
    await mainBand();
    rigNote(L('受信開始の前', 'Before RX start'), await radio.readFreq(), await radio.readMode(), await radio.readDuplex());
    if (!await retry(() => radio.setDuplex(0x10))) bad.push(L('シフト', 'shift'));
    if (!await retry(() => radio.setFreq(aprsHz()))) {
      // 周波数が変えられないときはモードも変えない（IC-9700 でサブが 144 MHz 帯のときなど）
      log(radio.isIc9700 ? IC9700_BAND : L(`周波数を ${aprsMhz()} MHz にできませんでした（無線機を VFO にしてください）`, `Could not set the frequency to ${aprsMhz()} MHz (set the radio to VFO)`));
      return;
    }
    if (!await retry(() => radio.setMode(FM, 0x01, 0x01))) bad.push(L('モード（FM-D・FIL1）', 'mode (FM-D, FIL1)'));
    log(bad.length ? L(`切り替えられなかったもの: ${bad.join('・')}（無線機を VFO にしてください）`, `Could not switch: ${bad.join(', ')} (set the radio to VFO)`) : L(`${aprsMhz()} MHz・FM-D・FIL1 に切り替えました`, `Switched to ${aprsMhz()} MHz FM-D FIL1`));
  } finally { busy = false; updateButtons(); }
  await refreshFreq();
}
window.rxBeforeStart = rxBeforeStart;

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
    log(L(`${from} から ${m.ack ? 'ack' : 'rej'}${no}${e ? '' : '（送信していない番号）'}`, `${m.ack ? 'ack' : 'rej'}${no} from ${from}${e ? '' : ' (a number I did not send)'}`));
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
  if (m.demo && !radio.demo) { log(L(`（デモ）${from} に ack${m.msgNo} を返すところです（電波は出しません。デモの無線機に接続したときは送信します）`, `(demo) Would send ack${m.msgNo} to ${from} (no RF; sent only when connected to the demo radio)`)); return; }
  ackChain = ackChain.then(() => sendAck(from, m.msgNo, e)).catch((err) => log(L(`ack の途中で止まりました（${err.message}）`, `Stopped while sending ack (${err.message})`)));
}
window.rxOnMine = rxOnMine;

async function sendAck(to, no, entry) {
  const what = L(`${to} に ack${no}`, `ack${no} to ${to}`);
  if (!radio.connected) { log(L(`${what} は返せませんでした: 無線機に接続していません`, `Could not send ${what}: not connected to the radio`)); return; }
  if (!$('txOk').checked) { log(L(`${what} は返しませんでした: 送信許可がありません`, `Did not send ${what}: TX not allowed`)); return; }
  await sleep(1500 + Math.random() * 1500);   // デジピーターの中継が終わるのを少し待つ
  for (let w = 0; busy; w += 500) {   // ほかの送信の最中なら終わるまで待つ（最大 30 秒）
    if (w >= 30000) { log(L(`${what} は返せませんでした: ほかの送信が終わらない`, `Could not send ${what}: another transmission did not finish`)); return; }
    await sleep(500);
  }
  const ok = await sendOnce(false, APRS.messageInfo(to, `ack${no}`));
  log(ok ? L(`${what} を返しました`, `Sent ${what}`) : L(`${what} は返せませんでした`, `Could not send ${what}`));
  if (ok && entry) { entry.replied = true; showTalk(); }
}

function updateButtons() {
  const can = radio.connected && $('txOk').checked;
  const idle = !busy && !msgRun;
  $('nowBtn').disabled = !can || !idle;
  $('msgSendBtn').disabled = !can || !idle;
  $('posBtn').disabled = busy;
  showState();
  showTxInfo();
}

// ---- はじめに ----
function init() {
  // デバッグ表示では、残っているシフトの記録（rigHist）を動作ログの頭に出す
  if (DEBUG) {
    try {
      const h = JSON.parse(load('rigHist', '[]'));
      if (h.length) $('log').textContent = L(`--- これまでの周波数・モード・シフトの記録（最新 ${h.length} 件） ---\n${h.join('\n')}\n--- ここまで ---\n`, `--- Frequency/mode/shift history (latest ${h.length}) ---\n${h.join('\n')}\n--- end ---\n`);
    } catch (e) { /* 読めなければ出さない */ }
  }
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
  $('demoBtn').addEventListener('click', () => connectDemo());
  $('demo9700Btn').addEventListener('click', () => connectDemo('9700', $('demoSub144').checked));
  $('freq').addEventListener('click', () => { if (radio.connected && !busy) refreshFreq(); });

  // 2. 音
  if (!Radio.AudioOut.canPickDevice()) { $('devBtn').disabled = true; $('devSel').disabled = true; }
  audio.devId = load('devId', '');
  fillDevSel([], false);
  $('devBtn').addEventListener('click', async () => {
    const devs = await audio.listDevices();
    fillDevSel(devs, true);
    log(L(`出力先 ${devs.length} 個`, `${devs.length} output device(s)`));
  });
  $('devSel').addEventListener('change', () => { audio.devId = $('devSel').value; save(rigKey('devId'), audio.devId); });
  $('vol').value = load('vol', '50');
  const setVol = () => { $('volVal').textContent = `${$('vol').value}%`; audio.volume = Number($('vol').value) / 100; };
  setVol();
  $('vol').addEventListener('input', () => { setVol(); save('vol', $('vol').value); });

  // 3. 中身（位置は「覚える」にチェックしたときだけ覚える）
  // コールサインと SSID（前の版で「JA1ABC-7」と覚えていたものは分けて入れる。2026-12-19）
  {
    const c = APRS.parseCall(load('call', ''));
    $('callBase').value = c ? c.call : load('call', '').replace(/-.*$/, '').toUpperCase();
    $('ssid').value = String(c ? c.ssid : 0);
  }
  const joinCall = () => {
    // 欄に「-7」まで打ったときは SSID の一覧に移す
    const m = /^([A-Za-z0-9]*)-(\d{1,2})$/.exec($('callBase').value.trim());
    if (m && Number(m[2]) <= 15) { $('callBase').value = m[1]; $('ssid').value = String(Number(m[2])); }
    const base = $('callBase').value.trim().toUpperCase();
    const s = Number($('ssid').value);
    $('call').value = base ? (s ? `${base}-${s}` : base) : '';
    $('call').dispatchEvent(new Event('input'));
  };
  $('callBase').addEventListener('input', joinCall);
  $('ssid').addEventListener('change', joinCall);
  for (const k of ['call', 'path', 'src', 'sym', 'comment', 'txd']) {
    $(k).value = load(k, $(k).value);
    $(k).addEventListener(k === 'call' || k === 'comment' ? 'input' : 'change', () => { save(k, $(k).value); preview(); });
  }
  // 「この位置情報を保存」は廃止（2026-12-19）。前の版で保存していた位置は、登録地点が空いていれば 1 番に移してから消す
  if (load('keepPos', '') === '1' && load('lat', '') !== '' && load('lon', '') !== '') {
    const free = Array.from({ length: PLACE_N }, (_, i) => i).find((i) => !loadPlace(i));
    if (free != null) save(`place.${free}`, JSON.stringify({ name: L('保存していた位置', 'Saved position'), lat: load('lat', ''), lon: load('lon', '') }));
  }
  ['lat', 'lon', 'keepPos'].forEach(forget);
  for (const k of ['lat', 'lon']) $(k).addEventListener('input', () => { forget('placeCur'); preview(); });
  // 登録地点。取得元が「下の緯度・経度」なら、最後に選んだ登録地点を入れておく
  showPlaces();
  if ($('src').value === 'fixed' && load('placeCur', '') !== '' && loadPlace(Number(load('placeCur', '')))) {
    const p = loadPlace(Number(load('placeCur', '')));
    $('lat').value = p.lat; $('lon').value = p.lon;
  }
  $('posBtn').addEventListener('click', async () => {
    $('posNote').textContent = L('取得しています…', 'Getting position…');
    const p = await readPosition();
    if (p.err) { $('posNote').textContent = p.err; return; }
    showPosition(p);
    $('posNote').textContent = p.note;
    preview();
  });
  preview();

  // 4. 送り方
  $('kind').value = load('kind', $('kind').value);
  showRepList();
  $('repLoad').addEventListener('click', () => $('repFile').click());
  $('repFile').addEventListener('change', async () => {
    const f = $('repFile').files[0];
    $('repFile').value = '';   // 同じファイルをもう一度選べるように
    if (f) await loadRepFile(f);
  });
  $('repClear').addEventListener('click', () => {
    if (!confirm(L('読み込んだレピーターリストを、この端末から消しますか？', 'Remove the loaded repeater list from this device?'))) return;
    forget('repList');
    repBook = null;
    $('repNear').textContent = '';
    showRepList();
  });
  // 前の版のチェック（autoTune）を外していた人は「切り替えない」に
  $('tuneMode').value = load('tuneMode', load('autoTune', '1') === '0' ? 'off' : 'swap');
  const showKind = () => { $('dprsBox').hidden = !isDprs(); preview(); };
  $('kind').addEventListener('change', () => { save('kind', $('kind').value); showKind(); clearTxFail(); });
  $('rep').addEventListener('change', () => { save('rep', $('rep').value); clearTxFail(); });
  for (const k of ['now', 'msg']) $(`${k}ToAprs`).addEventListener('click', () => switchToAprs(k));
  $('repAck').checked = load('repAck', '0') === '1';
  $('repAck').addEventListener('change', () => save('repAck', $('repAck').checked ? '1' : '0'));
  $('nearBtn').addEventListener('click', async () => {
    $('repNear').textContent = L('位置を読んでいます…', 'Reading position…');
    const p = await readPosition();
    if (p.err) { $('repNear').textContent = p.err; return; }
    showPosition(p);
    const near = pickNearRepeater(p.lat, p.lon);
    if (near) log(L(`近いレピーターを選びました: ${near.rep.id} ${near.rep.name}（約 ${near.km.toFixed(0)} km）`, `Selected the nearest repeater: ${near.rep.id} ${near.rep.name} (about ${near.km.toFixed(0)} km)`));
  });
  $('tuneMode').addEventListener('change', () => {
    save('tuneMode', $('tuneMode').value);
    clearTxFail();
    fixErrAt = 0; fixLastErr = '';
    if ($('tuneMode').value === 'fix') log(L(`${aprsMhz()} MHz・FM-D に固定します（ダイヤルなどを動かしても約 1 秒で戻します）`, `Locking to ${aprsMhz()} MHz FM-D (returns within about 1 s if the dial etc. is moved)`));
  });
  // APRS の周波数（一覧か、その他は欄に MHz）
  { const v = load('aprsMhz', '144.660');
    if ([...$('aprsFreq').options].some((o) => o.value === v)) $('aprsFreq').value = v;
    else { $('aprsFreq').value = 'other'; $('aprsFreqOther').value = v; } }
  const showAprsFreq = () => { $('aprsFreqOther').hidden = $('aprsFreq').value !== 'other'; };
  showAprsFreq();
  const aprsFreqChanged = () => {
    showAprsFreq();
    clearTxFail();
    fixErrAt = 0; fixLastErr = '';
    const hz = aprsHz();
    if (hz == null) { if ($('aprsFreq').value !== 'other' || $('aprsFreqOther').value.trim()) log(APRS_FREQ_ERR()); return; }
    save('aprsMhz', aprsMhz());
    log(L(`APRS の周波数を ${aprsMhz()} MHz にしました`, `APRS frequency set to ${aprsMhz()} MHz`));
    if (radio.connected) refreshFreq();
  };
  $('aprsFreq').addEventListener('change', () => { aprsFreqChanged(); if ($('aprsFreq').value === 'other') $('aprsFreqOther').focus(); });
  $('aprsFreqOther').addEventListener('change', aprsFreqChanged);
  setInterval(fixTick, 1000);
  $('dvBtn').disabled = !hasSerial && !hasUsb;
  $('dvBtn').addEventListener('click', async () => {
    if (dvPort.connected) { await dvPort.close(); return; }
    try {
      if (useUsb()) await dvPort.openUsb(dvBaud(), true);
      else await dvPort.open(dvBaud());
      log(L('DV データの COM に接続しました', 'Connected to the DV data COM port'));
      clearTxFail();
    } catch (e) { log(L(`DV データの COM に接続できませんでした（${e.message}）`, `Could not connect to the DV data COM port (${e.message})`)); await dvPort.close(); }
    setDvUi();
  });
  showKind();

  // 5. 送信
  $('txOk').addEventListener('change', () => {
    updateButtons();
  });
  $('nowBtn').addEventListener('click', async () => {
    const dprs = isDprs();
    txFail.now = null;
    if (!await sendOnce()) {
      txFail.now = lastFail;
      showTxInfo();
      return;
    }
    log(L('位置情報を送信しました', 'Sent position'));
    $('state').textContent = dprs && lastRep ? L(`送信しました・${REP_MARK[lastRep.mark]}`, `Sent, ${REP_MARK[lastRep.mark]}`) : L('送信しました', 'Sent');
  });
  // メッセージ（To・Message）とスポットの文
  $('msgTo').value = load('msgTo', 'APRS2SOTA');
  $('msgTo').addEventListener('input', () => save('msgTo', $('msgTo').value));
  const selfOpt = () => { const c = myCall(); $('msgToList').replaceChildren(new Option('', 'APRS2SOTA'), ...(c ? [new Option('', c)] : [])); };
  selfOpt();
  $('call').addEventListener('input', selfOpt);
  joinCall();   // 読み込んだコールサイン・SSID から #call を作る（見本の文・To の候補も作り直す）
  showTpls();
  // 受信メッセージの表示（自分あてのみ／すべて）
  $('talkView').value = ['all', 'each'].includes(load('talkView', 'mine')) ? load('talkView', 'mine') : 'mine';
  $('talkView').addEventListener('change', () => { save('talkView', $('talkView').value); showTalk(); });
  $('msgTestBtn').addEventListener('click', () => {
    if (!myCall()) { $('msgState').textContent = L('基本設定にコールサインを入力してください', 'Enter your callsign in Basic settings'); return; }
    fillMessage(myCall(), `TEST ${new Date().toISOString().slice(11, 16).replace(':', '')}z`);
  });
  $('msgSendBtn').addEventListener('click', msgSend);

  // 1〜3 の開け閉めを覚える（初めは開いている）
  for (const d of document.querySelectorAll('details.sec')) {
    d.open = load(`open.${d.id}`, '1') === '1';
    d.addEventListener('toggle', () => save(`open.${d.id}`, d.open ? '1' : '0'));
  }

  // ページを閉じるときに送信中なら受信に戻す
  window.addEventListener('pagehide', () => { if (txing) radio.pttOffNow(); });
  updateButtons();
}

init();

// インストール・オフライン対応（sw.js）。このページのファイルを端末に取っておくだけで、外へは何も送らない。
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw:', e));
}

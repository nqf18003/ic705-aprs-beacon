// IC-705 USB の確かめ（WebUSB）。機器の中身を表示し、CI-V の「周波数を読む」を 1 回だけ送る。
// 外へは何も送らない。機器の製造番号は表示しない。
'use strict';

const $ = (id) => document.getElementById(id);
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');
const hex = (arr) => Array.from(arr, hex2).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(msg) {
  const el = $('log');
  const t = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  el.textContent += `${t} ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}

const CLASS_NAME = {
  0x01: '音声（Audio）', 0x02: 'CDC 通信（シリアルの制御）', 0x03: 'HID', 0x08: '大容量記憶', 0x09: 'ハブ',
  0x0A: 'CDC データ（シリアルのデータ）', 0x0E: '映像', 0xE0: 'ワイヤレス', 0xEF: 'いろいろ', 0xFF: 'メーカー独自',
};
const VENDOR_NAME = { 0x0C26: 'Icom', 0x10C4: 'Silicon Labs（CP210x）', 0x0403: 'FTDI', 0x067B: 'Prolific', 0x1A86: 'WCH（CH340 など）' };

let dev = null;
let summary = '';

function describe(d) {
  const lines = [];
  lines.push(`機器: ${d.manufacturerName || '?'} / ${d.productName || '?'}`);
  lines.push(`VID:PID = ${hex4(d.vendorId)}:${hex4(d.productId)}（${VENDOR_NAME[d.vendorId] || '不明なメーカー'}）`);
  lines.push(`USB ${d.usbVersionMajor}.${d.usbVersionMinor}、機器のクラス ${hex2(d.deviceClass)}/${hex2(d.deviceSubclass)}/${hex2(d.deviceProtocol)}`);
  for (const c of d.configurations) {
    lines.push(`構成 ${c.configurationValue}${c.configurationName ? `（${c.configurationName}）` : ''}`);
    for (const ifc of c.interfaces) {
      for (const alt of ifc.alternates) {
        const cls = CLASS_NAME[alt.interfaceClass] || '?';
        lines.push(`  口 ${ifc.interfaceNumber}${ifc.alternates.length > 1 ? ` 代替 ${alt.alternateSetting}` : ''}: クラス ${hex2(alt.interfaceClass)}/${hex2(alt.interfaceSubclass)}/${hex2(alt.interfaceProtocol)} ${cls}${alt.interfaceName ? ` 「${alt.interfaceName}」` : ''}`);
        for (const ep of alt.endpoints) {
          lines.push(`    端点 ${ep.endpointNumber} ${ep.direction === 'in' ? '入' : '出'} ${ep.type} ${ep.packetSize} バイト`);
        }
      }
    }
  }
  lines.push(`見立て: ${guess(d)}`);
  return lines.join('\n');
}

function alts(d) {
  const c = d.configuration || d.configurations[0];
  return c ? c.interfaces.map((i) => ({ num: i.interfaceNumber, alt: i.alternates[0] })) : [];
}

function guess(d) {
  const list = alts(d);
  const cdcData = list.filter((x) => x.alt.interfaceClass === 0x0A).length;
  const vendor = list.filter((x) => x.alt.interfaceClass === 0xFF && x.alt.endpoints.some((e) => e.type === 'bulk')).length;
  if (cdcData) return `CDC-ACM 型のシリアルが ${cdcData} 個（WebUSB で動かせる見込みが高い）`;
  if (d.vendorId === 0x10C4 || (vendor && d.vendorId === 0x0C26)) return `メーカー独自の口が ${vendor} 個（CP210x 型かもしれない）`;
  if (vendor) return `メーカー独自の口が ${vendor} 個（話しかけ方の種類が分からない）`;
  return 'シリアルらしい口が見つからない';
}

// 周波数を読むのに使える口（入と出の bulk を両方持つもの）
function serialPorts(d) {
  return alts(d).filter((x) => x.alt.endpoints.some((e) => e.type === 'bulk' && e.direction === 'in')
    && x.alt.endpoints.some((e) => e.type === 'bulk' && e.direction === 'out'));
}

// CDC のデータ口に対応する制御口（ひとつ前の番号のクラス 02）
function cdcControlFor(d, dataNum) {
  const list = alts(d);
  const ctl = list.filter((x) => x.alt.interfaceClass === 0x02 && x.num < dataNum).pop();
  return ctl ? ctl.num : null;
}

function fillPorts() {
  const sel = $('ifc');
  sel.innerHTML = '';
  for (const p of serialPorts(dev)) {
    const o = document.createElement('option');
    o.value = p.num;
    o.textContent = `口 ${p.num}（${CLASS_NAME[p.alt.interfaceClass] || hex2(p.alt.interfaceClass)}）`;
    sel.appendChild(o);
  }
  $('readBtn').disabled = sel.options.length === 0;
  if (!sel.options.length) log('周波数を読める口（bulk の入と出）が見つかりません。');
}

async function pick(all) {
  if (!('usb' in navigator)) { log('このブラウザーでは WebUSB が使えません（Chrome・Edge で開いてください）。'); return; }
  const filters = all ? [] : [{ vendorId: 0x0C26 }, { vendorId: 0x10C4 }, { vendorId: 0x0403 }];
  try {
    if (dev && dev.opened) await dev.close().catch(() => {});
    dev = await navigator.usb.requestDevice({ filters });
  } catch (e) {
    log(`選びませんでした（${e.name}: ${e.message}）`);
    return;
  }
  summary = describe(dev);
  $('info').textContent = summary;
  $('copyBtn').disabled = false;
  log(`選んだ: ${hex4(dev.vendorId)}:${hex4(dev.productId)} ${dev.productName || ''}`);
  fillPorts();
}

async function ctrlOut(req, value, index, data, type = 'vendor') {
  const r = await dev.controlTransferOut({ requestType: type, recipient: 'interface', request: req, value, index }, data);
  if (r.status !== 'ok') throw new Error(`制御の送信 ${hex2(req)} が ${r.status}`);
}

async function setup(kind, num, baud) {
  if (kind === 'cp210x') {
    await ctrlOut(0x00, 0x0001, num);                 // IFC_ENABLE
    const b = new ArrayBuffer(4); new DataView(b).setUint32(0, baud, true);
    await ctrlOut(0x1E, 0, num, b);                   // SET_BAUDRATE
    await ctrlOut(0x03, 0x0800, num);                 // SET_LINE_CTL 8N1
    await ctrlOut(0x07, 0x0300, num);                 // SET_MHS DTR・RTS を OFF
    log(`CP210x 型として口 ${num} を ${baud} bps・DTR/RTS OFF にしました`);
  } else if (kind === 'cdc') {
    const ctl = cdcControlFor(dev, num);
    const idx = ctl == null ? num : ctl;
    const b = new ArrayBuffer(7); const v = new DataView(b);
    v.setUint32(0, baud, true); v.setUint8(4, 0); v.setUint8(5, 0); v.setUint8(6, 8);
    await ctrlOut(0x20, 0, idx, b, 'class');          // SET_LINE_CODING
    await ctrlOut(0x22, 0x0000, idx, undefined, 'class'); // SET_CONTROL_LINE_STATE DTR・RTS を OFF
    log(`CDC-ACM 型として（制御口 ${idx}）${baud} bps・DTR/RTS OFF にしました`);
  } else {
    log('設定はせずに送ります');
  }
}

function decodeFreq(bytes, addr) {
  // FE FE E0 <addr> 03 <5 バイト BCD> FD（返事）、または FE FE 00 <addr> 00 …（ダイヤルを回したときの本体からの知らせ）
  for (let i = 0; i + 10 < bytes.length; i++) {
    if (bytes[i] === 0xFE && bytes[i + 1] === 0xFE && (bytes[i + 2] === 0xE0 || bytes[i + 2] === 0x00) && bytes[i + 3] === addr
      && (bytes[i + 4] === 0x03 || bytes[i + 4] === 0x00) && bytes[i + 10] === 0xFD) {
      let hz = 0;
      for (let k = 4; k >= 0; k--) {
        const b = bytes[i + 5 + k];
        hz = hz * 100 + (b >> 4) * 10 + (b & 0x0F);
      }
      return hz;
    }
  }
  return null;
}

async function readFreq() {
  const num = Number($('ifc').value);
  const baud = Number($('baud').value);
  const addr = parseInt($('addr').value, 16);
  if (!(addr >= 0 && addr <= 0xFF)) { log('CI-V アドレスがおかしいです'); return; }
  const port = serialPorts(dev).find((p) => p.num === num);
  if (!port) return;
  let kind = $('kind').value;
  if (kind === 'auto') kind = port.alt.interfaceClass === 0x0A ? 'cdc' : (port.alt.interfaceClass === 0xFF ? 'cp210x' : 'raw');
  const epIn = port.alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in');
  const epOut = port.alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out');
  $('readBtn').disabled = true;
  const claimed = [];
  try {
    if (!dev.opened) await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(dev.configurations[0].configurationValue);
    const toClaim = [num];
    if (kind === 'cdc') { const c = cdcControlFor(dev, num); if (c != null) toClaim.unshift(c); }
    for (const n of toClaim) {
      try { await dev.claimInterface(n); claimed.push(n); log(`口 ${n} を使えるようにしました`); }
      catch (e) { throw new Error(`口 ${n} を使えません（${e.name}: ${e.message}）。ほかのアプリが使っているか、パソコンならドライバーが使っています`); }
    }
    await setup(kind, num, baud);
    const cmd = new Uint8Array([0xFE, 0xFE, addr, 0xE0, 0x03, 0xFD]);
    await dev.transferOut(epOut.endpointNumber, cmd);
    log(`送った: ${hex(cmd)}`);
    const got = [];
    const end = Date.now() + 1500;
    let hz = null;
    let pending = null; // 読み取りは同時に 1 つだけ（時間切れのあとも同じものを待ち続ける）
    while (Date.now() < end && hz == null) {
      if (!pending) pending = dev.transferIn(epIn.endpointNumber, epIn.packetSize || 64);
      const r = await Promise.race([pending, sleep(300).then(() => null)]);
      if (r) pending = null;
      if (r && r.data && r.data.byteLength) {
        const b = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
        got.push(...b);
        log(`受けた: ${hex(b)}`);
        hz = decodeFreq(got, addr);
      }
    }
    if (hz != null) {
      $('freq').textContent = `${(hz / 1e6).toFixed(6)} MHz`;
      log(`周波数が読めました: ${(hz / 1e6).toFixed(6)} MHz（話しかけ方 ${kind}、口 ${num}、${baud} bps）`);
    } else {
      log(got.length ? '返事は来ましたが周波数の形ではありません' : '返事がありません（口・話しかけ方・アドレスを変えて試してください）');
    }
  } catch (e) {
    log(`だめでした: ${e.message}`);
  } finally {
    // 読み取りが残っていても閉じれば止まる
    for (const n of claimed) await dev.releaseInterface(n).catch(() => {});
    await dev.close().catch(() => {});
    $('readBtn').disabled = false;
  }
}

$('pickBtn').addEventListener('click', () => pick(false));
$('pickAllBtn').addEventListener('click', () => pick(true));
$('readBtn').addEventListener('click', readFreq);
$('copyBtn').addEventListener('click', async () => {
  const text = `${summary}\n--- 記録 ---\n${$('log').textContent}`;
  try { await navigator.clipboard.writeText(text); log('結果を写しました。チャットに貼り付けてください。'); }
  catch (e) { log(`写せませんでした（${e.name}）。画面の文字を長押しで選んでください。`); }
});

$('envNote').textContent = 'usb' in navigator
  ? 'このブラウザーは WebUSB が使えます。'
  : 'このブラウザーでは WebUSB が使えません（Android・パソコンの Chrome で開いてください）。';
navigator.usb && navigator.usb.addEventListener('disconnect', (e) => { if (e.device === dev) log('機器が抜かれました'); });

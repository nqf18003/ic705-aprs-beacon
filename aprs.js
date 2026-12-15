// APRS の文を作り、AFSK（1200 bps、1200 Hz / 2200 Hz）の音にする部分。画面にはさわらない（node の試験からも使う）。
'use strict';

const AFSK_BAUD = 1200;
const MARK_HZ = 1200;   // 1
const SPACE_HZ = 2200;  // 0
const DEST_CALL = 'APZ705';   // あて先（APZ で始まるのは「試作のソフト」の決まり）

// AX.25 の FCS（CRC-16/X-25。"123456789" → 0x906E）
function crc16x25(bytes) {
  let crc = 0xFFFF;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc & 1) ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return (~crc) & 0xFFFF;
}

// "JA1ABC-7" → { call: 'JA1ABC', ssid: 7 }。形がおかしければ null
function parseCall(s) {
  const m = /^([A-Z0-9]{1,6})(?:-(\d{1,2}))?$/.exec(String(s).trim().toUpperCase());
  if (!m) return null;
  const ssid = m[2] ? Number(m[2]) : 0;
  if (ssid > 15) return null;
  return { call: m[1], ssid };
}

function callText(a) { return a.ssid ? `${a.call}-${a.ssid}` : a.call; }

// アドレス 7 バイト（文字は 1 ビット左へ、最後のバイトに SSID・C ビット・終わりの印）
function addrBytes(a, last, cbit) {
  const out = [];
  const c = a.call.padEnd(6, ' ');
  for (let i = 0; i < 6; i++) out.push(c.charCodeAt(i) << 1);
  out.push((cbit ? 0x80 : 0) | 0x60 | (a.ssid << 1) | (last ? 1 : 0));
  return out;
}

// 緯度・経度（10 進の度）→ APRS の形（例 3539.12N / 13945.67E）
function aprsLat(lat) {
  const h = lat >= 0 ? 'N' : 'S';
  lat = Math.abs(lat);
  let d = Math.floor(lat);
  let m = ((lat - d) * 60).toFixed(2);
  if (m === '60.00') { d += 1; m = '0.00'; }
  return String(d).padStart(2, '0') + m.padStart(5, '0') + h;
}
function aprsLon(lon) {
  const h = lon >= 0 ? 'E' : 'W';
  lon = Math.abs(lon);
  let d = Math.floor(lon);
  let m = ((lon - d) * 60).toFixed(2);
  if (m === '60.00') { d += 1; m = '0.00'; }
  return String(d).padStart(3, '0') + m.padStart(5, '0') + h;
}

// 位置の文（時刻なし・メッセージなしの '!'）。symbol は 2 文字（表 + 記号。例 '/>'）
function positionInfo(lat, lon, symbol, comment) {
  return `!${aprsLat(lat)}${symbol[0]}${aprsLon(lon)}${symbol[1]}${comment || ''}`;
}

// メッセージの文（APRS101 の 14 章）。あて先は 9 文字にそろえる。msgNo を付けると {番号（返事 ack を求める印）
function messageInfo(addressee, text, msgNo) {
  return `:${String(addressee).toUpperCase().padEnd(9, ' ').slice(0, 9)}:${text}${msgNo ? `{${msgNo}` : ''}`;
}

// APRS2SOTA（APRS のメッセージで SOTAwatch にスポットを出す）の本文: 山の番号 周波数(MHz) モード [コメント]
// 例 JA/WK-001 433.500 FM QRV now。おかしければ { err }
function sotaSpotText(ref, mhz, mode, comment) {
  ref = String(ref).trim().toUpperCase();
  if (!/^[A-Z0-9]{1,4}\/[A-Z0-9]{2}-\d{3}$/.test(ref)) return { err: '山の番号の形がちがいます（例 JA/WK-001）' };
  const f = Number(mhz);
  if (!(f > 0.1 && f < 300000)) return { err: '周波数を MHz で入れてください（例 7.032・433.500）' };
  mode = String(mode).trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(mode)) return { err: 'モードを選んでください' };
  comment = String(comment || '').trim();
  if (!/^[\x20-\x7E]*$/.test(comment) || /[|~{]/.test(comment)) return { err: 'スポットのコメントは半角の英数字だけ（| ~ { は使えません）' };
  const text = `${ref} ${String(mhz).trim()} ${mode}${comment ? ' ' + comment : ''}`;
  if (text.length > 62) return { err: `スポットの文が長すぎます（${text.length} 文字。62 文字まで）` };
  return { text };
}

// AX.25 の UI フレーム（FCS 付き）。src・path は parseCall の形
function buildFrame(src, path, info) {
  const dest = { call: DEST_CALL, ssid: 0 };
  const all = [dest, src, ...path];
  const bytes = [];
  all.forEach((a, i) => bytes.push(...addrBytes(a, i === all.length - 1, i === 0)));
  bytes.push(0x03, 0xF0);
  for (const ch of info) bytes.push(ch.charCodeAt(0) & 0x7F);
  const fcs = crc16x25(bytes);
  bytes.push(fcs & 0xFF, fcs >> 8);
  return bytes;
}

// 人が読む形（TNC2 の形）。例 JA1ABC-7>APZ705,WIDE1-1:!3539.12N/13945.67E>test
function monitorText(src, path, info) {
  return `${callText(src)}>${[DEST_CALL, ...path.map(callText)].join(',')}:${info}`;
}

// フラグ（0x7E）→ ビット列。データはビットの詰め物（1 が 5 つ続いたら 0）をする。下位ビットから送る
function frameToBits(frame, preFlags, postFlags) {
  const bits = [];
  const flag = () => { for (let i = 0; i < 8; i++) bits.push((0x7E >> i) & 1); };
  for (let i = 0; i < preFlags; i++) flag();
  let ones = 0;
  for (const b of frame) {
    for (let i = 0; i < 8; i++) {
      const bit = (b >> i) & 1;
      bits.push(bit);
      if (bit) { if (++ones === 5) { bits.push(0); ones = 0; } } else ones = 0;
    }
  }
  for (let i = 0; i < postFlags; i++) flag();
  return bits;
}

// ビット列 → 音（NRZI: 0 で音を切り替え、1 でそのまま。位相はつなげる）。最初と最後は 5 ms でなめらかに
function bitsToAfsk(bits, rate) {
  const spb = rate / AFSK_BAUD;
  const n = Math.round(bits.length * spb);
  const out = new Float32Array(n);
  let tone = MARK_HZ, phase = 0, idx = 0;
  for (let k = 0; k < bits.length; k++) {
    if (bits[k] === 0) tone = (tone === MARK_HZ) ? SPACE_HZ : MARK_HZ;
    const end = Math.round((k + 1) * spb);
    const inc = 2 * Math.PI * tone / rate;
    for (; idx < end; idx++) {
      out[idx] = Math.sin(phase);
      phase += inc;
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    }
  }
  fade(out, rate);
  return out;
}

// 1 つの高さの音
function toneSamples(hz, sec, rate) {
  const n = Math.round(sec * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * hz * i / rate);
  fade(out, rate);
  return out;
}

// フラグだけの音（APRS の出だしと同じ音）
function flagSamples(sec, rate) {
  const flags = Math.max(1, Math.round(sec * AFSK_BAUD / 8));
  return bitsToAfsk(frameToBits([], flags, 0), rate);
}

function fade(out, rate) {
  const f = Math.min(Math.round(rate * 0.005), Math.floor(out.length / 2));
  for (let i = 0; i < f; i++) { const g = i / f; out[i] *= g; out[out.length - 1 - i] *= g; }
}

// 16 ビット・1 チャンネルの WAV
function toWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return buf;
}

// D-PRS（D-STAR の遅いデータに載せる APRS の文）。AE5PL の D-PRS の決まり:
// $$CRCxxxx,SRC>DEST,DSTAR*:中身\r 。CRC はカンマの後ろから最後の CR までを CRC-16/X-25 で、大文字 4 桁
function dprsLine(src, info, dest = DEST_CALL) {
  const body = `${callText(src)}>${dest},DSTAR*:${info}\r`;
  const crc = crc16x25([...body].map((c) => c.charCodeAt(0)));
  return `$$CRC${crc.toString(16).toUpperCase().padStart(4, '0')},${body}`;
}

const APRS = { AFSK_BAUD, MARK_HZ, SPACE_HZ, DEST_CALL, crc16x25, parseCall, callText, aprsLat, aprsLon, positionInfo,
  buildFrame, monitorText, dprsLine, messageInfo, sotaSpotText, frameToBits, bitsToAfsk, toneSamples, flagSamples, toWav };
if (typeof module !== 'undefined') module.exports = APRS;

// 無線機から書き出したレピーターリスト（CSV）を読む。画面にも通信にもさわらない（2026-12-23）。
// IC-705: SET > SD Card > Import/Export > Export で書き出したもの。一覧はこのページに入れて配らず、使う人が自分のファイルを読み込む。
// 列は見出しの名前で探す（並びや列の数が違ってもよい）。区切りは , か ;（; のときは小数点が , のことがある。無線機の CSV Format の設定）
'use strict';
const RepList = (() => {
  const NEED = ['repeater call sign', 'frequency', 'dup', 'offset', 'mode'];
  // 144 MHz 帯・430 MHz 帯だけ（受ける周波数と送る周波数の両方）。1200 MHz などは IC-705 で出られない
  const inBand = (hz) => (hz >= 144e6 && hz <= 148e6) || (hz >= 420e6 && hz <= 450e6);

  // 日本の無線機は Shift_JIS、ほかは UTF-8 か英数字だけ
  function decode(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { return new TextDecoder('shift_jis').decode(buf); }
  }

  function rows(text, sep) {
    const out = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else q = false;
      } else if (c === '"' && cell === '') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); out.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); out.push(row); }
    return out;
  }

  const num = (s) => { const t = (s || '').trim().replace(',', '.'); return /^[+-]?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN; };
  // コールサインは 8 文字（7 文字目までが局、8 文字目がモジュール A・B・C・G）。途中の空白に意味があるので詰めない
  const call8 = (s) => { const t = (s || '').toUpperCase().trimEnd(); return /^[A-Z0-9][A-Z0-9/ ]{6}[A-Z]$/.test(t) ? t : null; };

  // { list, bad } か { err: 'format' | 'empty', bad }。list の 1 局:
  // { id: 'JX0AAA A', gw: 'JX0AAA G' か '', name, sub, area, hz, shift: '-' か '+', off（Hz）, lat, lon（分からなければ null）}
  // 採らないもの: FM・DUP なし・無線機で「使わない」にした局（RPT1USE が NO。1200 MHz や海外の局はふつうこれ）・帯域の外。
  // bad は、採るはずの局なのに値が読めなかった行の数
  function parse(text) {
    const first = text.split(/[\r\n]/, 1)[0];
    const all = rows(text, first.includes(';') ? ';' : ',');
    const head = (all.shift() || []).map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase());
    if (NEED.some((n) => !head.includes(n))) return { err: 'format', bad: 0 };
    const list = [], seen = new Set();
    let bad = 0;
    for (const r of all) {
      const v = (n) => { const i = head.indexOf(n); return i < 0 ? '' : (r[i] || '').trim(); };
      if (v('mode').toUpperCase() !== 'DV' || v('rpt1use').toUpperCase() === 'NO') continue;
      const dup = v('dup').toUpperCase();
      if (dup === 'OFF') continue;
      const id = call8(v('repeater call sign')), gwText = v('gateway call sign'), gw = gwText ? call8(gwText) : '';
      const hz = Math.round(num(v('frequency')) * 1e6), off = Math.round(num(v('offset')) * 1e6);
      const shift = dup === 'DUP-' ? '-' : dup === 'DUP+' ? '+' : null;
      if (!id || gw === null || !shift || !(hz > 0) || !(off > 0)) { bad++; continue; }
      if (!inBand(hz) || !inBand(shift === '-' ? hz - off : hz + off)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const lat = num(v('latitude')), lon = num(v('longitude'));
      const pos = v('position').toLowerCase() !== 'none' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
      list.push({ id, gw, name: v('name'), sub: v('sub name'), area: v('group name'), hz, shift, off, lat: pos ? lat : null, lon: pos ? lon : null });
    }
    return list.length ? { list, bad } : { err: 'empty', bad };
  }

  // 439.49・145.5875 のように、小数点の下を 2〜4 けたで
  const mhz = (hz) => (hz / 1e6).toFixed(4).replace(/0{1,2}$/, '');
  return { decode, parse, mhz };
})();
if (typeof module !== 'undefined') module.exports = RepList;

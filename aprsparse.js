// 受信した APRS の中身（位置・Mic-E・気象・状態・オブジェクト）を読み解く。画面にはさわらない（2026-12-19）
// 書き方は APRS Protocol Reference 1.0.1（と 1.1・1.2 の追記）に合わせた。単位は km/h・m・℃・m/s・mm・hPa に直す。
'use strict';

(function (root) {
  // 画面の言葉（日本語・英語）。i18n.js が無いとき（node の試験など）は日本語
  const L = typeof root.L === 'function' ? root.L : (ja) => ja;
  const KT = 1.852, FT = 0.3048, MPH = 0.44704, IN100 = 0.254;

  // ---- 記号 → 絵文字と種類（aprs.fi の絵の代わり。主なものだけ。ないものは 📍） ----
  // 主表（/）
  const PRIMARY = {
    '!': ['🚔', L('警察', 'Police')], '#': ['🔁', L('デジピーター', 'Digipeater')], '$': ['☎️', L('電話', 'Phone')], '&': ['📶', L('ゲートウェイ', 'Gateway')],
    "'": ['✈️', L('小型機', 'Small aircraft')], '*': ['🛷', L('スノーモービル', 'Snowmobile')], '+': ['➕', L('赤十字', 'Red Cross')], '-': ['🏠', L('固定局', 'Home station')],
    ';': ['⛺', L('キャンプ', 'Camp')], '<': ['🏍️', L('バイク', 'Motorcycle')], '=': ['🚆', L('列車', 'Train')], '>': ['🚗', L('車', 'Car')],
    'E': ['👁️', L('観測', 'Observation')], 'H': ['🏨', L('ホテル', 'Hotel')], 'K': ['🏫', L('学校', 'School')], 'O': ['🎈', L('気球', 'Balloon')],
    'P': ['🚓', L('パトカー', 'Police car')], 'R': ['🚌', L('キャンピングカー', 'RV')], 'U': ['🚌', L('バス', 'Bus')], 'X': ['🚁', L('ヘリ', 'Helicopter')],
    'Y': ['⛵', L('ヨット', 'Yacht')], '[': ['🚶', L('人', 'Person')], '^': ['✈️', L('飛行機', 'Aircraft')], '_': ['🌡️', L('気象局', 'Weather station')],
    'a': ['🚑', L('救急車', 'Ambulance')], 'b': ['🚲', L('自転車', 'Bicycle')], 'e': ['🐎', L('馬', 'Horse')], 'f': ['🚒', L('消防車', 'Fire truck')],
    'g': ['🪂', L('グライダー', 'Glider')], 'h': ['🏥', L('病院', 'Hospital')], 'j': ['🚙', L('ジープ', 'Jeep')], 'k': ['🚚', L('トラック', 'Truck')],
    'l': ['💻', L('パソコン', 'Computer')], 'n': ['📍', L('ノード', 'Node')], 'p': ['🐕', L('犬', 'Dog')], 'r': ['📡', L('アンテナ', 'Antenna')],
    's': ['🚢', L('船', 'Ship')], 'u': ['🚚', L('トラック', 'Truck')], 'v': ['🚐', L('バン', 'Van')], 'x': ['🖥️', L('パソコン', 'Computer')],
    'y': ['🏠', L('固定局', 'Home station')], '/': ['🔴', L('点', 'Dot')], '.': ['❓', L('不明', 'Unknown')],
  };
  // 副表（\ と重ね文字 0-9・A-Z）
  const ALTERNATE = {
    '#': ['🔁', L('デジピーター', 'Digipeater')], '&': ['📶', L('ゲートウェイ', 'Gateway')], '-': ['🏠', L('固定局', 'Home station')], '>': ['🚗', L('車', 'Car')],
    '^': ['✈️', L('飛行機', 'Aircraft')], '_': ['🌡️', L('気象局', 'Weather station')], '*': ['❄️', L('雪', 'Snow')], ':': ['🌫️', L('霧', 'Fog')],
    'O': ['🚀', L('ロケット', 'Rocket')], 'T': ['⛈️', L('雷雨', 'Thunderstorm')], 'k': ['🚙', L('車', 'Car')], 'n': ['🔺', L('目印', 'Marker')],
    's': ['🚢', L('船', 'Ship')], 'u': ['🚚', L('トラック', 'Truck')], 'v': ['🚐', L('バン', 'Van')], 'w': ['🌊', L('浸水', 'Flooding')],
    'a': ['📻', 'ARES'], 'D': ['📻', 'D-STAR'], 'r': ['🚻', L('トイレ', 'Restroom')], '[': ['☁️', L('雲', 'Cloudy')],
    'j': ['🚧', L('工事', 'Construction')], 'h': ['🏪', L('店', 'Shop')], 'R': ['🍴', L('食堂', 'Restaurant')], 'L': ['💡', L('灯台', 'Lighthouse')],
  };
  function symbolInfo(table, code) {
    if (!table || !code) return { emoji: '📍', label: '' };
    const t = table === '/' ? PRIMARY : ALTERNATE;
    const [emoji, label] = t[code] || ['📍', ''];
    // 重ね文字（I = iGate、D = D-STAR など）
    const over = table !== '/' && table !== '\\' ? table : '';
    let lab = label;
    if (code === '&' && over === 'I') lab = 'iGate';
    else if (code === '&' && over === 'D') lab = 'D-STAR';
    else if (code === '#' && over) lab = L(`デジピーター（${over}）`, `Digipeater (${over})`);
    return { emoji, label: lab, overlay: over };
  }

  // ---- 部品 ----
  const num = (s) => (s && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null);

  // 頭の気象の並び（g005t046r000…）だけを取り出す（あとの文の文字を取り違えないように）
  const weatherBlock = (s) => (/^(?:[cgstrpPhbLl#]-?[\d. ]{2,5})+/.exec(s) || [''])[0];

  // 気象の並び（c・s・g・t・r・p・P・h・b）。数字でないもの（... や空白）は無し。
  // s が風速（mph）なのは、頭の「c 風向 s 風速」だけ。あとの s は 24 時間の雪（インチ）なので読まない
  function parseWeather(w, out) {
    const wx = out || {};
    const get = (re) => { const m = re.exec(w); return m ? Number(m[1]) : null; };
    const dir = get(/^c(\d{3})/), sp = get(/^c[\d. ]{3}s(\d{3})/), gu = get(/g(\d{3})/), tf = get(/t(-?\d{2,3})/);
    const r1 = get(/r(\d{3})/), r24 = get(/p(\d{3})/), rm = get(/P(\d{3})/), hu = get(/h(\d{2})/), ba = get(/b(\d{5})/);
    if (dir != null) wx.windDir = dir;
    if (sp != null) wx.wind = +(sp * MPH).toFixed(1);
    if (gu != null) wx.gust = +(gu * MPH).toFixed(1);
    if (tf != null) wx.temp = +((tf - 32) * 5 / 9).toFixed(1);
    if (r1 != null) wx.rain1h = +(r1 * IN100).toFixed(1);
    if (r24 != null) wx.rain24h = +(r24 * IN100).toFixed(1);
    if (rm != null) wx.rainToday = +(rm * IN100).toFixed(1);
    if (hu != null) wx.humidity = hu === 0 ? 100 : hu;
    if (ba != null) wx.pressure = +(ba / 10).toFixed(1);
    return Object.keys(wx).length ? wx : null;
  }

  // 位置のあとの文から、向き/速さ・高さを取る（向き/速さは気象局なら風向/風速）。
  // 速さはノット。風速は、仕様書の文にはノットとあるが、実際の送る側（weewx など）も aprs.fi も mph なので mph で読む
  function parseExtension(rest, r) {
    let comment = rest;
    const cs = /^(\d{3})\/(\d{3})/.exec(comment);
    if (cs) {
      const a = Number(cs[1]), b = Number(cs[2]);
      if (r.code === '_') { r.wx = r.wx || {}; r.wx.windDir = a; r.wx.wind = +(b * MPH).toFixed(1); }
      else { if (a > 0 && a <= 360) r.course = a % 360; r.speed = Math.round(b * KT); }
      comment = comment.slice(7);
    } else if (/^(\.{3}\/\.{3}| {3}\/ {3})/.test(comment)) comment = comment.slice(7);   // 不明（風速計のない気象局など）
    else if (/^(PHG|RNG|DFS)\w{4}/.test(comment)) comment = comment.slice(7);
    const alt = /\/A=(-?\d{6})/.exec(comment);
    if (alt) { r.alt = Math.round(Number(alt[1]) * FT); comment = comment.replace(alt[0], ''); }
    if (r.code === '_') {
      const blk = weatherBlock(comment);
      r.wx = parseWeather(blk, r.wx || {});
      comment = comment.slice(blk.length);
    }
    r.comment = comment.trim();
  }

  // 圧縮していない位置（DDMM.mmN/DDDMM.mmE$）。読めなければ null
  function parsePlain(s, r) {
    const m = /^(\d{2})([\d ]{2}\.[\d ]{2})([NS])(.)(\d{3})([\d ]{2}\.[\d ]{2})([EW])(.)/.exec(s);
    if (!m) return false;
    const mins = (x) => Number(x.replace(/ /g, '0'));
    r.lat = (Number(m[1]) + mins(m[2]) / 60) * (m[3] === 'S' ? -1 : 1);
    r.lon = (Number(m[5]) + mins(m[6]) / 60) * (m[7] === 'W' ? -1 : 1);
    r.table = m[4]; r.code = m[8];
    parseExtension(s.slice(19), r);
    return true;
  }

  // 圧縮した位置（記号表 + 緯度 4 + 経度 4 + 記号 + cs 2 + T）
  function parseCompressed(s, r) {
    if (s.length < 13 || !/^[\\/A-Za-j]/.test(s)) return false;
    const b91 = (t) => [...t].reduce((v, c) => v * 91 + (c.charCodeAt(0) - 33), 0);
    const lt = s.slice(1, 5), ln = s.slice(5, 9);
    if (/[^!-{]/.test(lt + ln)) return false;
    // 重ね文字の 0〜9 は、圧縮した位置では a〜j で送られる
    r.table = s[0] >= 'a' ? String(s.charCodeAt(0) - 97) : s[0]; r.code = s[9];
    r.lat = 90 - b91(lt) / 380926; r.lon = -180 + b91(ln) / 190463;
    const c = s.charCodeAt(10), sp = s.charCodeAt(11), t = s.charCodeAt(12);
    if (s[10] !== ' ') {
      if (((t - 33) & 0x18) === 0x10) r.alt = Math.round(Math.pow(1.002, (c - 33) * 91 + (sp - 33)) * FT);
      else if (c >= 33 && c <= 122) {
        const crs = (c - 33) * 4;
        if (r.code === '_') { r.wx = { windDir: crs, wind: +((Math.pow(1.08, sp - 33) - 1) * KT / 3.6).toFixed(1) }; }
        else { if (crs > 0) r.course = crs % 360; r.speed = Math.round((Math.pow(1.08, sp - 33) - 1) * KT); }
      }
    }
    parseExtension(s.slice(13), r);
    return true;
  }

  function parsePosition(s, r) { return parsePlain(s, r) || parseCompressed(s, r); }

  // ---- Mic-E（` か '。あて先に緯度、中身に経度・速さ・向き・記号） ----
  const MICE_STATUS = [L('緊急', 'Emergency'), L('優先', 'Priority'), L('特別', 'Special'), L('任務中', 'Committed'), L('帰還中', 'Returning'), L('業務中', 'In service'), L('移動中', 'En route'), ''];
  function parseMicE(dest, info, r) {
    const d = dest.replace(/-\d+$/, '');
    if (d.length < 6 || info.length < 9) return false;
    const digits = [], bits = [];
    let custom = false;
    for (const ch of d.slice(0, 6)) {
      if (ch >= '0' && ch <= '9') { digits.push(ch); bits.push(0); }
      else if (ch >= 'A' && ch <= 'J') { digits.push(String(ch.charCodeAt(0) - 65)); bits.push(1); custom = true; }
      else if (ch >= 'P' && ch <= 'Y') { digits.push(String(ch.charCodeAt(0) - 80)); bits.push(1); }
      else if (ch === 'K') { digits.push('0'); bits.push(1); custom = true; }
      else if (ch === 'L') { digits.push('0'); bits.push(0); }
      else if (ch === 'Z') { digits.push('0'); bits.push(1); }
      else return false;
    }
    const north = d[3] >= 'P', plus100 = d[4] >= 'P', west = d[5] >= 'P';
    const lat = Number(digits[0] + digits[1]) + Number(`${digits[2]}${digits[3]}.${digits[4]}${digits[5]}`) / 60;
    const c = (i) => info.charCodeAt(i) - 28;
    let lonDeg = c(1) + (plus100 ? 100 : 0);
    if (lonDeg >= 180 && lonDeg <= 189) lonDeg -= 80; else if (lonDeg >= 190 && lonDeg <= 199) lonDeg -= 190;
    let lonMin = c(2); if (lonMin >= 60) lonMin -= 60;
    const lon = lonDeg + (lonMin + c(3) / 100) / 60;
    if (!(lat <= 90 && lon <= 180)) return false;
    r.lat = north ? lat : -lat; r.lon = west ? -lon : lon;
    let speed = c(4) * 10 + Math.floor(c(5) / 10); if (speed >= 800) speed -= 800;
    let course = (c(5) % 10) * 100 + c(6); if (course >= 400) course -= 400;
    r.speed = Math.round(speed * KT);
    if (course > 0 && course <= 360) r.course = course % 360;
    r.code = info[7]; r.table = info[8];
    const st = (bits[0] << 2) | (bits[1] << 1) | bits[2];
    if (!custom && MICE_STATUS[st]) r.status = MICE_STATUS[st];
    // 文: 頭の機種の印（> ] ` '）と、高さ（xxx}）、終わりの機種の印（= ^ _x）を外す
    let cm = info.slice(9);
    if (/^[>\]`']/.test(cm)) cm = cm.slice(1);
    const alt = /^(.{3})\}/.exec(cm);
    if (alt && !/[^!-{]/.test(alt[1])) {
      r.alt = [...alt[1]].reduce((v, ch) => v * 91 + (ch.charCodeAt(0) - 33), 0) - 10000;
      cm = cm.slice(4);
    }
    cm = cm.replace(/_[ -~]$/, '').replace(/[=^]$/, '');
    r.comment = cm.trim();
    return true;
  }

  // ---- 1 つのパケット（rx.js の parseFrame の形）を読む ----
  // 返す: { src, kind: 'pos'|'wx'|'status'|'object'|'item'|'msg'|'other', table, code, lat, lon, course, speed, alt, wx, comment, status, name, to, body, igate }
  function parse(p) {
    let src = p.src, dest = p.dest, info = p.info || '', igate = null;
    // 第三者の形（}…）は中を読む
    if (info[0] === '}') {
      const m = /^\}([A-Za-z0-9-]{1,9})>([^,:]+)((?:,[^,:]+)*):([\s\S]*)$/.exec(info);
      if (m) { igate = src; src = m[1].toUpperCase(); dest = m[2]; info = m[4]; }
    }
    info = info.replace(/[\r\n]+$/, '');   // 終わりの改行（付ける局がある）。残すと、終わりの機種の印を外せない
    const r = { src, kind: 'other', igate };
    const t = info[0];
    if (t === '!' || t === '=') { if (parsePosition(info.slice(1), r)) r.kind = 'pos'; }
    else if (t === '/' || t === '@') { if (parsePosition(info.slice(8), r)) r.kind = 'pos'; }
    else if (t === '`' || t === "'" || t === '\x1c' || t === '\x1d') { if (parseMicE(dest, info, r)) r.kind = 'pos'; }
    else if (t === ';' && info.length > 18) {
      r.name = info.slice(1, 10).trim(); r.killed = info[10] === '_';
      if (parsePosition(info.slice(18), r)) r.kind = 'object';
    } else if (t === ')') {
      const m = /^\)([^!_]{3,9})([!_])/.exec(info);
      if (m) { r.name = m[1].trim(); r.killed = m[2] === '_'; if (parsePosition(info.slice(m[0].length), r)) r.kind = 'item'; }
    } else if (t === '>') { r.kind = 'status'; r.status = info.slice(1).replace(/^\d{6}z/, '').trim(); }
    else if (t === '_') { r.kind = 'wx'; r.code = '_'; r.table = '/'; r.wx = parseWeather(weatherBlock(info.slice(9))); }
    else if (t === ':' && info[10] === ':') {
      r.kind = 'msg'; r.to = info.slice(1, 10).trim(); r.body = info.slice(11).replace(/\{[A-Za-z0-9]{1,5}(\}.*)?$/, '');
    } else r.comment = info.trim();
    // 位置つきの気象局（記号 _）
    if (r.kind === 'pos' && r.code === '_' && r.wx) r.kind = 'wx';
    // 位置の書き方なのに読めなかったら、そのまま文として出す
    if (r.kind === 'other' && !r.comment) r.comment = info.trim();
    const s = symbolInfo(r.table, r.code);
    r.emoji = r.kind === 'msg' ? '✉️' : r.kind === 'status' && !r.code ? '💬' : s.emoji;
    r.label = r.kind === 'msg' ? L('メッセージ', 'Message') : r.kind === 'wx' ? L('気象局', 'Weather station') : s.label;
    return r;
  }

  // ---- 2 点の距離（km）と方角 ----
  function distance(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    const km = 2 * R * Math.asin(Math.sqrt(a));
    const y = Math.sin(dLon) * Math.cos(lat2 * rad);
    const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dLon);
    const brg = (Math.atan2(y, x) / rad + 360) % 360;
    return { km, brg, dir: dirName(brg) };
  }
  function dirName(deg) { return [L('北', 'N'), L('北東', 'NE'), L('東', 'E'), L('南東', 'SE'), L('南', 'S'), L('南西', 'SW'), L('西', 'W'), L('北西', 'NW')][Math.round(deg / 45) % 8]; }

  // 気象を短い文に
  function weatherText(wx) {
    if (!wx) return '';
    const a = [];
    if (wx.temp != null) a.push(`${wx.temp}℃`);
    if (wx.wind != null) a.push(L(`風 ${wx.windDir != null ? dirName(wx.windDir) + ' ' : ''}${wx.wind} m/s${wx.gust != null ? `（最大 ${wx.gust}）` : ''}`, `Wind ${wx.windDir != null ? dirName(wx.windDir) + ' ' : ''}${wx.wind} m/s${wx.gust != null ? ` (gust ${wx.gust})` : ''}`));
    if (wx.humidity != null) a.push(L(`湿度 ${wx.humidity}%`, `Humidity ${wx.humidity}%`));
    if (wx.pressure != null) a.push(`${wx.pressure} hPa`);
    if (wx.rain1h != null) a.push(L(`雨 ${wx.rain1h} mm/時`, `Rain ${wx.rain1h} mm/h`));
    else if (wx.rainToday != null) a.push(L(`雨 今日 ${wx.rainToday} mm`, `Rain today ${wx.rainToday} mm`));
    return a.join(L('・', ', '));
  }

  const APRSP = { parse, symbolInfo, parseWeather, distance, dirName, weatherText };
  if (typeof module !== 'undefined' && module.exports) module.exports = APRSP;
  else root.APRSP = APRSP;
})(typeof window !== 'undefined' ? window : this);

// APRS の受信（実験）: 音（AFSK 1200 bps）→ ビット → AX.25 のフレーム → 人が読む形。画面にはさわらない（試験からも使う）。
// 作り: 狭い帯域通過 → 1200 Hz と 2200 Hz の強さ（ゆるい低域通過。Dire Wolf の A と同じ形）を比べる → ビットの区切りを合わせる（DPLL）
// → NRZI を戻す → フラグとビットの詰め物を外す → FCS を確かめる（合わなければ 1 ビット直し・怪しい音を 1〜2 個反対にして試す）。
'use strict';

(function (root) {
  const A = (typeof APRS !== 'undefined') ? APRS : require('./aprs.js');   // 画面では aprs.js の APRS（先に読む）

  // ビットを読む係。2200 Hz を何倍して 1200 Hz と比べるか（g）ごとに 1 つ。無線機の FM の強調（ディエンファシス）で
  // 2200 Hz が弱くなったり強くなったりするので、いくつかの g で同時に読み、どれかで読めればよい（Dire Wolf と同じ考え）。
  class Slicer {
    constructor(g, step, onBits, pll) { this.pll = pll || 0.3; this.g = g; this.step = step; this.onBits = onBits; this.sliced = 0; this.phase = 0; this.lastTone = 0; this.ones = 0; this.raw = null; }
    sample(m, s) {
      const bit = m > s * this.g ? 1 : 0;
      if (bit !== this.sliced) {
        // 音が変わった所はビットの境目（phase 0.5）のはず。少しずつ寄せる
        this.phase -= (this.phase - 0.5) * this.pll;
        this.sliced = bit;
      }
      this.phase += this.step;
      if (this.phase >= 1) {
        this.phase -= 1;
        // NRZI: 音が同じなら 1、変わったら 0。どれだけ確かか（conf）も覚える（あとで怪しい所を直すため）
        this.tone = this.sliced;
        this.conf = Math.abs(m - s * this.g) / (m + s * this.g + 1e-12);
        this.hdlc(this.sliced === this.lastTone ? 1 : 0);
        this.lastTone = this.sliced;
      }
    }
    // 生のビット（詰め物も含む）をフラグの間でためる。詰め物を外すのは後（1 ビット直しを生のビットでするため）
    hdlc(bit) {
      if (bit) {
        this.ones++;
        if (this.ones > 6) { this.raw = null; return; }   // 1 が 7 つ以上 = 中止・雑音
        if (this.raw) this.keep(1);
        return;
      }
      if (this.ones === 6) {
        // フラグ（0111 1110）。直前に入れた 0 と 1 六つを除いたのがフレーム
        if (this.raw && this.raw.length > 7) {
          const n = this.raw.length - 7;
          this.onBits(this.raw.slice(0, n), this.tones.slice(0, n + 1), this.confs.slice(0, n + 1));
        }
        this.raw = []; this.tones = [this.tone]; this.confs = [Infinity];   // フラグの最後の音が次のフレームの基準
      } else if (this.raw) { this.keep(0); if (this.raw.length > 8 * 400) this.raw = null; }
      this.ones = 0;
    }
  }

  Slicer.prototype.keep = function (bit) { this.raw.push(bit); this.tones.push(this.tone); this.confs.push(this.conf); };

  // 詰め物（1 が 5 つの後の 0）を外す。1 が 6 つ以上あればおかしいので null
  function destuff(raw) {
    const out = [];
    let ones = 0;
    for (const b of raw) {
      if (b) { out.push(1); if (++ones > 5) return null; }
      else { if (ones !== 5) out.push(0); ones = 0; }
    }
    return out;
  }
  function toBytes(bits) {
    if (bits.length % 8 !== 0) return null;
    const bytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b |= bits[i + j] << j;
      bytes.push(b);
    }
    return bytes;
  }

  const GAINS = [0.5, 0.8, 1, 1.4, 2, 3, 4.5];

  // 2 次の IIR（RBJ の式）。低い音（FM の雑音・トーンスケルチ）と高い音を落とす
  function biquad(type, f, q, rate) {
    const w = 2 * Math.PI * f / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q);
    const b = type === 'hp' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2];
    const a0 = 1 + al;
    const k = { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: -2 * c / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
    return (x) => {
      const y = k.b0 * x + k.b1 * k.x1 + k.b2 * k.x2 - k.a1 * k.y1 - k.a2 * k.y2;
      k.x2 = k.x1; k.x1 = x; k.y2 = k.y1; k.y1 = y;
      return y;
    };
  }

  // FIR の係数。帯域通過（窓なし = 切り落とし）と、ゆるい低域通過（Dire Wolf の「rrc」と同じ式、ビット間の混ざりを減らす）
  function bandpassTaps(f1, f2, n) {
    const c = (n - 1) / 2, h = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const k = j - c;
      h[j] = k === 0 ? 2 * (f2 - f1) : (Math.sin(2 * Math.PI * f2 * k) - Math.sin(2 * Math.PI * f1 * k)) / (Math.PI * k);
    }
    return h;
  }
  function rrcTaps(n, rolloff, sps) {
    const h = new Float32Array(n);
    let sum = 0;
    for (let k = 0; k < n; k++) {
      const t = (k - (n - 1) / 2) / sps;
      const sinc = Math.abs(t) < 0.001 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const at = Math.abs(rolloff * t);
      const win = at > 0.499 && at < 0.501 ? Math.PI / 4 : Math.cos(Math.PI * rolloff * t) / (1 - (2 * rolloff * t) ** 2);
      h[k] = sinc * win; sum += h[k];
    }
    for (let k = 0; k < n; k++) h[k] /= sum;
    return h;
  }
  // 係数 h で畳み込む係。値を 2 回書いて（buf の長さ 2n）いつも続いた並びで掛けられるようにする
  function firFilter(h) {
    const n = h.length, buf = new Float32Array(2 * n);
    let p = 0;
    return (x) => {
      buf[p] = x; buf[p + n] = x;
      p = p + 1 === n ? 0 : p + 1;
      let y = 0;
      for (let j = 0, q = p; j < n; j++, q++) y += h[j] * buf[q];
      return y;
    };
  }

  // アドレスの部分が AX.25 らしいか（1 ビット直しで間違ったものを通さないため）
  function plausible(body) {
    let i = 0;
    for (let n = 0; n < 10; n++) {
      if (i + 7 > body.length) return false;
      for (let j = 0; j < 6; j++) { const ch = body[i + j] >> 1; if (!((ch >= 65 && ch <= 90) || (ch >= 48 && ch <= 57) || ch === 32) || (body[i + j] & 1)) return false; }
      const last = body[i + 6] & 1;
      i += 7;
      if (last) return n >= 1 && body[i] === 0x03 && body[i + 1] === 0xF0;
    }
    return false;
  }

  class AfskDemod {
    // onFrame(bytes) は FCS が合ったフレームごとに呼ぶ（FCS の 2 バイトを除いたもの）
    constructor(rate, onFrame, opt) {
      opt = Object.assign({ dw: true }, opt);   // 初めは Dire Wolf の形（2026-12-17: 実機の録音で、これでやっと読めた）
      this.rate = rate;
      this.onFrame = onFrame;
      const n = Math.round(rate / A.AFSK_BAUD * (opt.win || 1));   // 1 ビット分の窓
      this.n = n;
      this.ring = new Float32Array(n * 4);           // 窓の中の mark・space の複素数（re, im）（dw でないとき）
      // Dire Wolf の A と同じ形（opt.dw）: 狭い帯域通過（1014〜2386 Hz、約 8 ビット分の長さ）と、2.8 ビット分のゆるい低域通過
      if (opt.dw) {
        const sps = rate / A.AFSK_BAUD;
        const pre = firFilter(bandpassTaps((A.MARK_HZ - 0.155 * A.AFSK_BAUD) / rate, (A.SPACE_HZ + 0.155 * A.AFSK_BAUD) / rate, Math.round(8.685 * sps) | 1));
        this.pre = pre;
        const lp = rrcTaps(Math.round((opt.rrc || 2.8) * sps), 0.2, sps);
        this.lps = [0, 1, 2, 3].map(() => firFilter(lp));
      }
      this.pos = 0;
      this.sum = [0, 0, 0, 0];                       // mark re・im、space re・im の窓の合計
      this.wm = 2 * Math.PI * A.MARK_HZ / rate;
      this.ws = 2 * Math.PI * A.SPACE_HZ / rate;
      this.t = 0;
      const step = A.AFSK_BAUD / rate;               // ビットの時計
      this.slicers = GAINS.map((g) => new Slicer(g, step, (bits, tones, confs) => this.frame(bits, g, tones, confs), opt.pll));
      this.last = { key: '', at: -1e9 };             // いくつもの係が同じフレームを読むので 1 回にまとめる
      this.level = 0;                                // 音の大きさ（RMS に近い値。表示用）
      this.hits = {};                                // どの g で読めたか（調べる用）
      this.fixed = 0;                                // 直して読めた数
      // もう 1 組: 1200・2200 Hz それぞれの強さを、山と谷を追って 0〜1 にそろえてから比べる係（Dire Wolf の AGC と同じ考え）。
      // 強調のずれ（どちらかの音が弱い）を g の段の間でも合わせられる
      this.agc = [{ pk: 0, vl: 0 }, { pk: 0, vl: 0 }];
      const sec = (x) => 1 - Math.exp(-1 / (x * rate));
      this.atk = sec(0.0002); this.dec = sec(0.5);
      this.agcSlicers = [0.85, 1, 1.18].map((g) => new Slicer(g, step, (bits, tones, confs) => this.frame(bits, 'a' + g, tones, confs), opt.pll));
      // 900〜2600 Hz の外を落とす（2026-12-17: 実機の録音で、これが無いと形にもならなかった）
      const h1 = biquad('hp', opt.lo || 900, 0.7, rate), h2 = biquad('hp', opt.lo || 900, 0.7, rate);
      const l1 = biquad('lp', opt.hi || 2600, 0.7, rate), l2 = biquad('lp', opt.hi || 2600, 0.7, rate);
      if (!opt.dw) this.pre = (x) => l2(l1(h2(h1(x))));
    }

    push(samples) {
      const { ring } = this;
      for (let k = 0; k < samples.length; k++) {
        const x = this.pre(samples[k]);
        this.level = this.level * 0.9995 + x * x * 0.0005;
        const pm = this.wm * this.t, ps = this.ws * this.t;
        this.t++;
        if (this.t > 1e9) this.t = 0;                // 長く聞いても数が大きくなりすぎないように（位相が少しずれるだけ）
        const v0 = x * Math.cos(pm), v1 = -x * Math.sin(pm), v2 = x * Math.cos(ps), v3 = -x * Math.sin(ps);
        const i = this.pos * 4;
        if (this.lps) {
          this.sum[0] = this.lps[0](v0); this.sum[1] = this.lps[1](v1); this.sum[2] = this.lps[2](v2); this.sum[3] = this.lps[3](v3);
        } else {
          this.sum[0] += v0 - ring[i]; ring[i] = v0;
          this.sum[1] += v1 - ring[i + 1]; ring[i + 1] = v1;
          this.sum[2] += v2 - ring[i + 2]; ring[i + 2] = v2;
          this.sum[3] += v3 - ring[i + 3]; ring[i + 3] = v3;
        }
        this.pos = (this.pos + 1) % this.n;
        const m = Math.hypot(this.sum[0], this.sum[1]), s = Math.hypot(this.sum[2], this.sum[3]);
        for (const sl of this.slicers) sl.sample(m, s);
        const mn = this.norm(this.agc[0], m), sn = this.norm(this.agc[1], s);
        for (const sl of this.agcSlicers) sl.sample(mn, sn);
        this.sampleNo = (this.sampleNo || 0) + 1;
      }
    }

    // 強さを、追いかけている山と谷の間の 0.5〜1.5 にする
    norm(a, x) {
      a.pk += (x - a.pk) * (x > a.pk ? this.atk : this.dec);
      a.vl += (x - a.vl) * (x < a.vl ? this.atk : this.dec);
      const w = a.pk - a.vl;
      return w > 0 ? 0.5 + (x - a.vl) / w : 1;
    }

    frame(raw, g, tones, confs) {
      if (raw.length < 8 * 18 || raw.length > 8 * 340) return;
      const check = (r) => {
        const bits = destuff(r);
        const bytes = bits && toBytes(bits);
        if (!bytes || bytes.length < 18) return null;
        const body = bytes.slice(0, -2);
        return A.crc16x25(body) === (bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8)) ? body : null;
      };
      let body = check(raw);
      if (!body) {
        // 1 ビットだけ違うなら直す（Dire Wolf の FIX_BITS 1 と同じく、詰め物を外す前の生のビットで。弱い電波で 1 ビットだけ崩れることが多い）
        const r = raw.slice();
        for (let i = 0; i < r.length && !body; i++) {
          r[i] ^= 1;
          const b = check(r);
          if (b && plausible(b)) { body = b; this.fixed++; }
          r[i] ^= 1;
        }
        // それでもだめなら、いちばん怪しい（1200 と 2200 の差が小さい）音を 1 つか 2 つ反対にしてみる（ソフト判定）。
        // 1 つの音を間違えると NRZI で 2 ビット崩れるので、上の 1 ビット直しでは直らない。試すのは 78 通りだけ（偶然 FCS が合う心配が小さい）
        if (!body && tones) {
          const idx = [];
          for (let i = 1; i < tones.length; i++) idx.push(i);
          idx.sort((a, b) => confs[a] - confs[b]);
          const cand = idx.slice(0, 12);
          const t = tones.slice();
          const tryT = () => {
            for (let i = 0; i < r.length; i++) r[i] = t[i + 1] === t[i] ? 1 : 0;
            const b = check(r);
            return b && plausible(b) ? b : null;
          };
          for (let a = 0; a < cand.length && !body; a++) {
            t[cand[a]] ^= 1;
            body = tryT();
            for (let c = a + 1; c < cand.length && !body; c++) { t[cand[c]] ^= 1; body = tryT(); t[cand[c]] ^= 1; }
            t[cand[a]] ^= 1;
          }
          if (body) this.fixed++;
        }
        if (!body) return;
      }
      this.frame2(body, g);
    }

    frame2(body, g) {
      this.hits[g] = (this.hits[g] || 0) + 1;
      const key = body.join(',');
      if (key === this.last.key && this.sampleNo - this.last.at < this.rate) return;   // 1 秒以内の同じもの
      this.last = { key, at: this.sampleNo };
      this.onFrame(body);
    }
  }

  // フレーム（FCS なし）→ { src, dest, path, info, text }。おかしければ null
  function parseFrame(bytes) {
    const addrs = [];
    let i = 0;
    for (;;) {
      if (i + 7 > bytes.length || addrs.length > 10) return null;
      const call = String.fromCharCode(...bytes.slice(i, i + 6).map((b) => b >> 1)).trim();
      const ssid = (bytes[i + 6] >> 1) & 15;
      const h = (bytes[i + 6] & 0x80) !== 0;
      addrs.push({ call, ssid, h });
      const last = bytes[i + 6] & 1;
      i += 7;
      if (last) break;
    }
    if (addrs.length < 2 || bytes[i] !== 0x03 || bytes[i + 1] !== 0xF0) return null;
    const info = String.fromCharCode(...bytes.slice(i + 2));
    const name = (a) => (a.ssid ? `${a.call}-${a.ssid}` : a.call);
    const [dest, src, ...path] = addrs;
    const pathText = path.map((a) => name(a) + (a.h ? '*' : ''));
    return { src: name(src), dest: name(dest), path: pathText, info,
      text: `${name(src)}>${[name(dest), ...pathText].join(',')}:${info}` };
  }

  // メッセージ（:あて先___:本文{番号）→ { to, body, msgNo, ack, rej }。メッセージでなければ null
  function parseMessage(info) {
    if (info.length < 11 || info[0] !== ':' || info[10] !== ':') return null;
    const to = info.slice(1, 10).trim();
    let body = info.slice(11);
    const ack = /^ack([A-Za-z0-9]{1,5})/.exec(body);
    if (ack) return { to, body, ack: ack[1] };
    const rej = /^rej([A-Za-z0-9]{1,5})/.exec(body);
    if (rej) return { to, body, rej: rej[1] };
    let msgNo = null;
    const m = /\{([A-Za-z0-9]{1,5})(\}.*)?$/.exec(body);
    if (m) { msgNo = m[1]; body = body.slice(0, m.index); }
    return { to, body, msgNo };
  }

  // 第三者の形（}SRC>DEST,PATH:INFO。iGate がネットから電波に流したもの）→ { src, dest, path, info }。違えば null
  // 例（2026-12-17 実機の形。コールサインは見本）: }APRS2SOTA>APZS20,TCPIP,JA1XYZ-10*::JA1ABC-7 :17-Dec-2026 12:24 UTC{495
  function parseThirdParty(info) {
    if (!info || info[0] !== '}') return null;
    const m = /^\}([A-Za-z0-9-]{1,9})>([^,:]+)((?:,[^,:]+)*):([\s\S]*)$/.exec(info);
    if (!m) return null;
    return { src: m[1].toUpperCase(), dest: m[2], path: m[3] ? m[3].slice(1).split(',') : [], info: m[4] };
  }

  const RX = { AfskDemod, parseFrame, parseMessage, parseThirdParty };
  if (typeof module !== 'undefined') module.exports = RX;
  else root.RX = RX;
})(typeof window !== 'undefined' ? window : this);

// APRS の受信（実験）: 音（AFSK 1200 bps）→ ビット → AX.25 のフレーム → 人が読む形。画面にはさわらない（試験からも使う）。
// 作り: 狭い帯域通過 → 1200 Hz と 2200 Hz の強さ（低域通過でならす）を比べる → ビットの区切りを合わせる（DPLL）
// → NRZI を戻す → フラグとビットの詰め物を外す → FCS を確かめる（合わなければ怪しい音を 1〜2 個反対にして試す）。
// FX.25（誤り訂正を付けた AX.25）は、目印を見つけてかたまりごと集め、誤りを直してから同じように読む。
'use strict';

(function (root) {
  const A = (typeof APRS !== 'undefined') ? APRS : require('./aprs.js');   // 画面では aprs.js の APRS（先に読む）

  // ビットを読む係。2200 Hz を何倍して 1200 Hz と比べるか（g）ごとに 1 つ。無線機の FM の強調（ディエンファシス）で
  // 2200 Hz が弱くなったり強くなったりするので、いくつかの g で同時に読み、どれかで読めればよい。
  class Slicer {
    constructor(g, step, onBits, pll, onBlock) { this.fx = new Fx25Collector(onBlock); this.pll = pll || 0.3; this.g = g; this.step = step; this.onBits = onBits; this.sliced = 0; this.phase = 0; this.lastTone = 0; this.ones = 0; this.raw = null; }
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
        const data = this.sliced === this.lastTone ? 1 : 0;
        this.hdlc(data);
        this.fx.bit(data);
        this.lastTone = this.sliced;
      }
    }
    // 生のビット（詰め物も含む）をフラグの間でためる。詰め物を外すのは後（怪しい音を直すときに、生のビットから作り直すため）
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

  // ---- FX.25 の受信 ----
  // 仕様: "FX.25 Forward Error Correction Extension to AX.25 Link Protocol For Amateur Packet Radio" 0.01.06 DRAFT（2006、Stensat Group LLC）。
  // 並び: 目印（64 ビット）＋ データ（ふつうの AX.25 をフラグ・詰め物ごと入れ、残りは 7E で埋める）＋ 誤り訂正の検査バイト。
  // 目印の値と長さは仕様書の Table 1 から [上位 32 ビット, 下位 32 ビット, データのバイト数, 検査のバイト数]。どれも下のビットから送られる
  const FX25_TAGS = [
    [0xB74DB7DF, 0x8A532F3E, 239, 16], [0x26FF60A6, 0x00CC8FDE, 128, 16], [0xC7DC0508, 0xF3D9B09E, 64, 16], [0x8F056EB4, 0x369660EE, 32, 16],
    [0x6E260B1A, 0xC5835FAE, 223, 32], [0xFF94DC63, 0x4F1CFF4E, 128, 32], [0x1EB7B9CD, 0xBC09C00E, 64, 32], [0xDBF869BD, 0x2DBB1776, 32, 32],
    [0x3ADB0C13, 0xDEAE2836, 191, 64], [0xAB69DB6A, 0x543188D6, 128, 64], [0x4A4ABEC4, 0xA724B796, 64, 64],
  ];
  const FX25_TAG_ERRORS = 8;                         // 目印の 64 ビットのうち、違っていてもよい数
  function ones32(v) {                               // 32 ビットの中の 1 の数
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return Math.imul((v + (v >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24;
  }

  // ビットの流れから目印を探し、続くかたまりを集める。集めている間も次の目印を探す（雑音を目印と間違えても、本物を逃さないように）
  class Fx25Collector {
    constructor(onBlock) { this.onBlock = onBlock; this.hi = 0; this.lo = 0; this.open = []; }
    bit(b) {
      for (const c of this.open) {
        c.bytes[c.n >> 3] |= b << (c.n & 7);
        c.n++;
      }
      while (this.open.length && this.open[0].n === this.open[0].bytes.length * 8) this.done(this.open.shift());
      this.lo = (this.lo >>> 1) | (this.hi << 31);
      this.hi = (this.hi >>> 1) | (b << 31);
      for (const [hi, lo, data, check] of FX25_TAGS) {
        if (ones32(this.hi ^ hi) + ones32(this.lo ^ lo) > FX25_TAG_ERRORS) continue;
        if (this.open.length < 4) { this.open.push({ bytes: new Uint8Array(data + check), n: 0, check }); this.open.sort((x, y) => (x.bytes.length * 8 - x.n) - (y.bytes.length * 8 - y.n)); }
        break;
      }
    }
    done(c) { if (this.onBlock) this.onBlock(c.bytes, c.check); }
  }

  // リード・ソロモン符号の誤り訂正（教科書にある作り方: シンドローム → Berlekamp-Massey → Chien 探索 → Forney）。
  // 計算は 256 個の数の世界 GF(2^8) で行う（多項式 x^8+x^4+x^3+x^2+1、生成多項式の根は α^1 から）。
  const GF_EXP = new Uint8Array(510), GF_LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { GF_EXP[i] = GF_EXP[i + 255] = x; GF_LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; }
  const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);
  const gfDiv = (a, b) => (a ? GF_EXP[GF_LOG[a] + 255 - GF_LOG[b]] : 0);
  const polyAt = (p, x) => { let y = 0; for (let i = p.length - 1; i >= 0; i--) y = gfMul(y, x) ^ p[i]; return y; };   // p[0] が定数項

  // block（データ＋検査 check バイト）をその場で直す。直した数を返す。直せなければ -1。
  // 短いかたまりは、データと検査の間に 0 が並んで全部で 255 バイトあるものとして計算する
  function rsFix(block, check) {
    const data = block.length - check;
    const power = (i) => (i < data ? 254 - i : block.length - 1 - i);   // 何番目のバイトが x の何乗の係数か
    const syn = new Array(check).fill(0);
    let bad = false;
    for (let j = 0; j < check; j++) {
      for (let i = 0; i < block.length; i++) if (block[i]) syn[j] ^= GF_EXP[(GF_LOG[block[i]] + (j + 1) * power(i)) % 255];
      if (syn[j]) bad = true;
    }
    if (!bad) return 0;
    // 誤りの場所の多項式 loc を求める
    let loc = [1], prev = [1], len = 0, shift = 1, last = 1;
    for (let k = 0; k < check; k++) {
      let d = syn[k];
      for (let i = 1; i <= len; i++) d ^= gfMul(loc[i] || 0, syn[k - i]);
      if (!d) { shift++; continue; }
      const next = loc.slice(), f = gfDiv(d, last);
      for (let i = 0; i < prev.length; i++) next[i + shift] = (next[i + shift] || 0) ^ gfMul(f, prev[i]);
      for (let i = 0; i < next.length; i++) next[i] = next[i] || 0;
      if (2 * len <= k) { prev = loc; last = d; len = k + 1 - len; shift = 1; } else shift++;
      loc = next;
    }
    if (len * 2 > check) return -1;
    // 誤りの大きさ（Forney）。err = syn × loc の、check 次より下
    const err = new Array(check).fill(0);
    for (let i = 0; i < check; i++) for (let j = 0; j <= i && j < loc.length; j++) err[i] ^= gfMul(loc[j], syn[i - j]);
    const slope = loc.map((v, i) => (i % 2 ? v : 0)).slice(1);            // loc の微分（2 で割った余りの世界なので奇数次だけ残る）
    const fixes = [];
    for (let i = 0; i < block.length; i++) {
      const inv = GF_EXP[(255 - power(i)) % 255];
      if (polyAt(loc, inv) !== 0) continue;
      const den = polyAt(slope, inv);
      if (!den) return -1;
      fixes.push([i, gfDiv(polyAt(err, inv), den)]);
    }
    if (fixes.length !== len) return -1;                                  // 場所が足りない = 誤りが多すぎる
    for (const [i, v] of fixes) block[i] ^= v;
    return len;
  }

  // 直したデータの中から、フラグ（7E）で区切られた部分をビットの並びで取り出す
  function flagged(bytes) {
    const out = [];
    let cur = null, ones = 0;
    for (let i = 0; i < bytes.length * 8; i++) {
      const b = (bytes[i >> 3] >> (i & 7)) & 1;
      if (cur) cur.push(b);
      if (b) { ones++; continue; }
      if (ones === 6) { if (cur && cur.length > 8) out.push(cur.slice(0, -8)); cur = []; }
      else if (ones > 6) cur = null;
      ones = 0;
    }
    return out;
  }

  const GAINS = [0.5, 0.8, 1, 1.4, 2, 3, 4.5];

  // FIR の係数を窓関数法（信号処理の教科書にある、ふつうの作り方）で作る。
  // 理想の低域通過（sinc）を n 点で切り、切り口を Kaiser 窓でなだらかにして、直流の利得を 1 にそろえる。
  // f は標本化周波数に対する比。beta は窓のなだらかさ（0 = 切りっぱなし、大きいほどなだらか）
  function bessel0(x) {                              // 第 1 種変形ベッセル関数 I0（べき級数）
    let sum = 1, term = 1;
    for (let k = 1; term > 1e-9 * sum; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
    return sum;
  }
  function lowpassTaps(f, n, beta) {
    const mid = (n - 1) / 2;
    const h = new Float32Array(n).map((_, i) => {
      const x = i - mid;
      const ideal = x === 0 ? 2 * f : Math.sin(2 * Math.PI * f * x) / (Math.PI * x);
      return ideal * bessel0(beta * Math.sqrt(Math.max(0, 1 - (x / mid) ** 2)));
    });
    const dc = h.reduce((a, b) => a + b, 0);
    return h.map((v) => v / dc);
  }
  // 帯域通過 = 高いほうまで通す低域通過 − 低いほうまで通す低域通過
  function bandpassTaps(f1, f2, n, beta) {
    const low = lowpassTaps(f1, n, beta);
    return lowpassTaps(f2, n, beta).map((v, i) => v - low[i]);
  }
  const odd = (x) => 2 * Math.round((x - 1) / 2) + 1;   // いちばん近い奇数（真ん中の点がある長さ）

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

  // 生のビット（詰め物も含む）→ FCS が合えば中身のバイト（FCS を除く）、合わなければ null
  function checkFcs(raw) {
    const bits = destuff(raw);
    const bytes = bits && toBytes(bits);
    if (!bytes || bytes.length < 18) return null;
    const body = bytes.slice(0, -2);
    return A.crc16x25(body) === (bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8)) ? body : null;
  }

  // アドレスの部分が AX.25 らしいか（怪しい音を直したときに間違ったものを通さないため）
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

  // フィルターの幅（Hz）・長さ（ビット）・窓のなだらかさ。2026-12-23 に実機の録音と雑音入りの試験の音で測って決めた（CLAUDE.md）
  const FILTER = { lo: 1000, hi: 2400, preBits: 9, preBeta: 1, cut: 650, lpBits: 2.5, lpBeta: 1 };

  class AfskDemod {
    // onFrame(bytes) は FCS が合ったフレームごとに呼ぶ（FCS の 2 バイトを除いたもの）
    constructor(rate, onFrame, opt) {
      opt = Object.assign({}, FILTER, opt);          // 試験で幅・長さを変えられるように
      this.rate = rate;
      this.onFrame = onFrame;
      // 前: 2 つの音のあたりだけを通す。後: 1200・2200 Hz との掛け算のあと、ビットの速さより速い揺れを落とす
      const sps = rate / A.AFSK_BAUD;                // 1 ビットの点の数
      this.pre = firFilter(bandpassTaps(opt.lo / rate, opt.hi / rate, odd(opt.preBits * sps), opt.preBeta));
      const lp = lowpassTaps(opt.cut / rate, odd(opt.lpBits * sps), opt.lpBeta);
      this.lps = [0, 1, 2, 3].map(() => firFilter(lp));   // mark re・im、space re・im
      this.wm = 2 * Math.PI * A.MARK_HZ / rate;
      this.ws = 2 * Math.PI * A.SPACE_HZ / rate;
      this.t = 0;
      const step = A.AFSK_BAUD / rate;               // ビットの時計
      const block = (bytes, check) => this.block(bytes, check);
      this.slicers = GAINS.map((g) => new Slicer(g, step, (bits, tones, confs) => this.frame(bits, g, tones, confs), opt.pll, block));
      this.recent = [];                              // いくつもの係が同じフレームを読むので 1 回にまとめる
      this.level = 0;                                // 音の大きさ（RMS に近い値。表示用）
      this.hits = {};                                // どの g で読めたか（調べる用）
      this.fixed = 0;                                // 直して読めた数
      this.held = [];                                // 怪しい音を直して読めたもの。FX.25 のかたまりの途中なら、終わりまで出さずに待つ
      this.fxBlocks = 0; this.fxFrames = 0;          // FX.25 で直せたかたまり・それで初めて読めたフレームの数
      // もう 1 組: 1200・2200 Hz それぞれの強さを、山と谷を追って 0〜1 にそろえてから比べる係。
      // 強調のずれ（どちらかの音が弱い）を g の段の間でも合わせられる
      this.agc = [{ pk: 0, vl: 0 }, { pk: 0, vl: 0 }];
      const sec = (x) => 1 - Math.exp(-1 / (x * rate));
      this.atk = sec(0.0002); this.dec = sec(0.5);
      this.agcSlicers = [0.85, 1, 1.18].map((g) => new Slicer(g, step, (bits, tones, confs) => this.frame(bits, 'a' + g, tones, confs), opt.pll, block));
    }

    push(samples) {
      for (let k = 0; k < samples.length; k++) {
        const x = this.pre(samples[k]);
        this.level = this.level * 0.9995 + x * x * 0.0005;
        const pm = this.wm * this.t, ps = this.ws * this.t;
        this.t++;
        if (this.t > 1e9) this.t = 0;                // 長く聞いても数が大きくなりすぎないように（位相が少しずれるだけ）
        const v0 = x * Math.cos(pm), v1 = -x * Math.sin(pm), v2 = x * Math.cos(ps), v3 = -x * Math.sin(ps);
        const m = Math.hypot(this.lps[0](v0), this.lps[1](v1)), s = Math.hypot(this.lps[2](v2), this.lps[3](v3));
        for (const sl of this.slicers) sl.sample(m, s);
        const mn = this.norm(this.agc[0], m), sn = this.norm(this.agc[1], s);
        for (const sl of this.agcSlicers) sl.sample(mn, sn);
        this.sampleNo = (this.sampleNo || 0) + 1;
        if (this.held.length && !this.fxOpen()) { const h = this.held; this.held = []; for (const [body, g] of h) this.frame2(body, g); }
      }
    }

    // 強さを、追いかけている山と谷の間の 0.5〜1.5 にする
    norm(a, x) {
      a.pk += (x - a.pk) * (x > a.pk ? this.atk : this.dec);
      a.vl += (x - a.vl) * (x < a.vl ? this.atk : this.dec);
      const w = a.pk - a.vl;
      return w > 0 ? 0.5 + (x - a.vl) / w : 1;
    }

    fxOpen() { return this.slicers.some((s) => s.fx.open.length) || this.agcSlicers.some((s) => s.fx.open.length); }

    // FX.25 のかたまり: 誤りを直し、中のフレームのうち FCS が合ったものだけを通す
    block(bytes, check) {
      if (rsFix(bytes, check) < 0) return;
      this.fxBlocks++;
      for (const raw of flagged(bytes.subarray(0, bytes.length - check))) {
        const body = checkFcs(raw);
        if (!body) continue;
        this.held = [];                              // 正しく直せたので、推測で直したものは捨てる
        if (this.frame2(body, 'fx')) this.fxFrames++;
      }
    }

    frame(raw, g, tones, confs) {
      if (raw.length < 8 * 18 || raw.length > 8 * 340) return;
      const check = checkFcs;
      let body = check(raw);
      if (!body) {
        // いちばん怪しい（1200 と 2200 の差が小さい）音を 1 つか 2 つ反対にしてみる（ソフト判定）。試すのは 78 通りだけ（偶然 FCS が合う心配が小さい）。
        // 1 つの音を間違えると NRZI で 2 ビット崩れるので、ビットでなく音のほうを直す
        if (tones) {
          const r = raw.slice();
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
        if (this.fxOpen()) { this.held.push([body, g]); return; }   // 推測が違うこともあるので、FX.25 で直せるかを先に見る
      }
      this.frame2(body, g);
    }

    frame2(body, g) {
      this.hits[g] = (this.hits[g] || 0) + 1;
      const key = body.join(',');
      // 2.5 秒以内の同じものは 1 回にする（FX.25 は、ふつうに読めたあと、かたまりの終わり（最大 約 1.7 秒後）にもう一度読める）
      this.recent = this.recent.filter((r) => this.sampleNo - r.at < 2.5 * this.rate);
      if (this.recent.some((r) => r.key === key)) return false;
      this.recent.push({ key, at: this.sampleNo });
      this.onFrame(body);
      return true;
    }
  }

  // 直前の n 点の音を輪にして覚える（WAV の保存用）
  class Ring {
    constructor(n) { this.buf = new Float32Array(n); this.pos = 0; this.full = false; }
    push(x) { for (let i = 0; i < x.length; i++) { this.buf[this.pos++] = x[i]; if (this.pos >= this.buf.length) { this.pos = 0; this.full = true; } } }
    read() {                                           // 古い順に並べた写し
      if (!this.full) return this.buf.slice(0, this.pos);
      const out = new Float32Array(this.buf.length);
      out.set(this.buf.subarray(this.pos)); out.set(this.buf.subarray(0, this.pos), this.buf.length - this.pos);
      return out;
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

  const RX = { Ring, AfskDemod, parseFrame, parseMessage, parseThirdParty };
  if (typeof module !== 'undefined') module.exports = RX;
  else root.RX = RX;
})(typeof window !== 'undefined' ? window : this);

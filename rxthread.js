// 受信の音を画面と別のスレッドで受けて解読する（2026-12-23）。画面の処理が重なっても音が欠けないようにするため。
// 1 つのファイルを 2 つの所で使う: AudioWorklet（音を受け取って渡すだけ）と Worker（rx.js で解読し、直前の 30 秒を覚える）。
// Worker への音の入り口は 2 つ（2026-12-24）: direct = ブラウザーが受けた音をそのまま読む（パソコンが忙しくても欠けない）。start = AudioWorklet から受け取る（direct を使えない端末用）。
// rxui.js が ?v=版 を付けて読む。外へは何も送らない。
'use strict';

if (typeof registerProcessor === 'function') {
  registerProcessor('rx-tap', class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.buf = new Float32Array(4096); this.pos = 0; this.out = null;
      this.port.onmessage = (e) => { this.out = e.data; };   // Worker への口
    }
    process(inputs) {
      const x = inputs[0][0];
      if (!x || !this.out) return true;
      this.buf.set(x, this.pos); this.pos += x.length;
      if (this.pos >= this.buf.length) {
        const b = this.buf;
        this.out.postMessage(b, [b.buffer]);
        this.buf = new Float32Array(4096); this.pos = 0;
      }
      return true;
    }
  });
} else {
  importScripts('aprs.js' + self.location.search, 'rx.js' + self.location.search);
  let demod = null, ring = null, rate = 0, total = 0;
  const setup = (r, sec) => {
    rate = r;
    demod = new RX.AfskDemod(r, (bytes) => postMessage({ k: 'frame', bytes }));
    ring = new RX.Ring(Math.round(r * sec));
  };
  const audio = (x) => {
    total += x.length;
    demod.push(x);
    ring.push(x);
    postMessage({ k: 'level', level: demod.level, total, rate });
  };
  // MediaStreamTrackProcessor の音（ふつう 10 ms ずつ）を 1 本の音に混ぜ、4096 個ためてから解読する
  const direct = async (reader, sec) => {
    const buf = new Float32Array(4096);
    let pos = 0;
    for (;;) {
      const { value: a, done } = await reader.read();
      if (done) return;
      const n = a.numberOfFrames, ch = a.numberOfChannels, r = a.sampleRate;
      const x = new Float32Array(n), one = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        a.copyTo(one, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) x[i] += one[i] / ch;
      }
      a.close();
      if (r !== rate) { setup(r, sec); total = 0; pos = 0; }
      for (let i = 0; i < n;) {
        const m = Math.min(n - i, 4096 - pos);
        buf.set(x.subarray(i, i + m), pos); pos += m; i += m;
        if (pos === 4096) { audio(buf); pos = 0; }
      }
    }
  };
  onmessage = (e) => {
    const d = e.data;
    if (d.k === 'direct') {
      // 途中の異常は、ページ側の onerror に届くように投げ直す
      direct(d.readable.getReader(), d.sec).catch((err) => setTimeout(() => { throw err; }));
    } else if (d.k === 'start') {
      setup(d.rate, d.sec);
      d.port.onmessage = (ev) => audio(ev.data);
    } else if (d.k === 'rec') {
      const x = ring ? ring.read() : new Float32Array(0);
      postMessage({ k: 'rec', x }, [x.buffer]);
    }
  };
  postMessage({ k: 'ready' });
}

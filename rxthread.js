// 受信の音を画面と別のスレッドで受けて解読する（2026-12-23）。画面の処理が重なっても音が欠けないようにするため。
// 1 つのファイルを 2 つの所で使う: AudioWorklet（音を受け取って渡すだけ）と Worker（rx.js で解読し、直前の 30 秒を覚える）。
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
        this.out.postMessage({ x: b, end: currentFrame + x.length }, [b.buffer]);
        this.buf = new Float32Array(4096); this.pos = 0;
      }
      return true;
    }
  });
} else {
  importScripts('aprs.js' + self.location.search, 'rx.js' + self.location.search);
  let demod = null, ring = null, total = 0, gap = 0, next = null;
  const audio = (e) => {
    const { x, end } = e.data;
    if (next !== null) gap += end - x.length - next;         // 音の番号が飛んでいれば、欠けた数
    next = end; total += x.length;
    demod.push(x);
    ring.push(x);
    postMessage({ k: 'level', level: demod.level, total, gap });
  };
  onmessage = (e) => {
    const d = e.data;
    if (d.k === 'start') {
      demod = new RX.AfskDemod(d.rate, (bytes) => postMessage({ k: 'frame', bytes }));
      ring = new RX.Ring(Math.round(d.rate * d.sec));
      d.port.onmessage = audio;
    } else if (d.k === 'rec') {
      const x = ring ? ring.read() : new Float32Array(0);
      postMessage({ k: 'rec', x }, [x.buffer]);
    }
  };
  postMessage({ k: 'ready' });
}

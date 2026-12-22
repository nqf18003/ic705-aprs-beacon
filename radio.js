// 無線機（IC-705・IC-9700）と USB（Web Serial）で CI-V をやり取りする部品と、音を出す部品。画面にはさわらない。
// 試験ページ（app.js）は前からの自分のコードのまま。APRS のページ（beacon.js）がこれを使う。
'use strict';

const Radio = (() => {
  const CTRL = 0xE0;
  // 接続の一覧に出す機器: IC-705（Icom 0C26）と IC-9700（Silicon Labs CP210x）
  const FILTERS = [{ usbVendorId: 0x0C26 }, { usbVendorId: 0x10C4, usbProductId: 0xEA60 }];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (arr) => Array.from(arr, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

  // 周波数（BCD 5 バイト、下の桁から）
  function bcdToHz(b) {
    let hz = 0;
    for (let i = 4; i >= 0; i--) hz = hz * 100 + (b[i] >> 4) * 10 + (b[i] & 0x0F);
    return hz;
  }
  function hzToBcd(hz) {
    const out = [];
    for (let i = 0; i < 5; i++) { const two = hz % 100; out.push(((two / 10 | 0) << 4) | (two % 10)); hz = Math.floor(hz / 100); }
    return out;
  }

  // ---- GPS（CI-V 23 00「自分の位置」。データ 27 バイト、IC-705 CI-V リファレンスの p.21 の並び） ----
  // 緯度 5 バイト: [度10 度1][分10 分1][分.1 分.01][分.001 0][0 N=1/S=0]
  // 経度 6 バイト: [0 度100][度10 度1][分10 分1][分.1 分.01][分.001 0][0 E=1/W=0]
  // 測れていない（電源を入れてから一度も）ときは FF で埋まる → 数字でないので「位置なし」になる
  function nibbles(bytes) {
    const out = [];
    for (const b of bytes) {
      const hi = b >> 4, lo = b & 0x0F;
      if (hi > 9 || lo > 9) return null;
      out.push(hi, lo);
    }
    return out;
  }
  function decodeLat(b) {
    const n = nibbles(b.slice(0, 4));
    if (!n || (b[4] >> 4) !== 0 || (b[4] & 0x0F) > 1) return null;
    const v = n[0] * 10 + n[1] + ((n[2] * 10 + n[3]) * 1000 + n[4] * 100 + n[5] * 10 + n[6]) / 60000;
    return (b[4] & 0x0F) ? v : -v;
  }
  function decodeLon(b) {
    const n = nibbles(b.slice(0, 5));
    if (!n || (b[5] >> 4) !== 0 || (b[5] & 0x0F) > 1) return null;
    const v = n[1] * 100 + n[2] * 10 + n[3] + ((n[4] * 10 + n[5]) * 1000 + n[6] * 100 + n[7] * 10 + n[8]) / 60000;
    return (b[5] & 0x0F) ? v : -v;
  }
  // デモ用に、位置を同じ並びにする
  function encodeLat(v) {
    const s = v >= 0 ? 1 : 0; v = Math.abs(v);
    const d = Math.floor(v), mt = Math.round((v - d) * 60000);   // 分の 1/1000
    const m = Math.floor(mt / 1000), f = mt % 1000;
    const b = (hi, lo) => (hi << 4) | lo;
    return [b(d / 10 | 0, d % 10), b(m / 10 | 0, m % 10), b(f / 100 | 0, (f / 10 | 0) % 10), b(f % 10, 0), s];
  }
  function encodeLon(v) {
    const s = v >= 0 ? 1 : 0; v = Math.abs(v);
    const d = Math.floor(v), mt = Math.round((v - d) * 60000);
    const m = Math.floor(mt / 1000), f = mt % 1000;
    const b = (hi, lo) => (hi << 4) | lo;
    return [b(0, d / 100 | 0), b((d / 10 | 0) % 10, d % 10), b(m / 10 | 0, m % 10), b(f / 100 | 0, (f / 10 | 0) % 10), b(f % 10, 0), s];
  }
  // 23 00 の返事のデータ（27 バイト）→ { lat, lon, utc }。位置が無ければ null
  function decodeGps(data) {
    if (!data || data.length < 27) return null;
    const lat = decodeLat(data.slice(0, 5)), lon = decodeLon(data.slice(5, 11));
    if (lat == null || lon == null) return null;
    const t = nibbles(data.slice(20, 27));   // 年 4 桁・月・日・時・分・秒（UTC）
    const utc = t ? `${t.slice(0, 4).join('')}-${t[4]}${t[5]}-${t[6]}${t[7]} ${t[8]}${t[9]}:${t[10]}${t[11]}:${t[12]}${t[13]}` : '';
    return { lat, lon, utc };
  }

  // ---- WebUSB（Android 用）----
  // IC-705（Icom 0C26）: CDC-ACM が 2 組。口 0・1 = CI-V（パソコンの COM16）、口 2・3 = USB(B)（COM17）。2026-12-15 Android で確かめた（usbcheck）。
  // IC-9700（Silicon Labs 10C4 の CP210x）: メーカー独自の口。Windows では COM が 2 つ（番号の小さいほうが CI-V）。
  //   1 台に口が 2 つある形か、別々の機器が 2 台ある形かは未確認 → 口が 1 つなら返事で CI-V かを確かめる（CivLink.openUsb）。
  // 1 台の機器を CI-V と DV データで分け合う。port 0 = CI-V、port 1 = DV データ
  const USB_VENDORS = [0x0C26, 0x10C4];
  const usbShared = { dev: null, users: 0, pickNext: false };
  const isCp210x = (dev) => dev.vendorId === 0x10C4;
  // IC-9700 の 2 つの口は USB の製造番号の末尾で分かれる（Windows で見た: …_A = CI-V（COM9）、…_B = DV データ（COM10）。2026-12-19）。
  // 'A' / 'B'、分からなければ null。B（DV データ）に CI-V の命令を書くと、本体の DV Data TX が Auto のとき電波が出る（2026-12-20 Android で起きた）ので、
  // 口は書き込まずにこれで見分ける。製造番号そのものは画面にもログにも出さない
  // Windows の機器 ID は空白を _ に置き換えるので、本当の製造番号は「IC-9700 …… A」のように空白区切りの見込み（2026-12-20 Android で _ の形では見分けられなかった）
  const cpSide = (dev) => { const m = /(?:^|[\s_-])([AB])\s*$/i.exec(((dev && dev.serialNumber) || '').trim()); return m ? m[1].toUpperCase() : null; };
  // 案内用に製造番号の形だけ出す（数字は # に伏せる。空なら「読めません」）
  const serialShape = (dev) => { const t = (dev && dev.serialNumber) || ''; return t ? `「${t.replace(/[0-9]/g, '#').replace(/ /g, '␣')}」` : L('読めません', '(unreadable)'); };
  class UsbSerial {
    // own: 分け合わない別の機器（IC-9700 の DV データの口が別の CP210x のとき）
    constructor(port, log, own) { this.port = port; this.log = log || (() => {}); this.own = own || null; this.dev = null; this.isOpen = false; this.counted = false; }
    static available() { return typeof navigator !== 'undefined' && 'usb' in navigator; }
    // 許可済みでつながっている機器（IC-705 を先に）
    static async known() {
      const all = (await navigator.usb.getDevices()).filter((d) => USB_VENDORS.includes(d.vendorId));
      const rank = (d) => (!isCp210x(d) ? 0 : cpSide(d) === 'A' ? 1 : 2);
      return all.sort((x, y) => rank(x) - rank(y));
    }
    static pick() { return navigator.usb.requestDevice({ filters: USB_VENDORS.map((v) => ({ vendorId: v })) }); }
    static async prepare(dev) {
      if (!dev.opened) await dev.open();
      if (!dev.configuration) await dev.selectConfiguration(dev.configurations[0].configurationValue);
      return dev;
    }
    static async use(dev) {
      await UsbSerial.prepare(dev);
      usbShared.dev = dev;
      return dev;
    }
    static async device() {
      if (usbShared.dev) return usbShared.dev;
      const devs = await UsbSerial.known();
      return UsbSerial.use(devs[0] || await UsbSerial.pick());
    }
    // だれも使っていなければ機器を閉じる
    static async release() {
      if (usbShared.users || !usbShared.dev) return;
      const d = usbShared.dev; usbShared.dev = null;
      try { await d.close(); } catch (e) { /* 無視 */ }
    }
    async open(baud, onBytes, onEnd) {
      const dev = this.own ? await UsbSerial.prepare(this.own) : await UsbSerial.device();
      this.cp = isCp210x(dev);
      if (this.cp) {
        const nums = dev.configuration.interfaces
          .filter((i) => i.alternates[0].endpoints.some((e) => e.type === 'bulk'))
          .map((i) => i.interfaceNumber).sort((x, y) => x - y);
        const n = nums[this.port];
        if (n == null) { const e = new Error(L('USB のシリアルポートが見つかりません', 'No USB serial interface found')); e.noPort = true; throw e; }
        this.ctlIfc = n; this.dataIfc = n;
      } else {
        this.ctlIfc = this.port * 2; this.dataIfc = this.port * 2 + 1;
      }
      const ifc = dev.configuration.interfaces.find((i) => i.interfaceNumber === this.dataIfc);
      if (!ifc) throw new Error(L(`USB のインターフェース ${this.dataIfc} がありません`, `USB interface ${this.dataIfc} not found`));
      const eps = ifc.alternates[0].endpoints;
      const epIn = eps.find((e) => e.type === 'bulk' && e.direction === 'in');
      const epOut = eps.find((e) => e.type === 'bulk' && e.direction === 'out');
      if (!epIn || !epOut) throw new Error(L(`USB のインターフェース ${this.dataIfc} はシリアルではありません`, `USB interface ${this.dataIfc} is not a serial port`));
      this.epIn = epIn.endpointNumber; this.epOut = epOut.endpointNumber;
      this.inSize = epIn.packetSize || 64;
      if (!this.own) { usbShared.users++; this.counted = true; }
      this.dev = dev; this.isOpen = true;
      try {
        for (const n of new Set([this.ctlIfc, this.dataIfc])) await dev.claimInterface(n);
      } catch (e) { await this.close(); throw new Error(L(`USB のポートを使えません（ほかのアプリが使っていたら閉じてください。${e.message}）`, `Cannot use the USB port (close any other app that is using it. ${e.message})`)); }
      try {
        if (this.cp) {
          // CP210x はメーカー独自の命令（usbcheck と同じ。Linux の cp210x ドライバーの値）
          const ven = (request, value, data) => dev.controlTransferOut({ requestType: 'vendor', recipient: 'interface', request, value, index: this.dataIfc }, data);
          const b = new ArrayBuffer(4); new DataView(b).setUint32(0, baud, true);
          await ven(0x00, 0x0001);      // IFC_ENABLE（口を開く）
          await ven(0x07, 0x0300);      // SET_MHS DTR・RTS をオフ（USB SEND などで送信にならないように。開いてすぐ）
          await ven(0x1E, 0, b);        // SET_BAUDRATE
          await ven(0x03, 0x0800);      // SET_LINE_CTL 8N1
          await ven(0x07, 0x0300);      // SET_MHS もう一度
        } else {
          const lc = new ArrayBuffer(7); const v = new DataView(lc);
          v.setUint32(0, baud, true); v.setUint8(4, 0); v.setUint8(5, 0); v.setUint8(6, 8);
          const ctl = (request, value, data) => dev.controlTransferOut({ requestType: 'class', recipient: 'interface', request, value, index: this.ctlIfc }, data);
          await ctl(0x20, 0, lc);       // SET_LINE_CODING（速さ・8N1）
          await ctl(0x22, 0x0000);      // DTR・RTS をオフ（USB SEND などで送信にならないように）
        }
      } catch (e) {
        if (this.cp) { await this.close(); throw new Error(L(`IC-9700 の USB のポートを開けませんでした（${e.message}）`, `Could not open the IC-9700 USB port (${e.message})`)); }
        this.log(L(`USB の設定ができませんでした（${e.message}）。そのまま使います`, `Could not configure USB (${e.message}). Using it as is`));
      }
      this.loop(onBytes, onEnd);
    }
    async loop(onBytes, onEnd) {
      while (this.isOpen) {
        try {
          const r = await this.dev.transferIn(this.epIn, this.inSize);
          if (r.status === 'stall') { await this.dev.clearHalt('in', this.epIn); continue; }
          if (r.data && r.data.byteLength) onBytes(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
        } catch (e) {
          if (this.isOpen) { this.log(L(`USB が読めなくなりました（${e.message}）`, `USB can no longer be read (${e.message})`)); onEnd(); }
          return;
        }
      }
    }
    async write(u8) {
      if (!this.isOpen) throw new Error(L('USB に接続していません', 'Not connected via USB'));
      const r = await this.dev.transferOut(this.epOut, u8);
      if (r.status !== 'ok') throw new Error(L(`USB に送れませんでした（${r.status}）`, `Could not send over USB (${r.status})`));
    }
    async close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      if (this.cp) {
        try { await this.dev.controlTransferOut({ requestType: 'vendor', recipient: 'interface', request: 0x00, value: 0x0000, index: this.dataIfc }); } catch (e) { /* 無視 */ }
      }
      for (const n of new Set([this.dataIfc, this.ctlIfc])) { try { await this.dev.releaseInterface(n); } catch (e) { /* 無視 */ } }
      if (this.own) { try { await this.dev.close(); } catch (e) { /* 無視 */ } return; }
      if (this.counted) { usbShared.users = Math.max(0, usbShared.users - 1); this.counted = false; }
      await UsbSerial.release();
    }
  }

  // ---- CI-V の接続（本物は Web Serial か WebUSB、試しはデモ） ----
  class CivLink {
    constructor({ log, onClose }) {
      this.log = log || (() => {});
      this.onClose = onClose || (() => {});
      this.addr = 0xA4;
      this.port = null; this.writer = null; this.reader = null; this.demo = null;
      this.rxBuf = []; this.waiters = [];
      this.isIc9700 = false;
    }
    get connected() { return !!(this.writer || this.demo); }

    // Android: WebUSB。IC-705 は口 0・1。IC-9700（CP210x）は返事で CI-V の口かを確かめる
    // （CP210x が 2 つ見えるとき、もう一方は CI-V でない見込み。返事がなければ次の「接続」で選び直してもらう）
    async openUsb(baud) {
      let devs = usbShared.pickNext ? [] : await UsbSerial.known();
      const picked = !devs.length;
      if (picked) devs = [await UsbSerial.pick()];
      usbShared.pickNext = false;
      // IC-9700 は A（CI-V）の口だけ使う。B（DV データ）や見分けられない口には何も書かない
      if (picked && isCp210x(devs[0]) && cpSide(devs[0]) !== 'A') {
        usbShared.pickNext = true;
        throw new Error(cpSide(devs[0]) === 'B'
          ? L('それは IC-9700 の DV データのポートです。もう一度「接続」を押して、もう一方を選んでください', 'That is the IC-9700 DV data port. Press "Connect" again and choose the other one')
          : L(`この USB 機器が IC-9700 の CI-V のポートか分かりません（安全のため、確認のコマンドも送りません。製造番号の形: ${serialShape(devs[0])}）。もう一方があればそちらを選んでください`, `Cannot tell whether this USB device is the IC-9700 CI-V port (for safety, no test command is sent either. Serial number pattern: ${serialShape(devs[0])}). If there is another one, choose that`));
      }
      devs = devs.filter((d) => !isCp210x(d) || cpSide(d) === 'A');
      let err = null;
      for (const dev of devs) {
        const u = new UsbSerial(0, this.log);
        try {
          await UsbSerial.use(dev);
          this.usb = u;
          await u.open(baud, (b) => this.onBytes(b), () => { if (this.usb === u) this.close(); });
        } catch (e) {
          err = e; this.usb = null;
          await u.close(); await UsbSerial.release();
          continue;
        }
        this.isIc9700 = isCp210x(dev);
        this.writer = { write: (bytes) => u.write(bytes), releaseLock() {} };
        if (!this.isIc9700) return;
        // IC-9700（A の口）: 周波数を読んで確かめる（アドレスは A2。ほかにしていたらそれも）
        const keep = this.addr;
        let ok = false;
        for (const a of new Set([0xA2, keep])) { this.addr = a; if (await this.readFreq() != null) { ok = true; break; } }
        this.addr = keep;
        if (ok) return;
        this.log(L('IC-9700 の CI-V のポートですが、応答がありません', 'This is the IC-9700 CI-V port, but there is no reply'));
        this.writer = null; this.usb = null;
        await u.close();
      }
      usbShared.pickNext = true;
      if (err) throw err;
      throw new Error(devs.length ? L('IC-9700 から CI-V の応答がありません。本体の電源と CI-V アドレス（A2）を確かめて、もう一度「接続」を押してください', 'No CI-V reply from the IC-9700. Check the power and the CI-V address (A2), then press "Connect" again')
        : L('IC-9700 の CI-V のポートが許可されていません。もう一度「接続」を押して、IC-9700 のポートを選んでください（同じ名前が 2 つ表示されます。違っていたら案内します）', 'The IC-9700 CI-V port has not been permitted. Press "Connect" again and choose the IC-9700 port (if two with the same name appear, you will be told if it is the wrong one)'));
    }

    async openSerial(baud) {
      this.port = await navigator.serial.requestPort({ filters: FILTERS });
      const info = this.port.getInfo ? this.port.getInfo() : {};
      this.isIc9700 = info.usbVendorId === 0x10C4;
      await this.port.open({ baudRate: baud, bufferSize: 4096 });
      // DTR・RTS はオフ（本体の USB SEND などに使われていると送信になってしまうため）
      try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch (e) { this.log(L(`DTR・RTS をオフにできませんでした（${e.message}）`, `Could not turn DTR/RTS off (${e.message})`)); }
      this.writer = this.port.writable.getWriter();
      this.reader = this.port.readable.getReader();
      this.readLoop();
    }

    async readLoop() {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) this.onBytes(value); else await sleep(20);
        }
      } catch (e) { this.log(L(`読めなくなりました（${e.message}）`, `Can no longer read (${e.message})`)); }
      if (this.port) await this.close();
    }

    // kind '9700' = IC-9700 のまね（メイン・サブの選び 07 D0 を受ける。sub144 ならサブが 144 MHz 帯で、メインを 144 にできない）
    openDemo(kind, sub144) {
      this.demo = new DemoRadio((bytes) => this.onBytes(bytes), kind === '9700', !!sub144);
      this.isIc9700 = kind === '9700';
      this.log(L(`デモの無線機${this.isIc9700 ? '（IC-9700）' : ''}に接続しました（電波は出ません）`, `Connected to the demo radio${this.isIc9700 ? ' (IC-9700)' : ''} (no RF is transmitted)`));
    }

    async close() {
      const p = this.port;
      this.port = null;
      if (p) {
        try { await this.reader.cancel(); } catch (e) { /* 無視 */ }
        try { this.reader.releaseLock(); } catch (e) { /* 無視 */ }
        try { this.writer.releaseLock(); } catch (e) { /* 無視 */ }
        try { await p.close(); } catch (e) { /* 無視 */ }
      }
      const u = this.usb;
      this.usb = null;
      if (u) await u.close();
      const was = this.connected;
      this.writer = null; this.reader = null; this.demo = null;
      if (was) this.onClose();
    }

    get isUsb() { return !!this.usb; }

    onBytes(bytes) {
      for (const b of bytes) {
        this.rxBuf.push(b);
        if (b !== 0xFD) continue;
        const s = this.rxBuf.lastIndexOf(0xFE, this.rxBuf.length - 2);
        const frame = s >= 1 && this.rxBuf[s - 1] === 0xFE ? this.rxBuf.slice(s - 1) : null;
        this.rxBuf = [];
        if (frame && this.tap) this.tap(frame);   // 実験: 来たものをすべて見る（レピーターの返事を調べるため）
        // 自分あて（E0）の返事だけを見る。自分の送ったもののこだまと、本体から来る知らせ（00 あて。送信のたびに
        // 送信の周波数も来るので、今の周波数と取り違える。2026-12-15）は見ない
        if (!frame || frame.length < 6 || frame[2] !== CTRL) continue;
        const body = frame.slice(4, -1);
        this.waiters = this.waiters.filter((w) => { if (w.match(body)) { w.resolve(body); return false; } return true; });
      }
    }

    async send(cmd) {
      const bytes = [0xFE, 0xFE, this.addr, CTRL, ...cmd, 0xFD];
      if (this.demo) return this.demo.write(bytes);
      if (!this.writer) throw new Error(L('接続していません', 'Not connected'));
      await this.writer.write(new Uint8Array(bytes));
    }

    // 送って返事を待つ（来なければ null）
    ask(cmd, match, ms = 1000) {
      return new Promise((resolve) => {
        const w = { match, resolve };
        this.waiters.push(w);
        setTimeout(() => { if (this.waiters.includes(w)) { this.waiters = this.waiters.filter((x) => x !== w); resolve(null); } }, ms);
        // 送れなかった（切断など）ときは、時間切れを待たずに「返事なし」にする
        this.send(cmd).catch((e) => { this.log(L(`送れませんでした（${e.message}）`, `Could not send (${e.message})`)); this.waiters = this.waiters.filter((x) => x !== w); resolve(null); });
      });
    }

    // 03 の返事。来なければもう一度送る
    async readFreq() {
      for (let i = 0; i < 2; i++) {
        const b = await this.ask([0x03], (x) => x[0] === 0x03 && x.length >= 6);
        if (b) return bcdToHz(b.slice(1, 6));
      }
      return null;
    }

    // { lat, lon, utc } / 'nofix'（GPS はあるが位置なし）/ 'none'（GPS の命令が無い機種）/ null（返事なし）
    async readGps() {
      const b = await this.ask([0x23, 0x00], (x) => (x[0] === 0x23 && x[1] === 0x00) || x[0] === 0xFA);
      if (!b) return null;
      if (b[0] === 0xFA) return 'none';
      return decodeGps(b.slice(2)) || 'nofix';
    }

    // スケルチが開いている（だれかが送信中）なら true。分からなければ null
    async squelchOpen() {
      const b = await this.ask([0x15, 0x01], (x) => (x[0] === 0x15 && x[1] === 0x01) || x[0] === 0xFA, 600);
      if (!b || b[0] === 0xFA || b.length < 3) return null;
      return b[2] === 0x01;
    }

    // 設定の命令を送り、FB（受け付けた）なら true
    async cmdOk(cmd) {
      const b = await this.ask(cmd, (x) => x[0] === 0xFB || x[0] === 0xFA, 1200);
      return !!b && b[0] === 0xFB;
    }
    // 読む命令。返事の中身（命令の後ろ）か null
    async read(cmd, ms = 800) {
      const n = cmd.length;
      const b = await this.ask(cmd, (x) => (x.length > n && cmd.every((c, i) => x[i] === c)) || x[0] === 0xFA, ms);
      return b && b[0] !== 0xFA ? b.slice(n) : null;
    }

    setFreq(hz) { return this.cmdOk([0x05, ...hzToBcd(hz)]); }
    // IC-9700: 07 D0 = メインバンドを選ぶ（送信はメインで出るので、切り替えはメインに対して行う）
    selectMain() { return this.cmdOk([0x07, 0xD0]); }
    // 26 00: 今の VFO の [モード, DATA, フィルター]。FM=05・DV=17
    readMode() { return this.read([0x26, 0x00]); }
    setMode(mode, data, fil) { return this.cmdOk([0x26, 0x00, mode, data, fil]); }
    setModeOnly(mode) { return this.cmdOk([0x06, mode]); }
    // 0F: 10=シンプレックス・11=マイナス・12=プラス
    // IC-9700 は 0F を読むといつも 00 を返す（2026-12-19 実機。シフトなしでも DUP+ のあとでも）→ 分からない（null）として扱う
    async readDuplex() { const b = await this.read([0x0F]); if (!b || !b.length) return null; return this.isIc9700 && b[0] === 0x00 ? null : b[0]; }
    setDuplex(v) { return this.cmdOk([0x0F, v]); }
    // 1C 00: 送信中なら true・受信中なら false・分からなければ null（144.660 に固定するとき、手で送信中なら触らないため。2026-12-19）
    async readTx() { const b = await this.read([0x1C, 0x00]); return b && b.length ? b[0] === 0x01 : null; }
    // 0C・0D: 送信のずれ（100 Hz 単位の BCD、3 バイト、下の桁から）
    async readOffset() {
      const b = await this.read([0x0C]);
      if (!b || b.length < 3) return null;
      let v = 0;
      for (let i = b.length - 1; i >= 0; i--) v = v * 100 + (b[i] >> 4) * 10 + (b[i] & 0x0F);
      return v * 100;
    }
    setOffset(hz) {
      let v = Math.round(hz / 100);
      const out = [];
      for (let i = 0; i < 3; i++) { const two = v % 100; out.push(((two / 10 | 0) << 4) | (two % 10)); v = Math.floor(v / 100); }
      return this.cmdOk([0x0D, ...out]);
    }
    // 1F 01: D-STAR の送信のコールサイン（相手先・RPT1・RPT2 の 8 文字ずつ）
    async readDvCalls() {
      const b = await this.read([0x1F, 0x01]);
      return b && b.length >= 24 ? String.fromCharCode(...b.slice(0, 24)) : null;
    }
    setDvCalls(ur, r1, r2) {
      const pad = (s) => (s + '        ').slice(0, 8);
      const text = pad(ur) + pad(r1) + pad(r2);
      return this.cmdOk([0x1F, 0x01, ...[...text].map((c) => c.charCodeAt(0))]);
    }

    // 送信（true）・受信（false）。本体が受け付けたら true
    async ptt(on) {
      const b = await this.ask([0x1C, 0x00, on ? 0x01 : 0x00], (x) => x[0] === 0xFB || x[0] === 0xFA, 600);
      return !!b && b[0] === 0xFB;
    }

    // ページを閉じるときなど、返事を待たずに受信へ戻す
    pttOffNow() {
      const bytes = new Uint8Array([0xFE, 0xFE, this.addr, CTRL, 0x1C, 0x00, 0x00, 0xFD]);
      if (this.demo) this.demo.write(Array.from(bytes));
      else if (this.writer) this.writer.write(bytes).catch(() => {});
    }
  }

  // USB の B（DV データ）: 送信中に流した文字が D-STAR の遅いデータに載る。読んだものは捨てる
  class DataPort {
    constructor({ log, onClose }) { this.log = log || (() => {}); this.onClose = onClose || (() => {}); this.port = null; this.writer = null; this.reader = null; this.demo = false; }
    get connected() { return !!(this.writer || this.demo); }
    // Android: WebUSB の DV データの口（IC-705 は口 2・3。CI-V と同じ機器を分け合う）
    // IC-9700（CP210x）で CI-V の機器に口が 1 つしかなければ、もう 1 台の CP210x を DV データにする。
    // 許可済みでなければ、pick のとき（ボタンを押したとき）だけ選ぶ画面を出す
    async openUsb(baud, pick) {
      const end = () => { if (this.usb === u) this.close(); };
      let u = new UsbSerial(1, this.log);
      this.usb = u;
      try {
        await u.open(baud, () => {}, end);
      } catch (e) {
        this.usb = null;
        const civ = usbShared.dev;
        if (!e.noPort || !civ || !isCp210x(civ)) throw e;
        // DV データは製造番号の末尾が B の口だけ（A は CI-V）
        let dev = (await UsbSerial.known()).find((d) => isCp210x(d) && d !== civ && cpSide(d) === 'B');
        if (!dev) {
          if (!pick) throw new Error(L('IC-9700 の DV データは別の USB のポートです。「USB で接続」を押して、CI-V と違うほう（同じ名前のもう一方）を選んでください', 'The IC-9700 DV data is on a separate USB port. Press "Connect via USB" and choose the one that is not CI-V (the other one with the same name)'));
          dev = await UsbSerial.pick();
          if (dev === civ || cpSide(dev) === 'A') throw new Error(L('それは CI-V のポートです。もう一度「USB で接続」を押して、もう一方を選んでください', 'That is the CI-V port. Press "Connect via USB" again and choose the other one'));
          if (!isCp210x(dev) || cpSide(dev) !== 'B') throw new Error(L(`IC-9700 の DV データのポートか分かりません（製造番号の形: ${serialShape(dev)}）。CI-V と同じ名前のもう一方を選んでください`, `Cannot tell whether this is the IC-9700 DV data port (serial number pattern: ${serialShape(dev)}). Choose the other one with the same name as CI-V`));
        }
        u = new UsbSerial(0, this.log, dev);
        this.usb = u;
        await u.open(baud, () => {}, end);
      }
      this.writer = { write: (bytes) => u.write(bytes), releaseLock() {} };
    }
    get isUsb() { return !!this.usb; }
    async open(baud) {
      this.port = await navigator.serial.requestPort({ filters: FILTERS });
      await this.port.open({ baudRate: baud, bufferSize: 4096 });
      try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch (e) { /* 無視 */ }
      this.writer = this.port.writable.getWriter();
      this.reader = this.port.readable.getReader();
      (async () => {
        try { for (;;) { const { value, done } = await this.reader.read(); if (done) break; if (!value || !value.length) await sleep(20); } } catch (e) { /* 無視 */ }
        if (this.port) await this.close();
      })();
    }
    openDemo() { this.demo = true; this.sentText = ''; }
    async write(text) {
      if (this.demo) { this.sentText += text; return; }
      if (!this.writer) throw new Error(L('DV データの COM ポートに接続していません', 'Not connected to the DV data COM port'));
      await this.writer.write(new Uint8Array([...text].map((c) => c.charCodeAt(0) & 0x7F)));
    }
    async close() {
      const p = this.port;
      this.port = null;
      if (p) {
        try { await this.reader.cancel(); } catch (e) { /* 無視 */ }
        try { this.reader.releaseLock(); } catch (e) { /* 無視 */ }
        try { this.writer.releaseLock(); } catch (e) { /* 無視 */ }
        try { await p.close(); } catch (e) { /* 無視 */ }
      }
      const u = this.usb;
      this.usb = null;
      if (u) await u.close();
      const was = this.connected;
      this.writer = null; this.reader = null; this.demo = false;
      if (was) this.onClose();
    }
  }

  // 偽の無線機（144.660 MHz・FM、GPS は東京駅、スケルチは閉じている）
  class DemoRadio {
    constructor(reply, is9700, sub144) {
      this.is9700 = is9700; this.sub144 = sub144; this.main = false;
      this.reply = (arr) => setTimeout(() => reply(new Uint8Array([0xFE, 0xFE, CTRL, 0xA4, ...arr, 0xFD])), 30);
      this.notify = (arr) => reply(new Uint8Array([0xFE, 0xFE, 0x00, 0xA4, ...arr, 0xFD]));   // 本体からの知らせ（00 あて）
      this.autoCall = false;
      this.hz = 145_000_000; this.tx = false; this.busyUntil = 0;
      this.mode = [0x05, 0x00, 0x01]; this.dup = 0x10; this.offset = [0x00, 0x00, 0x06]; this.calls = 'CQCQCQ                  ';
    }
    // レピーターの返事のコールサイン（IC-705・IC-9700 の CI-V リファレンスの並び。旗 00 02 = No reply）
    replyCalls() {
      const a = (s) => [...s].map((x) => x.charCodeAt(0));
      return [0x00, 0x02, ...a('JP3YIN A'), ...a('    '), ...a('JA1ABC  '), ...a('JP3YIN A'), ...a('JP3YIN A')];
    }
    write(bytes) {
      const c = bytes.slice(4, -1);
      if (c[0] === 0x03) this.reply([0x03, ...hzToBcd(this.hz)]);
      else if (c[0] === 0x05) {
        const hz = bcdToHz(c.slice(1, 6));
        // IC-9700 はメインとサブを同じバンドにできない
        if (this.is9700 && this.sub144 && hz >= 144e6 && hz < 146e6) this.reply([0xFA]);
        else { this.hz = hz; this.reply([0xFB]); }
      }
      else if (c[0] === 0x07 && c[1] === 0xD0 && this.is9700) { this.main = true; this.reply([0xFB]); }
      else if (c[0] === 0x26 && c.length === 2) this.reply([0x26, 0x00, ...this.mode]);
      else if (c[0] === 0x26) { this.mode = c.slice(2, 5); this.reply([0xFB]); }
      else if (c[0] === 0x06) { this.mode = [c[1], 0x00, 0x01]; this.reply([0xFB]); }
      // IC-9700 の実機はいつも 00。IC-705 の実機もシフトなしのとき 00 を返す（2026-12-20 のログ）ので、デモも 00 を返す
      else if (c[0] === 0x0F && c.length === 1) this.reply([0x0F, this.is9700 || this.dup === 0x10 ? 0x00 : this.dup]);
      // 00・01 はスプリットの切・入で、シフトは変わらない
      else if (c[0] === 0x0F) { if (c[1] >= 0x10 && c[1] <= 0x12) this.dup = c[1]; this.reply([0xFB]); }
      else if (c[0] === 0x0C) this.reply([0x0C, ...this.offset]);
      else if (c[0] === 0x0D) { this.offset = c.slice(1, 4); this.reply([0xFB]); }
      else if (c[0] === 0x1F && c[1] === 0x01 && c.length === 2) this.reply([0x1F, 0x01, ...[...this.calls].map((x) => x.charCodeAt(0))]);
      else if (c[0] === 0x1F && c[1] === 0x01) { this.calls = String.fromCharCode(...c.slice(2, 26)); this.reply([0xFB]); }
      else if (c[0] === 0x23 && c[1] === 0x00) {
        const now = new Date();
        const two = (n) => ((n / 10 | 0) << 4) | (n % 10);
        const y = now.getUTCFullYear();
        const data = [...encodeLat(35.6812), ...encodeLon(139.7671), ...new Array(9).fill(0),
          two(y / 100 | 0), two(y % 100), two(now.getUTCMonth() + 1), two(now.getUTCDate()), two(now.getUTCHours()), two(now.getUTCMinutes()), two(now.getUTCSeconds())];
        this.reply([0x23, 0x00, ...data]);
      } else if (c[0] === 0x15 && c[1] === 0x01) this.reply([0x15, 0x01, Date.now() < this.busyUntil ? 0x01 : 0x00]);
      else if (c[0] === 0x1C && c[1] === 0x00 && c.length === 2) this.reply([0x1C, 0x00, this.tx ? 0x01 : 0x00]);
      else if (c[0] === 0x1C && c[1] === 0x00) {
        // 送信を終えたら、レピーターの返事を受けたことにする（電源を入れてから何も受けていなければ FF 埋め。2026-12-17）
        if (this.tx && c[2] === 0x00 && this.mode && this.mode[0] === 0x17) {
          this.dvHeard = true; this.dvAt = Date.now();
          // 受けたコールサインの自動出力（20 00 00 01）が ON なら、レピーターの返事を受けたとき 20 00 01 で知らせる
          if (this.autoCall) setTimeout(() => this.notify([0x20, 0x00, 0x01, ...this.replyCalls()]), 400);
        }
        this.tx = c[2] === 0x01; this.reply([0xFB]);
      }
      else if (c[0] === 0x20 && c[1] === 0x00 && c[2] === 0x00) {
        if (c.length === 3) this.reply([0x20, 0x00, 0x00, this.autoCall ? 0x01 : 0x00]);
        else { this.autoCall = c[3] === 0x01; this.reply([0xFB]); }
      }
      else if (c[0] === 0x20 && c.length === 3 && c[2] === 0x02) {
        // 受けた DV の情報（IC-705 CI-V リファレンスの並び。中身はそれらしいもの）
        const a = (s) => [...s].map((x) => x.charCodeAt(0));
        // IC-9700 の実機は、受けたコールサインの自動出力（20 00 00）が OFF だと空白のまま（と見ている。2026-12-19）。ON なら記録する
        const heard = this.dvHeard && (!this.is9700 || this.autoCall);
        const none = this.is9700 ? [0x00, 0x00, ...new Array(36).fill(0x20)] : [0x00, 0x00, ...new Array(36).fill(0xFF)];
        // 受信の状態: 返事を受けている間（送信を止めて 0.2〜0.8 秒。実機は短いと見ている）は 信号あり＋声を受信中（50）、ほかは 00
        const sig = this.dvAt && Date.now() - this.dvAt > 200 && Date.now() - this.dvAt < 800 ? 0x50 : 0x00;
        const data = c[1] === 0x00 ? (heard ? this.replyCalls() : none)
          : c[1] === 0x01 ? [...a('DEMO REPLY          '), ...a('JP3YIN B'), ...a('    ')] : [sig];
        this.reply([0x20, c[1], 0x02, ...data]);
      }
      else this.reply([0xFA]);
    }
  }

  // ---- 音を出す（出し先を選べるときは選ぶ） ----
  class AudioOut {
    constructor({ log }) { this.log = log || (() => {}); this.devId = ''; this.volume = 0.5; this.current = null; this.stops = 0; }
    static canPickDevice() { return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype; }

    async listDevices() {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch (e) { this.log(L(`マイクの許可がないので、名前が表示されないことがあります（${e.name}）`, `Without microphone permission, device names may not be shown (${e.name})`)); }
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default');
      return devs.map((d) => ({ id: d.deviceId, label: d.label || L(`（名前なし ${d.deviceId.slice(0, 6)}）`, `(no name ${d.deviceId.slice(0, 6)})`) }));
    }

    // 選んだ出力先が使えるか（電波を出す前に確かめる。2026-12-22）。「既定の出力先」ならいつも true
    async ready() {
      const a = new Audio();
      if (!this.devId || !a.setSinkId) return true;
      try { await a.setSinkId(this.devId); return true; } catch (e) { this.log(L(`出力先を選べませんでした（${e.name}）`, `Could not select the output device (${e.name})`)); return false; }
    }

    stop() {
      this.stops++;
      if (this.current) { const a = this.current; this.current = null; a.pause(); a.dispatchEvent(new Event('ended')); }
    }

    // 鳴らし終わる（または止める）まで待つ。最後まで鳴らせたら true。選んだ出力先が使えなければ鳴らさない（別の所から音が出ないように）
    async play(samples, rate) {
      this.stop();
      const mark = this.stops;
      const url = URL.createObjectURL(new Blob([APRS.toWav(samples, rate)], { type: 'audio/wav' }));
      const a = new Audio(url);
      a.volume = this.volume;
      if (this.devId && a.setSinkId) {
        try { await a.setSinkId(this.devId); } catch (e) { this.log(L(`出力先を選べませんでした（${e.name}）`, `Could not select the output device (${e.name})`)); URL.revokeObjectURL(url); return false; }
      }
      if (this.stops !== mark) { URL.revokeObjectURL(url); return false; }   // 準備の間に止められた
      this.current = a;
      const done = new Promise((r) => a.addEventListener('ended', r, { once: true }));
      try { await a.play(); } catch (e) { this.log(L(`音を出せませんでした（${e.message}）`, `Could not play audio (${e.message})`)); this.current = null; URL.revokeObjectURL(url); return false; }
      await done;
      if (this.current === a) this.current = null;
      URL.revokeObjectURL(url);
      return this.stops === mark;
    }
  }

  return { CivLink, DataPort, UsbSerial, AudioOut, decodeGps, encodeLat, encodeLon, bcdToHz, hzToBcd, hex, sleep };
})();

if (typeof module !== 'undefined') module.exports = Radio;

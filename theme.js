// 画面の色（自動・明るい・暗い。2026-12-26 ユーザーの依頼）。開いたときに色がちらつかないよう、<head> で読む。
// 選んだものはこの端末の中（localStorage）だけに覚える。「自動」は端末の設定に合わせる。
// <html data-theme="light|dark"> を付けるだけで、色そのものは style.css にある。
'use strict';

(() => {
  const KEY = 'ic705beacon.theme', FIRST = 'dark';   // FIRST: まだ選んでいないときの色
  const HEAD = { light: '#eef1f4', dark: '#16181c' };   // 端末の上の帯の色（theme-color）
  const KINDS = ['auto', 'light', 'dark'];
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const read = () => { try { const v = localStorage.getItem(KEY); return KINDS.includes(v) ? v : FIRST; } catch (e) { return FIRST; } };
  let kind = read();
  const apply = () => {
    const t = kind === 'auto' ? (mq.matches ? 'dark' : 'light') : kind;
    document.documentElement.dataset.theme = t;
    const m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = HEAD[t];
    const sel = document.getElementById('theme');
    if (sel) sel.value = kind;
  };
  apply();
  mq.addEventListener('change', apply);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) apply(); });   // 裏にある間に端末の設定が変わったとき
  // ほかのタブで変えたとき（key が null は全部消したとき）
  window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) { kind = read(); apply(); } });
  document.addEventListener('DOMContentLoaded', () => {
    const sel = document.getElementById('theme');
    if (!sel) return;
    apply();
    sel.addEventListener('change', () => {
      kind = sel.value;
      try { localStorage.setItem(KEY, kind); } catch (e) { /* 覚えられなくても色は変わる */ }
      apply();
    });
  });
})();

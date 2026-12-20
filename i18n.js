// 画面の言葉の切り替え（日本語・英語。2026-12-20 ユーザーの依頼）。ほかのスクリプトより先に読む。
// 決め方: URL の ?lang=en / ?lang=ja → 前に選んだもの（localStorage）→ ブラウザーの言葉（日本語なら日本語、ほかは英語）。
// <script src="i18n.js" data-lang="ja"> のように data-lang を付けたページ（音の試験ページなど）は、その言葉に固定する。
// JS の文は L('日本語', 'English')、HTML は data-en="English"（中身を置き換える）・data-en-placeholder・data-en-aria-label・data-en-title・data-en-href（リンク先）。
'use strict';

const LANG_KEY = 'ic705beacon.lang';
const LANG = (() => {
  const fixed = document.currentScript && document.currentScript.dataset.lang;
  if (fixed === 'ja' || fixed === 'en') return fixed;
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'ja' || q === 'en') { try { localStorage.setItem(LANG_KEY, q); } catch (e) { /* 覚えられなくても動く */ } return q; }
  let s = null;
  try { s = localStorage.getItem(LANG_KEY); } catch (e) { /* 無視 */ }
  if (s === 'ja' || s === 'en') return s;
  return /^ja\b/i.test(navigator.language || '') ? 'ja' : 'en';
})();
const EN = LANG === 'en';
function L(ja, en) { return EN ? en : ja; }
document.documentElement.lang = LANG;

// HTML の data-en を当てる。ほかのスクリプトが欄にさわる前（body の最後、aprs.js などの前）に 1 回呼ぶ
function applyLang(root = document) {
  const sel = root.getElementById ? root.getElementById('lang') : null;
  if (sel) {
    sel.value = LANG;
    sel.addEventListener('change', () => {
      try { localStorage.setItem(LANG_KEY, sel.value); } catch (e) { /* 無視 */ }
      const u = new URL(location.href);
      u.searchParams.delete('lang');
      location.replace(u.href);   // 言葉を変えたら読み直す（JS の文も切り替えるため）
    });
  }
  if (!EN) return;
  for (const el of root.querySelectorAll('[data-en]')) el.innerHTML = el.dataset.en;
  for (const a of ['placeholder', 'aria-label', 'title', 'href']) {
    for (const el of root.querySelectorAll(`[data-en-${a}]`)) el.setAttribute(a, el.getAttribute(`data-en-${a}`));
  }
}

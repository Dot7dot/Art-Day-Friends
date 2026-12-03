// 主題：「經典」（白底淡橘）與「Chroma」（深色＋流動的漸層色光）。
// 選擇存在這台裝置的 localStorage；index.html 的小 inline script 會在畫面畫出來之前先套用，避免閃一下錯的主題。

import { icon } from './icons.js';
import { toast } from './ui.js';

const KEY = 'artday.theme';
const META = { classic: { color: '#ffffff', scheme: 'light' }, chroma: { color: '#141416', scheme: 'dark' } };

export function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'chroma' ? 'chroma' : 'classic';
}

function readSaved() {
  try { return localStorage.getItem(KEY) === 'chroma' ? 'chroma' : 'classic'; } catch { return 'classic'; }
}

function apply(theme) {
  const root = document.documentElement;
  if (theme === 'chroma') root.setAttribute('data-theme', 'chroma'); else root.removeAttribute('data-theme');
  const m = META[theme];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', m.color);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', m.scheme);
  const name = theme === 'chroma' ? 'Chroma' : '經典';
  document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
    b.setAttribute('aria-label', `更換主題（目前：${name}）`);
    b.title = `目前：${name}`;
    b.dataset.current = theme;
  });
}

/** 開 App 時呼叫：inline script 已經套過一次，這裡只是補上 meta 與按鈕狀態（inline script 被擋掉時也能正常運作）。 */
export function initTheme() {
  apply(readSaved());
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-theme-toggle]')) toggleTheme();
  });
}

export function toggleTheme() {
  const next = currentTheme() === 'chroma' ? 'classic' : 'chroma';
  const root = document.documentElement;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    root.classList.add('theme-anim'); // 短暫開啟顏色漸變（約 0.35 秒），之後移除，平常不佔效能
    clearTimeout(toggleTheme.t);
    toggleTheme.t = setTimeout(() => root.classList.remove('theme-anim'), 450);
  }
  apply(next);
  try { localStorage.setItem(KEY, next); } catch { /* 存不了就只有這次有效 */ }
  toast(next === 'chroma' ? '已換成 Chroma 主題' : '已換回經典主題');
}

/** 右上角的「更換主題」按鈕（頂部列與登入畫面共用）。 */
export function themeButtonHtml() {
  const name = currentTheme() === 'chroma' ? 'Chroma' : '經典';
  return `<button type="button" class="theme-btn" data-theme-toggle data-current="${currentTheme()}" aria-label="更換主題（目前：${name}）" title="目前：${name}">
    <span class="theme-btn-ico">${icon('palette', 16)}</span><span class="theme-btn-text">更換主題</span>
  </button>`;
}

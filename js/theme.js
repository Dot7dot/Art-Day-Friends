// 主題：「經典」（白底淡橘）、「Chroma」（深色＋流動的漸層色光）、「聖誕」（紅綠金、閃爍小燈與飄雪）。
// 選擇存在這台裝置的 localStorage；index.html 的小 inline script 會在畫面畫出來之前先套用，避免閃一下錯的主題。
//
// 聖誕節更新（2026）：更新後第一次打開的每一台裝置（不管之前選什麼、新使用者也一樣）都先套用聖誕主題一次，
// 用 localStorage 的 artday.theme.xmas2026Applied 記住「已經統一過了」；之後一律照使用者自己的選擇。
// 這段規則在 index.html 的 inline script 也有一份（要一起改）。

import { icon } from './icons.js';
import { toast } from './ui.js';
import { syncSnow } from './snow.js';

const KEY = 'artday.theme';
const MIGRATE_KEY = 'artday.theme.xmas2026Applied';
export const THEMES = {
  classic: { name: '經典', color: '#ffffff', scheme: 'light', desc: '白底、淡橘線條', toast: '已換回經典主題' },
  chroma: { name: 'Chroma', color: '#141416', scheme: 'dark', desc: '深色與流動的漸層光暈', toast: '已換成 Chroma 主題' },
  xmas: { name: '聖誕', color: '#9c1f19', scheme: 'light', desc: '紅綠金、閃爍小燈與飄雪', toast: '已換成聖誕主題' },
};
const ORDER = ['classic', 'chroma', 'xmas'];

export function currentTheme() {
  const t = document.documentElement.getAttribute('data-theme');
  return THEMES[t] ? t : 'classic';
}

/** 讀這台裝置的主題；還沒統一過就先改成聖誕（只做一次） */
function readSaved() {
  try {
    if (!localStorage.getItem(MIGRATE_KEY)) {
      localStorage.setItem(KEY, 'xmas');
      localStorage.setItem(MIGRATE_KEY, '1');
      return 'xmas';
    }
    const v = localStorage.getItem(KEY);
    return THEMES[v] ? v : 'classic';
  } catch { return 'xmas'; } // 讀不到儲存空間：使用者還沒選過，就是預設的聖誕
}

function apply(theme) {
  const root = document.documentElement;
  if (theme === 'classic') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
  const m = THEMES[theme];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', m.color);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', m.scheme);
  document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
    b.setAttribute('aria-label', `更換主題（目前：${m.name}）`);
    b.title = `目前：${m.name}`;
    b.dataset.current = theme;
  });
  syncSnow();
}

/** 開 App 時呼叫：inline script 已經套過一次，這裡只是補上 meta、按鈕狀態與飄雪（inline script 被擋掉時也能正常運作） */
export function initTheme() {
  apply(readSaved());
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-toggle]');
    if (btn) togglePicker(btn);
  });
}

export function setTheme(next, { announce = true } = {}) {
  if (!THEMES[next]) return;
  const root = document.documentElement;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    root.classList.add('theme-anim'); // 短暫開啟顏色漸變（約 0.35 秒），之後移除，平常不佔效能
    clearTimeout(setTheme.t);
    setTheme.t = setTimeout(() => root.classList.remove('theme-anim'), 450);
  }
  apply(next);
  try { localStorage.setItem(KEY, next); localStorage.setItem(MIGRATE_KEY, '1'); } catch { /* 存不了就只有這次有效 */ }
  if (announce) toast(THEMES[next].toast);
}

/** 右上角的「更換主題」按鈕（頂部列與登入畫面共用）。 */
export function themeButtonHtml() {
  const name = THEMES[currentTheme()].name;
  return `<button type="button" class="theme-btn" data-theme-toggle data-current="${currentTheme()}" aria-haspopup="dialog" aria-label="更換主題（目前：${name}）" title="目前：${name}">
    <span class="theme-btn-ico">${icon('palette', 16)}</span><span class="theme-btn-text">更換主題</span>
  </button>`;
}

// ── 主題選擇器（小浮層）──────────────────────────────

const SWATCH = {
  classic: '<span class="tp-sw tp-sw-classic" aria-hidden="true"><i></i><i></i><i></i></span>',
  chroma: '<span class="tp-sw tp-sw-chroma" aria-hidden="true"><i></i><i></i><i></i></span>',
  xmas: '<span class="tp-sw tp-sw-xmas" aria-hidden="true"><b></b><i></i><i></i><em></em></span>',
};

let pop = null, popBtn = null, offs = [];

function closePicker(refocus = true) {
  if (!pop) return;
  const b = popBtn;
  pop.remove(); pop = null; popBtn = null;
  offs.forEach((f) => f()); offs = [];
  b?.setAttribute('aria-expanded', 'false');
  if (refocus) b?.focus?.({ preventScroll: true });
}

function place() {
  if (!pop || !popBtn) return;
  const r = popBtn.getBoundingClientRect();
  const w = Math.min(330, window.innerWidth - 24);
  pop.style.width = `${w}px`;
  pop.style.top = `${Math.round(r.bottom + 12)}px`;
  pop.style.left = `${Math.round(Math.max(12, Math.min(window.innerWidth - w - 12, r.right - w)))}px`;
}

function paintPicker() {
  const cur = currentTheme();
  pop.innerHTML = `<div class="tp-head"><b>選擇主題</b><span class="muted small">只會記在這台裝置上</span></div>
    <div class="tp-list" role="radiogroup" aria-label="主題">
      ${ORDER.map((t) => `<button type="button" class="tp-opt${t === cur ? ' on' : ''}" role="radio" aria-checked="${t === cur}" data-theme-pick="${t}" tabindex="${t === cur ? 0 : -1}">
        ${SWATCH[t]}
        <span class="tp-meta"><b>${THEMES[t].name}</b><span>${THEMES[t].desc}</span></span>
        <span class="tp-check" aria-hidden="true">${t === cur ? icon('check', 18) : ''}</span>
      </button>`).join('')}
    </div>`;
}

function togglePicker(btn) {
  if (pop) { closePicker(); return; }
  popBtn = btn;
  btn.setAttribute('aria-expanded', 'true');
  pop = document.createElement('div');
  pop.className = 'theme-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '選擇主題');
  paintPicker();
  document.body.append(pop);
  place();
  requestAnimationFrame(() => pop?.classList.add('open'));
  pop.querySelector('.tp-opt.on')?.focus({ preventScroll: true });

  const onDown = (e) => { if (pop && !pop.contains(e.target) && !e.target.closest('[data-theme-toggle]')) closePicker(false); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closePicker(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const opts = [...pop.querySelectorAll('.tp-opt')];
      const i = opts.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const n = opts[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : opts.length - 1)) % opts.length];
      n.focus();
    }
  };
  const onClick = (e) => {
    const o = e.target.closest('[data-theme-pick]');
    if (!o) return;
    const t = o.dataset.themePick;
    const changed = t !== currentTheme();
    if (changed) setTheme(t);
    closePicker();
  };
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  pop.addEventListener('click', onClick);
  offs.push(() => document.removeEventListener('pointerdown', onDown, true), () => document.removeEventListener('keydown', onKey, true), () => window.removeEventListener('resize', place));
}

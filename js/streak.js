// 連勝寶石：名字旁邊的小寶石（連續畫畫的天數）、自己的連勝、領到新的一階時的小慶祝。
//
// 「連勝」＝連續的日子都有上傳圖片（文字貼文不算）。最近一次上傳在今天或昨天，連勝就還活著；否則是 0。
// （雲端以台灣時間 Asia/Taipei 的「今天」計算，和留言連續天數一樣；示範模式用這台裝置的今天。）
//
// 用法：版面裡在名字後面放 gemSlot(使用者 id)；畫面更新後這裡的 MutationObserver 會把同一輪出現的所有 id
// 湊成一次查詢（一次最多 200 人），結果在這次使用期間暫存（日期一換就清掉），再填進寶石。
// 資料庫還沒更新（沒有 user_streaks／my_streak）、或查不到時，寶石就是不顯示，其他功能不受影響。

import { dayKey } from './dates.js';
import { esc, toast } from './ui.js';
import { GEM_TIERS, gemTier, gemSvg } from './gems.js';

export { GEM_TIERS, gemTier, gemSvg };

let S = null; // app 的 state（要用 state.me、state.backend）
const cache = new Map();   // 使用者 id → 連勝天數（0 = 沒有）
const failedAt = new Map(); // 查失敗的 id → 時間（1 分鐘內不重查）
let cacheDay = null;
let unsupported = false;
let mine = null;           // { streak, best, lastDay }：自己的連勝（null = 還不知道）
let timer = 0;
let mineP = null;          // 正在查自己的連勝（避免重複查）

export const streakOn = () => !unsupported;
/** 自己的連勝：{ streak, best, lastDay }；還沒查到或沒有這個功能回傳 null */
export const myStreak = () => mine;

const CHUNK = 200;

function ensureDay() {
  const d = dayKey();
  if (cacheDay !== d) { cache.clear(); failedAt.clear(); mine = null; cacheDay = d; }
}

export function initStreaks(state) {
  S = state;
  if (initStreaks.done) return;
  initStreaks.done = true;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => hydrateGems(), 40);
  }).observe(document.body, { childList: true, subtree: true });
}

/** 登出或換帳號時清掉 */
export function resetStreaks() {
  cache.clear(); failedAt.clear(); mine = null; cacheDay = null; unsupported = false;
}

const tierLabel = (n) => {
  const t = GEM_TIERS[gemTier(n)];
  return `連續畫畫 ${n} 天${t ? `（${t.name}）` : ''}`;
};

/** 寶石徽章（寶石 + 天數）；n < 1 回傳空字串 */
export function gemBadgeHtml(n, size = 18) {
  const t = gemTier(n);
  if (t < 0) return '';
  return `<span class="gem gem-t${t}" title="${esc(tierLabel(n))}" role="img" aria-label="${esc(tierLabel(n))}">${gemSvg(t, size)}<b>${n}</b></span>`;
}

/** 放在名字後面的空位；size：'sm'（留言）、'md'（預設）、'lg'（個人檔案） */
export function gemSlot(id, size = 'md') {
  if (unsupported || !id) return '';
  return `<span class="gem-slot gem-${size}" data-gem="${esc(id)}"></span>`;
}

const SIZE_PX = { sm: 14, md: 17, lg: 22 };

function fillSlots(root = document) {
  for (const slot of root.querySelectorAll('.gem-slot:not([data-gem-done])')) {
    const n = cache.get(slot.dataset.gem);
    if (n === undefined) continue;
    const size = slot.classList.contains('gem-lg') ? 'lg' : slot.classList.contains('gem-sm') ? 'sm' : 'md';
    slot.innerHTML = gemBadgeHtml(n, SIZE_PX[size]);
    slot.dataset.gemDone = '1';
  }
}

/** 把畫面上還沒填的寶石位置都填上；沒有暫存的 id 一次查詢 */
export function hydrateGems() {
  if (!S?.me || !S.backend) return;
  const slots = [...document.querySelectorAll('.gem-slot:not([data-gem-done])')];
  if (!slots.length) return;
  if (unsupported) { slots.forEach((s) => s.remove()); return; }
  ensureDay();
  if (mine && S.me && !cache.has(S.me.id)) cache.set(S.me.id, mine.streak);
  fillSlots();
  const now = Date.now();
  const need = [...new Set(slots.map((s) => s.dataset.gem))].filter((id) => !cache.has(id) && now - (failedAt.get(id) || 0) > 60_000
    && id !== S.me.id);
  if (S.me && !cache.has(S.me.id) && slots.some((s) => s.dataset.gem === S.me.id)) refreshMine({ quiet: true });
  if (!need.length) return;
  const day = cacheDay;
  (async () => {
    for (let i = 0; i < need.length; i += CHUNK) {
      const part = need.slice(i, i + CHUNK);
      try {
        const map = await S.backend.userStreaks(part);
        if (cacheDay !== day) return;
        for (const id of part) cache.set(id, map.get(id) || 0);
      } catch (e) {
        if (e?.code === 'FEATURE_UNSUPPORTED') { unsupported = true; break; }
        console.warn('user streaks unavailable', e);
        for (const id of part) failedAt.set(id, Date.now());
      }
    }
    if (unsupported) document.querySelectorAll('.gem-slot').forEach((s) => s.remove()); else fillSlots();
  })();
}

/** 重新讀取自己的連勝（上傳之後、打開日曆／我的時）；領到新的一階就跳出「連勝 N 天！」。回傳 { streak, best, lastDay } 或 null */
export function refreshMine({ quiet = false } = {}) {
  if (quiet && mineP) return mineP;
  const p = loadMine(quiet).finally(() => { if (mineP === p) mineP = null; });
  mineP = p;
  return p;
}

async function loadMine(quiet) {
  if (unsupported || !S?.me || !S.backend?.myStreak) return null;
  ensureDay();
  try {
    const r = await S.backend.myStreak();
    const prev = mine ? gemTier(mine.streak) : null;
    mine = r;
    cache.set(S.me.id, r.streak);
    for (const slot of document.querySelectorAll(`.gem-slot[data-gem="${CSS.escape(S.me.id)}"]`)) delete slot.dataset.gemDone;
    fillSlots();
    const now = gemTier(r.streak);
    if (!quiet && prev !== null && now > prev) celebrateStreak(r.streak);
    return r;
  } catch (e) {
    if (e?.code === 'FEATURE_UNSUPPORTED') { unsupported = true; document.querySelectorAll('.gem-slot').forEach((s) => s.remove()); } else console.warn('my streak unavailable', e);
    return null;
  }
}

/** 「連勝 N 天！」＋ 新的寶石 */
export function celebrateStreak(n) {
  const t = gemTier(n);
  if (t < 0) return;
  toast(`連勝 ${n} 天！${GEM_TIERS[t].name}`, '', { lead: gemSvg(t, 26), duration: 3600 });
}

/** 「我的」的連勝那一行：寶石 + 連續畫畫 N 天 · 最佳 M 天 */
export function streakLineHtml(r) {
  const t = gemTier(r.streak);
  const best = r.best > 0 ? ` · 最佳 <b>${r.best}</b> 天` : '';
  if (r.streak > 0) {
    return `<span class="streak-line-ico gem gem-t${t}">${gemSvg(t, 24)}</span><span>連續畫畫 <b>${r.streak}</b> 天${best}</span>`;
  }
  const bt = gemTier(r.best);
  return `<span class="streak-line-ico streak-idle">${bt >= 0 ? gemSvg(bt, 24) : gemSvg(0, 24)}</span><span>${r.best > 0 ? `目前沒有連勝${best}，畫一張就重新開始` : '畫一張圖，就能點亮第一顆寶石'}</span>`;
}

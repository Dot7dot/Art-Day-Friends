// 打氣跑馬燈：首頁的一條小看板，把所有還沒過期的打氣由右往左一直捲動，每則最後是「— by 暱稱」。
//  • 無縫循環：內容重複兩份，整條向左移動「一份的寬度」後瞬間回到起點（看不出接縫）。
//  • 速度依實際文字寬度換算（約 70px/秒），內容太短時會先重複到比畫面寬，才不會出現空白。
//  • 滑鼠移上去、鍵盤聚焦、手指按住時暫停。
//  • 「減少動態」時不捲動：變成可以左右滑動的靜態清單。
//  • 點「打氣」按鈕或點看板會打開打氣區（發表、編輯、刪除都在那裡）。

import { esc } from './ui.js';
import { icon } from './icons.js';

const SPEED = 70;            // px / 秒
const GAP = 44;              // 每則之間的距離（px），要跟 CSS 的 .mq-item 右邊距一致

const itemHtml = (c) => `<li class="mq-item"><span class="mq-dot" aria-hidden="true"></span><span class="mq-text">${esc(c.body)}</span><span class="mq-by">— by ${esc(c.author?.displayName || '朋友')}</span></li>`;

export function marqueeHtml() {
  return `<section class="marquee" data-marquee aria-label="打氣跑馬燈">
    <button type="button" class="mq-btn" data-cheer-open aria-haspopup="dialog">${icon('heart', 16)}<span>打氣</span></button>
    <div class="mq-view" data-mq-view>
      <div class="mq-track" data-mq-track></div>
    </div>
  </section>`;
}

/**
 * 把跑馬燈接起來。host 是包含 marqueeHtml() 的容器；getCheers() 回傳 Promise<cheer[]>；openBoard() 打開打氣區。
 * 回傳 { refresh(), destroy() }。
 */
export function mountMarquee(host, { getCheers, openBoard }) {
  const root = host.querySelector('[data-marquee]');
  if (!root) return { refresh() {}, destroy() {} };
  const view = root.querySelector('[data-mq-view]');
  const track = root.querySelector('[data-mq-track]');
  let alive = true;
  let items = [];       // 目前顯示的打氣
  let msg = '';         // 沒有打氣時顯示的提示
  let seq = 0;
  const reduceQ = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  const showMsg = (text) => {
    root.classList.remove('is-moving');
    root.classList.add('is-empty');
    track.style.removeProperty('--mq-dur');
    track.innerHTML = `<p class="mq-empty">${esc(text)}</p>`;
  };

  /** 排版：先放一份量寬度，不夠寬就重複，再複製成兩份做無縫循環 */
  function layout() {
    if (!alive) return;
    if (!items.length) { showMsg(msg || '還沒有人打氣，點這裡說第一句吧！'); return; }
    root.classList.remove('is-empty');
    const one = items.map(itemHtml).join('');
    const reduce = !!reduceQ?.matches;
    track.style.removeProperty('--mq-dur');
    track.innerHTML = `<ul class="mq-set">${one}</ul>`;
    const first = track.firstElementChild;
    const unit = first.scrollWidth || 1;
    if (reduce) {
      // 靜態：只放一份，可以左右滑動
      root.classList.remove('is-moving');
      return;
    }
    const need = Math.max(1, Math.ceil((view.clientWidth + GAP) / unit)); // 一份至少要比畫面寬
    const set = `<ul class="mq-set">${one.repeat(need)}</ul>`;
    const setW = unit * need;
    track.innerHTML = set + set.replace('<ul class="mq-set">', '<ul class="mq-set" aria-hidden="true">');
    track.style.setProperty('--mq-dur', `${Math.max(8, setW / SPEED).toFixed(1)}s`);
    root.classList.add('is-moving');
  }

  async function refresh() {
    const my = ++seq;
    try {
      const list = await getCheers();
      if (my !== seq || !alive) return;
      items = list || [];
      msg = '';
    } catch (e) {
      if (my !== seq || !alive) return;
      console.warn('marquee load failed', e);
      items = [];
      msg = e?.code === 'FEATURE_UNSUPPORTED' ? '打氣區還沒開啟，請管理員更新資料庫' : '打氣暫時載入不到，點這裡再試試';
    }
    layout();
  }

  showMsg('載入打氣中…');

  // 點看板（不是拖曳）也能打開打氣區
  view.addEventListener('click', () => openBoard());

  // 手指按住就暫停（放開或取消就繼續）
  const hold = (on) => root.classList.toggle('is-held', on);
  view.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') hold(true); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) view.addEventListener(t, () => hold(false));
  view.addEventListener('contextmenu', () => hold(false));

  // 版面寬度或字型改變時重新量
  let lastW = view.clientWidth;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (Math.abs(view.clientWidth - lastW) > 2) { lastW = view.clientWidth; layout(); }
  }) : null;
  ro?.observe(view);
  document.fonts?.ready?.then(() => { if (alive && items.length) layout(); });
  const onMotion = () => layout();
  reduceQ?.addEventListener?.('change', onMotion);

  return {
    refresh,
    destroy() { alive = false; ro?.disconnect(); reduceQ?.removeEventListener?.('change', onMotion); },
  };
}

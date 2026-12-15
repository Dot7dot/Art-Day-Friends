// 新手引導（coach marks）：畫面蓋上黑色半透明遮罩，在目前要說明的按鈕上挖一個發亮的洞，旁邊附一個說明泡泡。
//
// 只是「引導」，不強制：點「略過」、點洞以外的地方、按 Esc 都會結束；點亮亮的洞 = 結束並順手按下那個按鈕。
// 版面變動（旋轉、縮放、捲動）會重新計算洞的位置；目標不在畫面內會先捲到中間。
// 尊重「減少動態效果」（prefers-reduced-motion）：沒有轉場，也不用平滑捲動。
// 顏色全部來自主題變數（--solid / --bg / --ink / --line），三個主題都能用；遮罩本身固定是黑色 65%。

const reduced = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

let active = null;

/** 現在有沒有引導在進行 */
export const coachActive = () => !!active;

/** 立刻結束目前的引導（頁面離開時呼叫） */
export function stopCoach() { active?.end(); }

/**
 * 開始一段引導。
 *   steps：[{ target: 選擇器或函式(回傳元素), text, title? }]；找不到目標（或看不見）的步驟會自動略過
 *   onEnd(reason)：reason = 'done' | 'skip' | 'outside' | 'esc' | 'target' | 'abort'
 * 回傳 { end } ；沒有任何可顯示的步驟時回傳 null（不顯示任何東西）。
 */
export function startCoach({ steps, onEnd, doneLabel = '知道了' }) {
  stopCoach();
  const resolve = (st) => {
    const el = typeof st.target === 'function' ? st.target() : document.querySelector(st.target);
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? el : null;
  };
  const list = steps.map((st) => ({ ...st, el: resolve(st) })).filter((st) => st.el);
  if (!list.length) return null;

  const prevFocus = document.activeElement;
  const root = document.createElement('div');
  root.className = 'coach';
  root.innerHTML = `
    <div class="coach-hole" aria-hidden="true"></div>
    <div class="coach-tip" role="dialog" aria-modal="false" aria-label="新手引導" tabindex="-1">
      <span class="coach-arrow" aria-hidden="true"></span>
      <p class="coach-title" hidden></p>
      <p class="coach-text" aria-live="polite"></p>
      <div class="coach-foot">
        <span class="coach-dots" aria-hidden="true"></span>
        <span class="coach-btns">
          <button type="button" class="btn btn-small btn-ghost" data-coach-skip>略過</button>
          <button type="button" class="btn btn-small btn-primary" data-coach-next>下一步</button>
        </span>
      </div>
    </div>`;
  document.body.append(root);
  if (reduced()) root.classList.add('no-motion');
  const hole = root.querySelector('.coach-hole');
  const tip = root.querySelector('.coach-tip');
  const arrow = root.querySelector('.coach-arrow');
  const nextBtn = root.querySelector('[data-coach-next]');
  const skipBtn = root.querySelector('[data-coach-skip]');
  let i = 0;
  let ended = false;
  let raf = 0;

  const PAD = 7;
  const MARGIN = 12;

  function place() {
    raf = 0;
    const st = list[i];
    if (!st || ended) return;
    if (!st.el.isConnected) { end('abort'); return; }
    const r = st.el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const cs = getComputedStyle(st.el);
    const rad = parseFloat(cs.borderTopLeftRadius) || 0;
    const round = rad >= Math.min(r.width, r.height) / 2 - 1;
    const x = r.left - PAD;
    const y = r.top - PAD;
    const w = r.width + PAD * 2;
    const h = r.height + PAD * 2;
    hole.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${round ? 9999 : Math.max(12, rad + PAD)}px`;

    // 泡泡：優先放在洞的下方，放不下就放上方；左右夾在畫面內，箭頭對著洞的中心
    const tw = Math.min(320, vw - MARGIN * 2);
    tip.style.width = `${tw}px`;
    const th = tip.offsetHeight;
    const gap = 14;
    const below = y + h + gap + th <= vh - MARGIN;
    const above = y - gap - th >= MARGIN;
    const placeBelow = below || !above;
    let top = placeBelow ? y + h + gap : y - gap - th;
    top = Math.max(MARGIN, Math.min(top, vh - th - MARGIN));
    let left = x + w / 2 - tw / 2;
    left = Math.max(MARGIN, Math.min(left, vw - tw - MARGIN));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.dataset.side = placeBelow ? 'below' : 'above';
    const ax = Math.max(22, Math.min(x + w / 2 - left, tw - 22));
    arrow.style.left = `${ax}px`;
    // 泡泡蓋住了洞（畫面太小放不下）就不顯示箭頭
    const overlap = !(top + th < y || top > y + h);
    arrow.hidden = overlap;
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(place); };

  function show(n) {
    i = n;
    const st = list[i];
    const last = i === list.length - 1;
    const title = tip.querySelector('.coach-title');
    title.hidden = !st.title;
    title.textContent = st.title || '';
    tip.querySelector('.coach-text').textContent = st.text;
    tip.querySelector('.coach-dots').innerHTML = list.length > 1 ? list.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('') : '';
    tip.setAttribute('aria-label', `新手引導 ${i + 1} / ${list.length}`);
    nextBtn.textContent = last ? doneLabel : '下一步';
    skipBtn.hidden = last;
    const r = st.el.getBoundingClientRect();
    const out = r.top < 70 || r.bottom > window.innerHeight - 90;
    if (out) st.el.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    place();
    setTimeout(schedule, out ? 350 : 0); // 平滑捲動結束後再對一次（捲動事件也會持續重算）
    nextBtn.focus({ preventScroll: true });
  }

  function end(reason, { click = null } = {}) {
    if (ended) return;
    ended = true;
    active = null;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('scroll', schedule, true);
    document.removeEventListener('keydown', onKey, true);
    window.visualViewport?.removeEventListener('resize', schedule);
    root.remove();
    try { if (prevFocus && prevFocus.isConnected && reason !== 'target') prevFocus.focus({ preventScroll: true }); } catch { /* 忽略 */ }
    try { onEnd?.(reason); } catch (e) { console.warn(e); }
    if (click && click.isConnected) click.click(); // 點到亮亮的洞：順手按下那個按鈕
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end('esc'); return; }
    if (e.key !== 'Tab') return;
    // 焦點只在泡泡的按鈕之間輪流
    const btns = [skipBtn, nextBtn].filter((b) => !b.hidden);
    const at = btns.indexOf(document.activeElement);
    e.preventDefault();
    const nxt = e.shiftKey ? (at <= 0 ? btns.length - 1 : at - 1) : (at + 1) % btns.length;
    btns[nxt].focus({ preventScroll: true });
  }

  nextBtn.addEventListener('click', () => { if (i >= list.length - 1) end('done'); else show(i + 1); });
  skipBtn.addEventListener('click', () => end('skip'));
  // 洞以外的地方（黑色遮罩）：結束；點洞本身：結束並按下那個按鈕
  root.addEventListener('click', (e) => {
    if (tip.contains(e.target)) return;
    const st = list[i];
    const r = st.el.getBoundingClientRect();
    const inHole = e.clientX >= r.left - PAD && e.clientX <= r.right + PAD && e.clientY >= r.top - PAD && e.clientY <= r.bottom + PAD;
    if (inHole) end('target', { click: st.el }); else end('outside');
  });
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule, true);
  window.visualViewport?.addEventListener('resize', schedule);
  document.addEventListener('keydown', onKey, true);

  active = { end };
  show(0);
  requestAnimationFrame(() => root.classList.add('on'));
  return { end };
}

// 二創區：公開的作品區。
//   • 「原創作品」：任何登入的人都能貼，保留 7 天，每人同時最多 3 件。
//   • 「二創作品」：針對某件原創貼的作品，跟著原創一起消失，每人 24 小時最多 10 件；只能二創原創（不能二創二創）。
// 畫面：#/remix = 原創作品的格狀牆；#/remix/<id> = 一件原創與它的二創。
// 我貼的作品另外存一份在本機（archive 的 remix 資料表）：不算日曆、連續天數、成就，也不算「張作品」。
// 資料與規則由 backend（雲端／示範）負責；這裡只管畫面。第一次進來會有新手引導（js/coach.js）。

import * as archive from './archive.js';
import { processImage, cloudCopy } from './imaging.js';
import { icon } from './icons.js';
import { dayKey, formatAgo } from './dates.js';
import { esc, toast, openModal, confirmDialog, avatar, uuid, lightbox, downloadBlob } from './ui.js';
import { openSketchPad } from './sketch.js';
import { startCoach, stopCoach } from './coach.js';

const CAPTION_MAX = 100;
const IMG_CONCURRENCY = 3;
const KEEP_DAYS = 7;
const TOUR_LIST = 'artday.remix.tour.list';     // 這台裝置看過「二創區」的引導了
const TOUR_DETAIL = 'artday.remix.tour.detail'; // 這台裝置看過「二創這張」的引導了

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const spinner = '<span class="spinner" aria-hidden="true"></span>';

let deps = null; // { state, mountPhotoInputs }
export function initRemix(d) { deps = d; }

const flag = (k) => { try { return !!localStorage.getItem(k); } catch { return false; } };
const setFlag = (k) => { try { localStorage.setItem(k, '1'); } catch { /* 存不了就算了 */ } };

/** 「剩 7 天」「剩 5 小時」 */
export function leftLabel(expiresAt, now = Date.now()) {
  const ms = Date.parse(expiresAt) - now;
  if (!(ms > 0)) return '已到期';
  const hours = Math.ceil(ms / 36e5);
  return hours > 24 ? `剩 ${Math.ceil(ms / 864e5)} 天` : `剩 ${Math.max(1, hours)} 小時`;
}

const nameLine = (p) => esc(p.displayName || p.username || '?');

// ════════════════════════════════════════════════════════════════
//  圖片：只載入看得到的（IntersectionObserver）；自己的作品直接用本機存檔，別人的走裝置快取
// ════════════════════════════════════════════════════════════════

async function imageUrl(c, post, { thumb = false } = {}) {
  const me = deps.state.me;
  if (post.userId === me.id) {
    const rec = await archive.getRemix(post.id).catch(() => null);
    const b = thumb ? (rec?.thumb || rec?.blob) : rec?.blob;
    if (b) return c.keyedUrl(`${thumb ? 't' : 'f'}:${post.id}`, b);
  }
  const known = c.knownUrl(`f:${post.id}`);
  if (known) return known;
  return c.keyedUrl(`f:${post.id}`, await deps.state.backend.fetchRemixBlob(post.id));
}

function lazyImages(root, c, posts) {
  const imgs = $$('img[data-rx-img]', root);
  const show = (img, src) => {
    img.addEventListener('load', () => img.closest('.rx-img')?.classList.add('loaded'), { once: true });
    img.src = src;
  };
  const load = async (img) => {
    const post = posts.get(img.dataset.rxImg);
    if (!post) return;
    try {
      const url = await imageUrl(c, post, { thumb: img.dataset.thumb === '1' });
      if (c.alive && img.isConnected) show(img, url);
    } catch (e) {
      console.warn(e);
      img.closest('.rx-img')?.classList.add('gone');
    }
  };
  const queue = [];
  let running = 0;
  const pump = () => {
    while (running < IMG_CONCURRENCY && queue.length && c.alive) {
      const img = queue.shift();
      if (!img.isConnected) continue;
      running++;
      load(img).finally(() => { running--; pump(); });
    }
  };
  if (!('IntersectionObserver' in window)) { queue.push(...imgs); pump(); return; }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      queue.push(en.target);
    }
    pump();
  }, { rootMargin: '400px 0px' });
  c.onDispose(() => io.disconnect());
  imgs.forEach((i) => io.observe(i));
}

// ════════════════════════════════════════════════════════════════
//  發布（原創或二創）：選來源 → 壓縮 → 上傳 → 存一份在本機
// ════════════════════════════════════════════════════════════════

let posting = false;

async function publish({ blob, source, parent, caption }) {
  const { state } = deps;
  const me = state.me;
  const p = await processImage(blob);
  const image = await cloudCopy(p.full); // 和一般貼文的雲端副本一樣的壓縮
  const id = uuid();
  const res = await state.backend.uploadRemix({ id, parentId: parent?.id || null, image, width: p.width, height: p.height, caption });
  await archive.putRemix({
    id, userId: me.id, parentId: parent?.id || null, day: dayKey(), blob: p.full, thumb: p.thumb, width: p.width, height: p.height,
    caption, createdAt: Date.parse(res.createdAt) || Date.now(), expiresAt: Date.parse(res.expiresAt) || null, source,
  }).catch((e) => console.warn('remix archive failed', e));
  return id;
}

/**
 * 「＋」按下去的流程：先看額度（免得畫好了才被擋下來）→ 開來源表單（說明 + 拍照／上傳／隨手畫）。
 * mounted = 這個畫面的隱藏檔案輸入（mountPhotoInputs 的結果）；parent = 要二創的原創（原創作品就是 null）
 */
async function openPostSheet({ c, photo, target, parent, onPosted }) {
  if (posting) { toast('上一件還在上傳，等一下喔'); return; }
  try {
    const q = await deps.state.backend.remixQuota();
    if (!parent && q.originals >= 3) { toast('你同時最多展示 3 件原創作品，等舊的過期或刪掉一件再上傳吧', 'error'); return; }
    if (parent && q.remixes >= 10) { toast('24 小時內最多二創 10 次，明天再來吧', 'error'); return; }
  } catch (e) {
    if (e?.code === 'FEATURE_UNSUPPORTED') { toast(e.message, 'error'); return; }
    console.warn(e); // 查不到額度：照樣讓他上傳，最後由資料庫把關
  }
  const title = parent ? '二創這張' : '上傳原創作品';
  const m = openModal({
    title,
    className: 'modal-small',
    content: `<p class="muted small sheet-sub">${parent
      ? '你的二創會放在這張作品下面，跟著原作品一起消失。'
      : `所有人都看得到，保留 ${KEEP_DAYS} 天，別人可以針對它二創。`}</p>
      <div class="field rx-cap-field">
        <label class="field-label" for="rx-caption">說明<span class="muted small">（選填）</span></label>
        <input id="rx-caption" type="text" maxlength="${CAPTION_MAX}" autocomplete="off" placeholder="${parent ? '想說點什麼嗎？' : '寫一句話介紹這件作品'}">
        <span class="field-hint rx-cap-count" aria-live="polite">0 / ${CAPTION_MAX}</span>
      </div>
      <div class="add-choices">
        ${photo.canTake ? `<button type="button" class="add-choice" data-choose="camera">
          <span class="add-choice-ico">${icon('camera', 24)}</span>
          <span><b>拍照</b><span class="muted small">用相機拍下手邊的畫</span></span>
        </button>` : ''}
        <button type="button" class="add-choice" data-choose="upload">
          <span class="add-choice-ico">${icon('upload', 24)}</span>
          <span><b>上傳圖片</b><span class="muted small">從相簿或檔案選一張</span></span>
        </button>
        <button type="button" class="add-choice" data-choose="sketch">
          <span class="add-choice-ico">${icon('pen', 24)}</span>
          <span><b>隨手畫</b><span class="muted small">直接在畫板上畫一張</span></span>
        </button>
      </div>`,
  });
  const input = $('#rx-caption', m.body);
  const count = $('.rx-cap-count', m.body);
  input.addEventListener('input', () => { count.textContent = `${[...input.value].length} / ${CAPTION_MAX}`; });
  m.body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-choose]');
    if (!b) return;
    // 開啟相機／選檔視窗必須在點擊的當下同步呼叫，瀏覽器才允許
    target.pending = { parent, caption: input.value.trim().slice(0, CAPTION_MAX), onPosted };
    if (b.dataset.choose === 'camera') photo.take();
    else if (b.dataset.choose === 'upload') photo.pick();
    m.close(true);
    if (b.dataset.choose === 'sketch') {
      openSketchPad({ saveLabel: parent ? '完成，發布二創' : '完成，發布作品', leaveText: '這張畫還沒發布，確定要離開嗎？' })
        .then((blob) => { if (blob) target.picked([blob], 'sketch'); });
    }
  });
  setTimeout(() => input.focus({ preventScroll: true }), 80);
}

/** 掛上隱藏的檔案輸入；選好圖片之後依照 target.pending（說明、要二創哪一件）發布 */
function mountPublisher(el, c) {
  const target = {
    pending: null,
    async picked(files, source) {
      const job = target.pending;
      target.pending = null;
      if (!job || !files.length) return;
      if (files.length > 1) toast('一次只能發一張，先發第一張');
      if (posting) { toast('上一件還在上傳，等一下喔'); return; }
      posting = true;
      const wait = document.createElement('div');
      wait.className = 'rx-posting';
      wait.setAttribute('role', 'status');
      wait.innerHTML = `${spinner}<span>${job.parent ? '正在發布你的二創…' : '正在發布原創作品…'}</span>`;
      document.body.append(wait);
      try {
        await publish({ blob: files[0], source, parent: job.parent, caption: job.caption });
        toast(job.parent ? '二創發布了！' : `原創作品發布了，保留 ${KEEP_DAYS} 天`);
        if (c.alive) job.onPosted?.();
      } catch (e) {
        console.warn(e);
        toast(e?.message || '發布失敗，請再試一次', 'error');
      } finally {
        posting = false;
        wait.remove();
      }
    },
  };
  const photo = deps.mountPhotoInputs(el, (files, source) => target.picked(files, source));
  return { photo, target };
}

// ════════════════════════════════════════════════════════════════
//  新手引導
// ════════════════════════════════════════════════════════════════

/** 等沒有對話框蓋在畫面上再開始（例如「系統更新」小視窗），最多等 8 秒 */
function whenClear(c, fn) {
  let tries = 0;
  const tick = () => {
    if (!c.alive) return;
    if (document.querySelector('.overlay.open') && tries++ < 16) { setTimeout(tick, 500); return; }
    if (!document.querySelector('.overlay.open')) fn();
  };
  tick();
}

function listTour(c) {
  const t = startCoach({
    steps: [
      { target: '[data-coach="rules"]', text: '這裡是二創區：上傳作品讓大家二創' },
      { target: '[data-rx-fab]', text: '按這裡上傳你的原創作品，會保留 7 天' },
      { target: () => $('.rx-card:not(.mine)') || $('.rx-card'), text: '點進別人的作品，就能看到它的二創區' },
    ],
  });
  if (t) c.onDispose(stopCoach);
}

function detailTour(c) {
  const t = startCoach({
    steps: [{ target: '[data-rx-fab]', text: '按這裡上傳你對這張作品的二創' }],
    doneLabel: '知道了',
  });
  if (t) c.onDispose(stopCoach);
}

// ════════════════════════════════════════════════════════════════
//  列表：#/remix
// ════════════════════════════════════════════════════════════════

const cardHtml = (o, me) => {
  const mine = o.userId === me.id;
  return `<li><a class="rx-card${mine ? ' mine' : ''}" href="#/remix/${esc(o.id)}" aria-label="查看 ${esc(o.author.displayName)} 的作品，${o.remixCount} 個二創">
    <span class="rx-img"><img data-rx-img="${esc(o.id)}" data-thumb="1" alt="" decoding="async"></span>
    <span class="rx-meta">
      <span class="rx-who">${avatar(o.author, 22)}<b>${nameLine(o.author)}</b>${mine ? '<span class="rx-mine">我的</span>' : ''}</span>
      <span class="rx-foot"><span class="rx-left">${icon('clock', 13)}${esc(leftLabel(o.expiresAt))}</span><span class="rx-count${o.remixCount ? ' has' : ''}">${o.remixCount} 個二創</span></span>
    </span>
  </a></li>`;
};

export async function viewRemix(el, c, arg) {
  if (!deps) throw new Error('二創區尚未準備好');
  if (arg) return viewDetail(el, c, arg);
  const { state } = deps;
  const me = state.me;
  el.classList.add('rx-view');
  el.innerHTML = `
    <section class="remix-rules" data-coach="rules" aria-label="二創區規則">
      <span class="remix-rules-ico" aria-hidden="true">${icon('remix', 26)}</span>
      <div class="remix-rules-body">
        <p class="remix-rules-main">上傳自己的作品讓別人二創，或是上傳別人的二創作品到別人的二創區</p>
        <p class="remix-rules-sub">原創作品保留 7 天</p>
        <button type="button" class="link-btn remix-help" data-rx-tour>${icon('help', 15)}<span>看教學</span></button>
      </div>
    </section>
    <div id="rx-body"><div class="loading">${spinner}<span>載入中…</span></div></div>`;
  const body = $('#rx-body', el);
  let fab = null;
  let publisher = null;
  let tourStarted = false;

  $('[data-rx-tour]', el).addEventListener('click', () => listTour(c));

  const archiveHtml = async () => {
    const mine = await archive.listRemix(me.id).catch(() => []);
    if (!mine.length) return { html: '', mine };
    return {
      mine,
      html: `<section class="rx-archive" aria-label="我的存檔">
        <h2>${icon('device', 20)}<span>我的存檔</span><span class="count-pill">${mine.length}</span></h2>
        <p class="muted small">你貼過的作品都留在這台裝置，過期了也看得到。</p>
        <ul class="rx-arch-grid">${mine.slice(0, 12).map((r) => `<li><button type="button" class="rx-arch" data-rx-arch="${esc(r.id)}" aria-label="查看我的${r.parentId ? '二創' : '原創'}作品">
          <img data-arch-img="${esc(r.id)}" alt="" decoding="async"><span class="rx-arch-tag">${r.parentId ? '二創' : '原創'}</span></button></li>`).join('')}</ul>
      </section>`,
    };
  };

  const paint = async () => {
    let list;
    try {
      list = await state.backend.remixList();
    } catch (e) {
      if (!c.alive) return;
      if (e?.code === 'FEATURE_UNSUPPORTED') {
        body.innerHTML = `<div class="empty compact"><div class="empty-art">${icon('cloudOff', 30)}</div>
          <h2>${esc(e.message)}</h2><p class="muted small">二創區是新功能，資料庫要先更新才能使用。</p></div>`;
        return;
      }
      throw e;
    }
    if (!c.alive) return;
    const ordered = [...list.filter((o) => o.userId === me.id), ...list.filter((o) => o.userId !== me.id)];
    const posts = new Map(ordered.map((o) => [o.id, o]));
    const arch = await archiveHtml();
    if (!c.alive) return;
    body.innerHTML = `${ordered.length ? `<ul class="rx-grid" aria-label="原創作品">${ordered.map((o) => cardHtml(o, me)).join('')}</ul>`
      : `<div class="empty compact rx-empty">
          <div class="empty-art">${icon('remix', 32)}</div>
          <h2>還沒有人貼作品</h2>
          <p class="muted">當第一個吧！按右下角的「＋」上傳你的原創，大家就能來二創。</p>
        </div>`}${arch.html}`;
    lazyImages(body, c, posts);
    // 存檔縮圖
    const byId = new Map(arch.mine.map((r) => [r.id, r]));
    for (const img of $$('img[data-arch-img]', body)) {
      const r = byId.get(img.dataset.archImg);
      if (r) img.src = c.url(r.thumb || r.blob);
    }
    $$('[data-rx-arch]', body).forEach((b) => b.addEventListener('click', () => {
      const r = byId.get(b.dataset.rxArch);
      if (!r) return;
      const url = c.url(r.blob);
      lightbox(url, {
        caption: `${r.parentId ? '二創' : '原創'}${r.caption ? `：${r.caption}` : ''} · ${formatAgo(r.createdAt)}`,
        onDownload: () => downloadBlob(r.blob, `art-day-remix-${r.day}.jpg`),
      });
    }));

    if (!fab) {
      el.classList.add('has-fab');
      el.insertAdjacentHTML('beforeend', `<button class="fab" type="button" data-rx-fab aria-label="上傳原創作品" aria-haspopup="dialog">${icon('plus', 28)}</button>`);
      fab = $('[data-rx-fab]', el);
      publisher = mountPublisher(el, c);
      fab.addEventListener('click', () => openPostSheet({ c, photo: publisher.photo, target: publisher.target, parent: null, onPosted: () => paint().catch((e) => console.warn(e)) }));
    }
    if (!tourStarted && !flag(TOUR_LIST)) {
      tourStarted = true;
      setFlag(TOUR_LIST); // 開始就記起來：不管有沒有看完，都不會再自動跳出來（想再看按「看教學」）
      whenClear(c, () => listTour(c));
    }
  };
  await paint();
}

// ════════════════════════════════════════════════════════════════
//  詳細頁：#/remix/<id>
// ════════════════════════════════════════════════════════════════

async function viewDetail(el, c, id) {
  const { state } = deps;
  const me = state.me;
  el.classList.add('rx-view');
  // 內容放在自己的容器裡：重畫時只換這一塊，按鈕與隱藏的檔案輸入（放在 el 底下）不會被洗掉
  el.innerHTML = `<div id="rx-detail"><div class="loading">${spinner}<span>載入中…</span></div></div>`;
  const content = $('#rx-detail', el);
  let fab = null;
  let publisher = null;
  let tourStarted = false;
  let posts = new Map();

  const gone = (msg = '這件作品已經不在了') => {
    content.innerHTML = `<div class="empty">
      <div class="empty-art">${icon('hourglass', 32)}</div>
      <h2>${esc(msg)}</h2>
      <p class="muted">原創作品只保留 ${KEEP_DAYS} 天，過期或被刪除就看不到了。</p>
      <a class="btn btn-primary" href="#/remix">${icon('left', 18)}<span>回到二創區</span></a>
    </div>`;
    fab?.remove();
    fab = null;
  };

  el.addEventListener('click', async (e) => {
    const view = e.target.closest('[data-rx-view]');
    if (view) { openFull(c, posts.get(view.dataset.rxView)); return; }
    if (e.target.closest('[data-rx-tour]')) { detailTour(c); return; }
    const del = e.target.closest('[data-rx-del]');
    if (del) { await removePost(posts.get(del.dataset.rxDel), { me, onDone: () => { location.hash = '#/remix'; } }); return; }
    const delR = e.target.closest('[data-rx-del-remix]');
    if (delR) await removePost(posts.get(delR.dataset.rxDelRemix), { me, onDone: () => paint().catch((err) => console.warn(err)) });
  });

  async function paint() {
    let data;
    try {
      data = await state.backend.remixDetail(id);
    } catch (e) {
      if (e?.code === 'FEATURE_UNSUPPORTED') { gone(e.message); return; }
      throw e;
    }
    if (!c.alive) return;
    const o = data.original;
    if (!o) { gone(); return; }
    posts = new Map([[o.id, o], ...data.remixes.map((r) => [r.id, r])]);
    const mineOrig = o.userId === me.id;
    content.innerHTML = `
      <div class="rx-bar">
        <a class="btn btn-small btn-ghost" href="#/remix">${icon('left', 18)}<span>二創區</span></a>
        <button type="button" class="link-btn remix-help" data-rx-tour>${icon('help', 15)}<span>看教學</span></button>
      </div>
      <article class="rx-orig" aria-label="原創作品">
        <button type="button" class="rx-big rx-img" data-rx-view="${esc(o.id)}" aria-label="查看大圖"${o.width > 0 && o.height > 0 ? ` style="aspect-ratio:${Number(o.width)}/${Number(o.height)}"` : ''}>
          <img data-rx-img="${esc(o.id)}" alt="${esc(o.author.displayName)} 的原創作品" decoding="async">
        </button>
        <div class="rx-orig-info">
          <div class="rx-orig-who">
            ${avatar(o.author, 38)}
            <div class="rx-orig-name"><b>${nameLine(o.author)}</b>${mineOrig ? '<span class="rx-mine">我的</span>' : ''}<span class="muted small">原創 · ${esc(formatAgo(o.createdAt))}</span></div>
            <span class="rx-left">${icon('clock', 13)}${esc(leftLabel(o.expiresAt))}</span>
          </div>
          ${o.caption ? `<p class="rx-caption">${esc(o.caption)}</p>` : ''}
          ${mineOrig ? `<button type="button" class="btn btn-small btn-ghost rx-del" data-rx-del="${esc(o.id)}">${icon('trash', 16)}<span>刪除這件作品</span></button>` : ''}
        </div>
      </article>
      <section class="rx-section" aria-label="二創作品">
        <h2>${icon('remix', 22)}<span>二創作品（${data.remixes.length}）</span></h2>
        ${data.remixes.length ? `<ul class="rx-grid">${data.remixes.map((r) => remixCardHtml(r, me, mineOrig)).join('')}</ul>`
    : `<div class="empty compact rx-empty"><div class="empty-art">${icon('sparkle', 30)}</div>
            <h2>還沒有人二創</h2><p class="muted">按右下角的「二創這張」，當第一個吧！</p></div>`}
      </section>`;
    lazyImages(content, c, posts);

    if (!fab) {
      el.classList.add('has-fab');
      el.insertAdjacentHTML('beforeend', `<button class="fab fab-wide" type="button" data-rx-fab aria-label="二創這張" aria-haspopup="dialog">${icon('plus', 24)}<span>二創這張</span></button>`);
      fab = $('[data-rx-fab]', el);
      publisher = mountPublisher(el, c);
      fab.addEventListener('click', () => openPostSheet({
        c, photo: publisher.photo, target: publisher.target, parent: { id: o.id },
        onPosted: () => paint().catch((e) => console.warn(e)),
      }));
    }
    if (!tourStarted && !flag(TOUR_DETAIL)) {
      tourStarted = true;
      setFlag(TOUR_DETAIL);
      whenClear(c, () => detailTour(c));
    }
  }
  await paint();
}

// 二創作品卡片：沒有「新增」按鈕（不能二創二創）；作者與原創的作者可以刪
function remixCardHtml(r, me, mineOrig) {
  const mine = r.userId === me.id;
  const canDel = mine || mineOrig;
  return `<li class="rx-card rx-remix${mine ? ' mine' : ''}">
    <button type="button" class="rx-img" data-rx-view="${esc(r.id)}" aria-label="查看 ${esc(r.author.displayName)} 的二創大圖">
      <img data-rx-img="${esc(r.id)}" data-thumb="1" alt="" decoding="async">
    </button>
    <span class="rx-meta">
      <span class="rx-who">${avatar(r.author, 22)}<b>${nameLine(r.author)}</b>${mine ? '<span class="rx-mine">我的</span>' : ''}</span>
      <span class="rx-foot"><span class="muted small">${esc(formatAgo(r.createdAt))}</span>
        ${canDel ? `<button type="button" class="icon-btn small" data-rx-del-remix="${esc(r.id)}" aria-label="${mine ? '刪除我的二創' : `移除 ${esc(r.author.displayName)} 的二創`}">${icon('trash', 16)}</button>` : ''}</span>
    </span>
  </li>`;
}

async function openFull(c, post) {
  if (!post) return;
  try {
    const url = await imageUrl(c, post);
    const rec = post.userId === deps.state.me.id ? await archive.getRemix(post.id).catch(() => null) : null;
    lightbox(url, {
      caption: `${post.author.displayName}${post.caption ? `：${post.caption}` : ''}`,
      onDownload: async () => {
        const blob = rec?.blob || await deps.state.backend.fetchRemixBlob(post.id);
        downloadBlob(blob, `art-day-remix-${post.id.slice(0, 8)}.jpg`);
      },
    });
  } catch (e) {
    console.warn(e);
    toast('這件作品已經不在了', 'error');
  }
}

async function removePost(post, { me, onDone }) {
  if (!post) return;
  const isOriginal = !post.parentId;
  const mine = post.userId === me.id;
  const message = isOriginal
    ? '刪除這件原創作品？大家就看不到它了，別人貼在它下面的二創也會一起刪掉。（你的裝置裡還會留著一份存檔。）'
    : mine
      ? '刪除你的這件二創？大家就看不到它了。（你的裝置裡還會留著一份存檔。）'
      : `移除 ${post.author.displayName} 貼在你作品下的這件二創？`;
  const ok = await confirmDialog(message, { title: isOriginal ? '刪除原創作品' : mine ? '刪除二創' : '移除二創', ok: isOriginal || mine ? '刪除' : '移除', danger: true });
  if (!ok) return;
  try {
    await deps.state.backend.deleteRemix(post.id);
    toast(isOriginal || mine ? '已刪除' : '已移除');
    onDone?.();
  } catch (e) {
    console.warn(e);
    toast(e?.message || '刪除失敗', 'error');
  }
}

// ════════════════════════════════════════════════════════════════
//  「我的」通知：二創了我的作品（縮圖用本機存檔，沒有就只顯示文字）
// ════════════════════════════════════════════════════════════════

export async function fillNotifThumbs(slot, c) {
  if (!slot) return;
  for (const holder of $$('[data-remix-thumb]', slot)) {
    try {
      const rec = await archive.getRemix(holder.dataset.remixThumb);
      if (!rec || !c.alive || !holder.isConnected) continue;
      const img = $('img', holder);
      img.src = c.url(rec.thumb || rec.blob);
      holder.hidden = false;
    } catch { /* 沒有縮圖就只顯示文字 */ }
  }
}

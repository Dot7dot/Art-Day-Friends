// Art Day · 藝術小日曆
// 每天隨手畫一張，只給朋友看 24 小時；所有的畫都留在自己的裝置裡。

import { SUPABASE_URL, SUPABASE_ANON_KEY, MAX_CLOUD_DRAWINGS_PER_DAY as CLOUD_MAX } from './config.js';
import * as archive from './archive.js';
import * as pending from './pending-import.js';
import * as imgCache from './image-cache.js';
import { processImage, cloudCopy, makeThumb, dataURLToBlob, makeAvatar } from './imaging.js';
import { icon } from './icons.js';
import { dayKey, addDays, dayParts, formatDayLong, formatDayShort, formatTime, formatAgo, shareEnd, formatRemaining } from './dates.js';
import { esc, toast, openModal, confirmDialog, avatar, uuid, copyText, downloadBlob, setBusy } from './ui.js';
import { openSketchPad } from './sketch.js';
import { ANIMALS, checkRecoveryInput, SCHOOL_MAX, MSG as RECOVERY_MSG } from './recovery.js';
import { openDrawingModal, threadsHtml, toggleThread } from './drawing-modal.js';
import { initStreaks, gemSlot, gemSvg, gemTier, refreshMine as refreshMyStreak, myStreak, streakLineHtml, resetStreaks } from './streak.js';
import { initExtras, startupExtras, claimFrames, heartBtn, heartsOn, loadLiked, toggleHeart, paintHearts, loadMyHearts, heartsLineHtml, framesOn, openFramePicker } from './extras.js';
import { initTheme, themeButtonHtml } from './theme.js';
import { openChangelog, markUpdateSeen } from './changelog.js';
import { marqueeHtml, mountMarquee } from './marquee.js';
import { initRemix, viewRemix, fillNotifThumbs } from './remix.js';
import { cameraMode, openCameraModal } from './camera.js';
import { isIOS, isAndroid, isMobileDevice, isStandalone, albumName, toFile, saveToAlbum, savedMessage, canShareFiles, downloadFiles, getAutoSave, setAutoSave, requestPersistOnce } from './album.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const app = document.getElementById('app');

const state = {
  backend: null,
  me: null,
  today: dayKey(),
  calMonth: null,
  selDay: null, // 日曆下方顯示哪一天；null = 今天
  incoming: 0,
  unread: 0,       // 沒讀的通知（戳 + 回覆），顯示在「我的」
  notifOk: null,   // 資料庫有通知功能嗎（null = 還不知道，false = 還沒更新 schema.sql）
  textOk: null,    // 資料庫有文字貼文嗎（null = 還不知道，false = 還沒更新 schema.sql）
  badgeFor: null,
  poked: new Map(), // 這次使用期間已經戳過的人 → 時間（毫秒）
  maintainedDay: null,
};

// ── 安裝成 App（Android／電腦 Chrome 會送來 beforeinstallprompt；iOS 沒有，要手動「加入主畫面」）──
let installEvent = null;
const installWatchers = new Set();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // 不讓瀏覽器自己跳出來，改在「我的」放一顆按鈕
  installEvent = e;
  installWatchers.forEach((fn) => fn());
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  installWatchers.forEach((fn) => fn());
});

// service worker：讓網站可以安裝、離線也打得開（網路優先，更新網站後下次打開就是新版）
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || window.isSecureContext === false) return;
  const reg = () => navigator.serviceWorker.register('sw.js', { scope: './' }).catch((e) => console.warn('service worker', e));
  if (document.readyState === 'complete') reg(); else window.addEventListener('load', reg, { once: true });
}
registerServiceWorker();
initTheme();

initExtras(state, () => render());
initRemix({ state, mountPhotoInputs }); // 二創區（js/remix.js）：共用「拍照／上傳圖片」的隱藏輸入
const isDemo = () => state.backend?.mode === 'local';
const inviteLink = (u) => `${location.origin}${location.pathname}#/add/${encodeURIComponent(u)}`;
const spinner = '<span class="spinner" aria-hidden="true"></span>';

// ════════════════════════════════════════════════════════════════
//  畫面生命週期：切換頁面時釋放圖片網址與計時器
// ════════════════════════════════════════════════════════════════

let ctx = null;
function newCtx() {
  ctx?.dispose();
  ctx = makeCtx();
  return ctx;
}

function makeCtx() {
  const urls = [];
  const named = new Map(); // key -> object URL (one per image per view; reused when the feed refreshes)
  const timers = [];
  const cleanups = [];
  const c = {
    alive: true,
    url(blob) { const u = URL.createObjectURL(blob); urls.push(u); return u; },
    keyedUrl(key, blob) { if (!named.has(key)) named.set(key, c.url(blob)); return named.get(key); },
    knownUrl(key) { return named.get(key); },
    every(fn, ms) { timers.push(setInterval(fn, ms)); },
    onDispose(fn) { cleanups.push(fn); },
    dispose() {
      if (!c.alive) return;
      c.alive = false;
      cleanups.forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
      timers.forEach(clearInterval);
      setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 1000);
    },
  };
  return c;
}

/** 頁面裡可以單獨換掉的一塊（例如選了別天）：自己的網址與計時器，頁面離開時一起釋放 */
function subCtx(parent) {
  const k = makeCtx();
  parent.onDispose(() => k.dispose());
  return k;
}

// ════════════════════════════════════════════════════════════════
//  啟動
// ════════════════════════════════════════════════════════════════

async function loadBackend() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    const m = await import('./backend-supabase.js');
    return m.createSupabaseBackend(SUPABASE_URL, SUPABASE_ANON_KEY);
  }
  const m = await import('./backend-local.js');
  return m.createLocalBackend();
}

async function boot() {
  app.innerHTML = `<div class="splash">${brandMark(56)}</div>`;
  try {
    state.backend = await loadBackend();
    state.me = await state.backend.init();
  } catch (e) {
    console.error(e);
    app.innerHTML = `
      <div class="fatal">
        ${brandMark(48)}
        <h1>暫時連不上 Art Day</h1>
        <p class="muted">${esc(e.message || e)}</p>
        <button class="btn btn-primary" onclick="location.reload()">${icon('refresh', 18)}<span>重新整理</span></button>
      </div>`;
    return;
  }
  initStreaks(state);
  state.backend.onAuthChange((me) => {
    if (me?.id !== state.me?.id) resetStreaks();
    state.me = me;
    render();
  });
  window.addEventListener('hashchange', render);
  setInterval(checkDayChange, 30_000);
  setInterval(() => { if (state.me && !document.hidden) refreshBadge(true); }, 60_000);
  // 每分鐘更新畫面上「剩 N 小時」；有畫到期就把它標成「僅本機」
  setInterval(() => { if (state.me && !document.hidden && tickShare(document) > 0) expireMine(); }, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkDayChange();
    if (state.me) { tickShare(document); expireMine(); }
  });
  render();
}

function checkDayChange() {
  const t = dayKey();
  if (t === state.today) return;
  state.today = t;
  state.selDay = null;
  state.calMonth = null;
  if (!state.me) return;
  const name = parseRoute().name || 'friends';
  if (name === 'friends' || name === 'calendar') render();
  else dailyMaintenance();
}

// ── 分享時間：每張畫從上傳起 24 小時（不看日期、不看午夜）──

/** 這張本機畫的雲端副本到哪一刻為止：優先用伺服器回報的期限，沒有就用建立時間 + 24 小時 */
const endOf = (d) => d.sharedUntil || shareEnd(d.createdAt);
/** 雲端副本還在分享（或還來得及上傳）嗎？ */
const sharing = (d, now = Date.now()) => d.cloud !== 'local' && endOf(d) > now;

/** 最近幾天的本機貼文（圖片＋文字；24 小時內的貼文最多跨到昨天，多抓一點保險） */
const recentMineAll = async () => (await archive.drawingsInRange(state.me.id, addDays(dayKey(), -3), '9999-99-99', { kind: 'all' })).sort((a, b) => a.createdAt - b.createdAt);

/** 最近幾天的本機圖片貼文 */
const recentMine = async () => (await recentMineAll()).filter(archive.isImagePost);

/** 目前還在分享中的圖片（不分哪一天；雲端張數上限只算圖片） */
const sharingMine = async () => (await recentMine()).filter((d) => sharing(d));

/** 分享期限到了的畫，在本機標成「僅本機」（按建立時間，不看日期） */
async function expireMine() {
  const me = state.me;
  if (!me) return;
  try {
    const now = Date.now();
    await archive.updateDrawings(me.id, (d) => d.cloud !== 'local' && endOf(d) <= now, () => ({ cloud: 'local' }));
  } catch (e) { console.warn('expire failed', e); }
}

const STATUS = {
  synced: { cls: 'ok', ico: 'cloud', text: '已分享' },
  pending: { cls: 'warn', ico: 'refresh', text: '未同步・重試' },
  local: { cls: '', ico: 'device', text: '僅本機' },
};

const localBadge = () => `<span class="badge">${icon(STATUS.local.ico, 14)}<span>${STATUS.local.text}</span></span>`;

/**
 * 一張畫的分享狀態標籤。分享中顯示剩餘時間（tickShare 每分鐘更新），到期就變「僅本機」。
 * retry = true 時，未同步的做成可點的「重試」按鈕。
 */
function shareBadge(d, { retry = false } = {}) {
  const now = Date.now();
  if (d.cloud === 'local' || endOf(d) <= now) return localBadge();
  const end = endOf(d);
  if (d.cloud === 'pending') {
    return retry
      ? `<button class="badge warn" data-retry="${esc(d.id)}" data-share-end="${end}">${icon(STATUS.pending.ico, 14)}<span>${STATUS.pending.text}</span></button>`
      : `<span class="badge warn" data-share-end="${end}">${icon(STATUS.pending.ico, 14)}<span>未同步</span></span>`;
  }
  return `<span class="badge ok" data-share-end="${end}">${icon('cloud', 14)}<span>分享中 · 剩 ${formatRemaining(end - now)}</span></span>`;
}

/** 更新 root 底下所有分享標籤的剩餘時間；到期的換成「僅本機」。回傳這次到期的個數 */
function tickShare(root) {
  const now = Date.now();
  let expired = 0;
  for (const el of root.querySelectorAll('[data-share-end]')) {
    const end = Number(el.dataset.shareEnd);
    if (end <= now) {
      el.outerHTML = localBadge();
      expired++;
    } else if (el.classList.contains('ok')) {
      el.lastElementChild.textContent = `分享中 · 剩 ${formatRemaining(end - now)}`;
    }
  }
  return expired;
}

/** 每小時一次：把到期的畫標成「僅本機」，並請雲端刪掉我已過期的副本（沒到期的不動） */
async function dailyMaintenance() {
  const me = state.me;
  if (!me) return;
  await expireMine();
  const key = `${me.id}:${state.today}:${new Date().getHours()}`;
  if (state.maintainedDay === key) return;
  state.maintainedDay = key;
  try {
    await state.backend.purgeMyPast();
  } catch (e) {
    console.warn('daily maintenance failed', e);
    state.maintainedDay = null;
  }
}

// ════════════════════════════════════════════════════════════════
//  路由
// ════════════════════════════════════════════════════════════════

const VIEWS = { friends: viewFriends, calendar: viewCalendar, remix: viewRemix, me: viewMe }; // remix = 二創區（#/remix 與 #/remix/<id>）
const HOME = 'friends'; // 首頁 = 好友動態

function parseRoute() {
  const [name = '', arg = ''] = location.hash.replace(/^#\/?/, '').split('/');
  let decoded = arg;
  try { decoded = decodeURIComponent(arg); } catch { /* 保持原樣 */ }
  return { name, arg: decoded };
}

let lastRoute = '';
async function render() {
  let route = parseRoute();
  if (route.name === 'today') {
    // 舊的「今天」網址：導到合併後的日曆頁，並選回今天
    state.selDay = null;
    state.calMonth = null;
    history.replaceState(null, '', `${location.pathname}${location.search}#/calendar`);
    route = parseRoute();
  }
  if (route.name === 'add' && route.arg) {
    sessionStorage.setItem('artday.invite', route.arg);
    location.replace('#/friends/list');
    return;
  }
  const c = newCtx();
  if (!state.me) { state.extrasFor = null; renderAuth(c); return; }

  const name = VIEWS[route.name] ? route.name : HOME;
  if (!VIEWS[route.name]) history.replaceState(null, '', `${location.pathname}${location.search}#/${HOME}`);
  const routeKey = `${name}/${route.arg}`;
  if (routeKey !== lastRoute) window.scrollTo(0, 0);
  lastRoute = routeKey;

  renderShell(name);
  if (state.extrasFor !== state.me.id) { state.extrasFor = state.me.id; startupExtras(); } // 領取成就外框、第一次顯示新功能介紹
  dailyMaintenance();
  refreshBadge();
  const view = $('#view');
  try {
    await VIEWS[name](view, c, route.arg);
  } catch (e) {
    console.error(e);
    if (c.alive) view.innerHTML = errorBlock(e);
  }
}

function errorBlock(e) {
  return `<div class="empty">
    <div class="empty-art">${icon('cloudOff', 34)}</div>
    <h2>出了一點狀況</h2>
    <p class="muted">${esc(e?.message || e)}</p>
    <button class="btn" onclick="location.reload()">${icon('refresh', 18)}<span>重新整理</span></button>
  </div>`;
}

// ════════════════════════════════════════════════════════════════
//  外框：頂部列 + 導覽
// ════════════════════════════════════════════════════════════════

function brandMark(size = 30) {
  return `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">
    <rect x="3" y="5.5" width="26" height="23.5" rx="8" fill="#fff" stroke="#F2994A" stroke-width="2"/>
    <path d="M3 12.5h26" stroke="#F2994A" stroke-width="2"/>
    <circle cx="16" cy="20.8" r="3.6" fill="#F2994A"/>
    <path d="M10.5 3v5M21.5 3v5" stroke="#2A2622" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function navItem(key, label, ico, active) {
  const on = key === active;
  return `<a class="nav-item ${on ? 'on' : ''}" href="#/${key}" ${on ? 'aria-current="page"' : ''}>
    <span class="nav-ico">${icon(ico)}${key === 'friends' ? '<span class="nav-badge" data-badge hidden></span>' : ''}${key === 'me' ? '<span class="nav-badge" data-badge-me hidden></span>' : ''}</span>
    <span class="nav-label">${label}</span>
  </a>`;
}

function renderShell(active) {
  app.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="#/friends">${brandMark()}<span class="brand-name">Art Day</span><span class="brand-sub">藝術小日曆</span></a>
        <nav class="nav" aria-label="主選單">
          ${navItem('friends', '好友', 'users', active)}
          ${navItem('calendar', '日曆', 'calendar', active)}
          ${navItem('remix', '二創區', 'remix', active)}
          ${navItem('me', '我的', 'user', active)}
        </nav>
        ${themeButtonHtml()}
      </div>
    </header>
    ${isDemo() ? `<div class="demo-bar"><div class="demo-inner">
      <span class="demo-dot"></span>
      <span><b>示範模式</b>　帳號與好友只存在這台裝置</span>
      <button class="link-btn" data-demo-help>如何連接雲端？</button>
    </div></div>` : ''}
    <main id="view" class="view"></main>`;
  $('[data-demo-help]')?.addEventListener('click', showCloudHelp);
  applyBadge();
}

function showCloudHelp() {
  openModal({
    title: '連接雲端，和朋友真正分享',
    content: `
      <p>目前是<b>本機示範模式</b>：可以完整體驗，但帳號、好友與「雲端」都只存在這個瀏覽器。</p>
      <ol class="steps">
        <li>到 <b>supabase.com</b> 建立免費專案。</li>
        <li>在 SQL Editor 執行專案裡的 <code>supabase/schema.sql</code>。</li>
        <li>把 Project URL 與 anon key 填進 <code>js/config.js</code>，推上 GitHub。</li>
      </ol>
      <p class="muted small">詳細步驟請看專案的 README。連接後，大家就能各自註冊、加好友，並看到彼此 24 小時內的畫。</p>
      <div class="modal-foot"><button class="btn btn-primary" data-close>知道了</button></div>`,
  });
}

let badgeAt = 0;
let badgeInflight = null;
async function refreshBadge(force = false) {
  const me = state.me;
  if (!me) return;
  if (state.badgeFor !== me.id) { // 換了帳號：從頭來過
    Object.assign(state, { badgeFor: me.id, incoming: 0, unread: 0, notifOk: null });
    state.poked = new Map();
    badgeAt = 0;
  }
  if (badgeInflight) await badgeInflight; // 已經在查了：等同一次結果
  else if (force || Date.now() - badgeAt > 60_000) {
    badgeAt = Date.now();
    badgeInflight = Promise.all([
      state.backend.listFriendships().then((f) => { state.incoming = f.incoming.length; }).catch(() => { /* 忽略 */ }),
      state.notifOk === false ? null : state.backend.unreadNotificationCount().then((n) => { state.unread = n; state.notifOk = true; }).catch((e) => {
        if (e?.code === 'FEATURE_UNSUPPORTED') { state.notifOk = false; state.unread = 0; } // 還沒更新 schema.sql：不顯示、也不再查
      }),
    ]).finally(() => { badgeInflight = null; });
    await badgeInflight;
  }
  applyBadge();
}

function applyBadge() {
  $$('[data-badge]').forEach((b) => {
    b.textContent = state.incoming > 9 ? '9+' : String(state.incoming);
    b.hidden = !state.incoming;
  });
  const onMe = parseRoute().name === 'me'; // 正在看「我的」：通知都在眼前，不再顯示
  $$('[data-badge-me]').forEach((b) => {
    b.textContent = state.unread > 9 ? '9+' : String(state.unread);
    b.hidden = !state.unread || onMe;
  });
}

// ════════════════════════════════════════════════════════════════
//  註冊／登入
// ════════════════════════════════════════════════════════════════

function renderAuth() {
  const cloud = !isDemo();
  let mode = localStorage.getItem('artday.hasAccount') ? 'login' : 'signup';

  app.innerHTML = `
    <div class="auth">
      <div class="auth-top">${themeButtonHtml()}</div>
      <div class="auth-card">
        <div class="auth-brand">${brandMark(46)}<div><h1>Art Day</h1><p>藝術小日曆</p></div></div>
        <p class="auth-lead">每天隨手畫一張，<br>只給朋友看 24 小時。</p>
        <div class="segmented" role="tablist" aria-label="註冊或登入">
          <button type="button" role="tab" data-mode="signup">註冊</button>
          <button type="button" role="tab" data-mode="login">登入</button>
        </div>
        <div data-pending-slot></div>
        <form class="auth-form" novalidate></form>
        <div class="auth-import">
          <button type="button" class="link-btn" data-import-backup>${icon('upload', 16)}<span>匯入存檔</span></button>
          <span class="field-hint">有備份檔（換手機、找不回帳號）？先在這裡匯入</span>
          <input type="file" data-import-file accept=".json,application/json" hidden>
        </div>
      </div>
      <ul class="rules">
        <li><span class="rule-ico">${icon('users')}</span><div><b>加好友</b><span>就能看到對方 24 小時內畫的圖</span></div></li>
        <li><span class="rule-ico">${icon('hourglass')}</span><div><b>24 小時</b><span>發佈 24 小時後，好友就看不到了</span></div></li>
        <li><span class="rule-ico">${icon('device')}</span><div><b>畫留在身邊</b><span>每一張都存在你的裝置，變成一本日曆</span></div></li>
      </ul>
      ${cloud ? '' : `<p class="auth-demo muted small"><span class="demo-dot"></span>示範模式：資料只存在這台裝置。<button class="link-btn" data-demo-help>如何連接雲端？</button></p>`}
    </div>`;

  $('[data-demo-help]')?.addEventListener('click', showCloudHelp);
  const form = $('.auth-form');

  const field = (name, label, attrs, hint = '') => `
    <label class="field">
      <span class="field-label">${label}</span>
      ${name === 'username'
        ? `<span class="input-adorn"><span>@</span><input name="${name}" ${attrs}></span>`
        : `<input name="${name}" ${attrs}>`}
      ${hint ? `<span class="field-hint">${hint}</span>` : ''}
    </label>`;

  function paint() {
    $$('[data-mode]').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    });
    const userAttrs = 'autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="例如 momo_draws"';
    form.innerHTML = mode === 'signup'
      ? `${field('displayName', '暱稱', 'maxlength="30" required placeholder="朋友看到的名字" autocomplete="nickname"')}
         ${field('username', '使用者 ID', `${userAttrs} maxlength="20"`, '3–20 個英文小寫、數字或底線，朋友用它找到你，之後不能修改')}
         ${field('password', '密碼', 'type="password" autocomplete="new-password" minlength="6" required placeholder="至少 6 個字元"', '不需要信箱。下一步可以設定兩個問題，忘記密碼時用來重設（可跳過）')}
         <p class="form-error" role="alert" hidden></p>
         <button class="btn btn-primary btn-block" type="submit">建立帳號</button>`
      : `${field('username', '使用者 ID', userAttrs)}
         ${field('password', '密碼', 'type="password" autocomplete="current-password" required')}
         <p class="auth-aux"><button type="button" class="link-btn" data-forgot>忘記密碼？</button></p>
         <p class="form-error" role="alert" hidden></p>
         <button class="btn btn-primary btn-block" type="submit">登入</button>`;
  }
  paint();

  form.addEventListener('click', (e) => {
    if (e.target.closest('[data-forgot]')) openForgotPassword(form.elements.username?.value);
  });

  const setMode = (m) => { if (m !== mode) { mode = m; paint(); } };
  $('.segmented').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  // ── 匯入存檔：選檔 → 檢查 → 存進 IndexedDB → 顯示摘要卡，登入／註冊後自動匯入 ──
  const slot = $('[data-pending-slot]');
  const paintPending = (meta) => {
    if (!meta) { slot.innerHTML = ''; return; }
    const who = meta.username ? `這份存檔是 <b>@${esc(meta.username)}</b> 的，` : '這份存檔';
    slot.innerHTML = `<div class="import-card" role="status">
      <span class="rule-ico">${icon('upload')}</span>
      <div class="import-card-main">
        <p class="import-card-title">${who}共 <b>${meta.drawings}</b> 張畫、<b>${(meta.notes || 0) + (meta.texts || 0)}</b> 篇文字</p>
        <p class="field-hint">登入或註冊後，會自動匯入到你的帳號（只存在這台裝置）。</p>
        <div class="btn-row">
          <button type="button" class="btn btn-small ${mode === 'login' ? 'btn-primary' : ''}" data-pending-go="login">登入</button>
          <button type="button" class="btn btn-small ${mode === 'signup' ? 'btn-primary' : ''}" data-pending-go="signup">註冊新帳號</button>
          <button type="button" class="btn btn-small btn-ghost" data-pending-cancel>取消</button>
        </div>
      </div></div>`;
  };
  slot.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-pending-go]');
    if (go) { setMode(go.dataset.pendingGo); paintPending(await pending.getPendingMeta()); form.elements.username?.focus(); return; }
    if (e.target.closest('[data-pending-cancel]')) {
      await pending.clearPending();
      paintPending(null);
      toast('已取消匯入存檔');
    }
  });
  $('[data-import-backup]').addEventListener('click', () => $('[data-import-file]').click());
  $('[data-import-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { data, summary } = archive.parseBackup(await file.text());
      if (!summary.drawings && !summary.notes && !summary.texts) throw new Error('這份存檔裡沒有可以匯入的畫或文字');
      await pending.savePending(data, summary);
      paintPending(await pending.getPendingMeta());
    } catch (ex) {
      console.warn(ex);
      toast(ex.message || '讀取存檔失敗', 'error');
    }
  });
  pending.getPendingMeta().then(paintPending);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const err = $('.form-error', form);
    const btn = $('button[type="submit"]', form);
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;

    const username = (fd.username || '').trim().replace(/^@/, '').toLowerCase();
    const password = fd.password || '';
    try {
      if (mode === 'signup') {
        const displayName = (fd.displayName || '').trim();
        if (!displayName) return fail('請填寫暱稱');
        if (!/^[a-z0-9_]{3,20}$/.test(username)) return fail('使用者 ID 需為 3–20 個英文小寫、數字或底線');
        if (password.length < 6) return fail('密碼至少需要 6 個字元');
        setBusy(btn, true, '建立中…');
        if (!(await state.backend.usernameAvailable(username))) { setBusy(btn, false); return fail('這個使用者 ID 已經有人用了，換一個吧'); }
        const res = await state.backend.signUp({ password, username, displayName });
        localStorage.setItem('artday.hasAccount', '1');
        state.me = res.user;
        showRecoveryStep();
        return;
      } else {
        if (!username) return fail('請填寫使用者 ID');
        if (!password) return fail('請填寫密碼');
        setBusy(btn, true, '登入中…');
        state.me = await state.backend.signIn({ login: username, password });
        localStorage.setItem('artday.hasAccount', '1');
        await runPendingImport(state.me);
      }
      render();
    } catch (ex) {
      console.warn(ex);
      setBusy(btn, false);
      fail(ex.message || '發生錯誤，請再試一次');
    }
  });
}

/** 把「待匯入的存檔」匯入這個帳號，顯示進度與結果，成功後清掉。出錯或使用者不同意時，存檔會繼續保留 */
async function importPending(user, meta) {
  const big = meta.drawings >= 12;
  let m = null;
  let bar = null;
  let label = null;
  if (big) {
    m = openModal({
      title: '匯入存檔', className: 'modal-small album-saver', beforeClose: () => false,
      content: `<p class="confirm-text">正在匯入，請先不要關閉頁面…</p>
        <div class="progress"><i></i></div><p class="muted small" data-count>0 / ${meta.drawings}</p>`,
    });
    bar = $('.progress > i', m.body);
    label = $('[data-count]', m.body);
  }
  try {
    const data = await pending.getPendingData();
    if (!data) { await pending.clearPending(); return; }
    const { added, texts: addedTexts } = await archive.importArchive(user.id, data, {
      makeThumb, dataURLToBlob,
      onProgress: big ? (done, total) => {
        bar.style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
        label.textContent = `${done} / ${total}`;
      } : undefined,
    });
    await pending.clearPending();
    m?.close(true);
    toast(added || addedTexts ? `已匯入 ${[added && `${added} 張畫`, addedTexts && `${addedTexts} 則文字貼文`, meta.notes && `${meta.notes} 篇文字記錄`].filter(Boolean).join('、')}` : '沒有新的內容需要匯入（都已經在日曆裡了）');
    return true;
  } catch (ex) {
    console.warn(ex);
    m?.close(true);
    toast(`${ex.message || '匯入失敗'}。存檔還保留著，可以到「我的」再試一次`, 'error');
    return false;
  }
}

/** 登入／註冊之後呼叫：有待匯入的存檔就匯入；存檔的帳號和現在的不同時先問過 */
async function runPendingImport(user) {
  let meta;
  try { meta = await pending.getPendingMeta(); } catch { return; }
  if (!meta) return;
  if (meta.username && meta.username !== user.username) {
    const ok = await confirmDialog(`這份存檔是 @${meta.username} 的，要匯入到 @${user.username} 嗎？`, { title: '匯入存檔', ok: '匯入', cancel: '先不要' });
    if (!ok) { toast('存檔先保留著，之後可以到「我的」匯入或捨棄'); return; }
  }
  return importPending(user, meta);
}

/** 註冊成功後的第二步：設定忘記密碼的兩個問題（可跳過），之後都會進到 App */
function showRecoveryStep() {
  const card = $('.auth-card');
  const canShare = typeof state.me?.sharePublic === 'boolean'; // 資料庫還沒更新時沒有這個欄位：不顯示
  // 這一步結束時（儲存或跳過）才套用「推薦」的選擇；預設勾選，也可以取消勾選
  const done = async (form) => {
    const box = form?.elements.sharePublic;
    if (box) {
      try { state.me = await state.backend.updateProfile({ sharePublic: box.checked }); } catch (e) { console.warn(e); }
    }
    if (canShare) markRecoCardSeen();
    markUpdateSeen(); // 新註冊的使用者看到的本來就是最新版，不跳「系統更新」
    toast(`歡迎，${state.me.displayName}！`);
    await runPendingImport(state.me);
    render();
  };
  card.innerHTML = `
    <div class="auth-brand">${brandMark(46)}<div><h1>帳號建好了</h1><p>${esc(state.me.displayName)} · @${esc(state.me.username)}</p></div></div>
    <h2 class="auth-step-title">設定忘記密碼的問題（可跳過）</h2>
    <p class="auth-note">因為沒有綁定信箱，萬一忘記密碼，要靠這兩個問題重設。<b>兩題都答對才能重設</b>，答案經過加密，連管理者也看不到。</p>
    <form class="auth-form" id="recovery-step" novalidate>
      ${recoveryFieldsHtml()}
      ${canShare ? `<div class="share-choice">
        <p class="field-label">公開分享（選擇）</p>
        ${shareSwitchHtml(true)}
        <p class="field-hint">就算跳過上面的問題，這個選擇也會套用。</p>
      </div>` : ''}
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">儲存</button>
      <button class="btn btn-ghost btn-block" type="button" data-skip>先跳過</button>
    </form>
    <p class="field-hint auth-foot">之後也可以到「我的」設定或修改。</p>`;
  const form = $('#recovery-step', card);
  $('[data-skip]', form).addEventListener('click', () => done(form));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const btn = $('button[type="submit"]', form);
    const { animal, school } = Object.fromEntries(new FormData(form));
    const bad = checkRecoveryInput(animal, school);
    err.hidden = !bad; err.textContent = bad;
    if (bad) return;
    setBusy(btn, true, '儲存中…');
    try {
      await state.backend.setRecoveryAnswers(animal, school);
      await done(form);
    } catch (ex) {
      console.warn(ex);
      setBusy(btn, false);
      err.textContent = `${ex.message || '儲存失敗'}。也可以先跳過，之後到「我的」再設定。`;
      err.hidden = false;
    }
  });
}

/** 「讓我的畫出現在推薦」的開關（註冊第二步、「我的」共用）；名稱 sharePublic，勾選 = 公開 */
function shareSwitchHtml(checked, attrs = '') {
  return `<label class="switch-row">
    <span class="switch-text"><b>讓我的畫出現在推薦</b>
      <span class="muted small">非好友也能看到我 24 小時內的畫與文字（只能看、不能留言），時間到就消失。可以隨時在「我的」關閉。</span></span>
    <input type="checkbox" role="switch" name="sharePublic" ${attrs} ${checked ? 'checked' : ''}><span class="switch" aria-hidden="true"></span>
  </label>`;
}

/** 兩個問題的欄位（註冊第二步、設定、忘記密碼共用） */
function recoveryFieldsHtml() {
  return `
    <label class="field"><span class="field-label">最喜歡的動物</span>
      <select name="animal" required>
        <option value="">請選擇</option>
        ${ANIMALS.map((a) => `<option value="${a.key}">${esc(a.label)}</option>`).join('')}
      </select></label>
    <label class="field"><span class="field-label">你是什麼國小畢業的</span>
      <input name="school" maxlength="${SCHOOL_MAX}" autocomplete="off" autocapitalize="none" spellcheck="false" required placeholder="例如 大安國小">
      <span class="field-hint">重設密碼時要寫得一樣（「國小」可寫可不寫）</span></label>`;
}

const RESET_ERRORS = {
  wrong: '答案不太對，請再確認一下。連續答錯 5 次，這個帳號會暫時鎖住 24 小時',
  locked: '答錯的次數太多了，這個帳號暫時無法重設，請 24 小時後再試，或聯絡網站管理員',
  weak_password: '新密碼至少需要 6 個字元',
};

/** 登入畫面的「忘記密碼？」：先確認有沒有設定問題，再回答問題並設定新密碼 */
function openForgotPassword(prefill = '') {
  const m = openModal({ title: '忘記密碼', className: 'modal-small', content: '' });
  const body = m.body;
  const showError = (form, msg) => { const el = $('.form-error', form); el.textContent = msg; el.hidden = !msg; };

  function stepUser() {
    body.innerHTML = `<form class="stack" novalidate>
      <p class="muted small">輸入你的使用者 ID，我們會確認你有沒有設定過忘記密碼的問題。</p>
      <label class="field"><span class="field-label">使用者 ID</span>
        <span class="input-adorn"><span>@</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="20" autofocus></span></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="modal-foot"><button type="button" class="btn" data-close>取消</button><button class="btn btn-primary" type="submit">下一步</button></div>
    </form>`;
    const form = $('form', body);
    form.elements.username.value = (prefill || '').trim();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = form.elements.username.value.trim().replace(/^@/, '').toLowerCase();
      if (!username) return showError(form, '請填寫使用者 ID');
      const btn = $('button[type="submit"]', form);
      setBusy(btn, true, '確認中…');
      try {
        const ok = await state.backend.recoveryAvailable(username);
        if (ok) stepAnswers(username); else stepNone(username);
      } catch (ex) {
        console.warn(ex);
        setBusy(btn, false);
        showError(form, ex.message || RECOVERY_MSG.resetFailed);
      }
    });
  }

  function stepNone() {
    body.innerHTML = `<div class="stack">
      <p class="confirm-text">這個帳號沒有設定忘記密碼的問題，所以無法自己重設。請聯絡網站管理員，請他幫你重設密碼。</p>
      <div class="modal-foot"><button class="btn" data-back>換一個 ID</button><button class="btn btn-primary" data-close>知道了</button></div></div>`;
    $('[data-back]', body).addEventListener('click', stepUser);
  }

  function stepAnswers(username) {
    body.innerHTML = `<form class="stack" novalidate>
      <p class="muted small">@${esc(username)}，請回答你當初設定的兩個問題，再設定新密碼。</p>
      ${recoveryFieldsHtml()}
      <label class="field"><span class="field-label">新密碼</span>
        <input name="newPassword" type="password" autocomplete="new-password" minlength="6" required placeholder="至少 6 個字元"></label>
      <label class="field"><span class="field-label">再輸入一次新密碼</span>
        <input name="confirm" type="password" autocomplete="new-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="modal-foot"><button type="button" class="btn" data-close>取消</button><button class="btn btn-primary" type="submit">重設密碼</button></div>
    </form>`;
    const form = $('form', body);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { animal, school, newPassword, confirm } = Object.fromEntries(new FormData(form));
      const bad = checkRecoveryInput(animal, school)
        || (newPassword.length < 6 ? RESET_ERRORS.weak_password : '')
        || (newPassword !== confirm ? '兩次輸入的新密碼不一樣' : '');
      showError(form, bad);
      if (bad) return;
      const btn = $('button[type="submit"]', form);
      setBusy(btn, true, '重設中…');
      try {
        const status = await state.backend.resetPassword({ username, animal, school, newPassword });
        if (status !== 'ok') { setBusy(btn, false); return showError(form, RESET_ERRORS[status] || RECOVERY_MSG.resetFailed); }
      } catch (ex) {
        console.warn(ex);
        setBusy(btn, false);
        return showError(form, ex.message || RECOVERY_MSG.resetFailed);
      }
      try {
        state.me = await state.backend.signIn({ login: username, password: newPassword });
        localStorage.setItem('artday.hasAccount', '1');
        m.close(true);
        toast('密碼已重設，歡迎回來！');
        render();
      } catch (ex) {
        console.warn(ex);
        m.close(true);
        toast('密碼已重設，請用新密碼登入');
        const u = $('.auth-form input[name="username"]');
        if (u) u.value = username;
        $('.auth-form input[name="password"]')?.focus();
      }
    });
  }

  stepUser();
}

// ════════════════════════════════════════════════════════════════
//  今天（日曆頁下方的當天內容）
// ════════════════════════════════════════════════════════════════

async function addDrawing(blob, source) {
  const me = state.me;
  const day = dayKey();
  const p = await processImage(blob);
  const cloudUsed = (await sharingMine()).length; // 同時分享中的張數（不分哪一天）
  const rec = {
    id: uuid(), userId: me.id, day, blob: p.full, thumb: p.thumb, width: p.width, height: p.height,
    createdAt: Date.now(), source, cloud: cloudUsed < CLOUD_MAX ? 'pending' : 'local',
  };
  await archive.putDrawing(rec);
  return rec;
}

/** 把一張畫上傳到雲端（建立 24 小時內都可以）；失敗時保留為「待同步」 */
async function pushDrawing(rec) {
  if (endOf(rec) <= Date.now()) { // 建立超過 24 小時：不再上傳
    await archive.putDrawing({ ...rec, cloud: 'local' });
    return false;
  }
  try {
    const image = await cloudCopy(rec.blob);
    const sharedUntil = await state.backend.uploadDrawing({
      id: rec.id, day: rec.day, image, width: rec.width, height: rec.height,
      expiresAt: new Date(shareEnd(rec.createdAt)).toISOString(), // 建議值；實際期限由雲端固定為上傳起 24 小時
    });
    rec.cloud = 'synced';
    if (sharedUntil) rec.sharedUntil = Date.parse(sharedUntil);
    await archive.putDrawing(rec);
    claimFrames(); // 第一次上傳 → 藍外框；連續 7 天 → 花花外框
    refreshMyStreak(); // 連勝寶石：更新自己的連勝（領到新的一階會跳出慶祝）
    return true;
  } catch (e) {
    rec.cloud = /上限/.test(e.message) ? 'local' : 'pending';
    await archive.putDrawing(rec);
    throw e;
  }
}

/**
 * 把圖片加進「今天」：存本機 → 同步到雲端（遵守每日雲端上限）→ 提示。
 * 「今天」頁與首頁的「＋」按鈕共用這一份。多次呼叫會排隊，不會同時計算雲端張數。
 *   onPending(n)  處理中的張數變化（開始時 +n，每張處理完 -1）
 *   onChange()    本機資料有變動，畫面可以重畫
 *   alive()       呼叫的畫面還在不在（不在就不顯示成功提示）
 *   link          成功提示附上「查看」連結，點了到「日曆」頁（今天）
 */
let addChain = Promise.resolve();
let addsInFlight = 0;
function addAndShareToday(blobs, source, opts = {}) {
  const run = () => addAndShareNow(blobs, source, opts);
  addsInFlight++;
  const p = addChain.then(run, run);
  addChain = p.catch(() => {});
  addChain.then(() => { addsInFlight--; });
  return p;
}

/**
 * 加圖片用的隱藏 <input>（放在畫面裡，點擊當下同步呼叫 .click()，手機瀏覽器才允許開啟）：
 *   pick() 上傳圖片：相簿或檔案，可多選（沒有 capture）
 *   take() 拍照：手機開系統相機（capture=environment，單張）；電腦開網頁內建的相機視窗
 * 選好的檔案交給 onFiles(files, source)；選完會清掉 value，同一張照片可以再拍／再選。
 */
function mountPhotoInputs(host, onFiles) {
  const mode = cameraMode();
  host.insertAdjacentHTML('beforeend', `
    <input type="file" accept="image/*" multiple hidden data-pick>
    ${mode ? '<input type="file" accept="image/*" capture="environment" hidden data-camera>' : ''}`);
  const pick = $(':scope > [data-pick]', host);
  const cam = $(':scope > [data-camera]', host);
  const wire = (input, source) => input?.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (files.length) onFiles(files, source);
  });
  wire(pick, 'upload');
  wire(cam, 'camera');
  return {
    canTake: !!mode,
    pick: () => pick.click(),
    take() {
      if (mode === 'native') cam.click();
      else if (mode === 'modal') {
        openCameraModal({ onFallback: () => pick.click() }).then((blob) => { if (blob) onFiles([blob], 'camera'); });
      }
    },
  };
}

async function addAndShareNow(blobs, source, { onPending, onChange, alive = () => true, link = false } = {}) {
  const me = state.me;
  onPending?.(blobs.length);
  await onChange?.();
  let failed = 0;
  let added = 0;
  const newRecs = [];
  for (const b of blobs) {
    let rec = null;
    try {
      rec = await addDrawing(b, source);
      newRecs.push(rec);
      added++;
    } catch (e) {
      toast(e.message || '這張圖片無法加入', 'error');
    }
    onPending?.(-1);
    await onChange?.();
    if (rec?.cloud === 'pending') {
      try { await pushDrawing(rec); } catch (e) { failed++; console.warn(e); }
      await onChange?.();
    } else if (rec?.cloud === 'local') {
      toast(`雲端同時最多分享 ${CLOUD_MAX} 張，這張先存在本機`);
    }
  }
  const action = link ? { action: { label: '查看', onClick: () => { location.hash = '#/today'; } } } : {};
  const auto = added > 0 && getAutoSave(me.id);
  const iosPrompt = auto && isIOS(); // iPhone 不能自動存進「照片」：改成提示一下，點了就開分享表
  if (failed) toast(link ? '有圖片還沒同步到雲端，可到「日曆」點「重試」' : '有圖片還沒同步到雲端，稍後可點「重試」', 'error', action);
  else if (added && alive() && !iosPrompt) toast(source === 'sketch' ? '放進今天了！' : '已加入今天', '', action);
  if (added) {
    requestPersistOnce(); // 第一張畫之後，請瀏覽器「不要自動清除」這個網站的資料
    if (auto) autoSaveToPhone(newRecs).catch((e) => console.warn('auto save failed', e));
  }
  return { added, failed };
}

// ════════════════════════════════════════════════════════════════
//  存到手機相簿
// ════════════════════════════════════════════════════════════════

/**
 * 把畫存到相簿。items = [{ blob, day, n }]（n = 那天的第幾張，用來取檔名）。
 * 必須在點擊事件裡直接呼叫：到 saveToAlbum 之前沒有任何 await，分享表才拿得到點擊的啟動狀態。
 */
function saveDrawingsToAlbum(items) {
  const files = items.map((i) => toFile(i.blob, albumName(i.day, i.n, i.blob.type || 'image/jpeg')));
  return saveToAlbum(files).then((result) => {
    const msg = savedMessage(result, files.length);
    if (msg) toast(msg);
    return result;
  });
}

/** 「自動存到手機」：新增畫之後 Android／電腦直接下載；iPhone／iPad 提示「存到相簿」，點一下開分享表 */
async function autoSaveToPhone(recs) {
  const day = recs[0].day;
  const list = await archive.drawingsOfDay(state.me.id, day);
  const files = recs.map((r) => toFile(r.blob, albumName(r.day, Math.max(1, list.findIndex((x) => x.id === r.id) + 1), r.blob.type || 'image/jpeg')));
  if (isIOS()) {
    toast(files.length > 1 ? `已加入 ${files.length} 張` : '已加入今天', '', {
      duration: 9000,
      action: { label: '存到相簿', onClick: () => { saveToAlbum(files).then((r) => { const m = savedMessage(r, files.length); if (m) toast(m); }); } },
    });
    return;
  }
  await downloadFiles(files);
  toast(isAndroid() ? '已自動存到手機（相簿的「Download」）' : '已自動下載到手機／電腦');
}

const recoCardKey = () => `artday.reco.card.${state.me?.id}`;
const recoCardSeen = () => { try { return !!localStorage.getItem(recoCardKey()); } catch { return false; } };
function markRecoCardSeen() { try { localStorage.setItem(recoCardKey(), '1'); } catch { /* 存不了就算了 */ } }

async function removeDrawing(rec) {
  if (rec.cloud === 'synced' && endOf(rec) > Date.now()) {
    await state.backend.deleteDrawing(rec.id); // 先刪雲端（留言也會一起刪），失敗就整個取消
  }
  await archive.deleteDrawing(rec.id);
  archive.replaceComments(rec.userId, [rec.id], []).catch((e) => console.warn(e));
}

// ════════════════════════════════════════════════════════════════
//  文字貼文（和圖片貼文分開發布；一樣分享 24 小時，好友可以留言、按愛心）
// ════════════════════════════════════════════════════════════════

const TEXT_MAX = 500;
const TEXT_UNSUPPORTED = '文字貼文還沒開放，請管理員更新資料庫';

function checkTextBody(body) {
  const t = String(body ?? '').trim();
  if (!t) throw new Error('請先寫點什麼');
  if (t.length > TEXT_MAX) throw new Error(`文字貼文最多 ${TEXT_MAX} 個字`);
  return t;
}

/** 發布一則文字貼文：先送到雲端（成功才會存進本機日曆）。資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED' */
async function publishText(body) {
  const me = state.me;
  const text = checkTextBody(body);
  if (state.textOk === false) throw Object.assign(new Error(TEXT_UNSUPPORTED), { code: 'FEATURE_UNSUPPORTED' });
  const id = uuid();
  const day = dayKey();
  let r;
  try {
    r = await state.backend.uploadTextPost({ id, day, body: text });
  } catch (e) {
    if (e?.code === 'FEATURE_UNSUPPORTED') state.textOk = false;
    throw e;
  }
  const rec = {
    id, userId: me.id, day, kind: 'text', body: text,
    createdAt: (r.createdAt && Date.parse(r.createdAt)) || Date.now(), cloud: 'synced',
    sharedUntil: (r.expiresAt && Date.parse(r.expiresAt)) || undefined,
  };
  await archive.putDrawing(rec);
  return rec;
}

/** 修改自己的文字貼文：還在分享中就同步到雲端（期限不會延長），否則只改本機 */
async function saveTextEdit(rec, body) {
  const text = checkTextBody(body);
  let next;
  if (rec.cloud === 'synced' && endOf(rec) > Date.now()) {
    const r = await state.backend.updateTextPost(rec.id, text);
    next = { ...rec, body: r.body, editedAt: (r.editedAt && Date.parse(r.editedAt)) || Date.now() };
  } else {
    next = { ...rec, body: text, editedAt: Date.now() };
  }
  await archive.putDrawing(next);
  return next;
}

/**
 * 寫文字的小視窗（發布、修改共用）。onSubmit(body) 成功就關閉；失敗時留在視窗裡，已經寫的字不會不見。
 */
function openTextComposer({ title = '發布文字', initial = '', submit = '發布', hint = '發布後好友 24 小時內看得到，也可以留言和按愛心。', onSubmit }) {
  const m = openModal({
    title,
    className: 'modal-compose',
    content: `<form class="compose-form" autocomplete="off">
      <textarea name="body" rows="8" maxlength="${TEXT_MAX}" placeholder="今天想說些什麼？心情、靈感、用了哪些顏色……" aria-label="文字貼文內容" autofocus>${esc(initial)}</textarea>
      <p class="field-hint">${esc(hint)}</p>
      <p class="form-error" role="alert" hidden></p>
      <div class="wish-foot">
        <span class="muted small" data-count>0/${TEXT_MAX}</span>
        <button class="btn btn-primary" type="submit" disabled>${icon('send', 18)}<span>${esc(submit)}</span></button>
      </div>
    </form>`,
  });
  const form = $('.compose-form', m.body);
  const ta = form.elements.body;
  const btn = $('button[type="submit"]', form);
  const err = $('.form-error', form);
  const refresh = () => {
    btn.disabled = !ta.value.trim() || (!!initial && ta.value.trim() === initial.trim());
    $('[data-count]', form).textContent = `${ta.value.length}/${TEXT_MAX}`;
  };
  ta.addEventListener('input', () => { err.hidden = true; refresh(); });
  refresh();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (!body) return;
    setBusy(btn, true);
    err.hidden = true;
    try {
      await onSubmit(body);
      m.close(true);
    } catch (ex) {
      console.warn(ex);
      err.textContent = ex?.message || '發布失敗，請再試一次';
      err.hidden = false;
      setBusy(btn, false);
      refresh();
    }
  });
  return m;
}

/** 發布文字（＋ 按鈕與日曆共用）；published(rec) 在成功後呼叫 */
function composeText(published) {
  return openTextComposer({
    onSubmit: async (body) => {
      const rec = await publishText(body);
      toast('已發布，好友 24 小時內看得到');
      await published?.(rec);
    },
  });
}

/** 修改自己的文字貼文 */
function editText(rec, changed) {
  return openTextComposer({
    title: '修改文字貼文', initial: rec.body, submit: '儲存',
    hint: rec.cloud === 'synced' && endOf(rec) > Date.now() ? '好友看到的內容也會一起更新，分享時間不會延長。' : '這則貼文已經過了分享時間，只會更新在這台裝置。',
    onSubmit: async (body) => {
      const next = await saveTextEdit(rec, body);
      toast('已更新');
      await changed?.(next);
    },
  });
}

async function deleteText(rec) {
  const live = rec.cloud === 'synced' && endOf(rec) > Date.now();
  if (!(await confirmDialog(live ? '刪除這則文字貼文？好友也會看不到，留言會一起刪除。' : '刪除這則文字貼文？它只存在這台裝置，刪除後就找不回來了。', { ok: '刪除', danger: true }))) return false;
  try { await removeDrawing(rec); toast('已刪除'); return true; } catch (err) { toast(err.message || '刪除失敗', 'error'); return false; }
}

/** 文字貼文的時間小字：「14:20」或「昨天 23:30」，編輯過再加「已編輯」 */
const textWhen = (t) => `${metaTime(t.createdAt)}${t.editedAt ? ' · 已編輯' : ''}`;

/**
 * 文字貼文卡片（首頁）：柔和的紙張底、較大的字、作者與時間、愛心與留言數。
 * mine = 我自己的（顯示收到的愛心、可以修改刪除）；reco = 推薦貼文；actions = 推薦貼文的「加好友／不感興趣」
 */
function textCard(profile, t, { mine = false, reco = false, actions = false } = {}) {
  const long = t.body.length > 120 || (t.body.match(/\n/g) || []).length > 4;
  return `<article class="post post-text ${mine ? 'post-mine' : ''} ${reco ? 'post-reco' : ''}" data-person="${esc(profile.id)}" data-text-card="${esc(t.id)}">
    <header class="post-head">
      ${avatar(profile, 42)}
      <div class="post-who"><b><span class="nm">${esc(profile.displayName)}</span>${gemSlot(profile.id)}${mine ? '<span class="me-tag">我</span>' : ''}${reco ? '<span class="reco-tag">推薦</span>' : ''}</b><span class="muted small">@${esc(profile.username)} · ${esc(textWhen(t))}</span></div>
      <span class="text-kind" aria-hidden="true">${icon('note', 16)}<span>文字</span></span>
    </header>
    <button type="button" class="text-paper" data-text-view="${esc(t.id)}" aria-label="查看全文${mine || !reco ? '與留言' : ''}">
      <span class="text-paper-body">${esc(t.body)}</span>${long ? '<span class="text-more">看全文</span>' : ''}
    </button>
    <div class="text-foot">
      ${mine
    ? `<span class="heart-count" data-hc="${esc(t.id)}" hidden title="收到的愛心（只有你看得到）">${icon('heart', 13)}<span></span></span>${cmtBadge(t.id, 0)}
         <span class="text-own-actions">
           <button type="button" class="cheer-act" data-text-edit="${esc(t.id)}">${icon('edit', 14)}<span>修改</span></button>
           <button type="button" class="cheer-act danger" data-text-del="${esc(t.id)}">${icon('trash', 14)}<span>刪除</span></button>
         </span>`
    : `${heartBtn(t.id, 'heart-btn-text')}${reco ? '' : cmtBadge(t.id, 0, true)}`}
    </div>
    ${reco && actions ? `<div class="post-actions" data-reco-actions="${esc(profile.id)}">
      <button class="btn btn-small btn-primary" data-reco-add="${esc(profile.id)}">${icon('userPlus', 16)}<span>加好友</span></button>
      <button class="btn btn-small btn-ghost" data-reco-skip="${esc(profile.id)}">不感興趣</button>
    </div>` : ''}
  </article>`;
}

/** 自己的文字貼文開啟全文與留言（首頁、日曆、通知共用） */
function openMyText(t, { onCount, ownHearts = null, readOnly = false } = {}) {
  const me = state.me;
  const live = sharing(t);
  return openDrawingModal({
    title: `${me.displayName} · ${whenLabel(t.createdAt)}`,
    text: t.body,
    editedNote: t.editedAt ? '已編輯' : '',
    drawingId: t.cloud === 'synced' ? t.id : null,
    me,
    isOwner: true,
    readOnly: readOnly || !live,
    actions: commentActions(true),
    onCount,
    ownHearts,
  });
}

// ════════════════════════════════════════════════════════════════
//  留言
// ════════════════════════════════════════════════════════════════

/**
 * 讀取這些畫上的留言（陣列，依時間排序）。
 * mine = 這些是我自己的畫：成功就更新本機快取，失敗就改用快取（離線也看得到）。
 * 失敗又沒有快取時，回傳的陣列會帶 failed = true。
 */
async function loadComments(ids, { mine = false } = {}) {
  const me = state.me;
  if (!ids.length) return [];
  try {
    const list = await state.backend.fetchComments(ids);
    if (mine) archive.replaceComments(me.id, ids, list).catch((e) => console.warn(e));
    return list;
  } catch (e) {
    console.warn('comments unavailable', e);
    const cached = mine ? await archive.commentsOfDrawings(ids).catch(() => []) : [];
    return Object.assign(cached, { failed: !cached.length });
  }
}

const countBy = (list) => {
  const m = new Map();
  for (const c of list) m.set(c.drawingId, (m.get(c.drawingId) || 0) + 1);
  return m;
};

/** mine = 在自己的畫上（會同步本機快取） */
function commentActions(mine) {
  const me = state.me;
  return {
    load: (id) => loadComments([id], { mine }),
    async add(id, body, replyTo = null) {
      const c = await state.backend.addComment(id, body, replyTo);
      claimFrames(); // 第一則留言 → 綠外框；連續 7 天留言 → 草草外框
      if (mine) archive.putComment(me.id, c).catch((e) => console.warn(e));
      return c;
    },
    async remove(c) {
      await state.backend.deleteComment(c.id);
      if (mine) archive.deleteComment(c.id).catch((e) => console.warn(e));
    },
  };
}

const cmtBadge = (id, n = 0, always = false) => `<span class="cmt-badge" data-cmt="${esc(id)}" ${n || always ? '' : 'hidden'}>${icon('chat', 14)}<span>${n || ''}</span></span>`;

function setCmtBadge(root, id, n, always = false) {
  const el = root.querySelector(`[data-cmt="${CSS.escape(id)}"]`);
  if (!el) return;
  el.hidden = !n && !always;
  el.lastElementChild.textContent = n || '';
}

/** 同步：重試未上傳的（24 小時內）、把別台裝置上傳且還在分享中的畫抓回本機（依它自己的日期歸檔） */
async function syncToday() {
  const me = state.me;
  const day = dayKey();
  let changed = false;
  const localAll = await recentMineAll();
  const local = localAll.filter(archive.isImagePost);
  for (const d of local.filter((x) => x.cloud === 'pending' && endOf(x) > Date.now())) {
    try { await pushDrawing(d); changed = true; } catch { /* 下次再試 */ }
  }
  const remote = await state.backend.fetchMyLive();
  const have = new Set(local.map((d) => d.id));
  for (const r of remote.drawings) {
    if (have.has(r.id)) continue;
    try {
      const blob = await state.backend.fetchDrawingBlob(r.id);
      await archive.putDrawing({
        id: r.id, userId: me.id, day: r.day || dayKey(new Date(r.createdAt)), blob, thumb: await makeThumb(blob), width: r.width, height: r.height,
        createdAt: Date.parse(r.createdAt) || Date.now(), source: 'cloud', cloud: 'synced',
        sharedUntil: Date.parse(r.expiresAt) || undefined,
      });
      changed = true;
    } catch (e) { console.warn(e); }
  }
  // 文字貼文：別台裝置發的抓回來；在別台修改過內容的也更新
  for (const r of remote.texts || []) {
    const ex = localAll.find((x) => x.id === r.id);
    if (ex && ex.body === r.body) continue;
    await archive.putDrawing({
      ...(ex || {}), id: r.id, userId: me.id, day: r.day || dayKey(new Date(r.createdAt)), kind: 'text', body: r.body,
      createdAt: Date.parse(r.createdAt) || Date.now(), cloud: 'synced', sharedUntil: Date.parse(r.expiresAt) || undefined,
      editedAt: r.editedAt ? Date.parse(r.editedAt) : ex?.editedAt,
    });
    changed = true;
  }
  let note = null;
  for (const n of remote.notes) {
    if (await archive.getNote(me.id, n.day)) continue;
    await archive.putNote(me.id, n.day, n.note);
    if (n.day === day) note = n.note;
    changed = true;
  }
  return { changed, note };
}

async function mountToday(el, c, onData = () => {}) {
  const me = state.me;
  const day = state.today;
  const p = dayParts(day);
  let processing = 0;

  el.innerHTML = `
    <section class="day-head">
      <div class="day-head-text">
        <p class="eyebrow">${p.year} 年 ${p.month} 月 ${p.date} 日 · ${p.weekday}</p>
        <h2 id="today-title">今天畫了什麼？</h2>
      </div>
      <p class="chip" id="cloud-chip">${icon('clock', 16)}<span></span></p>
    </section>

    <p class="streak-nudge" id="streak-nudge" hidden></p>

    <section class="section drop-zone" id="drop-zone">
      <div class="section-head">
        <h3>今天的畫</h3>
        <span class="muted small" id="today-count"></span>
      </div>
      <div class="grid" id="today-grid"></div>
      <div class="drop-hint">${icon('upload', 28)}<span>放開就加入今天</span></div>
    </section>

    <section class="section" id="text-section" aria-label="文字貼文">
      <div class="section-head">
        <h3>文字貼文</h3>
        <button type="button" class="btn btn-small btn-primary" data-compose>${icon('pen', 16)}<span>發布文字</span></button>
      </div>
      <ul class="text-list" id="text-list"></ul>
      <div id="legacy-note"></div>
    </section>`;

  const grid = $('#today-grid', el);
  const textList = $('#text-list', el);
  $('#cloud-chip span', el).innerHTML = '<span>每則貼文分享 24 小時</span>';
  c.every(() => { if (tickShare(el) > 0) expireMine(); }, 30_000);

  let drawings = [];
  let texts = [];
  let counts = new Map();
  let lastSig = null;

  /** 連勝還活著、但今天還沒畫：輕輕提醒一下 */
  function paintNudge() {
    const n = $('#streak-nudge', el);
    const r = myStreak();
    if (!n || !c.alive) return;
    const show = !!r && r.streak > 0 && r.lastDay !== day && !drawings.length;
    n.hidden = !show;
    if (show) n.innerHTML = `${gemSvg(gemTier(r.streak), 22)}<span>今天還沒畫，畫一張就能維持 ${r.streak} 天連勝！</span>`;
  }
  refreshMyStreak({ quiet: true }).then(paintNudge);

  /** 好友留在我今天的貼文（圖片與文字）上的留言數 */
  async function refreshCounts() {
    const ids = [...drawings, ...texts].filter((d) => sharing(d) && d.cloud === 'synced').map((d) => d.id);
    if (!ids.length || !c.alive) return;
    const list = await loadComments(ids, { mine: true });
    if (!c.alive) return;
    counts = countBy(list);
    for (const id of ids) setCmtBadge(el, id, counts.get(id) || 0);
  }

  async function paintGrid() {
    drawings = await archive.drawingsOfDay(me.id, day);
    if (!c.alive) return;
    const sig = drawings.map((d) => d.id).join();
    if (lastSig !== null && sig !== lastSig) onData();
    lastSig = sig;
    const shared = drawings.filter((d) => sharing(d) && d.cloud === 'synced').length;
    paintNudge();
    $('#today-title', el).textContent = drawings.length ? `今天畫了 ${drawings.length} 張` : '今天畫了什麼？';
    $('#today-count', el).textContent = drawings.length ? `分享中 ${shared} 張 · 同時最多 ${CLOUD_MAX} 張` : '';
    grid.innerHTML = drawings.map((d) => {
      return `<figure class="tile">
        <button class="tile-img" data-view="${d.id}" aria-label="查看 ${formatTime(d.createdAt)} 的畫">
          <img src="${c.url(d.thumb || d.blob)}" alt="">
        </button>
        ${sharing(d) && d.cloud === 'synced' ? cmtBadge(d.id, counts.get(d.id) || 0) : ''}
        ${shareBadge(d, { retry: true })}
        <button class="tile-save" data-save="${d.id}" aria-label="存到相簿">${icon('image', 17)}</button>
        <button class="tile-del" data-del="${d.id}" aria-label="刪除這張畫">${icon('trash', 17)}</button>
      </figure>`;
    }).join('')
      + Array.from({ length: processing }, () => `<div class="tile tile-loading">${spinner}<span>處理中</span></div>`).join('')
      + `${photo.canTake ? `<button class="tile add-tile" data-camera>${icon('camera', 26)}<span>拍照</span></button>` : ''}
         <button class="tile add-tile" data-upload>${icon('upload', 26)}<span>上傳圖片</span></button>
         <button class="tile add-tile" data-sketch>${icon('pen', 26)}<span>隨手畫</span></button>`;
  }

  /** 文字貼文區：今天發的、以及還在分享中的（可能是昨晚發的），新的在上面 */
  async function paintTexts() {
    const all = await archive.textsInRange(me.id, addDays(day, -3), '9999-99-99');
    if (!c.alive) return;
    texts = all.filter((t) => t.day === day || sharing(t)).sort((a, b) => b.createdAt - a.createdAt);
    textList.innerHTML = texts.length
      ? texts.map((t) => `<li class="text-item" data-text-item="${esc(t.id)}">
          <div class="text-item-head">
            <span class="muted small">${esc(whenLabel(t.createdAt))}${t.editedAt ? ' · 已編輯' : ''}</span>
            ${shareBadge(t)}
          </div>
          <button type="button" class="text-item-body" data-text-view="${esc(t.id)}" aria-label="查看全文與留言">${esc(t.body)}</button>
          <div class="text-item-foot">
            ${sharing(t) && t.cloud === 'synced' ? cmtBadge(t.id, counts.get(t.id) || 0) : ''}
            <span class="text-own-actions">
              <button type="button" class="cheer-act" data-text-edit="${esc(t.id)}">${icon('edit', 14)}<span>修改</span></button>
              <button type="button" class="cheer-act danger" data-text-del="${esc(t.id)}">${icon('trash', 14)}<span>刪除</span></button>
            </span>
          </div>
        </li>`).join('')
      : `<li class="text-empty muted small">還沒有文字貼文，寫下今天的心情或靈感，好友 24 小時內看得到。</li>`;
    for (const t of texts) if (sharing(t) && t.cloud === 'synced') setCmtBadge(el, t.id, counts.get(t.id) || 0);
    // 以前的「今日記錄」（舊版寫在這裡的文字）：只讀，不會再新增
    const old = await archive.getNote(me.id, day);
    if (!c.alive) return;
    $('#legacy-note', el).innerHTML = old.trim() ? `<div class="sheet-note"><p class="eyebrow">今日記錄（舊版）</p><p>${esc(old)}</p></div>` : '';
  }

  const addAndShare = (blobs, source) => addAndShareToday(blobs, source, {
    onPending: (n) => { processing += n; },
    onChange: () => (c.alive ? paintGrid() : null),
    alive: () => c.alive,
  });

  const photo = mountPhotoInputs($('#drop-zone', el), addAndShare);

  grid.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-camera')) photo.take();
    else if (t.hasAttribute('data-upload')) photo.pick();
    else if (t.hasAttribute('data-sketch')) {
      const blob = await openSketchPad();
      if (blob) addAndShare([blob], 'sketch');
    } else if (t.dataset.save) {
      // 不能先 await：分享表要在點擊的當下開
      const i = drawings.findIndex((x) => x.id === t.dataset.save);
      if (i >= 0) saveDrawingsToAlbum([{ blob: drawings[i].blob, day: drawings[i].day, n: i + 1 }]);
    } else if (t.dataset.view) {
      const d = drawings.find((x) => x.id === t.dataset.view);
      if (!d) return;
      const di = drawings.indexOf(d);
      openDrawingModal({
        title: `今天 ${formatTime(d.createdAt)}`,
        src: c.url(d.blob),
        alt: '我今天的畫',
        drawingId: sharing(d) && d.cloud === 'synced' ? d.id : null,
        me,
        isOwner: true,
        actions: commentActions(true),
        onCount: (n) => { counts.set(d.id, n); setCmtBadge(grid, d.id, n); },
        onSave: () => saveDrawingsToAlbum([{ blob: d.blob, day: d.day, n: di + 1 }]),
        onDownload: () => downloadBlob(d.blob, `art-day-${d.day}-${formatTime(d.createdAt).replace(':', '')}.jpg`),
      });
    } else if (t.dataset.retry) {
      const d = drawings.find((x) => x.id === t.dataset.retry);
      if (!d) return;
      setBusy(t, true);
      try { await pushDrawing(d); toast('已同步到雲端'); } catch (err) { toast(err.message || '同步失敗', 'error'); }
      paintGrid();
    } else if (t.dataset.del) {
      const d = drawings.find((x) => x.id === t.dataset.del);
      if (!d || !(await confirmDialog('刪除這張畫？會同時從這台裝置與雲端移除。', { ok: '刪除', danger: true }))) return;
      try { await removeDrawing(d); toast('已刪除'); } catch (err) { toast(err.message || '刪除失敗', 'error'); }
      paintGrid();
    }
  });

  // 文字貼文：發布、查看、修改、刪除
  const textsChanged = async () => { await paintTexts(); onData(); };
  $('[data-compose]', el).addEventListener('click', () => composeText(textsChanged));
  textList.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const rec = texts.find((x) => x.id === (b.dataset.textView || b.dataset.textEdit || b.dataset.textDel));
    if (!rec) return;
    if (b.dataset.textView) {
      openMyText(rec, { onCount: (n) => { counts.set(rec.id, n); setCmtBadge(el, rec.id, n); } });
    } else if (b.dataset.textEdit) {
      editText(rec, paintTexts);
    } else if (b.dataset.textDel) {
      if (await deleteText(rec)) await textsChanged();
    }
  });

  // 拖放上傳
  const zone = $('#drop-zone', el);
  let dragDepth = 0;
  zone.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; zone.classList.add('dragging'); } });
  zone.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) zone.classList.remove('dragging'); });
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    zone.classList.remove('dragging');
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) addAndShare(files, 'upload');
  });

  await Promise.all([paintGrid(), paintTexts()]);
  refreshCounts();
  c.every(refreshCounts, 30_000);

  // 背景同步
  syncToday().then(({ changed }) => {
    if (!c.alive) return;
    if (changed) Promise.all([paintGrid(), paintTexts()]).then(refreshCounts);
  }).catch((e) => console.warn('sync failed', e));
}

// ════════════════════════════════════════════════════════════════
//  好友
// ════════════════════════════════════════════════════════════════

async function viewFriends(el, c, sub) {
  const tab = sub === 'list' ? 'list' : 'feed';
  el.innerHTML = `
    <p class="muted view-sub">只看得到好友 24 小時內的畫，時間到就消失。</p>
    <div class="segmented seg-wide" role="tablist">
      <a href="#/friends" role="tab" class="${tab === 'feed' ? 'on' : ''}" aria-selected="${tab === 'feed'}">今日動態</a>
      <a href="#/friends/list" role="tab" class="${tab === 'list' ? 'on' : ''}" aria-selected="${tab === 'list'}">好友名單<span class="nav-badge inline" data-badge hidden></span></a>
    </div>
    ${tab === 'feed' ? `${noticeHtml()}${marqueeHtml()}${wishPillHtml()}<div id="mine-slot"></div><div id="reco-join-slot"></div>` : ''}
    <div id="friends-body"><div class="loading">${spinner}<span>載入中…</span></div></div>`;
  applyBadge();
  const body = $('#friends-body', el);
  if (tab === 'feed') {
    const mine = mountMine($('#mine-slot', el), c);
    mine.photo = mountAddButton(el, c, mine);
    mountPokeButton(el, c);
    $('[data-wish-open]', el)?.addEventListener('click', openWishPool);
    const marquee = mountMarquee(el, { getCheers: () => state.backend.listCheers(), openBoard: () => openCheerBoard({ onChange: () => marquee.refresh() }) });
    $('[data-cheer-open]', el)?.addEventListener('click', () => openCheerBoard({ onChange: () => marquee.refresh() }));
    c.onDispose(() => marquee.destroy());
    marquee.refresh();
    $('[data-changelog-open]', el)?.addEventListener('click', openChangelog);
    mine.repaint();
    // 沒有重新整理按鈕：每次進來都會載入；回到這個分頁（或切回 App）時，超過 1 分鐘就再更新一次
    let loadedAt = Date.now();
    let refreshing = false;
    const onVisible = () => {
      if (document.hidden || refreshing || !c.alive || Date.now() - loadedAt < 60_000) return;
      refreshing = true;
      mine.repaint();
      marquee.refresh();
      paintFeed(body, c)
        .then(() => { loadedAt = Date.now(); })
        .catch((e) => console.warn('feed refresh failed', e))
        .finally(() => { refreshing = false; });
    };
    document.addEventListener('visibilitychange', onVisible);
    c.onDispose(() => document.removeEventListener('visibilitychange', onVisible));
    // 在別台裝置畫的、或還沒上傳的，也順手同步進來（有新增在進行時先不做，避免重複處理）
    if (!addsInFlight) {
      syncToday().then(({ changed, note }) => { if (c.alive && (changed || note)) mine.repaint(); })
        .catch((e) => console.warn('sync failed', e));
    }
    await paintFeed(body, c);
    loadedAt = Date.now();
    if (c.alive) mountRecoJoinCard($('#reco-join-slot', el)); // 等確定「推薦」可用再問
  } else {
    await paintFriendList(body, c);
  }
}

/**
 * 已經有帳號、但還沒決定要不要加入「推薦」的人（預設不公開）：首頁最上面問一次。
 * 按任何一顆都不會再出現（記在這台裝置）；之後隨時可以在「我的」改。
 */
function mountRecoJoinCard(slot) {
  const me = state.me;
  if (!slot || me?.sharePublic !== false || state.recoOff || recoCardSeen()) return;
  slot.innerHTML = `<section class="opt-card" aria-label="加入推薦">
    <span class="opt-card-ico">${icon('sparkle', 22)}</span>
    <div class="opt-card-text">
      <b>想讓更多人看到你的畫嗎？</b>
      <p class="muted small">加入「推薦」後，不是好友的人也能在首頁看到你 <b>24 小時內</b>的畫與文字（只能看、不能留言），時間到就消失。可以隨時在「我的」關閉。</p>
    </div>
    <div class="opt-card-actions">
      <button type="button" class="btn btn-small btn-primary" data-reco-join>加入推薦</button>
      <button type="button" class="btn btn-small btn-ghost" data-reco-later>先不要</button>
    </div>
  </section>`;
  slot.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-reco-later')) {
      markRecoCardSeen();
      slot.innerHTML = '';
    } else if (b.hasAttribute('data-reco-join')) {
      setBusy(b, true);
      try {
        state.me = await state.backend.updateProfile({ sharePublic: true });
        markRecoCardSeen();
        slot.innerHTML = '';
        toast('已加入推薦：非好友也能看到你 24 小時內的畫');
      } catch (err) {
        console.warn(err);
        setBusy(b, false);
        toast(err.message || '設定失敗', 'error');
      }
    }
  });
}

/** 首頁右下角的液態玻璃「＋」：新增貼文——圖片貼文（拍照、上傳圖片、隨手畫，做法和日曆頁完全一樣）或文字貼文（發布文字）。回傳 photo 控制（給「我的」卡片的捷徑用） */
function mountAddButton(el, c, mine) {
  el.classList.add('has-fab');
  el.insertAdjacentHTML('beforeend', `
    <button class="fab" type="button" data-fab aria-label="新增貼文" aria-haspopup="dialog">${icon('plus', 28)}</button>`);
  const fab = $('[data-fab]', el);
  const add = (blobs, source) => addAndShareToday(blobs, source, {
    link: true,
    onPending: (n) => mine.pending(n),
    onChange: () => (c.alive ? mine.repaint() : null),
  });
  const photo = mountPhotoInputs(el, add);
  mine.sketch = async () => {
    const blob = await openSketchPad();
    if (blob) add([blob], 'sketch');
  };

  fab.addEventListener('click', () => {
    const m = openModal({
      title: '新增貼文',
      className: 'modal-small',
      content: `<div class="add-choices">
        <p class="add-group">圖片貼文</p>
        ${photo.canTake ? `<button type="button" class="add-choice" data-choose="camera">
          <span class="add-choice-ico">${icon('camera', 24)}</span>
          <span><b>拍照</b><span class="muted small">用相機拍下手邊的畫</span></span>
        </button>` : ''}
        <button type="button" class="add-choice" data-choose="upload">
          <span class="add-choice-ico">${icon('upload', 24)}</span>
          <span><b>上傳圖片</b><span class="muted small">從相簿或檔案選一張或多張</span></span>
        </button>
        <button type="button" class="add-choice" data-choose="sketch">
          <span class="add-choice-ico">${icon('pen', 24)}</span>
          <span><b>隨手畫</b><span class="muted small">直接在畫板上畫一張</span></span>
        </button>
        <p class="add-group">文字貼文</p>
        <button type="button" class="add-choice" data-choose="text">
          <span class="add-choice-ico">${icon('note', 24)}</span>
          <span><b>發布文字</b><span class="muted small">寫下心情或靈感，最多 500 字</span></span>
        </button>
      </div>`,
    });
    m.body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-choose]');
      if (!b) return;
      // 開啟相機／選檔視窗必須在點擊的當下同步呼叫，瀏覽器才允許
      if (b.dataset.choose === 'camera') photo.take();
      else if (b.dataset.choose === 'upload') photo.pick();
      m.close(true);
      if (b.dataset.choose === 'sketch') mine.sketch();
      else if (b.dataset.choose === 'text') composeText(() => (c.alive ? mine.repaint() : null));
    });
  });
  return photo;
}

// ════════════════════════════════════════════════════════════════
//  首頁：注意事項、許願池、戳好友
// ════════════════════════════════════════════════════════════════

/** 黑底白字的「注意事項」 */
function noticeHtml() {
  return `<section class="notice" aria-label="注意事項">
    <h2 class="notice-title">注意事項</h2>
    <p class="notice-body">這是點點實驗室目前在開發的 App，歡迎邀請你的好朋友一起來測試。如果出了問題，點點會再想辦法修正，有任何問題可以直接詢問點點實驗室的 IG 帳號 <a class="notice-link" href="https://www.instagram.com/dot._.dot_lab/" target="_blank" rel="noopener noreferrer" aria-label="開啟點點實驗室的 Instagram">@dot._.dot_lab</a>。</p>
  </section>`;
}

function wishPillHtml() {
  return `<div class="wish-row">
    <button type="button" class="wish-pill" data-wish-open aria-haspopup="dialog">${icon('star', 18)}<span>許願池</span></button>
    <button type="button" class="wish-pill" data-changelog-open aria-haspopup="dialog">${icon('megaphone', 18)}<span>更新公告</span></button>
  </div>`;
}

const WISH_MAX = 500;
const WISH_NOTE = '這裡是歡迎大家許願新功能的地方，點點會嘗試把它完成';

const wishItemHtml = (w) => `<li class="wish-item">
  <p class="wish-text">${esc(w.body)}</p>
  <span class="muted small">${esc(`${new Date(w.createdAt).getMonth() + 1}/${new Date(w.createdAt).getDate()} ${formatTime(w.createdAt)}`)}</span>
</li>`;

/** 許願池：寫下想要的新功能；下面列出自己許過的願望（看不到別人的） */
function openWishPool() {
  const m = openModal({
    title: '許願池',
    className: 'modal-wish',
    content: `
      <p class="wish-note">${esc(WISH_NOTE)}</p>
      <form class="wish-form" autocomplete="off">
        <textarea name="body" rows="4" maxlength="${WISH_MAX}" placeholder="例如：我想要可以…" aria-label="願望內容"></textarea>
        <div class="wish-foot">
          <span class="muted small" data-wish-count>0/${WISH_MAX}</span>
          <button class="btn btn-primary" type="submit" disabled>${icon('star', 18)}<span>許願</span></button>
        </div>
      </form>
      <section class="wish-history" aria-label="我的願望">
        <h4>我的願望</h4>
        <ul class="wish-list" aria-live="polite"><li class="loading">${spinner}<span>載入中…</span></li></ul>
      </section>`,
  });
  const form = $('.wish-form', m.body);
  const ta = form.elements.body;
  const btn = $('button[type="submit"]', form);
  const countEl = $('[data-wish-count]', m.body);
  const list = $('.wish-list', m.body);
  let wishes = [];
  let supported = true;

  const refresh = () => {
    const n = [...ta.value.trim()].length;
    btn.disabled = !n || !supported;
    countEl.textContent = `${ta.value.length}/${WISH_MAX}`;
  };
  const paint = () => {
    list.innerHTML = wishes.length ? wishes.map(wishItemHtml).join('') : '<li class="wish-empty muted small">還沒有願望，說說你想要什麼功能吧</li>';
  };
  const unsupported = (msg) => {
    supported = false;
    ta.disabled = true;
    list.innerHTML = `<li class="wish-empty muted small">${esc(msg)}</li>`;
    refresh();
  };
  ta.addEventListener('input', refresh);

  state.backend.listWishes().then((w) => { wishes = w; paint(); }).catch((e) => {
    console.warn(e);
    if (e?.code === 'FEATURE_UNSUPPORTED') unsupported(e.message);
    else list.innerHTML = '<li class="wish-empty muted small">願望暫時載入不到，晚點再試試</li>';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (!body || !supported) return;
    setBusy(btn, true);
    try {
      const w = await state.backend.addWish(body);
      wishes = [w, ...wishes];
      ta.value = '';
      paint();
      toast('願望收到了，謝謝你！');
    } catch (err) {
      console.warn(err);
      if (err?.code === 'FEATURE_UNSUPPORTED') unsupported(err.message);
      else toast(err.message || '許願失敗', 'error');
    }
    setBusy(btn, false);
    refresh();
  });
  refresh();
  return m;
}

const CHEER_MAX = 200;
const CHEER_NOTE = '打氣區是讓大家互相打氣的留言板，在這裡說些打氣的話吧！每則留言會保留 3 天。';

/** 「剩 N 天」：以到期那天跟今天差幾個日曆日算；同一天就是「今天到期」 */
function cheerLeft(expiresAt) {
  const startOf = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const n = Math.round((startOf(expiresAt) - startOf(Date.now())) / 864e5);
  return n <= 0 ? '今天到期' : `剩 ${n} 天`;
}

const cheerItemHtml = (c, mine) => `<li class="cheer-item" data-cheer="${esc(c.id)}">
  ${avatar(c.author, 36)}
  <div class="cheer-main">
    <div class="cheer-meta">
      <b>${esc(c.author.displayName)}</b>
      ${c.author.username ? `<span class="muted small">@${esc(c.author.username)}</span>` : ''}
    </div>
    <div class="cheer-sub muted small">
      <span>${esc(formatAgo(c.createdAt))}</span>${c.updatedAt ? '<span class="cheer-edited">已編輯</span>' : ''}<span>${esc(cheerLeft(c.expiresAt))}</span>
    </div>
    <p class="cheer-text">${esc(c.body)}</p>
    ${mine ? `<div class="cheer-actions">
      <button type="button" class="cheer-act" data-cheer-edit="${esc(c.id)}">${icon('edit', 14)}<span>編輯</span></button>
      <button type="button" class="cheer-act danger" data-cheer-del="${esc(c.id)}">${icon('trash', 14)}<span>刪除</span></button>
    </div>` : ''}
  </div>
</li>`;

/** 打氣區：所有人的打氣留言板，每則保留 3 天；自己的可以編輯、刪除 */
function openCheerBoard({ onChange } = {}) {
  const m = openModal({
    title: '打氣區',
    className: 'modal-wish modal-cheer',
    content: `
      <p class="wish-note">${esc(CHEER_NOTE)}</p>
      <form class="wish-form" autocomplete="off">
        <textarea name="body" rows="3" maxlength="${CHEER_MAX}" placeholder="寫一句給大家的打氣…" aria-label="打氣的話"></textarea>
        <div class="wish-foot">
          <span class="muted small" data-cheer-count>0/${CHEER_MAX}</span>
          <button class="btn btn-primary" type="submit" disabled>${icon('heart', 18)}<span>送出</span></button>
        </div>
      </form>
      <section class="wish-history" aria-label="大家的打氣">
        <ul class="wish-list cheer-list" aria-live="polite"><li class="loading">${spinner}<span>載入中…</span></li></ul>
      </section>`,
  });
  const form = $('.wish-form', m.body);
  const ta = form.elements.body;
  const btn = $('button[type="submit"]', form);
  const countEl = $('[data-cheer-count]', m.body);
  const list = $('.cheer-list', m.body);
  const myId = state.me?.id;
  let cheers = [];
  let supported = true;
  let editingId = null;

  const refresh = () => {
    btn.disabled = ![...ta.value.trim()].length || !supported;
    countEl.textContent = `${ta.value.length}/${CHEER_MAX}`;
  };
  const note = (msg) => `<li class="wish-empty muted small">${esc(msg)}</li>`;
  const editHtml = (c) => `<li class="cheer-item editing" data-cheer="${esc(c.id)}">
    ${avatar(c.author, 36)}
    <form class="cheer-edit-form" autocomplete="off">
      <textarea name="body" rows="3" maxlength="${CHEER_MAX}" aria-label="編輯打氣的話">${esc(c.body)}</textarea>
      <div class="wish-foot">
        <span class="muted small" data-edit-count>${c.body.length}/${CHEER_MAX}</span>
        <span class="cheer-edit-btns">
          <button type="button" class="btn btn-ghost btn-small" data-edit-cancel>取消</button>
          <button type="submit" class="btn btn-primary btn-small">儲存</button>
        </span>
      </div>
    </form>
  </li>`;
  const paint = () => {
    list.innerHTML = cheers.length
      ? cheers.map((c) => (c.id === editingId ? editHtml(c) : cheerItemHtml(c, c.author.id === myId))).join('')
      : note('還沒有人打氣，當第一個吧！');
    if (editingId) {
      const t = $('.cheer-edit-form textarea', list);
      t?.focus();
      t?.setSelectionRange(t.value.length, t.value.length);
    }
  };
  const unsupported = () => {
    supported = false;
    ta.disabled = true;
    list.innerHTML = note('打氣區還沒開放，請管理員更新資料庫');
    refresh();
  };
  const fail = (err, fallback) => {
    console.warn(err);
    if (err?.code === 'FEATURE_UNSUPPORTED') unsupported();
    else toast(err?.message || fallback, 'error');
  };
  ta.addEventListener('input', refresh);

  // 每次打開都重新抓最新的
  state.backend.listCheers().then((l) => { cheers = l; paint(); }).catch((e) => {
    console.warn(e);
    if (e?.code === 'FEATURE_UNSUPPORTED') unsupported();
    else list.innerHTML = note('打氣暫時載入不到，晚點再試試');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (!body || !supported) return;
    setBusy(btn, true);
    try {
      const c = await state.backend.addCheer(body);
      cheers = [c, ...cheers];
      ta.value = '';
      paint();
      onChange?.();
      toast('打氣送出去了！');
    } catch (err) { fail(err, '送出失敗'); }
    setBusy(btn, false);
    refresh();
  });

  list.addEventListener('input', (e) => {
    if (e.target.matches('.cheer-edit-form textarea')) $('[data-edit-count]', list).textContent = `${e.target.value.length}/${CHEER_MAX}`;
  });
  list.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-cheer-edit]');
    if (editBtn) { editingId = editBtn.dataset.cheerEdit; paint(); return; }
    if (e.target.closest('[data-edit-cancel]')) { editingId = null; paint(); return; }
    const delBtn = e.target.closest('[data-cheer-del]');
    if (!delBtn) return;
    const id = delBtn.dataset.cheerDel;
    if (!(await confirmDialog('要刪除這則打氣嗎？刪除後就看不到了。', { title: '刪除打氣', ok: '刪除', danger: true }))) return;
    try {
      await state.backend.deleteCheer(id);
      cheers = cheers.filter((c) => c.id !== id);
      if (editingId === id) editingId = null;
      paint();
      onChange?.();
      toast('已刪除');
    } catch (err) { fail(err, '刪除失敗'); }
  });
  list.addEventListener('submit', async (e) => {
    const f = e.target.closest('.cheer-edit-form');
    if (!f) return;
    e.preventDefault();
    const body = f.elements.body.value.trim();
    if (!body) { toast('內容不能是空的', 'error'); return; }
    const saveBtn = $('button[type="submit"]', f);
    setBusy(saveBtn, true);
    try {
      const c = await state.backend.updateCheer(editingId, body);
      cheers = cheers.map((x) => (x.id === c.id ? c : x));
      editingId = null;
      paint();
      onChange?.();
      toast('已更新');
    } catch (err) {
      fail(err, '儲存失敗');
      if (supported) setBusy(saveBtn, false);
    }
  });
  refresh();
  return m;
}

/** 首頁「＋」上方的小按鈕：戳好友，督促他畫圖 */
function mountPokeButton(el, c) {
  el.insertAdjacentHTML('beforeend', `
    <button class="fab fab-sm" type="button" data-fab-poke aria-label="戳好友" aria-haspopup="dialog">${icon('poke', 24)}</button>`);
  const btn = $('[data-fab-poke]', el);
  btn.hidden = state.notifOk === false; // 資料庫還沒更新就先不顯示
  refreshBadge().then(() => { if (c.alive && state.notifOk === false) btn.hidden = true; });
  btn.addEventListener('click', () => openPokeSheet(btn));
}

/** 「今天 14:20」「昨天 23:30」「3 月 5 日 星期四 09:10」 */
function whenLabel(ts) {
  const k = dayKey(new Date(ts));
  const t = formatTime(ts);
  if (k === dayKey()) return `今天 ${t}`;
  if (k === addDays(dayKey(), -1)) return `昨天 ${t}`;
  return `${formatDayShort(k)} ${t}`;
}
/** 貼文標題旁的時間：今天只顯示時間，其他日子加上「昨天」等 */
const metaTime = (ts) => (dayKey(new Date(ts)) === dayKey() ? formatTime(ts) : whenLabel(ts));

const POKE_COOLDOWN = 12 * 36e5;
const pokedRecently = (id) => Date.now() - (state.poked.get(id) || 0) < POKE_COOLDOWN;

const pokeRowHtml = (p, done) => `<li class="person poke-row" data-poke-row="${esc(p.profile.id)}">
  ${avatar(p.profile, 42)}
  <div class="person-name">
    <b><span class="nm">${esc(p.profile.displayName)}</span>${gemSlot(p.profile.id)}</b>
    <span class="muted small">@${esc(p.profile.username)}</span>
  </div>
  ${p.posted ? '<span class="tag tag-small">有新畫</span>' : ''}
  <button type="button" class="btn btn-small poke-btn" data-poke="${esc(p.profile.id)}" ${done ? 'disabled' : ''}>${done ? '已戳' : '戳一下'}</button>
</li>`;

/** 戳好友：列出好友，按「戳一下」送出通知（同一位 12 小時內一次） */
async function openPokeSheet(fab) {
  const m = openModal({
    title: '戳好友',
    className: 'modal-small',
    content: `<p class="muted small sheet-sub">戳你的好友，督促他畫圖</p>
      <ul class="people poke-list"><li class="loading">${spinner}<span>載入中…</span></li></ul>`,
  });
  const ul = $('.poke-list', m.body);
  let friends = [];
  try {
    const posts = await state.backend.fetchFriendsToday();
    friends = posts.map((p) => ({ profile: p.profile, posted: !!p.drawings.length }))
      .sort((a, b) => Number(a.posted) - Number(b.posted) || a.profile.displayName.localeCompare(b.profile.displayName, 'zh-Hant'));
  } catch (e) {
    console.warn(e);
    ul.innerHTML = `<li class="wish-empty muted small">${esc(e.message || '好友名單暫時載入不到')}</li>`;
    return;
  }
  ul.innerHTML = friends.length
    ? friends.map((p) => pokeRowHtml(p, pokedRecently(p.profile.id))).join('')
    : `<li class="empty compact poke-empty"><h2>還沒有好友</h2><p class="muted small">加好友之後，就能戳他督促畫圖。</p>
        <a class="btn btn-small btn-primary" href="#/friends/list" data-close>${icon('userPlus', 16)}<span>加好友</span></a></li>`;

  ul.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-poke]');
    if (!b || b.disabled) return;
    const p = friends.find((x) => x.profile.id === b.dataset.poke);
    if (!p) return;
    const name = `@${p.profile.username}`;
    setBusy(b, true);
    let done = false;
    try {
      const r = await state.backend.pokeFriend(p.profile.id);
      if (r === 'ok') { state.poked.set(p.profile.id, Date.now()); done = true; toast(`已經戳了 ${name}！`); }
      else if (r === 'too_soon') { state.poked.set(p.profile.id, Date.now()); done = true; toast(`今天已經戳過 ${name} 了，晚點再戳吧`); }
      else toast('你們還不是好友，不能戳他', 'error');
    } catch (err) {
      console.warn(err);
      if (err?.code === 'FEATURE_UNSUPPORTED') {
        state.notifOk = false;
        if (fab) fab.hidden = true;
        m.close(true);
      }
      toast(err.message || '戳好友失敗', 'error');
    }
    setBusy(b, false);
    if (done) { b.disabled = true; b.textContent = '已戳'; }
  });
  return m;
}

// ════════════════════════════════════════════════════════════════
//  「我的」：個人資訊下面的通知（誰戳了你、有人回覆你的留言）
// ════════════════════════════════════════════════════════════════

const nameOf = (p) => `@${p.username || p.displayName}`;

const NOTIF_SHOW = 3;          // 先顯示最近幾則
const NOTIF_WEEK = 7 * 864e5;  // 展開後顯示多久以內的全部通知

/** 一則通知（戳、回覆）的 HTML：回覆可以點開對應的貼文，戳只是一行字 */
function notifRowHtml(n, openSet = new Set()) {
  if (n.kind === 'poke') {
    return `<li><div class="notif-item static ${n.readAt ? '' : 'unread'}">
      ${avatar(n.actor, 36)}
      <span class="notif-main">
        <span class="notif-text"><b>${esc(nameOf(n.actor))}</b> 戳了你，叫你快去畫圖</span>
        <span class="muted small">${esc(formatAgo(n.createdAt))}</span>
      </span>
    </div></li>`;
  }
  if (n.kind === 'remix') {
    // 有人二創了我的原創：點一下打開那件作品；縮圖用我自己的本機存檔（沒有就只顯示文字）
    return `<li class="notif-remix"><div class="notif-item reply ${n.readAt ? '' : 'unread'}">
      ${avatar(n.actor, 36)}
      <div class="notif-main">
        <button type="button" class="notif-open" data-notif-open="${esc(n.id)}" aria-label="查看 ${esc(nameOf(n.actor))} 的二創">
          <span class="notif-text"><b>${esc(nameOf(n.actor))}</b> 二創了你的作品</span>
          <span class="notif-foot"><span class="muted small">${esc(formatAgo(n.createdAt))}</span><span class="notif-go small">查看作品 ${icon('right', 13)}</span></span>
        </button>
      </div>
      <span class="notif-thumb" data-remix-thumb="${esc(n.remixId || '')}" hidden><img alt=""></span>
    </div></li>`;
  }
  // 回覆：顯示回覆的完整內容（最多 4 行，太長有「更多」）、被回覆的原留言，點內容會打開那則貼文
  const open = openSet.has(n.id);
  return `<li class="notif-reply${open ? ' open' : ''}" data-notif-li="${esc(n.id)}"><div class="notif-item reply ${n.readAt ? '' : 'unread'}">
    ${avatar(n.actor, 36)}
    <div class="notif-main">
      <button type="button" class="notif-open" data-notif-open="${esc(n.id)}" aria-label="查看 ${esc(nameOf(n.actor))} 回覆的貼文">
        <span class="notif-text"><b>${esc(nameOf(n.actor))}</b> 回覆了你的留言</span>
        ${n.parentBody ? `<span class="notif-quote">回覆你的留言：「${esc(n.parentBody)}」</span>` : ''}
        ${n.excerpt ? `<span class="notif-reply-body">${esc(n.excerpt)}</span>` : ''}
        <span class="notif-foot"><span class="muted small">${esc(formatAgo(n.createdAt))}</span><span class="notif-go small">查看貼文 ${icon('right', 13)}</span></span>
      </button>
      ${n.excerpt ? `<button type="button" class="notif-expand" data-notif-expand="${esc(n.id)}" aria-expanded="${open}" hidden>${open ? '收起' : '更多'}</button>` : ''}
    </div>
  </div></li>`;
}

/**
 * 「我的」的通知區：沒讀的戳先用「誰戳了你」卡片提醒，下面是通知清單（戳與回覆合在一起，新的在前）。
 * 清單先顯示最近 3 則；「展開」顯示 7 天內的全部，「收合」回到 3 則。
 */
function notificationsHtml(list, expanded = false, openSet = new Set()) {
  const now = Date.now();
  const recent = list.filter((n) => now - Date.parse(n.createdAt) < NOTIF_WEEK); // 7 天內
  const unreadPokes = recent.filter((n) => n.kind === 'poke' && !n.readAt);
  let html = '';

  if (unreadPokes.length) {
    const actors = [];
    for (const n of unreadPokes) if (!actors.some((a) => a.id === n.actor.id)) actors.push(n.actor);
    const names = actors.length > 3 ? `${actors.slice(0, 3).map(nameOf).map(esc).join('、')} 等 ${actors.length} 人` : actors.map(nameOf).map(esc).join('、');
    html += `<section class="notif-block poke-block" aria-label="誰戳了你">
      <h2 class="notif-title">${icon('poke', 22)}<span>誰戳了你</span><span class="count-pill">${unreadPokes.length}</span></h2>
      <div class="card poke-card unread">
        <div class="poke-hero">
          <div class="avatar-stack">${actors.slice(0, 4).map((a) => avatar(a, 40)).join('')}</div>
          <p class="poke-line"><b>${names}</b> 戳了你，叫你快去畫圖！</p>
        </div>
        <button type="button" class="btn btn-primary btn-block" data-go-draw>${icon('pen', 18)}<span>去畫畫</span></button>
      </div>
    </section>`;
  }

  if (recent.length) {
    const shown = expanded ? recent : recent.slice(0, NOTIF_SHOW);
    html += `<section class="notif-block" aria-label="通知">
      <h2 class="notif-title">${icon('bell', 22)}<span>通知</span>${expanded ? '<span class="muted small notif-range">最近 7 天</span>' : ''}</h2>
      <div class="card notif-card">
        <ul class="notif-list" data-notif-list>${shown.map((n) => notifRowHtml(n, openSet)).join('')}</ul>
        ${recent.length > NOTIF_SHOW ? (expanded
    ? '<button type="button" class="btn btn-small btn-ghost notif-more" data-notif-toggle="collapse">收合</button>'
    : `<button type="button" class="btn btn-small btn-ghost notif-more" data-notif-toggle="expand">展開（共 ${recent.length} 則）</button>`) : ''}
      </div>
    </section>`;
  }
  return html;
}

/** 打開通知對應的那則貼文（自己的從本機找，好友的要還看得到；圖片或文字貼文都可以）；看不到就提示 */
async function openNotificationDrawing(n) {
  const me = state.me;
  const gone = () => toast('這則貼文已經不在了，只有 24 小時內的貼文看得到');
  if (n.kind === 'remix') { // 二創通知：打開二創區裡那件原創作品
    if (n.remixId) location.hash = `#/remix/${encodeURIComponent(n.remixId)}`; else toast('這件作品已經不在了');
    return;
  }
  if (!n.drawingId) { gone(); return; }
  let rec = null;
  try { rec = await archive.getDrawing(n.drawingId); } catch { /* 找不到就當作不是自己的 */ }
  if (rec && rec.userId === me.id && archive.isTextPost(rec)) {
    openMyText(rec);
    return;
  }
  if (rec && rec.userId === me.id) {
    const url = URL.createObjectURL(rec.blob);
    const when = rec.day === state.today ? '今天' : formatDayShort(rec.day);
    openDrawingModal({
      title: `${me.displayName} · ${when} ${formatTime(rec.createdAt)}`,
      src: url,
      alt: '我的畫',
      drawingId: rec.id,
      me,
      isOwner: true,
      readOnly: !sharing(rec),
      actions: commentActions(true),
      onClose: () => setTimeout(() => URL.revokeObjectURL(url), 1000),
      onSave: () => saveDrawingsToAlbum([{ blob: rec.blob, day: rec.day, n: 1 }]),
      onDownload: () => downloadBlob(rec.blob, `art-day-${rec.day}-${formatTime(rec.createdAt).replace(':', '')}.jpg`),
    });
    return;
  }
  // 別人的貼文：先問是圖片還是文字（查不到就當作圖片，照舊流程）
  let meta = null;
  try { meta = await state.backend.fetchPostMeta(n.drawingId); } catch (e) { console.warn(e); }
  if (meta?.kind === 'text') {
    openDrawingModal({
      title: `${meta.author.displayName} · ${whenLabel(meta.createdAt)}`,
      text: meta.body,
      editedNote: meta.editedAt ? '已編輯' : '',
      drawingId: n.drawingId,
      me,
      isOwner: false,
      actions: commentActions(false),
      heartId: n.drawingId,
    });
    loadLiked([n.drawingId]);
    return;
  }
  let image;
  try { image = URL.createObjectURL(await state.backend.fetchDrawingBlob(n.drawingId)); } catch (e) { console.warn(e); gone(); return; }
  openDrawingModal({
    onClose: () => setTimeout(() => URL.revokeObjectURL(image), 1000),
    title: '好友的畫',
    src: image,
    alt: '好友的畫',
    drawingId: n.drawingId,
    me,
    isOwner: false,
    actions: commentActions(false),
  });
}

/** 把通知區畫進 slot，並標成已讀（打開「我的」就算讀過；這一次畫面上仍強調沒讀的） */
function mountNotifications(slot, c, list) {
  if (!slot || !list?.length) return;
  let expanded = false; // 預設收合：只顯示最近 3 則
  const openSet = new Set(); // 已經按「更多」展開的回覆
  // 內容超過 4 行才顯示「更多」；展開過的一律顯示「收起」
  const showMore = () => {
    for (const li of slot.querySelectorAll('.notif-reply')) {
      const body = li.querySelector('.notif-reply-body');
      const btn = li.querySelector('[data-notif-expand]');
      if (!body || !btn) continue;
      btn.hidden = !(li.classList.contains('open') || body.scrollHeight > body.clientHeight + 1);
    }
  };
  const paint = () => { slot.innerHTML = notificationsHtml(list, expanded, openSet); requestAnimationFrame(showMore); fillNotifThumbs(slot, c); };
  paint();
  window.addEventListener('resize', showMore);
  c.onDispose(() => window.removeEventListener('resize', showMore));
  slot.addEventListener('click', (e) => {
    const ex = e.target.closest('[data-notif-expand]');
    if (ex) {
      const id = ex.dataset.notifExpand;
      const li = ex.closest('.notif-reply');
      const on = !openSet.has(id);
      if (on) openSet.add(id); else openSet.delete(id);
      li.classList.toggle('open', on);
      ex.textContent = on ? '收起' : '更多';
      ex.setAttribute('aria-expanded', String(on));
      return;
    }
    if (e.target.closest('[data-go-draw]')) { location.hash = '#/calendar'; return; }
    const tg = e.target.closest('[data-notif-toggle]');
    if (tg) { expanded = tg.dataset.notifToggle === 'expand'; paint(); $('[data-notif-toggle]', slot)?.focus(); return; }
    const b = e.target.closest('[data-notif-open]');
    if (!b) return;
    const n = list.find((x) => x.id === b.dataset.notifOpen);
    if (n) openNotificationDrawing(n).catch((err) => { console.warn(err); toast('開啟失敗', 'error'); });
  });
  if (list.some((n) => !n.readAt)) {
    state.unread = 0;
    applyBadge();
    state.backend.markNotificationsRead().catch((e) => console.warn('mark read failed', e));
  }
}

/**
 * 首頁最上面「我自己」的貼文：還在分享中（24 小時內）與今天的本機圖片（原圖）、舊版的今日記錄、好友留言數，
 * 點圖片可看大圖與留言；文字貼文是各自獨立的卡片（可看全文與留言、修改、刪除）。
 * 還沒有任何貼文時顯示一張精簡的提示卡。repaint() 會重畫（新增貼文時由呼叫的人觸發）。
 */
function mountMine(slot, c) {
  const me = state.me;
  let seq = 0;
  let kctx = null;
  let drawings = [];
  let texts = [];
  let counts = new Map();
  let heartCounts = new Map();
  let processing = 0;
  const api = {
    photo: null,
    sketch: null,
    pending(n) { processing = Math.max(0, processing + n); },
    repaint,
  };

  const liveIds = () => [...drawings, ...texts].filter((d) => sharing(d) && d.cloud === 'synced').map((d) => d.id);

  async function refreshCounts() {
    const ids = liveIds();
    if (!ids.length || !c.alive) return;
    const list = await loadComments(ids, { mine: true });
    if (!c.alive || list.failed) return;
    counts = countBy(list);
    for (const id of ids) setCmtBadge(slot, id, counts.get(id) || 0);
  }

  // 每則貼文收到幾顆愛心（只有自己看得到）
  async function refreshHearts() {
    const ids = liveIds();
    if (!ids.length || !c.alive || !heartsOn()) return;
    try {
      heartCounts = await state.backend.myDrawingHearts(ids);
    } catch (e) {
      if (e?.code === 'FEATURE_UNSUPPORTED') state.heartsOk = false; else console.warn(e);
      return;
    }
    if (!c.alive) return;
    for (const id of ids) {
      const el = slot.querySelector(`[data-hc="${CSS.escape(id)}"]`);
      const n = heartCounts.get(id) || 0;
      if (el) { el.hidden = !n; el.lastElementChild.textContent = n; }
    }
  }

  function html(list, note, k) {
    const n = list.length;
    if (!n && !note.trim() && !processing && !texts.length) {
      return `<article class="post post-mine mine-empty">
        <div class="mine-empty-head">
          ${avatar(me, 42)}
          <div class="post-who"><b>你還沒有分享中的貼文</b><span class="muted small">拍一張、畫一張或寫幾句話，和朋友分享吧</span></div>
        </div>
        <div class="mine-empty-actions">
          ${api.photo?.canTake ? `<button type="button" class="btn btn-small" data-mine-take>${icon('camera', 18)}<span>拍照</span></button>` : ''}
          <button type="button" class="btn btn-small" data-mine-pick>${icon('upload', 18)}<span>上傳</span></button>
        </div>
      </article>`;
    }
    const textHtml = texts.map((t) => textCard(me, t, { mine: true })).join('');
    if (!n && !note.trim() && !processing) return textHtml;
    const last = Math.max(0, ...list.map((d) => d.createdAt || 0));
    const meta = [n ? `${n} 張畫` : '文字記錄', last ? metaTime(last) : ''].filter(Boolean).join(' · ');
    const single = n === 1 && !processing ? list[0] : null;
    return `<article class="post post-mine">
      <header class="post-head">
        ${avatar(me, 42)}
        <div class="post-who"><b><span class="nm">${esc(me.displayName)}</span>${gemSlot(me.id)}<span class="me-tag">我</span></b><span class="muted small">@${esc(me.username)} · ${meta}</span></div>
      </header>
      ${n || processing ? `<div class="post-grid ${single ? 'single' : ''}">
        ${list.map((d) => {
          return `<button class="post-img loaded" data-mine-view="${esc(d.id)}" aria-label="查看大圖與留言"
            ${single && d.width && d.height ? `style="aspect-ratio:${d.width}/${d.height}"` : ''}>
            <img src="${k.url(d.blob)}" alt="我的畫">
            ${sharing(d) && d.cloud === 'synced' ? cmtBadge(d.id, counts.get(d.id) || 0) : ''}
            ${sharing(d) && d.cloud === 'synced' && heartsOn() ? `<span class="heart-count" data-hc="${esc(d.id)}" ${heartCounts.get(d.id) ? '' : 'hidden'} title="收到的愛心（只有你看得到）">${icon('heart', 13)}<span>${heartCounts.get(d.id) || ''}</span></span>` : ''}
            ${shareBadge(d)}
          </button>`;
        }).join('')}
        ${Array.from({ length: processing }, () => '<div class="post-img post-loading" role="status" aria-label="處理中"></div>').join('')}
      </div>` : ''}
      ${n && !processing ? `<div class="post-tools"><button type="button" class="btn btn-small btn-ghost" data-mine-save>${icon('image', 17)}<span>存到相簿${n > 1 ? `（${n} 張）` : ''}</span></button></div>` : ''}
      ${note.trim() ? `<p class="post-note">${esc(note)}</p>` : ''}
    </article>${textHtml}`;
  }

  async function repaint() {
    const mySeq = ++seq;
    const day = dayKey();
    let list = [];
    let tlist = [];
    let note = '';
    try {
      // 還在分享中的貼文（24 小時內，可能是昨晚發的）＋今天本機的貼文
      const recent = await recentMineAll();
      list = recent.filter((d) => archive.isImagePost(d) && (d.day === day || sharing(d)));
      tlist = recent.filter((d) => archive.isTextPost(d) && (d.day === day || sharing(d))).sort((a, b) => b.createdAt - a.createdAt);
      note = await archive.getNote(me.id, day);
    } catch (e) { console.warn('own post unavailable', e); return; }
    if (!c.alive || mySeq !== seq) return; // 畫面已離開，或有更新的重畫
    const k = subCtx(c);
    drawings = list;
    texts = tlist;
    slot.innerHTML = html(list, note || '', k);
    kctx?.dispose();
    kctx = k;
    refreshCounts();
    refreshHearts();
  }

  slot.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-mine-take')) api.photo?.take();
    else if (b.hasAttribute('data-mine-pick')) api.photo?.pick();
    else if (b.hasAttribute('data-mine-save')) {
      saveDrawingsToAlbum(drawings.map((d, i) => ({ blob: d.blob, day: d.day, n: i + 1 })));
    } else if (b.dataset.textView || b.dataset.textEdit || b.dataset.textDel) {
      const t = texts.find((x) => x.id === (b.dataset.textView || b.dataset.textEdit || b.dataset.textDel));
      if (!t) return;
      if (b.dataset.textView) {
        openMyText(t, {
          onCount: (n) => { counts.set(t.id, n); setCmtBadge(slot, t.id, n); },
          ownHearts: sharing(t) && t.cloud === 'synced' && heartsOn() ? (heartCounts.get(t.id) || 0) : null,
        });
      } else if (b.dataset.textEdit) {
        editText(t, () => repaint());
      } else if (await deleteText(t)) repaint();
    } else if (b.dataset.mineView) {
      const d = drawings.find((x) => x.id === b.dataset.mineView);
      if (!d) return;
      const di = drawings.indexOf(d);
      openDrawingModal({
        title: `${me.displayName} · ${whenLabel(d.createdAt)}`,
        src: c.url(d.blob), // 用整個頁面的網址：重畫時不會被收掉
        alt: '我的畫',
        drawingId: sharing(d) && d.cloud === 'synced' ? d.id : null,
        me,
        isOwner: true,
        actions: commentActions(true),
        onCount: (n) => { counts.set(d.id, n); setCmtBadge(slot, d.id, n); },
        ownHearts: sharing(d) && d.cloud === 'synced' && heartsOn() ? (heartCounts.get(d.id) || 0) : null,
        onSave: () => saveDrawingsToAlbum([{ blob: d.blob, day: d.day, n: di + 1 }]),
        onDownload: () => downloadBlob(d.blob, `art-day-${d.day}-${formatTime(d.createdAt).replace(':', '')}.jpg`),
      });
    }
  });

  return api;
}

// ── 推薦貼文（非好友、同意公開分享的人 24 小時內的畫）──
const IMG_CONCURRENCY = 3;  // 同時載入幾張好友的圖
const RECO_SHOW = 4;        // 首頁最多顯示幾位
const RECO_AFTER = 3;       // 規則：放在好友的第 3 則貼文之後；好友貼文不到 3 則就放在最後；沒有好友時也會顯示
const recoHiddenKey = () => `artday.reco.hidden.${state.me?.id}`;

function recoHidden() {
  try { return new Set(JSON.parse(localStorage.getItem(recoHiddenKey())) || []); } catch { return new Set(); }
}
function hideReco(id) {
  try { localStorage.setItem(recoHiddenKey(), JSON.stringify([...recoHidden(), id].slice(-300))); } catch { /* 存不了就只在這次隱藏 */ }
}

/** 推薦貼文；資料庫還沒更新（沒有欄位或函式）或出錯時回傳 null，畫面就不顯示這一區 */
async function loadRecommended() {
  if (state.me?.sharePublic === null) return null; // 沒有 share_public 欄位 = 還沒執行新的 schema.sql
  const hidden = recoHidden();
  try {
    const list = await state.backend.recommendedPosts(Math.min(20, RECO_SHOW + hidden.size + 2));
    return list.filter((p) => !hidden.has(p.profile.id) && (p.drawings.length || p.texts?.length)).slice(0, RECO_SHOW);
  } catch (e) {
    console.warn('recommendedPosts unavailable', e);
    // 資料庫還沒有這個函式（沒重新執行 schema.sql）：整個「推薦」功能先藏起來（開關、卡片都不顯示）
    if (/PGRST20[25]|42883|42703|42P01|schema cache|does not exist/i.test(`${e?.code || ''} ${e?.message || ''}`)) state.recoOff = true;
    return null;
  }
}

function recoBlock(list) {
  if (!list?.length) return '';
  return `<section class="reco" aria-label="推薦貼文">
    <div class="section-head"><h2>推薦貼文</h2><span class="muted small">來自同意公開分享的人</span></div>
    ${list.map((p) => personCards(p, { reco: true }).map((x) => x.html).join('')).join('')}
  </section>`;
}

/**
 * 一位使用者還在分享中的貼文，分成各自的卡片：圖片貼文（和舊版文字記錄）是一張卡，每則文字貼文各一張卡。
 * 回傳 [{ at, html }]，新的在前。推薦貼文只有每個人的第一張卡有「加好友／不感興趣」。
 */
function personCards(p, { reco = false } = {}) {
  const out = [];
  const imgAt = Math.max(0, ...p.drawings.map((d) => Date.parse(d.createdAt) || 0));
  if (p.drawings.length || p.note) out.push({ at: imgAt || Date.parse(p.lastAt) || 0, kind: 'image', html: '' });
  for (const t of p.texts || []) out.push({ at: Date.parse(t.createdAt) || 0, kind: 'text', t, html: '' });
  out.sort((a, b) => b.at - a.at);
  out.forEach((x, i) => {
    const actions = reco && i === 0;
    x.html = x.kind === 'text' ? textCard(p.profile, x.t, { reco, actions }) : postCard(p, { reco, actions });
  });
  return out;
}

/** 加好友：回傳 sendFriendRequest 的結果，並把這位的所有「加好友」按鈕換成狀態 */
async function addFriendFromReco(root, id) {
  const r = await state.backend.sendFriendRequest(id);
  const done = r === 'accepted' || r === 'already_friends';
  for (const el of root.querySelectorAll(`[data-reco-actions="${CSS.escape(id)}"]`)) {
    el.innerHTML = `<span class="tag">${done ? '已成為好友' : '已邀請'}</span>`;
  }
  toast(done ? '你們成為好友了！重新整理就能看到對方的畫' : '邀請已送出，等對方接受');
  badgeAt = Date.now();
  return r;
}

async function paintFeed(body, c) {
  const [posts, reco] = await Promise.all([state.backend.fetchFriendsToday(), loadRecommended()]);
  if (!c.alive) return;
  const images = new Map(); // 畫 id → 資料（好友與推薦共用，點開大圖時查詢）
  const textPosts = new Map(); // 文字貼文 id → 資料
  for (const p of reco || []) {
    for (const d of p.drawings) images.set(d.id, { ...d, who: p.profile.displayName, reco: p });
    for (const t of p.texts || []) textPosts.set(t.id, { ...t, who: p.profile.displayName, reco: p });
  }

  let active = [];
  if (!posts.length) {
    body.innerHTML = `<div class="empty">
      <div class="empty-art">${icon('users', 34)}</div>
      <h2>還沒有好友</h2>
      <p class="muted">加好友之後，就能看到彼此 24 小時內的貼文。</p>
      <a class="btn btn-primary" href="#/friends/list">${icon('userPlus', 18)}<span>加好友</span></a>
    </div>
    ${recoBlock(reco)}
    <div id="suggest-slot"></div>`;
  } else {
    const hasPost = (p) => p.drawings.length || p.note || p.texts?.length;
    active = posts.filter(hasPost);
    const idle = posts.filter((p) => !hasPost(p));
    // 每位好友的貼文拆成各自的卡片，全部依時間由新到舊排在一起
    const cards = active.flatMap((p) => personCards(p)).sort((a, b) => b.at - a.at);
    const recoHtml = recoBlock(reco);
    body.innerHTML = `
      ${cards.length ? `${cards.slice(0, RECO_AFTER).map((x) => x.html).join('')}${recoHtml}${cards.slice(RECO_AFTER).map((x) => x.html).join('')}` : `<div class="empty compact">
        <div class="empty-art">${icon('pen', 30)}</div>
        <h2>好友們還沒有新貼文</h2>
        <p class="muted">晚點再來看看吧，或者你先畫一張、寫幾句話？</p>
        <a class="btn" href="#/calendar">${icon('pen', 18)}<span>去畫今天的</span></a>
      </div>${recoHtml}`}
      ${idle.length ? `<div class="idle">
        <h3>還沒有新貼文</h3>
        <div class="idle-list">${idle.map((p) => `<span class="idle-person">${avatar(p.profile, 30)}<span>${esc(p.profile.displayName)}</span></span>`).join('')}</div>
      </div>` : ''}
      <div id="suggest-slot"></div>`;
  }
  fillFeedSuggestions($('#suggest-slot', body), c);

  const friendImages = new Map(); // 好友的貼文（圖片與文字），查留言數用
  for (const p of active) {
    for (const d of p.drawings) {
      const v = { ...d, who: p.profile.displayName };
      images.set(d.id, v);
      friendImages.set(d.id, v);
    }
    for (const t of p.texts || []) {
      const v = { ...t, who: p.profile.displayName };
      textPosts.set(t.id, v);
      friendImages.set(t.id, v);
    }
  }

  body.onclick = async (e) => {
    if (onFeedSuggestClick(e)) return;
    const btn = e.target.closest('button');
    if (btn?.dataset.heart) { toggleHeart(btn.dataset.heart); return; }
    if (btn?.dataset.recoAdd) {
      setBusy(btn, true);
      try { await addFriendFromReco(body, btn.dataset.recoAdd); } catch (err) {
        console.warn(err);
        setBusy(btn, false);
        toast(err.message || '發生錯誤', 'error');
      }
      return;
    }
    if (btn?.dataset.recoSkip) {
      hideReco(btn.dataset.recoSkip);
      const sec = btn.closest('.reco');
      for (const el of $$(`.post[data-person="${CSS.escape(btn.dataset.recoSkip)}"]`, sec || body)) el.remove(); // 這位的圖片與文字貼文都收起來
      if (sec && !$('.post', sec)) sec.remove();
      toast('之後不會再推薦這位的貼文');
      return;
    }
    const tb = e.target.closest('[data-text-view]');
    if (tb) {
      const t = textPosts.get(tb.dataset.textView);
      if (!t) return;
      const tid = t.id;
      openDrawingModal({
        title: `${t.who} · ${whenLabel(t.createdAt)}`,
        text: t.body,
        editedNote: t.editedAt ? '已編輯' : '',
        me: state.me,
        isOwner: false,
        heartId: tid,
        ...(t.reco
          ? { onAddFriend: () => addFriendFromReco(body, t.reco.profile.id) } // 推薦貼文：只能看，可以直接加好友
          : { drawingId: tid, actions: commentActions(false), onCount: (n) => setCmtBadge(body, tid, n, true) }),
      });
      return;
    }
    const b = e.target.closest('[data-cloud-view]');
    if (!b) return;
    const img = $('img', b);
    if (!img?.src) return;
    const id = b.dataset.cloudView;
    const d = images.get(id);
    if (d?.reco) {
      // 推薦貼文：只能看（沒有留言區），可以直接加好友
      const rid = d.reco.profile.id;
      openDrawingModal({
        title: `${d.who} · ${whenLabel(d.createdAt)}`,
        src: img.src,
        alt: `${d.who} 的畫`,
        me: state.me,
        isOwner: false,
        onAddFriend: () => addFriendFromReco(body, rid),
        heartId: id,
      });
      return;
    }
    openDrawingModal({
      title: `${d?.who || ''} · ${d ? whenLabel(d.createdAt) : ''}`,
      src: img.src,
      alt: `${d?.who || ''} 的畫`,
      drawingId: id,
      me: state.me,
      isOwner: false,
      actions: commentActions(false),
      onCount: (n) => setCmtBadge(body, id, n, true),
      heartId: id,
    });
  };
  loadLiked([...images.keys(), ...textPosts.keys()]); // 我按過哪些愛心

  // 各則貼文的留言數（只有好友的貼文，含文字貼文；不擋住圖片載入；留言功能還沒設定好時就安靜略過）
  loadComments([...friendImages.keys()]).then((list) => {
    if (!c.alive || list.failed) return;
    const counts = countBy(list);
    for (const id of friendImages.keys()) setCmtBadge(body, id, counts.get(id) || 0, true);
  });

  // 圖片：已經載過的（同一個畫面內）直接沿用；其餘等捲到畫面附近（上下 400px）才載入，一次最多 3 張。
  // 好友的圖先看裝置快取，沒有才下載；動態重新整理只更新文字資料，不會重新下載圖片。
  const show = (img, src) => {
    img.addEventListener('load', () => img.closest('.post-img')?.classList.add('loaded'), { once: true });
    img.src = src;
  };
  const loadImg = async (img) => {
    const id = img.dataset.cloudId;
    const d = images.get(id);
    try {
      if (d?.image) { show(img, d.image); return; } // 示範模式：圖片本來就在資料裡
      const blob = await state.backend.fetchDrawingBlob(id);
      if (c.alive && img.isConnected) show(img, c.keyedUrl(id, blob));
    } catch (e) {
      img.closest('.post-img')?.classList.add('gone');
    }
  };
  const waiting = [];
  let running = 0;
  const pump = () => {
    while (running < IMG_CONCURRENCY && waiting.length && c.alive) {
      const img = waiting.shift();
      if (!img.isConnected) continue;
      running++;
      loadImg(img).finally(() => { running--; pump(); });
    }
  };
  body._imgObserver?.disconnect();
  const toLoad = [];
  for (const img of $$('img[data-cloud-id]', body)) {
    const known = c.knownUrl(img.dataset.cloudId);
    if (known) show(img, known); else toLoad.push(img);
  }
  if (!toLoad.length) return;
  if (!('IntersectionObserver' in window)) { waiting.push(...toLoad); pump(); return; }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      waiting.push(en.target);
    }
    pump();
  }, { rootMargin: '400px 0px' });
  body._imgObserver = io;
  c.onDispose(() => io.disconnect());
  toLoad.forEach((img) => io.observe(img));
}

/** 圖片貼文卡片（和舊版的文字記錄）。actions = 推薦貼文的「加好友／不感興趣」 */
function postCard(p, { reco = false, actions = reco } = {}) {
  const n = p.drawings.length;
  const reason = reco && p.mutualCount > 0 ? `${p.mutualCount} 位共同好友` : '';
  const imgAt = Math.max(0, ...p.drawings.map((d) => Date.parse(d.createdAt) || 0));
  const meta = [n ? `${n} 張畫` : '文字記錄', (imgAt || p.lastAt) ? metaTime(imgAt || p.lastAt) : '', reason].filter(Boolean).join(' · ');
  const single = n === 1 ? p.drawings[0] : null;
  const id = p.profile.id;
  return `<article class="post ${reco ? 'post-reco' : ''}" data-person="${esc(id)}">
    <header class="post-head">
      ${avatar(p.profile, 42)}
      <div class="post-who"><b><span class="nm">${esc(p.profile.displayName)}</span>${gemSlot(p.profile.id)}${reco ? '<span class="reco-tag">推薦</span>' : ''}</b><span class="muted small">@${esc(p.profile.username)} · ${esc(meta)}</span></div>
    </header>
    ${n ? `<div class="post-grid ${single ? 'single' : ''}">
      ${p.drawings.map((d) => `<div class="post-cell"><button class="post-img" data-cloud-view="${esc(d.id)}" aria-label="${reco ? '查看大圖' : '查看大圖與留言'}"
          ${single && d.width && d.height ? `style="aspect-ratio:${d.width}/${d.height}"` : ''}>
          <img data-cloud-id="${esc(d.id)}" alt="${esc(p.profile.displayName)} 的畫">
          ${reco ? '' : cmtBadge(d.id, 0, true)}
        </button>${heartBtn(d.id)}</div>`).join('')}
    </div>` : ''}
    ${p.note ? `<p class="post-note">${esc(p.note)}</p>` : ''}
    ${reco && actions ? `<div class="post-actions" data-reco-actions="${esc(id)}">
      <button class="btn btn-small btn-primary" data-reco-add="${esc(id)}">${icon('userPlus', 16)}<span>加好友</span></button>
      <button class="btn btn-small btn-ghost" data-reco-skip="${esc(id)}">不感興趣</button>
    </div>` : ''}
  </article>`;
}

// ── 推薦好友 ──
const SUGGEST_MAX_LIST = 8;
const SUGGEST_MAX_FEED = 4;
const dismissKey = () => `artday.suggest.dismissed.${state.me?.id}`;

function dismissedIds() {
  try { return new Set(JSON.parse(localStorage.getItem(dismissKey())) || []); } catch { return new Set(); }
}
function dismissSuggestion(id) {
  try {
    const ids = [...dismissedIds(), id].slice(-200);
    localStorage.setItem(dismissKey(), JSON.stringify(ids));
  } catch { /* 無痕模式等情況存不了，就只在這一次畫面上隱藏 */ }
}

/** 取得推薦好友；雲端資料庫還沒更新（沒有 suggest_friends）或出錯時回傳 null，畫面就不顯示這一區 */
async function loadSuggestions(limit) {
  const skip = dismissedIds();
  try {
    const list = await state.backend.suggestFriends(Math.min(20, limit + skip.size));
    return list.filter((p) => !skip.has(p.id)).slice(0, limit);
  } catch (e) {
    console.warn('suggestFriends unavailable', e);
    return null;
  }
}

const suggestReason = (p) => (p.mutualCount > 0 ? `${p.mutualCount} 位共同好友` : '新加入');

function suggestRow(p) {
  return personRow(p, `
    <button class="btn btn-small btn-primary" data-add="${p.id}">${icon('userPlus', 16)}<span>加好友</span></button>
    <button class="btn btn-small btn-ghost" data-skip="${p.id}" aria-label="略過 ${esc(p.displayName)}">略過</button>`,
  `<span class="suggest-reason">${esc(suggestReason(p))}</span>`);
}

function suggestCard(p) {
  return `<li class="suggest-card" data-suggest="${p.id}">
    ${avatar(p, 48)}
    <div class="suggest-who"><b><span class="nm">${esc(p.displayName)}</span>${gemSlot(p.id)}</b><span class="muted small">@${esc(p.username)}</span></div>
    <span class="suggest-reason">${esc(suggestReason(p))}</span>
    <div class="suggest-actions">
      <button class="btn btn-small btn-primary" data-suggest-add="${p.id}">${icon('userPlus', 16)}<span>加好友</span></button>
      <button class="btn btn-small btn-ghost" data-skip="${p.id}" aria-label="略過 ${esc(p.displayName)}">略過</button>
    </div>
  </li>`;
}

/** 今日動態裡的精簡版：橫向捲動的小卡片 */
function suggestStrip(list) {
  return `<section class="section suggest-strip">
    <div class="section-head"><h2>你可能認識</h2><a class="link-btn" href="#/friends/list">查看更多</a></div>
    <ul class="suggest-scroll">${list.map(suggestCard).join('')}</ul>
  </section>`;
}

async function fillFeedSuggestions(slot, c) {
  const list = await loadSuggestions(SUGGEST_MAX_FEED);
  if (!c.alive || !list?.length) return;
  slot.innerHTML = suggestStrip(list);
}

/** 動態頁的推薦卡片：加好友／略過。有處理就回傳 true */
function onFeedSuggestClick(e) {
  const b = e.target.closest('button');
  if (!b) return false;
  const card = b.closest('.suggest-card');
  if (!card) return false;
  if (b.dataset.skip) {
    dismissSuggestion(b.dataset.skip);
    const strip = card.closest('.suggest-strip');
    card.remove();
    if (strip && !$('.suggest-card', strip)) strip.remove();
    return true;
  }
  if (b.dataset.suggestAdd) {
    setBusy(b, true);
    state.backend.sendFriendRequest(b.dataset.suggestAdd).then((r) => {
      const done = r === 'accepted' || r === 'already_friends';
      $('.suggest-actions', card).innerHTML = `<span class="tag">${done ? '已成為好友' : '已邀請'}</span>`;
      toast(done ? '你們成為好友了！重新整理就能看到對方的畫' : '邀請已送出，等對方接受');
      badgeAt = Date.now();
    }).catch((err) => {
      console.warn(err);
      setBusy(b, false);
      toast(err.message || '發生錯誤', 'error');
    });
    return true;
  }
  return false;
}

function personRow(p, actions, extra = '') {
  return `<li class="person">
    ${avatar(p, 40)}
    <div class="person-name"><b><span class="nm">${esc(p.displayName)}</span>${gemSlot(p.id)}</b><span class="muted small">@${esc(p.username)}</span>${extra}</div>
    <div class="person-actions">${actions}</div>
  </li>`;
}

async function paintFriendList(body, c) {
  const me = state.me;
  const fs = await state.backend.listFriendships();
  if (!c.alive) return;
  state.incoming = fs.incoming.length;
  applyBadge();

  const relation = (id) => (fs.friends.some((p) => p.id === id) ? 'friend'
    : fs.incoming.some((p) => p.id === id) ? 'incoming'
      : fs.outgoing.some((p) => p.id === id) ? 'outgoing' : 'none');

  const actionFor = (p) => ({
    friend: '<span class="tag">已是好友</span>',
    incoming: `<button class="btn btn-small btn-primary" data-accept="${p.id}">${icon('check', 16)}<span>接受</span></button>`,
    outgoing: '<span class="tag">已邀請</span>',
    none: `<button class="btn btn-small btn-primary" data-add="${p.id}">${icon('userPlus', 16)}<span>加好友</span></button>`,
  }[relation(p.id)]);

  body.innerHTML = `
    <section class="card invite-card">
      <div>
        <p class="eyebrow">我的使用者 ID</p>
        <p class="my-id">@${esc(me.username)}</p>
      </div>
      <button class="btn btn-small" data-copy-invite>${icon('link', 17)}<span>複製邀請連結</span></button>
    </section>

    <section class="section">
      <h2>加好友</h2>
      <form class="search-row" id="search-form" role="search">
        <span class="input-adorn grow"><span>@</span><input name="q" placeholder="輸入對方的使用者 ID" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="使用者 ID"></span>
        <button class="btn btn-primary" type="submit">${icon('search', 18)}<span>搜尋</span></button>
      </form>
      ${isDemo() ? `<p class="muted small demo-hint">示範好友：${['momo_draws', 'ashu_sketch', 'lin_doodle', 'nana_paint', 'kai_ink'].map((u) => `<button class="link-btn" data-try="${u}">@${u}</button>`).join('、')}</p>` : ''}
      <ul class="people" id="search-results"></ul>
    </section>

    ${fs.incoming.length ? `<section class="section">
      <h2>好友邀請 <span class="count-pill">${fs.incoming.length}</span></h2>
      <ul class="people">${fs.incoming.map((p) => personRow(p, `
        <button class="btn btn-small btn-primary" data-accept="${p.id}">${icon('check', 16)}<span>接受</span></button>
        <button class="btn btn-small btn-ghost" data-decline="${p.id}">略過</button>`)).join('')}</ul>
    </section>` : ''}

    ${fs.outgoing.length ? `<section class="section">
      <h2>等待對方回覆</h2>
      <ul class="people">${fs.outgoing.map((p) => personRow(p, `<button class="btn btn-small btn-ghost" data-cancel="${p.id}">取消邀請</button>`)).join('')}</ul>
    </section>` : ''}

    <section class="section">
      <h2>我的好友 <span class="muted">${fs.friends.length}</span></h2>
      ${fs.friends.length
        ? `<ul class="people">${fs.friends.map((p) => personRow(p, `<button class="btn btn-small btn-ghost" data-remove="${p.id}" data-name="${esc(p.displayName)}">移除</button>`)).join('')}</ul>`
        : `<p class="muted empty-line">還沒有好友。搜尋對方的使用者 ID，或把邀請連結傳給朋友吧！</p>`}
    </section>

    <div id="suggest-slot"></div>`;

  loadSuggestions(SUGGEST_MAX_LIST).then((list) => {
    const slot = $('#suggest-slot', body);
    if (!c.alive || !slot || !list?.length) return;
    slot.innerHTML = `<section class="section" id="suggest-section">
      <h2>你可能認識</h2>
      <ul class="people">${list.map(suggestRow).join('')}</ul>
    </section>`;
  });

  const form = $('#search-form', body);
  const input = $('input', form);
  const results = $('#search-results', body);

  async function search(q) {
    q = q.trim().replace(/^@/, '').toLowerCase();
    if (!q) { results.innerHTML = ''; return; }
    results.innerHTML = `<li class="loading">${spinner}<span>搜尋中…</span></li>`;
    try {
      const found = await state.backend.searchUsers(q);
      if (!c.alive) return;
      found.sort((a, b) => (b.username === q) - (a.username === q));
      results.innerHTML = found.length
        ? found.map((p) => personRow(p, actionFor(p))).join('')
        : `<li class="muted empty-line">找不到 @${esc(q)}，確認一下拼字？</li>`;
    } catch (e) {
      results.innerHTML = `<li class="muted empty-line">${esc(e.message)}</li>`;
    }
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); search(input.value); });

  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    try {
      if (b.hasAttribute('data-copy-invite')) {
        if (await copyText(inviteLink(me.username))) toast('邀請連結已複製，傳給朋友吧！');
        return;
      }
      if (d.try) { input.value = d.try; search(d.try); return; }
      if (d.skip) {
        dismissSuggestion(d.skip);
        const sec = b.closest('#suggest-section');
        b.closest('.person').remove();
        if (sec && !$('.person', sec)) sec.remove();
        return;
      }
      if (d.add) {
        setBusy(b, true);
        const r = await state.backend.sendFriendRequest(d.add);
        toast({
          requested: '邀請已送出，等對方接受', accepted: '你們成為好友了！',
          already_friends: '你們已經是好友了', already_requested: '已經邀請過了',
        }[r] || '完成');
      } else if (d.accept) {
        setBusy(b, true);
        await state.backend.acceptFriend(d.accept);
        toast('你們成為好友了！');
      } else if (d.decline || d.cancel) {
        setBusy(b, true);
        await state.backend.removeFriend(d.decline || d.cancel);
      } else if (d.remove) {
        if (!(await confirmDialog(`確定要移除「${d.name}」嗎？你們將看不到彼此的畫。`, { ok: '移除', danger: true }))) return;
        await state.backend.removeFriend(d.remove);
        toast('已移除');
      } else return;
      const q = input.value;
      await paintFriendList(body, c);
      if (q) { $('#search-form input', body).value = q; }
      badgeAt = Date.now();
    } catch (err) {
      console.warn(err);
      setBusy(b, false);
      toast(err.message || '發生錯誤', 'error');
    }
  };

  // 從邀請連結進來
  const invite = sessionStorage.getItem('artday.invite');
  if (invite) {
    sessionStorage.removeItem('artday.invite');
    if (invite.toLowerCase() !== me.username) {
      input.value = invite;
      await search(invite);
      toast(`這是 @${invite} 的邀請，加為好友吧！`);
    }
  }
}

// ════════════════════════════════════════════════════════════════
//  日曆
// ════════════════════════════════════════════════════════════════

function streakOf(days, today) {
  let d = days.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (days.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

const monthKey = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;

/** 日曆頁：上面是壓扁的月曆，下面是選到那天的內容（預設今天，隨頁面往下捲） */
async function viewCalendar(el, c) {
  const me = state.me;
  const today = state.today;
  const thisMonth = today.slice(0, 7);
  if (state.selDay && state.selDay >= today) state.selDay = null;

  el.innerHTML = '<section id="cal-area" aria-label="月曆"></section><section id="day-pane" class="day-pane"></section>';
  const calArea = $('#cal-area', el);
  const pane = $('#day-pane', el);
  let calCtx = null;
  let dayCtx = null;
  let calSeq = 0;
  let daySeq = 0;

  async function paintCalendar() {
    const seq = ++calSeq;
    const month = state.calMonth && state.calMonth <= thisMonth ? state.calMonth : thisMonth;
    const [y, m] = month.split('-').map(Number);
    const daysIn = new Date(y, m, 0).getDate();
    const lead = new Date(y, m - 1, 1).getDay();
    const from = `${month}-01`;
    const to = `${month}-${String(daysIn).padStart(2, '0')}`;

    const [drawings, notes, textPosts, act] = await Promise.all([
      archive.drawingsInRange(me.id, from, to),
      archive.notesInRange(me.id, from, to),
      archive.textsInRange(me.id, from, to),
      archive.activity(me.id),
    ]);
    if (!c.alive || seq !== calSeq) return;
    calCtx?.dispose();
    calCtx = subCtx(c);

    const byDay = new Map();
    for (const d of drawings.sort((a, b) => a.createdAt - b.createdAt)) {
      if (!byDay.has(d.day)) byDay.set(d.day, []);
      byDay.get(d.day).push(d);
    }
    const noteDays = new Set([...notes.map((n) => n.day), ...textPosts.map((t) => t.day)]); // 有文字記錄（舊版）或文字貼文的日子
    const streak = streakOf(act.drawingDays, today);
    const sel = state.selDay || today;

    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span class="cal-cell blank" aria-hidden="true"></span>';
    for (let d = 1; d <= daysIn; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      const list = byDay.get(key) || [];
      const hasNote = noteDays.has(key);
      const isToday = key === today;
      const cls = ['cal-cell', list.length && 'has', isToday && 'today', key > today && 'future', !list.length && hasNote && 'note-only', key === sel && 'sel'].filter(Boolean).join(' ');
      const label = `${m} 月 ${d} 日${list.length ? `，${list.length} 張畫` : ''}${hasNote ? '，有文字' : ''}${isToday ? '，今天' : ''}`;
      cells += (list.length || hasNote || isToday)
        ? `<button class="${cls}" data-day="${key}" aria-label="${label}" aria-pressed="${key === sel}">
            ${list.length ? `<img src="${calCtx.url(list[0].thumb || list[0].blob)}" alt="">` : ''}
            <span class="cal-n">${d}</span>
            ${list.length > 1 ? `<span class="cal-count">${list.length}</span>` : ''}
            ${!list.length && hasNote ? '<i class="cal-dot"></i>' : ''}
          </button>`
        : `<span class="${cls}" aria-label="${label}"><span class="cal-n">${d}</span></span>`;
    }

    calArea.innerHTML = `
      <div class="cal-head">
        <button class="icon-btn" data-month="-1" aria-label="上個月">${icon('left')}</button>
        <div class="cal-title">
          <h1>${y} 年 ${m} 月</h1>
          <p class="cal-sum muted small">本月 ${byDay.size} 天 · ${drawings.length} 張 · 連續 ${streak} 天${month !== thisMonth ? ' · <button class="link-btn" data-month="0">回到本月</button>' : ''}</p>
        </div>
        <button class="icon-btn" data-month="1" aria-label="下個月" ${month >= thisMonth ? 'disabled' : ''}>${icon('right')}</button>
      </div>
      <div class="calendar card">
        <div class="cal-weekdays">${['日', '一', '二', '三', '四', '五', '六'].map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
      </div>`;
  }

  async function paintDay() {
    const seq = ++daySeq;
    dayCtx?.dispose();
    const k = subCtx(c);
    dayCtx = k;
    const day = state.selDay || today;
    if (day === today) {
      await mountToday(pane, k, () => paintCalendar());
    } else {
      const [list, note, textList] = await Promise.all([archive.drawingsOfDay(me.id, day), archive.getNote(me.id, day), archive.textsOfDay(me.id, day)]);
      if (!c.alive || seq !== daySeq) return;
      if (!list.length && !note && !textList.length) { // 這天已經沒有內容了：回到今天
        state.selDay = null;
        paintCalendar();
        paintDay();
        return;
      }
      mountPastDay(pane, k, day, list, note, textList, {
        onBack: () => { state.selDay = null; state.calMonth = null; paintCalendar(); paintDay(); window.scrollTo(0, 0); },
        onData: () => { paintCalendar(); paintDay(); },
      });
    }
  }

  calArea.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.month !== undefined) {
      const delta = Number(b.dataset.month);
      const cur = state.calMonth && state.calMonth <= thisMonth ? state.calMonth : thisMonth;
      const [cy, cm] = cur.split('-').map(Number);
      state.calMonth = delta === 0 ? thisMonth : monthKey(new Date(cy, cm - 1 + delta, 1));
      paintCalendar(); // 換月份不會改變選到的那天
    } else if (b.dataset.day) {
      const next = b.dataset.day === today ? null : b.dataset.day;
      if (next === state.selDay) return;
      state.selDay = next;
      for (const x of calArea.querySelectorAll('.cal-cell.sel')) { x.classList.remove('sel'); x.setAttribute('aria-pressed', 'false'); }
      b.classList.add('sel');
      b.setAttribute('aria-pressed', 'true');
      paintDay();
    }
  });

  await Promise.all([paintCalendar(), paintDay()]);
}

/** 以前的某一天：唯讀（可看大圖、下載、刪除）；舊版的文字記錄唯讀顯示，那天的文字貼文可以看全文、刪除 */
function mountPastDay(el, c, day, list, note, textList, { onBack, onData }) {
  const urls = list.map((d) => c.url(d.blob));
  const thumbs = list.map((d) => c.url(d.thumb || d.blob));
  const p = dayParts(day);

  el.innerHTML = `
    <section class="day-head">
      <div class="day-head-text">
        <p class="eyebrow">${p.year} 年 ${p.month} 月 ${p.date} 日 · ${p.weekday}</p>
        <h2>${list.length ? `這天畫了 ${list.length} 張` : textList.length ? '這天的文字貼文' : '這天的文字記錄'}</h2>
      </div>
      <button class="btn btn-small" data-back>${icon('sun', 18)}<span>回到今天</span></button>
    </section>
    <p class="chip chip-quiet" id="past-chip"></p>
    ${list.length ? `<div class="sheet-grid">${list.map((d, i) => `
      <figure class="sheet-item">
        <button class="sheet-img" data-open="${i}" aria-label="查看大圖"><img src="${thumbs[i]}" alt="${formatTime(d.createdAt)} 的畫">${sharing(d) ? shareBadge(d) : ''}</button>
        <figcaption>
          <span class="muted small">${formatTime(d.createdAt)}${d.source === 'sketch' ? ' · 隨手畫' : ''}</span>
          <span class="sheet-actions">
            <button class="icon-btn small" data-save="${i}" aria-label="存到相簿" title="存到相簿">${icon('image', 18)}</button>
            <button class="icon-btn small" data-dl="${i}" aria-label="下載">${icon('download', 18)}</button>
            <button class="icon-btn small" data-rm="${i}" aria-label="刪除">${icon('trash', 18)}</button>
          </span>
        </figcaption>
        <ul class="comment-list compact sheet-comments" data-cmts="${esc(d.id)}" aria-label="好友的留言" hidden></ul>
      </figure>`).join('')}</div>` : ''}
    ${textList.length ? `<section class="section" aria-label="文字貼文"><div class="section-head"><h3>文字貼文</h3></div>
      <ul class="text-list">${textList.map((t) => `<li class="text-item">
        <div class="text-item-head"><span class="muted small">${esc(formatTime(t.createdAt))}${t.editedAt ? ' · 已編輯' : ''}</span>${sharing(t) ? shareBadge(t) : ''}</div>
        <button type="button" class="text-item-body" data-text-open="${esc(t.id)}" aria-label="查看全文">${esc(t.body)}</button>
        <div class="text-item-foot"><span class="text-own-actions">
          <button type="button" class="cheer-act danger" data-text-rm="${esc(t.id)}">${icon('trash', 14)}<span>刪除</span></button>
        </span></div>
        <ul class="comment-list compact sheet-comments" data-cmts="${esc(t.id)}" aria-label="好友的留言" hidden></ul>
      </li>`).join('')}</ul></section>` : ''}
    ${note ? `<div class="sheet-note"><p class="eyebrow">文字記錄（舊版）</p><p>${esc(note)}</p></div>` : ''}`;

  // 上方的提示：還有畫在分享（例如昨晚發的、24 小時還沒到）就說還在分享中，否則說只在這台裝置
  const chip = $('#past-chip', el);
  const paintChip = () => {
    const n = list.filter((d) => sharing(d)).length;
    chip.classList.toggle('chip-quiet', !n);
    chip.innerHTML = n
      ? `${icon('cloud', 16)}<span>有 ${n} 張還在分享中</span>`
      : `${icon('device', 16)}<span>這天的畫只保存在這台裝置</span>`;
  };
  paintChip();
  c.every(() => { if (tickShare(el) > 0) { expireMine(); paintChip(); } }, 30_000);

  // 好友在這些貼文上留的字：先用本機快取，再向雲端更新（沒有留言就什麼都不顯示）
  const cmtExpanded = new Set(); // 展開中的留言串
  let cmtAll = [];
  const paintComments = (all) => {
    if (!c.alive) return;
    cmtAll = all;
    for (const ul of el.querySelectorAll('[data-cmts]')) {
      const mine = all.filter((x) => x.drawingId === ul.dataset.cmts);
      ul.innerHTML = threadsHtml(mine, cmtExpanded, { compact: true });
      ul.hidden = !mine.length;
    }
  };
  el.addEventListener('click', (e) => { if (toggleThread(cmtExpanded, e)) paintComments(cmtAll); });
  if (list.length || textList.length) {
    const ids = [...list, ...textList].map((d) => d.id);
    archive.commentsOfDrawings(ids).then(paintComments).catch(() => {});
    loadComments(ids, { mine: true }).then((all) => { if (!all.failed) paintComments(all); });
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !c.alive) return;
    if (b.hasAttribute('data-back')) { onBack(); return; }
    if (b.dataset.textOpen || b.dataset.textRm) {
      const t = textList.find((x) => x.id === (b.dataset.textOpen || b.dataset.textRm));
      if (!t) return;
      if (b.dataset.textOpen) openMyText(t);
      else if (await deleteText(t)) onData();
      return;
    }
    const i = Number(b.dataset.open ?? b.dataset.dl ?? b.dataset.rm ?? b.dataset.save);
    const d = list[i];
    if (!d) return;
    const fname = `art-day-${day}-${i + 1}.jpg`;
    if (b.dataset.save !== undefined) { saveDrawingsToAlbum([{ blob: d.blob, day, n: i + 1 }]); return; }
    if (b.dataset.open !== undefined) {
      openDrawingModal({
        title: `${formatDayLong(day)} ${formatTime(d.createdAt)}`,
        src: urls[i],
        alt: '我的畫',
        drawingId: d.id,
        me: state.me,
        isOwner: true,
        readOnly: !sharing(d),
        actions: commentActions(true),
        onSave: () => saveDrawingsToAlbum([{ blob: d.blob, day, n: i + 1 }]),
        onDownload: () => downloadBlob(d.blob, fname),
      });
    } else if (b.dataset.dl !== undefined) {
      downloadBlob(d.blob, fname);
    } else if (b.dataset.rm !== undefined) {
      if (!(await confirmDialog('刪除這張畫？它只存在這台裝置，刪除後就找不回來了。', { ok: '刪除', danger: true }))) return;
      try {
        await removeDrawing(d);
        toast('已刪除');
        onData();
      } catch (err) { toast(err.message || '刪除失敗', 'error'); }
    }
  });
}

// ════════════════════════════════════════════════════════════════
//  我的
// ════════════════════════════════════════════════════════════════

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const monthLabel = (m) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;

/** 「安裝到主畫面」那一列右邊的內容：依裝置與瀏覽器給不同的做法 */
function installHtml() {
  if (isStandalone()) return `<b class="ok-text">${icon('shield', 16)} 已安裝</b>`;
  if (installEvent) return `<button class="btn btn-small" data-install>${icon('mobileSave', 16)}<span>安裝</span></button>`;
  if (isIOS()) return `<button class="btn btn-small" data-install-help>${icon('mobileSave', 16)}<span>怎麼安裝</span></button>`;
  return '<span class="muted small install-hint">用瀏覽器選單的「安裝」或「加入主畫面」</span>';
}

function showInstallHelp() {
  openModal({
    title: '安裝到主畫面',
    className: 'modal-small',
    content: `<ol class="steps">
        <li>用 <b>Safari</b> 打開這個網站，點畫面下方（或右上角）的 <b>分享</b> 按鈕。</li>
        <li>往下找到 <b>加入主畫面</b>，點下去。</li>
        <li>按右上角的 <b>新增</b>。之後就像 App 一樣，從主畫面打開。</li>
      </ol>
      <p class="muted small">安裝後，iPhone 比較不會清掉你的畫。記得也要用「存到相簿」另外留一份。</p>
      <div class="modal-foot"><button class="btn btn-primary" data-close>知道了</button></div>`,
  });
}

/**
 * 「全部存到相簿」：依序存一批一批。手機上用分享表（每批最多 10 張、每批要點一下，這是瀏覽器的規定）；
 * 電腦或不能分享檔案的瀏覽器，一次下載全部。
 */
const ALBUM_BATCH = 10;
function openAlbumSaver(items) {
  const total = items.length;
  const makeFiles = (list) => list.map((i) => toFile(i.blob, albumName(i.day, i.n, i.blob.type || 'image/jpeg')));
  const shareMode = isMobileDevice() && canShareFiles(makeFiles(items.slice(0, 1)));
  const batches = Math.ceil(total / ALBUM_BATCH);
  let done = 0;
  let batch = 0;
  let running = false;

  const m = openModal({
    title: '全部存到相簿',
    className: 'modal-small',
    content: `<div class="stack album-saver">
      <p class="album-count"><b data-done>0</b> / ${total} 張</p>
      <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="0"><i data-bar></i></div>
      <p class="muted small" data-hint></p>
      <div class="modal-foot"><button class="btn" data-close>關閉</button><button class="btn btn-primary" data-go></button></div>
    </div>`,
  });
  const go = $('[data-go]', m.body);
  const bar = $('[data-bar]', m.body);
  const hint = $('[data-hint]', m.body);
  const paint = () => {
    $('[data-done]', m.body).textContent = String(done);
    bar.style.width = `${(done / total) * 100}%`;
    $('.progress', m.body).setAttribute('aria-valuenow', String(done));
    if (done >= total) {
      go.innerHTML = '<span>完成</span>';
      hint.textContent = shareMode ? '每一批在分享表選「儲存影像」（iPhone）或「相簿」（Android）。' : '已全部下載。';
    } else if (shareMode) {
      const n = Math.min(ALBUM_BATCH, total - done);
      go.innerHTML = `<span>${batch === 0 ? '開始' : '下一批'}：存 ${n} 張</span>`;
      hint.textContent = `第 ${batch + 1} / ${batches} 批。點按鈕會開啟分享表，iPhone 選「儲存影像」，Android 選「相簿」或「照片」。`;
    } else {
      go.innerHTML = `<span>下載全部 ${total} 張</span>`;
      hint.textContent = '會一張一張下載到「下載」資料夾（瀏覽器可能會問你是否允許下載多個檔案）。';
    }
  };
  paint();

  go.addEventListener('click', () => {
    if (running) return;
    if (done >= total) { m.close(true); return; }
    if (shareMode) {
      // 直接在點擊裡開分享表（前面沒有 await）
      const list = items.slice(done, done + ALBUM_BATCH);
      running = true;
      go.disabled = true;
      saveToAlbum(makeFiles(list)).then((r) => {
        if (r !== 'cancelled') { done += list.length; batch++; }
        running = false;
        go.disabled = false;
        paint();
      });
    } else {
      running = true;
      go.disabled = true;
      downloadFiles(makeFiles(items), (n) => { done = n; paint(); }).then(() => {
        running = false;
        go.disabled = false;
        paint();
        toast(`已下載 ${total} 張`);
      });
    }
  });
}

async function viewMe(el, c) {
  const me = state.me;
  const [act, est, persisted, recovery, notifs, pendingMeta] = await Promise.all([
    archive.activity(me.id),
    navigator.storage?.estimate?.().catch(() => null),
    navigator.storage?.persisted?.().catch(() => false),
    state.backend.recoveryStatus().catch((e) => { console.warn(e); return { supported: false }; }),
    // 通知（戳、回覆）：功能還沒開（schema.sql 沒更新）或暫時查不到，就當作沒有
    state.notifOk === false ? [] : state.backend.listNotifications(100).catch((e) => {
      if (e?.code === 'FEATURE_UNSUPPORTED') state.notifOk = false; else console.warn(e);
      return [];
    }),
    pending.getPendingMeta(),
  ]);
  if (!c.alive) return;
  const streak = streakOf(act.drawingDays, state.today);
  const link = inviteLink(me.username);
  const autoOn = getAutoSave(me.id);

  el.innerHTML = `
    <section class="card profile-card">
      <button class="avatar-edit" data-avatar aria-label="更換大頭貼">
        ${avatar(me, 72)}
        <span class="avatar-edit-badge" aria-hidden="true">${icon('image', 14)}</span>
      </button>
      <div class="profile-main">
        <h1>${esc(me.displayName)}${gemSlot(me.id, 'lg')}</h1>
        <p class="muted">@${esc(me.username)}</p>
      </div>
      <div class="profile-actions">
        <button class="btn btn-small" data-avatar>${icon('image', 16)}<span>更換大頭貼</span></button>
        ${framesOn() ? `<button class="btn btn-small" data-frame>${icon('sparkle', 16)}<span>更換外框</span></button>` : ''}
        <button class="btn btn-small" data-edit-name>${icon('pen', 16)}<span>修改暱稱</span></button>
        ${me.avatar ? `<button class="btn btn-small btn-ghost" data-avatar-remove>移除大頭貼</button>` : ''}
      </div>
      <input type="file" id="avatar-input" accept="image/*" hidden>
    </section>

    <div id="notif-slot" class="notif-slot"></div>

    <div class="hearts-line" data-hearts-line hidden></div>
    <div class="streak-line" data-streak-line hidden></div>

    <div class="stats">
      <div class="stat"><b>${act.drawingDays.size}</b><span>畫畫的日子</span></div>
      <div class="stat"><b>${act.drawingCount}</b><span>張作品</span></div>
      <div class="stat"><b>${streak}</b><span>連續天數</span></div>
    </div>

    <section class="section">
      <h2>邀請朋友</h2>
      <div class="card link-card">
        <code class="link-text">${esc(link)}</code>
        <button class="btn btn-small" data-copy>${icon('copy', 16)}<span>複製</span></button>
      </div>
    </section>

    ${typeof me.sharePublic === 'boolean' && !state.recoOff ? `<section class="section">
      <h2>推薦</h2>
      <div class="card stack">
        ${shareSwitchHtml(me.sharePublic, 'data-share-public')}
        <p class="field-hint">只有 24 小時內的畫與文字會被看到，時間到就消失；對方只能看，不能留言。關閉後，不是好友的人就看不到你的畫了。</p>
      </div>
    </section>` : ''}

    <section class="section">
      <h2>密碼</h2>
      <div class="card stack">
        <p>登入後改密碼不用輸入舊密碼。如果你拿到的是管理員幫你重設的臨時密碼，請在這裡改成自己的。</p>
        <div class="btn-row"><button class="btn" data-change-password>${icon('shield', 18)}<span>修改密碼</span></button></div>
      </div>
    </section>

    ${recovery.supported ? `<section class="section" data-recovery>
      <h2>忘記密碼的問題</h2>
      <div class="card stack">
        <p>沒有綁定信箱，所以忘記密碼時要靠「最喜歡的動物」和「畢業的國小」兩個問題重設。兩題都答對才行，答案已加密，不會顯示給任何人。</p>
        <div class="kv"><span>目前狀態</span>
          ${recovery.hasAnswers ? `<b class="ok-text">${icon('shield', 16)} 已設定</b>` : '<b class="muted">尚未設定</b>'}</div>
        ${recovery.hasAnswers && recovery.updatedAt ? `<div class="kv"><span>上次更新</span><b>${esc(new Date(recovery.updatedAt).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }))}</b></div>` : ''}
        <div class="btn-row">
          <button class="btn ${recovery.hasAnswers ? '' : 'btn-primary'}" data-recovery-set>${recovery.hasAnswers ? '修改' : '設定'}</button>
          ${recovery.hasAnswers ? '<button class="btn" data-recovery-clear>移除</button>' : ''}
        </div>
      </div>
    </section>` : ''}

    <section class="section">
      <h2>存到手機</h2>
      <div class="card stack">
        <p>瀏覽器的儲存空間不算牢靠，建議把畫也存進<b>手機的相簿</b>。</p>
        <label class="switch-row">
          <span class="switch-text"><b>自動存到手機</b><span class="muted small">每次新增畫之後，自動存一份完整畫質的 JPEG</span></span>
          <input type="checkbox" role="switch" data-auto-save ${autoOn ? 'checked' : ''}><span class="switch" aria-hidden="true"></span>
        </label>
        <p class="field-hint">${isIOS()
    ? 'iPhone／iPad 不允許網站在背景直接存進「照片」，所以新增後會跳出「存到相簿」，點一下，在分享表選「儲存影像」就好。'
    : isAndroid()
      ? 'Android：新增後會自動下載一份（第一次瀏覽器可能會問你是否「允許」自動下載），相簿通常看得到「Download」資料夾。'
      : '電腦：新增後會自動下載到「下載」資料夾。手機上才會有「存到相簿」的分享表。'}</p>
        <div class="album-all">
          <label class="field"><span class="field-label">存到相簿的範圍</span>
            <select data-album-range>
              <option value="all">全部（${act.drawingCount} 張）</option>
              ${[...new Set([...act.drawingDays].map((d) => d.slice(0, 7)))].sort().reverse().map((m) => `<option value="${m}">${monthLabel(m)}</option>`).join('')}
            </select></label>
          <button class="btn" data-album-all ${act.drawingCount ? '' : 'disabled'}>${icon('image', 18)}<span>全部存到相簿</span></button>
        </div>
        <p class="field-hint">手機上每批最多 10 張，每一批都要點一下（這是瀏覽器的規定）。每張畫也都有自己的「存到相簿」按鈕。</p>
      </div>
    </section>

    <section class="section">
      <h2>本機保存</h2>
      <div class="card stack">
        ${pendingMeta ? `<div class="import-card" data-pending-card>
          <span class="rule-ico">${icon('upload')}</span>
          <div class="import-card-main">
            <p class="import-card-title">有一份還沒匯入的存檔${pendingMeta.username ? `（@${esc(pendingMeta.username)}）` : ''}，共 <b>${pendingMeta.drawings}</b> 張畫、<b>${(pendingMeta.notes || 0) + (pendingMeta.texts || 0)}</b> 篇文字</p>
            <div class="btn-row"><button class="btn btn-small btn-primary" data-pending-import>匯入到這個帳號</button><button class="btn btn-small btn-ghost" data-pending-discard>捨棄</button></div>
          </div></div>` : ''}
        <p>你所有的畫都保存在<b>這台裝置的瀏覽器</b>裡。清除瀏覽器資料或換手機前，記得先匯出備份。</p>
        <div class="kv"><span>目前使用空間</span><b>${est ? formatBytes(est.usage) : '—'}</b></div>
        <div class="kv kv-cache"><span data-imgcache-text>本機圖片快取：…</span><button class="btn btn-small" data-imgcache-clear hidden>清除快取</button></div>
        <p class="field-hint">好友的畫看過一次就暫存在這台裝置（隔天自動清掉），重開 App 不必再下載，節省流量。</p>
        <div class="kv"><span>防止瀏覽器自動清除</span>
          ${persisted ? `<b class="ok-text">${icon('shield', 16)} 已開啟</b>` : `<button class="btn btn-small" data-persist>${icon('shield', 16)}<span>開啟保護</span></button>`}
        </div>
        <div class="kv"><span>安裝到主畫面</span><span data-install-slot>${installHtml()}</span></div>
        <p class="field-hint save-note">iPhone／iPad 的 Safari 會在一段時間沒使用後，清掉「沒有加入主畫面」的網站資料。建議<b>安裝到主畫面</b>，並用「存到相簿」另外留一份。</p>
        <div class="btn-row">
          <button class="btn" data-export>${icon('download', 18)}<span>匯出備份</span></button>
          <button class="btn" data-import>${icon('upload', 18)}<span>匯入備份</span></button>
          <input type="file" id="import-input" accept=".json,application/json" hidden>
        </div>
      </div>
    </section>

    <section class="section">
      <h2>Art Day 的規則</h2>
      <ul class="rules compact">
        <li><span class="rule-ico">${icon('users')}</span><div><b>加好友</b><span>互相成為好友，就能看到對方 24 小時內畫的圖和文字。</span></div></li>
        <li><span class="rule-ico">${icon('hourglass')}</span><div><b>只有 24 小時</b><span>好友只看得到你發佈後 24 小時內的畫，時間到就看不到了。</span></div></li>
        <li><span class="rule-ico">${icon('cloud')}</span><div><b>雲端只放 24 小時</b><span>每張畫會上傳一份到雲端，從上傳起 24 小時後自動刪除，節省空間；你手機裡的原圖不會消失。</span></div></li>
        <li><span class="rule-ico">${icon('device')}</span><div><b>畫留在身邊</b><span>每一張都永久存在你的裝置，在「日曆」裡隨時翻看。</span></div></li>
      </ul>
    </section>

    <button class="btn btn-ghost btn-block logout" data-logout>${icon('logout', 18)}<span>登出</span></button>
    <p class="foot muted small">${isDemo() ? '示範模式 · 資料只存在這台裝置' : '雲端模式 · Supabase'} · Art Day</p>`;

  const importInput = $('#import-input', el);
  const avatarInput = $('#avatar-input', el);

  mountNotifications($('#notif-slot', el), c, notifs);

  // 「❤ 收到 N 顆愛心 · 可用 M 顆」：只有自己看得到
  loadMyHearts().then((h) => {
    const line = $('[data-hearts-line]', el);
    if (!h || !c.alive || !line) return;
    line.innerHTML = heartsLineHtml(h);
    line.hidden = false;
  });

  // 「連續畫畫 N 天 · 最佳 M 天」（寶石）：資料庫還沒更新就不顯示
  refreshMyStreak({ quiet: true }).then((r) => {
    const line = $('[data-streak-line]', el);
    if (!r || !c.alive || !line) return;
    line.innerHTML = streakLineHtml(r);
    line.hidden = false;
  });

  // 本機圖片快取（別人的畫）：顯示張數與大小，可以手動清除
  const cacheText = $('[data-imgcache-text]', el);
  const cacheClear = $('[data-imgcache-clear]', el);
  const showCache = async () => {
    const st = await imgCache.stats();
    if (!c.alive) return;
    cacheText.textContent = st.unavailable ? '本機圖片快取：無法使用' : `本機圖片快取：${st.count} 張 / ${(st.bytes / 1024 / 1024).toFixed(1)} MB`;
    cacheClear.hidden = !st.count;
  };
  showCache();
  cacheClear.addEventListener('click', async () => {
    setBusy(cacheClear, true);
    await (state.backend.clearImageCache ? state.backend.clearImageCache() : imgCache.clear());
    setBusy(cacheClear, false);
    toast('已清除圖片快取');
    showCache();
  });

  // 安裝按鈕：beforeinstallprompt 可能在頁面打開之後才來，來了就更新
  const installSlot = $('[data-install-slot]', el);
  const refreshInstall = () => { if (c.alive && installSlot.isConnected) installSlot.innerHTML = installHtml(); };
  installWatchers.add(refreshInstall);
  c.onDispose(() => installWatchers.delete(refreshInstall));

  el.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-auto-save]')) {
      setAutoSave(me.id, t.checked);
      toast(t.checked ? (isIOS() ? '已開啟：新增畫之後會提示你存到相簿' : '已開啟：新增畫之後會自動存到手機') : '已關閉自動存到手機');
    } else if (t.matches('[data-share-public]')) {
      t.disabled = true;
      try {
        state.me = await state.backend.updateProfile({ sharePublic: t.checked });
        markRecoCardSeen();
        toast(t.checked ? '已加入推薦：非好友也能看到你 24 小時內的畫' : '已關閉推薦');
      } catch (err) {
        console.warn(err);
        t.checked = !t.checked; // 沒存成功：開關退回去
        toast(err.message || '設定失敗', 'error');
      }
      t.disabled = false;
    }
  });

  avatarInput.addEventListener('change', async () => {
    const file = avatarInput.files[0];
    avatarInput.value = '';
    if (!file) return;
    try {
      const url = await makeAvatar(file);
      state.me = await state.backend.updateProfile({ avatar: url });
      toast('已更新大頭貼');
      render();
    } catch (err) { avatarError(err); }
  });

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-frame')) {
      openFramePicker();
    } else if (b.hasAttribute('data-avatar')) {
      avatarInput.click();
    } else if (b.hasAttribute('data-avatar-remove')) {
      setBusy(b, true);
      try {
        state.me = await state.backend.updateProfile({ avatar: null });
        toast('已移除大頭貼');
        render();
      } catch (err) { setBusy(b, false); avatarError(err); }
    } else if (b.hasAttribute('data-copy')) {
      if (await copyText(link)) toast('邀請連結已複製');
    } else if (b.hasAttribute('data-edit-name')) {
      editName();
    } else if (b.hasAttribute('data-recovery-set')) {
      editRecovery(recovery.hasAnswers);
    } else if (b.hasAttribute('data-recovery-clear')) {
      if (!(await confirmDialog('移除後，忘記密碼就無法自己重設，只能請網站管理員幫忙。確定要移除嗎？', { title: '移除忘記密碼的問題', ok: '移除', danger: true }))) return;
      try {
        await state.backend.clearRecoveryAnswers();
        toast('已移除');
        render();
      } catch (err) { toast(err.message || '移除失敗', 'error'); }
    } else if (b.hasAttribute('data-change-password')) {
      changePassword();
    } else if (b.hasAttribute('data-pending-import')) {
      setBusy(b, true, '匯入中…');
      await runPendingImport(me);
      render();
    } else if (b.hasAttribute('data-pending-discard')) {
      if (!(await confirmDialog('捨棄後，這份存檔就不會被匯入了（檔案本身還在你的手機或電腦裡）。', { title: '捨棄存檔', ok: '捨棄', danger: true }))) return;
      await pending.clearPending();
      toast('已捨棄這份存檔');
      render();
    } else if (b.hasAttribute('data-install')) {
      const ev = installEvent;
      if (!ev) return;
      installEvent = null; // 一個事件只能用一次
      try {
        await ev.prompt();
        const choice = await ev.userChoice;
        if (choice?.outcome === 'accepted') toast('已安裝，可以從主畫面打開');
      } catch (err) { console.warn(err); }
      refreshInstall();
    } else if (b.hasAttribute('data-install-help')) {
      showInstallHelp();
    } else if (b.hasAttribute('data-album-all')) {
      const range = $('[data-album-range]', el).value;
      setBusy(b, true, '準備中…');
      try {
        const from = range === 'all' ? '0000-00-00' : `${range}-01`;
        const to = range === 'all' ? '9999-99-99' : `${range}-31`;
        const list = (await archive.drawingsInRange(me.id, from, to))
          .sort((x, y) => x.day.localeCompare(y.day) || x.createdAt - y.createdAt);
        const perDay = new Map();
        const items = list.map((d) => {
          const n = (perDay.get(d.day) || 0) + 1;
          perDay.set(d.day, n);
          return { blob: d.blob, day: d.day, n };
        });
        setBusy(b, false);
        if (!items.length) toast('這個範圍沒有畫');
        else openAlbumSaver(items);
      } catch (err) { setBusy(b, false); toast(err.message || '讀取失敗', 'error'); }
    } else if (b.hasAttribute('data-persist')) {
      const ok = await navigator.storage?.persist?.().catch(() => false);
      toast(ok ? '已開啟保護，瀏覽器不會自動清除你的畫' : '瀏覽器沒有同意。把網站加到主畫面，或常常使用，通常就會允許', ok ? '' : 'error');
      if (ok) render();
    } else if (b.hasAttribute('data-export')) {
      setBusy(b, true, '準備中…');
      try {
        const data = await archive.exportArchive(me);
        downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), `art-day-${me.username}-${state.today}.json`);
        const nText = data.drawings.filter((d) => d.kind === 'text').length;
        toast(`已匯出 ${data.drawings.length - nText} 張畫${nText ? `、${nText} 則文字貼文` : ''}`);
      } catch (err) { toast(err.message || '匯出失敗', 'error'); }
      setBusy(b, false);
    } else if (b.hasAttribute('data-import')) {
      importInput.click();
    } else if (b.hasAttribute('data-logout')) {
      await state.backend.signOut();
      state.me = null;
      state.maintainedDay = null;
      state.extrasFor = null;
      state.incoming = 0;
      badgeAt = 0;
      location.hash = '';
      render();
    }
  });

  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    importInput.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const { added, texts: addedTexts } = await archive.importArchive(me.id, data, { makeThumb, dataURLToBlob });
      toast(added || addedTexts ? `已匯入 ${[added && `${added} 張畫`, addedTexts && `${addedTexts} 則文字貼文`].filter(Boolean).join('、')}` : '沒有新的內容需要匯入');
      render();
    } catch (err) {
      toast(err instanceof SyntaxError ? '檔案格式不正確' : (err.message || '匯入失敗'), 'error');
    }
  });
}

function avatarError(err) {
  console.warn(err);
  if (err?.code === 'AVATAR_UNSUPPORTED') {
    openModal({
      title: '大頭貼功能還沒開啟',
      className: 'modal-small',
      content: `<p class="confirm-text">雲端資料庫還沒有大頭貼的欄位。請網站管理員到 Supabase 的 SQL Editor，把最新的 <code>supabase/schema.sql</code> 整份再執行一次（可重複執行，不會刪掉資料），就能使用了。</p>
        <div class="modal-foot"><button class="btn btn-primary" data-close>知道了</button></div>`,
    });
  } else {
    toast(err?.message || '大頭貼更新失敗', 'error');
  }
}

function editRecovery(isSet) {
  const m = openModal({
    title: isSet ? '修改忘記密碼的問題' : '設定忘記密碼的問題',
    className: 'modal-small',
    content: `<form class="stack" id="recovery-form" novalidate>
      <p class="muted small">${isSet ? '修改時要重新選擇兩個答案。' : ''}忘記密碼時，兩題都答對才能重設。答案經過加密，不會顯示給任何人。</p>
      ${recoveryFieldsHtml()}
      <p class="form-error" role="alert" hidden></p>
      <div class="modal-foot"><button type="button" class="btn" data-close>取消</button><button class="btn btn-primary" type="submit">儲存</button></div>
    </form>`,
  });
  const form = $('#recovery-form', m.body);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const { animal, school } = Object.fromEntries(new FormData(form));
    const bad = checkRecoveryInput(animal, school);
    err.hidden = !bad; err.textContent = bad;
    if (bad) return;
    const btn = $('button[type="submit"]', form);
    setBusy(btn, true, '儲存中…');
    try {
      await state.backend.setRecoveryAnswers(animal, school);
      claimFrames(); // 白外框
      m.close(true);
      toast('已儲存忘記密碼的問題');
      render();
    } catch (ex) {
      setBusy(btn, false);
      err.textContent = ex.message || '儲存失敗';
      err.hidden = false;
    }
  });
}

function changePassword() {
  const m = openModal({
    title: '修改密碼',
    className: 'modal-small',
    content: `<form class="stack" id="password-form" novalidate>
      <p class="muted small">不需要輸入舊密碼。改好後，目前的登入狀態會保留。</p>
      <label class="field"><span class="field-label">新密碼</span>
        <input name="newPassword" type="password" autocomplete="new-password" minlength="6" required placeholder="至少 6 個字元" autofocus></label>
      <label class="field"><span class="field-label">再輸入一次新密碼</span>
        <input name="confirm" type="password" autocomplete="new-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="modal-foot"><button type="button" class="btn" data-close>取消</button><button class="btn btn-primary" type="submit">更新密碼</button></div>
    </form>`,
  });
  const form = $('#password-form', m.body);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const { newPassword, confirm } = Object.fromEntries(new FormData(form));
    const bad = newPassword.length < 6 ? '新密碼至少需要 6 個字元' : newPassword !== confirm ? '兩次輸入的新密碼不一樣' : '';
    err.hidden = !bad; err.textContent = bad;
    if (bad) return;
    const btn = $('button[type="submit"]', form);
    setBusy(btn, true, '更新中…');
    try {
      await state.backend.changePassword(newPassword);
      m.close(true);
      toast('已更新密碼');
    } catch (ex) {
      console.warn(ex);
      setBusy(btn, false);
      err.textContent = ex.message || '更新失敗，請再試一次';
      err.hidden = false;
    }
  });
}

function editName() {
  const m = openModal({
    title: '修改暱稱',
    className: 'modal-small',
    content: `<form class="stack" id="name-form">
      <label class="field"><span class="field-label">暱稱</span>
        <input name="displayName" maxlength="30" required value="${esc(state.me.displayName)}" autofocus></label>
      <div class="modal-foot"><button type="button" class="btn" data-close>取消</button><button class="btn btn-primary" type="submit">儲存</button></div>
    </form>`,
  });
  $('#name-form', m.body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = e.target.elements.displayName.value.trim();
    if (!name) return;
    const btn = $('button[type="submit"]', e.target);
    setBusy(btn, true, '儲存中…');
    try {
      state.me = await state.backend.updateProfile({ displayName: name });
      m.close(true);
      toast('已更新暱稱');
      render();
    } catch (err) {
      setBusy(btn, false);
      toast(err.message || '更新失敗', 'error');
    }
  });
}

boot();

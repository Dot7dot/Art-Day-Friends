// 更新公告：每次對使用者有影響的更新，都要在 CHANGELOG 的「最上面」加一筆（下一個版本號、日期、重點）。
// 版本號就是這份清單的順序：第 N 版 = 清單裡由舊到新的第 N 筆。
// 加了新的一筆之後，每台裝置第一次打開 App 時會自動跳出「系統更新：第 N 版」的小視窗，首頁的「更新公告」也會顯示它。
// 請同時把 sw.js 的 VERSION 加一（見專案根目錄的 CLAUDE.md）。

import { icon } from './icons.js';
import { esc, openModal } from './ui.js';

/** 由新到舊。version 是整數；date 是 YYYY-MM-DD；items 是給使用者看的白話重點（純文字，顯示時會跳脫）。 */
export const CHANGELOG = [
  {
    version: 13, date: '2026-12-15',
    items: [
      '新增第四個分頁「二創區」：大家把自己的作品貼在這裡，讓別人拿去二創，不用是好友也看得到',
      '在二創區按右下角的「＋」，就能上傳自己的原創作品（拍照、上傳圖片或隨手畫都可以，還能寫一句說明）；原創作品會保留 7 天',
      '點進別人的作品，按「＋ 二創這張」，就能貼上你針對它的二創；二創作品會跟著原創一起消失，每人 24 小時最多二創 10 次',
      '有人二創了你的作品，「我的」會通知你，點一下就能看；你也可以刪掉貼在自己作品下面的二創',
      '第一次進二創區會有簡單的新手引導，畫面暗暗的、亮亮地告訴你每個按鈕怎麼用；想再看一次，按規則旁邊的「看教學」',
      '你貼過的作品也會存在這台裝置的「我的存檔」，過期了還看得到',
    ],
  },
  {
    version: 12, date: '2026-12-15',
    items: [
      '新增「聖誕」主題：紅色的頂部列、閃爍的小彩燈、慢慢飄下的雪花，還有綠色和金色的小裝飾',
      '這次更新之後，大家都先套用聖誕主題；想換回去，按右上角的「更換主題」，就能選經典、Chroma 或聖誕',
      '「更換主題」現在會跳出一個小選單，每個主題都有小預覽，目前用的會打勾',
      '打氣區變成首頁的「打氣跑馬燈」：大家的打氣會一直從右往左跑，每句後面都有「— by 暱稱」；點一下就能打開打氣區留言、修改或刪除',
      '「我的」裡的回覆通知會直接顯示對方回覆的完整內容，也會帶出你原本的那則留言，點一下就能打開那則貼文',
    ],
  },
  {
    version: 11, date: '2026-12-03',
    items: [
      '新增「更換主題」按鈕（在右上角）：一鍵換成深色的 Chroma 主題',
      'Chroma 主題是深色背景加上流動的紫、綠、珊瑚紅漸層光暈，還有細細的顆粒質感',
      '所有畫面都有 Chroma 版本：首頁、日曆、我的、留言、設定都看得清楚',
      '再按一次就能換回原本的經典主題；選擇會記在這台裝置上，下次打開還是一樣',
    ],
  },
  {
    version: 10, date: '2026-12-01',
    items: [
      '新增「連勝寶石」：連續幾天都上傳圖片，名字旁邊就會亮起一顆小寶石，上面的數字是連續天數',
      '寶石會隨著天數換顏色：紅寶石、紫水晶、藍寶石、祖母綠、黃金、鑽石，100 天以上是彩虹寶石',
      '7 款「寶石連勝」頭像外框：連續畫畫 1、5、10、20、30、50、100 天就能解鎖，斷掉連勝也不會失去',
      '「我的」會顯示目前連勝和最佳紀錄；今天還沒畫時，日曆會提醒你維持連勝',
      '留言回覆改成像 Instagram 的留言串：回覆收在留言下面，點「查看 N 則回覆」展開',
      '「戳好友」的圖示換成伸出食指的小手',
    ],
  },
  {
    version: 9, date: '2026-11-29',
    items: [
      '「我的」把個人資訊放到最上面，通知移到它的下面',
      '通知先顯示最近 3 則，可以展開看本週（7 天內）全部，也能再收合',
      '文字貼文和圖片貼文分開發布：＋ 按鈕多了「發布文字」，文字貼文一樣分享 24 小時',
      '文字貼文也可以讓好友留言、回覆和按愛心；自己的文字貼文可以修改、刪除',
      '日曆的「今日記錄」換成「文字貼文」區；以前寫的記錄還是看得到',
      '新增「更新公告」，每次更新都會在這裡告訴你改了什麼',
    ],
  },
  {
    version: 8, date: '2026-11-27',
    items: [
      '可以在好友的畫上按愛心，收到的愛心只有你自己看得到',
      '20 款頭像外框：用愛心購買，或完成成就免費解鎖（到「我的」→「更換外框」）',
      '王冠外框改版成閃亮的金色小冠',
      '新增新功能介紹',
    ],
  },
  {
    version: 7, date: '2026-11-25',
    items: [
      '每張畫從上傳起分享 24 小時（不再是只到午夜）',
    ],
  },
  {
    version: 6, date: '2026-11-23',
    items: [
      '節省流量：好友的畫會暫存在手機、雲端改存壓縮過的小圖、圖片捲到才載入',
    ],
  },
  {
    version: 5, date: '2026-11-22',
    items: [
      '新增「許願池」，想要的新功能寫在這裡',
      '新增「打氣區」，大家互相留一句打氣的話',
      '留言可以回覆，被回覆時會收到通知',
      '可以戳好友，督促他今天畫圖',
      '新增注意事項與點點實驗室的 IG 連結',
      '舊的信箱帳號改用使用者 ID 登入；管理者可以幫忙救回帳號、重設密碼',
      '登入畫面可以先匯入備份存檔',
    ],
  },
  {
    version: 4, date: '2026-11-19',
    items: [
      '可以把畫存到手機相簿，也能把 Art Day 安裝到主畫面',
      '新增推薦貼文：同意公開分享的人，非好友也看得到他 24 小時內的貼文',
    ],
  },
  {
    version: 3, date: '2026-11-18',
    items: [
      '忘記密碼可以用兩個問題自己重設',
      '好友動態變成首頁，新增右下角的 ＋ 按鈕，可以設定大頭貼',
      '「今天」和「日曆」合併在同一頁',
      '可以直接拍照，自己的貼文也會顯示在首頁',
    ],
  },
  {
    version: 2, date: '2026-11-17',
    items: [
      '註冊不需要信箱，只要使用者 ID 和密碼',
      '好友可以在你的畫上留言',
      '推薦你可能認識的好友',
    ],
  },
  {
    version: 1, date: '2026-11-16',
    items: [
      'Art Day 初版上線：每天畫一張，好友只看得到當天的畫',
      '你的畫都存在自己的手機，變成一本日曆',
      '示範模式，不用任何設定就能體驗；也已經可以連接雲端和朋友真正分享',
    ],
  },
];

export const LATEST = CHANGELOG[0];
export const latestVersion = () => LATEST.version;

const dateLabel = (d) => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;
export const versionLabel = (r) => `第 ${r.version} 版`;
export const releaseItemsHtml = (r) => `<ul class="cl-items">${r.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;

/** 更新公告視窗：最新一版展開在最上面，舊的版本收合成清單（點開才看） */
export function openChangelog() {
  const [latest, ...older] = CHANGELOG;
  const m = openModal({
    title: '更新公告',
    className: 'modal-changelog',
    content: `<article class="cl-latest">
        <header class="cl-head"><span class="cl-ver">${esc(versionLabel(latest))}</span><span class="tag tag-small">最新</span><span class="muted small cl-date">${esc(dateLabel(latest.date))}</span></header>
        ${releaseItemsHtml(latest)}
      </article>
      ${older.length ? `<h4 class="cl-older-title">之前的更新</h4>
      <div class="cl-older">${older.map((r) => `<details class="cl-old">
        <summary><span class="cl-ver">${esc(versionLabel(r))}</span><span class="muted small">${esc(dateLabel(r.date))}</span>${icon('right', 16)}</summary>
        ${releaseItemsHtml(r)}
      </details>`).join('')}</div>` : ''}`,
  });
  return m;
}

// ── 系統更新小視窗：更新後第一次打開，每台裝置一次 ──

const SEEN_KEY = 'artday.update.seen';       // 這台裝置看過的最新版本號
const LEGACY_HEARTS_KEY = 'artday.whatsnew.v-hearts-frames'; // 舊的「愛心與外框介紹」：看過的人等於已經看過第 8 版
const LEGACY_VERSION = 8;

export function lastSeenVersion() {
  try {
    const n = Number(localStorage.getItem(SEEN_KEY));
    if (Number.isInteger(n) && n > 0) return n;
    if (localStorage.getItem(LEGACY_HEARTS_KEY)) return LEGACY_VERSION;
  } catch { /* 存取不了就當作沒看過 */ }
  return 0;
}

export function markUpdateSeen(v = LATEST.version) {
  try { localStorage.setItem(SEEN_KEY, String(v)); } catch { /* 存不了就算了 */ }
}

/**
 * 有新版本還沒看過就跳出小視窗（每台裝置每個版本一次）。回傳 Promise，視窗關掉後才完成，方便和其他提示排隊。
 * 新註冊的使用者不會看到（註冊完成時呼叫 markUpdateSeen）。
 */
export function showUpdateNotice() {
  if (lastSeenVersion() >= LATEST.version) return Promise.resolve();
  markUpdateSeen(); // 一打開就算看過：不管怎麼關掉，都不會再跳
  return new Promise((resolve) => {
    let more = false;
    const m = openModal({
      title: `系統更新：${versionLabel(LATEST)}`,
      className: 'modal-small update-modal',
      onClose: () => { resolve(); if (more) openChangelog(); },
      content: `<div class="update-notice">
        <p class="muted small">${esc(dateLabel(LATEST.date))}</p>
        ${releaseItemsHtml(LATEST)}
        <div class="modal-foot">
          <button class="btn btn-ghost" data-all>看全部更新</button>
          <button class="btn btn-primary" data-close autofocus>知道了</button>
        </div></div>`,
    });
    m.body.querySelector('[data-all]').addEventListener('click', () => { more = true; m.close(true); });
  });
}

// 本機示範模式：不需要任何伺服器。
// 帳號、好友與「共用雲端」都模擬在這台裝置的瀏覽器裡，並附上幾位示範好友。
// 規則與真正的雲端版一致：每張畫從上傳起分享 24 小時，時間到就從「雲端」移除。

import { openDB, promisify, run } from './idb.js';
import { dayKey, parseDay, addDays, streakStats, SHARE_MS } from './dates.js';
import { demoArt } from './demo-art.js';
import { dataURLToBlob } from './imaging.js';
import { recoverySecret, MAX_FAILED_ATTEMPTS } from './recovery.js';
import { FRAMES, getFrame } from './frames.js';
import { GEM_TIERS } from './gems.js';

const K_USERS = 'artday.demo.users';
const K_SESSION = 'artday.demo.session';
const K_FRIENDS = 'artday.demo.friendships';
const K_RECOVERY_FAILS = 'artday.demo.recoveryFails'; // { 使用者id: [答錯的時間（毫秒）] }
const K_CANNED = 'artday.demo.cannedComments'; // 示範好友已經留過言的畫（每張只留一次）
const K_NOTIFS = 'artday.demo.notifications'; // 通知（有人回覆、有人戳）
const K_WISHES = 'artday.demo.wishes'; // 許願池（只存在這台裝置）
const K_CHEERS = 'artday.demo.cheers'; // 打氣區（只存在這台裝置，保留 3 天）
const K_CHEERS_SEEDED = 'artday.demo.cheersSeeded';
const K_POKE_LOG = 'artday.demo.pokeLog'; // 戳的紀錄（頻率限制用，收件人刪通知也不影響）
const K_HEARTS = 'artday.demo.hearts';       // [{ drawingId, owner, liker, createdAt }]（永久保留，和雲端一樣）
const K_FRAME_UNLOCKS = 'artday.demo.frameUnlocks'; // [{ user, frame, source, at }]
const K_ACTIVITY = 'artday.demo.activity';   // [{ user, kind, day }]
const K_POKE_DAY = 'artday.demo.pokeDay'; // { 使用者id: 示範好友最近一次來戳的日期 }
const K_REMIX_DONE = 'artday.demo.remixDone'; // 示範好友已經二創過的原創（每件只來一次）

const DEMO_ARTISTS = [
  {
    id: 'demo-momo', username: 'momo_draws', displayName: '桃桃', frame: 'peach', themes: [1, 2], streak: 12, // 藍寶石
    notes: ['今天用了新買的橘色代針筆，線條好順。', '下午的光很好，畫了窗邊的植物。', '只畫了十分鐘，但很開心。', '試著不打草稿直接畫！'],
    posts: () => true,
    texts: ['今天的小發現：把水彩紙先噴濕，顏色會自己慢慢散開，好療癒。', '想畫畫的時候，先泡杯茶，畫面就會慢慢出現。'],
    postsText: () => true,
  },
  {
    id: 'demo-ashu', username: 'ashu_sketch', displayName: '阿樹', frame: 'waves', themes: [0, 3], streak: 7, // 紫水晶
    notes: ['通勤時的速寫。', '今天的主題：圓形。', '畫畫是今天最安靜的時刻。', '顏色亂配也很可愛。'],
    posts: () => true,
    texts: ['今天沒有畫，只想跟大家說：慢慢來，比較快。', '找到一支超好用的筆，晚點拍給你們看！'],
    postsText: (day) => Number(day.slice(-2)) % 2 === 1,
  },
  {
    id: 'demo-lin', username: 'lin_doodle', displayName: '小林', themes: [3, 2], streak: 3, streakEnds: 1, // 紅寶石（昨天為止：還撐著）
    notes: ['補畫昨天想到的點子。', '今天畫得很慢，但很喜歡。'],
    posts: (day) => Number(day.slice(-2)) % 2 === 0,
    texts: ['今天畫得很慢，但很喜歡。'],
    postsText: () => false,
  },
  {
    id: 'demo-nana', username: 'nana_paint', displayName: '娜娜', frame: 'purple', themes: [2, 1], streak: 25, // 祖母綠
    notes: ['今天試了水彩暈染。', '用咖啡漬當底色，意外好看。', '小小的一張，慢慢畫。'],
    posts: () => true, // 每天都畫、也不會自動成為好友：用來示範「推薦貼文」
    texts: ['咖啡漬的顏色真的很溫柔，推薦給想試試看的人。'],
    postsText: (day) => Number(day.slice(-2)) % 2 === 0,
  },
  {
    id: 'demo-kai', username: 'kai_ink', displayName: '阿凱', themes: [0, 1], streak: 55, // 鑽石
    notes: ['黑色墨水加一點橘色。', '午休十分鐘塗鴉。'],
    posts: () => true,
    texts: ['午休塗鴉十分鐘，下午的精神都回來了。'],
    postsText: () => false,
  },
];

// 示範畫家彼此之間本來就是好友，這樣你加了其中一位之後，就會看到「共同好友」的推薦
const DEMO_LINKS = [
  ['demo-momo', 'demo-ashu'], ['demo-momo', 'demo-lin'], ['demo-momo', 'demo-nana'],
  ['demo-ashu', 'demo-lin'], ['demo-ashu', 'demo-nana'], ['demo-lin', 'demo-kai'],
];

const CANNED_COMMENTS = [
  '好喜歡這張的色彩！',
  '線條好有質感，今天也辛苦了～',
  '看了心情變好，謝謝你分享！',
  '這張好可愛，我要偷學一下構圖。',
  '好溫柔的畫，明天也想看到你的新作！',
];
const COMMENT_MAX = 200;
const COMMENT_CAP = 30;
const TEXT_MAX = 500;
const TEXT_CAP = 10;            // 同時分享中的文字貼文
const WISH_MAX = 500;
const WISH_CAP = 10;            // 24 小時內
const CHEER_MAX = 200;
const CHEER_CAP = 20;           // 24 小時內
const CHEER_KEEP = 3 * 864e5;   // 保留 3 天
const POKE_COOLDOWN = 12 * 36e5; // 同一對人 12 小時內只能戳一次
const NOTIF_KEEP = 30 * 864e5;
const REMIX_KEEP = 7 * 864e5;   // 二創區的原創保留 7 天
const REMIX_CAPTION_MAX = 100;
const REMIX_ORIGINAL_CAP = 3;   // 同時展示中的原創
const REMIX_PER_DAY = 10;       // 24 小時內的二創
const REMIX_DEMO_DELAY = 60_000; // 示範：貼出原創一分鐘後，會有示範畫家來二創

const read = (k, fallback) => {
  try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; }
};
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function createLocalBackend() {
  const cloud = openDB('artday-demo-cloud', 3, (d, oldVersion) => {
    if (oldVersion < 1) {
      d.createObjectStore('drawings', { keyPath: 'id' }).createIndex('byUser', 'userId');
      d.createObjectStore('notes', { keyPath: ['userId', 'day'] });
    }
    // 留言不跟著畫一起清除（和真正的雲端版一樣）
    if (oldVersion < 2) d.createObjectStore('comments', { keyPath: 'id' }).createIndex('byDrawing', 'drawingId');
    // 二創區（原創與二創共用；parentId 為空 = 原創）
    if (oldVersion < 3) {
      const r = d.createObjectStore('remix', { keyPath: 'id' });
      r.createIndex('byParent', 'parentId');
      r.createIndex('byUser', 'userId');
    }
  });

  // 確保示範好友存在
  const users = read(K_USERS, []);
  for (const a of DEMO_ARTISTS) {
    const have = users.find((u) => u.id === a.id);
    if (have && a.frame && !('frame' in have)) have.frame = a.frame;
    if (!have) users.push({ id: a.id, username: a.username, displayName: a.displayName, frame: a.frame, demo: true, createdAt: `2024-01-0${DEMO_ARTISTS.indexOf(a) + 1}T00:00:00.000Z` });
  }
  write(K_USERS, users);
  {
    const list = read(K_FRIENDS, []);
    let changed = false;
    for (const [a, b] of DEMO_LINKS) {
      if (list.some((f) => (f.requester === a && f.addressee === b) || (f.requester === b && f.addressee === a))) continue;
      list.push({ requester: a, addressee: b, status: 'accepted', createdAt: '2024-01-01T00:00:00.000Z' });
      changed = true;
    }
    if (changed) write(K_FRIENDS, list);
  }

  let me = null;
  const allUsers = () => read(K_USERS, []);
  // 推薦設定：示範畫家預設都同意公開（demo）；一般使用者預設不公開，要自己開
  const profile = (u) => u && { id: u.id, username: u.username, displayName: u.displayName, avatar: u.avatar || null, frame: u.frame || null, demo: !!u.demo, sharePublic: u.demo ? u.sharePublic !== false : !!u.sharePublic };
  const byId = (id) => profile(allUsers().find((u) => u.id === id));
  const friendships = () => read(K_FRIENDS, []);
  const nowIso = () => new Date().toISOString();

  const isText = (d) => d.kind === 'text';
  const isImage = (d) => !isText(d);

  async function ensureDemoPosts(day) {
    const n = Number(day.replaceAll('-', ''));
    for (const a of DEMO_ARTISTS) {
      const existing = await run(cloud, 'drawings', 'readonly', ({ drawings }) => promisify(drawings.index('byUser').getAll(a.id)));
      const startOfDay = parseDay(day).getTime();
      const base = Math.max(startOfDay + 60_000, Date.now() - 1000 * 60 * (40 + (n % 200)));
      const needImages = a.posts(day) && !existing.some((d) => d.day === day && isImage(d));
      const needText = a.postsText?.(day) && a.texts?.length && !existing.some((d) => d.day === day && isText(d));
      if (!needImages && !needText) continue;
      await run(cloud, ['drawings', 'notes'], 'readwrite', ({ drawings, notes }) => {
        if (needImages) {
          const count = 1 + (n % 2);
          for (let i = 0; i < count; i++) {
            drawings.put({
              id: `${a.id}-${day}-${i}`, userId: a.id, day, width: 600, height: 600,
              image: demoArt(`${a.id}:${day}:${i}`, a.themes[(n + i) % a.themes.length]),
              createdAt: new Date(base + i * 1000 * 60 * 25).toISOString(),
              expiresAt: new Date(base + i * 1000 * 60 * 25 + SHARE_MS).toISOString(), // 上傳起 24 小時
            });
          }
        }
        if (needText) {
          const at = base + 90_000 + (n % 5) * 60_000;
          drawings.put({
            id: `${a.id}-${day}-text`, userId: a.id, day, kind: 'text', body: a.texts[n % a.texts.length],
            createdAt: new Date(at).toISOString(), expiresAt: new Date(at + SHARE_MS).toISOString(),
          });
        }
      });
    }
  }

  const notifs = () => read(K_NOTIFS, []);
  const addNotif = (n) => write(K_NOTIFS, [...notifs(), { id: `n-${randomHex(8)}`, createdAt: nowIso(), readAt: null, ...n }]);

  async function purgeExpired() {
    const now = nowIso();
    write(K_NOTIFS, notifs().filter((n) => Date.now() - Date.parse(n.createdAt) < NOTIF_KEEP));
    await run(cloud, ['drawings', 'notes', 'remix'], 'readwrite', async ({ drawings, notes, remix }) => {
      const [ds, ns, rs] = await Promise.all([promisify(drawings.getAll()), promisify(notes.getAll()), promisify(remix.getAll())]);
      ds.filter((d) => d.expiresAt <= now).forEach((d) => drawings.delete(d.id));
      ns.filter((x) => x.expiresAt <= now).forEach((x) => notes.delete([x.userId, x.day]));
      rs.filter((x) => x.expiresAt <= now).forEach((x) => remix.delete(x.id));
    });
  }

  const hashStr = (str) => [...str].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) >>> 0, 7);
  const getDrawing = (id) => run(cloud, 'drawings', 'readonly', ({ drawings }) => promisify(drawings.get(id)));
  const unlocks = () => read(K_FRAME_UNLOCKS, []);
  const activity = () => read(K_ACTIVITY, []);
  const addActivity = (user, kind, day) => {
    const list = activity();
    if (list.some((a) => a.user === user && a.kind === kind && a.day === day)) return;
    write(K_ACTIVITY, [...list, { user, kind, day }]);
  };
  const taipeiDay = (t = Date.now()) => new Date(t + 8 * 36e5).toISOString().slice(0, 10); // 留言連續天數以台灣時間算（同雲端版）
  const hearts = () => read(K_HEARTS, []);
  const spentOf = (uid) => unlocks().filter((x) => x.user === uid && x.source === 'purchase').reduce((n, x) => n + (getFrame(x.frame)?.price || 0), 0);
  const heartsOf = (uid) => {
    const received = hearts().filter((h) => h.owner === uid).length;
    const spent = spentOf(uid);
    return { received, spent, available: received - spent };
  };
  // 連勝：和雲端同一套規則（streakStats）。示範畫家用固定的連勝天數產生他們的上傳日期
  const uploadDays = (uid) => {
    const art = DEMO_ARTISTS.find((a) => a.id === uid);
    if (art) {
      if (!art.streak) return [];
      const end = addDays(dayKey(), -(art.streakEnds || 0));
      return Array.from({ length: art.streak }, (_, i) => addDays(end, -i));
    }
    return activity().filter((a) => a.user === uid && a.kind === 'upload').map((a) => a.day);
  };
  const streakOfUser = (uid) => streakStats(uploadDays(uid), dayKey());
  const streak7 = (uid, kind) => {
    const days = [...new Set(activity().filter((a) => a.user === uid && a.kind === kind).map((a) => a.day))].sort();
    let run = 0;
    for (let i = 0; i < days.length; i++) {
      run = i && Date.parse(days[i]) - Date.parse(days[i - 1]) === 864e5 ? run + 1 : 1;
      if (run >= 7) return true;
    }
    return false;
  };

  /** 示範：我的好友裡的示範畫家，會陸續給我還在分享中的畫愛心（每張 1–3 顆，隔一陣子來一顆） */
  async function ensureDemoHearts(drawings) {
    const artists = DEMO_ARTISTS.filter((a) => isFriend(a.id, me.id));
    if (!artists.length) return;
    const list = hearts();
    let changed = false;
    for (const d of drawings) {
      const h = hashStr(d.id);
      const n = 1 + (h % 3);
      const order = [...artists].sort((a, b) => hashStr(a.id + d.id) - hashStr(b.id + d.id));
      const created = Date.parse(d.createdAt);
      for (let i = 0; i < Math.min(n, order.length); i++) {
        const due = created + 8000 + i * 25000 + (h % 7) * 1000; // 示範用：幾秒～一分鐘內陸續收到
        const at = Math.min(Date.now(), Date.parse(d.expiresAt));
        if (due > at) continue;
        if (list.some((x) => x.drawingId === d.id && x.liker === order[i].id)) continue;
        list.push({ drawingId: d.id, owner: me.id, liker: order[i].id, createdAt: new Date(due).toISOString() });
        changed = true;
      }
    }
    if (changed) write(K_HEARTS, list);
  }
  const myLiveDrawings = async () => {
    const now = nowIso();
    const ds = await run(cloud, 'drawings', 'readonly', ({ drawings }) => promisify(drawings.index('byUser').getAll(me.id)));
    return ds.filter((d) => d.expiresAt > now);
  };

  const isFriend = (a, b) => friendships().some((f) => f.status === 'accepted'
    && ((f.requester === a && f.addressee === b) || (f.requester === b && f.addressee === a)));
  const pubComment = (c) => ({
    id: c.id, drawingId: c.drawingId, day: c.day, body: c.body, createdAt: c.createdAt, replyTo: c.replyTo || null,
    author: byId(c.author) || { id: c.author, username: '', displayName: '已離開的朋友' },
  });
  const putCloudComment = (c) => run(cloud, 'comments', 'readwrite', ({ comments }) => promisify(comments.put(c)));

  /** 示範：我的好友裡的示範畫家，會在我今天的每張畫上各留一句話（每張只留一次） */
  async function ensureCannedComments(drawings) {
    const artists = DEMO_ARTISTS.filter((a) => isFriend(a.id, me.id));
    if (!artists.length) return;
    const done = new Set(read(K_CANNED, []));
    for (const d of drawings) {
      if (done.has(d.id)) continue;
      const h = hashStr(d.id);
      const a = artists[h % artists.length];
      done.add(d.id);
      await putCloudComment({
        id: `demo-c-${d.id}`, drawingId: d.id, drawingOwner: me.id, author: a.id, day: d.day,
        body: CANNED_COMMENTS[(h >>> 3) % CANNED_COMMENTS.length], createdAt: nowIso(),
      });
    }
    write(K_CANNED, [...done]);
  }

  const pubCheer = (c) => ({
    id: c.id, body: c.body, createdAt: c.createdAt, updatedAt: c.updatedAt || null, expiresAt: c.expiresAt,
    author: byId(c.author) || { id: c.author, username: '', displayName: '已離開的朋友' },
  });

  /** 示範：第一次打開打氣區時，示範畫家先留幾句話，板子才不會空空的（只放一次） */
  function seedCheers() {
    if (localStorage.getItem(K_CHEERS_SEEDED)) return;
    localStorage.setItem(K_CHEERS_SEEDED, '1');
    const now = Date.now();
    const mk = (author, body, agoMs) => ({
      id: `demo-ch-${author}-${agoMs}`, author, body, updatedAt: null,
      createdAt: new Date(now - agoMs).toISOString(), expiresAt: new Date(now - agoMs + CHEER_KEEP).toISOString(),
    });
    write(K_CHEERS, [
      ...read(K_CHEERS, []),
      mk('demo-momo', '今天也辛苦了，畫不出來也沒關係，休息一下再開始！', 25 * 60e3),
      mk('demo-ashu', '每天畫一點點，就是很棒的事。大家加油！', 5 * 36e5),
      mk('demo-kai', '先畫下去，線條歪歪的也很可愛。', 30 * 36e5),
    ]);
  }

  /** 示範：我的好友裡的示範畫家，每天第一次打開時會有一位來戳我（每天一次） */
  function ensureDemoPoke() {
    const day = dayKey();
    const done = read(K_POKE_DAY, {});
    if (done[me.id] === day) return;
    const artists = DEMO_ARTISTS.filter((a) => isFriend(a.id, me.id));
    if (!artists.length) return; // 還沒有示範好友：先不記，等加了好友再來戳
    done[me.id] = day;
    write(K_POKE_DAY, done);
    const a = artists[hashStr(`${me.id}:${day}`) % artists.length];
    addNotif({ recipient: me.id, actor: a.id, kind: 'poke', createdAt: new Date(Date.now() - 1000 * 60 * (3 + (hashStr(day) % 40))).toISOString() });
  }


  // ── 二創區的示範資料與規則 ──

  const allRemix = () => run(cloud, 'remix', 'readonly', ({ remix }) => promisify(remix.getAll()));
  const liveRemix = async () => { const now = nowIso(); return (await allRemix()).filter((r) => r.expiresAt > now); };
  const pubRemix = (r, counts) => ({
    id: r.id, userId: r.userId, parentId: r.parentId || null, caption: r.caption || '', width: r.width, height: r.height,
    createdAt: r.createdAt, expiresAt: r.expiresAt,
    author: byId(r.userId) || { id: r.userId, username: '', displayName: '已離開的朋友' },
    ...(counts ? { remixCount: counts.get(r.id) || 0 } : {}),
  });
  const REMIX_CAPTIONS = ['今天的靈感：圓圓的東西', '想看你們怎麼畫它', '隨手畫的小風景，歡迎二創！', '只用了橘色和黑色'];

  /** 示範：二創區裡至少有幾件示範畫家的原創（快過期、剩不到 3 件時補一批新的），還有幾件別人的二創 */
  let seedBusy = null;
  function ensureDemoRemix() {
    if (!seedBusy) seedBusy = doSeedRemix().finally(() => { seedBusy = null; });
    return seedBusy;
  }
  async function doSeedRemix() {
    const live = await liveRemix();
    if (live.filter((r) => r.demo && !r.parentId).length >= 3) return;
    const t = Date.now();
    const tag = t.toString(36);
    const make = [];
    const pick = ['demo-momo', 'demo-ashu', 'demo-nana', 'demo-kai'];
    const ago = [25 * 60e3, 5 * 36e5, 26 * 36e5, 60 * 36e5];
    pick.forEach((uid, i) => {
      const a = DEMO_ARTISTS.find((x) => x.id === uid);
      const at = t - ago[i];
      make.push({
        id: `rx-${uid}-${tag}`, userId: uid, parentId: null, demo: true, caption: REMIX_CAPTIONS[i], width: 600, height: 600,
        image: demoArt(`remix:${uid}:${tag}`, a.themes[i % a.themes.length]),
        createdAt: new Date(at).toISOString(), expiresAt: new Date(at + REMIX_KEEP).toISOString(),
      });
    });
    // 前兩件各有幾件二創
    const kids = [['demo-ashu', 'demo-lin', 'demo-kai'], ['demo-momo', 'demo-nana']];
    kids.forEach((who, i) => {
      const parent = make[i];
      who.forEach((uid, j) => {
        const at = Date.parse(parent.createdAt) + (j + 1) * 7 * 60e3;
        make.push({
          id: `rx-${uid}-${tag}-on${i}`, userId: uid, parentId: parent.id, demo: true, caption: '', width: 600, height: 600,
          image: demoArt(`remix:${uid}:${tag}:${i}`, (j + i + 1) % 4),
          createdAt: new Date(Math.min(at, t - 60e3)).toISOString(), expiresAt: parent.expiresAt,
        });
      });
    });
    await run(cloud, 'remix', 'readwrite', ({ remix }) => { make.forEach((r) => remix.put(r)); });
  }

  /** 示範：我的原創貼出一分鐘後，會有一位示範畫家來二創，並通知我（每件只來一次） */
  let remixersBusy = null; // 同時被好幾個地方呼叫時共用同一次結果（避免重複通知，也確保呼叫的人等到示範二創寫完）
  function ensureDemoRemixers() {
    if (!remixersBusy) remixersBusy = doDemoRemixers().finally(() => { remixersBusy = null; });
    return remixersBusy;
  }
  async function doDemoRemixers() {
    if (!me) return;
    const live = await liveRemix();
    const done = new Set(read(K_REMIX_DONE, []));
    const fresh = live.filter((r) => r.userId === me.id && !r.parentId && !done.has(r.id) && Date.now() - Date.parse(r.createdAt) >= REMIX_DEMO_DELAY);
    if (!fresh.length) return;
    const adds = [];
    const notes = [];
    for (const o of fresh) {
      const a = DEMO_ARTISTS[hashStr(o.id) % DEMO_ARTISTS.length];
      const at = Date.parse(o.createdAt) + REMIX_DEMO_DELAY;
      adds.push({
        id: `rx-${a.id}-on-${o.id}`, userId: a.id, parentId: o.id, demo: true, caption: '', width: 600, height: 600,
        image: demoArt(`remix:${a.id}:${o.id}`, hashStr(a.id + o.id) % 4),
        createdAt: new Date(at).toISOString(), expiresAt: o.expiresAt,
      });
      notes.push({ recipient: me.id, actor: a.id, kind: 'remix', remixId: o.id, createdAt: new Date(at).toISOString() });
    }
    // 先把二創寫進資料庫，成功了才記下「已來過」並送通知：中途離開頁面也不會留下有通知卻沒有二創的情況
    await run(cloud, 'remix', 'readwrite', ({ remix }) => { adds.forEach((r) => remix.put(r)); });
    fresh.forEach((o) => done.add(o.id));
    write(K_REMIX_DONE, [...done]);
    notes.forEach(addNotif);
  }

  const remixQuotaNow = async () => {
    const live = await liveRemix();
    const mine = live.filter((r) => r.userId === me.id);
    const dayAgo = Date.now() - 864e5;
    const allMine = (await allRemix()).filter((r) => r.userId === me.id && r.parentId && Date.parse(r.createdAt) > dayAgo);
    return { originals: mine.filter((r) => !r.parentId).length, remixes: allMine.length };
  };

  const api = {
    mode: 'local',

    async init() {
      const id = localStorage.getItem(K_SESSION);
      me = id ? byId(id) : null;
      return me;
    },

    onAuthChange() {},

    get me() { return me; },

    async usernameAvailable(username) {
      return !allUsers().some((u) => u.username === username.toLowerCase());
    },

    async signUp({ username, displayName, password, sharePublic = false }) {
      username = username.toLowerCase();
      if (!(await api.usernameAvailable(username))) throw new Error('這個使用者 ID 已經有人用了');
      const salt = randomHex(8);
      const user = { id: `u-${randomHex(8)}`, username, displayName, sharePublic: !!sharePublic, salt, hash: await sha256(`${salt}:${password}`), createdAt: nowIso() };
      write(K_USERS, [...allUsers(), user]);
      // 示範：桃桃主動送來好友邀請
      write(K_FRIENDS, [...friendships(), { requester: 'demo-momo', addressee: user.id, status: 'pending', createdAt: nowIso() }]);
      localStorage.setItem(K_SESSION, user.id);
      me = profile(user);
      return { user: me };
    },

    async signIn({ login, password }) {
      const u = allUsers().find((x) => x.username === login.trim().replace(/^@/, '').toLowerCase());
      if (!u || u.demo || u.hash !== (await sha256(`${u.salt}:${password}`))) throw new Error('使用者 ID 或密碼不正確');
      localStorage.setItem(K_SESSION, u.id);
      me = profile(u);
      return me;
    },

    async changePassword(newPassword) {
      if (newPassword.length < 6) throw new Error('新密碼至少需要 6 個字元');
      const salt = randomHex(8);
      const hash = await sha256(`${salt}:${newPassword}`);
      write(K_USERS, allUsers().map((u) => (u.id === me.id ? { ...u, salt, hash } : u)));
    },

    async signOut() {
      localStorage.removeItem(K_SESSION);
      me = null;
    },

    /** displayName、avatar（data URL，或 null 代表移除）、sharePublic 都是選填，沒給的就不動 */
    async updateProfile({ displayName, avatar, sharePublic, frame } = {}) {
      write(K_USERS, allUsers().map((u) => {
        if (u.id !== me.id) return u;
        const next = { ...u };
        if (displayName !== undefined) next.displayName = displayName;
        if (sharePublic !== undefined) next.sharePublic = !!sharePublic;
        if (frame !== undefined) {
          // 同雲端版的觸發器：只能用自己擁有的外框（或取消）
          if (frame !== null && !unlocks().some((x) => x.user === me.id && x.frame === frame)) throw new Error('這個外框還沒解鎖');
          if (frame === null) delete next.frame; else next.frame = frame;
        }
        if (avatar !== undefined) {
          if (avatar === null) delete next.avatar;
          else if (/^data:image\/(jpeg|png|webp);base64,/.test(avatar) && avatar.length <= 60000) next.avatar = avatar;
          else throw new Error('大頭貼格式不正確');
        }
        return next;
      }));
      me = byId(me.id);
      return me;
    },

    // ── 忘記密碼的問題（規則同雲端版：答案只存雜湊，24 小時內答錯 5 次就鎖住）──

    async recoveryStatus() {
      const r = allUsers().find((u) => u.id === me.id)?.recovery;
      return { supported: true, hasAnswers: !!r, updatedAt: r?.updatedAt || null };
    },

    async setRecoveryAnswers(animal, school) {
      const secret = recoverySecret(animal, school);
      if (!secret) throw new Error('答案不完整，請重新選擇');
      const salt = randomHex(8);
      const recovery = { salt, hash: await sha256(`${salt}:${secret}`), updatedAt: nowIso() };
      write(K_USERS, allUsers().map((u) => (u.id === me.id ? { ...u, recovery } : u)));
    },

    async clearRecoveryAnswers() {
      write(K_USERS, allUsers().map((u) => {
        if (u.id !== me.id) return u;
        const { recovery, ...rest } = u; // eslint-disable-line no-unused-vars
        return rest;
      }));
    },

    async recoveryAvailable(username) {
      const name = username.trim().replace(/^@/, '').toLowerCase();
      return allUsers().some((u) => u.username === name && !u.demo && u.recovery);
    },

    async resetPassword({ username, animal, school, newPassword }) {
      const name = username.trim().replace(/^@/, '').toLowerCase();
      const u = allUsers().find((x) => x.username === name && !x.demo);
      if (!u || !u.recovery) return 'wrong';
      const DAY = 864e5;
      const fails = read(K_RECOVERY_FAILS, {});
      const recent = (fails[u.id] || []).filter((t) => Date.now() - t < DAY);
      if (recent.length >= MAX_FAILED_ATTEMPTS) return 'locked';
      if (newPassword.length < 6) return 'weak_password';
      const secret = recoverySecret(animal, school);
      if (!secret || (await sha256(`${u.recovery.salt}:${secret}`)) !== u.recovery.hash) {
        fails[u.id] = [...recent, Date.now()];
        write(K_RECOVERY_FAILS, fails);
        return 'wrong';
      }
      const salt = randomHex(8);
      const hash = await sha256(`${salt}:${newPassword}`);
      write(K_USERS, allUsers().map((x) => (x.id === u.id ? { ...x, salt, hash } : x)));
      delete fails[u.id];
      write(K_RECOVERY_FAILS, fails);
      return 'ok';
    },

    async findUser(username) {
      const u = allUsers().find((x) => x.username === username.toLowerCase());
      return u && u.id !== me.id ? profile(u) : null;
    },

    async searchUsers(q) {
      q = q.toLowerCase();
      return allUsers()
        .filter((u) => u.id !== me.id && (u.username.includes(q) || u.displayName.toLowerCase().includes(q)))
        .slice(0, 20)
        .map(profile);
    },

    async listFriendships() {
      const out = { friends: [], incoming: [], outgoing: [] };
      for (const f of friendships()) {
        if (f.requester !== me.id && f.addressee !== me.id) continue;
        const other = byId(f.requester === me.id ? f.addressee : f.requester);
        if (!other) continue;
        if (f.status === 'accepted') out.friends.push(other);
        else if (f.addressee === me.id) out.incoming.push(other);
        else out.outgoing.push(other);
      }
      return out;
    },

    async sendFriendRequest(targetId) {
      const list = friendships();
      const f = list.find((x) => (x.requester === me.id && x.addressee === targetId) || (x.requester === targetId && x.addressee === me.id));
      if (f) {
        if (f.status === 'accepted') return 'already_friends';
        if (f.requester === targetId) { f.status = 'accepted'; write(K_FRIENDS, list); return 'accepted'; }
        return 'already_requested';
      }
      const target = allUsers().find((u) => u.id === targetId);
      if (!target) throw new Error('找不到這位使用者');
      // 示範好友會立刻接受邀請
      list.push({ requester: me.id, addressee: targetId, status: target.demo ? 'accepted' : 'pending', createdAt: nowIso() });
      write(K_FRIENDS, list);
      return target.demo ? 'accepted' : 'requested';
    },

    /** 推薦好友：共同好友多的在前，不夠再用最近加入的補滿（規則同雲端版 suggest_friends） */
    async suggestFriends(limit = 8) {
      const lim = Math.min(Math.max(Number(limit) || 8, 1), 20);
      const all = friendships();
      const other = (f, id) => (f.requester === id ? f.addressee : f.requester);
      const mine = new Set(all.filter((f) => f.requester === me.id || f.addressee === me.id).map((f) => other(f, me.id)));
      const myFriends = new Set(all.filter((f) => f.status === 'accepted' && (f.requester === me.id || f.addressee === me.id)).map((f) => other(f, me.id)));
      const mutual = new Map();
      for (const f of all) {
        if (f.status !== 'accepted') continue;
        for (const [x, y] of [[f.requester, f.addressee], [f.addressee, f.requester]]) {
          if (myFriends.has(x) && y !== me.id) mutual.set(y, (mutual.get(y) || 0) + 1);
        }
      }
      return allUsers()
        .filter((u) => u.id !== me.id && !mine.has(u.id))
        .map((u) => ({ u, n: mutual.get(u.id) || 0 }))
        .sort((a, b) => b.n - a.n
          || (b.u.createdAt || '').localeCompare(a.u.createdAt || '')
          || a.u.username.localeCompare(b.u.username))
        .slice(0, lim)
        .map(({ u, n }) => ({ ...profile(u), mutualCount: n }));
    },

    /**
     * 推薦貼文（規則同雲端版 recommended_posts）：同意公開、不是我、沒有任何好友關係、24 小時內有貼文（圖片或文字）。
     * 共同好友多的在前，再依最近發佈時間。回傳和 fetchFriendsToday 一樣的貼文格式，多一個 mutualCount。
     */
    async recommendedPosts(limit = 6) {
      const lim = Math.min(Math.max(Number(limit) || 6, 1), 20);
      await ensureDemoPosts(dayKey());
      const all = friendships();
      const other = (f, id) => (f.requester === id ? f.addressee : f.requester);
      const related = new Set(all.filter((f) => f.requester === me.id || f.addressee === me.id).map((f) => other(f, me.id)));
      const myFriends = new Set(all.filter((f) => f.status === 'accepted' && (f.requester === me.id || f.addressee === me.id)).map((f) => other(f, me.id)));
      const mutual = new Map();
      for (const f of all) {
        if (f.status !== 'accepted') continue;
        for (const [x, y] of [[f.requester, f.addressee], [f.addressee, f.requester]]) {
          if (myFriends.has(x) && y !== me.id) mutual.set(y, (mutual.get(y) || 0) + 1);
        }
      }
      const now = nowIso();
      const out = [];
      for (const u of allUsers()) {
        const p = profile(u);
        if (u.id === me.id || related.has(u.id) || !p.sharePublic) continue;
        const [ds, ns] = await run(cloud, ['drawings', 'notes'], 'readonly', ({ drawings, notes }) => Promise.all([
          promisify(drawings.index('byUser').getAll(u.id)),
          promisify(notes.getAll(IDBKeyRange.bound([u.id, ''], [u.id, '￿']))),
        ]));
        const posts = ds.filter((d) => d.expiresAt > now).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        if (!posts.length) continue;
        const live = posts.filter(isImage);
        const texts = posts.filter(isText).map(({ id, body, createdAt, expiresAt, editedAt }) => ({ id, body, createdAt, expiresAt, editedAt: editedAt || null }));
        const note = ns.filter((x) => x.expiresAt > now).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        const times = [...posts.map((d) => d.createdAt), note?.updatedAt].filter(Boolean).sort();
        out.push({
          profile: p,
          mutualCount: mutual.get(u.id) || 0,
          drawings: live.map(({ id, width, height, createdAt, image }) => ({ id, width, height, createdAt, image })),
          texts,
          note: note?.note || '',
          lastAt: times[times.length - 1] || null,
        });
      }
      return out
        .sort((a, b) => b.mutualCount - a.mutualCount || (b.lastAt || '').localeCompare(a.lastAt || '')
          || a.profile.username.localeCompare(b.profile.username))
        .slice(0, lim);
    },

    async acceptFriend(otherId) {
      const list = friendships();
      const f = list.find((x) => x.requester === otherId && x.addressee === me.id);
      if (f) { f.status = 'accepted'; write(K_FRIENDS, list); }
    },

    async removeFriend(otherId) {
      write(K_FRIENDS, friendships().filter((x) => !((x.requester === me.id && x.addressee === otherId) || (x.requester === otherId && x.addressee === me.id))));
    },

    async uploadDrawing({ id, day, image, width, height }) {
      // 和雲端版一樣：期限由「資料庫」固定為現在起 24 小時，不採用前端送來的值；同時最多 6 張在分享中
      const t = Date.now();
      const expiresAt = await run(cloud, 'drawings', 'readwrite', async ({ drawings }) => {
        const mine = await promisify(drawings.index('byUser').getAll(me.id));
        const dup = mine.find((d) => d.id === id);
        if (dup) return dup.expiresAt;
        if (mine.filter((d) => isImage(d) && d.expiresAt > new Date(t).toISOString()).length >= 6) throw new Error('雲端同時分享的張數已達上限（6 張）');
        const exp = new Date(t + SHARE_MS).toISOString();
        drawings.put({ id, userId: me.id, day, image, width, height, createdAt: new Date(t).toISOString(), expiresAt: exp });
        return exp;
      });
      addActivity(me.id, 'upload', day);
      // 讓示範更有感：過幾秒，示範好友就會來留言
      const owner = me.id;
      setTimeout(() => {
        if (me?.id === owner) getDrawing(id).then((d) => d && ensureCannedComments([d])).catch(() => {});
      }, 4000);
      return expiresAt;
    },

    async deleteDrawing(id) {
      await run(cloud, ['drawings', 'comments'], 'readwrite', async ({ drawings, comments }) => {
        const d = await promisify(drawings.get(id));
        if (d && d.userId !== me.id) throw new Error('只能刪除自己的畫');
        for (const c of await promisify(comments.index('byDrawing').getAll(id))) comments.delete(c.id);
        drawings.delete(id);
      });
    },

    // ── 文字貼文（規則同雲端版：1–500 字、同時最多 10 則、24 小時、只能改自己還在分享中的內容、期限不延長）──

    async uploadTextPost({ id, day, body }) {
      body = String(body ?? '').trim();
      if (!body || [...body].length > TEXT_MAX) throw new Error('文字貼文需要 1–500 個字');
      const t = Date.now();
      const rec = await run(cloud, 'drawings', 'readwrite', async ({ drawings }) => {
        const mine = await promisify(drawings.index('byUser').getAll(me.id));
        const dup = mine.find((d) => d.id === id);
        if (dup) return dup;
        if (mine.filter((d) => isText(d) && d.expiresAt > new Date(t).toISOString()).length >= TEXT_CAP) throw new Error('同時最多分享 10 則文字貼文，等舊的過期或刪掉一則再發吧');
        const r = { id, userId: me.id, day, kind: 'text', body, createdAt: new Date(t).toISOString(), expiresAt: new Date(t + SHARE_MS).toISOString() };
        drawings.put(r);
        return r;
      });
      // 讓示範更有感：過幾秒，示範好友就會來留言
      const owner = me.id;
      setTimeout(() => {
        if (me?.id === owner) getDrawing(id).then((d) => d && ensureCannedComments([d])).catch(() => {});
      }, 4000);
      return { expiresAt: rec.expiresAt, createdAt: rec.createdAt };
    },

    async updateTextPost(id, body) {
      body = String(body ?? '').trim();
      if (!body || [...body].length > TEXT_MAX) throw new Error('文字貼文需要 1–500 個字');
      const rec = await run(cloud, 'drawings', 'readwrite', async ({ drawings }) => {
        const d = await promisify(drawings.get(id));
        if (!d || d.userId !== me.id || !isText(d) || d.expiresAt <= nowIso()) return null;
        const next = { ...d, body, editedAt: body !== d.body ? nowIso() : d.editedAt || null }; // 期限（expiresAt）不變
        drawings.put(next);
        return next;
      });
      if (!rec) throw new Error('這則貼文已經不見了（可能已超過 24 小時）');
      return { id: rec.id, body: rec.body, createdAt: rec.createdAt, expiresAt: rec.expiresAt, editedAt: rec.editedAt || null };
    },

    async fetchPostMeta(id) {
      const d = await getDrawing(id);
      if (!d || d.expiresAt <= nowIso()) return null;
      if (d.userId !== me.id && !isFriend(d.userId, me.id) && !byId(d.userId)?.sharePublic) return null;
      return {
        id: d.id, kind: isText(d) ? 'text' : 'image', body: d.body || '', createdAt: d.createdAt, expiresAt: d.expiresAt, editedAt: d.editedAt || null,
        author: byId(d.userId) || { id: d.userId, username: '', displayName: '已離開的朋友' },
      };
    },

    // ── 留言：規則與真正的雲端版（RLS）一致 ──

    async fetchComments(drawingIds) {
      const ids = [...new Set(drawingIds)];
      const [lists, live] = await Promise.all([
        run(cloud, 'comments', 'readonly', ({ comments }) =>
          Promise.all(ids.map((id) => promisify(comments.index('byDrawing').getAll(id))))),
        Promise.all(ids.map(async (id) => { const d = await getDrawing(id); return [id, !!d && d.expiresAt > nowIso()]; })),
      ]);
      const isLive = new Map(live);
      return lists.flat()
        .filter((c) => c.drawingOwner === me.id || c.author === me.id
          || (isFriend(c.drawingOwner, me.id) && isLive.get(c.drawingId)))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(pubComment);
    },

    async addComment(drawingId, body, replyTo = null) {
      body = String(body ?? '').trim();
      if (!body || body.length > COMMENT_MAX) throw new Error(`留言需要 1–${COMMENT_MAX} 個字`);
      const d = await getDrawing(drawingId);
      if (!d || d.expiresAt <= nowIso()) throw new Error('這張畫已經超過 24 小時，不能再留言了');
      if (d.userId !== me.id && !isFriend(d.userId, me.id)) throw new Error('只有好友可以在還在分享中的畫上留言');
      const mine = await run(cloud, 'comments', 'readonly', ({ comments }) => promisify(comments.index('byDrawing').getAll(drawingId)));
      if (mine.filter((c) => c.author === me.id).length >= COMMENT_CAP) throw new Error('你在這張畫上的留言已經太多了，先到這裡吧');
      const parent = replyTo ? mine.find((c) => c.id === replyTo) : null; // 回覆的對象必須在同一張畫上
      if (replyTo && !parent) throw new Error('你要回覆的那則留言已經不見了');
      const c = { id: `c-${randomHex(8)}`, drawingId, drawingOwner: d.userId, author: me.id, day: d.day, body, createdAt: nowIso(), replyTo: parent ? parent.id : null };
      await putCloudComment(c);
      if (d.userId !== me.id) addActivity(me.id, 'comment_other', taipeiDay());
      // 回覆別人 → 通知對方（回覆自己不通知）
      if (parent && parent.author !== me.id) addNotif({ recipient: parent.author, actor: me.id, kind: 'reply', drawingId, commentId: c.id, body: body.slice(0, 500), parentBody: String(parent.body || '').slice(0, 500) });
      return pubComment(c);
    },

    async deleteComment(id) {
      await run(cloud, 'comments', 'readwrite', async ({ comments }) => {
        const c = await promisify(comments.get(id));
        if (!c || !(c.author === me.id || c.drawingOwner === me.id)) return;
        comments.delete(id);
        // 回覆它的留言：回覆對象變成「沒有」（和雲端版 on delete set null 一樣）
        for (const r of await promisify(comments.index('byDrawing').getAll(c.drawingId))) {
          if (r.replyTo === id) comments.put({ ...r, replyTo: null });
        }
      });
    },

    // 舊版的「每日文字」：App 已經不再建立新的（改成文字貼文），保留這個函式只是為了相容
    async saveNote({ day, note }) {
      // 最後一次儲存後再分享 24 小時（同雲端版的 guard_note）
      await run(cloud, 'notes', 'readwrite', ({ notes }) => promisify(
        note.trim() ? notes.put({ userId: me.id, day, note, updatedAt: nowIso(), expiresAt: new Date(Date.now() + SHARE_MS).toISOString() }) : notes.delete([me.id, day]),
      ));
    },

    /** 我自己還在分享中（24 小時內）的畫與文字，不分哪一天（給別台裝置同步用） */
    async fetchMyLive() {
      const now = nowIso();
      const [ds, ns] = await run(cloud, ['drawings', 'notes'], 'readonly', ({ drawings, notes }) => Promise.all([
        promisify(drawings.index('byUser').getAll(me.id)),
        promisify(notes.getAll(IDBKeyRange.bound([me.id, ''], [me.id, '￿']))),
      ]));
      const live = ds.filter((d) => d.expiresAt > now);
      await ensureCannedComments(live);
      return {
        drawings: live.filter(isImage).map(({ id, day, width, height, createdAt, expiresAt }) => ({ id, day, width, height, createdAt, expiresAt })),
        texts: live.filter(isText).map(({ id, day, body, createdAt, expiresAt, editedAt }) => ({ id, day, body, createdAt, expiresAt, editedAt: editedAt || null })),
        notes: ns.filter((n) => n.expiresAt > now).map((n) => ({ day: n.day, note: n.note })),
      };
    },

    /** 和雲端版同介面：回傳圖片 Blob（示範模式的圖片本來就在本機，不需要快取） */
    async fetchDrawingBlob(id) {
      const d = await run(cloud, 'drawings', 'readonly', ({ drawings }) => promisify(drawings.get(id)));
      if (!d || d.expiresAt <= nowIso()) throw new Error('這張畫已經不在雲端了');
      if (typeof d.image !== 'string') throw new Error('這則貼文沒有圖片');
      return dataURLToBlob(d.image);
    },

    async fetchFriendsToday() {
      const today = dayKey();
      await ensureDemoPosts(today);
      const { friends } = await api.listFriendships();
      const now = nowIso();
      const result = [];
      for (const p of friends) {
        const [ds, ns] = await run(cloud, ['drawings', 'notes'], 'readonly', ({ drawings, notes }) => Promise.all([
          promisify(drawings.index('byUser').getAll(p.id)),
          promisify(notes.getAll(IDBKeyRange.bound([p.id, ''], [p.id, '￿']))),
        ]));
        const posts = ds.filter((d) => d.expiresAt > now).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const live = posts.filter(isImage);
        const texts = posts.filter(isText).map(({ id, body, createdAt, expiresAt, editedAt }) => ({ id, body, createdAt, expiresAt, editedAt: editedAt || null }));
        const note = ns.filter((x) => x.expiresAt > now).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        const times = [...posts.map((d) => d.createdAt), note?.updatedAt].filter(Boolean).sort();
        result.push({
          profile: p,
          drawings: live.map(({ id, width, height, createdAt, image }) => ({ id, width, height, createdAt, image })),
          texts,
          note: note?.note || '', // 舊版的每日文字（24 小時內還在的才會有，唯讀顯示）
          lastAt: times[times.length - 1] || null,
        });
      }
      return result;
    },

    // ── 二創區（規則同雲端版：原創 7 天、同時最多 3 件；二創跟著原創、24 小時最多 10 件；不能二創二創）──

    async remixQuota() {
      return remixQuotaNow();
    },

    async remixList() {
      await ensureDemoRemix();
      await ensureDemoRemixers();
      const live = await liveRemix();
      const counts = new Map();
      for (const r of live) if (r.parentId) counts.set(r.parentId, (counts.get(r.parentId) || 0) + 1);
      return live.filter((r) => !r.parentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((r) => pubRemix(r, counts));
    },

    /** { original, remixes }：original 為 null 表示這件作品已經不在了（過期或被刪除） */
    async remixDetail(id) {
      await ensureDemoRemix();
      await ensureDemoRemixers();
      const live = await liveRemix();
      const o = live.find((r) => r.id === id && !r.parentId);
      if (!o) return { original: null, remixes: [] };
      const kids = live.filter((r) => r.parentId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { original: { ...pubRemix(o), remixCount: kids.length }, remixes: kids.map((r) => pubRemix(r)) };
    },

    async uploadRemix({ id, parentId = null, image, width, height, caption = '' }) {
      caption = String(caption ?? '').trim();
      if ([...caption].length > REMIX_CAPTION_MAX) throw new Error(`說明最多 ${REMIX_CAPTION_MAX} 個字`);
      if (typeof image !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(image)) throw new Error('圖片格式不正確');
      const t = Date.now();
      return run(cloud, 'remix', 'readwrite', async ({ remix }) => {
        const dup = await promisify(remix.get(id));
        if (dup) return { createdAt: dup.createdAt, expiresAt: dup.expiresAt };
        const all = await promisify(remix.getAll());
        const now = new Date(t).toISOString();
        let expiresAt;
        if (!parentId) {
          if (all.filter((r) => r.userId === me.id && !r.parentId && r.expiresAt > now).length >= REMIX_ORIGINAL_CAP) {
            throw new Error('你同時最多展示 3 件原創作品，等舊的過期或刪掉一件再上傳吧');
          }
          expiresAt = new Date(t + REMIX_KEEP).toISOString();
        } else {
          const par = all.find((r) => r.id === parentId);
          if (!par || par.expiresAt <= now) throw new Error('這件原創作品已經不在了');
          if (par.parentId) throw new Error('只能二創原創作品，不能二創別人的二創');
          if (all.filter((r) => r.userId === me.id && r.parentId && t - Date.parse(r.createdAt) < 864e5).length >= REMIX_PER_DAY) {
            throw new Error('24 小時內最多二創 10 次，明天再來吧');
          }
          expiresAt = par.expiresAt;
          if (par.userId !== me.id) addNotif({ recipient: par.userId, actor: me.id, kind: 'remix', remixId: par.id });
        }
        const createdAt = now;
        remix.put({ id, userId: me.id, parentId: parentId || null, caption, width, height, image, createdAt, expiresAt });
        return { createdAt, expiresAt };
      });
    },

    /** 刪自己的；或刪貼在我的原創底下的二創。刪原創會連同它的二創一起刪 */
    async deleteRemix(id) {
      await run(cloud, 'remix', 'readwrite', async ({ remix }) => {
        const r = await promisify(remix.get(id));
        if (!r) return;
        const par = r.parentId ? await promisify(remix.get(r.parentId)) : null;
        if (r.userId !== me.id && par?.userId !== me.id) throw new Error('只能刪除自己的作品，或貼在自己作品下的二創');
        if (!r.parentId) for (const k of await promisify(remix.index('byParent').getAll(id))) remix.delete(k.id);
        remix.delete(id);
      });
    },

    /** 圖片 Blob（示範模式的圖片本來就在本機，不需要快取） */
    async fetchRemixBlob(id) {
      const r = await run(cloud, 'remix', 'readonly', ({ remix }) => promisify(remix.get(id)));
      if (!r || r.expiresAt <= nowIso()) throw new Error('這件作品已經不在了');
      return dataURLToBlob(r.image);
    },

    // ── 許願池（只存在這台裝置）──

    async listWishes() {
      return read(K_WISHES, []).filter((w) => w.author === me.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ id, body, createdAt }) => ({ id, body, createdAt }));
    },

    async addWish(body) {
      body = String(body ?? '').trim();
      if (!body || body.length > WISH_MAX) throw new Error(`願望需要 1–${WISH_MAX} 個字`);
      const all = read(K_WISHES, []);
      if (all.filter((w) => w.author === me.id && Date.now() - Date.parse(w.createdAt) < 864e5).length >= WISH_CAP) {
        throw new Error('24 小時內最多許 10 個願望，明天再來許吧');
      }
      const w = { id: `w-${randomHex(8)}`, author: me.id, body, createdAt: nowIso() };
      write(K_WISHES, [...all, w]);
      return { id: w.id, body: w.body, createdAt: w.createdAt };
    },

    // ── 打氣區（只存在這台裝置；規則同雲端版：保留 3 天、只能改刪自己的、編輯不延長期限）──

    async listCheers() {
      seedCheers();
      const now = Date.now();
      return read(K_CHEERS, []).filter((c) => Date.parse(c.expiresAt) > now)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(pubCheer);
    },

    async addCheer(body) {
      body = String(body ?? '').trim();
      if (!body || body.length > CHEER_MAX) throw new Error(`打氣的話需要 1–${CHEER_MAX} 個字`);
      const all = read(K_CHEERS, []);
      if (all.filter((c) => c.author === me.id && Date.now() - Date.parse(c.createdAt) < 864e5).length >= CHEER_CAP) {
        throw new Error('24 小時內最多留 20 則打氣，明天再來吧');
      }
      const c = { id: `ch-${randomHex(8)}`, author: me.id, body, createdAt: nowIso(), updatedAt: null, expiresAt: new Date(Date.now() + CHEER_KEEP).toISOString() };
      write(K_CHEERS, [...all, c]);
      return pubCheer(c);
    },

    async updateCheer(id, body) {
      body = String(body ?? '').trim();
      if (!body || body.length > CHEER_MAX) throw new Error(`打氣的話需要 1–${CHEER_MAX} 個字`);
      const all = read(K_CHEERS, []);
      const c = all.find((x) => x.id === id && x.author === me.id && Date.parse(x.expiresAt) > Date.now());
      if (!c) throw new Error('這則打氣已經不見了（可能已過期或被刪除）');
      c.body = body;
      c.updatedAt = nowIso(); // expiresAt 不變
      write(K_CHEERS, all);
      return pubCheer(c);
    },

    async deleteCheer(id) {
      write(K_CHEERS, read(K_CHEERS, []).filter((c) => !(c.id === id && c.author === me.id)));
    },

    // ── 通知與戳好友（規則同雲端版：同一對人 12 小時內只能戳一次）──

    async unreadNotificationCount() {
      ensureDemoPoke();
      await ensureDemoRemixers();
      return notifs().filter((n) => n.recipient === me.id && !n.readAt).length;
    },

    async listNotifications(limit = 30) {
      ensureDemoPoke();
      await ensureDemoRemixers();
      const comments = await run(cloud, 'comments', 'readonly', ({ comments: store }) => promisify(store.getAll()));
      return notifs().filter((n) => n.recipient === me.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map((n) => ({
          id: n.id, kind: n.kind, drawingId: n.drawingId || null, remixId: n.remixId || null, commentId: n.commentId || null, createdAt: n.createdAt, readAt: n.readAt,
          actor: byId(n.actor) || { id: n.actor, username: '', displayName: '已離開的朋友' },
          excerpt: n.body || comments.find((c) => c.id === n.commentId)?.body || '',
          parentBody: n.parentBody || comments.find((c) => c.id === comments.find((x) => x.id === n.commentId)?.replyTo)?.body || '',
        }));
    },

    async markNotificationsRead() {
      const t = nowIso();
      write(K_NOTIFS, notifs().map((n) => (n.recipient === me.id && !n.readAt ? { ...n, readAt: t } : n)));
    },

    async pokeFriend(targetId) {
      if (!targetId || targetId === me.id || !isFriend(me.id, targetId)) return 'not_friends';
      const log = read(K_POKE_LOG, []).filter((l) => Date.now() - Date.parse(l.createdAt) < 2 * 864e5);
      if (log.some((l) => l.actor === me.id && l.recipient === targetId && Date.now() - Date.parse(l.createdAt) < POKE_COOLDOWN)) return 'too_soon';
      write(K_POKE_LOG, [...log, { actor: me.id, recipient: targetId, createdAt: nowIso() }]);
      addNotif({ recipient: targetId, actor: me.id, kind: 'poke' });
      return 'ok';
    },

    async purgeMyPast() {
      await purgeExpired();
    },

    // ── 愛心（規則同雲端版：只能給好友或公開的人、還在分享中的畫；一人一顆；不能給自己；只有畫的主人看得到數量）──

    async likedIds(ids) {
      const set = new Set(ids);
      return new Set(hearts().filter((h) => h.liker === me.id && set.has(h.drawingId)).map((h) => h.drawingId));
    },

    async setHeart(drawingId, on) {
      const d = await getDrawing(drawingId);
      if (!d || d.expiresAt <= nowIso()) throw Object.assign(new Error('這張畫已經超過 24 小時，或不能給愛心'), { code: 'HEART_REFUSED' });
      const list = hearts();
      const has = list.some((h) => h.drawingId === drawingId && h.liker === me.id);
      if (!on) {
        if (has) write(K_HEARTS, list.filter((h) => !(h.drawingId === drawingId && h.liker === me.id)));
        return false;
      }
      if (d.userId === me.id || !(isFriend(d.userId, me.id) || byId(d.userId)?.sharePublic)) {
        throw Object.assign(new Error('這張畫已經超過 24 小時，或不能給愛心'), { code: 'HEART_REFUSED' });
      }
      if (!has) write(K_HEARTS, [...list, { drawingId, owner: d.userId, liker: me.id, createdAt: nowIso() }]);
      return true;
    },

    async myHearts() {
      await ensureDemoHearts(await myLiveDrawings());
      return heartsOf(me.id);
    },

    async myDrawingHearts(ids) {
      await ensureDemoHearts(await myLiveDrawings());
      const set = new Set(ids);
      const out = new Map();
      for (const h of hearts()) if (h.owner === me.id && set.has(h.drawingId)) out.set(h.drawingId, (out.get(h.drawingId) || 0) + 1);
      return out;
    },

    // ── 外框 ──

    async frameStatus() {
      return Object.fromEntries(unlocks().filter((x) => x.user === me.id).map((x) => [x.frame, x.source]));
    },

    async buyFrame(id) {
      const f = getFrame(id);
      if (!f || f.group !== 'shop') return 'not_for_sale';
      if (unlocks().some((x) => x.user === me.id && x.frame === id)) return 'already_owned';
      if (heartsOf(me.id).available < f.price) return 'not_enough_hearts';
      write(K_FRAME_UNLOCKS, [...unlocks(), { user: me.id, frame: id, source: 'purchase', at: nowIso() }]);
      return 'ok';
    },

    // ── 連勝寶石 ──

    async userStreaks(ids) {
      const out = new Map();
      for (const id of new Set(ids)) {
        const n = streakOfUser(id).streak;
        if (n > 0) out.set(id, n);
      }
      return out;
    },

    async myStreak() {
      return streakOfUser(me.id);
    },

    async claimFrameAchievements(localDay) {
      const t = dayKey(); // 示範沒有「伺服器日期」：以這台裝置今天為準，前後一天內才記
      if (localDay && Math.abs(Date.parse(localDay) - Date.parse(t)) <= 864e5) addActivity(me.id, 'visit', localDay);
      const mine = activity().filter((a) => a.user === me.id);
      const days = new Set(mine.map((a) => a.day));
      const comments = await run(cloud, 'comments', 'readonly', ({ comments: c }) => promisify(c.getAll()));
      const u = allUsers().find((x) => x.id === me.id);
      const ok = {
        black: true,
        white: !!u?.recovery,
        blue: mine.some((a) => a.kind === 'upload'),
        green: comments.some((c) => c.author === me.id),
        orange: days.size >= 4,
        flowers: streak7(me.id, 'upload'),
        grass: streak7(me.id, 'comment_other'),
      };
      const bestStreak = streakOfUser(me.id).best;
      for (const t of GEM_TIERS) ok[t.frame] = bestStreak >= t.min; // 寶石連勝外框：看最佳連勝，斷掉也不會失去
      const have = new Set(unlocks().filter((x) => x.user === me.id).map((x) => x.frame));
      const fresh = FRAMES.filter((f) => f.group === 'achievement' && ok[f.id] && !have.has(f.id)).map((f) => f.id);
      if (fresh.length) write(K_FRAME_UNLOCKS, [...unlocks(), ...fresh.map((frame) => ({ user: me.id, frame, source: 'achievement', at: nowIso() }))]);
      return fresh;
    },
  };
  return api;
}

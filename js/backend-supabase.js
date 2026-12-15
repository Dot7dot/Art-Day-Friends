// 雲端模式：使用 Supabase（免費方案即可）
// 資料表與安全規則見 supabase/schema.sql

import { MSG } from './recovery.js';
import { getImageBlob, maintain as maintainImageCache, clear as clearImageCache } from './image-cache.js';
import { dataURLToBlob } from './imaging.js';

const LIB = '../vendor/supabase-js-2.117.3.mjs';

// 註冊不需要信箱：Supabase 登入一定要有 email 欄位，所以用「使用者 ID」組出一個
// 收不到信的內部帳號（.invalid 是保留網域，不會寄出、也不屬於任何人）。
// Supabase 必須關閉「Confirm email」，見 README。注意：這個網域改了，舊帳號就登入不了。
const LOGIN_DOMAIN = 'users.art-day.invalid';
const loginEmail = (username) => `${username.trim().replace(/^@/, '').toLowerCase()}@${LOGIN_DOMAIN}`;
const NEEDS_AUTOCONFIRM = '雲端設定還差一步：請在 Supabase → Authentication → Sign In / Providers → Email 關閉「Confirm email」';

const ERRORS = [
  [/invalid login credentials/i, '使用者 ID 或密碼不正確'],
  [/email not confirmed|email address .* is invalid|email_address_invalid|error sending confirmation/i, NEEDS_AUTOCONFIRM],
  [/user already registered/i, '這個使用者 ID 已經有人用了，換一個吧'],
  [/password should be at least/i, '密碼至少需要 6 個字元'],
  [/signups? not allowed/i, '目前沒有開放註冊'],
  [/rate limit|too many requests|security purposes/i, '操作太頻繁了，請稍等一下再試'],
  [/database error saving new user/i, '註冊失敗：使用者 ID 可能已被使用'],
  [/text post limit/i, '同時最多分享 10 則文字貼文，等舊的過期或刪掉一則再發吧'],
  [/(daily )?cloud limit/i, '雲端同時分享的張數已達上限（6 張），這張先存在本機'],
  [/drawing is not live/i, '這張畫已經超過 24 小時，不能再留言了'],
  [/remix original limit/i, '你同時最多展示 3 件原創作品，等舊的過期或刪掉一件再上傳吧'],
  [/remix daily limit/i, '24 小時內最多二創 10 次，明天再來吧'],
  [/original is not live/i, '這件原創作品已經不在了'],
  [/cannot remix a remix/i, '只能二創原創作品，不能二創別人的二創'],
  [/cheer limit/i, '24 小時內最多留 20 則打氣，明天再來吧'],
  [/wish limit/i, '24 小時內最多許 10 個願望，明天再來許吧'],
  [/invalid reply target|violates foreign key.*reply_to/i, '你要回覆的那則留言已經不見了'],
  [/comment limit/i, '你在這張畫上的留言已經太多了，先到這裡吧'],
  [/schema cache|does not exist|PGRST20[25]|42P01|42883/i, '雲端資料庫還沒設定完成：請先在 Supabase 執行 supabase/schema.sql'],
  [/invalid api key|no api key/i, '雲端金鑰不正確，請檢查 js/config.js'],
  [/failed to fetch|networkerror|load failed/i, '無法連線到雲端，請檢查網路'],
  [/jwt expired|invalid jwt/i, '登入已過期，請重新登入'],
];

function friendly(error) {
  const msg = error?.message || String(error);
  for (const [re, text] of ERRORS) if (re.test(msg)) return Object.assign(new Error(text), { cause: error, code: error?.code });
  return Object.assign(new Error(msg), { cause: error, code: error?.code });
}

function check({ data, error }) {
  if (error) throw friendly(error);
  return data;
}

// 資料庫還沒執行最新 schema.sql（找不到函式）
const isMissingFn = (e) => /PGRST20[25]|42883|42P01|schema cache|does not exist/i.test(`${e?.code || ''} ${e?.cause?.code || ''} ${e?.cause?.message || e?.message || ''}`);
const RECOVERY_UNSUPPORTED = Object.assign(new Error(MSG.unsupported), { code: 'RECOVERY_UNSUPPORTED' });

const COMMENT_COLS = 'id, drawing_id, day, body, created_at, author';
// 資料庫還沒更新（沒有 reply_to 欄位）時退回不含 reply_to 的欄位，並記住（本次使用期間）
const COMMENT_COLS_REPLY = `${COMMENT_COLS}, reply_to`;

// 貼文欄位：kind／body／edited_at 是「文字貼文」新增的；資料庫還沒更新（沒有 kind 欄位）時退回舊的欄位，並記住（本次使用期間）
const POST_COLS = 'id, user_id, width, height, created_at, expires_at';
const POST_COLS_TEXT = `${POST_COLS}, kind, body, edited_at`;
const TEXT_UNSUPPORTED = Object.assign(new Error('文字貼文還沒開放，請管理員更新資料庫'), { code: 'FEATURE_UNSUPPORTED' });
const isTextColError = (e) => !!e && /\b(kind|body|edited_at)\b/i.test(e.message || '')
  && (/^(42703|PGRST204)$/.test(e.code || '') || /column|schema cache/i.test(e.message || ''));
const mapImage = (d) => ({ id: d.id, width: d.width, height: d.height, createdAt: d.created_at, expiresAt: d.expires_at });
const mapText = (d) => ({ id: d.id, body: d.body, createdAt: d.created_at, expiresAt: d.expires_at, editedAt: d.edited_at || null });
const isTextRow = (d) => d.kind === 'text';

// 資料表／欄位／函式還沒建立（還沒重新執行最新的 schema.sql）
const isMissingSchema = (e) => !!e && (/^(42P01|42703|42883|PGRST202|PGRST204|PGRST205)$/.test(e.code || e.cause?.code || '')
  || /schema cache|does not exist|could not find/i.test(e.message || e.cause?.message || ''));
const FEATURE_UNSUPPORTED = (what) => Object.assign(
  new Error(`${what}還沒開啟：請網站管理員到 Supabase SQL Editor 重新執行最新的 supabase/schema.sql`),
  { code: 'FEATURE_UNSUPPORTED' },
);
const REMIX_COLS = 'id, user_id, parent_id, width, height, caption, created_at, expires_at'; // 不含 image：圖片只由 fetchRemixBlob 讀
const REMIX_UNSUPPORTED = Object.assign(new Error('二創區還沒開放，請管理員更新資料庫'), { code: 'FEATURE_UNSUPPORTED' });
const remixErr = (error) => (isMissingSchema(error) ? REMIX_UNSUPPORTED : friendly(error));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// sharePublic：自己的檔案才會查這個欄位（別人的不查）。null = 資料庫還沒有這個欄位（還沒更新 schema.sql）
const mapProfile = (p) => p && {
  id: p.id, username: p.username, displayName: p.display_name, avatar: p.avatar || null,
  ...('share_public' in p ? { sharePublic: p.share_public } : {}),
  ...('frame' in p ? { frame: p.frame || null } : {}), // 沒有 frame 鍵 = 資料庫還沒更新（或這個來源沒回傳外框）
};

// 資料庫還沒執行最新 schema.sql（profiles 沒有 avatar 欄位）：42703 = 欄位不存在，PGRST204 = PostgREST 找不到欄位
const isMissingAvatarCol = (e) => !!e && /avatar/i.test(e.message || '')
  && (/^(42703|PGRST204)$/.test(e.code || '') || /column|schema cache/i.test(e.message || ''));
// 同上：profiles 沒有 share_public 欄位（推薦貼文還沒開啟）
const isMissingShareCol = (e) => !!e && /share_public/i.test(e.message || '')
  && (/^(42703|PGRST204)$/.test(e.code || '') || /column|schema cache/i.test(e.message || ''));
// 同上：profiles 沒有 frame 欄位（外框還沒開啟）
const isMissingFrameCol = (e) => !!e && /frame/i.test(e.message || '')
  && (/^(42703|PGRST204)$/.test(e.code || '') || /column|schema cache/i.test(e.message || ''));
const SHARE_UNSUPPORTED = Object.assign(
  new Error('推薦功能還沒開啟：請網站管理員到 Supabase SQL Editor 重新執行最新的 supabase/schema.sql'),
  { code: 'SHARE_UNSUPPORTED' },
);
const AVATAR_UNSUPPORTED = Object.assign(
  new Error('大頭貼功能還沒開啟：請網站管理員到 Supabase SQL Editor 重新執行最新的 supabase/schema.sql'),
  { code: 'AVATAR_UNSUPPORTED' },
);

const mapComment = (r, author) => ({
  id: r.id, drawingId: r.drawing_id, day: r.day, body: r.body, createdAt: r.created_at, replyTo: r.reply_to || null,
  author: author || { id: r.author, username: '', displayName: '已離開的朋友' },
});

const CHEER_COLS = 'id, author, body, created_at, updated_at, expires_at';
const mapCheer = (r, author) => ({
  id: r.id, body: r.body, createdAt: r.created_at, updatedAt: r.updated_at || null, expiresAt: r.expires_at,
  author: author || { id: r.author, username: '', displayName: '已離開的朋友' },
});

export async function createSupabaseBackend(url, anonKey) {
  const { createClient } = await import(LIB);
  const sb = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'artday-auth' },
  });

  let replyOk = true; // drawing_comments 有 reply_to 欄位嗎
  let textOk = true;  // drawings 有 kind／body 欄位嗎（文字貼文）

  /**
   * 這些人還在分享中（24 小時內）的貼文，不含圖片本身。資料庫還沒更新（沒有 kind 欄位）時退回只查圖片欄位，
   * 並記住（本次使用期間）。回傳 { images: Map(user → 圖片貼文[]), texts: Map(user → 文字貼文[]) }。
   */
  async function livePosts(userIds) {
    const now = new Date().toISOString();
    const q = (cols) => sb.from('drawings').select(cols).in('user_id', userIds).gt('expires_at', now).order('created_at');
    const withText = textOk; // 同時有好幾個查詢時，別人先發現沒有欄位也要照樣退回
    let res = await q(withText ? POST_COLS_TEXT : POST_COLS);
    if (res.error && withText && isTextColError(res.error)) { textOk = false; res = await q(POST_COLS); }
    const rows = check(res);
    const images = new Map();
    const texts = new Map();
    for (const d of rows) {
      const bucket = isTextRow(d) ? texts : images;
      if (!bucket.has(d.user_id)) bucket.set(d.user_id, []);
      bucket.get(d.user_id).push(isTextRow(d) ? mapText(d) : mapImage(d));
    }
    return { images, texts };
  }
  let me = null;
  let authBusy = false; // 自己正在登入／註冊時，不重複處理登入事件

  // 查個人檔案時一併取 avatar；資料庫還沒更新時退回不含 avatar 的查詢，並記住（本次使用期間）
  // self = 這是「我自己」的檔案：多查 share_public（推薦設定）；欄位不存在時同樣退回
  let avatarOk = true;
  let shareOk = true;
  let frameOk = true;
  const profileCols = (self) => ['id, username, display_name', avatarOk && 'avatar', frameOk && 'frame', self && shareOk && 'share_public'].filter(Boolean).join(', ');
  async function profileQuery(make, { self = false } = {}) {
    let res = await make(profileCols(self));
    for (let i = 0; i < 3 && res.error; i++) {
      if (avatarOk && isMissingAvatarCol(res.error)) avatarOk = false;
      else if (frameOk && isMissingFrameCol(res.error)) frameOk = false;
      else if (shareOk && isMissingShareCol(res.error)) shareOk = false;
      else break;
      res = await make(profileCols(self));
    }
    return check(res);
  }
  // 欄位不存在時，自己的檔案 sharePublic 為 null（畫面據此隱藏推薦的開關）
  const mapSelf = (p) => {
    const m = mapProfile(p);
    if (m && !('sharePublic' in m)) m.sharePublic = null;
    return m;
  };

  async function loadProfile(user) {
    let p = await profileQuery((cols) => sb.from('profiles').select(cols).eq('id', user.id).maybeSingle(), { self: true });
    if (!p) {
      // 萬一資料庫觸發器沒建立 profile，這裡補建
      const meta = user.user_metadata || {};
      const username = /^[a-z0-9_]{3,20}$/.test(meta.username || '') ? meta.username : `artist_${user.id.replace(/-/g, '').slice(0, 8)}`;
      p = await profileQuery((cols) => sb.from('profiles')
        .insert({ id: user.id, username, display_name: (meta.display_name || username).slice(0, 30) })
        .select(cols).single(), { self: true });
    }
    return mapSelf(p);
  }

  async function doSignUp({ password, username, displayName }) {
    const data = check(await sb.auth.signUp({
      email: loginEmail(username),
      password,
      options: { data: { username: username.toLowerCase(), display_name: displayName } },
    }));
    // 沒拿到登入狀態 = Supabase 還開著「Confirm email」
    if (!data.session) throw new Error(NEEDS_AUTOCONFIRM);
    me = await loadProfile(data.user);
    return { user: me };
  }

  // 二創區的作者資料（用 profiles 一次查回來；已離開的人顯示成「已離開的朋友」）
  async function remixAuthors(rows) {
    const ids = [...new Set(rows.map((r) => r.user_id))];
    const byId = new Map();
    for (const part of chunk(ids, 80)) {
      for (const p of await profileQuery((cols) => sb.from('profiles').select(cols).in('id', part))) byId.set(p.id, mapProfile(p));
    }
    return byId;
  }
  const mapRemix = (r, authors, counts) => ({
    id: r.id, userId: r.user_id, parentId: r.parent_id || null, caption: r.caption || '', width: r.width, height: r.height,
    createdAt: r.created_at, expiresAt: r.expires_at,
    author: authors.get(r.user_id) || { id: r.user_id, username: '', displayName: '已離開的朋友' },
    ...(counts ? { remixCount: counts.get(r.id) || 0 } : {}),
  });

  const api = {
    mode: 'cloud',

    get me() { return me; },

    async init() {
      const { data, error } = await sb.auth.getSession();
      if (error) console.warn(error);
      me = data?.session ? await loadProfile(data.session.user) : null;
      maintainImageCache(); // 啟動時順手清掉過期的圖片快取（背景進行）
      return me;
    },

    /** 登入狀態從別處改變時（例如在別的分頁登出、登入過期）通知 App */
    onAuthChange(cb) {
      sb.auth.onAuthStateChange((event, session) => {
        // 依官方建議，不在 callback 內直接呼叫其他 Supabase API
        setTimeout(async () => {
          if (authBusy) return;
          try {
            if (!session && me) { me = null; cb(null); }
            else if (session && (!me || me.id !== session.user.id)) { me = await loadProfile(session.user); cb(me); }
          } catch (e) { console.warn(e); }
        }, 0);
      });
    },

    async usernameAvailable(username) {
      return check(await sb.rpc('username_available', { name: username.toLowerCase() }));
    },

    async signUp({ password, username, displayName }) {
      authBusy = true;
      try {
        return await doSignUp({ password, username, displayName });
      } finally { authBusy = false; }
    },

    async signIn({ login, password }) {
      authBusy = true;
      try {
        // 一般輸入使用者 ID；含有 @ 的就直接當 email 用（舊帳號已改成 ID 登入，失敗時會提示改用 ID）
        const id = login.trim().replace(/^@/, '');
        const email = id.includes('@') ? id : loginEmail(id);
        const res = await sb.auth.signInWithPassword({ email, password });
        // 打了真實 email 卻登不進去：帳號已改成只用 ID 登入
        if (res.error && id.includes('@') && /invalid login credentials/i.test(res.error.message || '')) {
          throw Object.assign(new Error('現在請改用使用者 ID 登入（不用再輸入信箱）'), { cause: res.error, code: res.error.code });
        }
        const data = check(res);
        me = await loadProfile(data.user);
        return me;
      } finally { authBusy = false; }
    },

    /** 修改密碼：已登入就不用輸入舊密碼 */
    async changePassword(newPassword) {
      const { error } = await sb.auth.updateUser({ password: newPassword });
      if (!error) return;
      if (/different from the old/i.test(error.message)) throw new Error('新密碼不能和目前的密碼一樣');
      if (/at least|weak|short/i.test(error.message)) throw new Error('新密碼至少需要 6 個字元');
      throw friendly(error);
    },

    async signOut() {
      me = null;
      await sb.auth.signOut();
    },

    /** displayName、avatar（data URL，或 null 代表移除）、sharePublic（出現在推薦）都是選填，沒給的就不動 */
    async updateProfile({ displayName, avatar, sharePublic, frame } = {}) {
      const patch = {};
      if (displayName !== undefined) patch.display_name = displayName;
      if (sharePublic !== undefined) {
        if (!shareOk) throw SHARE_UNSUPPORTED;
        patch.share_public = !!sharePublic;
      }
      if (avatar !== undefined) {
        if (!avatarOk) throw AVATAR_UNSUPPORTED;
        patch.avatar = avatar;
      }
      if (frame !== undefined) {
        if (!frameOk) throw FEATURE_UNSUPPORTED('外框');
        patch.frame = frame;
      }
      let p;
      try {
        p = await profileQuery((cols) => sb.from('profiles').update(patch).eq('id', me.id).select(cols).single(), { self: true });
      } catch (e) {
        if (avatar !== undefined && isMissingAvatarCol(e.cause)) { avatarOk = false; throw AVATAR_UNSUPPORTED; }
        if (sharePublic !== undefined && isMissingShareCol(e.cause)) { shareOk = false; throw SHARE_UNSUPPORTED; }
        if (frame !== undefined && isMissingFrameCol(e.cause)) { frameOk = false; throw FEATURE_UNSUPPORTED('外框'); }
        if (frame !== undefined && /not owned|frame/i.test(e.cause?.message || '')) throw new Error('這個外框還沒解鎖');
        throw e;
      }
      if (frame !== undefined && !frameOk) throw FEATURE_UNSUPPORTED('外框');
      if (sharePublic !== undefined && !shareOk) throw SHARE_UNSUPPORTED; // 查詢途中才發現沒有欄位：更新並沒有生效
      me = mapSelf(p);
      return me;
    },

    // ── 忘記密碼的問題 ──

    /** { supported, hasAnswers, updatedAt }；資料庫還沒更新時 supported 為 false */
    async recoveryStatus() {
      try {
        const rows = check(await sb.rpc('recovery_status'));
        const r = Array.isArray(rows) ? rows[0] : rows;
        return { supported: true, hasAnswers: !!r?.has_answers, updatedAt: r?.updated_at || null };
      } catch (e) {
        if (isMissingFn(e)) return { supported: false, hasAnswers: false, updatedAt: null };
        throw e;
      }
    },

    async setRecoveryAnswers(animal, school) {
      const { error } = await sb.rpc('set_recovery_answers', { animal, school });
      if (!error) return;
      if (/invalid recovery animal/i.test(error.message)) throw new Error('請選擇最喜歡的動物');
      if (/invalid recovery school/i.test(error.message)) throw new Error('請填寫你畢業的國小');
      if (isMissingFn(error)) throw RECOVERY_UNSUPPORTED;
      throw friendly(error);
    },

    async clearRecoveryAnswers() {
      const { error } = await sb.rpc('clear_recovery_answers');
      if (error) throw isMissingFn(error) ? RECOVERY_UNSUPPORTED : friendly(error);
    },

    /** 這個使用者 ID 有沒有設定過問題（登入前使用） */
    async recoveryAvailable(username) {
      const { data, error } = await sb.rpc('recovery_available', { username: username.trim().replace(/^@/, '').toLowerCase() });
      if (error) throw isMissingFn(error) ? RECOVERY_UNSUPPORTED : friendly(error);
      return !!data;
    },

    /** 回傳 'ok' | 'wrong' | 'locked' | 'weak_password' */
    async resetPassword({ username, animal, school, newPassword }) {
      const { data, error } = await sb.rpc('reset_password_with_answers', {
        username: username.trim().replace(/^@/, '').toLowerCase(), animal, school, new_password: newPassword,
      });
      if (error) {
        if (isMissingFn(error)) throw RECOVERY_UNSUPPORTED;
        if (/failed to fetch|networkerror|load failed/i.test(error.message)) throw friendly(error);
        console.warn(error);
        throw Object.assign(new Error(MSG.resetFailed), { cause: error });
      }
      return String(data);
    },

    async findUser(username) {
      const p = await profileQuery((cols) => sb.from('profiles').select(cols)
        .eq('username', username.toLowerCase()).neq('id', me.id).maybeSingle());
      return mapProfile(p);
    },

    async searchUsers(q) {
      const safe = q.toLowerCase().replace(/[^a-z0-9_]/g, '').replace(/_/g, '\\_');
      if (!safe) return [];
      const rows = await profileQuery((cols) => sb.from('profiles').select(cols)
        .ilike('username', `%${safe}%`).neq('id', me.id).order('username').limit(20));
      return rows.map(mapProfile);
    },

    async listFriendships() {
      const rows = check(await sb.from('friendships').select('requester, addressee, status'));
      const otherIds = [...new Set(rows.map((r) => (r.requester === me.id ? r.addressee : r.requester)))];
      const profiles = otherIds.length
        ? await profileQuery((cols) => sb.from('profiles').select(cols).in('id', otherIds))
        : [];
      const byId = new Map(profiles.map((p) => [p.id, mapProfile(p)]));
      const out = { friends: [], incoming: [], outgoing: [] };
      for (const r of rows) {
        const other = byId.get(r.requester === me.id ? r.addressee : r.requester);
        if (!other) continue;
        if (r.status === 'accepted') out.friends.push(other);
        else if (r.addressee === me.id) out.incoming.push(other);
        else out.outgoing.push(other);
      }
      for (const k of Object.keys(out)) out[k].sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-Hant'));
      return out;
    },

    async sendFriendRequest(targetId) {
      return check(await sb.rpc('send_friend_request', { target: targetId }));
    },

    /** 推薦好友：{ ...profile, mutualCount }；資料庫還沒更新（沒有這個函式）時丟出 code 'PGRST202' */
    async suggestFriends(limit = 8) {
      const rows = check(await sb.rpc('suggest_friends', { max_count: limit }));
      return (rows || []).map((r) => ({ ...mapProfile(r), mutualCount: r.mutual_count || 0 }));
    },

    /**
     * 推薦貼文：不是好友、同意公開分享、24 小時內有貼文的人，連同這些畫（只有資料，圖片之後逐張載入）與文字貼文。
     * 資料庫還沒更新（沒有 recommended_posts）時丟出錯誤（code PGRST202／42883），畫面就不顯示這一區。
     */
    async recommendedPosts(limit = 6) {
      const rows = check(await sb.rpc('recommended_posts', { max_count: limit })) || [];
      if (!rows.length) return [];
      const ids = rows.map((r) => r.user_id);
      const now = new Date().toISOString();
      const [posts, notes] = await Promise.all([
        livePosts(ids),
        sb.from('day_notes').select('user_id, note, updated_at').in('user_id', ids).gt('expires_at', now).order('updated_at', { ascending: false }),
      ]);
      const ns = check(notes);
      return rows.map((r) => {
        const mine = posts.images.get(r.user_id) || [];
        const texts = posts.texts.get(r.user_id) || [];
        const note = ns.find((n) => n.user_id === r.user_id);
        const times = [...mine.map((d) => d.createdAt), ...texts.map((t) => t.createdAt), note?.updated_at].filter(Boolean).sort();
        return {
          profile: mapProfile({ id: r.user_id, username: r.username, display_name: r.display_name, avatar: r.avatar, ...('frame' in r ? { frame: r.frame } : {}) }),
          mutualCount: r.mutual_count || 0,
          drawings: mine,
          texts,
          note: note?.note || '', // 舊版的每日文字（24 小時內還在的才會有）
          lastAt: times[times.length - 1] || r.last_at || null,
        };
      }).filter((p) => p.drawings.length || p.texts.length);
    },

    async acceptFriend(otherId) {
      check(await sb.from('friendships').update({ status: 'accepted' })
        .eq('requester', otherId).eq('addressee', me.id));
    },

    async removeFriend(otherId) {
      check(await sb.from('friendships').delete()
        .or(`and(requester.eq.${me.id},addressee.eq.${otherId}),and(requester.eq.${otherId},addressee.eq.${me.id})`));
    },

    async uploadDrawing({ id, day, image, width, height, expiresAt }) {
      // 期限由資料庫固定為現在起 24 小時；回傳實際的 expires_at（已經上傳過則回傳 null）
      const { data, error } = await sb.from('drawings').insert({ id, user_id: me.id, day, image, width, height, expires_at: expiresAt }).select('expires_at').maybeSingle();
      if (error && error.code !== '23505') throw friendly(error); // 23505 = 已經上傳過
      return data?.expires_at || null;
    },

    async deleteDrawing(id) {
      // 留言跟著畫一起刪（畫的主人可以刪掉自己畫上的所有留言）；先刪留言，失敗就整個取消
      check(await sb.from('drawing_comments').delete().eq('drawing_id', id));
      check(await sb.from('drawings').delete().eq('id', id).eq('user_id', me.id));
    },

    // ── 文字貼文（和圖片貼文同一張表：24 小時、好友／推薦可見、留言、愛心都一樣）──

    /** 發布文字貼文；回傳 { expiresAt, createdAt }。資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED' */
    async uploadTextPost({ id, day, body }) {
      if (!textOk) throw TEXT_UNSUPPORTED;
      const { data, error } = await sb.from('drawings').insert({ id, user_id: me.id, day, kind: 'text', body }).select('created_at, expires_at').maybeSingle();
      if (error) {
        if (isTextColError(error) || (error.code === '23514' && /drawings_content_check|drawings_image_check/.test(error.message || ''))) {
          // 缺欄位 = 還沒更新；舊的 image 檢查擋下 = 同樣還沒更新。其餘（空白、超過 500 字）是內容不合規定
          if (isTextColError(error) || /drawings_image_check/.test(error.message || '')) { textOk = false; throw TEXT_UNSUPPORTED; }
          throw Object.assign(new Error('文字貼文需要 1–500 個字'), { cause: error });
        }
        if (error.code === '23505') return { expiresAt: null, createdAt: null }; // 已經發過了
        throw friendly(error);
      }
      return { expiresAt: data?.expires_at || null, createdAt: data?.created_at || null };
    },

    /** 修改自己還在分享中的文字貼文內容（期限不會延長）；回傳最新的貼文 */
    async updateTextPost(id, body) {
      if (!textOk) throw TEXT_UNSUPPORTED;
      const { data, error } = await sb.from('drawings').update({ body }).eq('id', id).eq('user_id', me.id)
        .select('id, body, created_at, expires_at, edited_at').maybeSingle();
      if (error) {
        if (isTextColError(error)) { textOk = false; throw TEXT_UNSUPPORTED; }
        if (error.code === '23514') throw Object.assign(new Error('文字貼文需要 1–500 個字'), { cause: error });
        throw friendly(error);
      }
      if (!data) throw new Error('這則貼文已經不見了（可能已超過 24 小時）');
      return mapText(data);
    },

    /** 一則貼文的基本資料（不含圖片）：{ kind, body, createdAt, expiresAt, author } 或 null（已過期／看不到）。從通知打開貼文用 */
    async fetchPostMeta(id) {
      const q = (cols) => sb.from('drawings').select(cols).eq('id', id).maybeSingle();
      const withText = textOk;
      let res = await q(withText ? 'id, user_id, kind, body, created_at, expires_at, edited_at' : 'id, user_id, created_at, expires_at');
      if (res.error && withText && isTextColError(res.error)) { textOk = false; res = await q('id, user_id, created_at, expires_at'); }
      const d = check(res);
      if (!d) return null;
      const [p] = await profileQuery((cols) => sb.from('profiles').select(cols).eq('id', d.user_id));
      return {
        id: d.id, kind: d.kind === 'text' ? 'text' : 'image', body: d.body || '', createdAt: d.created_at, expiresAt: d.expires_at,
        editedAt: d.edited_at || null, author: mapProfile(p) || { id: d.user_id, username: '', displayName: '已離開的朋友' },
      };
    },

    // ── 留言（永久保存在雲端，不會跟著畫一起被清除）──

    /** 這些畫上看得到的留言（依時間由舊到新） */
    async fetchComments(drawingIds) {
      const ids = [...new Set(drawingIds)];
      if (!ids.length) return [];
      const rows = [];
      for (const part of chunk(ids, 40)) {
        const query = (cols) => sb.from('drawing_comments').select(cols).in('drawing_id', part).order('created_at').limit(1000);
        let res = await query(replyOk ? COMMENT_COLS_REPLY : COMMENT_COLS);
        if (res.error && replyOk && isMissingSchema(res.error)) { // 還沒有 reply_to 欄位：照舊查詢
          replyOk = false;
          res = await query(COMMENT_COLS);
        }
        rows.push(...check(res));
      }
      const authorIds = [...new Set(rows.map((r) => r.author))];
      const byId = new Map();
      for (const part of chunk(authorIds, 80)) {
        for (const p of await profileQuery((cols) => sb.from('profiles').select(cols).in('id', part))) byId.set(p.id, mapProfile(p));
      }
      return rows.map((r) => mapComment(r, byId.get(r.author)));
    },

    /** replyTo = 被回覆的留言 id（選填） */
    async addComment(drawingId, body, replyTo = null) {
      if (replyTo && !replyOk) throw FEATURE_UNSUPPORTED('回覆');
      const row = { drawing_id: drawingId, body };
      if (replyTo) row.reply_to = replyTo;
      const { data, error } = await sb.from('drawing_comments').insert(row)
        .select(replyOk ? COMMENT_COLS_REPLY : COMMENT_COLS).single();
      if (error) {
        if (error.code === '42501') throw Object.assign(new Error('只有好友可以在還在分享中的畫上留言'), { cause: error });
        if (replyTo && isMissingSchema(error)) { replyOk = false; throw FEATURE_UNSUPPORTED('回覆'); }
        if (replyTo && error.code === '23503') throw Object.assign(new Error('你要回覆的那則留言已經不見了'), { cause: error });
        throw friendly(error);
      }
      return mapComment(data, me);
    },

    async deleteComment(id) {
      check(await sb.from('drawing_comments').delete().eq('id', id));
    },

    // 舊版的「每日文字」：App 已經不再建立新的（改成文字貼文），保留這個函式只是為了相容
    async saveNote({ day, note, expiresAt }) { // expiresAt 只是建議值：資料庫固定為儲存後 24 小時
      if (note.trim()) {
        check(await sb.from('day_notes').upsert({ user_id: me.id, day, note, expires_at: expiresAt }, { onConflict: 'user_id,day' }));
      } else {
        check(await sb.from('day_notes').delete().eq('user_id', me.id).eq('day', day));
      }
    },

    /** 我自己還在分享中（24 小時內）的畫與文字，不分哪一天（給別台裝置同步用） */
    async fetchMyLive() {
      const now = new Date().toISOString();
      const q = (cols) => sb.from('drawings').select(cols).eq('user_id', me.id).gt('expires_at', now).order('created_at');
      const withText = textOk;
      let res = await q(withText ? 'id, day, kind, body, edited_at, width, height, created_at, expires_at' : 'id, day, width, height, created_at, expires_at');
      if (res.error && withText && isTextColError(res.error)) { textOk = false; res = await q('id, day, width, height, created_at, expires_at'); }
      const [rows, notes] = [check(res), check(await sb.from('day_notes').select('day, note').eq('user_id', me.id).gt('expires_at', now))];
      return {
        drawings: rows.filter((d) => !isTextRow(d)).map((d) => ({ id: d.id, day: d.day, width: d.width, height: d.height, createdAt: d.created_at, expiresAt: d.expires_at })),
        texts: rows.filter(isTextRow).map((d) => ({ ...mapText(d), day: d.day })),
        notes: notes.map((n) => ({ day: n.day, note: n.note })),
      };
    },

    /**
     * 別人的畫的圖片（Blob）。順序：記憶體 → 裝置快取（IndexedDB）→ 網路；網路下載後會寫回快取。
     * 同一張圖同時被要求多次只會下載一次。自己的畫（user_id 是我）不寫入快取（本來就在本機 archive）。
     * 只有這個函式會查 drawings.image 欄位；其他查詢一律不選 image。
     */
    fetchDrawingBlob(id) {
      return getImageBlob(id, async () => {
        const row = check(await sb.from('drawings').select('image, user_id, expires_at').eq('id', id).maybeSingle());
        if (!row) throw new Error('這張畫已經不在雲端了');
        if (typeof row.image !== 'string') throw new Error('這則貼文沒有圖片');
        if (!/^data:image\/(jpeg|png|webp);base64,/.test(row.image)) throw new Error('圖片格式不正確');
        return { blob: dataURLToBlob(row.image), expiresAt: row.expires_at, skipStore: row.user_id === me?.id };
      });
    },

    /** 裝置上的圖片快取：維護（刪過期／太舊／超量）與清除 */
    maintainImageCache,
    clearImageCache,

    async fetchFriendsToday() {
      const { friends } = await api.listFriendships();
      if (!friends.length) return [];
      const ids = friends.map((f) => f.id);
      const now = new Date().toISOString();
      const [posts, notes] = await Promise.all([
        livePosts(ids),
        sb.from('day_notes').select('user_id, note, updated_at').in('user_id', ids).gt('expires_at', now).order('updated_at', { ascending: false }),
      ]);
      const ns = check(notes);
      return friends.map((p) => {
        const mine = posts.images.get(p.id) || [];
        const texts = posts.texts.get(p.id) || [];
        const note = ns.find((n) => n.user_id === p.id);
        const times = [...mine.map((d) => d.createdAt), ...texts.map((t) => t.createdAt), note?.updated_at].filter(Boolean).sort();
        return {
          profile: p,
          drawings: mine,
          texts,
          note: note?.note || '', // 舊版的每日文字（24 小時內還在的才會有，唯讀顯示）
          lastAt: times[times.length - 1] || null,
        };
      });
    },

    // ── 二創區（所有登入的人都看得到；原創 7 天，二創跟著原創；列表不選 image 欄位）──

    /** 我還在展示的原創數、24 小時內的二創數（上傳前先檢查，免得畫好才被擋下來）；資料庫還沒更新時丟出 FEATURE_UNSUPPORTED */
    async remixQuota() {
      const now = new Date().toISOString();
      const dayAgo = new Date(Date.now() - 864e5).toISOString();
      const [o, r] = await Promise.all([
        sb.from('remix_posts').select('id', { count: 'exact', head: true }).eq('user_id', me.id).is('parent_id', null).gt('expires_at', now),
        sb.from('remix_posts').select('id', { count: 'exact', head: true }).eq('user_id', me.id).not('parent_id', 'is', null).gt('created_at', dayAgo),
      ]);
      if (o.error) throw remixErr(o.error);
      if (r.error) throw remixErr(r.error);
      return { originals: o.count || 0, remixes: r.count || 0 };
    },

    async remixList() {
      const { data, error } = await sb.from('remix_posts').select(REMIX_COLS)
        .is('parent_id', null).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(120);
      if (error) throw remixErr(error);
      const rows = data || [];
      if (!rows.length) return [];
      const counts = new Map();
      for (const part of chunk(rows.map((r) => r.id), 60)) {
        const res = await sb.from('remix_posts').select('parent_id').in('parent_id', part);
        if (res.error) throw remixErr(res.error);
        for (const k of res.data || []) counts.set(k.parent_id, (counts.get(k.parent_id) || 0) + 1);
      }
      const authors = await remixAuthors(rows);
      return rows.map((r) => mapRemix(r, authors, counts));
    },

    /** { original, remixes }：original 為 null = 這件作品已經不在了（過期或被刪除） */
    async remixDetail(id) {
      const { data, error } = await sb.from('remix_posts').select(REMIX_COLS).eq('id', id).is('parent_id', null)
        .gt('expires_at', new Date().toISOString()).maybeSingle();
      if (error) throw remixErr(error);
      if (!data) return { original: null, remixes: [] };
      const kids = await sb.from('remix_posts').select(REMIX_COLS).eq('parent_id', id).order('created_at', { ascending: false }).limit(200);
      if (kids.error) throw remixErr(kids.error);
      const rows = kids.data || [];
      const authors = await remixAuthors([data, ...rows]);
      return { original: { ...mapRemix(data, authors), remixCount: rows.length }, remixes: rows.map((r) => mapRemix(r, authors)) };
    },

    /** 期限、張數都由資料庫決定；回傳實際的 { createdAt, expiresAt }（已經上傳過同一個 id 也會回傳目前的） */
    async uploadRemix({ id, parentId = null, image, width, height, caption = '' }) {
      const row = { id, user_id: me.id, parent_id: parentId || null, image, width, height, caption: String(caption ?? '').trim() || null };
      const { data, error } = await sb.from('remix_posts').insert(row).select('created_at, expires_at').maybeSingle();
      if (error) {
        if (error.code === '23505') {
          const dup = await sb.from('remix_posts').select('created_at, expires_at').eq('id', id).maybeSingle();
          if (dup.data) return { createdAt: dup.data.created_at, expiresAt: dup.data.expires_at };
        }
        throw remixErr(error);
      }
      return { createdAt: data.created_at, expiresAt: data.expires_at };
    },

    /** 刪自己的作品；或刪貼在我的原創底下的二創（規則由資料庫的 RLS 決定）；刪原創會連同它的二創一起刪 */
    async deleteRemix(id) {
      const { error } = await sb.from('remix_posts').delete().eq('id', id);
      if (error) throw remixErr(error);
    },

    /** 二創區作品的圖片（Blob）：和好友的畫共用裝置快取（key 加上 remix: 前綴）；自己的作品本來就在本機存檔，不寫入快取 */
    fetchRemixBlob(id) {
      return getImageBlob(`remix:${id}`, async () => {
        const { data: row, error } = await sb.from('remix_posts').select('image, user_id, expires_at').eq('id', id).maybeSingle();
        if (error) throw remixErr(error);
        if (!row) throw new Error('這件作品已經不在了');
        if (typeof row.image !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(row.image)) throw new Error('圖片格式不正確');
        return { blob: dataURLToBlob(row.image), expiresAt: row.expires_at, skipStore: row.user_id === me?.id };
      });
    },

    // ── 許願池 ──

    /** 我自己許過的願望（新到舊）；資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED' */
    async listWishes() {
      const { data, error } = await sb.from('wishes').select('id, body, created_at').order('created_at', { ascending: false }).limit(50);
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('許願池') : friendly(error);
      return (data || []).map((w) => ({ id: w.id, body: w.body, createdAt: w.created_at }));
    },

    async addWish(body) {
      const { data, error } = await sb.from('wishes').insert({ body }).select('id, body, created_at').single();
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('許願池') : friendly(error);
      return { id: data.id, body: data.body, createdAt: data.created_at };
    },

    // ── 打氣區（所有人的留言，保留 3 天）──

    /** 最近 3 天、還沒過期的打氣留言（新到舊）；資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED' */
    async listCheers() {
      const { data, error } = await sb.from('cheers').select(CHEER_COLS)
        .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(200);
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('打氣區') : friendly(error);
      const rows = data || [];
      const byId = new Map();
      for (const part of chunk([...new Set(rows.map((r) => r.author))], 80)) {
        for (const p of await profileQuery((cols) => sb.from('profiles').select(cols).in('id', part))) byId.set(p.id, mapProfile(p));
      }
      return rows.map((r) => mapCheer(r, byId.get(r.author)));
    },

    async addCheer(body) {
      const { data, error } = await sb.from('cheers').insert({ body }).select(CHEER_COLS).single();
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('打氣區') : friendly(error);
      return mapCheer(data, me);
    },

    /** 只送 body；期限（expires_at）由資料庫固定，編輯不會延長 */
    async updateCheer(id, body) {
      const { data, error } = await sb.from('cheers').update({ body }).eq('id', id).select(CHEER_COLS).maybeSingle();
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('打氣區') : friendly(error);
      if (!data) throw new Error('這則打氣已經不見了（可能已過期或被刪除）');
      return mapCheer(data, me);
    },

    async deleteCheer(id) {
      const { error } = await sb.from('cheers').delete().eq('id', id);
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('打氣區') : friendly(error);
    },

    // ── 通知與戳好友 ──

    /** 還沒讀的通知數；資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED' */
    async unreadNotificationCount() {
      const { count, error } = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('通知') : friendly(error);
      return count || 0;
    },

    /**
     * 我的通知（新到舊）：{ id, kind: 'reply'|'poke'|'remix', remixId, actor, drawingId, commentId, createdAt, readAt, excerpt, parentBody }
     * excerpt = 回覆的完整內容、parentBody = 被回覆的那則留言。內容存在通知本身（body / parent_body）；
     * 資料庫還沒更新（沒有這兩欄）或舊通知沒有內容時，才退回去讀留言（貼文過期後可能讀不到，就沒有內容）。
     */
    async listNotifications(limit = 30) {
      const base = 'id, kind, actor, drawing_id, comment_id, created_at, read_at';
      const q = (cols) => sb.from('notifications').select(cols).order('created_at', { ascending: false }).limit(limit);
      let res = await q(`${base}, remix_id, body, parent_body`);
      if (res.error && isMissingSchema(res.error)) res = await q(`${base}, body, parent_body`); // 還沒重新執行 schema.sql：沒有 remix_id 欄位
      if (res.error && isMissingSchema(res.error)) res = await q(base); // 連 body 欄位也沒有
      const { data, error } = res;
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('通知') : friendly(error);
      const rows = data || [];
      if (!rows.length) return [];
      const actorIds = [...new Set(rows.map((r) => r.actor))];
      const profiles = await profileQuery((cols) => sb.from('profiles').select(cols).in('id', actorIds));
      const byId = new Map(profiles.map((p) => [p.id, mapProfile(p)]));
      // 沒有內容的回覆通知：從留言補（看不到或已刪除就沒有）
      const bodies = new Map();
      const parents = new Map();
      const cids = [...new Set(rows.filter((r) => r.kind === 'reply' && r.comment_id && !r.body).map((r) => r.comment_id))];
      if (cids.length) {
        const cres = await sb.from('drawing_comments').select('id, body, reply_to').in('id', cids);
        if (!cres.error) {
          for (const c of cres.data || []) bodies.set(c.id, c);
          const pids = [...new Set((cres.data || []).map((c) => c.reply_to).filter(Boolean))];
          if (pids.length) {
            const pres = await sb.from('drawing_comments').select('id, body').in('id', pids);
            if (!pres.error) for (const c of pres.data || []) parents.set(c.id, c.body);
          }
        }
      }
      return rows.map((r) => {
        const c = bodies.get(r.comment_id);
        return {
          id: r.id, kind: r.kind, drawingId: r.drawing_id, remixId: r.remix_id || null, commentId: r.comment_id, createdAt: r.created_at, readAt: r.read_at,
          actor: byId.get(r.actor) || { id: r.actor, username: '', displayName: '已離開的朋友' },
          excerpt: r.body || c?.body || '',
          parentBody: r.parent_body || (c?.reply_to ? parents.get(c.reply_to) : '') || '',
        };
      });
    },

    async markNotificationsRead() {
      const { error } = await sb.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('通知') : friendly(error);
    },

    /** 戳好友：回傳 'ok' | 'not_friends' | 'too_soon' */
    async pokeFriend(targetId) {
      const { data, error } = await sb.rpc('poke_friend', { target: targetId });
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('戳好友') : friendly(error);
      return String(data);
    },

    // ── 愛心（只有畫的主人看得到自己的數量；資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED'）──

    /** 這些畫裡，我按過愛心的 id（Set） */
    async likedIds(ids) {
      const list = [...new Set(ids)];
      const out = new Set();
      for (const part of chunk(list, 60)) {
        const { data, error } = await sb.from('drawing_likes').select('drawing_id').in('drawing_id', part);
        if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('愛心') : friendly(error);
        for (const r of data || []) out.add(r.drawing_id);
      }
      return out;
    },

    /** on = true 按愛心、false 收回；回傳最後的狀態 */
    async setHeart(drawingId, on) {
      const q = on
        ? await sb.from('drawing_likes').insert({ drawing_id: drawingId })
        : await sb.from('drawing_likes').delete().eq('drawing_id', drawingId).eq('liker', me.id);
      const { error } = q;
      if (error && !(on && error.code === '23505')) {
        if (isMissingSchema(error)) throw FEATURE_UNSUPPORTED('愛心');
        if (error.code === '42501' || /not live|own drawing/i.test(error.message || '')) {
          throw Object.assign(new Error('這張畫已經超過 24 小時，或不能給愛心'), { cause: error, code: 'HEART_REFUSED' });
        }
        throw friendly(error);
      }
      return on;
    },

    /** 我收到的愛心：{ received, spent, available } */
    async myHearts() {
      const { data, error } = await sb.rpc('my_hearts');
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('愛心') : friendly(error);
      const r = Array.isArray(data) ? data[0] : data;
      return { received: r?.received || 0, spent: r?.spent || 0, available: r?.available || 0 };
    },

    /** 我自己的這些畫各收到幾顆愛心（Map：畫 id → 數量） */
    async myDrawingHearts(ids) {
      const list = [...new Set(ids)];
      if (!list.length) return new Map();
      const { data, error } = await sb.rpc('my_drawing_hearts', { ids: list });
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('愛心') : friendly(error);
      return new Map((data || []).map((r) => [r.drawing_id, r.hearts]));
    },

    // ── 外框 ──

    /** 我擁有的外框：{ id: 'purchase' | 'achievement' } */
    async frameStatus() {
      const { data, error } = await sb.from('frame_unlocks').select('frame_id, source');
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('外框') : friendly(error);
      return Object.fromEntries((data || []).map((r) => [r.frame_id, r.source]));
    },

    /** 'ok' | 'already_owned' | 'not_enough_hearts' | 'not_for_sale' */
    async buyFrame(id) {
      const { data, error } = await sb.rpc('buy_frame', { p_frame: id });
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('外框') : friendly(error);
      return String(data);
    },

    /** 檢查成就並記錄今天有使用；回傳這次新解鎖的外框 id 陣列 */
    async claimFrameAchievements(localDay) {
      const { data, error } = await sb.rpc('claim_frame_achievements', { p_local_day: localDay });
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('外框') : friendly(error);
      return (data || []).map((x) => (typeof x === 'string' ? x : Object.values(x)[0]));
    },

    // ── 連勝寶石（連續上傳圖片的天數；資料庫還沒更新時丟出 code 'FEATURE_UNSUPPORTED'）──

    /** 這些人現在的連勝（Map：使用者 id → 天數；沒有連勝的不在裡面）；一次最多 200 人 */
    async userStreaks(ids) {
      const list = [...new Set(ids)].slice(0, 200);
      if (!list.length) return new Map();
      const { data, error } = await sb.rpc('user_streaks', { p_ids: list });
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('連勝寶石') : friendly(error);
      return new Map((data || []).map((r) => [r.user_id, Number(r.streak) || 0]));
    },

    /** 我自己的連勝：{ streak, best, lastDay（最近一次上傳的日期或 null） } */
    async myStreak() {
      const { data, error } = await sb.rpc('my_streak');
      if (error) throw isMissingSchema(error) ? FEATURE_UNSUPPORTED('連勝寶石') : friendly(error);
      const r = Array.isArray(data) ? data[0] : data;
      return { streak: Number(r?.streak) || 0, best: Number(r?.best) || 0, lastDay: r?.last_day || null };
    },

    /** 把自己已過期（超過 24 小時）的雲端副本刪掉，並順手清掉所有人已過期的資料；沒到期的不動 */
    async purgeMyPast() {
      const now = new Date().toISOString();
      await Promise.all([
        sb.from('drawings').delete().eq('user_id', me.id).lte('expires_at', now),
        sb.from('day_notes').delete().eq('user_id', me.id).lte('expires_at', now),
        sb.rpc('purge_expired'),
      ]);
      maintainImageCache();
    },
  };
  return api;
}

// 本機日曆存檔：所有的畫與文字記錄都永久存在這台裝置的 IndexedDB。
// 雲端只放 24 小時內的分享副本，這裡才是你真正的藝術日曆。

import { openDB, promisify, run } from './idb.js';

let dbp;
function db() {
  dbp ||= openDB('artday-archive', 3, (d, oldVersion) => {
    if (oldVersion < 1) {
      const drawings = d.createObjectStore('drawings', { keyPath: 'id' });
      drawings.createIndex('byUserDay', ['userId', 'day']);
      d.createObjectStore('notes', { keyPath: ['userId', 'day'] });
    }
    if (oldVersion < 2) {
      // 好友留在我的畫上的留言（雲端永久保存，這裡留一份，離線也看得到）
      const comments = d.createObjectStore('comments', { keyPath: 'id' });
      comments.createIndex('byDrawing', 'drawingId');
      comments.createIndex('byUserDay', ['userId', 'day']);
    }
    if (oldVersion < 3) {
      // 二創區：我自己貼過的原創與二創作品（和 drawings 分開放，所以不會算進日曆、連續天數、成就與「張作品」）
      d.createObjectStore('remix', { keyPath: 'id' }).createIndex('byUser', 'userId');
    }
  });
  return dbp;
}

const LOW = '0000-00-00';
const HIGH = '9999-99-99';
const range = (userId, from = LOW, to = HIGH) => IDBKeyRange.bound([userId, from], [userId, to]);
const byCreated = (a, b) => a.createdAt - b.createdAt;

// ── 圖片與文字貼文 ───────────────────────────────
//
// 兩種貼文放在同一個 drawings 資料表：
//   • 圖片貼文：{ id, userId, day, blob, thumb, width, height, createdAt, source, cloud }（沒有 kind，或 kind = 'image'）
//   • 文字貼文：{ id, userId, day, kind: 'text', body, createdAt, cloud, sharedUntil?, editedAt? }（沒有 blob、thumb）
// 為了不讓文字貼文混進只想處理「圖片」的地方（縮圖、存到相簿、張數、連續天數、成就），
// drawingsOfDay / drawingsInRange 預設只回傳圖片；要文字貼文用 textsOfDay / textsInRange，兩種都要傳 { kind: 'all' }。

export const isTextPost = (d) => d?.kind === 'text';
export const isImagePost = (d) => !!d && d.kind !== 'text';
const ofKind = (list, kind) => (kind === 'all' ? list : kind === 'text' ? list.filter(isTextPost) : list.filter(isImagePost));

export function putDrawing(rec) {
  return run(db(), 'drawings', 'readwrite', ({ drawings }) => promisify(drawings.put(rec)));
}

export function getDrawing(id) {
  return run(db(), 'drawings', 'readonly', ({ drawings }) => promisify(drawings.get(id)));
}

export function deleteDrawing(id) {
  return run(db(), 'drawings', 'readwrite', ({ drawings }) => promisify(drawings.delete(id)));
}

export async function drawingsOfDay(userId, day, opts) {
  const list = await drawingsInRange(userId, day, day, opts);
  return list.sort(byCreated);
}

/** opts.kind：'image'（預設）| 'text' | 'all' */
export function drawingsInRange(userId, from, to, { kind = 'image' } = {}) {
  return run(db(), 'drawings', 'readonly', ({ drawings }) =>
    promisify(drawings.index('byUserDay').getAll(range(userId, from, to)))).then((list) => ofKind(list, kind));
}

export const textsOfDay = (userId, day) => drawingsOfDay(userId, day, { kind: 'text' });
export const textsInRange = (userId, from, to) => drawingsInRange(userId, from, to, { kind: 'text' });

/** 更新符合條件的圖片（例如把過去的「已同步」標記成「只在本機」） */
export function updateDrawings(userId, filter, patch) {
  return run(db(), 'drawings', 'readwrite', ({ drawings }) => new Promise((resolve, reject) => {
    let n = 0;
    const req = drawings.index('byUserDay').openCursor(range(userId));
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve(n);
      if (filter(cur.value)) { cur.update({ ...cur.value, ...patch(cur.value) }); n++; }
      cur.continue();
    };
  }));
}

// ── 二創區（我貼過的原創與二創作品）──────────────────
//
// { id, userId, parentId|null, day, blob, thumb, width, height, caption, createdAt, expiresAt, source }
// 放在自己的資料表（不是 drawings）：不會出現在日曆、不算連續天數／成就／「張作品」；雲端的期限到了或被刪除，這裡仍然留著。

export function putRemix(rec) {
  return run(db(), 'remix', 'readwrite', ({ remix }) => promisify(remix.put(rec)));
}

export function getRemix(id) {
  return run(db(), 'remix', 'readonly', ({ remix }) => promisify(remix.get(id)));
}

export function deleteRemix(id) {
  return run(db(), 'remix', 'readwrite', ({ remix }) => promisify(remix.delete(id)));
}

/** 我貼過的全部（新到舊） */
export async function listRemix(userId) {
  const list = await run(db(), 'remix', 'readonly', ({ remix }) => promisify(remix.index('byUser').getAll(userId)));
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

// ── 文字記錄 ─────────────────────────────────────

export async function getNote(userId, day) {
  const rec = await run(db(), 'notes', 'readonly', ({ notes }) => promisify(notes.get([userId, day])));
  return rec ? rec.text : '';
}

export function putNote(userId, day, text) {
  return run(db(), 'notes', 'readwrite', ({ notes }) => promisify(
    text.trim() ? notes.put({ userId, day, text, updatedAt: Date.now() }) : notes.delete([userId, day]),
  ));
}

export function notesInRange(userId, from, to) {
  return run(db(), 'notes', 'readonly', ({ notes }) => promisify(notes.getAll(range(userId, from, to))));
}

// ── 留言（別人留在「我的畫」上的字）──────────────────

const plainComment = (userId, c) => ({
  id: c.id, drawingId: c.drawingId, userId, day: c.day, author: c.author, body: c.body, createdAt: c.createdAt, replyTo: c.replyTo || null,
});

/** 以雲端最新的結果覆蓋這些畫的留言快取（雲端已刪除的留言也會從快取消失） */
export function replaceComments(userId, drawingIds, comments) {
  return run(db(), 'comments', 'readwrite', async ({ comments: store }) => {
    const ids = new Set(drawingIds);
    for (const id of ids) {
      const keys = await promisify(store.index('byDrawing').getAllKeys(id));
      keys.forEach((k) => store.delete(k));
    }
    for (const c of comments) if (ids.has(c.drawingId)) store.put(plainComment(userId, c));
  });
}

export function putComment(userId, comment) {
  return run(db(), 'comments', 'readwrite', ({ comments }) => promisify(comments.put(plainComment(userId, comment))));
}

export function deleteComment(id) {
  return run(db(), 'comments', 'readwrite', ({ comments }) => promisify(comments.delete(id)));
}

/** 這些畫的本機留言快取，依時間排序 */
export function commentsOfDrawings(drawingIds) {
  return run(db(), 'comments', 'readonly', async ({ comments }) => {
    const lists = await Promise.all(drawingIds.map((id) => promisify(comments.index('byDrawing').getAll(id))));
    return lists.flat().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  });
}

export function commentsInRange(userId, from, to) {
  return run(db(), 'comments', 'readonly', ({ comments }) =>
    promisify(comments.index('byUserDay').getAll(range(userId, from, to))));
}

// ── 統計 ─────────────────────────────────────────

/** 回傳 { drawingDays:Set, noteDays:Set, drawingCount }（只算圖片貼文） */
export function activity(userId) {
  return run(db(), ['drawings', 'notes'], 'readonly', ({ drawings, notes }) => Promise.all([
    new Promise((resolve, reject) => {
      const days = new Set();
      let count = 0;
      const req = drawings.index('byUserDay').openCursor(range(userId));
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return resolve({ days, count });
        if (isImagePost(cur.value)) { // 文字貼文不算「畫畫的日子」與「張作品」
          days.add(cur.key[1]);
          count++;
        }
        cur.continue();
      };
    }),
    promisify(notes.getAllKeys(range(userId))),
  ]).then(([d, noteKeys]) => ({
    drawingDays: d.days,
    drawingCount: d.count,
    noteDays: new Set(noteKeys.map((k) => k[1])),
  })));
}

// ── 備份 ─────────────────────────────────────────

const blobToDataURL = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export async function exportArchive(user) {
  const [all, notes, comments, remix] = await Promise.all([
    drawingsInRange(user.id, LOW, HIGH, { kind: 'all' }),
    notesInRange(user.id, LOW, HIGH),
    commentsInRange(user.id, LOW, HIGH),
    listRemix(user.id),
  ]);
  const remixOut = [];
  for (const r of [...remix].reverse()) {
    if (!r.blob) continue;
    remixOut.push({
      id: r.id, parentId: r.parentId || null, day: r.day, createdAt: r.createdAt, expiresAt: r.expiresAt || null,
      width: r.width, height: r.height, caption: r.caption || '', source: r.source || 'upload', image: await blobToDataURL(r.blob),
    });
  }
  all.sort(byCreated);
  const out = [];
  for (const d of all) {
    if (isTextPost(d)) { // 文字貼文：沒有圖片，只存文字
      out.push({ id: d.id, day: d.day, createdAt: d.createdAt, kind: 'text', body: d.body || '' });
      continue;
    }
    out.push({
      id: d.id, day: d.day, createdAt: d.createdAt, width: d.width, height: d.height,
      source: d.source || 'upload', image: await blobToDataURL(d.blob),
    });
  }
  return {
    app: 'art-day', version: 1, exportedAt: new Date().toISOString(),
    username: user.username,
    notes: notes.map((n) => ({ day: n.day, text: n.text, updatedAt: n.updatedAt })),
    comments: comments.map((c) => ({ id: c.id, drawingId: c.drawingId, day: c.day, author: c.author, body: c.body, createdAt: c.createdAt })),
    drawings: out,
    remix: remixOut, // 二創區的作品（舊版備份沒有這個欄位）
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validText = (d) => !!d && d.kind === 'text' && !!d.id && DAY_RE.test(d.day) && typeof d.body === 'string' && !!d.body.trim();
const validDrawing = (d) => !!d && d.kind !== 'text' && !!d.id && DAY_RE.test(d.day) && typeof d.image === 'string';
const validNote = (n) => !!n && DAY_RE.test(n.day) && typeof n.text === 'string' && !!n.text.trim();
const NOT_BACKUP = '這不是 Art Day 的存檔。請選擇在「我的 → 匯出備份」得到的 .json 檔';

/** 讀備份檔的文字並檢查格式；回傳 { data, summary:{ username, drawings, texts, notes } }，不對就丟出白話的錯誤 */
export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(NOT_BACKUP); }
  if (!data || typeof data !== 'object' || data.app !== 'art-day' || !Array.isArray(data.drawings)) throw new Error(NOT_BACKUP);
  const username = String(data.username || '').trim().replace(/^@/, '').toLowerCase();
  return {
    data,
    summary: {
      username,
      drawings: data.drawings.filter(validDrawing).length,
      texts: data.drawings.filter(validText).length,
      notes: (Array.isArray(data.notes) ? data.notes : []).filter(validNote).length,
    },
  };
}

/** 匯入備份；makeThumb(blob) 用來重新產生縮圖；onProgress(done, total) 回報進度。回傳 { added: 新增的圖片張數, texts: 新增的文字貼文數 } */
export async function importArchive(userId, data, { makeThumb, dataURLToBlob, onProgress }) {
  if (!data || data.app !== 'art-day' || !Array.isArray(data.drawings)) {
    throw new Error('這不是 Art Day 的備份檔');
  }
  let added = 0;
  let addedTexts = 0;
  let done = 0;
  const total = data.drawings.length;
  for (const d of data.drawings) {
    onProgress?.(done++, total);
    if (validText(d)) { // 文字貼文：只放進日曆，不會再上傳（已經過了分享期限）
      if (!(await getDrawing(d.id))) {
        await putDrawing({ id: d.id, userId, day: d.day, kind: 'text', body: d.body.slice(0, 500), createdAt: d.createdAt || Date.now(), cloud: 'local' });
        addedTexts++;
      }
      continue;
    }
    if (!validDrawing(d)) continue;
    const existing = await getDrawing(d.id);
    if (existing) continue;
    const blob = dataURLToBlob(d.image);
    await putDrawing({
      id: d.id, userId, day: d.day, blob, thumb: await makeThumb(blob),
      width: d.width, height: d.height, createdAt: d.createdAt || Date.now(),
      source: d.source || 'upload', cloud: 'local',
    });
    added++;
  }
  onProgress?.(total, total);
  for (const r of Array.isArray(data.remix) ? data.remix : []) { // 二創區的作品：放回自己的存檔（不會再上傳）
    if (!r || !r.id || typeof r.image !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day || '')) continue;
    if (await getRemix(r.id)) continue;
    const blob = dataURLToBlob(r.image);
    await putRemix({
      id: r.id, userId, parentId: r.parentId || null, day: r.day, blob, thumb: await makeThumb(blob),
      width: r.width, height: r.height, caption: String(r.caption || '').slice(0, 100),
      createdAt: r.createdAt || Date.now(), expiresAt: r.expiresAt || null, source: r.source || 'upload',
    });
  }
  for (const n of data.notes || []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(n.day) || typeof n.text !== 'string') continue;
    const current = await getNote(userId, n.day);
    if (!current) await putNote(userId, n.day, n.text);
  }
  for (const c of data.comments || []) {
    if (!c.id || !c.drawingId || !/^\d{4}-\d{2}-\d{2}$/.test(c.day) || typeof c.body !== 'string' || !c.author) continue;
    await putComment(userId, { ...c, body: c.body.slice(0, 200) });
  }
  return { added, texts: addedTexts };
}

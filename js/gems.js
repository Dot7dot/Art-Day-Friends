// 連勝寶石：每一階一顆小小的刻面寶石（內嵌 SVG，24×24；沒有 id、沒有漸層，同一頁可以放很多顆）。
// 純資料與字串，不碰 DOM；徽章、慶祝視窗與頭像外框（frames.js）共用。
//
// ⚠ 門檻要和 supabase/schema.sql 的 claim_frame_achievements（gem_* 外框）一致。

const n1 = (n) => Math.round(n * 10) / 10;
const path = (pts, fill, extra = '') => `<path d="M${pts.map((p) => `${n1(p[0])} ${n1(p[1])}`).join('L')}Z" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;

/** 四角閃光（中心 x,y、半徑 r）；class gem-sp 會閃爍（見 css） */
export function sparklePath(x, y, r, fill = '#fff', extra = '') {
  const k = r * 0.28;
  const d = `M${n1(x)} ${n1(y - r)}L${n1(x + k)} ${n1(y - k)}L${n1(x + r)} ${n1(y)}L${n1(x + k)} ${n1(y + k)}L${n1(x)} ${n1(y + r)}L${n1(x - k)} ${n1(y + k)}L${n1(x - r)} ${n1(y)}L${n1(x - k)} ${n1(y - k)}Z`;
  return `<path class="gem-sp" d="${d}" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;
}

// a 最亮、b 偏亮、c 中間、d 最暗、e 底色、o 輪廓
const PAL = [
  { a: '#FFA0AC', b: '#F55A72', c: '#DB2F50', d: '#A21433', e: '#E8425F', o: '#7A0E27' }, // 紅寶石
  { a: '#E8CCFF', b: '#BC92F2', c: '#9D6EDD', d: '#6E46B1', e: '#AA83E8', o: '#4C2D86' }, // 紫水晶
  { a: '#A8D5FF', b: '#5FA6F7', c: '#3C7EE2', d: '#2355B4', e: '#4D91F0', o: '#1A3E88' }, // 藍寶石
  { a: '#B0F3CB', b: '#52D28D', c: '#27B06E', d: '#12824F', e: '#3AC27E', o: '#0B5B38' }, // 祖母綠
  { a: '#FFF3A8', b: '#FFDB52', c: '#F2B51E', d: '#C58809', e: '#F8C834', o: '#8A5A04' }, // 黃金
  { a: '#FFFFFF', b: '#E6F7FF', c: '#C2E8FB', d: '#8FCBEE', e: '#D6F0FF', o: '#4FA2D6' }, // 鑽石
  { a: '#FF9BE0', b: '#FFE35A', c: '#52E1FF', d: '#7B72FF', e: '#6BF5A0', o: '#6B4FD0' }, // 彩虹寶石
];

/** 每一階：min = 連勝天數門檻、name = 中文名、frame = 解鎖的外框 id（要和 frames.js、schema.sql 一致） */
export const GEM_TIERS = [
  { min: 1, key: 'ruby', name: '紅寶石', frame: 'gem_ruby', pal: PAL[0] },
  { min: 5, key: 'amethyst', name: '紫水晶', frame: 'gem_amethyst', pal: PAL[1] },
  { min: 10, key: 'sapphire', name: '藍寶石', frame: 'gem_sapphire', pal: PAL[2] },
  { min: 20, key: 'emerald', name: '祖母綠', frame: 'gem_emerald', pal: PAL[3] },
  { min: 30, key: 'gold', name: '黃金', frame: 'gem_gold', pal: PAL[4] },
  { min: 50, key: 'diamond', name: '鑽石', frame: 'gem_diamond', pal: PAL[5] },
  { min: 100, key: 'rainbow', name: '彩虹寶石', frame: 'gem_rainbow', pal: PAL[6] },
];

/** 連勝天數 → 階（0–6）；沒有連勝回傳 -1 */
export function gemTier(n) {
  let t = -1;
  for (let i = 0; i < GEM_TIERS.length; i++) if (n >= GEM_TIERS[i].min) t = i;
  return t;
}

// ── 各階的外型（24×24）──
const A = [6.5, 4]; const B = [17.5, 4]; const C = [22, 9.5]; const D = [12, 21.5]; const E = [2, 9.5];
const F = [8.8, 9.5]; const G = [15.2, 9.5];

/** 經典的鑽石切面（側面）：桌面、冠部、亭部共 6 個面 */
function brilliant(p, { rainbow = false, lines = false } = {}) {
  const st = `stroke="${p.o}" stroke-width=".9" stroke-linejoin="round"`;
  const f = rainbow ? [p.a, p.b, p.c, p.d, p.e] : [p.a, p.b, p.c, p.d, p.e];
  let s = path([A, B, G, F], f[0], st) + path([E, A, F], f[1], st) + path([B, C, G], rainbow ? '#FF8A5C' : f[2], st)
    + path([E, F, D], rainbow ? f[4] : f[2], st) + path([F, G, D], rainbow ? f[3] : f[4], st) + path([G, C, D], rainbow ? '#C06BFF' : f[3], st);
  if (lines) s += `<path d="M12 4L8.8 9.5M12 4l3.2 5.5M12 9.5v12" stroke="${p.o}" stroke-width=".5" stroke-opacity=".45" fill="none" stroke-linecap="round"/>`;
  s += path([[8.1, 5.1], [11.4, 5.1], [10.3, 7.7], [7.7, 7.7]], '#fff', 'fill-opacity=".6"');
  return s;
}

/** 紫水晶：一根六角水晶柱，旁邊有兩根小的 */
function crystal(p) {
  const st = `stroke="${p.o}" stroke-width=".9" stroke-linejoin="round"`;
  let s = path([[1.8, 18.5], [1.8, 13.5], [3.8, 10], [5.8, 13.5], [5.8, 19]], p.c, st) + path([[1.8, 13.5], [3.8, 10], [3.8, 19.2], [1.8, 18.5]], p.b, st);
  s += path([[18.4, 19.5], [18.4, 14.6], [20.4, 11.2], [22.4, 14.6], [22.4, 18.5]], p.d, st) + path([[18.4, 14.6], [20.4, 11.2], [20.4, 20], [18.4, 19.5]], p.c, st);
  s += path([[7, 7], [12, 2.2], [12, 7]], p.a, st) + path([[12, 2.2], [17, 7], [12, 7]], p.b, st);
  s += path([[7, 7], [12, 7], [12, 21.8], [7, 19]], p.b, st) + path([[12, 7], [17, 7], [17, 19], [12, 21.8]], p.d, st);
  s += path([[8.2, 8.6], [9.8, 8.6], [9.8, 16.4], [8.2, 15.6]], '#fff', 'fill-opacity=".5"');
  return s;
}

/** 藍寶石：六角星切（從上面看），外圈 6 面 + 中間一顆六角 */
function hexStar(p) {
  const st = `stroke="${p.o}" stroke-width=".9" stroke-linejoin="round"`;
  const ang = [0, 60, 120, 180, 240, 300].map((a) => (a * Math.PI) / 180);
  const out = ang.map((a) => [12 + 9.8 * Math.cos(a), 12.4 + 9.8 * Math.sin(a)]);
  const inn = ang.map((a) => [12 + 4.7 * Math.cos(a), 12.4 + 4.7 * Math.sin(a)]);
  const fills = [p.c, p.d, p.c, p.b, p.a, p.b]; // 右 → 右下 → 左下 → 左 → 左上 → 右上（依序）
  let s = '';
  for (let i = 0; i < 6; i++) s += path([out[i], out[(i + 1) % 6], inn[(i + 1) % 6], inn[i]], fills[i], st);
  s += path(inn, p.e, st);
  s += path([[10.2, 9.6], [13, 9.6], [12, 11.6], [9.6, 11.6]], '#fff', 'fill-opacity=".55"');
  return s;
}

/** 祖母綠：階梯切（八角形，一圈一圈往內） */
function stepCut(p) {
  const st = `stroke="${p.o}" stroke-width=".9" stroke-linejoin="round"`;
  const o = [[7, 3.2], [17, 3.2], [21.8, 8], [21.8, 17], [17, 21.8], [7, 21.8], [2.2, 17], [2.2, 8]];
  const i = [[8.6, 6.8], [15.4, 6.8], [18, 9.4], [18, 15.6], [15.4, 18.2], [8.6, 18.2], [6, 15.6], [6, 9.4]];
  const fills = [p.a, p.b, p.c, p.d, p.d, p.c, p.b, p.a];
  let s = '';
  for (let k = 0; k < 8; k++) s += path([o[k], o[(k + 1) % 8], i[(k + 1) % 8], i[k]], fills[k], st);
  s += path(i, p.e, st);
  s += path([[9.6, 9.8], [14.4, 9.8], [14.4, 15.2], [9.6, 15.2]], p.c, `stroke="${p.o}" stroke-width=".6" stroke-opacity=".7"`);
  s += path([[10.4, 10.6], [12.6, 10.6], [10.4, 13]], '#fff', 'fill-opacity=".55"');
  return s;
}

/** 黃金：兩塊疊起來的金磚 */
function ingots(p) {
  const st = `stroke="${p.o}" stroke-width=".9" stroke-linejoin="round"`;
  const bar = (x0, y0, w, h, slant) => path([[x0 + slant, y0], [x0 + w - slant, y0], [x0 + w, y0 + h * 0.42], [x0, y0 + h * 0.42]], p.a, st)
    + path([[x0, y0 + h * 0.42], [x0 + w, y0 + h * 0.42], [x0 + w - 0.8, y0 + h], [x0 + 0.8, y0 + h]], p.c, st)
    + path([[x0 + 0.8 + w * 0.12, y0 + h * 0.58], [x0 + w * 0.42, y0 + h * 0.58], [x0 + w * 0.38, y0 + h * 0.8], [x0 + 0.8 + w * 0.1, y0 + h * 0.8]], '#fff', 'fill-opacity=".5"');
  return bar(1.2, 13, 21.6, 8.6, 3.2) + bar(6.2, 4.6, 11.6, 8.4, 2.2);
}

const SHAPES = [
  (p) => brilliant(p), crystal, hexStar, stepCut, ingots,
  (p) => brilliant(p, { lines: true }), (p) => brilliant(p, { rainbow: true, lines: true }),
];

/** 每階額外的閃光（越高階越多）：[x, y, r, 動畫延遲 s] */
const SPARKLES = [
  [[20.6, 3.6, 2.4, 0]],
  [[20.4, 3.4, 2.4, 0], [3.4, 4.2, 1.6, 0.9]],
  [[20.6, 3.4, 2.6, 0], [3.2, 4.6, 1.7, 1.1]],
  [[21, 3.2, 2.6, 0], [3, 3.6, 1.8, 0.8], [21.4, 20.4, 1.5, 1.6]],
  [[21, 3, 2.9, 0], [3.4, 3.6, 2, 0.7], [21.6, 19.6, 1.7, 1.4]],
  [[20.6, 3, 3.2, 0], [3.2, 3.4, 2.2, 0.5], [21.8, 19, 2, 1.1], [2.8, 19.6, 1.6, 1.7]],
  [[20.8, 2.8, 3.4, 0], [3, 3.2, 2.4, 0.4], [22, 18.6, 2.2, 0.9], [2.6, 19.8, 1.8, 1.4], [12, 1.8, 1.5, 1.9]],
];

/** 一顆寶石的內容（24×24 座標，不含外層 <svg>）；sparkles = false 時不加閃光（頭像外框自己放） */
export function gemInner(tier, { sparkles = true } = {}) {
  const t = GEM_TIERS[tier];
  if (!t) return '';
  let s = SHAPES[tier](t.pal);
  if (sparkles) {
    SPARKLES[tier].forEach(([x, y, r, dl], i) => {
      const sp = sparklePath(x, y, r, '#fff', `stroke="${t.pal.c}" stroke-width=".8" stroke-linejoin="round" style="animation-delay:${dl}s"`);
      s += i === 0 ? sp : `<g class="${i >= 3 ? 'spx3 ' : ''}spx1">${sp}</g>`; // 小尺寸時只留最大的閃光
    });
  }
  return s;
}

/** 頭像外框上的小寶石：一律用經典的切面外型（比較容易在很小的尺寸看清楚），顏色依階層 */
export function brilliantInner(tier) {
  const t = GEM_TIERS[tier];
  return t ? brilliant(t.pal, { rainbow: tier === 6, lines: tier >= 5 }) : '';
}

const cache = new Map();
/** 寶石的 <svg>（size 為邊長 px） */
export function gemSvg(tier, size = 18) {
  if (!GEM_TIERS[tier]) return '';
  const key = `${tier}`;
  if (!cache.has(key)) cache.set(key, gemInner(tier));
  return `<svg class="gem-svg" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${cache.get(key)}</svg>`;
}

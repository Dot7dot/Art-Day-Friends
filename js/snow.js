// 聖誕主題的飄雪：一張固定在畫面上的小畫布（不擋點擊），幾十片雪花慢慢飄。
// 只在聖誕主題、而且沒有開啟「減少動態」時才跑；分頁在背景時暫停。

const COUNT = 42;
let canvas = null, ctx = null, raf = 0, flakes = [], last = 0, w = 0, h = 0, dpr = 1;
let wired = false;

const rnd = (a, b) => a + Math.random() * (b - a);

function spawn(fromTop) {
  const big = Math.random() < 0.22;
  return {
    x: rnd(0, w), y: fromTop ? rnd(-20, -4) : rnd(0, h),
    r: big ? rnd(3.4, 5.2) : rnd(1.4, 3), star: big,
    vy: rnd(22, 46), sway: rnd(8, 26), ph: rnd(0, 6.28), sp: rnd(.4, 1.1), a: rnd(.45, .8), rot: rnd(0, 3), vr: rnd(-.6, .6),
  };
}

function resize() {
  if (!canvas) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  w = window.innerWidth; h = window.innerHeight;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawFlake(f, t) {
  const x = f.x + Math.sin(t * f.sp + f.ph) * f.sway;
  ctx.globalAlpha = f.a;
  if (f.star) {
    ctx.save();
    ctx.translate(x, f.y); ctx.rotate(f.rot);
    ctx.strokeStyle = 'rgba(255,255,255,.98)'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(96,140,180,.65)'; ctx.shadowBlur = 2;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) { const a = (i * Math.PI) / 3; ctx.moveTo(Math.cos(a) * f.r, Math.sin(a) * f.r); ctx.lineTo(-Math.cos(a) * f.r, -Math.sin(a) * f.r); }
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.beginPath(); ctx.arc(x, f.y, f.r, 0, 6.2832);
    ctx.fillStyle = '#fff'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(120,160,200,.4)'; ctx.stroke();
  }
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - (last || now)) / 1000);
  last = now;
  ctx.clearRect(0, 0, w, h);
  const t = now / 1000;
  for (const f of flakes) {
    f.y += f.vy * dt; f.rot += f.vr * dt;
    if (f.y > h + 8) Object.assign(f, spawn(true), { x: rnd(0, w) });
    drawFlake(f, t);
  }
  ctx.globalAlpha = 1;
}

function run() {
  if (raf || !canvas) return;
  last = 0; raf = requestAnimationFrame(frame);
}
function halt() { if (raf) cancelAnimationFrame(raf); raf = 0; }

const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const isXmas = () => document.documentElement.getAttribute('data-theme') === 'xmas';

function wire() {
  if (wired) return;
  wired = true;
  window.addEventListener('resize', () => { resize(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) halt(); else if (canvas && isXmas() && !reduced()) run(); });
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => syncSnow());
}

/** 依目前主題與「減少動態」設定，開始或停止飄雪 */
export function syncSnow() {
  const want = isXmas() && !reduced();
  if (!want) {
    halt();
    if (canvas) { canvas.remove(); canvas = null; ctx = null; flakes = []; }
    return;
  }
  wire();
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'snow-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);
    ctx = canvas.getContext('2d');
    resize();
    flakes = Array.from({ length: COUNT }, () => spawn(false));
  }
  if (!document.hidden) run();
}

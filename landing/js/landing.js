import { mountDiabinho } from './diabo3d.js';

const hero = document.querySelector('.hero');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- abertura: partículas formam PARTICOLAS e se desfazem revelando o herói
async function intro() {
  const box = document.getElementById('intro');
  if (reduce || sessionStorage.getItem('pt-intro')) { box.remove(); return; }
  sessionStorage.setItem('pt-intro', '1');
  const cv = box.querySelector('canvas'), cx = cv.getContext('2d');
  const img = new Image(); img.src = 'landing/assets/particolas-logo-branco.svg';
  await img.decode();
  const dpr = Math.min(2, devicePixelRatio), W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const lw = Math.min(W * 0.78, 1200), lh = lw * img.naturalHeight / img.naturalWidth, ox = (W - lw) / 2, oy = (H - lh) / 2;
  const g = document.createElement('canvas'); g.width = Math.ceil(lw); g.height = Math.ceil(lh);
  const gc = g.getContext('2d', { willReadFrequently: true }); gc.drawImage(img, 0, 0, lw, lh);
  const d = gc.getImageData(0, 0, g.width, g.height).data, pitch = Math.max(4, Math.round(lw / 160));
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const P = [];
  for (let y = pitch / 2; y < lh; y += pitch) for (let x = pitch / 2; x < lw; x += pitch) {
    const i = ((y | 0) * g.width + (x | 0)) * 4; if (d[i + 3] < 140) continue;
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const c = r > 170 && gg < 120 && b < 120 ? '#E5372A' : b > 150 && r < 130 ? '#2557E6' : r > 190 && gg > 120 && b < 120 ? '#F4B324' : '#F4F1EA';
    const a = rnd() * Math.PI * 2, R = Math.max(W, H) * (0.5 + rnd() * 0.5);
    P.push({ hx: ox + x, hy: oy + y, sx: W / 2 + Math.cos(a) * R, sy: H / 2 + Math.sin(a) * R, ex: ox + x + (200 + rnd() * 700) * (0.3 + x / lw), ey: oy + y + (rnd() - 0.5) * 260, d: rnd() * 0.25, sz: pitch * 0.74, c });
  }
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const T0 = performance.now(), IN = 1000, HOLD = 650, OUT = 800;
  let done = false;
  const finish = () => { if (done) return; done = true; box.classList.add('out'); hero.classList.add('in'); setTimeout(() => box.remove(), 600); };
  box.addEventListener('pointerdown', finish); addEventListener('keydown', finish, { once: true });
  (function tick(now) {
    if (done && !box.isConnected) return;
    const t = now - T0; cx.clearRect(0, 0, W, H);
    for (const p of P) {
      let x, y;
      if (t < IN) { const k = ease(Math.min(1, Math.max(0, (t / IN - p.d) / (1 - p.d)))); x = p.sx + (p.hx - p.sx) * k; y = p.sy + (p.hy - p.sy) * k; }
      else if (t < IN + HOLD) { x = p.hx; y = p.hy; }
      else { const k = ease(Math.min(1, Math.max(0, ((t - IN - HOLD) / OUT - p.d * (p.hx - ox) / lw) / 0.75))); x = p.hx + (p.ex - p.hx) * k; y = p.hy + (p.ey - p.hy) * k; }
      cx.fillStyle = p.c; cx.fillRect(x - p.sz / 2, y - p.sz / 2, p.sz, p.sz);
    }
    if (t > IN + HOLD + OUT * 0.35) finish();
    if (t < IN + HOLD + OUT + 200) requestAnimationFrame(tick);
  })(T0);
}

// ---------- herói 3D
async function heroGL() {
  const stage = document.getElementById('stage'), tagT = document.getElementById('tagThread'), tagP = document.getElementById('tagParts'), hint = document.getElementById('hint');
  let touched = false;
  const d = await mountDiabinho(document.getElementById('gl'), {
    url: 'landing/assets/diabinho-partes.glb', explode: 0, yaw: -0.4, zoom: 1.48, lift: 28, spread: 14,
    onFrame(s, project, a) {
      const vis = s.explode > 0.45 ? 1 : 0;
      const n = project(a.neck), t = project(a.top), w = stage.clientWidth;
      tagT.style.left = Math.min(w - 90, n.x + 150) + 'px'; tagT.style.top = n.y + 'px'; tagT.style.opacity = vis;
      tagP.style.left = Math.max(90, t.x - 190) + 'px'; tagP.style.top = (t.y + 70) + 'px'; tagP.style.opacity = vis;
    },
  });
  // sem mouse: respira sozinho; com mouse: posição horizontal no palco controla a explosão
  const fine = matchMedia('(pointer: fine)').matches;
  if (fine) stage.addEventListener('pointermove', (e) => { const r = stage.getBoundingClientRect(); touched = true; hint.style.opacity = 0; d.explode = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width * 1.25 - 0.05)); });
  if (fine) stage.addEventListener('pointerleave', () => { d.explode = 0.55; });
  const t0 = performance.now();
  (function idle(now) { if (!touched && !reduce) d.explode = 0.5 + 0.5 * Math.sin((now - t0) / 1600 - Math.PI / 2); if (!touched) requestAnimationFrame(idle); })(t0);
  if (reduce) d.explode = 0.7;
}

// ---------- app ao vivo, só quando pedido
const loadApp = () => {
  const v = document.getElementById('appView'); if (v.querySelector('iframe')) return;
  const f = document.createElement('iframe'); f.src = 'app.html?demo=1'; f.title = 'PARTICOLAS, ferramenta com exemplo carregado';
  v.replaceChildren(f);
};
document.getElementById('loadApp').addEventListener('click', loadApp);
// carrega sozinho quando a seção chega perto da tela
if (matchMedia('(min-width: 768px)').matches) new IntersectionObserver((es, io) => { if (es.some((e) => e.isIntersecting)) { loadApp(); io.disconnect(); } }, { rootMargin: '200px' }).observe(document.getElementById('appView'));

intro().then(() => { if (!document.getElementById('intro')) hero.classList.add('in'); });
heroGL();

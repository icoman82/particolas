import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as G from './geom.js';
import { load3MF } from './load3mf.js';
import { loadGLB } from './loadglb.js';
import { build3MF, buildSTLZip, download } from './export.js';
import { checkMesh, repairMesh, simplifyMesh } from './meshcheck.js';

const $ = (id) => document.getElementById(id);

// ============ cena ============
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15171c);
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 20000);
camera.up.set(0, 0, 1);
camera.position.set(160, -220, 160);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1, -1.5, 2);
camera.add(sun);
scene.add(camera);
const grid = new THREE.GridHelper(256, 26, 0x3a4150, 0x262b34);
grid.rotation.x = Math.PI / 2;
scene.add(grid);
const colorGroup = new THREE.Group(), partGroup = new THREE.Group(), helperGroup = new THREE.Group();
scene.add(colorGroup, partGroup, helperGroup);

function resize() {
  const r = view.getBoundingClientRect();
  renderer.setSize(r.width, r.height);
  camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

// ============ estado ============
const S = {
  src: null,        // { objects:[{name,pos,tri,label,rgb,uv,samp,cen,fn,area,adj}], palette:[{hex}], base }
  parts: [],        // { id, name, color, man, mesh, visible }
  mode: 'none',     // 'colors' | 'parts'
  tool: null,
  active: 0,        // cor ativa do pincel
  sel: new Set(),
  undo: [],
  redo: [],
  cut: { axis: 'z', faceN: null },
  nextId: 1,
};

const status = (t, warn) => { $('status').innerHTML = warn ? `<span class="warn">${t}</span>` : t; };
async function busy(msg, fn) {
  $('busyMsg').textContent = msg;
  $('busy').classList.add('show');
  await new Promise((r) => setTimeout(r, 30));
  try { return await fn(); }
  catch (e) { console.error(e); status('Erro: ' + (e.message || e), true); }
  finally { $('busy').classList.remove('show'); }
}

// ============ cores (OKLab) ============
const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
function oklab(r, g, b) {
  r = lin(r); g = lin(g); b = lin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const hexToRgb = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const rgbToHex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** agrupa as cores brutas dos triângulos em k cores (k-means em OKLab, ponderado por área) */
function quantize(k) {
  const bins = new Map();
  for (const o of S.src.objects) {
    for (let f = 0; f < o.area.length; f++) {
      const r = o.rgb[f * 3], g = o.rgb[f * 3 + 1], b = o.rgb[f * 3 + 2];
      const key = ((r * 63) | 0) * 4096 + ((g * 63) | 0) * 64 + ((b * 63) | 0);
      let e = bins.get(key);
      if (!e) { e = { w: 0, r: 0, g: 0, b: 0 }; bins.set(key, e); }
      const w = o.area[f] + 1e-9;
      e.w += w; e.r += r * w; e.g += g * w; e.b += b * w;
    }
  }
  const pts = [...bins.values()].map((e) => { const c = [e.r / e.w, e.g / e.w, e.b / e.w]; return { c, lab: oklab(...c), w: e.w }; });
  if (pts.length <= k) return pts.sort((a, b) => b.w - a.w).map((p) => rgbToHex(p.c));
  // k-means++ determinístico
  pts.sort((a, b) => b.w - a.w);
  const cent = [pts[0].lab.slice()];
  const dmin = pts.map((p) => d2(p.lab, cent[0]));
  while (cent.length < k) {
    let best = 0, bv = -1;
    pts.forEach((p, i) => { const v = dmin[i] * Math.sqrt(p.w); if (v > bv) { bv = v; best = i; } });
    cent.push(pts[best].lab.slice());
    pts.forEach((p, i) => { dmin[i] = Math.min(dmin[i], d2(p.lab, cent[cent.length - 1])); });
  }
  const asg = new Int32Array(pts.length);
  for (let it = 0; it < 25; it++) {
    pts.forEach((p, i) => { let bi = 0, bv = Infinity; cent.forEach((c, j) => { const v = d2(p.lab, c); if (v < bv) { bv = v; bi = j; } }); asg[i] = bi; });
    const acc = cent.map(() => [0, 0, 0, 0]);
    pts.forEach((p, i) => { const a = acc[asg[i]]; a[0] += p.lab[0] * p.w; a[1] += p.lab[1] * p.w; a[2] += p.lab[2] * p.w; a[3] += p.w; });
    acc.forEach((a, j) => { if (a[3]) cent[j] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
  }
  // cor de exibição = média RGB do grupo
  const rgbAcc = cent.map(() => [0, 0, 0, 0]);
  pts.forEach((p, i) => { const a = rgbAcc[asg[i]]; a[0] += p.c[0] * p.w; a[1] += p.c[1] * p.w; a[2] += p.c[2] * p.w; a[3] += p.w; });
  return rgbAcc.filter((a) => a[3] > 0).sort((a, b) => b[3] - a[3]).map((a) => rgbToHex([a[0] / a[3], a[1] / a[3], a[2] / a[3]]));
}

function assignLabels() {
  const labs = S.src.palette.map((p) => oklab(...hexToRgb(p.hex)));
  for (const o of S.src.objects) {
    const n = o.area.length;
    for (let f = 0; f < n; f++) {
      const L = oklab(o.rgb[f * 3], o.rgb[f * 3 + 1], o.rgb[f * 3 + 2]);
      let bi = 0, bv = Infinity;
      for (let j = 0; j < labs.length; j++) { const v = d2(L, labs[j]); if (v < bv) { bv = v; bi = j; } }
      o.label[f] = bi;
    }
  }
}

// ============ carregar ============
function weld(pos, tri, tol) {
  const map = new Map();
  const np = [], remap = new Uint32Array(pos.length / 3);
  const inv = 1 / tol;
  for (let i = 0; i < pos.length / 3; i++) {
    const k = Math.round(pos[i * 3] * inv) + '_' + Math.round(pos[i * 3 + 1] * inv) + '_' + Math.round(pos[i * 3 + 2] * inv);
    let j = map.get(k);
    if (j === undefined) { j = np.length / 3; map.set(k, j); np.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); }
    remap[i] = j;
  }
  const keep = [];
  const nt = [];
  for (let f = 0; f < tri.length / 3; f++) {
    const a = remap[tri[f * 3]], b = remap[tri[f * 3 + 1]], c = remap[tri[f * 3 + 2]];
    if (a === b || b === c || a === c) continue;
    nt.push(a, b, c); keep.push(f);
  }
  return { pos: new Float32Array(np), tri: new Uint32Array(nt), keep };
}

function computeFaceData(o) {
  const n = o.tri.length / 3;
  o.cen = new Float32Array(n * 3); o.fn = new Float32Array(n * 3); o.area = new Float32Array(n);
  const p = o.pos, t = o.tri;
  for (let f = 0; f < n; f++) {
    const a = t[f * 3] * 3, b = t[f * 3 + 1] * 3, c = t[f * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) o.cen[f * 3 + k] = (p[a + k] + p[b + k] + p[c + k]) / 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    o.area[f] = l / 2;
    o.fn[f * 3] = nx / (l || 1); o.fn[f * 3 + 1] = ny / (l || 1); o.fn[f * 3 + 2] = nz / (l || 1);
  }
  o.adj = null;
}

function adjacency(o) {
  if (o.adj) return o.adj;
  const n = o.tri.length / 3;
  const adj = new Int32Array(n * 3).fill(-1);
  const em = new Map();
  const nv = o.pos.length / 3;
  for (let f = 0; f < n; f++) for (let k = 0; k < 3; k++) {
    const a = o.tri[f * 3 + k], b = o.tri[f * 3 + ((k + 1) % 3)];
    const key = a < b ? a * nv + b : b * nv + a;
    const g = em.get(key);
    if (g === undefined) em.set(key, f * 3 + k);
    else { adj[f * 3 + k] = Math.floor(g / 3); adj[g] = f; }
  }
  return (o.adj = adj);
}

async function openFile(file) {
  await busy('Lendo ' + file.name + '…', async () => {
    const buf = await file.arrayBuffer();
    const ext = file.name.split('.').pop().toLowerCase();
    const res = ext === '3mf' ? load3MF(buf) : await loadGLB(buf);
    // Y-up -> Z-up para GLB
    if (!res.zUp) for (const o of res.objects) for (let i = 0; i < o.pos.length; i += 3) { const y = o.pos[i + 1]; o.pos[i + 1] = -o.pos[i + 2]; o.pos[i + 2] = y; }
    const box = new THREE.Box3();
    for (const o of res.objects) for (let i = 0; i < o.pos.length; i += 3) box.expandByPoint(new THREE.Vector3(o.pos[i], o.pos[i + 1], o.pos[i + 2]));
    const size = box.getSize(new THREE.Vector3());
    const maxD = Math.max(size.x, size.y, size.z);
    const scale = !res.zUp && maxD < 10 ? 100 / maxD : 1; // GLB em metros/normalizado -> 100 mm
    const ctr = box.getCenter(new THREE.Vector3());
    const objects = [];
    for (const o of res.objects) {
      for (let i = 0; i < o.pos.length; i += 3) {
        o.pos[i] = (o.pos[i] - ctr.x) * scale; o.pos[i + 1] = (o.pos[i + 1] - ctr.y) * scale; o.pos[i + 2] = (o.pos[i + 2] - box.min.z) * scale;
      }
      const w = weld(o.pos, o.tri, Math.max(1e-5, maxD * scale * 1e-6));
      if (!w.tri.length) continue;
      const nt = w.tri.length / 3;
      const pick = (arr, stride) => { if (!arr) return null; const out = new Float32Array(nt * stride); w.keep.forEach((f, i) => { for (let k = 0; k < stride; k++) out[i * stride + k] = arr[f * stride + k]; }); return out; };
      const obj = { name: o.name, pos: w.pos, tri: w.tri, rgb: pick(o.rgb, 3), uv: pick(o.uv, 6), samp: o.samp ? w.keep.map((f) => o.samp[f]) : null, label: new Uint16Array(nt) };
      computeFaceData(obj);
      objects.push(obj);
    }
    S.src = { objects, palette: [], base: 0, file: file.name };
    const rep0 = runCheck(true);
    S.parts.forEach((p) => p.mesh && partGroup.remove(p.mesh));
    S.parts = []; S.undo = []; S.redo = []; S.sel.clear();
    // paleta inicial
    const uniq = quantize(64);
    const k = uniq.length <= 12 ? uniq.length : +$('inK').value;
    S.src.palette = (uniq.length <= 12 ? uniq : quantize(k)).map((hex) => ({ hex }));
    $('inK').value = Math.max(2, S.src.palette.length); $('kVal').textContent = S.src.palette.length;
    assignLabels();
    S.src.base = largestLabel();
    $('radObj').disabled = objects.length < 2;
    if (objects.length > 1 && objectsAreSingleColor()) document.querySelector('input[value=object]').checked = true;
    else document.querySelector('input[value=inlay]').checked = true;
    setMode('colors');
    buildColorMeshes();
    frame();
    const nTri = objects.reduce((s, o) => s + o.area.length, 0);
    const sz = size.multiplyScalar(scale);
    $('modelInfo').innerHTML = `<b>${file.name}</b><br>${objects.length} objeto(s), ${nTri.toLocaleString()} triângulos<br>${sz.x.toFixed(1)} × ${sz.y.toFixed(1)} × ${sz.z.toFixed(1)} mm` + (scale !== 1 ? `<br><span class="warn">Escalado para 100 mm (arquivo sem unidade em mm)</span>` : '');
    $('inHeight').value = sz.z.toFixed(1);
    renderReport(rep0);
    $('drop').classList.add('hide');
    status('Modelo carregado. Ajuste as cores e clique em <b>Gerar peças</b>.');
  });
}

function objectsAreSingleColor() {
  return S.src.objects.every((o) => { const l0 = o.label[0]; return o.label.every((l) => l === l0); });
}

function largestLabel() {
  const a = labelAreas();
  let bi = 0;
  a.forEach((v, i) => { if (v > a[bi]) bi = i; });
  return bi;
}
function labelAreas() {
  const a = S.src.palette.map(() => 0);
  for (const o of S.src.objects) for (let f = 0; f < o.area.length; f++) a[o.label[f]] += o.area[f];
  return a;
}

// ============ checagem / reparo / simplificação ============
function runCheck(autoFix) {
  const lines = [];
  let anyFix = false;
  for (const o of S.src.objects) {
    let c = checkMesh(o);
    if (!c.ok && autoFix) {
      const log = repairMesh(o);
      if (log.length) { anyFix = true; lines.push(...log.map((l) => ['fix', `${o.name}: ${l}`])); }
      computeFaceData(o);
      c = checkMesh(o);
    }
    const m = G.manifoldFromArrays(o.pos, o.tri);
    o.solid = G.isOk(m);
    G.del(m);
    o.check = c;
  }
  return { lines, anyFix };
}
function renderReport(r) {
  const objs = S.src.objects;
  const nTri = objs.reduce((s, o) => s + o.tri.length / 3, 0);
  const out = [];
  const bad = objs.filter((o) => !o.solid);
  if (!bad.length) out.push(['ok', 'Malha fechada e sólida — pronta para separar']);
  else out.push(['bad', `${bad.length} objeto(s) não formam sólido fechado: ${bad.map((o) => o.name).join(', ')}`]);
  for (const o of objs) {
    const c = o.check;
    if (c.open) out.push(['bad', `${o.name}: ${c.open} aresta(s) aberta(s)`]);
    if (c.nonman) out.push(['bad', `${o.name}: ${c.nonman} aresta(s) não-manifold`]);
  }
  for (const l of r.lines) out.push(l);
  if (nTri > 300000) out.push(['warn', `${(nTri / 1000).toFixed(0)} mil triângulos: recomendo simplificar para ~250 mil (fica bem mais rápido)`]);
  const ic = { ok: '✅', bad: '⚠️', warn: '💡', fix: '🔧' };
  $('meshReport').innerHTML = out.map(([k, t]) => `<div class="${k === 'bad' ? 'warn' : ''}">${ic[k]} ${t}</div>`).join('');
}
async function doSimplify() {
  const target = +$('selSimp').value;
  const tot = S.src.objects.reduce((s, o) => s + o.tri.length / 3, 0);
  if (target >= tot) return status('A malha já tem menos triângulos que isso.');
  await busy('Simplificando…', async () => {
    const before = tot;
    for (const o of S.src.objects) {
      o.paletteRGB = S.src.palette.map((p) => hexToRgb(p.hex));
      await simplifyMesh(o, Math.max(500, (target * (o.tri.length / 3)) / tot));
      computeFaceData(o);
    }
    S.undo = []; S.redo = [];
    const r = runCheck(true);
    buildColorMeshes(); renderReport(r);
    const after = S.src.objects.reduce((s, o) => s + o.tri.length / 3, 0);
    status(`Simplificado: ${before.toLocaleString()} → ${after.toLocaleString()} triângulos.`);
  });
}

// ============ análise de separação por cor ============
function labelIslands() {
  // por cor: lista de áreas das ilhas (regiões contíguas)
  const isl = S.src.palette.map(() => []);
  for (const o of S.src.objects) {
    const adj = adjacency(o);
    const n = o.label.length;
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) {
      if (seen[s]) continue;
      const lab = o.label[s];
      const st = [s]; seen[s] = 1;
      let area = 0;
      while (st.length) {
        const f = st.pop(); area += o.area[f];
        for (let k = 0; k < 3; k++) { const g = adj[f * 3 + k]; if (g >= 0 && !seen[g] && o.label[g] === lab) { seen[g] = 1; st.push(g); } }
      }
      isl[lab].push(area);
    }
  }
  return isl;
}
function analyzeColors() {
  const isl = labelIslands();
  const areas = labelAreas();
  const tot = areas.reduce((a, b) => a + b, 0) || 1;
  const depth = +$('inDepth').value;
  const minIsl = Math.max(6, (depth * 2.5) ** 2); // ilha menor que isso vira lasca difícil
  const rows = [];
  S.src.palette.forEach((p, i) => {
    const list = isl[i].sort((a, b) => b - a);
    const pct = (areas[i] / tot) * 100;
    const small = list.filter((a) => a < minIsl);
    const smallArea = small.reduce((a, b) => a + b, 0);
    const sw = `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${p.hex};vertical-align:middle"></span>`;
    let ic, msg;
    if (i === S.src.base) { ic = '★'; msg = 'corpo (base)'; }
    else if (!list.length) { ic = '—'; msg = 'não aparece no modelo'; p.sep = false; }
    else if (pct < 0.3 || smallArea > areas[i] * 0.6) {
      ic = '⚠️'; p.sep = false;
      msg = pct < 0.3 ? `muito pequena (${pct.toFixed(2)}%) — melhor juntar com outra cor ou pintar no fatiador` : `${small.length} de ${list.length} ilhas são pequenas demais — use “Limpar ilhas” ou deixe no corpo`;
    } else {
      ic = '✅'; p.sep = true;
      msg = `separável: ${list.length} região(ões)` + (small.length ? `, ${small.length} ilha(s) pequena(s) — considere “Limpar ilhas”` : '');
    }
    rows.push(`<div>${ic} ${sw} <b>Cor ${i + 1}</b> ${pct.toFixed(1)}% — ${msg}</div>`);
  });
  const nOk = S.src.palette.filter((p, i) => i !== S.src.base && p.sep).length;
  rows.push(`<div class="hint">Profundidade ${depth} mm. ${nOk} cor(es) marcada(s) para separar. Ajuste os ✂ à mão se quiser.</div>`);
  $('splitReport').innerHTML = rows.join('');
  renderPalette();
}

// ============ visualização das cores ============
function buildColorMeshes() {
  colorGroup.clear();
  for (const [oi, o] of S.src.objects.entries()) {
    const n = o.tri.length / 3;
    const pos = new Float32Array(n * 9);
    for (let f = 0; f < n; f++) for (let v = 0; v < 3; v++) { const i = o.tri[f * 3 + v] * 3; pos.set([o.pos[i], o.pos[i + 1], o.pos[i + 2]], f * 9 + v * 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 9), 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, flatShading: true }));
    m.userData.obj = oi;
    colorGroup.add(m);
  }
  refreshColors();
}

function refreshColors() {
  if (!S.src) return;
  const cols = S.src.palette.map((p) => new THREE.Color(p.hex));
  for (const m of colorGroup.children) {
    const o = S.src.objects[m.userData.obj];
    const ca = m.geometry.attributes.color;
    const arr = ca.array;
    for (let f = 0; f < o.label.length; f++) {
      const c = cols[o.label[f]] || cols[0];
      for (let v = 0; v < 3; v++) { const i = f * 9 + v * 3; arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    }
    ca.needsUpdate = true;
  }
  renderPalette();
}

function renderPalette() {
  const L = $('paletteList');
  L.innerHTML = '';
  if (!S.src) return;
  const areas = labelAreas();
  const tot = areas.reduce((a, b) => a + b, 0) || 1;
  $('nColors').textContent = S.src.palette.length;
  S.src.palette.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'item' + (i === S.active ? ' active-brush' : '');
    const merge = S.src.palette.map((q, j) => (j === i ? '' : `<option value="${j}">→ ${j + 1}</option>`)).join('');
    if (p.sep === undefined) p.sep = true;
    d.innerHTML = `<input type="checkbox" class="cut" title="Separar esta cor em peça própria" ${p.sep ? 'checked' : ''}><input type="color" value="${p.hex}"><span class="nm">Cor ${i + 1} <span class="hint">${p.hex}</span></span>
      <span class="pct">${((areas[i] / tot) * 100).toFixed(1)}%</span>
      <button title="Cor base (corpo)" class="${S.src.base === i ? 'on' : ''}">★</button>
      <select title="Juntar com outra cor"><option value="">juntar</option>${merge}</select>`;
    const [chk, inp, nm, , star, sel] = d.children;
    chk.onchange = () => { p.sep = chk.checked; };
    inp.oninput = () => { p.hex = inp.value; refreshColorsSoon(); syncPartColor(i); };
    nm.onclick = () => { S.active = i; renderPalette(); };
    star.onclick = () => { S.src.base = i; renderPalette(); };
    sel.onchange = () => { if (sel.value !== '') mergeLabel(i, +sel.value); };
    L.appendChild(d);
  });
}
let rcT = 0;
function refreshColorsSoon() { cancelAnimationFrame(rcT); rcT = requestAnimationFrame(refreshColors); }
function syncPartColor(label) {
  for (const p of S.parts) if (p.label === label) { p.color = S.src.palette[label].hex; p.mesh.material.color.set(p.color); }
  renderParts();
}

function mergeLabel(from, to) {
  pushUndo();
  for (const o of S.src.objects) for (let f = 0; f < o.label.length; f++) {
    let l = o.label[f];
    if (l === from) l = to;
    if (l > from) l--;
    o.label[f] = l;
  }
  S.src.palette.splice(from, 1);
  if (S.src.base === from) S.src.base = to > from ? to - 1 : to; else if (S.src.base > from) S.src.base--;
  S.active = Math.min(S.active, S.src.palette.length - 1);
  refreshColors();
}

// ============ ferramentas de cor ============
function brushAt(oi, point, normal) {
  const o = S.src.objects[oi];
  const r = +$('inBrush').value, r2 = r * r;
  let changed = false;
  for (let f = 0; f < o.area.length; f++) {
    const dx = o.cen[f * 3] - point.x, dy = o.cen[f * 3 + 1] - point.y, dz = o.cen[f * 3 + 2] - point.z;
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    if (o.fn[f * 3] * normal.x + o.fn[f * 3 + 1] * normal.y + o.fn[f * 3 + 2] * normal.z < -0.2) continue;
    if (o.label[f] !== S.active) { o.label[f] = S.active; changed = true; }
  }
  if (changed) refreshColorsSoon();
}

function fillAt(oi, face, point) {
  const mode = $('selFill').value;
  const tol = +$('inFillTol').value;
  const o = S.src.objects[oi];
  if (mode === 'smart') { // geometria E cor: cresce enquanto a superfície é suave e a cor parecida
    const adj = adjacency(o);
    const cosT = Math.cos((tol * Math.PI) / 180);
    const thr = (+$('inFillTol2').value * 0.004) ** 2;
    const ref = oklab(o.rgb[face * 3], o.rgb[face * 3 + 1], o.rgb[face * 3 + 2]);
    const seen = new Uint8Array(o.label.length);
    const st = [face]; seen[face] = 1;
    while (st.length) {
      const f = st.pop();
      o.label[f] = S.active;
      for (let k = 0; k < 3; k++) {
        const g = adj[f * 3 + k];
        if (g < 0 || seen[g]) continue;
        const d = o.fn[f * 3] * o.fn[g * 3] + o.fn[f * 3 + 1] * o.fn[g * 3 + 1] + o.fn[f * 3 + 2] * o.fn[g * 3 + 2];
        if (d >= cosT && d2(oklab(o.rgb[g * 3], o.rgb[g * 3 + 1], o.rgb[g * 3 + 2]), ref) <= thr) { seen[g] = 1; st.push(g); }
      }
    }
    return refreshColors();
  }
  if (mode === 'geom') {
    const adj = adjacency(o);
    const cosT = Math.cos((tol * Math.PI) / 180);
    const seen = new Uint8Array(o.label.length);
    const st = [face]; seen[face] = 1;
    while (st.length) {
      const f = st.pop();
      o.label[f] = S.active;
      for (let k = 0; k < 3; k++) {
        const g = adj[f * 3 + k];
        if (g < 0 || seen[g]) continue;
        const d = o.fn[f * 3] * o.fn[g * 3] + o.fn[f * 3 + 1] * o.fn[g * 3 + 1] + o.fn[f * 3 + 2] * o.fn[g * 3 + 2];
        if (d >= cosT) { seen[g] = 1; st.push(g); }
      }
    }
    return refreshColors();
  }
  if (mode === 'color') {
    const ref = oklab(o.rgb[face * 3], o.rgb[face * 3 + 1], o.rgb[face * 3 + 2]);
    const thr = (tol * 0.004) ** 2;
    for (const q of S.src.objects) for (let f = 0; f < q.label.length; f++) if (d2(oklab(q.rgb[f * 3], q.rgb[f * 3 + 1], q.rgb[f * 3 + 2]), ref) <= thr) q.label[f] = S.active;
    return refreshColors();
  }
  if (mode === 'above' || mode === 'below') {
    const z = point.z, up = mode === 'above';
    for (const q of S.src.objects) for (let f = 0; f < q.label.length; f++) { const cz = q.cen[f * 3 + 2]; if (up ? cz >= z : cz <= z) q.label[f] = S.active; }
    return refreshColors();
  }
  const adj = adjacency(o);
  const from = o.label[face];
  if (from === S.active) return;
  const st = [face];
  o.label[face] = S.active;
  while (st.length) {
    const f = st.pop();
    for (let k = 0; k < 3; k++) { const g = adj[f * 3 + k]; if (g >= 0 && o.label[g] === from) { o.label[g] = S.active; st.push(g); } }
  }
  refreshColors();
}

function smoothLabels() {
  pushUndo();
  let changed = 0;
  for (const o of S.src.objects) {
    const adj = adjacency(o);
    const next = o.label.slice();
    for (let f = 0; f < o.label.length; f++) {
      const a = adj[f * 3], b = adj[f * 3 + 1], c = adj[f * 3 + 2];
      const la = a >= 0 ? o.label[a] : -1, lb = b >= 0 ? o.label[b] : -2, lc = c >= 0 ? o.label[c] : -3;
      let m = -1;
      if (la === lb || la === lc) m = la; else if (lb === lc) m = lb;
      if (m >= 0 && m !== o.label[f]) { next[f] = m; changed++; }
    }
    o.label.set(next);
  }
  refreshColors();
  status(`Contorno suavizado (${changed} triângulos ajustados). Repita para suavizar mais.`);
}

function cleanIslands(minArea) {
  pushUndo();
  let fixed = 0;
  for (let pass = 0; pass < 3; pass++) {
    for (const o of S.src.objects) {
      const adj = adjacency(o);
      const n = o.label.length;
      const comp = new Int32Array(n).fill(-1);
      let cid = 0;
      for (let s = 0; s < n; s++) {
        if (comp[s] >= 0) continue;
        const lab = o.label[s];
        const st = [s], members = [];
        comp[s] = cid;
        let area = 0;
        const nb = new Map();
        while (st.length) {
          const f = st.pop(); members.push(f); area += o.area[f];
          for (let k = 0; k < 3; k++) {
            const g = adj[f * 3 + k];
            if (g < 0) continue;
            if (o.label[g] === lab) { if (comp[g] < 0) { comp[g] = cid; st.push(g); } }
            else nb.set(o.label[g], (nb.get(o.label[g]) || 0) + 1);
          }
        }
        if (area < minArea && nb.size) {
          let bl = -1, bc = -1;
          for (const [l, c] of nb) if (c > bc) { bc = c; bl = l; }
          for (const f of members) o.label[f] = bl;
          fixed++;
        }
        cid++;
      }
    }
  }
  refreshColors();
  status(`${fixed} ilha(s) pequena(s) absorvida(s) pela cor vizinha.`);
}

function refineMesh() {
  const tot = S.src.objects.reduce((s, o) => s + o.area.length, 0);
  if (tot * 4 > 3e6) { status('Malha já muito densa para refinar.', true); return; }
  S.undo = []; S.redo = [];
  const labs = S.src.palette.map((p) => oklab(...hexToRgb(p.hex)));
  for (const o of S.src.objects) {
    const nv = o.pos.length / 3, n = o.tri.length / 3;
    const pos = Array.from(o.pos);
    const mid = new Map();
    const midpt = (a, b) => {
      const key = a < b ? a * nv + b : b * nv + a;
      let m = mid.get(key);
      if (m === undefined) { m = pos.length / 3; mid.set(key, m); pos.push((o.pos[a * 3] + o.pos[b * 3]) / 2, (o.pos[a * 3 + 1] + o.pos[b * 3 + 1]) / 2, (o.pos[a * 3 + 2] + o.pos[b * 3 + 2]) / 2); }
      return m;
    };
    const tri = new Uint32Array(n * 12), label = new Uint16Array(n * 4), rgb = new Float32Array(n * 12);
    const uv = o.uv ? new Float32Array(n * 24) : null;
    const samp = o.samp ? new Array(n * 4) : null;
    for (let f = 0; f < n; f++) {
      const a = o.tri[f * 3], b = o.tri[f * 3 + 1], c = o.tri[f * 3 + 2];
      const ab = midpt(a, b), bc = midpt(b, c), ca = midpt(c, a);
      const sub = [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
      // uv dos cantos: 0=a,1=b,2=c, 3=ab,4=bc,5=ca
      let U = null;
      if (uv) {
        const k = f * 6, A = [o.uv[k], o.uv[k + 1]], B = [o.uv[k + 2], o.uv[k + 3]], C = [o.uv[k + 4], o.uv[k + 5]];
        const m = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const AB = m(A, B), BC = m(B, C), CA = m(C, A);
        U = [[A, AB, CA], [AB, B, BC], [CA, BC, C], [AB, BC, CA]];
      }
      for (let s = 0; s < 4; s++) {
        const nf = f * 4 + s;
        tri.set(sub[s], nf * 3);
        let col = [o.rgb[f * 3], o.rgb[f * 3 + 1], o.rgb[f * 3 + 2]];
        let lab = o.label[f];
        if (U) {
          const q = U[s];
          uv.set([q[0][0], q[0][1], q[1][0], q[1][1], q[2][0], q[2][1]], nf * 6);
          const sp = o.samp && o.samp[f];
          if (samp) samp[nf] = sp;
          if (sp) {
            const t = sp.sp((q[0][0] + q[1][0] + q[2][0]) / 3, (q[0][1] + q[1][1] + q[2][1]) / 3);
            col = [t[0] * sp.mul[0], t[1] * sp.mul[1], t[2] * sp.mul[2]];
            // só re-rotula se o triângulo-pai não foi pintado à mão
            const L = oklab(...col);
            let bi = 0, bv = Infinity;
            labs.forEach((c, j) => { const v = d2(L, c); if (v < bv) { bv = v; bi = j; } });
            const Lp = oklab(o.rgb[f * 3], o.rgb[f * 3 + 1], o.rgb[f * 3 + 2]);
            let pi = 0, pv = Infinity;
            labs.forEach((c, j) => { const v = d2(Lp, c); if (v < pv) { pv = v; pi = j; } });
            if (pi === o.label[f]) lab = bi;
          }
        }
        rgb.set(col, nf * 3);
        label[nf] = lab;
      }
    }
    Object.assign(o, { pos: new Float32Array(pos), tri, label, rgb, uv, samp });
    computeFaceData(o);
  }
  buildColorMeshes();
  const n2 = S.src.objects.reduce((s, o) => s + o.area.length, 0);
  status(`Malha refinada: ${n2.toLocaleString()} triângulos.`);
}

// ============ bordas suaves entre cores ============
/** Subdivide (de forma conforme) só os triângulos marcados; vizinhos viram 2 ou 3 triângulos. */
function subdivideMarked(o, mark) {
  const nv0 = o.pos.length / 3, n = o.tri.length / 3;
  const pos = Array.from(o.pos);
  const mid = new Map();
  const key = (a, b) => (a < b ? a * nv0 + b : b * nv0 + a);
  for (let f = 0; f < n; f++) if (mark[f]) for (let k = 0; k < 3; k++) {
    const a = o.tri[f * 3 + k], b = o.tri[f * 3 + ((k + 1) % 3)], kk = key(a, b);
    if (!mid.has(kk)) { mid.set(kk, pos.length / 3); pos.push((o.pos[a * 3] + o.pos[b * 3]) / 2, (o.pos[a * 3 + 1] + o.pos[b * 3 + 1]) / 2, (o.pos[a * 3 + 2] + o.pos[b * 3 + 2]) / 2); }
  }
  const tri = [], src = [], uvs = [];
  for (let f = 0; f < n; f++) {
    const v = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]];
    const md = [0, 1, 2].map((i) => mid.get(key(v[i], v[(i + 1) % 3])));
    const cnt = md.filter((x) => x !== undefined).length;
    // uv de cada vértice dentro do triângulo-pai
    const U = o.uv ? (x) => {
      const i = v.indexOf(x);
      if (i >= 0) return [o.uv[f * 6 + i * 2], o.uv[f * 6 + i * 2 + 1]];
      const j = md.indexOf(x), a = j, b = (j + 1) % 3;
      return [(o.uv[f * 6 + a * 2] + o.uv[f * 6 + b * 2]) / 2, (o.uv[f * 6 + a * 2 + 1] + o.uv[f * 6 + b * 2 + 1]) / 2];
    } : null;
    const emit = (a, b, c) => { tri.push(a, b, c); src.push(f); if (U) uvs.push(...U(a), ...U(b), ...U(c)); };
    if (cnt === 0) emit(v[0], v[1], v[2]);
    else if (cnt === 3) { emit(v[0], md[0], md[2]); emit(md[0], v[1], md[1]); emit(md[2], md[1], v[2]); emit(md[0], md[1], md[2]); }
    else if (cnt === 1) { const i = md.findIndex((x) => x !== undefined); const a = v[i], b = v[(i + 1) % 3], c = v[(i + 2) % 3], m = md[i]; emit(a, m, c); emit(m, b, c); }
    else { const i = md.findIndex((x) => x === undefined); const a = v[i], b = v[(i + 1) % 3], c = v[(i + 2) % 3], m1 = md[(i + 1) % 3], m2 = md[(i + 2) % 3]; emit(a, b, m1); emit(a, m1, m2); emit(m2, m1, c); }
  }
  const nt = src.length;
  const label = new Uint16Array(nt), rgb = new Float32Array(nt * 3);
  const samp = o.samp ? new Array(nt) : null;
  for (let i = 0; i < nt; i++) {
    const f = src[i];
    label[i] = o.label[f];
    rgb[i * 3] = o.rgb[f * 3]; rgb[i * 3 + 1] = o.rgb[f * 3 + 1]; rgb[i * 3 + 2] = o.rgb[f * 3 + 2];
    if (samp) samp[i] = o.samp[f];
  }
  Object.assign(o, { pos: new Float32Array(pos), tri: new Uint32Array(tri), label, rgb, samp, uv: o.uv ? new Float32Array(uvs) : null });
  computeFaceData(o);
}

/** Bordas suaves: refina perto das fronteiras e suaviza um "campo" de cor por vértice. */
function smoothBoundaries() {
  pushUndo(true);
  const L = S.src.palette.length;
  const tot = S.src.objects.reduce((s, o) => s + o.area.length, 0);
  let added = 0;
  for (const o of S.src.objects) {
    const n0 = o.label.length;
    // 1. marca triângulos na fronteira (+ 1 anel) e refina
    if (tot < 1.5e6) {
      const adj = adjacency(o);
      const mark = new Uint8Array(n0);
      for (let f = 0; f < n0; f++) for (let k = 0; k < 3; k++) { const g = adj[f * 3 + k]; if (g >= 0 && o.label[g] !== o.label[f]) { mark[f] = 1; break; } }
      const ring = mark.slice();
      for (let f = 0; f < n0; f++) if (mark[f]) for (let k = 0; k < 3; k++) { const g = adj[f * 3 + k]; if (g >= 0) ring[g] = 1; }
      subdivideMarked(o, ring);
    }
    added += o.label.length - n0;
    // 2. campo de cor por vértice (peso por área), suavizado pelos vizinhos
    const nv = o.pos.length / 3, n = o.label.length;
    const W = new Float32Array(nv * L);
    for (let f = 0; f < n; f++) for (let k = 0; k < 3; k++) W[o.tri[f * 3 + k] * L + o.label[f]] += o.area[f];
    for (let v = 0; v < nv; v++) { let s = 0; for (let l = 0; l < L; l++) s += W[v * L + l]; if (s) for (let l = 0; l < L; l++) W[v * L + l] /= s; }
    const nb = Array.from({ length: nv }, () => []);
    for (let f = 0; f < n; f++) for (let k = 0; k < 3; k++) { const a = o.tri[f * 3 + k], b = o.tri[f * 3 + ((k + 1) % 3)]; nb[a].push(b); }
    const isB = new Uint8Array(nv);
    for (let v = 0; v < nv; v++) { let mx = 0; for (let l = 0; l < L; l++) mx = Math.max(mx, W[v * L + l]); if (mx < 0.999) isB[v] = 1; }
    for (let it = 0; it < 6; it++) {
      const W2 = W.slice();
      for (let v = 0; v < nv; v++) {
        if (!isB[v] && !nb[v].some((u) => isB[u])) continue;
        const ns = nb[v];
        for (let l = 0; l < L; l++) { let s = 0; for (const u of ns) s += W[u * L + l]; W2[v * L + l] = 0.5 * W[v * L + l] + (0.5 * s) / (ns.length || 1); }
      }
      W.set(W2);
    }
    for (let f = 0; f < n; f++) {
      let bl = o.label[f], bv = -1;
      for (let l = 0; l < L; l++) { const s = W[o.tri[f * 3] * L + l] + W[o.tri[f * 3 + 1] * L + l] + W[o.tri[f * 3 + 2] * L + l]; if (s > bv) { bv = s; bl = l; } }
      o.label[f] = bl;
    }
  }
  buildColorMeshes();
  status(`Bordas suavizadas (+${added.toLocaleString()} triângulos nas fronteiras). Repita para suavizar mais.`);
}

// ============ corretor de manchas ============
function fixSpot(oi, face) {
  const o = S.src.objects[oi];
  const adj = adjacency(o);
  const lab = o.label[face];
  const st = [face], seen = new Set([face]), nbc = new Map();
  while (st.length) {
    const f = st.pop();
    for (let k = 0; k < 3; k++) {
      const g = adj[f * 3 + k];
      if (g < 0 || seen.has(g)) continue;
      if (o.label[g] === lab) { seen.add(g); st.push(g); } else nbc.set(o.label[g], (nbc.get(o.label[g]) || 0) + 1);
    }
  }
  if (!nbc.size) return status('Essa região não tem vizinhos de outra cor.');
  let bl = -1, bc = -1;
  for (const [l, c] of nbc) if (c > bc) { bc = c; bl = l; }
  for (const f of seen) o.label[f] = bl;
  refreshColors();
  status(`Mancha de ${seen.size} triângulo(s) trocada pela cor ${bl + 1} ao redor.`);
}

// ============ desfazer / refazer ============
function snapshot(full) {
  if (S.mode === 'colors' && full) return { t: 'mesh', d: S.src.objects.map((o) => ({ pos: o.pos, tri: o.tri, label: o.label.slice(), rgb: o.rgb, uv: o.uv, samp: o.samp })), pal: S.src.palette.map((p) => ({ ...p })), base: S.src.base };
  if (S.mode === 'colors') return { t: 'labels', d: S.src.objects.map((o) => o.label.slice()), pal: S.src.palette.map((p) => ({ ...p })), base: S.src.base };
  return { t: 'parts', d: S.parts.map((p) => ({ ...p })) };
}
function restore(u) {
  if (u.t === 'mesh') {
    S.src.objects.forEach((o, i) => { Object.assign(o, u.d[i]); computeFaceData(o); });
    S.src.palette = u.pal; S.src.base = u.base;
    buildColorMeshes();
  } else if (u.t === 'labels') {
    S.src.objects.forEach((o, i) => { if (o.label.length === u.d[i].length) o.label.set(u.d[i]); });
    S.src.palette = u.pal; S.src.base = u.base;
    refreshColors();
  } else {
    S.parts.forEach((p) => partGroup.remove(p.mesh));
    S.parts = u.d;
    S.parts.forEach((p) => { p.mesh.userData.part = p; partGroup.add(p.mesh); });
    S.sel.clear();
    renderParts(); updateExplode(); updateCutRange();
  }
}
function pushUndo(full) {
  S.undo.push(snapshot(full));
  S.redo = [];
  if (S.undo.length > 15) S.undo.shift();
  gc();
}
function undo() {
  const u = S.undo[S.undo.length - 1];
  if (!u || (u.t !== 'parts') !== (S.mode === 'colors')) return status('Nada para desfazer.');
  S.undo.pop();
  S.redo.push(snapshot(u.t === 'mesh'));
  restore(u); gc();
  status('Desfeito. (⌘⇧Z refaz)');
}
function redo() {
  const u = S.redo[S.redo.length - 1];
  if (!u || (u.t !== 'parts') !== (S.mode === 'colors')) return status('Nada para refazer.');
  S.redo.pop();
  S.undo.push(snapshot(u.t === 'mesh'));
  restore(u); gc();
  status('Refeito.');
}

// ============ peças ============
// ---- memória: o Manifold vive no WebAssembly e precisa ser liberado à mão ----
const LIVE = new Set();
function gc() {
  const used = new Set(S.parts.map((p) => p.man));
  for (const u of [...S.undo, ...S.redo]) if (u.t === 'parts') for (const p of u.d) used.add(p.man);
  for (const m of LIVE) if (!used.has(m)) { G.del(m); LIVE.delete(m); }
}
function makePart(name, color, man, label) {
  LIVE.add(man);
  const g = G.geometryFromManifold(man);
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05, flatShading: true }));
  const p = { id: S.nextId++, name, color, man, mesh, visible: true, label };
  mesh.userData.part = p;
  return p;
}
function setPartMan(p, man) {
  LIVE.add(man);
  const np = { ...p, man };
  np.mesh = new THREE.Mesh(G.geometryFromManifold(man), p.mesh.material);
  np.mesh.position.copy(p.mesh.position);
  np.mesh.visible = p.mesh.visible;
  np.mesh.userData.part = np;
  partGroup.remove(p.mesh); partGroup.add(np.mesh);
  S.parts[S.parts.indexOf(p)] = np;
  return np;
}
function addParts(list) { for (const p of list) { S.parts.push(p); partGroup.add(p.mesh); } }

function setMode(m) {
  S.mode = m;
  colorGroup.visible = m === 'colors';
  partGroup.visible = m === 'parts';
  setTool(null);
  for (const id of ['btnSmoothB', 'toolSpot', 'btnRepair', 'btnSimp', 'btnAnalyze', 'btnRequant', 'btnAddColor', 'toolPaint', 'toolFill', 'toolPick', 'btnSmooth', 'btnRefine', 'btnIslands', 'btnSplit']) $(id).disabled = m !== 'colors';
  for (const id of ['btnFlatAuto', 'btnFlat', 'toolLayFlat', 'btnFlatTest', 'btnInspect', 'btnMerge', 'btnIsl', 'btnDel', 'btnBack', 'btnCut', 'toolCutFace', 'toolConn', 'btn3mf', 'btnStl']) $(id).disabled = m !== 'parts';
  updateCutPreview();
}

async function generateParts() {
  const mode = document.querySelector('input[name=splitMode]:checked').value;
  await busy('Gerando peças…', async () => {
    const pal = S.src.palette;
    const out = [];
    const fails = [];
    if (mode === 'object') {
      const prev = [];
      for (const o of S.src.objects) {
        let m = G.manifoldFromArrays(o.pos, o.tri);
        if (!G.isOk(m)) { fails.push(o.name); continue; }
        if ($('chkOverlap').checked && prev.length) m = m.subtract(G.Manifold.union(prev));
        prev.push(m);
        const areas = pal.map(() => 0);
        for (let f = 0; f < o.label.length; f++) areas[o.label[f]] += o.area[f];
        const lab = areas.indexOf(Math.max(...areas));
        if (!m.isEmpty()) out.push(makePart(o.name, pal[lab].hex, m, lab));
      }
    } else {
      const depth = +$('inDepth').value;
      const gap = $('chkGap').checked ? G.tolerances($('selPrinter').value, $('selMat').value, 'snug').gap : 0;
      const byLabel = pal.map(() => []);
      var frag = 0;
      for (const o of S.src.objects) {
        const body = G.manifoldFromArrays(o.pos, o.tri);
        if (!G.isOk(body)) { G.del(body); fails.push(o.name); continue; }
        const bb = body.boundingBox();
        const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
        const eps = Math.max(0.02, diag * 5e-4);
        const vn = G.vertexNormals(o.pos, o.tri);
        const present = new Set(o.label);
        const all = new Uint8Array(o.label.length); // todas as cores separadas juntas
        let any = false;
        for (let c = 0; c < pal.length; c++) {
          if (c === S.src.base || !present.has(c) || pal[c].sep === false) continue;
          const mask = new Uint8Array(o.label.length);
          for (let f = 0; f < mask.length; f++) if (o.label[f] === c) { mask[f] = 1; all[f] = 1; }
          const shell = G.regionShell(o.pos, o.tri, vn, mask, depth, eps);
          if (!G.isOk(shell)) { G.del(shell); continue; }
          const inl = shell.intersect(body);
          G.del(shell);
          if (inl.isEmpty()) { G.del(inl); continue; }
          byLabel[c].push(inl);
          any = true;
        }
        let base = body;
        if (any) { // uma só casca (sem paredes internas) recorta o corpo: rápido e sem lascas
          const cav = G.regionShell(o.pos, o.tri, vn, all, depth + gap, eps, gap);
          if (G.isOk(cav)) { base = body.subtract(cav); G.del(body); }
          G.del(cav);
        }
        byLabel[S.src.base].push(base);
      }
      byLabel.forEach((list, c) => {
        if (!list.length) return;
        let m = list.length === 1 ? list[0] : G.Manifold.union(list);
        if (list.length > 1) G.del(...list);
        // descarta fragmentos minúsculos (< 0.5 mm³)
        const comps = m.decompose();
        const keep = comps.filter((q) => q.volume() >= 0.5);
        if (keep.length < comps.length) {
          frag += comps.length - keep.length;
          G.del(m);
          m = keep.length ? (keep.length === 1 ? keep[0] : G.Manifold.union(keep)) : null;
          G.del(...comps.filter((q) => !(keep.length === 1 && q === keep[0])));
        } else G.del(...comps);
        if (!m) return;
        if (!m.isEmpty()) out.push(makePart(`Cor ${c + 1}${c === S.src.base ? ' (base)' : ''}`, pal[c].hex, m, c));
        else G.del(m);
      });
    }
    if (!out.length) { status('Não foi possível gerar peças: a malha não é um sólido fechado. ' + fails.join(', '), true); return; }
    S.parts.forEach((p) => partGroup.remove(p.mesh));
    S.parts = []; S.undo = []; S.redo = []; S.sel.clear();
    addParts(out);
    gc();
    $('inExplode').value = 0;
    setMode('parts');
    renderParts(); updateCutRange(); updateExplode(); inspectParts();
    status(`${out.length} peça(s) gerada(s).` + (typeof frag !== 'undefined' && frag ? ` ${frag} fragmento(s) minúsculo(s) descartado(s).` : '') + (fails.length ? ` <span class="warn">Ignorado (malha aberta): ${fails.join(', ')}</span>` : ''));
  });
}

function renderParts() {
  const L = $('partList');
  L.innerHTML = '';
  $('nParts').textContent = S.parts.length;
  for (const p of S.parts) {
    const d = document.createElement('div');
    d.className = 'item' + (S.sel.has(p.id) ? ' sel' : '');
    const v = p.man.volume();
    d.innerHTML = `<input type="color" value="${p.color}"><span class="nm" title="duplo clique = renomear">${p.name}</span><span class="pct">${(v / 1000).toFixed(1)}cm³</span><button title="Mostrar/ocultar">${p.visible ? '👁' : '—'}</button>`;
    const [inp, nm, , eye] = d.children;
    inp.oninput = () => { p.color = inp.value; p.mesh.material.color.set(p.color); };
    nm.onclick = (e) => selectPart(p, e.shiftKey || e.metaKey);
    nm.ondblclick = () => { const n = prompt('Nome da peça', p.name); if (n) { p.name = n; renderParts(); } };
    eye.onclick = () => { p.visible = !p.visible; p.mesh.visible = p.visible; renderParts(); };
    L.appendChild(d);
  }
  for (const p of S.parts) p.mesh.material.emissive.setHex(S.sel.has(p.id) ? 0x1a2a55 : 0x000000);
}
function selectPart(p, add) {
  if (!add) S.sel.clear();
  if (p) { if (S.sel.has(p.id) && add) S.sel.delete(p.id); else S.sel.add(p.id); }
  renderParts(); updateCutRange();
}
const selected = () => S.parts.filter((p) => S.sel.has(p.id));
const targets = () => (S.sel.size ? selected() : S.parts.filter((p) => p.visible));

function updateExplode() {
  const k = +$('inExplode').value;
  const all = new THREE.Box3();
  const boxes = S.parts.map((p) => { const b = new THREE.Box3().setFromBufferAttribute(p.mesh.geometry.attributes.position); all.union(b); return b; });
  const C = all.getCenter(new THREE.Vector3());
  const size = all.getSize(new THREE.Vector3()).length();
  S.parts.forEach((p, i) => {
    const c = boxes[i].getCenter(new THREE.Vector3()).sub(C);
    if (c.length() < 1e-6) c.set(0, 0, 0);
    p.mesh.position.copy(c.normalize().multiplyScalar(k * size * 0.5));
  });
}

// ============ inspetor de peças ============
const BED = 256;
function inspectParts() {
  const rows = [];
  let issues = 0;
  for (const p of S.parts) {
    const comps = p.man.decompose();
    const vols = comps.map((q) => q.volume());
    G.del(...comps);
    const tiny = vols.filter((v) => v < 1).length;
    const bodies = vols.length - tiny;
    const vol = p.man.volume(), area = p.man.surfaceArea();
    const thick = area ? (2 * vol) / area : 0;
    const bb = p.man.boundingBox();
    const size = [0, 1, 2].map((i) => bb.max[i] - bb.min[i]);
    const probs = [];
    if (tiny) probs.push([`${tiny} fragmento(s) minúsculo(s)`, 'frag', '🧹 Limpar']);
    if (bodies > 1) probs.push([`${bodies} corpos soltos`, 'isl', '✂ Separar']);
    if (thick < 0.3) probs.push([`muito fina, pode virar lasca (espessura média ${thick.toFixed(2)} mm)`, '', '']);
    if (Math.max(...size) > BED) probs.push([`maior que a mesa (${Math.max(...size).toFixed(0)} mm)`, 'cut', '']);
    if (vol < 1) probs.push(['volume quase zero', 'del', '🗑 Excluir']);
    issues += probs.length;
    const sw = `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${p.color};vertical-align:middle"></span>`;
    rows.push(`<div data-id="${p.id}">${probs.length ? '⚠️' : '✅'} ${sw} <a href="#" data-act="focus">${p.name}</a> <span class="hint">${size.map((v) => v.toFixed(0)).join('×')} mm · ${(vol / 1000).toFixed(2)} cm³</span>` +
      probs.map(([t, act, lbl]) => `<div style="padding-left:18px" class="warn">• ${t} ${act && lbl ? `<button data-act="${act}" style="padding:1px 6px;font-size:11px">${lbl}</button>` : ''}</div>`).join('') + '</div>');
  }
  rows.unshift(`<div><b>${S.parts.length} peça(s)</b>, ${issues ? `<span class="warn">${issues} ponto(s) de atenção</span>` : 'tudo certo ✅'} · <a href="#" data-act="all">mostrar todas</a></div>`);
  $('inspectReport').innerHTML = rows.join('');
}
$('inspectReport') && ($('inspectReport').onclick = (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  e.preventDefault();
  if (act === 'all') { S.parts.forEach((p) => { p.visible = true; p.mesh.visible = true; }); renderParts(); return; }
  const id = +e.target.closest('[data-id]').dataset.id;
  const p = S.parts.find((q) => q.id === id);
  if (!p) return;
  if (act === 'focus') { // isola e enquadra a peça
    S.parts.forEach((q) => { q.visible = q === p; q.mesh.visible = q === p; });
    S.sel = new Set([p.id]); renderParts();
    const b = new THREE.Box3().setFromObject(p.mesh), c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3()).length();
    controls.target.copy(c); camera.position.copy(c).add(new THREE.Vector3(0.7, -1, 0.75).normalize().multiplyScalar(sz * 1.6));
    return;
  }
  busy('Corrigindo…', () => {
    pushUndo();
    if (act === 'frag') {
      const comps = p.man.decompose();
      const keep = comps.filter((q) => q.volume() >= 1);
      const m = keep.length === 1 ? keep[0] : G.Manifold.union(keep);
      G.del(...comps.filter((q) => !(keep.length === 1 && q === keep[0])));
      setPartMan(p, m);
    } else if (act === 'isl') {
      S.sel = new Set([p.id]); $('btnIsl').click();
    } else if (act === 'del') {
      partGroup.remove(p.mesh); S.parts.splice(S.parts.indexOf(p), 1);
    }
    renderParts(); updateExplode(); gc(); inspectParts();
  });
});

// ============ base na mesa ============
function partsMinZ() { return Math.min(...S.parts.map((p) => p.man.boundingBox().min[2])); }
function footprint(z) {
  let a = 0;
  for (const p of S.parts) { const cs = p.man.slice(z); a += cs.area(); G.del(cs); }
  return a;
}
/** Menor corte (mm) que dá um apoio firme: ≥ 35% da área a 6 mm de altura e ≥ 30 mm². */
function autoFlatMM() {
  const z0 = partsMinZ();
  const ref = footprint(z0 + 6);
  const target = Math.max(30, ref * 0.35);
  for (let d = 0.2; d <= 6.001; d += 0.2) if (footprint(z0 + d) >= target) return { d: Math.round(d * 10) / 10, area: footprint(z0 + d) };
  return { d: 6, area: footprint(z0 + 6) };
}
function transformAll(mat) {
  for (const p of [...S.parts]) { const m = p.man.transform(mat); setPartMan(p, m); }
}
function dropToBed() {
  const z0 = partsMinZ();
  if (Math.abs(z0) > 1e-6) transformAll([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -z0, 1]);
}
async function flattenBase(auto) {
  await busy('Aplanando a base…', () => {
    let d = +$('inFlat').value;
    if (auto) { const r = autoFlatMM(); d = r.d; $('inFlat').value = d; }
    if (!(d > 0)) return;
    pushUndo();
    const zc = partsMinZ() + d;
    let removed = 0;
    for (const p of [...S.parts]) {
      const bb = p.man.boundingBox();
      if (bb.min[2] >= zc) continue;
      const m = p.man.trimByPlane([0, 0, 1], zc);
      if (m.isEmpty()) { G.del(m); partGroup.remove(p.mesh); S.parts.splice(S.parts.indexOf(p), 1); removed++; }
      else setPartMan(p, m);
    }
    dropToBed();
    const area = footprint(0.05);
    renderParts(); updateExplode(); updateCutRange(); gc(); inspectParts(); frame();
    status(`Base plana: cortei ${d} mm de baixo. Área de apoio ≈ ${area.toFixed(0)} mm²` + (removed ? ` (${removed} peça(s) que ficavam só abaixo do corte foram removidas)` : '') + '.');
  });
}
async function layFlat(n) {
  await busy('Deitando na face…', () => {
    pushUndo();
    const q = new THREE.Quaternion().setFromUnitVectors(n.clone().normalize(), new THREE.Vector3(0, 0, -1));
    const all = new THREE.Box3();
    for (const p of S.parts) { const b = p.man.boundingBox(); all.expandByPoint(new THREE.Vector3(...b.min)); all.expandByPoint(new THREE.Vector3(...b.max)); }
    const c = all.getCenter(new THREE.Vector3());
    const M = new THREE.Matrix4().makeTranslation(c.x, c.y, 0).multiply(new THREE.Matrix4().makeRotationFromQuaternion(q)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    transformAll(Array.from(M.elements));
    dropToBed();
    renderParts(); updateExplode(); S.cut.reset = true; updateCutRange(); gc(); frame();
    status('Modelo girado: a face clicada agora está apoiada na mesa.');
  });
}

// ============ corte ============
function cutNormal() {
  let n = S.cut.faceN ? S.cut.faceN.clone() : new THREE.Vector3(S.cut.axis === 'x' ? 1 : 0, S.cut.axis === 'y' ? 1 : 0, S.cut.axis === 'z' ? 1 : 0);
  const a = THREE.MathUtils.degToRad(+$('inTiltA').value || 0), b = THREE.MathUtils.degToRad(+$('inTiltB').value || 0);
  const t1 = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1).cross(n).normalize() : new THREE.Vector3(1, 0, 0).cross(n).normalize();
  const t2 = n.clone().cross(t1).normalize();
  n.applyAxisAngle(t1, a).applyAxisAngle(t2, b);
  return n.normalize();
}
function updateCutRange() {
  if (S.mode !== 'parts' || !S.parts.length) return;
  const n = cutNormal();
  let lo = Infinity, hi = -Infinity;
  for (const p of targets()) {
    const b = p.man.boundingBox();
    for (let i = 0; i < 8; i++) {
      const v = (i & 1 ? b.max[0] : b.min[0]) * n.x + (i & 2 ? b.max[1] : b.min[1]) * n.y + (i & 4 ? b.max[2] : b.min[2]) * n.z;
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
  }
  if (!isFinite(lo)) return;
  const r = $('inCutPos');
  const cur = +$('inCutNum').value;
  r.min = lo.toFixed(2); r.max = hi.toFixed(2);
  if (!(cur > lo && cur < hi) || S.cut.reset) { r.value = ((lo + hi) / 2).toFixed(2); S.cut.reset = false; } else r.value = cur;
  $('inCutNum').value = (+r.value).toFixed(1);
  updateCutPreview();
}
const planeMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x4f8cff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
const planeEdge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)), new THREE.LineBasicMaterial({ color: 0x4f8cff }));
planeMesh.add(planeEdge);
helperGroup.add(planeMesh);
function updateCutPreview() {
  const show = S.mode === 'parts' && $('chkShowPlane').checked && S.parts.length;
  planeMesh.visible = !!show;
  if (!show) return;
  const n = cutNormal();
  const off = +$('inCutPos').value;
  const all = new THREE.Box3();
  for (const p of targets()) { const b = p.man.boundingBox(); all.expandByPoint(new THREE.Vector3(...b.min)); all.expandByPoint(new THREE.Vector3(...b.max)); }
  const c = all.getCenter(new THREE.Vector3());
  const s = all.getSize(new THREE.Vector3()).length() * 1.1 || 100;
  planeMesh.scale.set(s, s, 1);
  planeMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  planeMesh.position.copy(c.sub(n.clone().multiplyScalar(c.dot(n) - off)));
}

async function doCut() {
  const n = cutNormal();
  const off = +$('inCutPos').value;
  const tg = targets();
  if (!tg.length) return;
  $('inExplode').value = 0;
  await busy('Cortando…', async () => {
    pushUndo();
    const auto = $('chkAutoConn').checked;
    const newSel = [];
    let nConn = 0, nIl = 0;
    for (const p of tg) {
      const [pos, neg] = p.man.splitByPlane([n.x, n.y, n.z], off);
      if (pos.isEmpty() || neg.isEmpty()) continue;
      let A = neg, B = pos; // A recebe o macho (lado de trás do plano), B recebe o furo
      let looseParts = [];
      if ($('chkInterlock').checked) {
        const t = currentTol();
        const il = G.interlockPieces(p.man, [n.x, n.y, n.z], off, +$('inIlWall').value, +$('inIlH').value, +$('inIlTaper').value > 0 ? Math.max(0.08, t.pin * 0.6) : t.pin, t.depthExtra, +$('inIlTaper').value);
        if (il) { const a2 = A.add(il.key), b2 = B.subtract(il.pocket); G.del(A, B, il.key, il.pocket); A = a2; B = b2; nIl++; }
      }
      if (auto) {
        const prm = connParams();
        const pts = G.autoConnectorPoints(p.man, [n.x, n.y, n.z], off, prm.d / 2, Math.max(1.2, prm.d * 0.3));
        for (const pt of pts) {
          const r = applyConnectorPieces(A, B, pt, [n.x, n.y, n.z], prm, true);
          A = r.A; B = r.B; if (r.loose) looseParts.push(r.loose);
          nConn++;
        }
      }
      const idx = S.parts.indexOf(p);
      partGroup.remove(p.mesh);
      const pa = makePart(p.name + ' A', p.color, A, p.label);
      const pb = makePart(p.name + ' B', p.color, B, p.label);
      S.parts.splice(idx, 1, pa, pb);
      partGroup.add(pa.mesh, pb.mesh);
      newSel.push(pa.id, pb.id);
      looseParts.forEach((m, i) => addParts([makePart((connParams().type === 'bobble' ? 'Mola ' : 'Pino ') + (i + 1), '#9aa1ad', m, -1)]));
    }
    S.sel = new Set(newSel);
    renderParts(); updateExplode(); S.cut.reset = true; updateCutRange(); gc();
    status(`Corte feito${nIl ? `, ${nIl} interlock(s)` : ''}${auto ? `, ${nConn} conector(es) automático(s)` : ''}. Use <b>Explodir</b> para ver as faces.`);
    inspectParts();
  });
}

// ============ conectores ============
function connParams() {
  const type = $('selConn').value;
  return { type, d: +$('inConnD').value, L: +$('inConnL').value, pitch: +$('inPitch').value, bobMode: $('selBobble').value, threadStop: +$('inThreadStop').value, gap: +$('inBobGap').value, tol: currentTol() };
}
function applyConnectorPieces(A, B, pt, n, prm, ownInputs = false) {
  // ownInputs: A e B são temporários e podem ser liberados quando substituídos
  const c = G.buildConnector(prm);
  const tmp = [];
  const op = (X, piece, how) => {
    const w = G.place(piece, pt, n); tmp.push(w);
    const r = how === 'add' ? X.add(w) : X.subtract(w);
    if (ownInputs || X.__tmp) G.del(X);
    r.__tmp = true;
    return r;
  };
  if (c.addA) A = op(A, c.addA, 'add');
  if (c.subA) A = op(A, c.subA, 'sub');
  if (B && c.subB) B = op(B, c.subB, 'sub');
  const loose = c.loose ? G.place(c.loose, pt, n) : null;
  G.del(...tmp, c.addA, c.subA, c.subB, c.loose);
  if (A) delete A.__tmp; if (B) delete B.__tmp;
  return { A, B, loose };
}
let ghost = null;
function rebuildGhost() {
  if (ghost) { helperGroup.remove(ghost); ghost.geometry.dispose(); ghost = null; }
  if (S.tool !== 'conn') return;
  const c = G.buildConnector(connParams());
  const list = [c.addA, c.subB, c.subA, c.loose].filter(Boolean);
  const u = G.Manifold.union(list);
  const g = G.geometryFromManifold(u);
  G.del(u, ...list);
  ghost = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xffc04d, transparent: true, opacity: 0.6, depthTest: false }));
  ghost.renderOrder = 10;
  ghost.visible = false;
  helperGroup.add(ghost);
}
async function placeConnector(part, pLocal, n) {
  const prm = connParams();
  await busy('Aplicando conector…', async () => {
    // peça do outro lado: contém o ponto um pouco à frente da face
    const probe = pLocal.clone().add(n.clone().multiplyScalar(Math.min(1, prm.L / 2)));
    let other = null;
    for (const q of S.parts) {
      if (q === part) continue;
      const wn = q.man.windingNumber([[probe.x, probe.y, probe.z]]);
      if (Math.abs(wn[0]) > 0.5) { other = q; break; }
    }
    pushUndo();
    const r = applyConnectorPieces(part.man, other ? other.man : null, [pLocal.x, pLocal.y, pLocal.z], [n.x, n.y, n.z], prm);
    setPartMan(part, r.A);
    if (other) setPartMan(other, r.B);
    if (r.loose) addParts([makePart(prm.type === 'bobble' ? 'Mola' : 'Pino', '#9aa1ad', r.loose, -1)]);
    renderParts(); updateExplode();
    status(`Conector aplicado em <b>${part.name}</b>` + (other ? ` → furo em <b>${other.name}</b>` : ' <span class="warn">(nenhuma peça encostada do outro lado)</span>'));
  });
}

// ============ tolerâncias ============
function fillSelect(sel, obj, def) { sel.innerHTML = Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === def ? 'selected' : ''}>${v.name || k}</option>`).join(''); }
fillSelect($('selPrinter'), G.PRINTERS, 'fdm04');
fillSelect($('selMat'), G.MATERIALS, 'PLA');
fillSelect($('selFit'), G.FITS, 'slip');
function currentTol() { return G.tolerances($('selPrinter').value, $('selMat').value, $('selFit').value); }
function renderTol() {
  const t = currentTol();
  const prm = connParams();
  const d = prm.d;
  const rows = [
    ['Pino fixo: folga radial', t.pin + ' mm'],
    [`→ furo para pino Ø${d}`, 'Ø' + (d + 2 * t.pin).toFixed(2) + ' mm'],
    ['Pino solto: folga (pressão)', t.dowel + ' mm'],
    ['Encaixe bulb: folga no assento', t.snap + ' mm'],
    ['Rosca: folga radial no perfil', t.thread + ' mm'],
    ['Ímã: folga radial', t.magnet + ' mm'],
    ['Entre cores (impressão separada)', t.gap + ' mm'],
    ['Fundo extra nos furos', t.depthExtra + ' mm'],
  ];
  $('tolTable').innerHTML = rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('');
  const notes = [];
  if (prm.type === 'thread') {
    if (d < 6 && $('selPrinter').value.startsWith('fdm')) notes.push('Rosca abaixo de M6 em FDM tende a falhar; prefira ≥ M8.');
    if (prm.pitch < 1.25 && $('selPrinter').value === 'fdm04') notes.push('Passo < 1.25 mm é fino demais para bico 0.4.');
    notes.push('Fase calculada: ao apertar até as faces do corte encostarem, a peça para exatamente na orientação do modelo (ex.: cabeça olhando para frente). Se no real ela passar do ponto (aperto forte, plástico cedendo), use “Parar antes” com alguns graus.');
    notes.push('Para isso funcionar, coloque a rosca no corte (automático) ou numa face plana; imprima com o eixo da rosca na vertical (Z).');
  }
  if (prm.type === 'snap') notes.push('A bola tem uma fenda para flexionar; PLA/PETG funcionam melhor que resina rígida.');
  if (prm.type === 'ball') notes.push('Junta de bola: Ø = bola, Compr. = pescoço exposto. O soquete tem lábio com fendas que flexiona; a folga do assento é pequena para segurar a pose. Imprima a bola em pé.');
  if (prm.type === 'bobble') notes.push({ print: 'Mola: imprima em PETG ou TPU, em pé, sem suporte; encaixe as pontas sob pressão (ou com cola). A cabeça fica ' + prm.gap + ' mm acima do corpo.', buy: 'Use uma mola de Ø externo = diâmetro informado; cole as pontas nos furos.', pivot: 'A cabeça apoia na ponta do pino e balança; funciona melhor com cabeça pesada e o pino em PETG.' }[prm.bobMode]);
  if (prm.type === 'magnet') notes.push('Diâmetro e comprimento = medidas do ímã (comprimento = espessura).');
  $('tolNote').innerHTML = notes.join('<br>');
}

// ============ ferramentas / interação ============
function setTool(t) {
  if (S.tool === t) t = null;
  S.tool = t;
  for (const [id, k] of [['toolPaint', 'paint'], ['toolFill', 'fill'], ['toolSpot', 'spot'], ['toolLayFlat', 'layflat'], ['toolPick', 'pick'], ['toolConn', 'conn'], ['toolCutFace', 'cutface']]) $(id).classList.toggle('on', S.tool === k);
  const hints = { paint: 'Pincel: arraste sobre o modelo · botão direito gira · Esc sai', layflat: 'Clique na face que deve ficar apoiada na mesa', spot: 'Corretor: clique numa mancha para trocar pela cor ao redor', fill: 'Preencher: clique no modelo (modo escolhido em “Preencher por”)', pick: 'Conta-gotas: clique para escolher a cor ativa', conn: 'Clique na face onde o conector deve sair · Esc sai', cutface: 'Clique numa face para alinhar o plano de corte' };
  $('toolhint').style.display = t ? 'block' : 'none';
  $('toolhint').textContent = hints[t] || '';
  rebuildGhost();
  brushCursor.visible = false;
  heightPlane.visible = false;
}

const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
function hit(e) {
  const r = renderer.domElement.getBoundingClientRect();
  mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const objs = S.mode === 'colors' ? colorGroup.children : S.parts.filter((p) => p.visible).map((p) => p.mesh);
  return ray.intersectObjects(objs, false)[0] || null;
}
const brushCursor = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffc04d, side: THREE.DoubleSide, depthTest: false }));
brushCursor.renderOrder = 11;
helperGroup.add(brushCursor);

const heightPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffc04d, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }));
heightPlane.visible = false;
helperGroup.add(heightPlane);
let painting = false, downAt = null;
const cv = renderer.domElement;
cv.addEventListener('pointerdown', (e) => {
  downAt = [e.clientX, e.clientY];
  if (e.button !== 0) return;
  if (S.tool === 'paint' && S.mode === 'colors') {
    const h = hit(e);
    if (h) {
      controls.enabled = false; painting = true; pushUndo();
      brushAt(h.object.userData.obj, h.point, h.face.normal);
    }
  }
}, { capture: true });
let hoverRAF = 0, lastMove = null;
cv.addEventListener('pointermove', (e) => {
  lastMove = e;
  if (hoverRAF) return;
  hoverRAF = requestAnimationFrame(() => {
    hoverRAF = 0;
    const ev = lastMove;
    if (!S.tool) return;
    const h = hit(ev);
    if (S.tool === 'paint') {
      brushCursor.visible = !!h;
      if (h) {
        const r = +$('inBrush').value;
        brushCursor.scale.setScalar(r);
        brushCursor.position.copy(h.point);
        brushCursor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), h.face.normal);
        if (painting) brushAt(h.object.userData.obj, h.point, h.face.normal);
      }
    } else if (S.tool === 'fill') {
      const hm = $('selFill').value;
      heightPlane.visible = !!h && (hm === 'above' || hm === 'below');
      if (heightPlane.visible) {
        const b = new THREE.Box3().setFromObject(colorGroup);
        const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()).length();
        heightPlane.scale.set(s, s, 1); heightPlane.position.set(c.x, c.y, h.point.z);
      }
    } else if (S.tool === 'conn' && ghost) {
      ghost.visible = !!h;
      if (h) { ghost.position.copy(h.point); ghost.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), h.face.normal); }
    }
  });
});
addEventListener('pointerup', (e) => {
  if (painting) { painting = false; controls.enabled = true; return; }
  if (!downAt || e.target !== cv) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved > 4 || e.button !== 0) return;
  const h = hit(e);
  if (S.mode === 'colors') {
    if (!h) return;
    const o = S.src.objects[h.object.userData.obj];
    if (S.tool === 'fill') { pushUndo(); fillAt(h.object.userData.obj, h.faceIndex, h.point); }
    else if (S.tool === 'spot') { pushUndo(); fixSpot(h.object.userData.obj, h.faceIndex); }
    else if (S.tool === 'pick') { S.active = o.label[h.faceIndex]; renderPalette(); setTool(null); }
  } else if (S.mode === 'parts') {
    if (S.tool === 'conn') {
      if (!h) return;
      const part = h.object.userData.part;
      const pl = h.point.clone().sub(h.object.position);
      placeConnector(part, pl, h.face.normal.clone().normalize());
    } else if (S.tool === 'layflat') {
      if (!h) return;
      setTool(null);
      layFlat(h.face.normal.clone());
    } else if (S.tool === 'cutface') {
      if (!h) return;
      const pl = h.point.clone().sub(h.object.position);
      S.cut.faceN = h.face.normal.clone().normalize();
      $('inTiltA').value = 0; $('inTiltB').value = 0;
      document.querySelectorAll('.axis').forEach((b) => b.classList.remove('on'));
      updateCutRange();
      $('inCutPos').value = pl.dot(S.cut.faceN); $('inCutNum').value = (+$('inCutPos').value).toFixed(1);
      updateCutPreview();
      setTool(null);
    } else {
      selectPart(h ? h.object.userData.part : null, e.shiftKey || e.metaKey);
    }
  }
});

function frame() {
  const box = new THREE.Box3().setFromObject(S.mode === 'parts' ? partGroup : colorGroup);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3()).length();
  controls.target.copy(c);
  // distância que faz a esfera do modelo caber na vista, nas duas direções, com margem
  const r = s / 2, vf = THREE.MathUtils.degToRad(camera.fov) / 2, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const dist = (r / Math.sin(Math.min(vf, hf))) * 1.25;
  camera.position.copy(c).add(new THREE.Vector3(0.7, -1, 0.75).normalize().multiplyScalar(dist));
  camera.near = s / 200; camera.far = s * 50; camera.updateProjectionMatrix();
  const gs = Math.max(100, Math.ceil(s / 10) * 20);
  grid.scale.setScalar(gs / 256);
}

// ============ ligações da UI ============
$('btnOpen').onclick = () => $('file').click();
$('file').onchange = (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; };
view.addEventListener('dragover', (e) => { e.preventDefault(); view.classList.add('dragover'); });
view.addEventListener('dragleave', () => view.classList.remove('dragover'));
view.addEventListener('drop', (e) => { e.preventDefault(); view.classList.remove('dragover'); const f = e.dataTransfer.files[0]; if (f) openFile(f); });
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  if (e.key === 'Escape') setTool(null);
  if (e.key === 'f') frame();
});

$('btnScale').onclick = () => busy('Escalando…', () => {
  if (!S.src) return;
  if (S.mode === 'parts' && !confirm('Reescalar descarta as peças geradas. Continuar?')) return;
  let zmax = 0;
  for (const o of S.src.objects) for (let i = 2; i < o.pos.length; i += 3) zmax = Math.max(zmax, o.pos[i]);
  const k = +$('inHeight').value / zmax;
  if (!(k > 0)) return;
  for (const o of S.src.objects) { for (let i = 0; i < o.pos.length; i++) o.pos[i] *= k; computeFaceData(o); }
  S.parts.forEach((p) => partGroup.remove(p.mesh)); S.parts = []; S.undo = []; S.redo = [];
  setMode('colors'); buildColorMeshes(); frame(); renderParts();
  status(`Escala ×${k.toFixed(3)} aplicada.`);
});
$('inK').oninput = () => ($('kVal').textContent = $('inK').value);
$('btnRequant').onclick = () => busy('Agrupando cores…', () => {
  pushUndo();
  S.src.palette = quantize(+$('inK').value).map((hex) => ({ hex }));
  assignLabels(); S.src.base = largestLabel(); S.active = 0;
  refreshColors();
});
$('btnAddColor').onclick = () => { pushUndo(); S.src.palette.push({ hex: '#ff3b3b' }); S.active = S.src.palette.length - 1; renderPalette(); setTool('paint'); };
$('toolPaint').onclick = () => setTool('paint');
$('toolFill').onclick = () => setTool('fill');
$('toolPick').onclick = () => setTool('pick');
$('inBrush').oninput = () => ($('brushVal').textContent = $('inBrush').value);
$('btnSmooth').onclick = () => busy('Suavizando…', smoothLabels);
$('btnIslands').onclick = () => busy('Limpando ilhas…', () => cleanIslands(+$('inIsland').value));
$('btnRefine').onclick = () => busy('Refinando malha…', refineMesh);
$('btnSplit').onclick = generateParts;
$('btnAnalyze').onclick = () => busy('Analisando cores…', analyzeColors);
$('btnRepair').onclick = () => busy('Checando malha…', () => { const r = runCheck(true); buildColorMeshes(); renderReport(r); status(r.anyFix ? 'Malha reparada.' : 'Checagem concluída.'); });
$('btnSimp').onclick = doSimplify;
$('btnSmoothB').onclick = () => busy('Suavizando bordas…', smoothBoundaries);
$('toolSpot').onclick = () => setTool('spot');
$('btnInspect').onclick = () => busy('Inspecionando…', inspectParts);
$('btnFlatAuto').onclick = () => flattenBase(true);
$('btnFlat').onclick = () => flattenBase(false);
$('toolLayFlat').onclick = () => setTool('layflat');
$('btnFlatTest').onclick = () => busy('Medindo apoio…', () => { const r = autoFlatMM(); const a0 = footprint(partsMinZ() + 0.05); $('flatInfo').innerHTML = `Apoio atual ≈ ${a0.toFixed(0)} mm² · sugestão: cortar <b>${r.d} mm</b> → ≈ ${r.area.toFixed(0)} mm²`; $('inFlat').value = r.d; });
$('selFill').onchange = () => { const m = $('selFill').value; $('rowFillTol').style.display = m === 'geom' || m === 'color' || m === 'smart' ? 'flex' : 'none'; $('rowFillTol2').style.display = m === 'smart' ? 'flex' : 'none'; $('lblFillTol').textContent = m === 'color' ? 'Tolerância de cor' : 'Ângulo da quina (°)'; $('inFillTol').value = m === 'geom' ? 8 : m === 'smart' ? 20 : 25; $('fillTolVal').textContent = $('inFillTol').value; if (S.tool !== 'fill') setTool('fill'); };
$('inFillTol').oninput = () => ($('fillTolVal').textContent = $('inFillTol').value);
$('inFillTol2').oninput = () => ($('fillTol2Val').textContent = $('inFillTol2').value);

$('btnBack').onclick = () => { if (confirm('Voltar ao modo de cores descarta as peças. Continuar?')) { S.parts.forEach((p) => partGroup.remove(p.mesh)); S.parts = []; S.undo = []; S.redo = []; gc(); renderParts(); setMode('colors'); } };
$('btnDel').onclick = () => { const s = selected(); if (!s.length) return; pushUndo(); for (const p of s) { partGroup.remove(p.mesh); S.parts.splice(S.parts.indexOf(p), 1); } S.sel.clear(); renderParts(); };
$('btnMerge').onclick = () => busy('Unindo…', () => {
  const s = selected(); if (s.length < 2) return status('Selecione 2+ peças (Shift+clique).', true);
  pushUndo();
  const m = G.Manifold.union(s.map((p) => p.man));
  const idx = S.parts.indexOf(s[0]);
  for (const p of s) { partGroup.remove(p.mesh); S.parts.splice(S.parts.indexOf(p), 1); }
  const np = makePart(s[0].name, s[0].color, m, s[0].label);
  S.parts.splice(Math.min(idx, S.parts.length), 0, np); partGroup.add(np.mesh);
  S.sel = new Set([np.id]); renderParts(); updateExplode();
});
$('btnIsl').onclick = () => busy('Separando ilhas…', () => {
  const s = targets(); pushUndo(); let n = 0;
  for (const p of s) {
    const comps = p.man.decompose();
    if (comps.length < 2) continue;
    const idx = S.parts.indexOf(p); partGroup.remove(p.mesh);
    const nps = comps.sort((a, b) => b.volume() - a.volume()).map((m, i) => makePart(`${p.name}.${i + 1}`, p.color, m, p.label));
    S.parts.splice(idx, 1, ...nps); nps.forEach((q) => partGroup.add(q.mesh)); n += nps.length;
  }
  S.sel.clear(); renderParts(); updateExplode(); status(n ? `${n} peças criadas a partir de ilhas.` : 'Nenhuma ilha solta encontrada.');
});
$('inExplode').oninput = updateExplode;

document.querySelectorAll('.axis').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('.axis').forEach((x) => x.classList.remove('on')); b.classList.add('on');
  S.cut.axis = b.dataset.axis; S.cut.faceN = null; S.cut.reset = true; updateCutRange();
}));
$('toolCutFace').onclick = () => setTool('cutface');
$('inCutPos').oninput = () => { $('inCutNum').value = (+$('inCutPos').value).toFixed(1); updateCutPreview(); };
$('inCutNum').onchange = () => { $('inCutPos').value = $('inCutNum').value; updateCutPreview(); };
$('inTiltA').onchange = $('inTiltB').onchange = updateCutRange;
$('chkShowPlane').onchange = updateCutPreview;
$('btnCut').onclick = doCut;

function syncConnUI() {
  const t = $('selConn').value;
  $('rowThread').style.display = t === 'thread' ? 'flex' : 'none';
  $('rowThreadStop').style.display = t === 'thread' ? 'flex' : 'none';
  $('rowBobble').style.display = t === 'bobble' ? 'flex' : 'none';
  if (t === 'bobble') {
    const bm = $('selBobble').value;
    $('lblD').textContent = bm === 'pivot' ? 'Ø pino' : 'Ø mola';
    $('lblL').textContent = bm === 'buy' ? 'Compr. mola' : bm === 'pivot' ? 'Altura' : 'Compr. mola';
    if (+$('inConnL').value < 8) $('inConnL').value = 12;
    if (+$('inConnD').value < 6) $('inConnD').value = 8;
    renderTol(); rebuildGhost(); return;
  }
  $('lblD').textContent = t === 'thread' ? 'Ø maior' : t === 'magnet' ? 'Ø ímã' : 'Diâmetro';
  $('lblL').textContent = t === 'magnet' ? 'Espessura' : 'Compr.';
  if (t === 'thread') applyThreadPreset();
  if (t === 'magnet' && +$('inConnL').value > 5) { $('inConnD').value = 6; $('inConnL').value = 3; }
  renderTol(); rebuildGhost();
}
function applyThreadPreset() {
  const v = $('selThread').value;
  if (v === 'custom') return;
  const [d, p] = v.split(',').map(Number);
  $('inConnD').value = d; $('inPitch').value = p;
  if (+$('inConnL').value < d) $('inConnL').value = d;
}
$('selConn').onchange = syncConnUI;
$('selBobble').onchange = syncConnUI;
$('inThreadStop').onchange = () => rebuildGhost();
$('inBobGap').onchange = () => rebuildGhost();
$('selThread').onchange = () => { applyThreadPreset(); renderTol(); rebuildGhost(); };
for (const id of ['inConnD', 'inConnL', 'inPitch']) $(id).onchange = () => { if (id !== 'inConnL') $('selThread').value = 'custom'; renderTol(); rebuildGhost(); };
$('toolConn').onclick = () => setTool('conn');
for (const id of ['selPrinter', 'selMat', 'selFit']) $(id).onchange = () => { renderTol(); rebuildGhost(); };

$('btn3mf').onclick = () => busy('Gerando 3MF…', () => {
  const ps = S.parts.filter((p) => p.visible);
  download(build3MF(ps, { spread: $('chkSpread').checked }), (S.src?.file || 'modelo').replace(/\.\w+$/, '') + '_partes.3mf', 'model/3mf');
  status(`3MF exportado com ${ps.length} peça(s).`);
});
$('btnStl').onclick = () => busy('Gerando STLs…', () => {
  const ps = S.parts.filter((p) => p.visible);
  download(buildSTLZip(ps, { spread: $('chkSpread').checked }), (S.src?.file || 'modelo').replace(/\.\w+$/, '') + '_stl.zip', 'application/zip');
  status(`ZIP com ${ps.length} STL(s) exportado.`);
});

// ============ início ============
await busy('Carregando motor de geometria…', G.initGeom);
setMode('none');
$('selFill').value = 'smart'; $('selFill').onchange(); setTool(null);
renderTol();
status('Pronto. Abra um .glb ou .3mf.');
window.__S = S; // depuração
window.__openFile = openFile;

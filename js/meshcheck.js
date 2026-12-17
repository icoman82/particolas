// Checagem, reparo e simplificação (preservando cores) da malha de origem.
// Um "objeto" tem: pos (Float32Array), tri (Uint32Array), label (Uint16Array por triângulo),
// rgb (Float32Array 3/tri), uv (6/tri ou null), samp (array por tri ou null).
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

function edgeMap(o) {
  const nv = o.pos.length / 3;
  const em = new Map(); // chave não dirigida -> lista de [face, a, b]
  for (let f = 0; f < o.tri.length / 3; f++) for (let k = 0; k < 3; k++) {
    const a = o.tri[f * 3 + k], b = o.tri[f * 3 + ((k + 1) % 3)];
    const key = a < b ? a * nv + b : b * nv + a;
    let l = em.get(key);
    if (!l) em.set(key, (l = []));
    l.push(f, a, b);
  }
  return em;
}

function signedVolume(pos, tri, faces) {
  let v = 0;
  for (const f of faces) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return v / 6;
}

/** Diagnóstico: arestas abertas, não-manifold, orientação, componentes, faces duplicadas. */
export function checkMesh(o) {
  const em = edgeMap(o);
  let open = 0, nonman = 0, flipped = 0;
  for (const l of em.values()) {
    const n = l.length / 3;
    if (n === 1) open++;
    else if (n > 2) nonman++;
    else if (l[1] === l[4]) flipped++; // mesma direção nas duas faces -> orientação inconsistente
  }
  const seen = new Set();
  let dup = 0;
  for (let f = 0; f < o.tri.length / 3; f++) {
    const t = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]].sort((x, y) => x - y).join(',');
    if (seen.has(t)) dup++; else seen.add(t);
  }
  const all = Array.from({ length: o.tri.length / 3 }, (_, i) => i);
  const vol = signedVolume(o.pos, o.tri, all);
  return { tris: o.tri.length / 3, verts: o.pos.length / 3, open, nonman, flipped, dup, inverted: vol < 0, ok: !open && !nonman && !flipped && !dup && vol > 0 };
}

/** Reconstrói arrays por triângulo a partir de uma lista de [a,b,c,src]. */
function rebuild(o, faces, newPos) {
  const n = faces.length / 4;
  const tri = new Uint32Array(n * 3), label = new Uint16Array(n), rgb = new Float32Array(n * 3);
  const uv = o.uv ? new Float32Array(n * 6) : null;
  const samp = o.samp ? new Array(n) : null;
  for (let i = 0; i < n; i++) {
    const s = faces[i * 4 + 3];
    tri[i * 3] = faces[i * 4]; tri[i * 3 + 1] = faces[i * 4 + 1]; tri[i * 3 + 2] = faces[i * 4 + 2];
    label[i] = o.label[s];
    rgb[i * 3] = o.rgb[s * 3]; rgb[i * 3 + 1] = o.rgb[s * 3 + 1]; rgb[i * 3 + 2] = o.rgb[s * 3 + 2];
    if (uv) for (let k = 0; k < 6; k++) uv[i * 6 + k] = o.uv[s * 6 + k];
    if (samp) samp[i] = o.samp[s];
  }
  Object.assign(o, { tri, label, rgb, uv, samp });
  if (newPos) o.pos = newPos;
}

/** Repara: remove duplicadas, excesso em arestas não-manifold, orienta, fecha buracos. */
function repairPass(o, log, pass) {
  // 1. faces duplicadas
  {
    const groups = new Map();
    for (let f = 0; f < o.tri.length / 3; f++) {
      const k = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]].sort((x, y) => x - y).join(',');
      const g = groups.get(k);
      if (g) g.push(f); else groups.set(k, [f]);
    }
    const drop = new Set();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      // faces opostas (frente e verso) formam uma "folha" sem volume: remove todas
      const sig = (f) => { const t = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]]; const m = t.indexOf(Math.min(...t)); return t[(m + 1) % 3]; };
      const s0 = sig(g[0]);
      if (g.some((f) => sig(f) !== s0)) g.forEach((f) => drop.add(f));
      else g.slice(1).forEach((f) => drop.add(f));
    }
    if (drop.size) {
      const faces = [];
      for (let f = 0; f < o.tri.length / 3; f++) if (!drop.has(f)) faces.push(o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2], f);
      rebuild(o, faces);
      log.push(`${drop.size} face(s) duplicada(s) removida(s)`);
    }
  }
  // 2. arestas com mais de 2 faces: remove as faces extras
  {
    const em = edgeMap(o);
    const drop = new Set();
    for (const l of em.values()) if (l.length / 3 > 2) for (let i = 2; i < l.length / 3; i++) drop.add(l[i * 3]);
    if (drop.size) {
      const faces = [];
      for (let f = 0; f < o.tri.length / 3; f++) if (!drop.has(f)) faces.push(o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2], f);
      rebuild(o, faces);
      log.push(`${drop.size} face(s) em aresta não-manifold removida(s)`);
    }
  }
  // 3. orientação consistente por componente + normais para fora
  {
    const n = o.tri.length / 3;
    const em = edgeMap(o);
    const nbr = new Int32Array(n * 3).fill(-1);
    for (const l of em.values()) if (l.length === 6) {
      const f = l[0], g = l[3];
      for (let k = 0; k < 3; k++) if (nbr[f * 3 + k] < 0) { nbr[f * 3 + k] = g; break; }
      for (let k = 0; k < 3; k++) if (nbr[g * 3 + k] < 0) { nbr[g * 3 + k] = f; break; }
    }
    const comp = new Int32Array(n).fill(-1);
    const flip = new Uint8Array(n);
    const dirOf = (f, a, b) => { // 1 se a->b aparece na face f na sua orientação atual
      const t = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]];
      if (flip[f]) t.reverse();
      for (let k = 0; k < 3; k++) if (t[k] === a && t[(k + 1) % 3] === b) return 1;
      return 0;
    };
    let flips = 0, inv = 0, ncomp = 0;
    for (let s = 0; s < n; s++) {
      if (comp[s] >= 0) continue;
      const members = [s];
      comp[s] = ncomp;
      for (let qi = 0; qi < members.length; qi++) {
        const f = members[qi];
        for (let k = 0; k < 3; k++) {
          const g = nbr[f * 3 + k];
          if (g < 0 || comp[g] >= 0) continue;
          // aresta compartilhada
          const tf = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]];
          const tg = new Set([o.tri[g * 3], o.tri[g * 3 + 1], o.tri[g * 3 + 2]]);
          const sh = tf.filter((v) => tg.has(v));
          if (sh.length === 2) {
            const [a, b] = sh;
            const df = dirOf(f, a, b) || 0, dg = dirOf(g, a, b) || 0;
            if (df === dg) { flip[g] = 1; flips++; }
          }
          comp[g] = ncomp;
          members.push(g);
        }
      }
      // volume do componente -> para fora
      let v = 0;
      for (const f of members) {
        let a = o.tri[f * 3] * 3, b = o.tri[f * 3 + 1] * 3, c = o.tri[f * 3 + 2] * 3;
        if (flip[f]) { const t = b; b = c; c = t; }
        const p = o.pos;
        v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
      }
      if (v < 0) { for (const f of members) flip[f] ^= 1; inv++; }
      ncomp++;
    }
    let changed = 0;
    for (let f = 0; f < n; f++) if (flip[f]) { const t = o.tri[f * 3 + 1]; o.tri[f * 3 + 1] = o.tri[f * 3 + 2]; o.tri[f * 3 + 2] = t; changed++; }
    if (flips) log.push(`${flips} face(s) com orientação invertida corrigida(s)`);
    if (inv) log.push(`${inv} parte(s) virada(s) do avesso corrigida(s)`);
  }
  // 3b. arestas ainda inconsistentes (malha não orientável localmente): remove as faces
  if (pass > 0) {
    const em = edgeMap(o);
    const drop = new Set();
    for (const l of em.values()) if (l.length === 6 && l[1] === l[4]) { drop.add(l[0]); drop.add(l[3]); }
    if (drop.size) {
      const faces = [];
      for (let f = 0; f < o.tri.length / 3; f++) if (!drop.has(f)) faces.push(o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2], f);
      rebuild(o, faces);
      log.push(`${drop.size} face(s) torcida(s) removida(s)`);
    }
  }
  // 4. fechar buracos (laços de borda) com leque a partir do centro
  {
    const em = edgeMap(o);
    const next = new Map(); // borda dirigida a->b (lado da face), buraco percorre b->a
    const srcFace = new Map();
    for (const l of em.values()) if (l.length === 3) { next.set(l[2], l[1]); srcFace.set(l[2], l[0]); }
    if (next.size) {
      const pos = Array.from(o.pos);
      const faces = [];
      for (let f = 0; f < o.tri.length / 3; f++) faces.push(o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2], f);
      let holes = 0;
      const used = new Set();
      for (const start of next.keys()) {
        if (used.has(start)) continue;
        const loop = [];
        let v = start, guard = 0;
        while (!used.has(v) && next.has(v) && guard++ < 200000) { used.add(v); loop.push(v); v = next.get(v); }
        if (v !== start || loop.length < 3) continue;
        holes++;
        const src = srcFace.get(loop[0]);
        if (loop.length === 3) { faces.push(loop[0], loop[1], loop[2], src); continue; }
        let cx = 0, cy = 0, cz = 0;
        for (const i of loop) { cx += o.pos[i * 3]; cy += o.pos[i * 3 + 1]; cz += o.pos[i * 3 + 2]; }
        const c = pos.length / 3;
        pos.push(cx / loop.length, cy / loop.length, cz / loop.length);
        for (let i = 0; i < loop.length; i++) faces.push(loop[i], loop[(i + 1) % loop.length], c, srcFace.get(loop[i]) ?? src);
      }
      if (holes) { rebuild(o, faces, new Float32Array(pos)); log.push(`${holes} buraco(s) fechado(s)`); }
    }
  }
}

/** Repara em até 4 passadas: duplicadas, não-manifold, orientação, faces torcidas, buracos. */
export function repairMesh(o) {
  const log = [];
  for (let pass = 0; pass < 4; pass++) {
    repairPass(o, log, pass);
    if (checkMesh(o).ok) break;
  }
  // resume mensagens repetidas
  const agg = new Map();
  for (const l of log) { const m = /^(\d+) (.*)$/.exec(l); if (m) agg.set(m[2], (agg.get(m[2]) || 0) + +m[1]); else agg.set(l, 0); }
  return [...agg].map(([k, v]) => (v ? `${v} ${k}` : k));
}

/**
 * Simplifica mantendo as bordas entre cores: a malha continua soldada e os vértices
 * que ficam na fronteira entre duas cores são travados (não se movem nem somem).
 */
export async function simplifyMesh(o, targetTris) {
  await MeshoptSimplifier.ready;
  const n = o.tri.length / 3, nv = o.pos.length / 3;
  if (targetTris >= n) return false;
  // rótulos de cada vértice (até 2 guardados; mais = fronteira)
  const vl = new Int32Array(nv).fill(-1), lock = new Uint8Array(nv);
  for (let f = 0; f < n; f++) for (let k = 0; k < 3; k++) {
    const v = o.tri[f * 3 + k], l = o.label[f];
    if (vl[v] < 0) vl[v] = l; else if (vl[v] !== l) lock[v] = 1;
  }
  // mapa de triângulos originais (para rotular triângulos só de fronteira)
  const orig = new Map();
  for (let f = 0; f < n; f++) {
    const t = [o.tri[f * 3], o.tri[f * 3 + 1], o.tri[f * 3 + 2]].sort((a, b) => a - b);
    orig.set(t[0] * nv * 1.0 + t[1] + '_' + t[2], o.label[f]);
  }
  const [res] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(o.tri), o.pos, 3, new Float32Array(0), 0, [], lock, Math.floor(targetTris) * 3, 0.05, []);
  const nt = res.length / 3;
  const label = new Uint16Array(nt);
  for (let f = 0; f < nt; f++) {
    const t = [res[f * 3], res[f * 3 + 1], res[f * 3 + 2]];
    const free = t.find((v) => !lock[v]);
    if (free !== undefined) { label[f] = vl[free]; continue; }
    const s2 = t.slice().sort((a, b) => a - b);
    const l = orig.get(s2[0] * nv * 1.0 + s2[1] + '_' + s2[2]);
    label[f] = l !== undefined ? l : vl[t[0]];
  }
  // compacta vértices
  const remap = new Int32Array(nv).fill(-1);
  const np = [];
  const tri = new Uint32Array(nt * 3);
  for (let i = 0; i < res.length; i++) {
    const v = res[i];
    if (remap[v] < 0) { remap[v] = np.length / 3; np.push(o.pos[v * 3], o.pos[v * 3 + 1], o.pos[v * 3 + 2]); }
    tri[i] = remap[v];
  }
  const colOf = o.paletteRGB;
  const R = new Float32Array(nt * 3);
  for (let f = 0; f < nt; f++) { const c = colOf[label[f]] || [0.7, 0.7, 0.7]; R[f * 3] = c[0]; R[f * 3 + 1] = c[1]; R[f * 3 + 2] = c[2]; }
  Object.assign(o, { pos: new Float32Array(np), tri, label, rgb: R, uv: null, samp: null });
  delete o.paletteRGB;
  return true;
}

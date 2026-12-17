// Leitor 3MF próprio: lê cores de basematerials/colorgroup, pintura multicor (paint_color /
// mmu_segmentation do Bambu/Orca/Prusa) e o filamento (extrusora) de cada objeto/peça.
import { unzipSync, strFromU8 } from '../vendor/fflate.js';

const attrRe = /([\w:]+)\s*=\s*"([^"]*)"/g;
function attrs(s) {
  const o = {};
  let m;
  attrRe.lastIndex = 0;
  while ((m = attrRe.exec(s))) o[m[1]] = m[2];
  return o;
}

function hexColor(s) {
  if (!s) return null;
  s = s.trim().replace('#', '');
  if (s.length < 6) return null;
  return [parseInt(s.slice(0, 2), 16) / 255, parseInt(s.slice(2, 4), 16) / 255, parseInt(s.slice(4, 6), 16) / 255];
}

// matriz 3MF (12 números, vetores-linha) -> array 16 column-major
function parseTransform(s) {
  if (!s) return null;
  const m = s.trim().split(/\s+/).map(Number);
  return [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, m[9], m[10], m[11], 1];
}
const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) { // a*b column-major
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

/** Decodifica a árvore de pintura (TriangleSelector) e devolve o estado dominante. */
function paintState(str) {
  if (!str) return 0;
  let idx = 0;
  const next = () => {
    if (idx >= str.length) return 0;
    return parseInt(str[str.length - 1 - idx++], 16) || 0;
  };
  const acc = new Map();
  const walk = (w) => {
    const code = next();
    const split = code & 3;
    if (split === 0) {
      let st = code >> 2;
      if (st === 3) st = next() + 3;
      acc.set(st, (acc.get(st) || 0) + w);
    } else {
      const n = split + 1;
      for (let i = 0; i < n; i++) walk(w / n);
    }
  };
  try { walk(1); } catch (e) { return 0; }
  let best = 0, bw = -1;
  for (const [s, w] of acc) if (w > bw) { bw = w; best = s; }
  return best;
}

function parseModelFile(xml) {
  const res = { objects: new Map(), groups: new Map() };
  // basematerials
  for (const m of xml.matchAll(/<(?:\w+:)?basematerials([^>]*)>([\s\S]*?)<\/(?:\w+:)?basematerials>/g)) {
    const id = attrs(m[1]).id;
    const cols = [...m[2].matchAll(/<(?:\w+:)?base\b([^>]*)\/?>/g)].map((b) => hexColor(attrs(b[1]).displaycolor) || [0.7, 0.7, 0.7]);
    res.groups.set(id, cols);
  }
  for (const m of xml.matchAll(/<(?:\w+:)?colorgroup([^>]*)>([\s\S]*?)<\/(?:\w+:)?colorgroup>/g)) {
    const id = attrs(m[1]).id;
    const cols = [...m[2].matchAll(/<(?:\w+:)?color\b([^>]*)\/?>/g)].map((b) => hexColor(attrs(b[1]).color) || [0.7, 0.7, 0.7]);
    res.groups.set(id, cols);
  }
  // objetos
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  let m;
  while ((m = objRe.exec(xml))) {
    const a = attrs(m[1]);
    const body = m[2];
    const obj = { id: a.id, name: a.name || 'obj' + a.id, pid: a.pid, pindex: a.pindex ? +a.pindex : 0 };
    const vi = body.indexOf('<vertices');
    if (vi >= 0) {
      const vEnd = body.indexOf('</vertices>', vi);
      const vtxt = body.slice(vi, vEnd);
      const pos = [];
      const vr = /<vertex\b([^>]*)\/>/g;
      let v;
      while ((v = vr.exec(vtxt))) {
        const s = v[1];
        const x = /\bx="([^"]+)"/.exec(s), y = /\by="([^"]+)"/.exec(s), z = /\bz="([^"]+)"/.exec(s);
        pos.push(+x[1], +y[1], +z[1]);
      }
      const ti = body.indexOf('<triangles', vEnd);
      const ttxt = body.slice(ti, body.indexOf('</triangles>', ti));
      const tri = [], tp = [];
      const tr = /<triangle\b([^>]*)\/>/g;
      let t;
      while ((t = tr.exec(ttxt))) {
        const s = t[1];
        tri.push(+/v1="(\d+)"/.exec(s)[1], +/v2="(\d+)"/.exec(s)[1], +/v3="(\d+)"/.exec(s)[1]);
        let info = null;
        if (s.length > 30) {
          const at = attrs(s);
          const paint = at.paint_color || at['slic3rpe:mmu_segmentation'] || at.mmu_segmentation;
          if (at.pid !== undefined || at.p1 !== undefined || paint) {
            info = { pid: at.pid, p1: at.p1 !== undefined ? +at.p1 : undefined, paint: paint ? paintState(paint) : undefined };
          }
        }
        tp.push(info);
      }
      obj.mesh = { pos: new Float32Array(pos), tri: new Uint32Array(tri), tp };
    } else {
      obj.components = [...body.matchAll(/<component\b([^>]*)\/>/g)].map((c) => {
        const ca = attrs(c[1]);
        return { objectid: ca.objectid, path: ca['p:path'] || ca.path, transform: parseTransform(ca.transform) || I4 };
      });
    }
    res.objects.set(a.id, obj);
  }
  return res;
}

const PALETTE = ['#e8e8e8', '#d62828', '#1d4ed8', '#16a34a', '#f59e0b', '#111111', '#9333ea', '#ec4899', '#06b6d4', '#a16207'];

export function load3MF(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const txt = (p) => {
    const k = Object.keys(files).find((f) => f.toLowerCase() === p.replace(/^\//, '').toLowerCase());
    return k ? strFromU8(files[k]) : null;
  };
  const rootName = Object.keys(files).find((f) => /^3D\/[^/]+\.model$/i.test(f));
  const root = txt(rootName);
  if (!root) throw new Error('3MF sem 3D/3dmodel.model');

  // cores de filamento (Bambu/Orca: project_settings.config; Prusa: Slic3r_PE.config)
  let filament = null;
  try {
    const ps = txt('Metadata/project_settings.config');
    if (ps) filament = JSON.parse(ps).filament_colour;
  } catch (e) {}
  if (!filament) {
    const pe = txt('Metadata/Slic3r_PE.config');
    const mm = pe && /;\s*extruder_colour\s*=\s*(.*)/.exec(pe);
    if (mm) filament = mm[1].split(';').map((s) => s.trim());
    const fc = pe && /;\s*filament_colour\s*=\s*(.*)/.exec(pe);
    if (filament && fc) filament = filament.map((c, i) => (c && c.length > 1 ? c : fc[1].split(';')[i]));
  }
  const extColor = (e) => hexColor((filament && filament[e - 1]) || PALETTE[(e - 1) % PALETTE.length]);

  // extrusora por objeto/peça (Bambu model_settings.config ou Prusa Slic3r_PE_model.config)
  const objExt = new Map(), partExt = new Map();
  const ms = txt('Metadata/model_settings.config') || txt('Metadata/Slic3r_PE_model.config');
  if (ms) {
    for (const o of ms.matchAll(/<object\s+id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
      const head = o[2].split(/<part|<volume/)[0];
      const e = /key="extruder"\s+value="(\d+)"/.exec(head);
      if (e) objExt.set(o[1], +e[1]);
      for (const p of o[2].matchAll(/<part\s+id="(\d+)"[^>]*>([\s\S]*?)<\/part>/g)) {
        const pe = /key="extruder"\s+value="(\d+)"/.exec(p[2]);
        if (pe) partExt.set(o[1] + ':' + p[1], +pe[1]);
      }
    }
  }

  const cache = new Map();
  const getModel = (path) => {
    const key = path || rootName;
    if (!cache.has(key)) cache.set(key, parseModelFile(path ? txt(path) : root));
    return cache.get(key);
  };
  const rootModel = getModel(null);

  const out = [];
  const emit = (model, obj, M, ext, name) => {
    const { pos, tri, tp } = obj.mesh;
    const P = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      P[i] = M[0] * x + M[4] * y + M[8] * z + M[12];
      P[i + 1] = M[1] * x + M[5] * y + M[9] * z + M[13];
      P[i + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
    }
    const nT = tri.length / 3;
    const rgb = new Float32Array(nT * 3);
    const objColor = obj.pid && model.groups.get(obj.pid) ? model.groups.get(obj.pid)[obj.pindex] : null;
    const base = ext ? extColor(ext) : objColor || hexColor(PALETTE[out.length % PALETTE.length]);
    for (let f = 0; f < nT; f++) {
      let c = base;
      const info = tp[f];
      if (info) {
        if (info.paint) c = extColor(info.paint);
        else if (info.p1 !== undefined) {
          const g = model.groups.get(info.pid || obj.pid);
          if (g && g[info.p1]) c = g[info.p1];
        }
      }
      rgb[f * 3] = c[0]; rgb[f * 3 + 1] = c[1]; rgb[f * 3 + 2] = c[2];
    }
    out.push({ name, pos: P, tri, rgb });
  };
  const walk = (model, id, M, topId, ext, name, depth) => {
    const obj = model.objects.get(id);
    if (!obj || depth > 10) return;
    if (obj.mesh) emit(model, obj, M, ext, name || obj.name);
    else for (const c of obj.components || []) {
      const sub = c.path ? getModel(c.path) : model;
      const e = partExt.get(topId + ':' + c.objectid) || ext;
      walk(sub, c.objectid, mul(M, c.transform), topId, e, name || obj.name, depth + 1);
    }
  };
  for (const it of root.matchAll(/<item\b([^>]*)\/>/g)) {
    const a = attrs(it[1]);
    walk(rootModel, a.objectid, parseTransform(a.transform) || I4, a.objectid, objExt.get(a.objectid), null, 0);
  }
  if (!out.length) throw new Error('Nenhuma malha encontrada no 3MF');
  return { objects: out, zUp: true };
}

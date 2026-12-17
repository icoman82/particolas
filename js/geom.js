// Motor de geometria: Manifold (booleanas robustas) + construção de conectores e roscas.
import * as THREE from 'three';
import Module from '../vendor/manifold/manifold.js';

export let W, Manifold, CrossSection;

export async function initGeom() {
  W = await Module();
  W.setup();
  ({ Manifold, CrossSection } = W);
}

// ---------- conversões ----------

/** Cria um Manifold a partir de posições soldadas + índices. Tenta reparar pequenas falhas. */
export function manifoldFromArrays(pos, tri) {
  const mesh = new W.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tri) });
  try { return new Manifold(mesh); } catch (e) { /* tenta soldar */ }
  try { mesh.merge(); return new Manifold(mesh); } catch (e) { return null; }
}

export function del(...ms) {
  for (const m of ms) if (m && typeof m.delete === 'function') { try { m.delete(); } catch (e) {} }
}

export function isOk(m) {
  if (!m) return false;
  const s = m.status();
  return (s === 'NoError' || s === 0) && !m.isEmpty();
}

export function geometryFromManifold(m) {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    pos[i * 3] = mesh.vertProperties[i * np];
    pos[i * 3 + 1] = mesh.vertProperties[i * np + 1];
    pos[i * 3 + 2] = mesh.vertProperties[i * np + 2];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export function meshArrays(m) {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = mesh.vertProperties[i * np + k];
  return { pos, tri: new Uint32Array(mesh.triVerts) };
}

/** Matriz (column-major) que leva o eixo +Z local ao vetor n, com origem em p. */
export function frameMatrix(p, n) {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...n).normalize());
  const m = new THREE.Matrix4().compose(new THREE.Vector3(...p), q, new THREE.Vector3(1, 1, 1));
  return Array.from(m.elements);
}

export function place(man, p, n) { return man.transform(frameMatrix(p, n)); }

// ---------- incrustação por cor ----------

/**
 * Constrói o sólido de uma região de cor: a superfície da região extrudada para dentro
 * (ao longo da normal do vértice) por `depth`. Retorna Manifold (ainda não recortado pelo corpo).
 */
export function regionShell(pos, tri, vnorm, faceMask, depth, eps, lateral = 0) {
  const nTri = tri.length / 3;
  const map = new Map(); // vértice global -> índice local
  const vp = [];
  const outTri = [];
  const edgeCount = new Map(); // "a,b" dirigido
  const local = (g) => {
    let i = map.get(g);
    if (i === undefined) {
      i = vp.length / 3 / 2; // pares (topo, fundo)
      map.set(g, i);
      const x = pos[g * 3], y = pos[g * 3 + 1], z = pos[g * 3 + 2];
      const nx = vnorm[g * 3], ny = vnorm[g * 3 + 1], nz = vnorm[g * 3 + 2];
      vp.push(x + nx * eps, y + ny * eps, z + nz * eps, x - nx * depth, y - ny * depth, z - nz * depth);
    }
    return i;
  };
  const faces = [];
  for (let f = 0; f < nTri; f++) {
    if (!faceMask[f]) continue;
    const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2];
    faces.push(a, b, c);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) edgeCount.set(u + ',' + v, 1);
  }
  if (!faces.length) return null;
  for (let i = 0; i < faces.length; i += 3) {
    const A = local(faces[i]), B = local(faces[i + 1]), C = local(faces[i + 2]);
    outTri.push(2 * A, 2 * B, 2 * C); // topo
    outTri.push(2 * A + 1, 2 * C + 1, 2 * B + 1); // fundo invertido
  }
  // empurra bordas para fora (folga lateral) — direção = (b-a) x n
  if (lateral > 0) {
    const push = new Map();
    for (let i = 0; i < faces.length; i += 3) {
      const tr = [faces[i], faces[i + 1], faces[i + 2]];
      for (let k = 0; k < 3; k++) {
        const u = tr[k], v = tr[(k + 1) % 3];
        if (edgeCount.has(v + ',' + u)) continue;
        const ex = pos[v * 3] - pos[u * 3], ey = pos[v * 3 + 1] - pos[u * 3 + 1], ez = pos[v * 3 + 2] - pos[u * 3 + 2];
        for (const g of [u, v]) {
          const nx = vnorm[g * 3], ny = vnorm[g * 3 + 1], nz = vnorm[g * 3 + 2];
          const o = push.get(g) || [0, 0, 0];
          o[0] += ey * nz - ez * ny; o[1] += ez * nx - ex * nz; o[2] += ex * ny - ey * nx;
          push.set(g, o);
        }
      }
    }
    for (const [g, o] of push) {
      const l = Math.hypot(o[0], o[1], o[2]) || 1;
      const i = map.get(g) * 6;
      for (let k = 0; k < 3; k++) { vp[i + k] += (o[k] / l) * lateral; vp[i + 3 + k] += (o[k] / l) * lateral; }
    }
  }
  // paredes nas bordas da região
  for (let i = 0; i < faces.length; i += 3) {
    const tr = [faces[i], faces[i + 1], faces[i + 2]];
    for (let k = 0; k < 3; k++) {
      const u = tr[k], v = tr[(k + 1) % 3];
      if (edgeCount.has(v + ',' + u)) continue; // aresta interna
      const A = map.get(u), B = map.get(v);
      outTri.push(2 * A, 2 * A + 1, 2 * B);
      outTri.push(2 * B, 2 * A + 1, 2 * B + 1);
    }
  }
  const mesh = new W.Mesh({ numProp: 3, vertProperties: new Float32Array(vp), triVerts: new Uint32Array(outTri) });
  try { return new Manifold(mesh); } catch (e) {}
  try { mesh.merge(); return new Manifold(mesh); } catch (e) { return null; }
}

export function vertexNormals(pos, tri) {
  const n = new Float32Array(pos.length);
  for (let f = 0; f < tri.length; f += 3) {
    const a = tri[f] * 3, b = tri[f + 1] * 3, c = tri[f + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // ponderado pela área
    for (const i of [a, b, c]) { n[i] += nx; n[i + 1] += ny; n[i + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

/** Expande um sólido por r (folga). Usa soma de Minkowski com esfera grosseira. */
export function expand(m, r) {
  if (r <= 0) return m;
  return m.minkowskiSum(Manifold.sphere(r, 8));
}

// ---------- tolerâncias ----------

export const PRINTERS = {
  fdm04: { name: 'FDM bico 0.4', k: 1.0 },
  fdm06: { name: 'FDM bico 0.6', k: 1.3 },
  fdm02: { name: 'FDM bico 0.2', k: 0.7 },
  resin: { name: 'Resina (SLA/MSLA)', k: 0.5 },
};
export const MATERIALS = {
  PLA: { add: 0.0 }, PETG: { add: 0.03 }, 'ABS/ASA': { add: 0.05 }, TPU: { add: 0.1 }, Resina: { add: 0.0 },
};
export const FITS = {
  press: { name: 'Pressão (fixo)', c: 0.05 },
  snug: { name: 'Justo', c: 0.12 },
  slip: { name: 'Deslizante', c: 0.2 },
  loose: { name: 'Folgado', c: 0.3 },
};

/** Calcula todas as folgas (radiais, por lado) em mm. */
export function tolerances(printer, material, fit) {
  const k = PRINTERS[printer].k, add = MATERIALS[material].add;
  const c = (v) => Math.round((v * k + add) * 100) / 100;
  return {
    pin: c(FITS[fit].c),          // pino fixo na peça A, furo na peça B
    dowel: c(FITS.press.c),       // pino solto: aperta nos dois furos
    thread: c(0.25),              // rosca: folga radial no perfil
    snap: c(0.15),                // encaixe bulb: folga no assento
    magnet: c(0.1),               // bolso de ímã (aperto leve)
    gap: c(0.1),                  // entre peças coloridas impressas separadas
    depthExtra: Math.round((0.3 * k) * 100) / 100, // fundo extra no furo
  };
}

// ---------- conectores (eixo +Z local, plano de união em z=0, peça A em z<0, peça B em z>0) ----------

const Q = 48;

function cyl(h, r1, r2 = r1, z0 = 0) { return Manifold.cylinder(h, r1, r2, Q).translate([0, 0, z0]); }

/** perfil de rosca ISO aproximado como função do ângulo -> extrusão com torção = hélice exata */
export function threadSolid(rMajor, pitch, length, segs = 72) {
  const h = 0.54 * pitch;
  const rMinor = rMajor - h;
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const u = i / segs;
    let t; // 0 = raiz, 1 = crista
    if (u < 1 / 16) t = 1;
    else if (u < 6 / 16) t = 1 - (u - 1 / 16) / (5 / 16);
    else if (u < 10 / 16) t = 0;
    else if (u < 15 / 16) t = (u - 10 / 16) / (5 / 16);
    else t = 1;
    const r = rMinor + h * t;
    const a = 2 * Math.PI * u;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const nDiv = Math.max(4, Math.ceil((length / pitch) * 24));
  return Manifold.extrude([pts], length, nDiv, (-360 * length) / pitch);
}

/**
 * Retorna { addA, subA, addB, subB, loose } (Manifolds locais) para um conector.
 * p = parâmetros: tipo, d (diâmetro), L (comprimento acima da junção), pitch, tol (objeto tolerances)
 */
export function buildConnector(p) {
  const t = p.tol;
  const r = p.d / 2;
  const L = p.L;
  const out = {};
  switch (p.type) {
    case 'pin': {
      const ch = Math.min(0.6, r * 0.3);
      out.addA = Manifold.union([cyl(L - ch + 1, r, r, -1), cyl(ch, r, r - ch, L - ch)]);
      const rh = r + t.pin;
      out.subB = Manifold.union([cyl(L + t.depthExtra + 0.5, rh, rh, -0.5), cyl(0.6, rh + 0.5, rh, -0.01)]);
      break;
    }
    case 'dowel': {
      const rh = r + t.dowel;
      const half = L / 2;
      out.subA = cyl(half + t.depthExtra + 0.5, rh, rh, -(half + t.depthExtra));
      out.subB = cyl(half + t.depthExtra + 0.5, rh, rh, -0.5);
      const ch = Math.min(0.5, r * 0.25);
      out.loose = Manifold.union([cyl(L - 2 * ch, r, r, -half + ch), cyl(ch, r - ch, r, -half), cyl(ch, r, r - ch, half - ch)]);
      break;
    }
    case 'snap': { // bulb: pescoço + bola com fenda, assento com abertura mais estreita
      const rn = r * 0.68;
      const zc = Math.max(L - r, r * 0.9);
      const neck = cyl(zc + 1, rn, rn, -1);
      const ball = Manifold.sphere(r, Q).translate([0, 0, zc]);
      let peg = Manifold.union([neck, ball]).trimByPlane([0, 0, -1], -(zc + r * 0.75)); // topo achatado
      const slotW = Math.max(0.8, 2 * (r - rn - t.snap) + 0.4);
      const slot = Manifold.cube([slotW, 2 * r + 2, r * 2], true).translate([0, 0, zc + r * 0.35]);
      out.addA = peg.subtract(slot);
      const rs = r + t.snap;
      out.subB = Manifold.union([
        cyl(zc + 0.5, rn + t.snap, rn + t.snap, -0.5),
        Manifold.sphere(rs, Q).translate([0, 0, zc]),
        cyl(0.8, rn + t.snap + 0.6, rn + t.snap, -0.01),
        cyl(t.depthExtra + 0.2, rs * 0.8, rs * 0.8, zc + r * 0.6),
      ]);
      break;
    }
    case 'thread': {
      const pitch = p.pitch;
      const h = 0.54 * pitch;
      // macho na peça A
      const male = threadSolid(r, pitch, L).intersect(Manifold.union([cyl(L - h, r + 1), cyl(h, r, r - h, L - h)]));
      out.addA = Manifold.union([male, cyl(1.2, r - h, r - h, -1)]);
      // fêmea na peça B, perfil aberto pela folga radial.
      // FASE: numa hélice, deslocar no eixo = girar. A fêmea começa um passo inteiro abaixo
      // (mesma fase do macho) e desce `g` para que o filete que trabalha ao apertar já encoste
      // na posição modelada: assim, com as faces do corte encostadas, a peça para exatamente
      // na orientação do modelo (ex.: cabeça olhando para frente).
      const g = ((5 / 16) / 0.54) * t.thread;      // folga axial de cada flanco
      const s = ((p.threadStop || 0) / 360) * pitch; // ajuste fino: parar X° antes
      const fL = L + t.depthExtra + pitch;
      const female = threadSolid(r + t.thread, pitch, fL + pitch).translate([0, 0, -pitch - g - s]);
      out.subB = Manifold.union([female, cyl(h + 0.3, r + t.thread + 0.3, r + t.thread - h, -0.01)]);
      break;
    }
    case 'bobble': { // cabeça que balança: A = corpo, B = cabeça (flutua `gap` acima)
      const gap = p.gap ?? 1.5;
      const press = t.dowel + 0.05;
      if (p.bobMode === 'print') { // mola impressa (peça solta)
        const Lc = L;
        const tw = Math.max(1.0, r * 0.25);       // espessura radial do fio
        const pitch = Math.max(2.5, tw * 2.6);
        const wireH = pitch * 0.45;
        const alpha = (2 * Math.PI * wireH) / pitch;
        const pts = [];
        const seg = 24;
        for (let i = 0; i <= seg; i++) { const a = (alpha * i) / seg; pts.push([r * Math.cos(a), r * Math.sin(a)]); }
        for (let i = seg; i >= 0; i--) { const a = (alpha * i) / seg; pts.push([(r - tw) * Math.cos(a), (r - tw) * Math.sin(a)]); }
        const coilLen = Lc + 0.6;
        const coil = Manifold.extrude([pts], coilLen, Math.ceil((coilLen / pitch) * 24), (-360 * coilLen) / pitch).translate([0, 0, -0.3]);
        const P = Math.max(3, r);
        out.loose = Manifold.union([cyl(P, r, r, -P), coil, cyl(P, r, r, Lc)]);
        out.subA = cyl(P + t.depthExtra + 0.01, r + press, r + press, -(P + t.depthExtra));
        const wob = Math.max(1.5, Lc * 0.12);
        out.subB = Manifold.union([
          cyl(Lc - gap + 0.5, r + wob, r + wob, -0.5),
          cyl(P + t.depthExtra + 0.01, r + press, r + press, Lc - gap - 0.01),
        ]);
      } else if (p.bobMode === 'buy') { // mola comprada: d = Ø externo, L = comprimento total
        const P = Math.max(2, L * 0.3);
        const rh = r + 0.3;
        out.subA = Manifold.union([cyl(P + 0.01, rh, rh, -P), cyl(1.5, rh + 1, rh, -0.01)]);
        out.subB = Manifold.union([cyl(L - P - gap + 0.5, rh, rh, -0.5), cyl(2, rh + 1.5, rh, -0.01)]);
      } else { // pivô: pino com ponta cônica no corpo, assento cônico mais aberto na cabeça
        const coneH = r * 1.2;
        const wob = Math.max(1.5, L * 0.15);
        out.addA = Manifold.union([
          cyl(L - coneH + 1, r, r, -1),
          cyl(coneH, r, 0.45, L - coneH),
          Manifold.sphere(0.5, 16).translate([0, 0, L - 0.2]),
        ]);
        const R = r + wob;
        const seatH = R * 0.6;
        out.subB = Manifold.union([
          cyl(L - gap - seatH + 0.5, R, R, -0.5),
          cyl(seatH, R, 0.3, L - gap - seatH),
        ]);
      }
      break;
    }
    case 'ball': { // junta de bola de action figure: bola no pescoço (A), soquete com lábio flexível (B)
      const rn = r * 0.45;                       // pescoço
      const zc = L + r * 0.7;                    // centro da bola (L = pescoço exposto)
      const interf = Math.max(0.25, r * 0.08);   // quanto o lábio aperta a bola
      const fric = Math.max(0.03, t.dowel * 0.6);// folga no assento: pequena = segura a pose
      const ro = r - interf;                     // raio da abertura (lábio)
      const theta = Math.asin(Math.min(0.98, ro / (r + fric)));
      out.addA = Manifold.union([cyl(zc + 1, rn, rn, -1), Manifold.sphere(r, Q).translate([0, 0, zc])]);
      const depth = zc + 0.5;
      const coneR = depth * Math.tan(theta);     // cone de movimento com vértice no centro da bola
      const lipZ = zc - (r + fric) * Math.cos(theta);
      const slitH = zc - lipZ + 1;
      const slits = [0, 90].map((a) => Manifold.cube([0.7, 2 * (r + 1.2), slitH], true).rotate([0, 0, a]).translate([0, 0, lipZ - 1 + slitH / 2]));
      out.subB = Manifold.union([
        Manifold.sphere(r + fric, Q).translate([0, 0, zc]),
        Manifold.cylinder(depth, coneR, 0, Q).translate([0, 0, -0.5]),
        ...slits,
      ]);
      break;
    }
    case 'magnet': {
      const rh = r + t.magnet;
      const hd = L + 0.2; // L = espessura do ímã
      out.subA = cyl(hd + 0.01, rh, rh, -hd);
      out.subB = cyl(hd + 0.01, rh, rh, 0);
      break;
    }
  }
  return out;
}

/** Pontos para conectores automáticos numa seção de corte (plano n·x = off). */
export function autoConnectorPoints(man, n, off, r, margin) {
  const nv = new THREE.Vector3(...n).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(nv, new THREE.Vector3(0, 0, 1));
  const M = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const rot = man.transform(Array.from(M.elements));
  const cs = rot.slice(off);
  const inner = cs.offset(-(r + margin), 'Round');
  const pts = [];
  const Minv = M.clone().invert();
  for (const piece of inner.decompose()) {
    const area = piece.area();
    if (area < Math.PI * 0.25 * 0.25) continue;
    const polys = piece.toPolygons();
    // centroide ponderado
    let cx = 0, cy = 0, A = 0;
    for (const poly of polys) for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
      const cr = x0 * y1 - x1 * y0; A += cr; cx += (x0 + x1) * cr; cy += (y0 + y1) * cr;
    }
    let pt = A ? [cx / (3 * A), cy / (3 * A)] : polys[0][0];
    const wn = piece.windingNumber([pt]);
    if (!wn[0]) pt = polys[0][0];
    const w = new THREE.Vector3(pt[0], pt[1], off).applyMatrix4(Minv);
    pts.push([w.x, w.y, w.z]);
  }
  del(rot, cs, inner);
  return pts;
}

/**
 * Interlock (macho/fêmea do próprio contorno do corte): a seção do corte, recuada pela
 * parede `w`, vira uma chave de altura `h` na peça A; a peça B recebe o rebaixo com folga `c`.
 * `taperDeg` afina a chave para cima (entra fácil, centraliza e aperta só no fim).
 * A chave é feita em degraus finos: cada degrau usa o recuo do topo (chave sempre dentro do
 * cone ideal) e o rebaixo usa o recuo da base + c (folga nunca menor que c).
 */
export function interlockPieces(man, n, off, w, h, c, extra, taperDeg = 0) {
  const nv = new THREE.Vector3(...n).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(nv, new THREE.Vector3(0, 0, 1));
  const M = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const Minv = Array.from(M.clone().invert().elements);
  const rot = man.transform(Array.from(M.elements));
  const cs = rot.slice(off);
  del(rot);
  const tn = Math.tan((Math.max(0, Math.min(30, taperDeg)) * Math.PI) / 180);
  const steps = tn > 0 ? Math.max(2, Math.ceil(h / 0.25)) : 1;
  const keys = [], pockets = [];
  for (let i = 0; i < steps; i++) {
    const z0 = (h * i) / steps, z1 = (h * (i + 1)) / steps;
    const kcs = cs.offset(-(w + z1 * tn), 'Round');
    if (kcs.isEmpty() || kcs.area() < 0.5) { del(kcs); break; }
    const pcs = cs.offset(-(w + z0 * tn) + c, 'Round');
    const kb = i === 0 ? -0.05 : 0;
    keys.push(Manifold.extrude(kcs, z1 - z0 - kb + 0.001).translate([0, 0, off + z0 + kb]));
    const pb = i === 0 ? -0.5 : 0, pt = i === steps - 1 ? extra : 0.001;
    pockets.push(Manifold.extrude(pcs, z1 - z0 - pb + pt).translate([0, 0, off + z0 + pb]));
    del(kcs, pcs);
  }
  del(cs);
  if (!keys.length) return null;
  const k0 = Manifold.union(keys), p0 = Manifold.union(pockets);
  del(...keys, ...pockets);
  const key = k0.transform(Minv), pocket = p0.transform(Minv);
  del(k0, p0);
  return { key, pocket };
}

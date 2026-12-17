// Leitor GLB/GLTF: extrai triângulos em coordenadas de mundo e a cor de cada triângulo
// (cor do material, cor de vértice ou amostragem da textura).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const toSRGB = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function makeSampler(tex) {
  const img = tex && tex.image;
  if (!img || !img.width) return null;
  const maxSide = 2048;
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const flip = tex.flipY;
  return (u, v) => {
    u = u - Math.floor(u); v = v - Math.floor(v);
    if (flip) v = 1 - v;
    const x = Math.min(w - 1, Math.floor(u * w)), y = Math.min(h - 1, Math.floor(v * h));
    const i = (y * w + x) * 4;
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
  };
}

export async function loadGLB(buffer) {
  const loader = new GLTFLoader();
  const draco = new DRACOLoader().setDecoderPath('./vendor/three/addons/libs/draco/');
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(buffer, './');
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const objects = [];
  const samplers = new Map();
  const tmp = new THREE.Vector3();
  const col = new THREE.Color();

  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    const posA = g.attributes.position;
    if (!posA) return;
    const nV = posA.count;
    const pos = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) {
      tmp.fromBufferAttribute(posA, i).applyMatrix4(o.matrixWorld);
      pos[i * 3] = tmp.x; pos[i * 3 + 1] = tmp.y; pos[i * 3 + 2] = tmp.z;
    }
    let tri;
    if (g.index) tri = new Uint32Array(g.index.array);
    else { tri = new Uint32Array(nV); for (let i = 0; i < nV; i++) tri[i] = i; }
    if (o.matrixWorld.determinant() < 0) for (let i = 0; i < tri.length; i += 3) { const t = tri[i + 1]; tri[i + 1] = tri[i + 2]; tri[i + 2] = t; }
    const nT = tri.length / 3;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const matOfTri = new Uint16Array(nT);
    if (Array.isArray(o.material) && g.groups.length) {
      for (const gr of g.groups) for (let f = gr.start / 3; f < (gr.start + gr.count) / 3 && f < nT; f++) matOfTri[f] = gr.materialIndex;
    }
    const uvA = g.attributes.uv;
    const colA = g.attributes.color;
    const rgb = new Float32Array(nT * 3);
    let uv = null, samp = null;
    const sampOf = mats.map((m) => {
      if (!m || !m.map || !uvA) return null;
      if (!samplers.has(m.map)) samplers.set(m.map, makeSampler(m.map));
      return samplers.get(m.map);
    });
    if (sampOf.some(Boolean)) { uv = new Float32Array(nT * 6); samp = []; }
    for (let f = 0; f < nT; f++) {
      const m = mats[matOfTri[f]] || mats[0];
      let r = 1, gg = 1, b = 1;
      if (m && m.color) { m.color.getRGB(col, THREE.SRGBColorSpace); r = col.r; gg = col.g; b = col.b; }
      const a = tri[f * 3], bb = tri[f * 3 + 1], c = tri[f * 3 + 2];
      if (colA) {
        let cr = 0, cg = 0, cb = 0;
        for (const v of [a, bb, c]) { cr += colA.getX(v); cg += colA.getY(v); cb += colA.getZ(v); }
        r *= toSRGB(cr / 3); gg *= toSRGB(cg / 3); b *= toSRGB(cb / 3);
      }
      const sp = sampOf[matOfTri[f]] || sampOf[0];
      if (uv) {
        const k = f * 6;
        uv[k] = uvA.getX(a); uv[k + 1] = uvA.getY(a);
        uv[k + 2] = uvA.getX(bb); uv[k + 3] = uvA.getY(bb);
        uv[k + 4] = uvA.getX(c); uv[k + 5] = uvA.getY(c);
        samp[f] = sp ? { sp, mul: [r, gg, b] } : null;
      }
      if (sp) {
        const t = sp((uvA.getX(a) + uvA.getX(bb) + uvA.getX(c)) / 3, (uvA.getY(a) + uvA.getY(bb) + uvA.getY(c)) / 3);
        r *= t[0]; gg *= t[1]; b *= t[2];
      }
      rgb[f * 3] = r; rgb[f * 3 + 1] = gg; rgb[f * 3 + 2] = b;
    }
    // primitivas da mesma malha glTF (uma por material, como o Blender exporta) voltam a ser um objeto só
    const as = gltf.parser.associations.get(o);
    const multi = as && as.primitives !== undefined && o.parent && o.parent.children.length > 1;
    const key = multi ? o.parent.uuid + ':' + as.meshes : null;
    objects.push({ name: (multi ? o.parent.name : o.name) || 'malha' + objects.length, pos, tri, rgb, uv, samp, key });
  });
  // junta as primitivas da mesma malha, para a casca fechar de novo
  const merged = [], byKey = new Map();
  for (const ob of objects) {
    if (!ob.key) { merged.push(ob); continue; }
    if (!byKey.has(ob.key)) { byKey.set(ob.key, [ob]); merged.push(byKey.get(ob.key)); } else byKey.get(ob.key).push(ob);
  }
  const out = merged.map((m) => {
    if (!Array.isArray(m)) { delete m.key; return m; }
    if (m.length === 1) { delete m[0].key; return m[0]; }
    const nV = m.reduce((a, o) => a + o.pos.length, 0), nT = m.reduce((a, o) => a + o.tri.length, 0);
    const pos = new Float32Array(nV), tri = new Uint32Array(nT), rgb = new Float32Array(nT);
    const hasUV = m.some((o) => o.uv);
    const uv = hasUV ? new Float32Array((nT / 3) * 6) : null, samp = hasUV ? [] : null;
    let pv = 0, pt = 0;
    for (const o of m) {
      pos.set(o.pos, pv);
      const base = pv / 3;
      for (let i = 0; i < o.tri.length; i++) tri[pt + i] = o.tri[i] + base;
      rgb.set(o.rgb, pt);
      if (hasUV) { const f0 = pt / 3, n = o.tri.length / 3; if (o.uv) uv.set(o.uv, f0 * 6); for (let f = 0; f < n; f++) samp[f0 + f] = o.samp ? o.samp[f] : null; }
      pv += o.pos.length; pt += o.tri.length;
    }
    return { name: m[0].name, pos, tri, rgb, uv, samp };
  });
  draco.dispose();
  if (!out.length) throw new Error('Nenhuma malha no arquivo');
  return { objects: out, zUp: false };
}

// Exportação: 3MF multicor (um objeto por peça, com cor) e STL binário em ZIP.
import { zipSync, strToU8 } from '../vendor/fflate.js';
import { meshArrays } from './geom.js';

function layout(parts, spread) {
  // devolve deslocamento [dx,dy,dz] por peça
  if (!spread) return parts.map(() => [0, 0, 0]);
  const gap = 5;
  const boxes = parts.map((p) => p.man.boundingBox());
  const totalW = boxes.reduce((s, b) => s + (b.max[0] - b.min[0]) + gap, 0);
  const rowMax = Math.max(180, Math.sqrt(totalW * 60));
  let x = 0, y = 0, rowH = 0;
  return boxes.map((b) => {
    const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1];
    if (x > 0 && x + w > rowMax) { x = 0; y += rowH + gap; rowH = 0; }
    const off = [x - b.min[0], y - b.min[1], -b.min[2]];
    x += w + gap; rowH = Math.max(rowH, h);
    return off;
  });
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const fmt = (v) => (Math.round(v * 10000) / 10000).toString();

export function build3MF(parts, { spread = false } = {}) {
  const offs = layout(parts, spread);
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n');
  out.push('<metadata name="Application">Partes3D</metadata>\n<resources>\n<basematerials id="1">\n');
  parts.forEach((p) => out.push(`<base name="${esc(p.name)}" displaycolor="${p.color.toUpperCase()}FF"/>\n`));
  out.push('</basematerials>\n');
  parts.forEach((p, i) => {
    const { pos, tri } = meshArrays(p.man);
    const [dx, dy, dz] = offs[i];
    out.push(`<object id="${i + 2}" type="model" name="${esc(p.name)}" pid="1" pindex="${i}"><mesh><vertices>\n`);
    const v = [];
    for (let k = 0; k < pos.length; k += 3) v.push(`<vertex x="${fmt(pos[k] + dx)}" y="${fmt(pos[k + 1] + dy)}" z="${fmt(pos[k + 2] + dz)}"/>`);
    out.push(v.join('\n'));
    out.push('\n</vertices><triangles>\n');
    const t = [];
    for (let k = 0; k < tri.length; k += 3) t.push(`<triangle v1="${tri[k]}" v2="${tri[k + 1]}" v3="${tri[k + 2]}"/>`);
    out.push(t.join('\n'));
    out.push('\n</triangles></mesh></object>\n');
  });
  out.push('</resources>\n<build>\n');
  parts.forEach((p, i) => out.push(`<item objectid="${i + 2}"/>\n`));
  out.push('</build>\n</model>\n');
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(out.join('')),
  };
  return zipSync(files, { level: 6 });
}

function stl(man, off) {
  const { pos, tri } = meshArrays(man);
  const n = tri.length / 3;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let f = 0; f < n; f++) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (const i of [a, b, c]) {
      dv.setFloat32(o, pos[i] + off[0], true); dv.setFloat32(o + 4, pos[i + 1] + off[1], true); dv.setFloat32(o + 8, pos[i + 2] + off[2], true);
      o += 12;
    }
    o += 2;
  }
  return new Uint8Array(buf);
}

export function buildSTLZip(parts, { spread = false } = {}) {
  const offs = layout(parts, spread);
  const files = {};
  parts.forEach((p, i) => {
    const nm = `${String(i + 1).padStart(2, '0')}_${p.name.replace(/[^\w\-]+/g, '_')}_${p.color.replace('#', '')}.stl`;
    files[nm] = stl(p.man, offs[i]);
  });
  return zipSync(files, { level: 6 });
}

export function download(data, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

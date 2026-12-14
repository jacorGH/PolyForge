// Spires: Dead Overcast — OBJ + MTL writer for the Asset Lab.
// Plain arrays in, two text files out, so it can be tested on its own.
// Each part (one material run of one mesh) becomes its own "o" object with its
// own vertices, so apps like Blockbench bring every coloured part in as a
// separate piece.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

const f = (n) => {
  if (!isFinite(n)) return '0';
  const s = n.toFixed(5);
  return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};

export const safeName = (s, fallback = 'material') => (String(s || '').replace(/[^A-Za-z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '') || fallback);

// parts: [{ name, mat, P: Float32Array (3/vertex), N?: Float32Array, UV?: Float32Array (2/vertex), tris: vertex indices }]
// mats: [{ name, kd: [r,g,b] 0..1, ke?: [r,g,b], d?: 0..1, map?: 'file.png' }]
// flipV: write v as 1 - v (glTF textures start at the top, OBJ at the bottom)
export function buildOBJ({ mtlFile, parts, mats, flipV = false, header = '' }) {
  const out = [];
  if (header) out.push(...header.split('\n').map((l) => `# ${l}`));
  out.push(`mtllib ${mtlFile}`);
  let vBase = 1, tBase = 1, nBase = 1;
  for (const p of parts) {
    const map = new Map();
    const used = [];
    for (let i = 0; i < p.tris.length; i++) {
      const v = p.tris[i];
      if (!map.has(v)) { map.set(v, used.length); used.push(v); }
    }
    if (!used.length) continue;
    out.push(`o ${safeName(p.name, 'part')}`);
    for (const v of used) out.push(`v ${f(p.P[v * 3])} ${f(p.P[v * 3 + 1])} ${f(p.P[v * 3 + 2])}`);
    const hasT = !!p.UV, hasN = !!p.N;
    if (hasT) for (const v of used) out.push(`vt ${f(p.UV[v * 2])} ${f(flipV ? 1 - p.UV[v * 2 + 1] : p.UV[v * 2 + 1])}`);
    if (hasN) for (const v of used) out.push(`vn ${f(p.N[v * 3])} ${f(p.N[v * 3 + 1])} ${f(p.N[v * 3 + 2])}`);
    out.push(`usemtl ${safeName(p.mat)}`);
    out.push('s 1');
    const ref = (v) => {
      const k = map.get(v);
      const a = vBase + k;
      if (hasT && hasN) return `${a}/${tBase + k}/${nBase + k}`;
      if (hasT) return `${a}/${tBase + k}`;
      if (hasN) return `${a}//${nBase + k}`;
      return `${a}`;
    };
    for (let i = 0; i + 2 < p.tris.length; i += 3) out.push(`f ${ref(p.tris[i])} ${ref(p.tris[i + 1])} ${ref(p.tris[i + 2])}`);
    vBase += used.length;
    if (hasT) tBase += used.length;
    if (hasN) nBase += used.length;
  }

  const mtl = [];
  if (header) mtl.push(...header.split('\n').map((l) => `# ${l}`));
  for (const m of mats) {
    const kd = m.kd || [0.8, 0.8, 0.8];
    mtl.push('', `newmtl ${safeName(m.name)}`);
    mtl.push(`Ka 0 0 0`);
    mtl.push(`Kd ${f(kd[0])} ${f(kd[1])} ${f(kd[2])}`);
    mtl.push(`Ks 0 0 0`);
    if (m.ke) mtl.push(`Ke ${f(m.ke[0])} ${f(m.ke[1])} ${f(m.ke[2])}`);
    mtl.push(`d ${f(m.d ?? 1)}`);
    mtl.push(`illum 1`);
    if (m.map) mtl.push(`map_Kd ${m.map}`);
  }
  return { obj: `${out.join('\n')}\n`, mtl: `${mtl.join('\n').trim()}\n` };
}

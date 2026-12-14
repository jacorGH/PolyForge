// PolyForge — retopology ("voxel remesh", like Blender's).
// Rebuilds a model's surface as one clean, even, watertight mesh:
//   1. the model becomes solid voxels (small holes and gaps are closed),
//   2. a quad surface is built over the voxels (surface nets),
//   3. that surface is relaxed and snapped back onto the original shape.
// Overlapping parts are joined, hidden insides disappear, and every triangle is
// about the same size, which reduces, paints and bends much better than
// AI-generated meshes do. Colours come back with bakeColours().
// Plain arrays only (no three.js) so it can be tested on its own.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import { voxelize } from './autorig.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

// Fast "closest point on the original surface" lookups.
export function triangleGrid(P, index, size) {
  let lo = [Infinity, Infinity, Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k], P[i + k]);
  lo = lo.map((x) => x - size);
  const cells = new Map();
  const T = index.length / 3;
  for (let t = 0; t < T; t++) {
    let a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 3; c++) { const v = index[t * 3 + c] * 3; for (let k = 0; k < 3; k++) { a[k] = Math.min(a[k], P[v + k]); b[k] = Math.max(b[k], P[v + k]); } }
    const i0 = Math.floor((a[0] - lo[0]) / size), i1 = Math.floor((b[0] - lo[0]) / size);
    const j0 = Math.floor((a[1] - lo[1]) / size), j1 = Math.floor((b[1] - lo[1]) / size);
    const k0 = Math.floor((a[2] - lo[2]) / size), k1 = Math.floor((b[2] - lo[2]) / size);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
      const key = (i * 1024 + j) * 1024 + k;
      const list = cells.get(key);
      if (list) list.push(t); else cells.set(key, [t]);
    }
  }
  return { P, index, size, lo, cells, stamp: new Uint32Array(T), mark: 1 };
}

// Closest point on triangle (Ericson, "Real-Time Collision Detection").
function closestOnTri(px, py, pz, P, a, b, c, out) {
  const ax = P[a], ay = P[a + 1], az = P[a + 2];
  const abx = P[b] - ax, aby = P[b + 1] - ay, abz = P[b + 2] - az;
  const acx = P[c] - ax, acy = P[c + 1] - ay, acz = P[c + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let u, v, w;
  if (d1 <= 0 && d2 <= 0) { u = 1; v = 0; w = 0; }
  else {
    const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2];
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { u = 0; v = 1; w = 0; }
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); u = 1 - t; v = t; w = 0; }
      else {
        const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2];
        const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) { u = 0; v = 0; w = 1; }
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); u = 1 - t; v = 0; w = t; }
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const t = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 0; v = 1 - t; w = t; }
            else { const den = 1 / (va + vb + vc); v = vb * den; w = vc * den; u = 1 - v - w; }
          }
        }
      }
    }
  }
  out[0] = u * ax + v * P[b] + w * P[c];
  out[1] = u * ay + v * P[b + 1] + w * P[c + 1];
  out[2] = u * az + v * P[b + 2] + w * P[c + 2];
  out[3] = u; out[4] = v; out[5] = w;
}

// Closest point on the original surface within `reach` cells of the grid.
// Returns { x, y, z, d2, tri, u, v, w } or null.
const _o = new Float64Array(6);
export function closestPoint(G, x, y, z, reach = 1) {
  const { P, index, size, lo, cells, stamp } = G;
  const ci = Math.floor((x - lo[0]) / size), cj = Math.floor((y - lo[1]) / size), ck = Math.floor((z - lo[2]) / size);
  G.mark++;
  if (G.mark > 4e9) { stamp.fill(0); G.mark = 1; }
  let best = null, bd = Infinity;
  for (let r = 0; r <= reach; r++) {
    for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) for (let k = ck - r; k <= ck + r; k++) {
      if (Math.max(Math.abs(i - ci), Math.abs(j - cj), Math.abs(k - ck)) !== r) continue;
      const list = cells.get((i * 1024 + j) * 1024 + k);
      if (!list) continue;
      for (const t of list) {
        if (stamp[t] === G.mark) continue;
        stamp[t] = G.mark;
        closestOnTri(x, y, z, P, index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3, _o);
        const d2 = (_o[0] - x) ** 2 + (_o[1] - y) ** 2 + (_o[2] - z) ** 2;
        if (d2 < bd) { bd = d2; best = { x: _o[0], y: _o[1], z: _o[2], d2, tri: t, u: _o[3], v: _o[4], w: _o[5] }; }
      }
    }
    // Nothing outside the rings searched so far can be closer than the gap from
    // the point to the edge of that block of cells.
    if (best) {
      const fx = (x - lo[0]) / size - ci, fy = (y - lo[1]) / size - cj, fz = (z - lo[2]) / size - ck;
      const gap = (r + Math.min(fx, 1 - fx, fy, 1 - fy, fz, 1 - fz)) * size;
      if (bd <= gap * gap) break;
    }
  }
  return best;
}

// Close gaps narrower than about 2*r cells (morphological closing).
function closeSolid(vox, r) {
  const { nx, ny, nz, sy, sz, N, solid } = vox;
  if (r <= 0) return solid;
  // grow
  const grown = new Uint8Array(N);
  const reach = [];
  for (let dk = -r; dk <= r; dk++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (di * di + dj * dj + dk * dk <= r * r) reach.push([di, dj, dk]);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!solid[i + j * sy + k * sz]) continue;
    for (const [di, dj, dk] of reach) {
      const a = i + di, b = j + dj, c = k + dk;
      if (a >= 0 && b >= 0 && c >= 0 && a < nx && b < ny && c < nz) grown[a + b * sy + c * sz] = 1;
    }
  }
  // fill what the outside can't reach
  const out = new Uint8Array(N), q = new Int32Array(N);
  let h = 0, t = 0;
  const push = (id) => { if (!grown[id] && !out[id]) { out[id] = 1; q[t++] = id; } };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) push(i + j * sy + k * sz);
  while (h < t) {
    const id = q[h++], i = id % nx, j = ((id / nx) | 0) % ny, k = (id / sz) | 0;
    if (i > 0) push(id - 1); if (i < nx - 1) push(id + 1);
    if (j > 0) push(id - sy); if (j < ny - 1) push(id + sy);
    if (k > 0) push(id - sz); if (k < nz - 1) push(id + sz);
  }
  // shrink back by r (keep voxels further than r from the outside)
  const res = new Uint8Array(N);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const id = i + j * sy + k * sz;
    if (out[id]) continue;
    let keep = true;
    for (const [di, dj, dk] of reach) {
      const a = i + di, b = j + dj, c = k + dk;
      if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz || out[a + b * sy + c * sz]) { keep = false; break; }
    }
    if (keep) res[id] = 1;
  }
  // never lose the original solid (thin parts stay)
  for (let i = 0; i < N; i++) if (solid[i]) res[i] = 1;
  return res;
}

// P, index: the original mesh. cell: voxel size (smaller = more detail).
// Returns { P: Float32Array, index: Uint32Array } — a clean triangle mesh.
export async function remesh(P, index, { cell, close = 1, smooth = 4, onProgress = null } = {}) {
  const say = async (m) => { if (onProgress) onProgress(m); await tick(); };
  await say('Voxels…');
  const vox = voxelize(P, index, cell);
  const solid = closeSolid(vox, close);
  const { nx, ny, nz, sy, sz, o } = vox;
  const S = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : solid[i + j * sy + k * sz]);

  // --- surface nets: a vertex in every cube where inside meets outside
  await say('Building the surface…');
  const vid = new Map();
  const VX = [];
  const cubeKey = (i, j, k) => (i * 2048 + j) * 2048 + k;
  const vertexOf = (i, j, k) => {
    const key = cubeKey(i, j, k);
    let v = vid.get(key);
    if (v === undefined) {
      v = VX.length / 3;
      vid.set(key, v);
      // centre of the cube between voxel centres i..i+1 (etc.)
      VX.push(o[0] + (i + 1) * cell, o[1] + (j + 1) * cell, o[2] + (k + 1) * cell);
    }
    return v;
  };
  const quads = [];
  const quad = (a, b, c, d, flip) => { if (flip) quads.push(a, d, c, b); else quads.push(a, b, c, d); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = S(i, j, k);
    // edge along x: (i,j,k)-(i+1,j,k); its 4 cubes are (i, j-1..j, k-1..k)
    const sx = S(i + 1, j, k);
    if (s !== sx) quad(vertexOf(i, j - 1, k - 1), vertexOf(i, j, k - 1), vertexOf(i, j, k), vertexOf(i, j - 1, k), !s);
    const syy = S(i, j + 1, k);
    if (s !== syy) quad(vertexOf(i - 1, j, k - 1), vertexOf(i - 1, j, k), vertexOf(i, j, k), vertexOf(i, j, k - 1), !s);
    const szz = S(i, j, k + 1);
    if (s !== szz) quad(vertexOf(i - 1, j - 1, k), vertexOf(i, j - 1, k), vertexOf(i, j, k), vertexOf(i - 1, j, k), !s);
  }
  const V = VX.length / 3;
  const X = Float64Array.from(VX);
  // neighbours along quad edges
  const nb = Array.from({ length: V }, () => new Set());
  for (let q = 0; q < quads.length; q += 4) for (let e = 0; e < 4; e++) { const a = quads[q + e], b = quads[q + ((e + 1) % 4)]; nb[a].add(b); nb[b].add(a); }
  const nbs = nb.map((s) => [...s]);

  // --- relax and snap onto the original
  const G = triangleGrid(P, index, cell * 2);
  const Y = new Float64Array(V * 3);
  for (let it = 0; it <= smooth; it++) {
    await say(`Fitting the surface… ${Math.round((it / (smooth + 1)) * 100)}%`);
    if (it > 0) {
      for (let v = 0; v < V; v++) {
        const n = nbs[v];
        if (!n.length) { Y[v * 3] = X[v * 3]; Y[v * 3 + 1] = X[v * 3 + 1]; Y[v * 3 + 2] = X[v * 3 + 2]; continue; }
        let x = 0, y = 0, z = 0;
        for (const u of n) { x += X[u * 3]; y += X[u * 3 + 1]; z += X[u * 3 + 2]; }
        Y[v * 3] = X[v * 3] * 0.5 + (x / n.length) * 0.5;
        Y[v * 3 + 1] = X[v * 3 + 1] * 0.5 + (y / n.length) * 0.5;
        Y[v * 3 + 2] = X[v * 3 + 2] * 0.5 + (z / n.length) * 0.5;
      }
      X.set(Y);
    }
    for (let v = 0; v < V; v++) {
      const c = closestPoint(G, X[v * 3], X[v * 3 + 1], X[v * 3 + 2], 1);
      if (!c) continue;
      if (c.d2 > cell * cell * 4) continue;    // too far: leave it (it bridges a gap)
      X[v * 3] = c.x; X[v * 3 + 1] = c.y; X[v * 3 + 2] = c.z;
    }
  }

  // --- quads to triangles (split along the shorter diagonal)
  const tris = [];
  const d2 = (a, b) => (X[a * 3] - X[b * 3]) ** 2 + (X[a * 3 + 1] - X[b * 3 + 1]) ** 2 + (X[a * 3 + 2] - X[b * 3 + 2]) ** 2;
  for (let q = 0; q < quads.length; q += 4) {
    const a = quads[q], b = quads[q + 1], c = quads[q + 2], d = quads[q + 3];
    if (d2(a, c) <= d2(b, d)) tris.push(a, b, c, a, c, d); else tris.push(a, b, d, b, c, d);
  }
  // drop slivers that snapping folded flat (two corners on one spot)
  const out = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    if (d2(a, b) < 1e-14 || d2(b, c) < 1e-14 || d2(a, c) < 1e-14) continue;
    out.push(a, b, c);
  }
  return { P: Float32Array.from(X), index: Uint32Array.from(out), quads: quads.length / 4 };
}

// Surface area (to pick a voxel size for a wanted triangle count).
export function surfaceArea(P, index) {
  let A = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    A += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return A;
}

// ------------------------------------------------------------------ colours
// Give a (remeshed, reduced) mesh its own texture with the original's colours.
// Each triangle gets half a square in a grid atlas; every texel looks up the
// closest spot on the original and asks sample(tri, u, v, w) for its colour.
// Returns { uv: Float32Array (2 per corner, the mesh becomes 3 corners per
// triangle), positions, index, pixels: Uint8ClampedArray (RGBA) }.
export async function bakeColours(P, index, G, sample, { size = 1024, onProgress = null } = {}) {
  const T = index.length / 3;
  const per = Math.ceil(Math.sqrt(T / 2));
  const cellPx = size / per;
  const pad = Math.min(1.5, cellPx * 0.12);
  const pixels = new Uint8ClampedArray(size * size * 4);
  const pos = new Float32Array(T * 9), uv = new Float32Array(T * 6);
  const col = [0, 0, 0];
  for (let t = 0; t < T; t++) {
    const cell = t >> 1, upper = t & 1;
    const cx = (cell % per) * cellPx, cy = Math.floor(cell / per) * cellPx;
    // the three corners in pixels: lower triangle (0,0)(1,0)(0,1), upper (1,1)(0,1)(1,0)
    const cornersPx = upper
      ? [[cx + cellPx - pad, cy + cellPx - pad], [cx + pad * 2, cy + cellPx - pad], [cx + cellPx - pad, cy + pad * 2]]
      : [[cx + pad, cy + pad], [cx + cellPx - pad * 2, cy + pad], [cx + pad, cy + cellPx - pad * 2]];
    const A = index[t * 3], B = index[t * 3 + 1], C = index[t * 3 + 2];
    for (let c = 0; c < 3; c++) {
      const v = [A, B, C][c];
      pos[t * 9 + c * 3] = P[v * 3]; pos[t * 9 + c * 3 + 1] = P[v * 3 + 1]; pos[t * 9 + c * 3 + 2] = P[v * 3 + 2];
      uv[t * 6 + c * 2] = cornersPx[c][0] / size; uv[t * 6 + c * 2 + 1] = cornersPx[c][1] / size;
    }
    // fill every texel of this half-cell (a bit beyond the triangle, against bleeding)
    const [p0, p1, p2] = cornersPx;
    const x0 = Math.floor(cx), x1 = Math.min(size - 1, Math.ceil(cx + cellPx) - 1);
    const y0 = Math.floor(cy), y1 = Math.min(size - 1, Math.ceil(cy + cellPx) - 1);
    const det = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
    for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
      const fx = px + 0.5 - cx, fy = py + 0.5 - cy;
      const isUpper = fx + fy > cellPx;
      if (isUpper !== !!upper) continue;
      const X = px + 0.5, Y = py + 0.5;
      let a = ((p1[1] - p2[1]) * (X - p2[0]) + (p2[0] - p1[0]) * (Y - p2[1])) / det;
      let b = ((p2[1] - p0[1]) * (X - p2[0]) + (p0[0] - p2[0]) * (Y - p2[1])) / det;
      let c = 1 - a - b;
      // clamp onto the triangle
      a = Math.max(0, a); b = Math.max(0, b); c = Math.max(0, c);
      const s = a + b + c || 1; a /= s; b /= s; c /= s;
      const x = a * P[A * 3] + b * P[B * 3] + c * P[C * 3];
      const y = a * P[A * 3 + 1] + b * P[B * 3 + 1] + c * P[C * 3 + 1];
      const z = a * P[A * 3 + 2] + b * P[B * 3 + 2] + c * P[C * 3 + 2];
      const hit = closestPoint(G, x, y, z, 2);
      if (!hit) continue;
      sample(hit.tri, hit.u, hit.v, hit.w, col);
      const o = (py * size + px) * 4;
      pixels[o] = col[0]; pixels[o + 1] = col[1]; pixels[o + 2] = col[2]; pixels[o + 3] = 255;
    }
    if (onProgress && (t & 1023) === 0) { onProgress(t / T); await tick(); }
  }
  const idx = Uint32Array.from({ length: T * 3 }, (_, i) => i);
  return { positions: pos, uv, index: idx, pixels, size };
}

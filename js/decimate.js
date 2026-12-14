// Spires: Dead Overcast — fast triangle reducer for PolyForge.
// Quadric-error edge collapse (the method behind meshoptimizer and most game
// tools), written for big AI-generated meshes: 170k triangles down to a few
// thousand in seconds, in the browser.
//
// It only ever moves a vertex onto one of its neighbours ("half-edge collapse"),
// so every vertex that survives keeps its own UVs, normals, colours and skin
// weights: textures stay put and rigged models stay rigged. Texture seams and
// open borders only collapse along themselves, so UV islands don't tear.
//
// Works on plain arrays (no three.js) so it can be tested on its own.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

const MANIFOLD = 0, BORDER = 1, SEAM = 2, LOCKED = 3;

// P: vertex positions (3 per vertex). index: 3 per triangle.
// Returns { index: Uint32Array, tris: Uint32Array, error, passes } — the index
// refers to the original vertices (drop unused ones with compactVertices), and
// tris[i] is the original triangle that output triangle i came from (to keep
// material groups).
// wedgeKey: optional number per vertex (a hash of its UV, skin, colour…).
// Corners at the same spot with the same key are merged first, so a model whose
// triangles each carry their own copies of their corners (flat-shaded or
// unmerged exports) still reduces. Leave it out to keep every vertex as given.
export async function simplifyMesh(P, index, targetTris, { onProgress = null, flipDot = 0.25, borderWeight = 12, maxPasses = 80, wedgeKey = null } = {}) {
  const V = (P.length / 3) | 0;
  let I = Uint32Array.from(index);
  let T = (I.length / 3) | 0;
  let src = Uint32Array.from({ length: T }, (_, i) => i);
  targetTris = Math.max(4, Math.floor(targetTris));
  if (T <= targetTris) return { index: I, tris: src, error: 0, passes: 0 };

  // Work in a unit box so the error numbers mean the same for every model.
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) { const x = P[i * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const X = new Float64Array(V * 3);
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) X[i * 3 + k] = (P[i * 3 + k] - lo[k]) / ext;

  const canon = weldPositions(P, V);
  if (wedgeKey) {
    // Same spot + same key = one corner.
    const first = new Map();
    const to = new Uint32Array(V);
    for (let v = 0; v < V; v++) {
      const k = canon[v] * 4294967296 + (wedgeKey[v] >>> 0);
      const f = first.get(k);
      if (f === undefined) { first.set(k, v); to[v] = v; } else to[v] = f;
    }
    for (let i = 0; i < I.length; i++) I[i] = to[I[i]];
    // drop triangles that closed up
    let w = 0;
    for (let t = 0; t < T; t++) {
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      if (canon[a] === canon[b] || canon[b] === canon[c] || canon[a] === canon[c]) continue;
      I[w * 3] = a; I[w * 3 + 1] = b; I[w * 3 + 2] = c; src[w] = src[t]; w++;
    }
    I = I.slice(0, w * 3); src = src.slice(0, w); T = w;
  }

  const Q = new Float64Array(V * 10);
  const kind = new Uint8Array(V);
  const touched = new Uint8Array(V);
  const remap = new Uint32Array(V);
  let firstPass = true, error = 0, passes = 0;

  while (T > targetTris && passes < maxPasses) {
    passes++;
    // --- triangles around each (welded) vertex
    const cnt = new Uint32Array(V + 1);
    for (let i = 0; i < T * 3; i++) cnt[canon[I[i]] + 1]++;
    for (let i = 0; i < V; i++) cnt[i + 1] += cnt[i];
    const adj = new Uint32Array(T * 3);
    const fill = cnt.slice(0, V);
    for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) adj[fill[canon[I[t * 3 + k]]]++] = t;

    // Is there a half-edge a->b (welded)? With va/vb, it must use exactly those vertices.
    const hasEdge = (a, b, va = -1, vb = -1) => {
      for (let j = cnt[a]; j < cnt[a + 1]; j++) {
        const t = adj[j];
        for (let k = 0; k < 3; k++) {
          const x = I[t * 3 + k];
          if (canon[x] !== a) continue;
          const y = I[t * 3 + ((k + 1) % 3)];
          if (canon[y] !== b) continue;
          if (va < 0 || (x === va && y === vb)) return true;
        }
      }
      return false;
    };

    // --- what kind of vertex is each one
    const used = [];
    for (let c = 0; c < V; c++) {
      if (cnt[c + 1] === cnt[c]) continue;
      used.push(c);
      let open = 0, seamHalf = 0, w0 = -1, w1 = -1, wedges = 0;
      for (let j = cnt[c]; j < cnt[c + 1]; j++) {
        const t = adj[j];
        for (let k = 0; k < 3; k++) {
          const vk = I[t * 3 + k];
          if (canon[vk] !== c) continue;
          if (vk !== w0 && vk !== w1) { wedges++; if (w0 < 0) w0 = vk; else if (w1 < 0) w1 = vk; }
          const vn = I[t * 3 + ((k + 1) % 3)], vp = I[t * 3 + ((k + 2) % 3)];
          const cn = canon[vn], cp = canon[vp];
          if (!hasEdge(cn, c)) open++; else if (!hasEdge(cn, c, vn, vk)) seamHalf++;
          if (!hasEdge(c, cp)) open++; else if (!hasEdge(c, cp, vk, vp)) seamHalf++;
        }
      }
      kind[c] = wedges === 1 && open === 0 ? MANIFOLD
        : wedges === 1 && open === 2 ? BORDER
          : wedges === 2 && open === 0 && seamHalf === 4 ? SEAM : LOCKED;
    }

    // --- error quadrics (once, then they add up as vertices merge)
    if (firstPass) {
      firstPass = false;
      for (let t = 0; t < T; t++) {
        const a = canon[I[t * 3]], b = canon[I[t * 3 + 1]], c = canon[I[t * 3 + 2]];
        const n = triNormal(X, a, b, c);
        const area = Math.hypot(n[0], n[1], n[2]);
        if (area < 1e-20) continue;
        const nx = n[0] / area, ny = n[1] / area, nz = n[2] / area;
        const d = -(nx * X[a * 3] + ny * X[a * 3 + 1] + nz * X[a * 3 + 2]);
        const w = area * 0.5;
        addPlane(Q, a, nx, ny, nz, d, w); addPlane(Q, b, nx, ny, nz, d, w); addPlane(Q, c, nx, ny, nz, d, w);
        // Borders and seams: a wall along the edge keeps their outline in place.
        for (let k = 0; k < 3; k++) {
          const va = I[t * 3 + k], vb = I[t * 3 + ((k + 1) % 3)];
          const ca = canon[va], cb = canon[vb];
          const isOpen = !hasEdge(cb, ca);
          const isSeam = !isOpen && !hasEdge(cb, ca, vb, va);
          if (!isOpen && !isSeam) continue;
          const ex = X[cb * 3] - X[ca * 3], ey = X[cb * 3 + 1] - X[ca * 3 + 1], ez = X[cb * 3 + 2] - X[ca * 3 + 2];
          let px = ey * nz - ez * ny, py = ez * nx - ex * nz, pz = ex * ny - ey * nx;
          const pl = Math.hypot(px, py, pz);
          if (pl < 1e-20) continue;
          px /= pl; py /= pl; pz /= pl;
          const pd = -(px * X[ca * 3] + py * X[ca * 3 + 1] + pz * X[ca * 3 + 2]);
          const ew = (ex * ex + ey * ey + ez * ez) * borderWeight;
          addPlane(Q, ca, px, py, pz, pd, ew); addPlane(Q, cb, px, py, pz, pd, ew);
        }
      }
    }

    // --- every allowed collapse u -> v and what it costs
    const cu = [], cv = [], cost = [];
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 3; k++) {
        const va = I[t * 3 + k], vb = I[t * 3 + ((k + 1) % 3)];
        const a = canon[va], b = canon[vb];
        if (a === b) continue;
        const open = !hasEdge(b, a);
        const seam = !open && !hasEdge(b, a, vb, va);
        // a -> b, and for open edges also b -> a (there's no twin half-edge to offer it)
        for (const [u, v] of open ? [[a, b], [b, a]] : [[a, b]]) {
          const ku = kind[u];
          if (ku === LOCKED) continue;
          if (ku === BORDER && !open) continue;
          if (ku === SEAM && !seam) continue;
          cu.push(u); cv.push(v); cost.push(evalQ(Q, u, X[v * 3], X[v * 3 + 1], X[v * 3 + 2]));
        }
      }
    }
    if (!cu.length) break;
    const order = Uint32Array.from(cu.keys());
    const costF = Float64Array.from(cost);
    order.sort((x, y) => costF[x] - costF[y]);

    // --- collapse the cheapest ones that don't touch each other
    touched.fill(0);
    for (let i = 0; i < V; i++) remap[i] = i;
    const need = T - targetTris;
    let removed = 0, done = 0;
    const map = new Map();
    for (let oi = 0; oi < order.length && removed < need; oi++) {
      const e = order[oi];
      const u = cu[e], v = cv[e];
      if (touched[u] || touched[v]) continue;
      // Which corner of v takes over each corner of u.
      map.clear();
      let ok = true, gone = 0;
      for (let j = cnt[u]; j < cnt[u + 1] && ok; j++) {
        const t = adj[j];
        let wu = -1, wv = -1;
        for (let k = 0; k < 3; k++) { const x = I[t * 3 + k]; if (canon[x] === u) wu = x; else if (canon[x] === v) wv = x; }
        if (wv < 0) continue;
        gone++;
        const m = map.get(wu);
        if (m === undefined) map.set(wu, wv); else if (m !== wv) ok = false;
      }
      if (!ok || !gone) continue;
      for (let j = cnt[u]; j < cnt[u + 1] && ok; j++) {
        const t = adj[j];
        for (let k = 0; k < 3; k++) { const x = I[t * 3 + k]; if (canon[x] === u && !map.has(x)) ok = false; }
      }
      if (!ok) continue;
      if (flips(X, I, canon, adj, cnt, u, v, flipDot)) continue;
      // Do it.
      for (const [wu, wv] of map) remap[wu] = wv;
      for (let k = 0; k < 10; k++) Q[v * 10 + k] += Q[u * 10 + k];
      touched[u] = 1; touched[v] = 1;
      for (let j = cnt[u]; j < cnt[u + 1]; j++) { const t = adj[j]; for (let k = 0; k < 3; k++) touched[canon[I[t * 3 + k]]] = 1; }
      removed += gone;
      done++;
      if (costF[e] > error) error = costF[e];
    }
    if (!done) break;

    // --- rewrite the triangles, dropping the ones that closed up
    let w = 0;
    for (let t = 0; t < T; t++) {
      const a = remap[I[t * 3]], b = remap[I[t * 3 + 1]], c = remap[I[t * 3 + 2]];
      const ca = canon[a], cb = canon[b], cc = canon[c];
      if (ca === cb || cb === cc || ca === cc) continue;
      I[w * 3] = a; I[w * 3 + 1] = b; I[w * 3 + 2] = c; src[w] = src[t]; w++;
    }
    I = I.slice(0, w * 3);
    src = src.slice(0, w);
    T = w;
    if (onProgress) { onProgress(T); await new Promise((r) => setTimeout(r, 0)); }
  }
  return { index: I, tris: src, error: Math.sqrt(Math.max(0, error)) * ext, passes };
}

// Same position = same welded vertex (exact match: exporters copy the values).
export function weldPositions(P, V) {
  const canon = new Uint32Array(V);
  const bits = new Uint32Array(Float32Array.from(P.subarray ? P.subarray(0, V * 3) : P).buffer);
  let size = 1;
  while (size < V * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  for (let i = 0; i < V; i++) {
    const x = bits[i * 3], y = bits[i * 3 + 1], z = bits[i * 3 + 2];
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
    for (;;) {
      const j = table[h];
      if (j < 0) { table[h] = i; canon[i] = i; break; }
      if (bits[j * 3] === x && bits[j * 3 + 1] === y && bits[j * 3 + 2] === z) { canon[i] = j; break; }
      h = (h + 1) & (size - 1);
    }
  }
  return canon;
}

// Keep only the vertices the index uses. Returns { index, keep } where keep[i]
// is the old vertex number of new vertex i (use it to copy every attribute).
export function compactVertices(index, vertexCount) {
  const map = new Int32Array(vertexCount).fill(-1);
  const keep = [];
  const out = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const v = index[i];
    if (map[v] < 0) { map[v] = keep.length; keep.push(v); }
    out[i] = map[v];
  }
  return { index: out, keep: Uint32Array.from(keep) };
}

function triNormal(X, a, b, c) {
  const ux = X[b * 3] - X[a * 3], uy = X[b * 3 + 1] - X[a * 3 + 1], uz = X[b * 3 + 2] - X[a * 3 + 2];
  const vx = X[c * 3] - X[a * 3], vy = X[c * 3 + 1] - X[a * 3 + 1], vz = X[c * 3 + 2] - X[a * 3 + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
function addPlane(Q, i, a, b, c, d, w) {
  const o = i * 10;
  Q[o] += w * a * a; Q[o + 1] += w * a * b; Q[o + 2] += w * a * c;
  Q[o + 3] += w * b * b; Q[o + 4] += w * b * c; Q[o + 5] += w * c * c;
  Q[o + 6] += w * a * d; Q[o + 7] += w * b * d; Q[o + 8] += w * c * d; Q[o + 9] += w * d * d;
}
function evalQ(Q, i, x, y, z) {
  const o = i * 10;
  const r = Q[o] * x * x + 2 * Q[o + 1] * x * y + 2 * Q[o + 2] * x * z + Q[o + 3] * y * y + 2 * Q[o + 4] * y * z + Q[o + 5] * z * z
    + 2 * (Q[o + 6] * x + Q[o + 7] * y + Q[o + 8] * z) + Q[o + 9];
  return r > 0 ? r : 0;
}
// Would moving u onto v turn any of u's other triangles over?
function flips(X, I, canon, adj, cnt, u, v, flipDot) {
  for (let j = cnt[u]; j < cnt[u + 1]; j++) {
    const t = adj[j];
    const c0 = canon[I[t * 3]], c1 = canon[I[t * 3 + 1]], c2 = canon[I[t * 3 + 2]];
    if (c0 === v || c1 === v || c2 === v) continue;
    const before = triNormal(X, c0, c1, c2);
    const p = [c0, c1, c2].map((c) => (c === u ? v : c));
    const after = triNormal(X, p[0], p[1], p[2]);
    const lb = Math.hypot(before[0], before[1], before[2]), la = Math.hypot(after[0], after[1], after[2]);
    if (la < 1e-14) return true;
    if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] <= flipDot * lb * la) return true;
  }
  return false;
}

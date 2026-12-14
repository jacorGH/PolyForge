// Spires: Dead Overcast — part painting core for the Asset Lab.
// Works on plain arrays (no three.js) so it can be tested on its own.
// Each triangle carries a paint slot (0 = keep its original material). "Baking"
// reorders the triangles so each material is one run, which becomes one
// geometry group, one glTF primitive and one OBJ "usemtl" block.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

// P: Float32Array of local vertex positions (x,y,z per vertex)
// index: vertex indices (3 per triangle) or null for a non-indexed mesh
// groups: [{ start, count, materialIndex }] in index positions (may be empty)
export function makePaintState(P, index, groups = [], matCount = 1) {
  const V = (P.length / 3) | 0;
  const tri = index ? Uint32Array.from(index) : Uint32Array.from({ length: V }, (_, i) => i);
  const T = (tri.length / 3) | 0;
  const orig = new Uint16Array(T);
  if (groups && groups.length) {
    for (const g of groups) {
      const a = Math.max(0, Math.floor(g.start / 3)), b = Math.min(T, Math.floor((g.start + g.count) / 3));
      const k = Math.min(Math.max(0, g.materialIndex | 0), Math.max(0, matCount - 1));
      for (let t = a; t < b; t++) orig[t] = k;
    }
  }
  const order = Uint32Array.from({ length: T }, (_, i) => i);
  return { V, T, P, tri, orig, slot: new Uint16Array(T), order, adj: null, fn: null, matCount };
}

// Rebuild the triangle order. Original materials come first (in their order),
// then the painted slots (in slot order). Returns the new index and its groups.
export function bakeOrder(st) {
  const { T, tri, orig, slot } = st;
  const keyOf = (t) => (slot[t] ? 65536 + slot[t] : orig[t]);
  const counts = new Map();
  for (let t = 0; t < T; t++) { const k = keyOf(t); counts.set(k, (counts.get(k) || 0) + 1); }
  const keys = [...counts.keys()].sort((a, b) => a - b);
  const startAt = new Map();
  let run = 0;
  const groups = [];
  for (const k of keys) {
    startAt.set(k, run);
    groups.push(k >= 65536 ? { start: run * 3, count: counts.get(k) * 3, slot: k - 65536 } : { start: run * 3, count: counts.get(k) * 3, orig: k, slot: 0 });
    run += counts.get(k);
  }
  const index = new Uint32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const k = keyOf(t);
    const pos = startAt.get(k);
    startAt.set(k, pos + 1);
    st.order[pos] = t;
    index[pos * 3] = tri[t * 3]; index[pos * 3 + 1] = tri[t * 3 + 1]; index[pos * 3 + 2] = tri[t * 3 + 2];
  }
  return { index, groups };
}

// Face normals in local space (unit length, or zero for a degenerate triangle).
export function faceNormals(st) {
  if (st.fn) return st.fn;
  const { T, P, tri } = st;
  const fn = new Float32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 0) { nx /= l; ny /= l; nz /= l; }
    fn[t * 3] = nx; fn[t * 3 + 1] = ny; fn[t * 3 + 2] = nz;
  }
  return (st.fn = fn);
}

// Triangles that share an edge. Vertices at the same spot are joined first,
// because exported models split vertices along texture seams.
export function adjacency(st) {
  if (st.adj) return st.adj;
  const { V, T, P, tri } = st;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < P.length; i++) { if (P[i] < lo) lo = P[i]; if (P[i] > hi) hi = P[i]; }
  const q = (hi - lo) > 0 ? 1e5 / (hi - lo) : 1;
  const weld = new Uint32Array(V);
  const seen = new Map();
  for (let i = 0; i < V; i++) {
    const k = `${Math.round(P[i * 3] * q)},${Math.round(P[i * 3 + 1] * q)},${Math.round(P[i * 3 + 2] * q)}`;
    let id = seen.get(k);
    if (id === undefined) { id = seen.size; seen.set(k, id); }
    weld[i] = id;
  }
  const W = seen.size;
  const edges = new Map();
  for (let t = 0; t < T; t++) {
    for (let e = 0; e < 3; e++) {
      const a = weld[tri[t * 3 + e]], b = weld[tri[t * 3 + ((e + 1) % 3)]];
      if (a === b) continue;
      const key = a < b ? a * W + b : b * W + a;
      const list = edges.get(key);
      if (list) list.push(t); else edges.set(key, [t]);
    }
  }
  const adj = Array.from({ length: T }, () => []);
  for (const list of edges.values()) {
    if (list.length < 2) continue;
    for (const t of list) for (const u of list) if (u !== t && !adj[t].includes(u)) adj[t].push(u);
  }
  return (st.adj = adj);
}

// Spread from one triangle across neighbours, stopping where the surface bends
// more than maxDeg between two neighbouring triangles. maxDeg >= 180 takes the
// whole connected piece.
export function floodTris(st, start, maxDeg = 30) {
  const adj = adjacency(st);
  const fn = faceNormals(st);
  const all = maxDeg >= 180;
  const cosMax = Math.cos((Math.min(maxDeg, 180) * Math.PI) / 180);
  const seen = new Uint8Array(st.T);
  const out = [start];
  seen[start] = 1;
  for (let i = 0; i < out.length; i++) {
    const t = out[i];
    for (const u of adj[t]) {
      if (seen[u]) continue;
      if (!all) {
        const d = fn[t * 3] * fn[u * 3] + fn[t * 3 + 1] * fn[u * 3 + 1] + fn[t * 3 + 2] * fn[u * 3 + 2];
        const degenerate = (fn[t * 3] === 0 && fn[t * 3 + 1] === 0 && fn[t * 3 + 2] === 0) || (fn[u * 3] === 0 && fn[u * 3 + 1] === 0 && fn[u * 3 + 2] === 0);
        if (!degenerate && d < cosMax) continue;
      }
      seen[u] = 1;
      out.push(u);
    }
  }
  return out;
}

// Brush: triangles whose centre is within r of (x,y,z) and that face the camera.
// C and N are world-space centres and normals (3 per triangle).
export function brushTris(C, N, T, x, y, z, r, cam) {
  const out = [];
  const r2 = r * r;
  for (let t = 0; t < T; t++) {
    const cx = C[t * 3], cy = C[t * 3 + 1], cz = C[t * 3 + 2];
    const dx = cx - x, dy = cy - y, dz = cz - z;
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    if (cam && N[t * 3] * (cam.x - cx) + N[t * 3 + 1] * (cam.y - cy) + N[t * 3 + 2] * (cam.z - cz) < 0) continue;
    out.push(t);
  }
  return out;
}

// Set triangles to a slot; returns how many changed.
export function setSlot(st, tris, slot) {
  let n = 0;
  for (const t of tris) if (st.slot[t] !== slot) { st.slot[t] = slot; n++; }
  return n;
}

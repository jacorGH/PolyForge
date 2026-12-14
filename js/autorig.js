// Spires: Dead Overcast — automatic rigging for PolyForge.
//
// Gives an unrigged humanoid (a Meshy model, for example) the skeleton of a
// template rig (for example the Quaternius Universal Animation Library), so the
// template's animations play on it directly.
//
//  1. The model is turned into a solid block of voxels.
//  2. Joint markers (neck, groin, shoulders, elbows, wrists, knees) are guessed
//     from its outline; the person can drag them to fix them.
//  3. The template skeleton is moved and bent to fit the markers. Bones keep the
//     template's own orientation frames (only swung to the new directions), so
//     the template's clips can be copied over as they are.
//  4. Skin weights come from distances measured *through the body* (geodesic
//     voxel binding): a hand resting near a thigh still follows the arm.
//
// "Rig space": x = the character's left, y = up, z = the way it faces.
// Plain arrays only (no three.js) so it can be tested on its own.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

// ------------------------------------------------------------------ small math
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
export const qrot = (q, v) => { const p = qmul(qmul(q, [v[0], v[1], v[2], 0]), qinv(q)); return [p[0], p[1], p[2]]; };
// Shortest rotation taking unit vector a to unit vector b.
export function qFromTo(a, b) {
  const d = dot(a, b);
  if (d < -0.999999) {
    let ax = cross([1, 0, 0], a);
    if (len(ax) < 1e-6) ax = cross([0, 1, 0], a);
    ax = norm(ax);
    return [ax[0], ax[1], ax[2], 0];
  }
  const c = cross(a, b);
  const q = [c[0], c[1], c[2], 1 + d];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return q.map((x) => x / l);
}
export const qY = (ang) => [0, Math.sin(ang / 2), 0, Math.cos(ang / 2)];

// The turn (about up) that takes a model facing `facing` to rig space (facing +z).
export function facingAngle(facing) {
  return facing === '-z' ? Math.PI : facing === '+x' ? -Math.PI / 2 : facing === '-x' ? Math.PI / 2 : 0;
}
export function toRig(P, ang) {
  if (!ang) return Float32Array.from(P);
  const c = Math.cos(ang), s = Math.sin(ang), out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) { const x = P[i], z = P[i + 2]; out[i] = x * c + z * s; out[i + 1] = P[i + 1]; out[i + 2] = -x * s + z * c; }
  return out;
}

// ------------------------------------------------------------------ bone roles
// Which bone is which, from its name ("upperarm_l", "mixamorig:LeftArm", ...).
// canon: a function name -> 'hips' | 'spine' | 'neck' | 'head' | 'Lshoulder' | 'Larm' | 'Lforearm' | 'Lhand' | 'Lupleg' | 'Lleg' | 'Lfoot' | 'Ltoe' | ... | null
export function findRoles(joints, canon) {
  const roles = { spine: [] };
  const depth = (i) => { let d = 0; for (let p = joints[i].parent; p >= 0; p = joints[p].parent) d++; return d; };
  joints.forEach((j, i) => {
    const c = canon(j.name);
    if (!c) return;
    if (c === 'spine') roles.spine.push(i);
    else if (roles[c] === undefined) roles[c] = i;
    else if (depth(i) < depth(roles[c])) roles[c] = i;   // e.g. ball_l before ball_leaf_l
  });
  roles.spine.sort((a, b) => depth(a) - depth(b));
  const need = ['hips', 'neck', 'head', 'Larm', 'Lforearm', 'Lhand', 'Rarm', 'Rforearm', 'Rhand', 'Lupleg', 'Lleg', 'Lfoot', 'Rupleg', 'Rleg', 'Rfoot'];
  const missing = need.filter((k) => roles[k] === undefined);
  if (!roles.spine.length) missing.push('spine');
  return { roles, missing };
}

// ------------------------------------------------------------------ voxels
// Solid voxels of a (closed-ish) mesh: the surface, plus everything the outside
// can't reach.
export function voxelize(P, index, cell) {
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { if (P[i + k] < lo[k]) lo[k] = P[i + k]; if (P[i + k] > hi[k]) hi[k] = P[i + k]; }
  const pad = 3;
  const o = lo.map((x) => x - pad * cell);
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / cell) + pad * 2 + 1);
  const [nx, ny, nz] = n;
  const sx = 1, sy = nx, sz = nx * ny, N = nx * ny * nz;
  const grid = new Uint8Array(N);   // 1 = surface, 2 = outside, 3 = inside
  const mark = (x, y, z) => {
    const i = Math.floor((x - o[0]) / cell), j = Math.floor((y - o[1]) / cell), k = Math.floor((z - o[2]) / cell);
    grid[i + j * sy + k * sz] = 1;
  };
  const T = index.length / 3;
  for (let t = 0; t < T; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const A = [P[a], P[a + 1], P[a + 2]], B = [P[b], P[b + 1], P[b + 2]], C = [P[c], P[c + 1], P[c + 2]];
    const m = Math.max(len(sub(B, A)), len(sub(C, A)), len(sub(C, B)));
    const s = Math.max(1, Math.ceil(m / (cell * 0.5)));
    for (let i = 0; i <= s; i++) for (let j = 0; j <= s - i; j++) {
      const u = i / s, v = j / s;
      mark(A[0] + (B[0] - A[0]) * u + (C[0] - A[0]) * v, A[1] + (B[1] - A[1]) * u + (C[1] - A[1]) * v, A[2] + (B[2] - A[2]) * u + (C[2] - A[2]) * v);
    }
  }
  // Flood the outside from the border.
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  const push = (i) => { if (grid[i] === 0) { grid[i] = 2; q[qt++] = i; } };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { push(j * sy + k * sz); push(nx - 1 + j * sy + k * sz); }
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { push(i + k * sz); push(i + (ny - 1) * sy + k * sz); }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { push(i + j * sy); push(i + j * sy + (nz - 1) * sz); }
  while (qh < qt) {
    const i = q[qh++];
    const x = i % nx, y = ((i / nx) | 0) % ny, z = (i / sz) | 0;
    if (x > 0) push(i - sx); if (x < nx - 1) push(i + sx);
    if (y > 0) push(i - sy); if (y < ny - 1) push(i + sy);
    if (z > 0) push(i - sz); if (z < nz - 1) push(i + sz);
  }
  const solid = new Uint8Array(N);
  let count = 0;
  for (let i = 0; i < N; i++) if (grid[i] !== 2) { solid[i] = 1; count++; }
  return { o, cell, nx, ny, nz, sy, sz, N, solid, count, lo, hi };
}
const cellOf = (vox, p) => [Math.floor((p[0] - vox.o[0]) / vox.cell), Math.floor((p[1] - vox.o[1]) / vox.cell), Math.floor((p[2] - vox.o[2]) / vox.cell)];
const center = (vox, i, j, k) => [vox.o[0] + (i + 0.5) * vox.cell, vox.o[1] + (j + 0.5) * vox.cell, vox.o[2] + (k + 0.5) * vox.cell];

// Front view outline: which (x, y) columns hold anything, and the middle of the
// first solid stretch seen from the front (so a backpack doesn't drag joints back).
export function frontView(vox) {
  const { nx, ny, nz, sy, sz, solid } = vox;
  const occ = new Uint8Array(nx * ny), mid = new Float32Array(nx * ny).fill(NaN);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let k = nz - 1;
    while (k >= 0 && !solid[i + j * sy + k * sz]) k--;
    if (k < 0) continue;
    const front = k;
    while (k >= 0 && solid[i + j * sy + k * sz]) k--;
    occ[i + j * nx] = 1;
    mid[i + j * nx] = vox.o[2] + ((front + k + 1) / 2 + 0.5) * vox.cell;
  }
  return { occ, mid };
}

// ------------------------------------------------------------------ markers
export const MARKERS = ['neck', 'groin', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'wristL', 'wristR', 'kneeL', 'kneeR'];

// Template proportions the guesser uses (measured from the template's joints).
export function templateMarkers(joints, roles) {
  const P = (k) => joints[roles[k]].P;
  const groin = lerp(P('Lupleg'), P('Rupleg'), 0.5);
  return {
    neck: P('head'), groin,
    shoulderL: P('Larm'), shoulderR: P('Rarm'), elbowL: P('Lforearm'), elbowR: P('Rforearm'),
    wristL: P('Lhand'), wristR: P('Rhand'), kneeL: P('Lleg'), kneeR: P('Rleg'),
  };
}
export function templateRatios(tm, ground, top, joints, roles) {
  const hipH = tm.groin[1] - ground;
  const shoulderY = (tm.shoulderL[1] + tm.shoulderR[1]) / 2;
  const armLen = len(sub(tm.wristL, tm.shoulderL));
  // fingertip: furthest joint below the hand
  let tip = tm.wristL, best = 0;
  joints.forEach((j, i) => {
    for (let p = j.parent; p >= 0; p = joints[p].parent) if (p === roles.Lhand) { const d = len(sub(j.P, tm.wristL)); if (d > best) { best = d; tip = j.P; } break; }
  });
  return {
    neck: (tm.neck[1] - tm.groin[1]) / Math.max(1e-6, top - tm.groin[1]),
    shoulder: (shoulderY - tm.groin[1]) / Math.max(1e-6, tm.neck[1] - tm.groin[1]),
    knee: (tm.groin[1] - (tm.kneeL[1] + tm.kneeR[1]) / 2) / Math.max(1e-6, hipH),
    elbow: len(sub(tm.elbowL, tm.shoulderL)) / Math.max(1e-6, armLen),
    hand: best / Math.max(1e-6, armLen + best),
    shoulderX: (tm.shoulderL[0] - tm.shoulderR[0]) / 2 / Math.max(1e-6, top - ground),
    hipX: (tm.kneeL[0] - tm.kneeR[0]) / 2 / Math.max(1e-6, top - ground),
  };
}

// First guess at the markers from the model's outline.
export function guessMarkers(vox, ratios) {
  const { nx, ny, cell, o } = vox;
  const { occ, mid } = frontView(vox);
  const X = (i) => o[0] + (i + 0.5) * cell, Y = (j) => o[1] + (j + 0.5) * cell;
  const J = (y) => Math.max(0, Math.min(ny - 1, Math.floor((y - o[1]) / cell)));
  const I = (x) => Math.max(0, Math.min(nx - 1, Math.floor((x - o[0]) / cell)));
  let jMin = ny, jMax = -1, iMin = nx, iMax = -1;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (occ[i + j * nx]) { if (j < jMin) jMin = j; if (j > jMax) jMax = j; if (i < iMin) iMin = i; if (i > iMax) iMax = i; }
  const ground = Y(jMin) - cell / 2;
  const cx = (X(iMin) + X(iMax)) / 2, ci = I(cx);
  const centerFilled = (j) => occ[ci + j * nx] || occ[ci - 1 + j * nx] || occ[ci + 1 + j * nx];
  // Head top: the highest row the middle column reaches (skips side antennas).
  let jTop = jMax;
  while (jTop > jMin && !centerFilled(jTop)) jTop--;
  const top = Y(jTop) + cell / 2;
  const H = top - ground;
  // Groin: the top of the gap between the legs.
  const minRun = Math.max(2, Math.round((0.04 * H) / cell));
  let crotch = -1, run = 0;
  for (let j = jMin; j < J(ground + 0.7 * H); j++) {
    if (!centerFilled(j)) run++;
    else { if (run >= minRun) { crotch = j; break; } run = 0; }
  }
  const groinY = crotch >= 0 ? Y(crotch) + 0.03 * H : ground + 0.47 * H;
  // Row intervals (runs of filled cells).
  const rowRuns = (j) => {
    const out = [];
    let s = -1;
    for (let i = 0; i <= nx; i++) {
      const f = i < nx && occ[i + j * nx];
      if (f && s < 0) s = i;
      else if (!f && s >= 0) { out.push([s, i - 1]); s = -1; }
    }
    return out;
  };
  const neckY = groinY + (top - groinY) * ratios.neck;
  const shoulderY = groinY + (neckY - groinY) * ratios.shoulder;
  // Torso half-width at the belly (the run that holds the middle).
  const bellyRuns = rowRuns(J(groinY + (shoulderY - groinY) * 0.35));
  const belly = bellyRuns.find((r) => r[0] <= ci && r[1] >= ci) || [ci - 2, ci + 2];
  const halfW = Math.max(cell * 2, (X(belly[1]) - X(belly[0])) / 2);
  const depth = (x, y) => { const v = mid[I(x) + J(y) * nx]; return isFinite(v) ? v : NaN; };
  const zAt = (x, y, fallback) => { const z = depth(x, y); return isFinite(z) ? z : fallback; };
  const zBody = zAt(cx, (groinY + shoulderY) / 2, (vox.lo[2] + vox.hi[2]) / 2);
  const M = {};
  // Arms: everything sticking out sideways past the torso, above the groin.
  const arm = (side) => {
    const pts = [];
    for (let j = J(groinY - 0.05 * H); j <= J(shoulderY + 0.05 * H); j++) for (let i = 0; i < nx; i++) {
      if (!occ[i + j * nx]) continue;
      const dx = (X(i) - cx) * side;
      if (dx > halfW * 1.08) pts.push([X(i), Y(j)]);
    }
    const sx0 = cx + side * Math.max(halfW * 0.85, ratios.shoulderX * H);
    const shoulder = [sx0, shoulderY];
    let tip;
    if (pts.length > 8) {
      // the point furthest from the shoulder is the fingertip
      let best = -1;
      for (const p of pts) { const d = Math.hypot(p[0] - shoulder[0], p[1] - shoulder[1]); if (d > best) { best = d; tip = p; } }
    } else tip = [cx + side * (halfW + 0.12 * H), groinY];   // arms against the body
    const S3 = [shoulder[0], shoulder[1], zAt(shoulder[0], shoulder[1], zBody)];
    const tip3 = [tip[0], tip[1], 0];
    const wrist2 = lerp(shoulder, tip, 1 - ratios.hand);
    const elbow2 = lerp(shoulder, wrist2, ratios.elbow);
    tip3[2] = zAt(tip[0], tip[1], zBody);
    return {
      shoulder: S3,
      elbow: [elbow2[0], elbow2[1], zAt(elbow2[0], elbow2[1], zBody)],
      wrist: [wrist2[0], wrist2[1], zAt(wrist2[0], wrist2[1], zBody)],
    };
  };
  const L = arm(1), R = arm(-1);
  M.shoulderL = L.shoulder; M.elbowL = L.elbow; M.wristL = L.wrist;
  M.shoulderR = R.shoulder; M.elbowR = R.elbow; M.wristR = R.wrist;
  // Knees: middle of each leg's run at knee height.
  const kneeY = groinY - (groinY - ground) * ratios.knee;
  const kRuns = rowRuns(J(kneeY));
  const leg = (side) => {
    const cand = kRuns.filter((r) => ((X(r[0]) + X(r[1])) / 2 - cx) * side > 0);
    let x;
    if (cand.length) { cand.sort((a, b) => Math.abs((X(a[0]) + X(a[1])) / 2 - cx) - Math.abs((X(b[0]) + X(b[1])) / 2 - cx)); x = (X(cand[0][0]) + X(cand[0][1])) / 2; }
    else x = cx + side * Math.max(ratios.hipX * H, halfW * 0.45);
    return [x, kneeY, zAt(x, kneeY, zBody)];
  };
  M.kneeL = leg(1); M.kneeR = leg(-1);
  const hipZ = (M.kneeL[2] + M.kneeR[2]) / 2;
  // Hips sit level with the legs (a belt pouch in front would pull them forward).
  M.groin = [cx, groinY, hipZ];
  M.neck = [cx, neckY, zAt(cx, neckY, zBody)];
  return { markers: M, ground, top, cx, height: H };
}

// Keep left and right the same (mirror across the middle).
export function mirrorMarker(M, name, cx) {
  const other = name.endsWith('L') ? name.slice(0, -1) + 'R' : name.endsWith('R') ? name.slice(0, -1) + 'L' : null;
  if (!other || !M[other]) return;
  M[other] = [2 * cx - M[name][0], M[name][1], M[name][2]];
}

// ------------------------------------------------------------------ fit the skeleton
// joints: [{ name, parent, P: [x,y,z], Q: [x,y,z,w] }] world rest pose in rig space
// Returns new joints (same order, same names) fitted to the markers, plus the
// leg scale used for animation offsets.
export function fitSkeleton(joints, roles, tplInfo, model) {
  const { tm, ground: gT } = tplInfo;
  const M = model.markers, gM = model.ground;
  const R = (k) => roles[k];
  const T = joints.map((j) => j.P), TQ = joints.map((j) => j.Q);
  const N = new Array(joints.length).fill(null);
  const sLeg = (M.groin[1] - gM) / Math.max(1e-6, tm.groin[1] - gT);
  const sTorso = (M.neck[1] - M.groin[1]) / Math.max(1e-6, tm.neck[1] - tm.groin[1]);
  const sHipX = (M.kneeL[0] - M.kneeR[0]) / Math.max(1e-6, tm.kneeL[0] - tm.kneeR[0]);
  const sShX = (M.shoulderL[0] - M.shoulderR[0]) / Math.max(1e-6, tm.shoulderL[0] - tm.shoulderR[0]);
  const scaleOff = (v, sx, sy, sz) => [v[0] * sx, v[1] * sy, v[2] * sz];

  // Joints placed straight from the markers.
  const hips = R('hips');
  N[hips] = add(M.groin, scaleOff(sub(T[hips], tm.groin), sHipX, sLeg, sLeg));
  for (const s of ['L', 'R']) {
    const up = R(s + 'upleg'), kn = R(s + 'leg'), ft = R(s + 'foot');
    N[up] = add(M.groin, scaleOff(sub(T[up], tm.groin), sHipX, sLeg, sLeg));
    N[kn] = M['knee' + s].slice();
    // Ankle: carry on down the thigh-knee line to the template's ankle height.
    const dir = norm(sub(N[kn], N[up]));
    const yA = gM + (T[ft][1] - gT) * sLeg;
    const t = Math.abs(dir[1]) > 0.2 ? (yA - N[kn][1]) / dir[1] : len(sub(T[ft], T[kn])) * sLeg;
    N[ft] = add(N[kn], mul(dir, t));
    N[ft][2] = N[kn][2] + (T[ft][2] - T[kn][2]) * sLeg;
    N[R(s + 'arm')] = M['shoulder' + s].slice();
    N[R(s + 'forearm')] = M['elbow' + s].slice();
    N[R(s + 'hand')] = M['wrist' + s].slice();
  }
  const head = R('head'), neck = R('neck');
  N[head] = M.neck.slice();
  N[neck] = add(M.neck, mul(sub(T[neck], T[head]), sTorso));
  // Spine: spread between the hips and the neck the way the template does.
  const spine = roles.spine;
  {
    const a0 = T[hips], a1 = T[neck], b0 = N[hips], b1 = N[neck];
    const da = sub(a1, a0), db = sub(b1, b0);
    const q = qFromTo(norm(da), norm(db)), s = len(db) / Math.max(1e-6, len(da));
    for (const i of spine) N[i] = add(b0, mul(qrot(q, sub(T[i], a0)), s));
  }
  const topSpine = spine[spine.length - 1];
  for (const s of ['L', 'R']) {
    const cl = R(s + 'shoulder');
    if (cl !== undefined) N[cl] = add(N[topSpine], scaleOff(sub(T[cl], T[topSpine]), sShX, sTorso, sTorso));
  }

  // Which child each bone points at (it swings to point there in the new body).
  const aim = new Map();
  const chain = [hips, ...spine, neck, head];
  for (let i = 0; i < chain.length - 2; i++) aim.set(chain[i], chain[i + 1]);
  aim.set(neck, head);
  for (const s of ['L', 'R']) {
    const cl = R(s + 'shoulder');
    if (cl !== undefined) aim.set(cl, R(s + 'arm'));
    aim.set(R(s + 'arm'), R(s + 'forearm'));
    aim.set(R(s + 'forearm'), R(s + 'hand'));
    aim.set(R(s + 'upleg'), R(s + 'leg'));
    aim.set(R(s + 'leg'), R(s + 'foot'));
  }
  const flat = new Set([R('Lfoot'), R('Rfoot')]);   // feet stay level
  const sHand = (s) => len(sub(N[R(s + 'hand')], N[R(s + 'forearm')])) / Math.max(1e-6, len(sub(T[R(s + 'hand')], T[R(s + 'forearm')])));
  const under = (i, anc) => { for (let p = joints[i].parent; p >= 0; p = joints[p].parent) if (p === anc) return true; return false; };
  const scaleFor = (i) => {
    if (under(i, R('Lhand'))) return sHand('L');
    if (under(i, R('Rhand'))) return sHand('R');
    if (under(i, R('Lupleg')) || under(i, R('Rupleg'))) return sLeg;
    return sTorso;
  };

  const dR = new Array(joints.length).fill(null);
  const out = joints.map((j) => ({ name: j.name, parent: j.parent, P: null, Q: null }));
  const order = joints.map((_, i) => i).sort((a, b) => depthOf(joints, a) - depthOf(joints, b));
  for (const i of order) {
    const p = joints[i].parent;
    if (!N[i]) {
      if (p < 0) N[i] = [N[hips][0] + (T[i][0] - T[hips][0]) * sLeg, gM + (T[i][1] - gT) * sLeg, N[hips][2] + (T[i][2] - T[hips][2]) * sLeg];
      else N[i] = add(N[p], mul(qrot(dR[p] || [0, 0, 0, 1], sub(T[i], T[p])), scaleFor(i)));
    }
    if (aim.has(i)) {
      const c = aim.get(i);
      if (!N[c]) N[c] = add(N[i], mul(qrot(dR[i] || [0, 0, 0, 1], sub(T[c], T[i])), scaleFor(c)));
      dR[i] = qFromTo(norm(sub(T[c], T[i])), norm(sub(N[c], N[i])));
    } else if (flat.has(i) || p < 0) dR[i] = [0, 0, 0, 1];
    else dR[i] = dR[p] || [0, 0, 0, 1];
  }
  joints.forEach((j, i) => { out[i].P = N[i]; out[i].Q = qmul(dR[i], TQ[i]); });
  return { joints: out, sLeg, sTorso };
}
function depthOf(joints, i) { let d = 0; for (let p = joints[i].parent; p >= 0; p = joints[p].parent) d++; return d; }

// The bone pieces the skin binds to (fingers and toes go with the hand and foot).
export function boneSegments(joints, roles, model) {
  const R = (k) => roles[k];
  const segs = [];
  const P = (i) => joints[i].P;
  const seg = (bone, a, b) => { if (bone !== undefined && a && b && len(sub(b, a)) > 1e-6) segs.push({ bone, a, b }); };
  const chain = [R('hips'), ...roles.spine, R('neck'), R('head')];
  for (let i = 0; i < chain.length - 1; i++) seg(chain[i], P(chain[i]), P(chain[i + 1]));
  seg(R('head'), P(R('head')), [P(R('head'))[0], model.top, P(R('head'))[2]]);
  for (const s of ['L', 'R']) {
    // Collarbones only own the outer half, so the chest and backpack stay on the spine.
    if (R(s + 'shoulder') !== undefined) seg(R(s + 'shoulder'), lerp(P(R(s + 'shoulder')), P(R(s + 'arm')), 0.55), P(R(s + 'arm')));
    seg(R(s + 'arm'), P(R(s + 'arm')), P(R(s + 'forearm')));
    seg(R(s + 'forearm'), P(R(s + 'forearm')), P(R(s + 'hand')));
    const fore = sub(P(R(s + 'hand')), P(R(s + 'forearm')));
    seg(R(s + 'hand'), P(R(s + 'hand')), add(P(R(s + 'hand')), mul(fore, 0.75)));
    seg(R(s + 'upleg'), P(R(s + 'upleg')), P(R(s + 'leg')));
    seg(R(s + 'leg'), P(R(s + 'leg')), P(R(s + 'foot')));
    const toe = R(s + 'toe');
    if (toe !== undefined) {
      seg(R(s + 'foot'), P(R(s + 'foot')), P(toe));
      // toe tip: the furthest joint below the toe, or carry on forwards
      let tip = null;
      joints.forEach((j, i) => { if (j.parent === toe) tip = j.P; });
      seg(toe, P(toe), tip || add(P(toe), mul(norm(sub(P(toe), P(R(s + 'foot')))), len(sub(P(toe), P(R(s + 'foot')))) * 0.5)));
    } else {
      const f = P(R(s + 'foot'));
      seg(R(s + 'foot'), f, [f[0], model.ground, f[2] + (model.height || 1) * 0.08]);
    }
  }
  return segs;
}

// Collarbones are short and sit in the chest; let them claim less skin so the
// chest, the tops of shoulder armour and a backpack ride on the spine.
export function defaultBias(roles) {
  const m = new Map();
  for (const s of ['L', 'R']) if (roles[s + 'shoulder'] !== undefined) m.set(roles[s + 'shoulder'], 1.8);
  // The neck is thin: armour and packs around it belong to the chest.
  if (roles.neck !== undefined) m.set(roles.neck, 2.6);
  return m;
}

// Bones whose own skin wraps all the way round them: the head and every limb
// piece. They're also measured along the surface (the trunk is too thick for that).
export function endBones(roles) {
  const m = new Set();
  if (roles.head !== undefined) m.add(roles.head);
  for (const s of ['L', 'R']) for (const k of ['arm', 'forearm', 'hand', 'upleg', 'leg', 'foot', 'toe']) if (roles[s + k] !== undefined) m.add(roles[s + k]);
  return m;
}
export function limbRoots(roles) {
  const m = new Set();
  for (const s of ['L', 'R']) for (const k of ['arm', 'upleg']) if (roles[s + k] !== undefined) m.add(roles[s + k]);
  return m;
}

// ------------------------------------------------------------------ skin weights
// Skin weights from distances measured *through the body* (voxels), with two
// rules on top:
//  - limb roots: an upper arm or thigh barely claims skin on the body side of
//    its joint (a backpack next to the shoulder stays on the spine);
//  - the head and limbs also measure along their own skin: it wraps all the
//    way round them, so distance along the surface tells their armour apart
//    from things that merely touch it (a fist resting on a hip pouch, an
//    antenna beside the helmet).
// weld: vertex -> representative vertex (same position), so seams don't split.
// bias: bone -> distance multiplier (above 1 = that bone claims less skin).
// roots: bones that start a limb (upper arms, thighs).
// Returns { skinIndex: Uint16Array(V*4), skinWeight: Float32Array(V*4) }.
// ends: bones measured along the surface too (head and limbs, see endBones).
// parents: bone -> parent bone. With it, triangles that join parts far apart in
// the skeleton (a fist modelled touching the hip) are found: weights aren't
// smoothed across them, and they come back in `cut` so the caller can remove
// them (otherwise they stretch into slivers when the arm moves).
// Returns { skinIndex, skinWeight, cut: [triangle numbers] }.
export async function skinWeights(vox, P, index, segs, { weld = null, power = 4, smooth = 2, onProgress = null, bias = null, roots = null, ends = null, parents = null, farLinks = 5 } = {}) {
  const V = (P.length / 3) | 0;
  const { nx, ny, nz, sy, sz, N, solid, cell } = vox;
  const rep = weld || Uint32Array.from({ length: V }, (_, i) => i);
  // Each vertex's voxel (or the nearest solid one).
  const vcell = new Int32Array(V).fill(-1);
  for (let v = 0; v < V; v++) {
    const c = cellOf(vox, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    let best = -1, bd = Infinity;
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const i = c[0] + di, j = c[1] + dj, k = c[2] + dk;
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
      const id = i + j * sy + k * sz;
      if (!solid[id]) continue;
      const d = di * di + dj * dj + dk * dk;
      if (d < bd) { bd = d; best = id; }
    }
    vcell[v] = best;
  }
  // Surface graph over welded vertices.
  const reps = [];
  const isRep = new Uint8Array(V);
  for (let v = 0; v < V; v++) if (rep[v] === v) { isRep[v] = 1; reps.push(v); }
  const nbrs = new Map();
  const link = (a, b) => {
    a = rep[a]; b = rep[b];
    if (a === b) return;
    let m = nbrs.get(a);
    if (!m) nbrs.set(a, (m = new Map()));
    if (!m.has(b)) m.set(b, Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]));
  };
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    link(a, b); link(b, a); link(b, c); link(c, b); link(a, c); link(c, a);
  }
  const graph = new Map([...nbrs].map(([k, m]) => [k, [...m]]));

  const K = 6;   // keep the nearest few bones per vertex
  const nb = new Int16Array(V * K).fill(-1), nd = new Float32Array(V * K).fill(Infinity);
  const dist = new Uint16Array(N);
  const offs = [], cost = [];
  for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    if (!di && !dj && !dk) continue;
    const m = Math.abs(di) + Math.abs(dj) + Math.abs(dk);
    offs.push(di + dj * sy + dk * sz); cost.push(m === 1 ? 10 : m === 2 ? 14 : 17);
  }
  const H = vox.hi[1] - vox.lo[1];
  const cutoff = Math.min(65000, Math.ceil((0.6 * H / cell) * 10));
  const buckets = Array.from({ length: 18 }, () => []);
  const byBone = new Map();
  for (const s of segs) { if (!byBone.has(s.bone)) byBone.set(s.bone, []); byBone.get(s.bone).push(s); }
  const dv = new Float32Array(V), ds = new Float32Array(V);
  const heap = new MinHeap();
  let bi = 0;
  for (const [bone, list] of byBone) {
    // --- 1. through the solid
    dist.fill(65535);
    let pending = 0;
    for (const s of list) {
      const L = len(sub(s.b, s.a));
      const steps = Math.max(1, Math.ceil(L / (cell * 0.5)));
      for (let i = 0; i <= steps; i++) {
        const c = cellOf(vox, lerp(s.a, s.b, i / steps));
        if (c[0] < 0 || c[1] < 0 || c[2] < 0 || c[0] >= nx || c[1] >= ny || c[2] >= nz) continue;
        const id = c[0] + c[1] * sy + c[2] * sz;
        if (solid[id] && dist[id] !== 0) { dist[id] = 0; buckets[0].push(id); pending++; }
      }
    }
    if (!pending) {
      // Segment lies outside the body: start from the nearest solid voxel.
      const c = cellOf(vox, lerp(list[0].a, list[0].b, 0.5));
      let best = -1, bd = Infinity;
      for (let id = 0; id < N; id++) {
        if (!solid[id]) continue;
        const i = id % nx, j = ((id / nx) | 0) % ny, k = (id / sz) | 0;
        const d = (i - c[0]) ** 2 + (j - c[1]) ** 2 + (k - c[2]) ** 2;
        if (d < bd) { bd = d; best = id; }
      }
      if (best >= 0) { dist[best] = Math.min(65000, Math.round(Math.sqrt(bd) * 10)); buckets[dist[best] % 18].push(best); pending = 1; }
    }
    let d = 0, left = pending;
    while (left > 0 && d <= cutoff) {
      const b = buckets[d % 18];
      while (b.length) {
        const id = b.pop();
        left--;
        if (dist[id] !== d) continue;
        for (let n = 0; n < 26; n++) {
          const j = id + offs[n];
          if (!solid[j]) continue;
          const nd2 = d + cost[n];
          if (nd2 < dist[j] && nd2 <= cutoff) { dist[j] = nd2; buckets[nd2 % 18].push(j); left++; }
        }
      }
      d++;
    }
    for (const b of buckets) b.length = 0;
    let dmin = Infinity;
    for (const v of reps) {
      const c = vcell[v];
      dv[v] = c < 0 || dist[c] === 65535 ? Infinity : (dist[c] / 10) * cell;
      if (dv[v] < dmin) dmin = dv[v];
    }
    // End bones: also measure along the skin, starting from the skin around them.
    const isEnd = ends && ends.has(bone) && isFinite(dmin);
    if (isEnd) {
      ds.fill(Infinity);
      heap.clear();
      const band = dmin + Math.max(cell * 2, dmin * 0.8);
      for (const v of reps) if (dv[v] <= band) { ds[v] = dv[v]; heap.push(v, dv[v]); }
      while (heap.size) {
        const [u, du] = heap.pop();
        if (du > ds[u]) continue;
        const ns = graph.get(u);
        if (!ns) continue;
        for (const [w, l] of ns) { const n2 = du + l; if (n2 < ds[w]) { ds[w] = n2; heap.push(w, n2); } }
      }
    }
    const bb = bias && bias.has(bone) ? bias.get(bone) : 1;
    const isRoot = roots && roots.has(bone);
    for (const v of reps) {
      if (!isFinite(dv[v])) continue;
      const x = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      // nearest point on this bone
      let cp = null, ce = Infinity, ct = 0, cs = null;
      for (const s of list) {
        const ab = sub(s.b, s.a), L2 = Math.max(1e-12, dot(ab, ab));
        const tr = dot(sub(x, s.a), ab) / L2, t = Math.max(0, Math.min(1, tr));
        const q = add(s.a, mul(ab, t));
        const e = len(sub(x, q));
        if (e < ce) { ce = e; cp = q; ct = tr; cs = s; }
      }
      let dm = (isEnd ? (isFinite(ds[v]) ? Math.max(ds[v], dv[v]) : dv[v] * 2) : dv[v]) * bb;
      // body side of a limb's root joint
      if (isRoot && ct < 0) dm *= 1 + Math.min(4, -ct * 12);
      let w = -1, worst = -Infinity;
      for (let k = 0; k < K; k++) { if (nb[v * K + k] < 0) { w = k; break; } if (nd[v * K + k] > worst) { worst = nd[v * K + k]; w = k; } }
      if (nb[v * K + w] < 0 || dm < nd[v * K + w]) { nb[v * K + w] = bone; nd[v * K + w] = dm; }
    }
    bi++;
    if (onProgress) { onProgress(bi / byBone.size); await new Promise((r) => setTimeout(r, 0)); }
  }

  // Distances -> weights (per welded vertex).
  const eps = cell * 0.75;
  const W = new Array(V);
  for (const v of reps) {
    const m = new Map();
    let dmin = Infinity;
    for (let k = 0; k < K; k++) if (nb[v * K + k] >= 0) dmin = Math.min(dmin, nd[v * K + k]);
    for (let k = 0; k < K; k++) {
      const b = nb[v * K + k];
      if (b < 0) continue;
      const w = Math.pow((dmin + eps) / (nd[v * K + k] + eps), power);
      if (w > 0.01) m.set(b, (m.get(b) || 0) + w);
    }
    W[v] = m;
  }
  // Joins between parts far apart in the skeleton (hand and hip): no smoothing
  // across them, and the triangles that make them are reported for cutting.
  const cut = [];
  const hops = parents ? boneHops(parents) : null;
  // A spot follows one part of the body: no mixing a hand with a hip.
  const prune = () => {
    if (!hops) return;
    for (const r of reps) {
      const m = W[r];
      if (!m || m.size < 2) continue;
      let top = -1, tw = -1;
      for (const [b, w] of m) if (w > tw) { tw = w; top = b; }
      for (const b of [...m.keys()]) if (b !== top && hops(b, top) >= farLinks) m.delete(b);
    }
  };
  prune();
  if (parents) {
    const domOf = (v) => { let b = -1, bw = -1; for (const [k, w] of W[rep[v]]) if (w > bw) { bw = w; b = k; } return b; };
    const far = (a, b) => a >= 0 && b >= 0 && a !== b && hops(a, b) >= farLinks;
    const blocked = new Set();
    for (let t = 0, n = 0; t < index.length; t += 3, n++) {
      const a = index[t], b = index[t + 1], c = index[t + 2];
      const da = domOf(a), db = domOf(b), dc = domOf(c);
      if (far(da, db) || far(db, dc) || far(da, dc)) {
        cut.push(n);
        for (const [x, y] of [[a, b], [b, c], [a, c]]) { const rx = rep[x], ry = rep[y]; blocked.add(rx * V + ry); blocked.add(ry * V + rx); }
      }
    }
    if (blocked.size) for (const [r, ns] of graph) graph.set(r, ns.filter(([w]) => !blocked.has(r * V + w)));
  }
  // Soften over the mesh edges.
  for (let it = 0; it < smooth; it++) {
    const next = new Map();
    for (const r of reps) {
      const self = normalized(W[r]);
      const ns = graph.get(r);
      if (!ns || !ns.length) { next.set(r, self); continue; }
      const m = new Map();
      for (const [b, w] of self) m.set(b, w * 0.5);
      for (const [n] of ns) for (const [b, w] of normalized(W[n])) m.set(b, (m.get(b) || 0) + (w * 0.5) / ns.length);
      next.set(r, m);
    }
    for (const [r, m] of next) W[r] = m;
  }
  prune();
  const skinIndex = new Uint16Array(V * 4), skinWeight = new Float32Array(V * 4);
  for (let v = 0; v < V; v++) {
    const m = W[rep[v]] || new Map();
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).filter((x) => x[1] > 0.02);
    const s = top.reduce((a, x) => a + x[1], 0) || 1;
    top.forEach(([b, w], k) => { skinIndex[v * 4 + k] = b; skinWeight[v * 4 + k] = w / s; });
    if (!top.length) { skinIndex[v * 4] = segs[0] ? segs[0].bone : 0; skinWeight[v * 4] = 1; }
  }
  return { skinIndex, skinWeight, cut };
}
// Number of bones between two bones in the skeleton.
function boneHops(parents) {
  const chain = (b) => { const out = []; for (let x = b; x >= 0; x = parents[x]) out.push(x); return out; };
  const memo = new Map();
  return (a, b) => {
    const key = a < b ? a * 100000 + b : b * 100000 + a;
    if (memo.has(key)) return memo.get(key);
    const ca = chain(a), cb = new Map(chain(b).map((x, i) => [x, i]));
    let h = 99;
    for (let i = 0; i < ca.length; i++) if (cb.has(ca[i])) { h = i + cb.get(ca[i]); break; }
    memo.set(key, h);
    return h;
  };
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  clear() { this.k.length = 0; this.v.length = 0; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (v[p] <= val) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = [k[0], v[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && v[c + 1] < v[c]) c++;
        if (v[c] >= lv) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}
function segDist(x, a, b) {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(x, a), ab) / Math.max(1e-12, dot(ab, ab))));
  return len(sub(x, add(a, mul(ab, t))));
}
function normalized(m) { let s = 0; for (const w of m.values()) s += w; const out = new Map(); for (const [b, w] of m) out.set(b, w / (s || 1)); return out; }

// PolyForge — a model workshop for games, in the browser.
// Open a model (GLB / glTF / FBX / OBJ), preview it in a toon look or as made,
// cut it down to a game-sized triangle count, paint its parts, give it a
// skeleton (auto-rig from a template such as the Quaternius animation library),
// add and name its animations for the game it's going into (game profiles), and
// export one finished GLB plus that game's setup entry (or an OBJ + MTL pair for
// other apps such as Blockbench).
// Everything runs on the device; nothing is uploaded.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { prepareModel } from './prepare.js';
import { OUTLINE_SHARED, toonMaterial } from './toon.js';
import * as PF from './profiles.js';
import { makePaintState, bakeOrder, floodTris, brushTris, setSlot } from './paint.js';
import { buildOBJ, safeName } from './objexport.js';
import { bonesOf, autoMap, retargetClip } from './retarget.js';
import { simplifyMesh, compactVertices } from './decimate.js';
import { initRig } from './rigui.js';
import { initWeights } from './weightsui.js';
import { remesh, triangleGrid, bakeColours, surfaceArea } from './remesh.js';
import { SOURCES } from './sources.js';

const $ = (id) => document.getElementById(id);
// ------------------------------------------------------------------ game profile
// Which game this model is for: clip names, sizes, triangle targets, setup entry.
// Pick with the "For" menu, or open PolyForge with ?profile=<id> from a game.
const QS = new URLSearchParams(location.search);
let PROFILES = PF.loadProfiles();
let P = PROFILES.find((p) => p.id === QS.get('profile')) || PROFILES.find((p) => p.id === PF.lastProfile()) || PROFILES[0];
const teamHex = () => new THREE.Color(P.look.teamColor || '#2f7bf6').getHex();
const kindOf = () => P.kinds[$('o-kind').value] || P.kinds.character;

// ------------------------------------------------------------------ scene
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setClearColor(0x2b313d);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x2b313d, 30, 90);
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 500);
camera.position.set(2.6, 1.8, -3.6);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0.95, 0);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xd9ebff, 0x6c7d58, 1.2));
const sun = new THREE.DirectionalLight(0xfff2dc, 2.2);
sun.position.set(3, 6, -4);
scene.add(sun);
const grid = new THREE.GridHelper(10, 20, 0x5d6878, 0x3a4250);
scene.add(grid);
// Forward (-Z, the way most three.js games face) and a reference pole as tall
// as the profile's characters.
const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0.02, 0), 1.4, 0x8fe9ff, 0.3, 0.18);
scene.add(arrow);
const pole = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.85, 0.04).translate(0, 0.925, 0), new THREE.MeshBasicMaterial({ color: 0x8a93a3 }));
pole.position.set(1.1, 0, 0);
scene.add(pole);

function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  const pr = Math.min(devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pr);
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / Math.max(1, r.height);
  camera.updateProjectionMatrix();
  OUTLINE_SHARED.uResolution.value.set(r.width * pr, r.height * pr);
  OUTLINE_SHARED.uPx.value = pr;
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ state
const S = {
  root: null,          // the model as loaded (what gets exported)
  clips: [],           // AnimationClips that will be exported
  game: new Map(),     // clip -> the profile's clip name ('' = none)
  name: 'model',
  skinned: false,
  classes: new Set(),
  srcKind: 'gltf',     // 'gltf' | 'fbx' | 'obj' (decides which way texture v runs)
  meshes: new Map(),   // labId -> mesh in S.root
};
let preview = null, previewRoot = null, mixer = null, playing = null;
let rig = null;   // auto-rig panel (set up at the bottom)
let weights = null;   // fix-weights panel (set up at the bottom)


// ------------------------------------------------------------------ loading files
async function parseFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const buf = await file.arrayBuffer();
    const g = await new Promise((res, rej) => loader.parse(buf, '', res, rej));
    return { root: g.scene || g.scenes[0], clips: g.animations || [] };
  }
  if (ext === 'fbx') {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    const root = new FBXLoader().parse(await file.arrayBuffer(), '');
    return { root, clips: root.animations || [] };
  }
  if (ext === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    const root = new OBJLoader().parse(await file.text());
    return { root, clips: [] };
  }
  if (ext === 'bvh') {
    // Motion capture: a skeleton and one clip (CMU, Rokoko, Bandai Namco…).
    const { BVHLoader } = await import('three/addons/loaders/BVHLoader.js');
    const res = new BVHLoader().parse(await file.text());
    const root = new THREE.Group();
    root.name = 'bvh';
    root.add(res.skeleton.bones[0]);
    root.updateMatrixWorld(true);
    res.clip.name = file.name.replace(/\.[^.]+$/, '');
    return { root, clips: [res.clip] };
  }
  throw new Error(`Can't open .${ext} files. Use GLB, glTF, FBX or OBJ (and BVH for animations).`);
}

$('b-open').onclick = () => $('f-model').click();
$('b-anim').onclick = () => $('f-anim').click();
const triCount = (root) => { let t = 0; root.traverse((o) => { if (o.isMesh && !o.userData.isOutline) { const g = o.geometry; t += (g.index ? g.index.count : g.attributes.position.count) / 3; } }); return Math.round(t); };
$('f-model').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    toast('Opening…');
    const { root, clips } = await parseFile(f);
    if (PAINT.on) setPaintMode(false);
    S.root = root;
    S.srcKind = /\.fbx$/i.test(f.name) ? 'fbx' : /\.obj$/i.test(f.name) ? 'obj' : 'gltf';
    tagMeshes(root);
    resetPaint();
    S.clips = clips.slice();
    S.game = new Map();
    for (const c of S.clips) S.game.set(c, '');
    guessGameNames();
    S.name = f.name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase() || 'model';
    $('o-name').value = S.name;
    S.skinned = false;
    root.traverse((o) => { if (o.isSkinnedMesh) S.skinned = true; });
    // People-shaped (taller than wide, Meshy-style) count as characters.
    root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(root), sz = bb.getSize(new THREE.Vector3());
    $('o-kind').value = S.skinned || (sz.y > sz.x * 1.2 && sz.y > sz.z * 1.6) ? 'character' : 'prop';
    // Characters take the profile's height; things with no set height keep their own.
    $('o-height').value = kindOf().height || Math.max(0.05, +sz.y.toFixed(2));
    for (const id of ['s-look', 's-remesh', 's-paint', 's-rig', 's-mats', 's-clips', 's-simp', 's-export']) $(id).classList.remove('off');
    S.remeshUndo = null;
    $('b-remesh-undo').disabled = true;
    $('o-rm-target').value = Math.min(kindOf().tris || 8000, triCount(root));
    renderRemeshDetail();
    $('b-anim').disabled = !S.skinned;
    $('o-simp').value = Math.min(kindOf().tris || 8000, triCount(root));
    renderSimp();
    rig.onModel();
    renderAll(true);
    weights.render();
    const tris = triCount(root);
    toast(`Opened ${f.name}: ${tris.toLocaleString()} triangles${tris > 30000 ? '. Start with 3 · Fewer triangles.' : ''}`, tris > 30000 ? 4 : 2);
  } catch (err) {
    console.error(err);
    toast(`Couldn't open that file: ${err.message || err}`, 4);
  }
});

// ------------------------------------------------------------------ preview
function currentDef(raw = false) {
  return {
    kind: $('o-kind').value,
    height: +$('o-height').value || undefined,
    facing: $('o-facing').value,
    teamMaterials: ['team'],
    glowMaterials: ['glow'],
    outline: raw ? false : undefined,
  };
}

let previewMeshes = new Map();   // labId -> mesh in the preview
let previewHeight = 1.85;
function rebuildPreview(reframe = false) {
  if (weights && weights.on) weights.exit(true);   // its view is tied to this preview
  if (preview) { scene.remove(preview); preview = null; }
  previewMeshes = new Map();
  PAINT.world.clear();
  if (mixer) { mixer.stopAllAction(); mixer = null; }
  if (!S.root) return;
  const clone = SkeletonUtils.clone(S.root);
  previewRoot = clone;
  const toon = $('o-toon').checked;
  let prepared;
  if (toon) {
    prepared = prepareModel({ scene: clone, animations: S.clips }, currentDef());
    // Team parts in the profile's team colour.
    prepared.scene.traverse((o) => { if (o.isMesh && o.material && o.material.userData && o.material.userData.team) { o.material = o.material.clone(); o.material.color.setHex(teamHex()); } });
  } else {
    // Original materials, just sized and turned.
    const def = currentDef(true);
    const wrap = new THREE.Group();
    wrap.add(clone);
    clone.rotation.y = def.facing === '+z' ? Math.PI : def.facing === '+x' ? Math.PI / 2 : def.facing === '-x' ? -Math.PI / 2 : 0;
    clone.updateMatrixWorld(true);
    if (def.height) {
      const b = new THREE.Box3().setFromObject(clone);
      clone.scale.multiplyScalar(def.height / Math.max(0.01, b.max.y - b.min.y));
      clone.updateMatrixWorld(true);
    }
    const b2 = new THREE.Box3().setFromObject(clone);
    clone.position.y -= b2.min.y;
    prepared = { scene: wrap };
  }
  preview = prepared.scene;
  scene.add(preview);
  preview.traverse((o) => { if (o.isMesh && !o.userData.isOutline && o.userData.labId != null) previewMeshes.set(o.userData.labId, o); });
  preview.updateMatrixWorld(true);
  const pb = new THREE.Box3().setFromObject(preview);
  previewHeight = isFinite(pb.max.y) ? Math.max(0.05, pb.max.y - pb.min.y, pb.max.x - pb.min.x, pb.max.z - pb.min.z) : 1.85;
  mixer = new THREE.AnimationMixer(clone);
  if (playing && S.clips.includes(playing) && !PAINT.on) play(playing);
  if (reframe) frame();
  pole.visible = $('o-kind').value === 'character';
  if (rig) rig.attach(clone);
  updateStats();
}

function frame() {
  if (!preview) return;
  const b = new THREE.Box3().setFromObject(preview);
  const h = Math.max(0.2, b.max.y - b.min.y);
  controls.target.set(0, h * 0.5, 0);
  const d = h * 2.4 + 1;
  camera.position.set(d * 0.55, h * 0.8, -d * 0.8);
  camera.near = Math.max(0.01, h / 100);
  camera.far = Math.max(100, d * 30);
  camera.updateProjectionMatrix();
  pole.visible = $('o-kind').value === 'character';
}

function updateStats() {
  let tris = 0, meshes = 0;
  S.root.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  const bones = bonesOf(S.root).length;
  const budget = kindOf().tris || 8000;
  $('stat').textContent = `${S.name}\n${Math.round(tris).toLocaleString()} triangles${tris > budget ? ` (over the ${budget.toLocaleString()} budget)` : ''}\n${meshes} meshes · ${bones} bones · ${S.clips.length} clips`;
}

function play(clip) {
  if (!mixer) return;
  mixer.stopAllAction();
  playing = clip;
  if (!clip) { $('playbar').classList.add('hidden'); return; }
  mixer.clipAction(clip).reset().play();
  $('pb-name').textContent = clip.name;
  $('playbar').classList.remove('hidden');
}
$('pb-stop').onclick = () => play(null);

$('o-toon').addEventListener('change', () => { renderAll(); });
for (const id of ['o-height', 'o-facing', 'o-kind']) $(id).addEventListener('change', () => { if (rig) rig.onGeometryChanged(); renderAll(true); renderSimp(); });

// ------------------------------------------------------------------ materials
function materialsOf(root) {
  const set = new Set();
  root.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m && set.add(m)); });
  return [...set];
}
const roleOf = (m) => (/glow/i.test(m.name || '') ? 'glow' : /team/i.test(m.name || '') ? 'team' : 'normal');
function setRole(m, role) {
  const sl = m.userData && m.userData.paintSlot;
  if (sl && PAINT.slots[sl]) { PAINT.slots[sl].role = role === 'normal' ? 'toon' : role; refreshSlot(sl); return; }
  const base = (m.name || 'material').replace(/^(team|glow)[_\- ]*/i, '').replace(/[_\- ]*(team|glow)$/i, '') || 'material';
  m.name = role === 'normal' ? base : `${role}_${base}`;
}
function renderMaterials() {
  const box = $('mats');
  box.innerHTML = '';
  const mats = materialsOf(S.root);
  if (!mats.length) { box.innerHTML = '<span class="hint">No materials.</span>'; return; }
  mats.sort((a, b) => ((a.userData.paintSlot ? 1 : 0) - (b.userData.paintSlot ? 1 : 0)));
  for (const m of mats) {
    const row = document.createElement('div');
    row.className = 'item';
    const sw = document.createElement('span');
    sw.style.cssText = `width:16px;height:16px;border-radius:4px;border:2px solid #10141c;background:#${m.color ? m.color.getHexString() : 'ffffff'};flex:0 0 auto`;
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = m.name || '(unnamed)';
    row.append(sw, nm);
    for (const role of ['normal', 'team', 'glow']) {
      const b = document.createElement('button');
      b.className = `chip sm ${role} ${roleOf(m) === role ? 'on' : ''}`;
      b.textContent = role === 'normal' ? 'Toon' : role === 'team' ? 'Team' : 'Glow';
      b.onclick = () => { setRole(m, role); renderAll(); };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

// ------------------------------------------------------------------ paint parts
// Tap or drag on the model to give its triangles a colour. Each colour becomes a
// material (team_… and glow_… names mark the roles), so the exported GLB has
// one primitive per colour.
const PAINT = {
  on: false,
  tool: 'brush',                  // brush | fill | piece
  cur: 1,                         // current slot (0 = original material)
  slots: [null],                  // slot -> { name, color, role: toon|team|glow }
  mats: new Map(),                // slot -> exported material
  conv: new Map(),                // material -> preview material
  states: new Map(),              // labId -> paint state
  world: new Map(),               // labId -> { C, N } world centres and normals for the brush
  undo: [],
};
const DEFAULT_SLOTS = [
  { name: 'armor', color: '#2f7bf6', role: 'team' },
  { name: 'trim', color: '#eef1f5', role: 'toon' },
  { name: 'suit', color: '#3b404b', role: 'toon' },
  { name: 'metal', color: '#8a94a3', role: 'toon' },
  { name: 'visor', color: '#8fe9ff', role: 'glow' },
  { name: 'accent', color: '#ff8a3d', role: 'toon' },
];
const TOOLS = [['brush', 'Brush'], ['fill', 'Fill area'], ['piece', 'Whole piece']];

function tagMeshes(root) {
  S.meshes = new Map();
  const seenGeo = new Set();
  let n = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    // Two meshes sharing one geometry can't be painted apart, so give each its own.
    if (seenGeo.has(o.geometry)) o.geometry = o.geometry.clone();
    seenGeo.add(o.geometry);
    o.userData.labId = ++n;
    S.meshes.set(n, o);
  });
}
function resetPaint(keepSlots = false) {
  PAINT.states.clear();
  PAINT.world.clear();
  PAINT.undo = [];
  if (!keepSlots) {
    PAINT.slots = [null, ...DEFAULT_SLOTS.map((x) => ({ ...x }))];
    PAINT.mats.clear();
    PAINT.cur = 1;
  }
  PAINT.conv.clear();
  renderPaintUI();
}
function stateFor(id) {
  const mesh = S.meshes.get(id);
  if (!mesh) return null;
  let st = PAINT.states.get(id);
  if (st && st.geo === mesh.geometry) return st;
  const g = mesh.geometry, pa = g.attributes.position;
  const P = new Float32Array(pa.count * 3);
  for (let i = 0; i < pa.count; i++) { P[i * 3] = pa.getX(i); P[i * 3 + 1] = pa.getY(i); P[i * 3 + 2] = pa.getZ(i); }
  const origMats = Array.isArray(mesh.material) ? mesh.material.slice() : [mesh.material];
  st = makePaintState(P, g.index ? g.index.array : null, g.groups, origMats.length);
  st.geo = g; st.mesh = mesh; st.id = id; st.origMats = origMats;
  PAINT.states.set(id, st);
  return st;
}
function slotMaterial(sl) {
  const s = PAINT.slots[sl];
  let m = PAINT.mats.get(sl);
  if (!m) { m = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }); m.userData.paintSlot = sl; PAINT.mats.set(sl, m); }
  const base = safeName(s.name, `colour${sl}`).replace(/^(team|glow)_*/i, '') || `colour${sl}`;
  m.name = s.role === 'team' ? `team_${base}` : s.role === 'glow' ? `glow_${base}` : base;
  m.color.set(s.color);
  m.emissive.set(s.role === 'glow' ? s.color : '#000000');
  return m;
}
function previewMat(m) {
  if (!$('o-toon').checked) return m;
  let out = PAINT.conv.get(m);
  if (out) return out;
  if (/glow/i.test(m.name || '')) {
    const c = m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0 ? m.emissive : (m.color || new THREE.Color(0x8fe9ff));
    out = new THREE.MeshBasicMaterial({ color: c.clone(), map: m.emissiveMap || m.map || null });
  } else {
    out = toonMaterial({ color: m.color ? m.color.clone() : new THREE.Color(0xffffff), map: m.map || null, vertexColors: !!m.vertexColors });
    if (/team/i.test(m.name || '')) out.color.setHex(teamHex());
  }
  PAINT.conv.set(m, out);
  return out;
}
// Write a mesh's paint into its geometry (index order + groups) and materials.
function applyPaint(st) {
  const { index, groups } = bakeOrder(st);
  const g = st.mesh.geometry;
  g.setIndex(new THREE.BufferAttribute(st.V > 65535 ? index : new Uint16Array(index), 1));
  g.clearGroups();
  const mats = [];
  for (const gr of groups) { g.addGroup(gr.start, gr.count, mats.length); mats.push(gr.slot ? slotMaterial(gr.slot) : st.origMats[gr.orig]); }
  st.mesh.material = mats;
  const pm = previewMeshes.get(st.id);
  if (pm) pm.material = mats.map(previewMat);
}
function snapshot() { return new Map([...PAINT.states].map(([id, st]) => [id, st.slot.slice()])); }
function pushUndo(snap) { PAINT.undo.push(snap); if (PAINT.undo.length > 40) PAINT.undo.shift(); renderPaintUI(); }
function undoPaint() {
  const snap = PAINT.undo.pop();
  if (!snap) return;
  for (const [id, st] of PAINT.states) {
    const old = snap.get(id);
    if (old) st.slot.set(old); else st.slot.fill(0);
    applyPaint(st);
  }
  afterPaint();
  renderPaintUI();
}
function afterPaint() { renderMaterials(); }

// World-space centres and normals of a mesh's triangles, for the brush.
function worldTris(id) {
  let w = PAINT.world.get(id);
  if (w) return w;
  const st = stateFor(id), pm = previewMeshes.get(id);
  if (!st || !pm) return null;
  const v = new THREE.Vector3();
  const W = new Float32Array(st.V * 3);
  for (let i = 0; i < st.V; i++) {
    if (pm.getVertexPosition) pm.getVertexPosition(i, v); else v.fromBufferAttribute(pm.geometry.attributes.position, i);
    v.applyMatrix4(pm.matrixWorld);
    W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z;
  }
  const C = new Float32Array(st.T * 3), N = new Float32Array(st.T * 3);
  for (let t = 0; t < st.T; t++) {
    const a = st.tri[t * 3] * 3, b = st.tri[t * 3 + 1] * 3, c = st.tri[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) C[t * 3 + k] = (W[a + k] + W[b + k] + W[c + k]) / 3;
    const ux = W[b] - W[a], uy = W[b + 1] - W[a + 1], uz = W[b + 2] - W[a + 2];
    const vx = W[c] - W[a], vy = W[c + 1] - W[a + 1], vz = W[c + 2] - W[a + 2];
    N[t * 3] = uy * vz - uz * vy; N[t * 3 + 1] = uz * vx - ux * vz; N[t * 3 + 2] = ux * vy - uy * vx;
  }
  w = { C, N, T: st.T };
  PAINT.world.set(id, w);
  return w;
}

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function hitAt(clientX, clientY) {
  if (!previewMeshes.size) return null;
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects([...previewMeshes.values()], false);
  for (const h of hits) if (h.object.userData.labId != null && h.faceIndex != null) return h;
  return null;
}
// Paint at a screen point with the current tool. Returns how many triangles changed.
function paintTris(clientX, clientY) {
  const h = hitAt(clientX, clientY);
  if (!h) return 0;
  const id = h.object.userData.labId;
  const st = stateFor(id);
  if (!st) return 0;
  const t0 = st.order[h.faceIndex];
  let changed = 0;
  if (PAINT.tool === 'brush') {
    const r = previewHeight * (+$('o-brush').value / 100) * 0.5;
    for (const mid of previewMeshes.keys()) {
      const w = worldTris(mid);
      const s2 = stateFor(mid);
      if (!w || !s2) continue;
      const tris = brushTris(w.C, w.N, w.T, h.point.x, h.point.y, h.point.z, r, camera.position);
      if (mid === id && !tris.includes(t0)) tris.push(t0);
      const n = setSlot(s2, tris, PAINT.cur);
      if (n) { applyPaint(s2); changed += n; }
    }
  } else {
    const tris = floodTris(st, t0, PAINT.tool === 'piece' ? 180 : +$('o-edge').value);
    changed = setSlot(st, tris, PAINT.cur);
    if (changed) applyPaint(st);
  }
  return changed;
}
function paintEverything(slot) {
  const snap = snapshot();
  let n = 0;
  for (const id of S.meshes.keys()) {
    const st = stateFor(id);
    if (!st) continue;
    const c = setSlot(st, Array.from({ length: st.T }, (_, i) => i), slot);
    if (c) { applyPaint(st); n += c; }
  }
  if (n) { // the snapshot was taken before every state existed; fill the gaps with "unpainted"
    for (const [id, st] of PAINT.states) if (!snap.has(id)) snap.set(id, new Uint16Array(st.T));
    pushUndo(snap); afterPaint();
  }
}

// Pointer handling: one pointer paints; a second one cancels the stroke so the
// two-finger turn and zoom can take over.
const pointers = new Set();
let stroke = null, pending = null;
canvas.addEventListener('pointerdown', (e) => {
  pointers.add(e.pointerId);
  if (!PAINT.on) return;
  if (pointers.size > 1) { cancelStroke(); return; }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  for (const id of previewMeshes.keys()) stateFor(id);
  stroke = { id: e.pointerId, snap: snapshot(), changed: 0 };
  stroke.changed += paintTris(e.clientX, e.clientY);
});
canvas.addEventListener('pointermove', (e) => {
  if (!stroke || e.pointerId !== stroke.id || PAINT.tool !== 'brush') return;
  if (!pending) requestAnimationFrame(() => { if (stroke && pending) stroke.changed += paintTris(pending.x, pending.y); pending = null; });
  pending = { x: e.clientX, y: e.clientY };
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (!stroke || e.pointerId !== stroke.id) return;
  if (stroke.changed) { pushUndo(stroke.snap); afterPaint(); }
  stroke = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('contextmenu', (e) => { if (PAINT.on) e.preventDefault(); });
function cancelStroke() {
  if (!stroke) return;
  if (stroke.changed) {
    for (const [id, st] of PAINT.states) { const old = stroke.snap.get(id); if (old) st.slot.set(old); else st.slot.fill(0); applyPaint(st); }
  }
  stroke = null; pending = null;
}

function setPaintMode(on) {
  if (on && weights && weights.on) weights.exit(true);
  PAINT.on = on;
  if (on) {
    play(null);
    rebuildPreview(false);   // fresh rest pose to paint on
    controls.touches.ONE = null;
    controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    controls.mouseButtons.LEFT = null;
    controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
  } else {
    cancelStroke();
    controls.touches.ONE = THREE.TOUCH.ROTATE;
    controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    if (S.root) renderAll();  // rebuild outlines around the new colours
  }
  renderPaintUI();
}

function renderPaintUI() {
  const on = PAINT.on;
  $('b-paint').textContent = on ? 'DONE PAINTING' : 'START PAINTING';
  $('paintbar').classList.toggle('hidden', !on);
  $('b-undo').disabled = !PAINT.undo.length;
  $('pbar-undo').disabled = !PAINT.undo.length;
  // tools
  const tb = $('tools');
  tb.innerHTML = '';
  for (const [k, label] of TOOLS) {
    const b = document.createElement('button');
    b.className = `chip ${PAINT.tool === k ? 'on' : ''}`;
    b.textContent = label;
    b.onclick = () => { PAINT.tool = k; renderPaintUI(); };
    tb.appendChild(b);
  }
  $('r-brush').style.display = PAINT.tool === 'brush' ? '' : 'none';
  $('r-edge').style.display = PAINT.tool === 'fill' ? '' : 'none';
  // swatches
  const sw = $('swatches');
  sw.innerHTML = '';
  PAINT.slots.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = `swatch ${PAINT.cur === i ? 'on' : ''} ${i === 0 ? 'erase' : ''}`;
    b.title = i === 0 ? 'Original (erase paint)' : s.name;
    if (i) b.style.background = s.color;
    if (i === 0) b.textContent = '⌫';
    else if (s.role !== 'toon') b.innerHTML = `<span class="tag">${s.role === 'team' ? 'T' : 'G'}</span>`;
    b.onclick = () => { PAINT.cur = i; renderPaintUI(); };
    sw.appendChild(b);
  });
  // editor for the current colour
  const ed = $('slot-edit');
  ed.innerHTML = '';
  const s = PAINT.slots[PAINT.cur];
  if (!s) {
    ed.innerHTML = '<span class="nm">Eraser: puts back the original material.</span>';
  } else {
    const nm = document.createElement('input');
    nm.type = 'text'; nm.value = s.name; nm.maxLength = 24;
    nm.onchange = () => { s.name = nm.value.trim() || `colour${PAINT.cur}`; refreshSlot(PAINT.cur); };
    const col = document.createElement('input');
    col.type = 'color'; col.value = s.color;
    col.oninput = () => { s.color = col.value; refreshSlot(PAINT.cur, true); };
    col.onchange = () => refreshSlot(PAINT.cur);
    ed.append(nm, col);
    for (const [role, label] of [['toon', 'Toon'], ['team', 'Team'], ['glow', 'Glow']]) {
      const b = document.createElement('button');
      b.className = `chip sm ${role === 'toon' ? '' : role} ${s.role === role ? 'on' : ''}`;
      b.textContent = label;
      b.onclick = () => { s.role = role; refreshSlot(PAINT.cur); };
      ed.appendChild(b);
    }
  }
  const cur = PAINT.slots[PAINT.cur];
  $('pbar-sw').style.background = cur ? cur.color : 'repeating-linear-gradient(45deg,#fff 0 4px,#d9d4c6 4px 8px)';
  $('pbar-t').textContent = `${TOOLS.find((x) => x[0] === PAINT.tool)[1]} · ${cur ? cur.name : 'eraser'}`;
}
// A colour's name, colour or role changed: update its material everywhere.
function refreshSlot(sl, light = false) {
  const m = PAINT.mats.get(sl);
  if (m) {
    slotMaterial(sl);
    const old = PAINT.conv.get(m);
    PAINT.conv.delete(m);
    if (old) old.dispose();
    for (const st of PAINT.states.values()) {
      const pm = previewMeshes.get(st.id);
      if (pm && Array.isArray(st.mesh.material)) pm.material = st.mesh.material.map(previewMat);
    }
  }
  if (!light) { renderPaintUI(); renderMaterials(); }
  else { $('pbar-sw').style.background = PAINT.slots[sl].color; }
}

$('b-paint').onclick = () => setPaintMode(!PAINT.on);
$('pbar-done').onclick = () => setPaintMode(false);
$('b-undo').onclick = undoPaint;
$('pbar-undo').onclick = undoPaint;
$('b-fillall').onclick = () => { if (PAINT.cur) paintEverything(PAINT.cur); else toast('Pick a colour first (the eraser is selected).'); };
$('b-clearpaint').onclick = () => paintEverything(0);
$('b-addcol').onclick = () => {
  const hue = Math.floor(Math.random() * 360);
  const c = new THREE.Color().setHSL(hue / 360, 0.6, 0.55);
  PAINT.slots.push({ name: `colour${PAINT.slots.length}`, color: `#${c.getHexString()}`, role: 'toon' });
  PAINT.cur = PAINT.slots.length - 1;
  renderPaintUI();
};
$('o-brush').addEventListener('input', (e) => { $('o-brush-v').textContent = `${e.target.value}%`; });
$('o-edge').addEventListener('input', (e) => { $('o-edge-v').textContent = `${e.target.value}°`; });
resetPaint();

// ------------------------------------------------------------------ clips
// Give unnamed clips the profile's names where the match is clear.
function guessGameNames() {
  const used = new Set([...S.game.values()].filter(Boolean));
  const free = S.clips.filter((c) => !S.game.get(c));
  for (const [i, g] of PF.bestPicks(free.map((c) => c.name), P, used)) S.game.set(free[i], g);
}
function renderClips() {
  const box = $('clips');
  box.innerHTML = '';
  if (!S.clips.length) {
    box.innerHTML = `<span class="hint">${S.skinned ? 'No animations yet. Use ADD ANIMATIONS to bring some in from another rigged file.' : 'Still models don\'t need animations.'}</span>`;
    return;
  }
  for (const c of S.clips) {
    const row = document.createElement('div');
    row.className = 'item';
    const pb = document.createElement('button');
    pb.className = 'sm';
    pb.textContent = playing === c ? '■' : '▶';
    pb.onclick = () => { play(playing === c ? null : c); renderClips(); };
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.innerHTML = `${esc(c.name)} <small>${c.duration.toFixed(1)}s</small>`;
    const sel = document.createElement('select');
    const names = P.clips.map((x) => x.name);
    const cur = S.game.get(c) || '';
    if (cur && !names.includes(cur)) names.push(cur);   // a name from another profile stays visible
    sel.innerHTML = `<option value="">—</option>${names.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}`;
    sel.value = S.game.get(c) || '';
    sel.onchange = () => {
      // One clip per name.
      for (const [k, v] of S.game) if (v === sel.value && k !== c) S.game.set(k, '');
      S.game.set(c, sel.value);
      renderClips();
    };
    const del = document.createElement('button');
    del.className = 'sm';
    del.textContent = '✕';
    del.onclick = () => { S.clips = S.clips.filter((k) => k !== c); S.game.delete(c); if (playing === c) play(null); renderAll(); };
    row.append(pb, nm, sel, del);
    box.appendChild(row);
  }
}

// ------------------------------------------------------------------ add animations
// From the rig template (copied straight across) or any other rigged file
// (copied if it shares the skeleton, retargeted if not).
function openPicker(label, src) {
  const box = $('retarget');
  if (!S.root || !S.skinned) { toast('Give the model a skeleton first (6 · Auto-rig).'); return; }
  if (!src.clips.length) { toast('That file has no animations.'); return; }
  const direct = rig.canCopyDirect(src.root);
  let pairs = null;
  if (!direct) {
    pairs = autoMap(bonesOf(S.root), bonesOf(src.root));
    if (pairs.size < 6) { toast(`Only ${pairs.size} bones matched by name, so these skeletons are too different to copy between.`, 4); return; }
  }
  box.innerHTML = `<b>${esc(label)}</b>: ${src.clips.length} clips, ${direct ? 'same skeleton (copied exactly)' : `${pairs.size} bones matched (retargeted)`}.
    The likely clips for ${esc(P.name)} are ticked. <div class="row"><button id="pick-go" class="primary">IMPORT SELECTED</button><button id="pick-all">ALL</button><button id="pick-none">NONE</button><button id="pick-close">CLOSE</button></div><div class="list" id="pick"></div>`;
  const pick = $('pick');
  const taken = new Set([...S.game.values()].filter(Boolean));
  const picks = PF.bestPicks(src.clips.map((c) => c.name), P, taken);
  src.clips.forEach((c, i) => {
    const g = picks.get(i) || PF.guessClip(c.name, P).clip;
    const row = document.createElement('label');
    row.className = 'item';
    row.innerHTML = `<input type="checkbox" data-i="${i}" ${picks.has(i) ? 'checked' : ''}><span class="nm">${esc(c.name)} <small>${c.duration.toFixed(1)}s${g ? ` · ${g}` : ''}</small></span>`;
    pick.appendChild(row);
  });
  $('pick-all').onclick = () => pick.querySelectorAll('input').forEach((i) => { i.checked = true; });
  $('pick-none').onclick = () => pick.querySelectorAll('input').forEach((i) => { i.checked = false; });
  $('pick-close').onclick = () => { box.innerHTML = ''; };
  $('pick-go').onclick = async () => {
    const chosen = [...pick.querySelectorAll('input:checked')].map((i) => src.clips[+i.dataset.i]);
    if (!chosen.length) { toast('Tick at least one clip.'); return; }
    play(null);
    const inPlace = $('o-inplace').checked;
    let n = 0;
    for (const c of chosen) {
      try {
        const out = direct ? rig.copyClip(c, { inPlace })
          : rig.withTemplateRest(() => retargetClip(src.root, c, S.root, { pairs, inPlace }));
        S.clips.push(out);
        S.game.set(out, '');
        n++;
      } catch (err) { log(`${c.name}: ${err.message}`); }
      await new Promise((r) => setTimeout(r, 0));   // keep the page responsive
    }
    guessGameNames();
    box.innerHTML = `Imported ${n} clip${n === 1 ? '' : 's'} from ${esc(label)}.${direct ? '' : ' If arms look rotated, the two characters\' rest poses differ (T-pose vs A-pose).'}`;
    renderAll();
    toast(`Added ${n} animations`);
  };
  $('s-clips').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('f-anim').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f || !S.root) return;
  try {
    toast('Reading animations…');
    const src = await parseFile(f);
    openPicker(f.name, src);
  } catch (err) {
    console.error(err);
    toast(err.message || String(err), 4);
  }
});

// ------------------------------------------------------------------ fewer triangles
// Keeps every surviving vertex as it was (UVs, normals, skin weights), so
// textures stay put and rigged models stay rigged.
// A number per vertex for "is this the same corner": UV, skin and colour (not
// normals: flat-shaded exports give each triangle its own normal).
function wedgeKeys(g) {
  const V = g.attributes.position.count;
  const key = new Uint32Array(V);
  const parts = ['uv', 'skinIndex', 'skinWeight', 'color'].map((n) => g.attributes[n]).filter(Boolean);
  for (let v = 0; v < V; v++) {
    let h = 2166136261;
    for (const a of parts) for (let c = 0; c < a.itemSize; c++) {
      const x = Math.round(a.getComponent ? a.getComponent(v, c) * 4096 : [a.getX, a.getY, a.getZ, a.getW][c].call(a, v) * 4096);
      h = Math.imul(h ^ (x & 0xffff), 16777619); h = Math.imul(h ^ (x >>> 16), 16777619);
    }
    key[v] = h >>> 0;
  }
  // Do corners at one spot disagree about their normal? (Then smooth them after.)
  let normalsDiffer = false;
  const n = g.attributes.normal, p = g.attributes.position;
  if (n) {
    const seen = new Map();
    for (let v = 0; v < V && !normalsDiffer; v++) {
      const k = `${p.getX(v)},${p.getY(v)},${p.getZ(v)},${key[v]}`;
      const o = seen.get(k);
      if (o === undefined) seen.set(k, v);
      else if (n.getX(v) * n.getX(o) + n.getY(v) * n.getY(o) + n.getZ(v) * n.getZ(o) < 0.98) normalsDiffer = true;
    }
  }
  return { key, normalsDiffer };
}
// Smooth normals shared by every corner at the same spot.
function smoothNormals(g) {
  const p = g.attributes.position, n = g.attributes.normal, ix = g.index;
  const acc = new Map(), keyOf = (i) => `${p.getX(i)},${p.getY(i)},${p.getZ(i)}`;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const T = ix ? ix.count / 3 : p.count / 3;
  for (let t = 0; t < T; t++) {
    const i0 = ix ? ix.getX(t * 3) : t * 3, i1 = ix ? ix.getX(t * 3 + 1) : t * 3 + 1, i2 = ix ? ix.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(p, i0); b.fromBufferAttribute(p, i1); c.fromBufferAttribute(p, i2);
    const f = b.sub(a).cross(c.sub(a));   // area-weighted
    for (const i of [i0, i1, i2]) { const k = keyOf(i); const s = acc.get(k) || [0, 0, 0]; s[0] += f.x; s[1] += f.y; s[2] += f.z; acc.set(k, s); }
  }
  for (let i = 0; i < p.count; i++) {
    const s = acc.get(keyOf(i));
    if (!s) continue;
    const l = Math.hypot(s[0], s[1], s[2]) || 1;
    n.setXYZ(i, s[0] / l, s[1] / l, s[2] / l);
  }
  n.needsUpdate = true;
}
function renderSimp() {
  const box = $('simp-presets');
  box.innerHTML = '';
  const presets = Object.values(P.kinds).filter((k) => k.tris).map((k) => [k.label, k.tris]);
  for (const [k, n] of [...presets, ['Half', -0.5]]) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = n > 0 ? `${k} ${+(n / 1000).toFixed(1)}k` : k;
    b.onclick = () => { $('o-simp').value = n > 0 ? n : Math.max(100, Math.round((S.root ? triCount(S.root) : 0) * -n)); };
    box.appendChild(b);
  }
}
$('b-simp').onclick = async () => {
  if (!S.root) return;
  const total = triCount(S.root);
  const target = Math.max(100, +$('o-simp').value || 0);
  if (target >= total) { toast(`It already has ${total.toLocaleString()} triangles.`); return; }
  if (PAINT.on) setPaintMode(false);
  play(null);
  $('b-simp').disabled = true;
  try {
    const meshes = [];
    S.root.traverse((o) => { if (o.isMesh && !o.userData.isOutline && o.geometry.attributes.position) meshes.push(o); });
    const t0 = performance.now();
    for (const o of meshes) {
      const g = o.geometry, pa = g.attributes.position, V = pa.count;
      const index = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: V }, (_, i) => i);
      const T = index.length / 3;
      const want = Math.max(4, Math.round((target * T) / total));
      if (want >= T) continue;
      const P = new Float32Array(V * 3);
      for (let i = 0; i < V; i++) { P[i * 3] = pa.getX(i); P[i * 3 + 1] = pa.getY(i); P[i * 3 + 2] = pa.getZ(i); }
      // Corners at the same spot with the same UV, skin and colour count as one,
      // so models whose triangles carry their own corners still reduce.
      const { key, normalsDiffer } = wedgeKeys(g);
      const r = await simplifyMesh(P, index, want, { wedgeKey: key, onProgress: (n) => toast(`Reducing… ${n.toLocaleString()} triangles`, 3) });
      // Material groups: which group each surviving triangle came from.
      const groupOf = new Int32Array(T).fill(0);
      g.groups.forEach((gr, gi) => { for (let t = Math.floor(gr.start / 3); t < Math.min(T, Math.floor((gr.start + gr.count) / 3)); t++) groupOf[t] = gi; });
      const order = Array.from(r.tris.keys()).sort((a, b) => groupOf[r.tris[a]] - groupOf[r.tris[b]] || a - b);
      const sorted = new Uint32Array(order.length * 3);
      order.forEach((k, i) => { sorted[i * 3] = r.index[k * 3]; sorted[i * 3 + 1] = r.index[k * 3 + 1]; sorted[i * 3 + 2] = r.index[k * 3 + 2]; });
      const { index: ix, keep } = compactVertices(sorted, V);
      const ng = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(g.attributes)) {
        const n = attr.itemSize, Arr = attr.array.constructor;
        const out = new Arr(keep.length * n);
        if (attr.isInterleavedBufferAttribute) {
          const d = attr.data;
          for (let i = 0; i < keep.length; i++) for (let c = 0; c < n; c++) out[i * n + c] = d.array[keep[i] * d.stride + attr.offset + c];
        } else {
          const src = attr.array;
          for (let i = 0; i < keep.length; i++) for (let c = 0; c < n; c++) out[i * n + c] = src[keep[i] * n + c];
        }
        ng.setAttribute(name, new THREE.BufferAttribute(out, n, attr.normalized));
      }
      ng.setIndex(new THREE.BufferAttribute(keep.length > 65535 ? ix : new Uint16Array(ix), 1));
      if (g.groups.length) {
        let start = 0;
        for (let gi = 0; gi < g.groups.length; gi++) {
          let cnt = 0;
          for (const k of order) if (groupOf[r.tris[k]] === gi) cnt++;
          if (cnt) ng.addGroup(start * 3, cnt * 3, g.groups[gi].materialIndex);
          start += cnt;
        }
      }
      if (normalsDiffer && ng.attributes.normal) smoothNormals(ng);
      ng.computeBoundingBox(); ng.computeBoundingSphere();
      o.geometry = ng;
      if (o.isSkinnedMesh) { o.boundingBox = null; o.boundingSphere = null; }
    }
    resetPaint(true);
    if (rig) rig.onGeometryChanged();
    renderAll();
    const now = triCount(S.root);
    toast(now > target * 1.25
      ? `Stopped at ${now.toLocaleString()} triangles: the rest is locked (open edges or many separate pieces). Try 3 · Retopology first.`
      : `Now ${now.toLocaleString()} triangles (${((performance.now() - t0) / 1000).toFixed(1)} s)`, 4);
  } catch (err) {
    console.error(err);
    toast(`Reducing failed: ${err.message || err}`, 4);
  } finally {
    $('b-simp').disabled = false;
  }
};

// ------------------------------------------------------------------ classes
function renderClasses() {
  const box = $('classes');
  box.innerHTML = '';
  const show = $('o-kind').value === 'character' && P.classes.length > 0;
  box.style.display = show ? '' : 'none';
  $('classes-hint').style.display = show ? '' : 'none';
  for (const c of P.classes) {
    const b = document.createElement('button');
    b.className = `chip ${S.classes.has(c) ? 'on' : ''}`;
    b.textContent = c[0].toUpperCase() + c.slice(1);
    b.onclick = () => { if (S.classes.has(c)) S.classes.delete(c); else S.classes.add(c); renderClasses(); renderManifest(); };
    box.appendChild(b);
  }
}

// ------------------------------------------------------------------ export
function exportClips() {
  const seen = new Set();
  return S.clips.map((c) => {
    let name = S.game.get(c) || c.name || 'clip';
    while (seen.has(name)) name = `${name}_2`;
    seen.add(name);
    const out = c.clone();
    out.name = name;
    return out;
  });
}
function manifestEntry() {
  const name = ($('o-name').value || 'model').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
  return PF.manifestEntry(P, {
    name, kind: $('o-kind').value, height: +$('o-height').value || 0, facing: $('o-facing').value,
    classes: [...S.classes].filter((c) => P.classes.includes(c)), clips: exportClips().map((c) => c.name),
  });
}
function renderManifest() {
  if (!S.root) return;
  const out = $('manifest-out');
  out.textContent = JSON.stringify(manifestEntry(), null, 2).replace(/^\{\n|\n\}$/g, '');
  out.style.display = 'block';
}
$('o-name').addEventListener('input', renderManifest);
$('b-manifest').onclick = async () => {
  renderManifest();
  try { await navigator.clipboard.writeText($('manifest-out').textContent); toast(`Copied. ${P.manifest.hint || ''}`, 3); }
  catch { toast('Select the text below and copy it.'); }
};
$('b-export').onclick = async () => {
  if (!S.root) return;
  try {
    play(null);
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    // Textures: game-sized, and only what a toon look uses (put back afterwards).
    const size = +$('o-texsize').value || Infinity;
    const lean = $('o-texlean').checked;
    const undo = [];
    for (const m of materialsOf(S.root)) {
      if (lean) {
        for (const k of ['normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'displacementMap']) if (m[k]) { undo.push([m, k, m[k]]); m[k] = null; }
        if (m.metalness !== undefined) { undo.push([m, 'metalness', m.metalness], [m, 'roughness', m.roughness]); m.metalness = 0; m.roughness = 1; }
      }
      // Colour maps without see-through parts are much smaller as JPEG.
      if (m.map && !m.transparent && !m.alphaTest) { undo.push([m.map.userData, 'mimeType', m.map.userData.mimeType]); m.map.userData.mimeType = 'image/jpeg'; }
    }
    let glb;
    try {
      glb = await new Promise((res, rej) => new GLTFExporter().parse(S.root, res, rej, { binary: true, animations: exportClips(), onlyVisible: false, maxTextureSize: size }));
    } finally {
      for (const [o, k, v] of undo.reverse()) o[k] = v;
    }
    const name = ($('o-name').value || 'model').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    const file = new File([glb], `${name}.glb`, { type: 'model/gltf-binary' });
    renderManifest();
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: `${name}.glb` }); return; }
    } catch (err) { if (err && err.name === 'AbortError') return; }
    download(file);
    toast(`Saved ${name}.glb (${(glb.byteLength / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error(err);
    toast(`Export failed: ${err.message || err}`, 4);
  }
};

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
}

// ------------------------------------------------------------------ export OBJ + MTL
// For other apps (Blockbench, Wax, printers). Uses the model's own size and
// facing, not the preview's. Each colour run becomes its own object.
const srgb = (c) => { const h = c ? c.getHexString() : 'cccccc'; return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
async function texturePNG(tex) {
  const img = tex && tex.image;
  const w = img && (img.naturalWidth || img.width), h = img && (img.naturalHeight || img.height);
  if (!w || !h) return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0);
  return await new Promise((res) => c.toBlob(res, 'image/png'));
}
function objParts() {
  S.root.updateMatrixWorld(true);
  const parts = [], mats = [], matName = new Map();
  const nameFor = (m) => {
    if (matName.has(m)) return matName.get(m);
    let n = safeName(m.name || `material_${mats.length + 1}`), k = 2;
    while (mats.some((x) => x.name === n)) n = `${safeName(m.name || 'material')}_${k++}`;
    matName.set(m, n);
    mats.push({ name: n, m });
    return n;
  };
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  S.root.traverse((o) => {
    if (!o.isMesh || o.userData.isOutline || !o.geometry.attributes.position) return;
    const g = o.geometry, pa = g.attributes.position, na = g.attributes.normal, ua = g.attributes.uv, V = pa.count;
    const P = new Float32Array(V * 3);
    for (let i = 0; i < V; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(o.matrixWorld); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
    let N = null, UV = null;
    if (na) {
      nm.getNormalMatrix(o.matrixWorld);
      N = new Float32Array(V * 3);
      for (let i = 0; i < V; i++) { v.fromBufferAttribute(na, i).applyMatrix3(nm).normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z; }
    }
    if (ua) { UV = new Float32Array(V * 2); for (let i = 0; i < V; i++) { UV[i * 2] = ua.getX(i); UV[i * 2 + 1] = ua.getY(i); } }
    const idx = g.index ? g.index.array : Uint32Array.from({ length: V }, (_, i) => i);
    const matsOf = Array.isArray(o.material) ? o.material : [o.material];
    const groups = g.groups.length ? g.groups : [{ start: 0, count: idx.length, materialIndex: 0 }];
    // A mirrored transform flips the winding; put it back so faces point out.
    const flip = o.matrixWorld.determinant() < 0;
    for (const gr of groups) {
      const m = matsOf[gr.materialIndex] || matsOf[0];
      if (!m) continue;
      const tris = idx.slice(gr.start, Math.min(idx.length, gr.start + gr.count));
      if (flip) for (let i = 0; i + 2 < tris.length; i += 3) { const t = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = t; }
      const mn = nameFor(m);
      parts.push({ name: `${safeName(o.name, 'mesh')}_${mn}`, mat: mn, P, N, UV, tris });
    }
  });
  return { parts, mats };
}
$('b-obj').onclick = async () => {
  if (!S.root) return;
  try {
    if (PAINT.on) setPaintMode(false);
    play(null);
    toast('Writing OBJ…');
    const name = ($('o-name').value || 'model').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    const { parts, mats } = objParts();
    const files = [];
    const texName = new Map();
    const mtlMats = [];
    for (const { name: n, m } of mats) {
      const glow = /glow/i.test(m.name || '');
      const e = { name: n, kd: srgb(m.color), d: m.transparent ? (m.opacity ?? 1) : 1 };
      if (glow) e.ke = m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0 ? srgb(m.emissive) : e.kd;
      if (m.map) {
        if (!texName.has(m.map)) {
          const blob = await texturePNG(m.map).catch(() => null);
          const fn = blob ? `${name}_${n}.png` : null;
          texName.set(m.map, fn);
          if (blob) files.push(new File([blob], fn, { type: 'image/png' }));
        }
        if (texName.get(m.map)) e.map = texName.get(m.map);
      }
      mtlMats.push(e);
    }
    const { obj, mtl } = buildOBJ({
      mtlFile: `${name}.mtl`, parts, mats: mtlMats, flipV: S.srcKind === 'gltf',
      header: `${name} — exported from the Spires: Dead Overcast Asset Lab`,
    });
    files.unshift(new File([obj], `${name}.obj`, { type: 'text/plain' }), new File([mtl], `${name}.mtl`, { type: 'text/plain' }));
    try {
      if (navigator.canShare && navigator.canShare({ files })) { await navigator.share({ files, title: `${name}.obj` }); return; }
    } catch (err) { if (err && err.name === 'AbortError') return; }
    // No share sheet: one zip with everything in it.
    const { zipSync } = await import('three/addons/libs/fflate.module.js');
    const entries = {};
    for (const fl of files) entries[fl.name] = new Uint8Array(await fl.arrayBuffer());
    download(new File([zipSync(entries)], `${name}_obj.zip`, { type: 'application/zip' }));
    toast(`Saved ${name}_obj.zip (${files.map((x) => x.name).join(', ')})`, 3);
  } catch (err) {
    console.error(err);
    toast(`OBJ export failed: ${err.message || err}`, 4);
  }
};

// ------------------------------------------------------------------ helpers
function renderAll(reframe = false) {
  if (!S.root) return;
  rebuildPreview(reframe);
  renderMaterials();
  renderClips();
  renderClasses();
  renderManifest();
}
let toastT = 0;
function toast(t, secs = 2) {
  const el = $('toast');
  el.textContent = t;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), secs * 1000);
}
function log(t) { $('log').textContent += `${t}\n`; }
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ------------------------------------------------------------------ free animation sources
function renderSources() {
  const box = $('sources');
  box.innerHTML = SOURCES.map((x) => `<div class="src"><b>${esc(x.name)}</b>
    <p>${esc(x.what)}</p>
    ${x.licence ? `<span class="lic ${x.store === 'no' ? 'no' : ''}">${esc(x.licence)}${x.store === 'no' ? ' · not for store games' : ''}</span>` : ''}
    ${x.format ? `<span class="lic fit">${esc(x.format)}</span>` : ''}
    ${x.fit ? `<span class="lic fit">${x.fit === 'copy' ? 'copies exactly onto a Quaternius rig' : 'retargeted'}</span>` : ''}
    ${x.tip ? `<p>${esc(x.tip)}</p>` : ''}
    <p><a href="${esc(x.url)}" target="_blank" rel="noopener">OPEN ↗</a></p></div>`).join('')
    + '<p class="hint">Download on this phone (zips open in the Files app), then ADD ANIMATIONS. Licences can change: check the page, and add a line to your credits.</p>';
}
$('b-sources').onclick = () => { const b = $('sources'); if (b.classList.toggle('hidden') === false && !b.innerHTML) renderSources(); };

// ------------------------------------------------------------------ retopology (voxel remesh)
function modelHeight() {
  if (!S.root) return 1;
  S.root.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(S.root);
  return Math.max(1e-3, b.max.y - b.min.y, b.max.x - b.min.x, b.max.z - b.min.z);
}
const remeshCell = () => modelHeight() / (40 + +$('o-rm-detail').value * 15);
function renderRemeshDetail() {
  if (!S.root) return;
  const cell = remeshCell();
  const h = modelHeight();
  $('o-rm-detail-v').textContent = `${(cell / h * 185).toFixed(1)} cm on a 1.85 m figure`;
}
$('o-rm-detail').addEventListener('input', renderRemeshDetail);
// Everything still (not rigged) in one list, in the model's own space.
function gatherStatic() {
  S.root.updateMatrixWorld(true);
  const inv = S.root.matrixWorld.clone().invert();
  const parts = [];
  S.root.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !o.userData.isOutline && o.geometry.attributes.position) parts.push(o); });
  let nv = 0, nt = 0;
  for (const m of parts) { nv += m.geometry.attributes.position.count; nt += m.geometry.index ? m.geometry.index.count / 3 : m.geometry.attributes.position.count / 3; }
  const P = new Float32Array(nv * 3), I = new Uint32Array(nt * 3), triMesh = new Uint16Array(nt), triLocal = new Uint32Array(nt);
  const v = new THREE.Vector3();
  let vo = 0, to = 0;
  parts.forEach((m, k) => {
    const g = m.geometry, pa = g.attributes.position, rel = inv.clone().multiply(m.matrixWorld);
    for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(rel); P[(vo + i) * 3] = v.x; P[(vo + i) * 3 + 1] = v.y; P[(vo + i) * 3 + 2] = v.z; }
    const n = g.index ? g.index.count / 3 : pa.count / 3;
    for (let t = 0; t < n; t++) {
      for (let c = 0; c < 3; c++) I[(to + t) * 3 + c] = vo + (g.index ? g.index.getX(t * 3 + c) : t * 3 + c);
      triMesh[to + t] = k; triLocal[to + t] = t;
    }
    vo += pa.count; to += n;
  });
  return { parts, P, I, triMesh, triLocal };
}
// The colour of a spot on the original: texture (if any) times material colour.
async function colourSampler(src) {
  const texCache = new Map();
  const pixelsOf = (tex) => {
    if (texCache.has(tex)) return texCache.get(tex);
    let out = null;
    const img = tex && tex.image;
    const w = img && (img.naturalWidth || img.width), h = img && (img.naturalHeight || img.height);
    if (w && h) {
      const s = Math.min(1, 2048 / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.round(w * s); c.height = Math.round(h * s);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, c.width, c.height);
      out = { data: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, flipY: tex.flipY !== false };
    }
    texCache.set(tex, out);
    return out;
  };
  // per part: material per triangle, UVs, base colour (sRGB 0-255)
  const info = src.parts.map((m) => {
    const g = m.geometry, mats = Array.isArray(m.material) ? m.material : [m.material];
    const matOf = (t) => { if (!g.groups.length) return mats[0]; for (const gr of g.groups) if (t * 3 >= gr.start && t * 3 < gr.start + gr.count) return mats[gr.materialIndex] || mats[0]; return mats[0]; };
    return { g, matOf, uv: g.attributes.uv, ix: g.index };
  });
  const base = new Map();
  const baseOf = (m) => { if (!base.has(m)) { const c = m && m.color ? m.color.getHexString() : 'cccccc'; base.set(m, [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16))); } return base.get(m); };
  let coloured = false;
  for (const m of src.parts) for (const mm of (Array.isArray(m.material) ? m.material : [m.material])) if (mm && (mm.map || (mm.color && mm.color.getHex() !== 0xffffff))) coloured = true;
  const sample = (t, u, v, w, out) => {
    const it = info[src.triMesh[t]], lt = src.triLocal[t];
    const m = it.matOf(lt), bc = baseOf(m);
    let r = bc[0], gch = bc[1], b = bc[2];
    if (m && m.map && it.uv) {
      const px = pixelsOf(m.map);
      if (px) {
        const ia = it.ix ? it.ix.getX(lt * 3) : lt * 3, ib = it.ix ? it.ix.getX(lt * 3 + 1) : lt * 3 + 1, ic = it.ix ? it.ix.getX(lt * 3 + 2) : lt * 3 + 2;
        let tu = u * it.uv.getX(ia) + v * it.uv.getX(ib) + w * it.uv.getX(ic);
        let tv = u * it.uv.getY(ia) + v * it.uv.getY(ib) + w * it.uv.getY(ic);
        tu -= Math.floor(tu); tv -= Math.floor(tv);
        const x = Math.min(px.w - 1, Math.floor(tu * px.w)), y = Math.min(px.h - 1, Math.floor((px.flipY ? 1 - tv : tv) * px.h));
        const o = (y * px.w + x) * 4;
        r = (r * px.data[o]) / 255; gch = (gch * px.data[o + 1]) / 255; b = (b * px.data[o + 2]) / 255;
      }
    }
    out[0] = r; out[1] = gch; out[2] = b;
  };
  return { sample, coloured };
}
$('b-remesh').onclick = async () => {
  if (!S.root) return;
  if (S.skinned) { toast('Remesh before rigging: this model already has a skeleton.', 4); return; }
  if (PAINT.on) setPaintMode(false);
  if (rig && rig.stopPlacing) rig.stopPlacing();
  play(null);
  $('b-remesh').disabled = true;
  const t0 = performance.now();
  try {
    const src = gatherStatic();
    if (!src.parts.length) throw new Error('Nothing to remesh.');
    const cell = remeshCell();
    const target = Math.max(200, +$('o-rm-target').value || 8000);
    const r = await remesh(src.P, src.I, { cell, onProgress: (m) => toast(m, 3) });
    toast(`Cutting ${(r.index.length / 3).toLocaleString()} triangles to ${target.toLocaleString()}…`, 3);
    let P = r.P, I = r.index;
    if (I.length / 3 > target) {
      const red = await simplifyMesh(P, I, target, { wedgeKey: new Uint32Array(P.length / 3), onProgress: (n) => toast(`Reducing… ${n.toLocaleString()} triangles`, 3) });
      const { index: ix, keep } = compactVertices(red.index, P.length / 3);
      const P2 = new Float32Array(keep.length * 3);
      keep.forEach((o, i) => { P2[i * 3] = P[o * 3]; P2[i * 3 + 1] = P[o * 3 + 1]; P2[i * 3 + 2] = P[o * 3 + 2]; });
      P = P2; I = ix;
    }
    const geo = new THREE.BufferGeometry();
    let material;
    const { sample, coloured } = await colourSampler(src);
    if ($('o-rm-bake').checked && coloured) {
      const G = triangleGrid(src.P, src.I, cell);
      const size = +$('o-rm-tex').value || 1024;
      const bk = await bakeColours(P, I, G, sample, { size, onProgress: (f) => toast(`Baking colours… ${Math.round(f * 100)}%`, 3) });
      geo.setAttribute('position', new THREE.BufferAttribute(bk.positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(bk.uv, 2));
      geo.setIndex(new THREE.BufferAttribute(bk.index, 1));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bk.positions.length), 3));
      smoothNormals(geo);
      const canvas2 = document.createElement('canvas');
      canvas2.width = canvas2.height = bk.size;
      canvas2.getContext('2d').putImageData(new ImageData(bk.pixels, bk.size, bk.size), 0, 0);
      const map = new THREE.CanvasTexture(canvas2);
      map.flipY = false;
      map.colorSpace = THREE.SRGBColorSpace;
      map.userData.mimeType = 'image/jpeg';
      material = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0, name: 'remeshed' });
    } else {
      geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
      geo.setIndex(new THREE.BufferAttribute(I, 1));
      geo.computeVertexNormals();
      const first = src.parts[0].material;
      const m0 = Array.isArray(first) ? first[0] : first;
      material = new THREE.MeshStandardMaterial({ color: m0 && m0.color ? m0.color.clone() : 0xdddddd, roughness: 1, metalness: 0, name: 'remeshed' });
    }
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'body';
    // Swap in the new surface (keep the old one for UNDO REMESH).
    // (a second remesh still undoes back to the very first surface)
    const old = S.remeshUndo && S.remeshUndo.mesh.parent ? S.remeshUndo.old : src.parts.map((m) => [m, m.parent]);
    for (const m of src.parts) m.parent.remove(m);
    S.remeshUndo = { old, mesh };
    S.root.add(mesh);
    tagMeshes(S.root);
    resetPaint(true);
    if (rig) rig.onGeometryChanged();
    $('b-remesh-undo').disabled = false;
    renderAll();
    toast(`Remeshed: ${(geo.index.count / 3).toLocaleString()} triangles in ${((performance.now() - t0) / 1000).toFixed(1)} s`, 4);
  } catch (err) {
    console.error(err);
    toast(`Remesh failed: ${err.message || err}`, 5);
  } finally {
    $('b-remesh').disabled = false;
  }
};
$('b-remesh-undo').onclick = () => {
  if (!S.remeshUndo || !S.root) return;
  if (S.skinned) { toast('The model has a skeleton now; open the file again to go back.', 4); return; }
  const { old, mesh } = S.remeshUndo;
  if (mesh.parent) mesh.parent.remove(mesh);
  for (const [m, parent] of old) parent.add(m);
  S.remeshUndo = null;
  $('b-remesh-undo').disabled = true;
  tagMeshes(S.root);
  resetPaint(true);
  if (rig) rig.onGeometryChanged();
  renderAll();
  toast('Back to the original surface');
};

// ------------------------------------------------------------------ game profiles panel
function renderProfiles() {
  const sel = $('o-profile');
  sel.innerHTML = PROFILES.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.builtIn ? '' : ' ✎'}</option>`).join('');
  sel.value = P.id;
  // Kind names, the reference pole, and what this profile's entry looks like.
  for (const o of $('o-kind').options) o.textContent = (P.kinds[o.value] && P.kinds[o.value].label) || o.value;
  pole.scale.y = (P.kinds.character.height || 1.85) / 1.85;
  $('manifest-hint').textContent = P.manifest.style === 'spires'
    ? `Put the GLB in assets/models/ and paste the entry into assets/manifest.json under "models". Then add a line to CREDITS.md for where it came from.`
    : `The entry lists the file, size, facing and clip names, ready for your game's own model list. ${P.manifest.hint || ''}`;
}
function useProfile(id, { quiet = false } = {}) {
  const next = PROFILES.find((p) => p.id === id);
  if (!next) return;
  P = next;
  PF.rememberProfile(P.id);
  $('o-toon').checked = !!P.look.toon;
  if (P.texture) $('o-texsize').value = String(P.texture);
  renderProfiles();
  renderSimp();
  if (S.root) {
    if ($('o-kind').value === 'character' && P.kinds.character.height) $('o-height').value = P.kinds.character.height;
    guessGameNames();
    renderAll();
  }
  if (!quiet) toast(`Profile: ${P.name}`);
}
$('o-profile').addEventListener('change', (e) => useProfile(e.target.value));
let editing = null;
function openEditor(profile) {
  editing = PF.editableCopy(profile);
  $('profile-json').value = JSON.stringify(editing, null, 2);
  $('profile-edit').classList.remove('hidden');
  $('pe-delete').disabled = !!profile.builtIn;
  $('pe-delete').dataset.id = profile.builtIn ? '' : profile.id;
}
$('b-profile').onclick = () => { if ($('profile-edit').classList.contains('hidden')) openEditor(P); else $('profile-edit').classList.add('hidden'); };
$('pe-close').onclick = () => $('profile-edit').classList.add('hidden');
$('pe-new').onclick = () => openEditor({ ...PF.BUILT_IN[0], id: 'my-game', name: 'My game', builtIn: false });
$('pe-save').onclick = () => {
  let obj;
  try { obj = JSON.parse($('profile-json').value); } catch (err) { toast(`That isn't valid JSON yet: ${err.message}`, 4); return; }
  const bad = PF.validate(obj);
  if (bad) { toast(bad, 4); return; }
  if (PF.BUILT_IN.some((b) => b.id === obj.id)) { toast('That id belongs to a built-in profile: give yours its own id.', 4); return; }
  const prof = PF.normalize(obj);
  PROFILES = [...PROFILES.filter((p) => p.id !== prof.id), prof];
  if (!PF.saveCustom(PROFILES)) toast('Couldn\'t save on this device (private browsing?). It works until you close the page.', 4);
  $('profile-edit').classList.add('hidden');
  useProfile(prof.id, { quiet: true });
  toast(`Saved profile: ${prof.name}`);
};
$('pe-delete').onclick = () => {
  const id = $('pe-delete').dataset.id;
  if (!id) return;
  PROFILES = PROFILES.filter((p) => p.id !== id);
  PF.saveCustom(PROFILES);
  $('profile-edit').classList.add('hidden');
  useProfile(PROFILES[0].id);
};
// Opened from a game with ?return=<address>: show a way back.
if (QS.get('return')) { $('back').href = QS.get('return'); $('back').classList.remove('hidden'); }

// ------------------------------------------------------------------ auto-rig panel
rig = initRig({
  $, S, camera, controls, canvas, parseFile, toast, play,
  previewRoot: () => previewRoot,
  renderAll: () => renderAll(),
  stopPaint: () => { if (PAINT.on) setPaintMode(false); if (weights && weights.on) weights.exit(true); },
  openPicker,
  afterRig: () => {
    S.remeshUndo = null;
    $('b-remesh-undo').disabled = true;
    S.skinned = true;
    tagMeshes(S.root);
    resetPaint(true);
    $('o-kind').value = 'character';
    $('b-anim').disabled = false;
    renderAll(true);
    weights.render();
  },
});
weights = initWeights({
  $, S, camera, controls, canvas, toast, play,
  previewMeshes: () => previewMeshes,
  previewRoot: () => previewRoot,
  previewHeight: () => previewHeight,
  renderAll: () => renderAll(),
  stopModes: () => { if (PAINT.on) setPaintMode(false); if (rig && rig.placing) rig.stopPlacing(); },
});
useProfile(P.id, { quiet: true });

// Works offline once it has been opened (and as a home-screen app).
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((err) => console.warn('[sw]', err)));
}

const clock = new THREE.Clock();
function loop() {
  const dt = Math.min(0.05, clock.getDelta());
  if (mixer) mixer.update(dt);
  rig.tick();
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
loop();
window.__pf = window.__lab = { S, PAINT, rebuildPreview, retargetClip, autoMap, objParts, paintTris, setPaintMode, get rig() { return rig; }, openPicker, get profile() { return P; }, useProfile };

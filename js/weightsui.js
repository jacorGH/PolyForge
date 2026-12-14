// PolyForge — "Fix weights": repaint which bone the skin follows.
// After auto-rigging (or on any rigged model), pick a bone and paint: painted
// skin follows only that bone. The view shows the chosen bone's influence as a
// heat map (red = follows it fully, blue = not at all).
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';
import { makePaintState, floodTris } from './paint.js';

const heat = (w, out) => {
  // 0 blue -> 0.5 green -> 1 red
  const t = Math.max(0, Math.min(1, w));
  if (t <= 0.001) return out.setRGB(0.16, 0.2, 0.32);
  if (t < 0.5) return out.setRGB(0.1, 0.35 + t, 1 - t * 1.4);
  return out.setRGB((t - 0.5) * 2, 1 - (t - 0.5) * 1.6, 0.1);
};

export function initWeights(ctx) {
  const { $, S, camera, controls, canvas } = ctx;
  const W = {
    on: false, bone: null, tool: 'brush', undo: [],
    meshes: [],        // { mesh, pm, vg, world, same, state, touched }
  };
  const TOOLS = [['brush', 'Brush'], ['fill', 'Fill area'], ['piece', 'Whole piece'], ['pick', 'Pick bone']];
  const color = new THREE.Color();

  function skinnedPairs() {
    const out = [];
    for (const [id, pm] of ctx.previewMeshes()) {
      const mesh = S.meshes.get(id);
      if (mesh && mesh.isSkinnedMesh && pm.isSkinnedMesh && mesh.geometry.attributes.skinIndex) out.push({ mesh, pm });
    }
    return out;
  }
  // Bones that carry any skin, in skeleton order.
  function usedBones() {
    const first = S.meshes.size ? [...S.meshes.values()].find((m) => m.isSkinnedMesh) : null;
    if (!first) return [];
    const bones = first.skeleton.bones;
    const used = new Set();
    for (const m of S.meshes.values()) {
      if (!m.isSkinnedMesh) continue;
      const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
      for (let v = 0; v < si.count; v++) for (let c = 0; c < 4; c++) if (comp(sw, v, c) > 0.05) used.add(comp(si, v, c));
    }
    return bones.map((b, i) => ({ b, i })).filter((x) => used.has(x.i));
  }
  const comp = (a, v, c) => (c === 0 ? a.getX(v) : c === 1 ? a.getY(v) : c === 2 ? a.getZ(v) : a.getW(v));

  function enter() {
    if (!S.skinned) { ctx.toast('Rig the model first.'); return; }
    ctx.stopModes('weights');
    ctx.play(null);
    ctx.renderAll();   // fresh rest pose
    W.meshes = [];
    for (const { mesh, pm } of skinnedPairs()) {
      const g = mesh.geometry;
      // A view of the same geometry with a colour layer (the export never sees it).
      const vg = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(g.attributes)) vg.setAttribute(k, a);
      vg.setIndex(g.index);
      const V = g.attributes.position.count;
      vg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(V * 3), 3));
      pm.geometry = vg;
      pm.material = new THREE.MeshBasicMaterial({ vertexColors: true });
      // Rest-pose positions in the world (for the brush), and corners at one spot.
      pm.updateMatrixWorld(true);
      const world = new Float32Array(V * 3), v3 = new THREE.Vector3();
      for (let i = 0; i < V; i++) { pm.getVertexPosition ? pm.getVertexPosition(i, v3) : v3.fromBufferAttribute(g.attributes.position, i); v3.applyMatrix4(pm.matrixWorld); world[i * 3] = v3.x; world[i * 3 + 1] = v3.y; world[i * 3 + 2] = v3.z; }
      const spot = new Map(), same = new Int32Array(V);
      const pa = g.attributes.position;
      for (let i = 0; i < V; i++) { const k = `${pa.getX(i)},${pa.getY(i)},${pa.getZ(i)}`; if (!spot.has(k)) spot.set(k, []); spot.get(k).push(i); }
      const groups = [];
      for (const list of spot.values()) { const gi = groups.length; groups.push(list); for (const i of list) same[i] = gi; }
      const P = new Float32Array(V * 3);
      for (let i = 0; i < V; i++) { P[i * 3] = pa.getX(i); P[i * 3 + 1] = pa.getY(i); P[i * 3 + 2] = pa.getZ(i); }
      const state = makePaintState(P, g.index ? g.index.array : null, [], 1);
      W.meshes.push({ mesh, pm, vg, world, same, groups, state, touched: new Set() });
    }
    // Outlines get in the way of seeing the colours.
    const root = ctx.previewRoot();
    if (root) root.traverse((o) => { if (o.userData && o.userData.isOutline) o.visible = false; });
    if (!W.bone) { const ub = usedBones(); W.bone = ub.length ? ub[Math.min(ub.length - 1, 1)].i : 0; }
    W.on = true;
    controls.touches.ONE = null;
    controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    controls.mouseButtons.LEFT = null;
    controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    recolor();
    render();
  }
  // Leave the mode; `quiet` skips rebuilding the view (when the caller is about to).
  function exit(quiet = false) {
    if (!W.on) return;
    W.on = false;
    W.meshes = [];
    stroke = null;
    controls.touches.ONE = THREE.TOUCH.ROTATE;
    controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    if (!quiet) ctx.renderAll();
    render();
  }

  function recolor() {
    for (const m of W.meshes) {
      const g = m.mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, col = m.vg.attributes.color;
      for (let v = 0; v < si.count; v++) {
        let w = 0;
        for (let c = 0; c < 4; c++) if (comp(si, v, c) === W.bone) w += comp(sw, v, c);
        heat(w, color);
        col.setXYZ(v, color.r, color.g, color.b);
      }
      col.needsUpdate = true;
    }
  }

  // Which vertices a tap/drag reaches with the current tool.
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function hitAt(x, y) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(W.meshes.map((m) => m.pm), false);
    if (!hits.length || hits[0].faceIndex == null) return null;
    const h = hits[0];
    return { h, m: W.meshes.find((m) => m.pm === h.object) };
  }
  function triVerts(m, t) {
    const ix = m.mesh.geometry.index;
    return ix ? [ix.getX(t * 3), ix.getX(t * 3 + 1), ix.getX(t * 3 + 2)] : [t * 3, t * 3 + 1, t * 3 + 2];
  }
  function apply(x, y) {
    const hit = hitAt(x, y);
    if (!hit) return 0;
    const { h, m } = hit;
    if (W.tool === 'pick') {
      // the bone with the most pull at the nearest corner
      const vs = triVerts(m, h.faceIndex);
      let best = vs[0], bd = Infinity;
      for (const v of vs) { const d = (m.world[v * 3] - h.point.x) ** 2 + (m.world[v * 3 + 1] - h.point.y) ** 2 + (m.world[v * 3 + 2] - h.point.z) ** 2; if (d < bd) { bd = d; best = v; } }
      const g = m.mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      let b = comp(si, best, 0), bw = -1;
      for (let c = 0; c < 4; c++) if (comp(sw, best, c) > bw) { bw = comp(sw, best, c); b = comp(si, best, c); }
      W.bone = b;
      recolor(); render();
      return 0;
    }
    const targets = [];   // [mesh entry, vertex list]
    if (W.tool === 'brush') {
      const r = ctx.previewHeight() * (+$('w-brush').value / 100) * 0.5, r2 = r * r;
      for (const mm of W.meshes) {
        const list = [];
        for (let v = 0; v < mm.world.length / 3; v++) {
          const dx = mm.world[v * 3] - h.point.x, dy = mm.world[v * 3 + 1] - h.point.y, dz = mm.world[v * 3 + 2] - h.point.z;
          if (dx * dx + dy * dy + dz * dz <= r2) list.push(v);
        }
        if (list.length) targets.push([mm, list]);
      }
    } else {
      const tris = floodTris(m.state, h.faceIndex, W.tool === 'piece' ? 180 : +$('w-edge').value);
      const set = new Set();
      for (const t of tris) for (const v of triVerts(m, t)) set.add(v);
      targets.push([m, [...set]]);
    }
    let n = 0;
    for (const [mm, list] of targets) {
      const g = mm.mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      const all = new Set();
      for (const v of list) for (const u of mm.groups[mm.same[v]]) all.add(u);   // keep seams together
      for (const v of all) {
        if (comp(si, v, 0) === W.bone && comp(sw, v, 0) >= 0.999) continue;
        si.setXYZW(v, W.bone, 0, 0, 0);
        sw.setXYZW(v, 1, 0, 0, 0);
        mm.touched.add(v);
        n++;
      }
      si.needsUpdate = true; sw.needsUpdate = true;
    }
    if (n) recolor();
    return n;
  }
  // Blend the edges of what was painted with the skin around it.
  function soften() {
    if (!W.meshes.length) return;
    snapshot();
    for (const m of W.meshes) {
      const g = m.mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      const nb = new Map();
      const ix = g.index, T = ix ? ix.count / 3 : si.count / 3;
      const link = (a, b) => { const ga = m.same[a], gb = m.same[b]; if (ga === gb) return; if (!nb.has(ga)) nb.set(ga, new Set()); nb.get(ga).add(gb); };
      for (let t = 0; t < T; t++) { const [a, b, c] = triVerts(m, t); link(a, b); link(b, a); link(b, c); link(c, b); link(a, c); link(c, a); }
      const zone = new Set();
      for (const v of m.touched) { const gv = m.same[v]; zone.add(gv); for (const n of nb.get(gv) || []) zone.add(n); }
      const read = (gi) => { const v = m.groups[gi][0], o = new Map(); for (let c = 0; c < 4; c++) { const w = comp(sw, v, c); if (w > 0) o.set(comp(si, v, c), (o.get(comp(si, v, c)) || 0) + w); } return o; };
      const next = new Map();
      for (const gi of zone) {
        const ns = [...(nb.get(gi) || [])];
        const mix = new Map();
        for (const [b, w] of read(gi)) mix.set(b, w * 0.5);
        for (const n of ns) for (const [b, w] of read(n)) mix.set(b, (mix.get(b) || 0) + (w * 0.5) / Math.max(1, ns.length));
        next.set(gi, mix);
      }
      for (const [gi, mix] of next) {
        const top = [...mix].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const s = top.reduce((a, x) => a + x[1], 0) || 1;
        for (const v of m.groups[gi]) {
          si.setXYZW(v, ...[0, 1, 2, 3].map((k) => (top[k] ? top[k][0] : 0)));
          sw.setXYZW(v, ...[0, 1, 2, 3].map((k) => (top[k] ? top[k][1] / s : 0)));
        }
      }
      si.needsUpdate = true; sw.needsUpdate = true;
    }
    recolor();
    render();
    ctx.toast('Softened the painted edges');
  }

  function snapshot() {
    W.undo.push(W.meshes.map((m) => [m.mesh.geometry.attributes.skinIndex.array.slice(), m.mesh.geometry.attributes.skinWeight.array.slice()]));
    if (W.undo.length > 30) W.undo.shift();
  }
  function undo() {
    const snap = W.undo.pop();
    if (!snap) return;
    W.meshes.forEach((m, i) => {
      const g = m.mesh.geometry;
      g.attributes.skinIndex.array.set(snap[i][0]); g.attributes.skinWeight.array.set(snap[i][1]);
      g.attributes.skinIndex.needsUpdate = true; g.attributes.skinWeight.needsUpdate = true;
    });
    recolor();
    render();
  }

  // One finger paints; a second finger hands over to turning and zooming.
  const pointers = new Set();
  let stroke = null, pending = null;
  canvas.addEventListener('pointerdown', (e) => {
    pointers.add(e.pointerId);
    if (!W.on) return;
    if (pointers.size > 1) { if (stroke) { if (stroke.n) undo(); else if (W.tool !== 'pick') W.undo.pop(); } stroke = null; return; }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (W.tool !== 'pick') snapshot();
    stroke = { id: e.pointerId, n: 0 };
    stroke.n += apply(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!W.on || !stroke || e.pointerId !== stroke.id || W.tool !== 'brush') return;
    if (!pending) requestAnimationFrame(() => { if (stroke && pending) stroke.n += apply(pending.x, pending.y); pending = null; });
    pending = { x: e.clientX, y: e.clientY };
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (!stroke || e.pointerId !== stroke.id) return;
    if (!stroke.n && W.tool !== 'pick') W.undo.pop();
    stroke = null;
    render();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  // ------------------------------------------------------------------ panel
  function render() {
    $('b-weights').textContent = W.on ? 'DONE' : 'FIX WEIGHTS';
    $('b-weights').disabled = !S.skinned;
    $('w-undo').disabled = !W.undo.length;
    $('w-soften').disabled = !W.on;
    $('weightbar').classList.toggle('hidden', !W.on);
    $('w-more').classList.toggle('hidden', !W.on);
    const tb = $('w-tools');
    tb.innerHTML = '';
    for (const [k, label] of TOOLS) {
      const b = document.createElement('button');
      b.className = `chip ${W.tool === k ? 'on' : ''}`;
      b.textContent = label;
      b.onclick = () => { W.tool = k; render(); };
      tb.appendChild(b);
    }
    $('w-r-brush').style.display = W.tool === 'brush' ? '' : 'none';
    $('w-r-edge').style.display = W.tool === 'fill' ? '' : 'none';
    const bx = $('w-bones');
    bx.innerHTML = '';
    if (W.on) for (const { b, i } of usedBones()) {
      const c = document.createElement('button');
      c.className = `chip ${W.bone === i ? 'on' : ''}`;
      c.textContent = b.name;
      c.onclick = () => { W.bone = i; recolor(); render(); };
      bx.appendChild(c);
    }
    const first = [...S.meshes.values()].find((m) => m.isSkinnedMesh);
    const name = first && first.skeleton.bones[W.bone] ? first.skeleton.bones[W.bone].name : '';
    $('wbar-t').textContent = `${TOOLS.find((t) => t[0] === W.tool)[1]} · ${name}`;
  }
  $('b-weights').onclick = () => (W.on ? exit() : enter());
  $('w-edge').value = 30;
  $('wbar-done').onclick = () => exit();
  $('w-undo').onclick = undo;
  $('wbar-undo').onclick = undo;
  $('w-soften').onclick = soften;
  $('w-brush').addEventListener('input', (e) => { $('w-brush-v').textContent = `${e.target.value}%`; });
  $('w-edge').addEventListener('input', (e) => { $('w-edge-v').textContent = `${e.target.value}°`; });
  render();
  return { exit, render, get on() { return W.on; } };
}

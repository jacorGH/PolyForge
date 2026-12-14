// Spires: Dead Overcast — PolyForge auto-rig panel.
// Choose a rigged template (for example the Quaternius Universal Animation
// Library), check the joint markers on the model, and rig it. Afterwards the
// template's clips (and any library built on the same skeleton) copy straight
// across; other skeletons are retargeted.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';
import * as AR from './autorig.js';
import { canonBone, bonesOf } from './retarget.js';
import { weldPositions } from './decimate.js';

const MARKER_STYLE = {
  neck: ['Neck', 0xffd34d], groin: ['Hips', 0xffffff],
  shoulderL: ['L shoulder', 0xff9a3c], shoulderR: ['R shoulder', 0xff9a3c],
  elbowL: ['L elbow', 0x7de36a], elbowR: ['R elbow', 0x7de36a],
  wristL: ['L wrist', 0x6fe4ff], wristR: ['R wrist', 0x6fe4ff],
  kneeL: ['L knee', 0xff7ad0], kneeR: ['R knee', 0xff7ad0],
};
const qy = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
const arr = (v) => (v.isQuaternion ? [v.x, v.y, v.z, v.w] : [v.x, v.y, v.z]);

export function initRig(ctx) {
  const { $, S, camera, controls, canvas } = ctx;
  const R = {
    tpl: null,        // template rig
    work: null,       // marker session
    markers: false,   // placing markers
    group: null,      // marker spheres (inside the preview model)
    labels: new Map(),
    drag: null,
    info: null,       // the rig this model got (for copying clips)
  };

  // ------------------------------------------------------------------ template
  function makeTemplate(name, root, clips) {
    root.updateMatrixWorld(true);
    let sk = null;
    const skinned = [];
    root.traverse((o) => { if (o.isSkinnedMesh) { skinned.push(o); if (!sk) sk = o.skeleton; } });
    if (!sk) throw new Error('That file has no skeleton. Pick a rigged character (for example the Quaternius animation library GLB).');
    const bones = sk.bones;
    const idx = new Map(bones.map((b, i) => [b, i]));
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    const jw = bones.map((b) => { b.matrixWorld.decompose(p, q, s); return { name: b.name, parent: idx.has(b.parent) ? idx.get(b.parent) : -1, P: arr(p), Q: arr(q) }; });
    const { roles, missing } = AR.findRoles(jw, canonBone);
    if (missing.length) throw new Error(`That rig is missing bones PolyForge needs (${missing.join(', ')}).`);
    // Which way it faces: (left - right) x up.
    const L = jw[roles.Larm].P, Rr = jw[roles.Rarm].P;
    const fx = -(L[2] - Rr[2]), fz = L[0] - Rr[0];
    const facing = Math.abs(fz) >= Math.abs(fx) ? (fz > 0 ? '+z' : '-z') : (fx > 0 ? '+x' : '-x');
    const theta = AR.facingAngle(facing);
    const qT = AR.qY(theta);
    const joints = jw.map((j) => ({ name: j.name, parent: j.parent, P: AR.qrot(qT, j.P), Q: AR.qmul(qT, j.Q) }));
    // Height of the template's own body.
    let ground = Infinity, top = -Infinity;
    const v = new THREE.Vector3();
    for (const m of skinned) {
      const n = m.geometry.attributes.position.count;
      const step = Math.max(1, Math.floor(n / 4000));
      for (let i = 0; i < n; i += step) {
        if (m.getVertexPosition) m.getVertexPosition(i, v); else v.fromBufferAttribute(m.geometry.attributes.position, i);
        v.applyMatrix4(m.matrixWorld);
        if (v.y < ground) ground = v.y;
        if (v.y > top) top = v.y;
      }
    }
    const tm = AR.templateMarkers(joints, roles);
    const ratios = AR.templateRatios(tm, ground, top, joints, roles);
    // Frames the clips are written in.
    const topBones = bones.filter((b) => !idx.has(b.parent));
    const parentWorld = (b) => (b.parent ? b.parent.matrixWorld : new THREE.Matrix4());
    const pw = parentWorld(topBones[0]);
    const tpQ = new THREE.Quaternion(), tpS = new THREE.Vector3();
    pw.decompose(p, tpQ, tpS);
    const hips = bones[roles.hips];
    const hpQ = new THREE.Quaternion(), hpS = new THREE.Vector3();
    parentWorld(hips).decompose(p, hpQ, hpS);
    const rest = {};
    for (const b of bones) rest[b.name] = [...arr(b.quaternion), ...arr(b.position)];
    return {
      name, root, clips, bones, joints, roles, tm, ratios, ground, top, thetaT: theta,
      tops: topBones.map((b) => b.name), hips: hips.name,
      tplParentQ: arr(tpQ), tplParentS: tpS.x, hipsParentQ: arr(hpQ), hipsParentS: hpS.x, rest,
    };
  }

  async function chooseTemplate(file) {
    const src = await ctx.parseFile(file);
    R.tpl = makeTemplate(file.name.replace(/\.[^.]+$/, ''), src.root, src.clips);
    renderPanel();
    ctx.toast(`Rig: ${R.tpl.bones.length} bones, ${R.tpl.clips.length} animations`);
  }

  // ------------------------------------------------------------------ model work
  function modelMeshes() {
    const out = [];
    S.root.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !o.userData.isOutline && o.geometry.attributes.position) out.push(o); });
    return out;
  }
  function buildWork() {
    S.root.updateMatrixWorld(true);
    const inv = S.root.matrixWorld.clone().invert();
    const meshes = modelMeshes();
    if (!meshes.length) throw new Error('Nothing to rig: open a model that has no skeleton yet.');
    const theta = AR.facingAngle($('o-facing').value);
    const rel = [], offs = [];
    let nv = 0, nt = 0;
    for (const m of meshes) {
      rel.push(inv.clone().multiply(m.matrixWorld));
      offs.push(nv);
      nv += m.geometry.attributes.position.count;
      nt += m.geometry.index ? m.geometry.index.count / 3 : m.geometry.attributes.position.count / 3;
    }
    const P0 = new Float32Array(nv * 3), I = new Uint32Array(nt * 3);
    const v = new THREE.Vector3();
    let ti = 0;
    meshes.forEach((m, k) => {
      const pa = m.geometry.attributes.position;
      for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(rel[k]); P0[(offs[k] + i) * 3] = v.x; P0[(offs[k] + i) * 3 + 1] = v.y; P0[(offs[k] + i) * 3 + 2] = v.z; }
      const ix = m.geometry.index;
      const n = ix ? ix.count : pa.count;
      for (let i = 0; i < n; i++) I[ti++] = offs[k] + (ix ? ix.getX(i) : i);
    });
    const P = AR.toRig(P0, theta);
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < P.length; i += 3) { if (P[i] < lo) lo = P[i]; if (P[i] > hi) hi = P[i]; }
    const vox = AR.voxelize(P, I, (hi - lo) / 110);
    const guess = AR.guessMarkers(vox, R.tpl.ratios);
    const fv = AR.frontView(vox);
    return { meshes, rel, offs, P, I, vox, fv, guess, markers: JSON.parse(JSON.stringify(guess.markers)), theta, tris: nt };
  }

  // ------------------------------------------------------------------ markers in the 3D view
  function attach(previewRoot) {
    R.group = null;
    if (!R.markers || !R.work || !previewRoot) return;
    const g = new THREE.Group();
    g.name = 'rig-markers';
    g.rotation.y = -R.work.theta;   // rig space -> model space
    const r = R.work.guess.height * 0.018;
    for (const k of AR.MARKERS) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), new THREE.MeshBasicMaterial({ color: MARKER_STYLE[k][1], depthTest: false, transparent: true, opacity: 0.95 }));
      m.renderOrder = 999;
      m.name = k;
      m.position.fromArray(R.work.markers[k]);
      g.add(m);
    }
    // Bone preview lines between markers.
    const pairs = [['neck', 'groin'], ['shoulderL', 'elbowL'], ['elbowL', 'wristL'], ['shoulderR', 'elbowR'], ['elbowR', 'wristR'], ['groin', 'kneeL'], ['groin', 'kneeR'], ['neck', 'shoulderL'], ['neck', 'shoulderR']];
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(pairs.length * 6), 3));
    const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x10141c, depthTest: false, transparent: true, opacity: 0.8 }));
    lines.renderOrder = 998;
    lines.userData.pairs = pairs;
    lines.name = 'lines';
    g.add(lines);
    previewRoot.add(g);
    R.group = g;
    syncLines();
  }
  function syncLines() {
    if (!R.group) return;
    const lines = R.group.getObjectByName('lines');
    const a = lines.geometry.attributes.position;
    lines.userData.pairs.forEach(([x, y], i) => { a.setXYZ(i * 2, ...R.work.markers[x]); a.setXYZ(i * 2 + 1, ...R.work.markers[y]); });
    a.needsUpdate = true;
    for (const k of AR.MARKERS) { const m = R.group.getObjectByName(k); if (m) m.position.fromArray(R.work.markers[k]); }
  }
  function ensureLabels() {
    const stage = canvas.parentElement;
    for (const k of AR.MARKERS) {
      if (R.labels.has(k)) continue;
      const el = document.createElement('div');
      el.className = 'mlabel';
      el.textContent = MARKER_STYLE[k][0];
      stage.appendChild(el);
      R.labels.set(k, el);
    }
  }
  function hideLabels() { for (const el of R.labels.values()) el.style.display = 'none'; }
  const tmpV = new THREE.Vector3();
  function tick() {
    if (!R.markers || !R.group) { if (R.labels.size) hideLabels(); return; }
    const rect = canvas.getBoundingClientRect();
    for (const k of AR.MARKERS) {
      const m = R.group.getObjectByName(k);
      const el = R.labels.get(k);
      if (!m || !el) continue;
      m.getWorldPosition(tmpV).project(camera);
      el.style.display = '';
      el.style.left = `${(tmpV.x * 0.5 + 0.5) * rect.width + 10}px`;
      el.style.top = `${(-tmpV.y * 0.5 + 0.5) * rect.height - 8}px`;
      el.classList.toggle('on', R.drag === k);
    }
  }

  function frontCamera() {
    const root = ctx.previewRoot();
    if (!root) return;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(qy(-R.work.theta)).transformDirection(root.matrixWorld).normalize();
    const d = Math.max(size.y, size.x) * 2.1 + 0.5;
    camera.position.copy(c).addScaledVector(front, d);
    camera.position.y = c.y;
    controls.target.copy(c);
    camera.near = Math.max(0.01, size.y / 100);
    camera.far = d * 20;
    camera.updateProjectionMatrix();
    controls.update();
  }

  function setMarkerMode(on) {
    if (on && !R.tpl) { ctx.toast('Choose the rig file first.'); return; }
    if (on) {
      ctx.stopPaint();
      ctx.play(null);
      try {
        ctx.toast('Measuring the model…');
        if (!R.work) R.work = buildWork();
      } catch (err) { console.error(err); ctx.toast(err.message || String(err), 4); return; }
      if (R.work.tris > 40000) ctx.toast(`This model has ${Math.round(R.work.tris / 1000)}k triangles. Rigging works best after "Fewer triangles" (8k for a trooper).`, 5);
    }
    R.markers = on;
    R.drag = null;
    if (on) {
      controls.enableRotate = false;
      controls.touches.ONE = null;
      controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
      controls.mouseButtons.LEFT = null;
      controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
      ensureLabels();
      ctx.renderAll();       // attach() puts the markers into the new preview
      frontCamera();
    } else {
      controls.enableRotate = true;
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
      hideLabels();
      if (S.root) ctx.renderAll();
    }
    renderPanel();
  }

  // Drag a marker across the front view; its depth follows the body.
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane();
  function pickMarker(e) {
    const rect = canvas.getBoundingClientRect();
    let best = null, bd = 34;
    for (const k of AR.MARKERS) {
      const m = R.group && R.group.getObjectByName(k);
      if (!m) continue;
      m.getWorldPosition(tmpV).project(camera);
      const x = (tmpV.x * 0.5 + 0.5) * rect.width, y = (-tmpV.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(x - (e.clientX - rect.left), y - (e.clientY - rect.top));
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }
  function moveMarker(e) {
    const k = R.drag, m = R.group && R.group.getObjectByName(k);
    if (!m) return;
    const rect = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const wp = m.getWorldPosition(new THREE.Vector3());
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), wp);
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return;
    const local = R.group.worldToLocal(hit);
    const W = R.work, vox = W.vox;
    const M = W.markers[k];
    M[0] = local.x; M[1] = local.y;
    // depth: the middle of the body at that spot, seen from the front
    const i = Math.floor((M[0] - vox.o[0]) / vox.cell), j = Math.floor((M[1] - vox.o[1]) / vox.cell);
    if (i >= 0 && j >= 0 && i < vox.nx && j < vox.ny) { const z = W.fv.mid[i + j * vox.nx]; if (isFinite(z)) M[2] = z; }
    if ($('o-mirror').checked) AR.mirrorMarker(W.markers, k, W.guess.cx);
    if (k === 'groin') M[2] = (W.markers.kneeL[2] + W.markers.kneeR[2]) / 2;
    syncLines();
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!R.markers) return;
    const k = pickMarker(e);
    if (!k) return;
    R.drag = k;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => { if (R.markers && R.drag) moveMarker(e); });
  const endDrag = () => { R.drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // ------------------------------------------------------------------ rig it
  async function rigIt() {
    const W = R.work, T = R.tpl;
    if (!W || !T) return;
    $('b-rigit').disabled = true;
    try {
      ctx.toast('Fitting the skeleton…');
      await new Promise((r) => setTimeout(r, 30));
      const model = { markers: W.markers, ground: W.guess.ground, top: W.guess.top, height: W.guess.height };
      const fit = AR.fitSkeleton(T.joints, T.roles, { tm: T.tm, ground: T.ground }, model);
      const segs = AR.boneSegments(fit.joints, T.roles, model);
      const weld = weldPositions(W.P, W.P.length / 3);
      const { skinIndex, skinWeight, cut } = await AR.skinWeights(W.vox, W.P, W.I, segs, {
        weld, bias: AR.defaultBias(T.roles), roots: AR.limbRoots(T.roles), ends: AR.endBones(T.roles),
        parents: T.joints.map((j) => j.parent),
        onProgress: (f) => ctx.toast(`Skinning… ${Math.round(f * 100)}%`, 3),
      });
      const cutSet = new Set(cut);
      // Bones, in the model's own space.
      const fromRig = qy(-W.theta);
      const worldM = fit.joints.map((j) => new THREE.Matrix4().compose(
        new THREE.Vector3().fromArray(j.P).applyQuaternion(fromRig),
        fromRig.clone().multiply(new THREE.Quaternion().fromArray(j.Q)).normalize(),
        new THREE.Vector3(1, 1, 1)));
      const bones = fit.joints.map((j) => { const b = new THREE.Bone(); b.name = j.name; return b; });
      fit.joints.forEach((j, i) => {
        const local = j.parent < 0 ? worldM[i].clone() : worldM[j.parent].clone().invert().multiply(worldM[i]);
        local.decompose(bones[i].position, bones[i].quaternion, bones[i].scale);
        bones[i].scale.set(1, 1, 1);
        if (j.parent < 0) S.root.add(bones[i]); else bones[j.parent].add(bones[i]);
      });
      // Meshes become skinned meshes (their own transforms baked in).
      const made = [];
      let triBase = 0;
      W.meshes.forEach((m, k) => {
        const g = m.geometry.clone();
        g.applyMatrix4(W.rel[k]);
        // Remove triangles that joined parts far apart in the skeleton (a fist
        // modelled touching the hip): they would stretch into slivers.
        const nT = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
        const mine = [];
        for (let t = 0; t < nT; t++) if (cutSet.has(triBase + t)) mine.push(t);
        triBase += nT;
        if (mine.length) dropTriangles(g, new Set(mine));
        const n = g.attributes.position.count, o = W.offs[k];
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex.slice(o * 4, (o + n) * 4), 4));
        g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight.slice(o * 4, (o + n) * 4), 4));
        const sm = new THREE.SkinnedMesh(g, m.material);
        sm.name = m.name || 'body';
        m.parent.remove(m);
        S.root.add(sm);
        made.push(sm);
      });
      S.root.updateMatrixWorld(true);
      const skeleton = new THREE.Skeleton(bones);
      for (const sm of made) sm.bind(skeleton, sm.matrixWorld);
      // Remember how this rig relates to the template, for copying clips later.
      const restNew = {};
      for (const b of bones) restNew[b.name] = [...arr(b.quaternion), ...arr(b.position)];
      const info = {
        template: T.name, sLeg: fit.sLeg, thetaM: W.theta, thetaT: T.thetaT,
        tplParentQ: T.tplParentQ, tplParentS: T.tplParentS, hipsParentQ: T.hipsParentQ, hipsParentS: T.hipsParentS,
        tops: T.tops, hips: T.hips, rest: T.rest, restNew,
      };
      S.root.userData.polyforgeRig = info;
      R.info = info;
      R.work = null;
      R.markers = false;
      controls.enableRotate = true;
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      hideLabels();
      ctx.afterRig();
      ctx.toast(`Rigged with ${bones.length} bones${cut.length ? `; cut ${cut.length} triangles where parts touched (a hand on a hip…)` : ''}. Now pick its animations.`, 4);
      renderPanel();
      ctx.openPicker(T.name, { root: T.root, clips: T.clips });
    } catch (err) {
      console.error(err);
      ctx.toast(`Rigging failed: ${err.message || err}`, 5);
    } finally {
      $('b-rigit').disabled = false;
    }
  }

  // Take triangles out of a geometry, keeping its material groups right.
  function dropTriangles(g, drop) {
    const n = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    const src = g.index ? g.index.array : null;
    const out = [];
    const groups = g.groups.length ? g.groups.map((x) => ({ ...x })) : null;
    const removedBefore = new Int32Array(n + 1);
    for (let t = 0; t < n; t++) {
      removedBefore[t + 1] = removedBefore[t] + (drop.has(t) ? 1 : 0);
      if (drop.has(t)) continue;
      for (let c = 0; c < 3; c++) out.push(src ? src[t * 3 + c] : t * 3 + c);
    }
    const V = g.attributes.position.count;
    g.setIndex(new THREE.BufferAttribute(V > 65535 ? new Uint32Array(out) : new Uint16Array(out), 1));
    if (groups) {
      g.clearGroups();
      for (const gr of groups) {
        const t0 = Math.floor(gr.start / 3), t1 = Math.min(n, Math.floor((gr.start + gr.count) / 3));
        const s0 = t0 - removedBefore[t0], cnt = (t1 - t0) - (removedBefore[t1] - removedBefore[t0]);
        if (cnt > 0) g.addGroup(s0 * 3, cnt * 3, gr.materialIndex);
      }
    }
  }

  // ------------------------------------------------------------------ clips
  // Can clips from this file be copied as they are? (Same skeleton, same rest.)
  function canCopyDirect(srcRoot) {
    const info = R.info;
    if (!info) return false;
    const src = new Map(bonesOf(srcRoot).map((b) => [b.name, b]));
    let n = 0;
    for (const [name, r] of Object.entries(info.rest)) {
      const b = src.get(name);
      if (!b) return false;
      const q = new THREE.Quaternion(r[0], r[1], r[2], r[3]);
      if (q.angleTo(b.quaternion) > 0.05) return false;
      n++;
    }
    return n > 0;
  }
  // Copy a template clip onto this rig: rotations as they are, hips movement
  // scaled to the new legs, root motion optionally removed.
  function copyClip(clip, { inPlace = true } = {}) {
    const info = R.info;
    const mine = new Set(bonesOf(S.root).map((b) => b.name));
    const tops = new Set(info.tops);
    const qT = qy(info.thetaT), qM = qy(info.thetaM);
    const tpQ = new THREE.Quaternion().fromArray(info.tplParentQ);
    const C = qM.clone().invert().multiply(qT).multiply(tpQ);                 // template top frame -> model
    const toRigTop = qT.clone().multiply(tpQ);
    const toRigHips = qT.clone().multiply(new THREE.Quaternion().fromArray(info.hipsParentQ));
    const tracks = [];
    const q = new THREE.Quaternion(), v = new THREE.Vector3();
    for (const tr0 of clip.tracks) {
      const tr = plainTrack(tr0);
      const dot = tr.name.lastIndexOf('.');
      const node = tr.name.slice(0, dot), prop = tr.name.slice(dot + 1);
      if (!mine.has(node)) continue;
      if (prop === 'quaternion') {
        const vals = Float32Array.from(tr.values);
        if (tops.has(node)) for (let i = 0; i < vals.length; i += 4) { q.fromArray(vals, i).premultiply(C).normalize().toArray(vals, i); }
        tracks.push(new THREE.QuaternionKeyframeTrack(tr.name, Float32Array.from(tr.times), vals));
      } else if (prop === 'position' && (node === info.hips || tops.has(node))) {
        const rest = info.rest[node], restNew = info.restNew[node];
        const isTop = tops.has(node);
        const scale = info.sLeg * (isTop ? info.tplParentS : info.hipsParentS);
        const toRig = isTop ? toRigTop : toRigHips;
        const n = tr.times.length;
        const d = [];
        for (let i = 0; i < n; i++) {
          v.set(tr.values[i * 3] - rest[4], tr.values[i * 3 + 1] - rest[5], tr.values[i * 3 + 2] - rest[6]).multiplyScalar(scale).applyQuaternion(toRig);
          d.push(v.clone());
        }
        if (inPlace && n > 1) {
          if (isTop) for (const x of d) { x.x = 0; x.z = 0; }
          else {
            // hips: keep the sway, drop the drift
            const dx = d[n - 1].x - d[0].x, dz = d[n - 1].z - d[0].z, t0 = tr.times[0], span = (tr.times[n - 1] - t0) || 1;
            d.forEach((x, i) => { const f = (tr.times[i] - t0) / span; x.x -= dx * f; x.z -= dz * f; });
          }
        }
        const vals = new Float32Array(n * 3);
        const back = isTop ? qM.clone().invert() : toRig.clone().invert();
        for (let i = 0; i < n; i++) {
          v.copy(d[i]).applyQuaternion(back);
          vals[i * 3] = restNew[4] + v.x; vals[i * 3 + 1] = restNew[5] + v.y; vals[i * 3 + 2] = restNew[6] + v.z;
        }
        tracks.push(new THREE.VectorKeyframeTrack(tr.name, Float32Array.from(tr.times), vals));
      }
    }
    if (!tracks.length) throw new Error('No tracks matched this rig.');
    return new THREE.AnimationClip(clip.name, clip.duration, tracks);
  }
  // Smooth (cubic) glTF tracks keep extra tangent values; sample them to plain keys.
  function plainTrack(tr) {
    const size = tr.getValueSize();
    if (tr.values.length === tr.times.length * size) return tr;
    const out = new Float32Array(tr.times.length * size);
    const it = tr.createInterpolant(new Float32Array(size));
    for (let i = 0; i < tr.times.length; i++) out.set(it.evaluate(tr.times[i]), i * size);
    return { name: tr.name, times: tr.times, values: out };
  }
  // Other skeletons: retarget from the template's rest pose (so a T-pose source
  // lines up with this rig even if the model was rigged in an A-pose).
  function withTemplateRest(fn) {
    const info = R.info;
    if (!info) return fn();
    const tops = new Set(info.tops);
    const qT = qy(info.thetaT), qM = qy(info.thetaM);
    const C = qM.clone().invert().multiply(qT).multiply(new THREE.Quaternion().fromArray(info.tplParentQ));
    const saved = [];
    for (const b of bonesOf(S.root)) {
      const r = info.rest[b.name];
      if (!r) continue;
      saved.push([b, b.quaternion.clone()]);
      b.quaternion.set(r[0], r[1], r[2], r[3]);
      if (tops.has(b.name)) b.quaternion.premultiply(C);
    }
    S.root.updateMatrixWorld(true);
    try { return fn(); } finally { for (const [b, q0] of saved) b.quaternion.copy(q0); S.root.updateMatrixWorld(true); }
  }

  // ------------------------------------------------------------------ panel
  function renderPanel() {
    const has = !!S.root;
    const rigged = has && S.skinned;
    $('rig-tpl').textContent = R.tpl ? `${R.tpl.name}: ${R.tpl.bones.length} bones, ${R.tpl.clips.length} animations` : 'No rig chosen yet.';
    $('b-markers').disabled = !R.tpl || !has || rigged;
    $('b-markers').textContent = R.markers ? 'STOP PLACING' : 'PLACE MARKERS';
    $('b-rigit').disabled = !R.markers;
    $('b-resetm').disabled = !R.markers;
    $('rigbar').classList.toggle('hidden', !R.markers);
    $('rig-state').textContent = !has ? '' : rigged
      ? (R.info ? `Rigged from ${R.info.template}. Its animations copy straight across.` : 'This model already has a skeleton: use ADD ANIMATIONS.')
      : R.tpl ? 'Next: PLACE MARKERS, check them, then RIG IT.' : '';
    $('b-tplclips').disabled = !(R.tpl && R.info);
    $('b-tplclips').textContent = R.tpl ? `ADD FROM ${R.tpl.name.toUpperCase().slice(0, 22)}` : 'ADD FROM RIG';
  }

  $('b-tpl').onclick = () => $('f-tpl').click();
  $('f-tpl').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { ctx.toast('Reading the rig…'); await chooseTemplate(f); }
    catch (err) { console.error(err); ctx.toast(err.message || String(err), 5); }
  });
  $('b-markers').onclick = () => setMarkerMode(!R.markers);
  $('b-rigit').onclick = rigIt;
  $('rb-rig').onclick = rigIt;
  $('rb-cancel').onclick = () => setMarkerMode(false);
  $('b-resetm').onclick = () => { if (R.work) { R.work.markers = JSON.parse(JSON.stringify(R.work.guess.markers)); syncLines(); } };
  $('b-tplclips').onclick = () => { if (R.tpl) ctx.openPicker(R.tpl.name, { root: R.tpl.root, clips: R.tpl.clips }); };

  // A model was opened (or replaced): forget the marker session, pick up a saved rig.
  function onModel() {
    if (R.markers) setMarkerMode(false);
    R.work = null;
    R.info = null;
    if (S.root) S.root.traverse((o) => { if (!R.info && o.userData && o.userData.polyforgeRig) R.info = o.userData.polyforgeRig; });
    renderPanel();
  }
  function onGeometryChanged() { R.work = null; if (R.markers) setMarkerMode(false); }

  renderPanel();
  return {
    attach, tick, onModel, onGeometryChanged, renderPanel, canCopyDirect, copyClip, withTemplateRest,
    get placing() { return R.markers; }, stopPlacing: () => setMarkerMode(false), get info() { return R.info; }, get template() { return R.tpl; }, state: R,
  };
}

// Copy animations between different humanoid skeletons (Mixamo, Quaternius,
// Meshy, Blockbench…), entirely in the browser.
//
// How: bones are matched by name (left upper arm ↔ "LeftArm", "upperarm_l",
// "UpperArm.L"…). Then, frame by frame, each matched bone gets the same change
// of world rotation the source bone had from its rest pose. The hips also copy
// the source's movement, scaled to the new character's size. This works best
// when both characters rest in a similar pose (both T-pose, or both A-pose).
//
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';

export function bonesOf(root) {
  const out = [];
  root.traverse((o) => { if (o.isBone) out.push(o); });
  return out;
}

// "mixamorig:LeftForeArm" / "lowerarm_l" / "DEF-forearm.L" -> "Lforearm"
export function canonBone(raw) {
  let n = String(raw || '').toLowerCase()
    .replace(/mixamorig\d*/g, '')
    .replace(/^(def|org|mch|bip\d*|jnt|bone)[_\-. ]+/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let side = '';
  if (n.startsWith('left')) { side = 'L'; n = n.slice(4); }
  else if (n.startsWith('right')) { side = 'R'; n = n.slice(5); }
  else {
    const keep = [];
    for (const t of n.split('_')) {
      if (t === 'l' || t === 'left') side = 'L';
      else if (t === 'r' || t === 'right') side = 'R';
      else keep.push(t);
    }
    n = keep.join('_');
  }
  n = n.replace(/_/g, '');
  if (/(thumb|index|middle|ring|pinky|finger|twist|roll|pole|target|jaw|tongue|hair|weapon|prop)/.test(n) || /^(ik|eye|ear)|ik$/.test(n)) return null;
  let part = null;
  if (/^(hips|pelvis)/.test(n)) part = 'hips';
  else if (/upleg|thigh|upperleg/.test(n)) part = 'upleg';
  else if (/forearm|lowerarm|elbow/.test(n)) part = 'forearm';
  else if (/upperarm|^arm\d*$/.test(n)) part = 'arm';
  else if (/shoulder|clavicle/.test(n)) part = 'shoulder';
  else if (/hand|wrist/.test(n)) part = 'hand';
  else if (/calf|shin|lowerleg|knee|^leg\d*$/.test(n)) part = 'leg';
  else if (/toe|ball/.test(n)) part = 'toe';
  else if (/foot|ankle/.test(n)) part = 'foot';
  else if (/neck/.test(n)) part = 'neck';
  else if (/head/.test(n) && !/top|end/.test(n)) part = 'head';
  else if (/spine|chest|torso|abdomen/.test(n)) part = 'spine';
  if (!part) return null;
  const sided = ['arm', 'forearm', 'hand', 'shoulder', 'upleg', 'leg', 'foot', 'toe'];
  if (sided.includes(part) && !side) return null;
  return sided.includes(part) ? side + part : part;
}

// Map of target bone -> source bone.
export function autoMap(dstBones, srcBones) {
  const group = (bones) => {
    const m = new Map();
    for (const b of bones) {
      const c = canonBone(b.name);
      if (!c) continue;
      if (!m.has(c)) m.set(c, []);
      m.get(c).push(b);
    }
    return m;
  };
  const D = group(dstBones), S = group(srcBones);
  const pairs = new Map();
  for (const [k, list] of D) {
    const sl = S.get(k);
    if (!sl) continue;
    if (k === 'spine' || k === 'neck') {
      // Chains of different lengths: spread evenly, first to first, last to last.
      list.forEach((b, i) => {
        const j = list.length === 1 ? 0 : Math.round((i * (sl.length - 1)) / (list.length - 1));
        pairs.set(b, sl[j]);
      });
    } else pairs.set(list[0], sl[0]);
  }
  return pairs;
}

// Bake a source clip onto the target skeleton. Both roots should be standing in
// their rest pose (no animation playing) when this is called.
// Which way a skeleton faces (yaw, radians; 0 = +Z), from its left/right limbs.
export function facingYaw(root) {
  root.updateMatrixWorld(true);
  const find = (k) => bonesOf(root).find((b) => canonBone(b.name) === k);
  const L = find('Larm') || find('Lupleg'), R = find('Rarm') || find('Rupleg');
  if (!L || !R) return null;
  const a = L.getWorldPosition(new THREE.Vector3()), b = R.getWorldPosition(new THREE.Vector3());
  const lr = a.sub(b);
  // facing = (left - right) x up
  return Math.atan2(-lr.z, lr.x);
}

// inPlace: drop the hips' drift across the ground (the game moves the character).
export function retargetClip(srcRoot, clip, dstRoot, { pairs = null, fps = 30, name = null, inPlace = false } = {}) {
  const srcBones = bonesOf(srcRoot), dstBones = bonesOf(dstRoot);
  pairs = pairs || autoMap(dstBones, srcBones);
  if (!pairs.size) throw new Error('No matching bones between the two skeletons.');
  // Face the source the same way as the target (a mocap file facing -Z would
  // otherwise play its moves mirrored front to back).
  const ys = facingYaw(srcRoot), yd = facingYaw(dstRoot);
  const savedYaw = srcRoot.rotation.y;
  if (ys !== null && yd !== null) srcRoot.rotation.y += yd - ys;

  // Remember rest transforms so nothing is left posed afterwards.
  const saved = srcBones.map((b) => [b, b.position.clone(), b.quaternion.clone(), b.scale.clone()]);
  srcRoot.updateMatrixWorld(true);
  dstRoot.updateMatrixWorld(true);

  const srcRestW = new Map(), dstRestW = new Map(), dstRestL = new Map(), parentRestW = new Map();
  for (const b of srcBones) srcRestW.set(b, b.getWorldQuaternion(new THREE.Quaternion()));
  for (const b of dstBones) {
    dstRestW.set(b, b.getWorldQuaternion(new THREE.Quaternion()));
    dstRestL.set(b, b.quaternion.clone());
    if (b.parent) parentRestW.set(b, b.parent.getWorldQuaternion(new THREE.Quaternion()));
  }
  const offsets = new Map();
  for (const [d, s] of pairs) offsets.set(d, srcRestW.get(s).clone().invert().multiply(dstRestW.get(d)));

  // Hips movement, scaled by hip height.
  let dHips = null, sHips = null;
  for (const [d, s] of pairs) if (canonBone(d.name) === 'hips') { dHips = d; sHips = s; }
  let hipScale = 1, sHipRest = null, dHipRest = null, dHipParentInv = null;
  if (dHips && sHips) {
    sHipRest = sHips.getWorldPosition(new THREE.Vector3());
    dHipRest = dHips.getWorldPosition(new THREE.Vector3());
    const sBase = srcRoot.getWorldPosition(new THREE.Vector3()), dBase = dstRoot.getWorldPosition(new THREE.Vector3());
    const sh = sHipRest.y - sBase.y, dh = dHipRest.y - dBase.y;
    hipScale = Math.abs(sh) > 1e-4 ? dh / sh : 1;
    dHipParentInv = dHips.parent ? dHips.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
  }

  const mixer = new THREE.AnimationMixer(srcRoot);
  const action = mixer.clipAction(clip);
  action.play();
  const frames = Math.max(2, Math.ceil(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const qValues = new Map(dstBones.map((b) => [b, new Float32Array(frames * 4)]));
  const pValues = dHips ? new Float32Array(frames * 3) : null;
  const pWorld = dHips ? [] : null;
  const order = dstBones;   // traverse order: parents before children
  const worldNow = new Map();
  const tmp = new THREE.Quaternion(), tw = new THREE.Quaternion(), local = new THREE.Quaternion(), pw = new THREE.Quaternion();
  const prev = new Map();
  const v = new THREE.Vector3();

  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, (f / (frames - 1)) * clip.duration);
    times[f] = t;
    mixer.setTime(t);
    srcRoot.updateMatrixWorld(true);
    worldNow.clear();
    for (const b of order) {
      if (b.parent && worldNow.has(b.parent)) pw.copy(worldNow.get(b.parent));
      else pw.copy(parentRestW.get(b) || tmp.identity());
      const s = pairs.get(b);
      if (s) s.getWorldQuaternion(tw).multiply(offsets.get(b));
      else tw.copy(pw).multiply(dstRestL.get(b));
      local.copy(pw).invert().multiply(tw);
      // Keep quaternions on one side so the interpolation doesn't spin.
      const p = prev.get(b);
      if (p && p.dot(local) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      prev.set(b, local.clone());
      worldNow.set(b, tw.clone());
      const arr = qValues.get(b);
      arr[f * 4] = local.x; arr[f * 4 + 1] = local.y; arr[f * 4 + 2] = local.z; arr[f * 4 + 3] = local.w;
    }
    if (pValues) pWorld.push(sHips.getWorldPosition(new THREE.Vector3()).sub(sHipRest).multiplyScalar(hipScale));
  }
  if (pValues) {
    if (inPlace && pWorld.length > 1) {
      // keep the sway, drop the drift
      const last = pWorld[pWorld.length - 1], first = pWorld[0];
      const dx = last.x - first.x, dz = last.z - first.z;
      pWorld.forEach((w, i) => { const k = i / (pWorld.length - 1); w.x -= dx * k; w.z -= dz * k; });
    }
    pWorld.forEach((w, f) => {
      v.copy(w).add(dHipRest).applyMatrix4(dHipParentInv);
      pValues[f * 3] = v.x; pValues[f * 3 + 1] = v.y; pValues[f * 3 + 2] = v.z;
    });
  }
  action.stop();
  mixer.uncacheRoot(srcRoot);
  for (const [b, p, q, s] of saved) { b.position.copy(p); b.quaternion.copy(q); b.scale.copy(s); }
  srcRoot.rotation.y = savedYaw;
  srcRoot.updateMatrixWorld(true);

  const tracks = [];
  for (const b of dstBones) tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, qValues.get(b)));
  if (pValues) tracks.push(new THREE.VectorKeyframeTrack(`${dHips.name}.position`, times, pValues));
  return new THREE.AnimationClip(name || clip.name, clip.duration, tracks);
}

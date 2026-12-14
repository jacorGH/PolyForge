// PolyForge — model preparation for the preview: toon materials (team parts
// marked, glow parts unlit), ink outlines that follow skinned meshes, and the
// size and facing the target game will use.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';
import { toonMaterial, modelOutlineMaterial, smoothHullGeometry } from './toon.js';

// Turn a loaded model into the preview look and size.
// def: { kind, height, scale, facing: '+z'|'-z'|'+x'|'-x', outline, outlinePx,
//        teamMaterials: ['team'], glowMaterials: ['glow'] }
// The preview's forward is -Z (like most three.js games); glTF models usually face +Z.
export function prepareModel(gltf, def = {}) {
  const scene = gltf.scene || gltf.scenes[0];
  const teamNames = (def.teamMaterials || ['team']).map((s) => s.toLowerCase());
  const glowNames = (def.glowMaterials || ['glow']).map((s) => s.toLowerCase());
  const isTeam = (n) => teamNames.some((t) => n.includes(t));
  const isGlow = (n) => glowNames.some((t) => n.includes(t));
  const converted = new Map();
  const convert = (m) => {
    if (!m) return m;
    if (converted.has(m)) return converted.get(m);
    const name = (m.name || '').toLowerCase();
    let out;
    if (isGlow(name)) {
      const c = m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0 ? m.emissive : (m.color || new THREE.Color(0x8fe9ff));
      out = new THREE.MeshBasicMaterial({ color: c.clone(), map: m.emissiveMap || m.map || null, vertexColors: !!m.vertexColors, transparent: !!m.transparent, opacity: m.opacity ?? 1 });
    } else {
      out = toonMaterial({
        color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
        map: m.map || null, vertexColors: !!m.vertexColors,
        transparent: !!m.transparent, opacity: m.opacity ?? 1, alphaTest: m.alphaTest || 0, side: m.side,
      });
      out.userData.team = isTeam(name);
    }
    out.name = m.name;
    converted.set(m, out);
    return out;
  };

  let skinned = false;
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    if (o.isSkinnedMesh) skinned = true;
    const mats = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    o.material = mats;
    o.castShadow = true;
    o.frustumCulled = !o.isSkinnedMesh;   // skinned bounds don't follow the pose
    const anyGlow = Array.isArray(mats) ? mats.every((m) => m.isMeshBasicMaterial) : mats.isMeshBasicMaterial;
    if (anyGlow || def.outline === false || !o.geometry.attributes.normal) continue;
    // Ink outline: an inflated back-face shell that follows the same bones.
    const hullGeo = smoothHullGeometry(o.geometry, o.isSkinnedMesh);
    const mat = modelOutlineMaterial(0x141924, def.outlinePx ?? 2, 900);
    let hull;
    if (o.isSkinnedMesh) {
      hull = new THREE.SkinnedMesh(hullGeo, mat);
      hull.position.copy(o.position); hull.quaternion.copy(o.quaternion); hull.scale.copy(o.scale);
      o.parent.add(hull);
      hull.bind(o.skeleton, o.bindMatrix);
      hull.frustumCulled = false;
    } else {
      hull = new THREE.Mesh(hullGeo, mat);
      o.add(hull);
    }
    hull.userData.isOutline = true;
  }

  // Size and turn it.
  const wrap = new THREE.Group();
  wrap.name = 'model';
  wrap.add(scene);
  const facing = def.facing || '+z';
  scene.rotation.y = facing === '+z' ? Math.PI : facing === '+x' ? Math.PI / 2 : facing === '-x' ? -Math.PI / 2 : 0;
  scene.updateMatrixWorld(true);
  if (def.height || def.scale) {
    const box = new THREE.Box3().setFromObject(scene);
    const h = Math.max(0.01, box.max.y - box.min.y);
    const s = def.scale || def.height / h;
    scene.scale.multiplyScalar(s);
    scene.updateMatrixWorld(true);
  }
  if (def.groundAtFeet !== false) {
    const box = new THREE.Box3().setFromObject(scene);
    if (isFinite(box.min.y)) scene.position.y -= box.min.y;
  }

  return { def, scene: wrap, skinned };
}

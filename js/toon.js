// PolyForge — the toon preview: 3-band hard cel shading and dark, constant-width
// "shell" outlines (inverted hull) that bend with skinned models.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

import * as THREE from 'three';

// Shared uniforms so every outline updates on resize / quality change.
export const OUTLINE_SHARED = {
  uResolution: { value: new THREE.Vector2(1, 1) },
  uPx: { value: 1 },
};

let _gradient = null;
export function gradientMap() {
  if (_gradient) return _gradient;
  // dark / mid / lit — hard steps, no blending.
  const data = new Uint8Array([
    96, 96, 96, 255,
    176, 176, 176, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  _gradient = tex;
  return tex;
}

export function toonMaterial(opts = {}) {
  return new THREE.MeshToonMaterial({ gradientMap: gradientMap(), ...opts });
}

const OUTLINE_FRAG = /* glsl */`
  uniform vec3 uColor;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    gl_FragColor = vec4(uColor, 1.0);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

// Average normals of vertices that share a position, so the hull has no
// cracks at hard edges (box corners become diagonal normals).
export function smoothHullGeometry(geo, keepSkin = false) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const acc = new Map();
  const keys = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 500)},${Math.round(pos.getY(i) * 500)},${Math.round(pos.getZ(i) * 500)}`;
    keys[i] = k;
    let a = acc.get(k);
    if (!a) { a = { x: 0, y: 0, z: 0, seen: new Set() }; acc.set(k, a); }
    // Count each distinct face direction once so corners stay symmetric.
    const nk = `${nor.getX(i).toFixed(2)},${nor.getY(i).toFixed(2)},${nor.getZ(i).toFixed(2)}`;
    if (!a.seen.has(nk)) {
      a.seen.add(nk);
      a.x += nor.getX(i); a.y += nor.getY(i); a.z += nor.getZ(i);
    }
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(keys[i]);
    const l = Math.hypot(a.x, a.y, a.z) || 1;
    out[i * 3] = a.x / l; out[i * 3 + 1] = a.y / l; out[i * 3 + 2] = a.z / l;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', pos.clone());
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  if (geo.index) g.setIndex(geo.index.clone());
  // Skinned hulls bend with the same bones as the body.
  if (keepSkin && geo.attributes.skinIndex) {
    g.setAttribute('skinIndex', geo.attributes.skinIndex.clone());
    g.setAttribute('skinWeight', geo.attributes.skinWeight.clone());
  }
  return g;
}

// Outline for imported (GLB) models: works on skinned meshes too, so the ink
// line bends with the animation. Same constant screen thickness as the rest.
const OUTLINE_SKIN_VERT = /* glsl */`
  uniform float uThickness;
  uniform float uFadeFar;
  uniform vec2 uResolution;
  uniform float uPx;
  #include <common>
  #include <skinning_pars_vertex>
  #include <fog_pars_vertex>
  void main() {
    #include <skinbase_vertex>
    #include <beginnormal_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vec3 vn = normalize(normalMatrix * objectNormal);
    vec4 clip = projectionMatrix * mvPosition;
    vec2 dir = (projectionMatrix * vec4(vn, 0.0)).xy;
    float l = length(dir);
    dir = l > 1e-5 ? dir / l : vec2(0.0);
    float dist = -mvPosition.z;
    float fade = 1.0 - smoothstep(uFadeFar * 0.45, uFadeFar, dist);
    clip.xy += dir * uThickness * uPx * fade * clip.w * 2.0 / uResolution;
    gl_Position = clip;
    #include <fog_vertex>
  }
`;
export function modelOutlineMaterial(color = 0x141924, thicknessPx = 2, fadeFar = 900) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uColor: { value: new THREE.Color(color) },
      uThickness: { value: thicknessPx },
      uFadeFar: { value: fadeFar },
      uResolution: OUTLINE_SHARED.uResolution,
      uPx: OUTLINE_SHARED.uPx,
    },
    vertexShader: OUTLINE_SKIN_VERT,
    fragmentShader: OUTLINE_FRAG,
    side: THREE.BackSide,
    fog: true,
  });
}

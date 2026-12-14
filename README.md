# PolyForge

A model workshop for games, in the browser, made for a phone. Take a raw model
(a Meshy download, a Blockbench export, a Quaternius character) to a
game-ready GLB: fewer triangles, painted parts, a skeleton, named animations,
small textures, plus the setup entry your game reads.

Everything happens on the device. Nothing is uploaded.

## Use it
Open the GitHub Pages address for this repo (Settings → Pages). To keep it as an
app on iPhone: in Safari tap **Share → Add to Home Screen**. After the first
visit it works offline.

From a game, link to it with the game's profile and a way back:
`https://<you>.github.io/polyforge/?profile=spires&return=https://<you>.github.io/spires-dead-overcast/`

## The steps
1. **Open** a GLB, glTF (single file), FBX or OBJ. Pick the game in **For** (a profile).
2. **Look and size:** kind (character, weapon, prop), height in metres, which way it faces, toon preview on or off.
3. **Fewer triangles:** tap the profile's target (for example *Trooper 8k*) and **REDUCE**. A quadric-error reducer keeps every surviving vertex as it was (UVs, normals, skin weights), so textures still fit and rigged models stay rigged. Do this first.
4. **Paint parts:** brush, fill-to-edge or whole piece. Colours can be Toon, **Team** (recolourable, material name `team_…`) or **Glow** (unlit, `glow_…`).
5. **Auto-rig:** **CHOOSE RIG FILE** (a rigged character such as any Quaternius Universal Animation Library GLB), **PLACE MARKERS** (drag the neck, hips, shoulder, elbow, wrist and knee dots if they're off), **RIG IT**. T-pose and A-pose models both work.
6. **Animations:** the rig file's clips open with the likely ones ticked for your profile. Same-skeleton clips copy exactly; other skeletons (Mixamo…) are retargeted. **Keep in place** removes root motion. Give clips the profile's names.
7. **Colour roles:** set any material to Toon, Team or Glow.
8. **Export:** texture size (1024 recommended), colour texture only, **EXPORT GLB**, **COPY SETUP ENTRY**. **EXPORT OBJ + MTL** for Blockbench and other apps (no skeleton).

## Game profiles
A profile is a small piece of JSON: the game's clip names (and which kinds of
clip each one matches), heights, triangle targets, classes, and how to write
the setup entry. Built in: **Any game (generic)** and **Spires: Dead Overcast**.
Tap **EDIT** to make your own copy, or **NEW** for a fresh one; yours are saved
on the device.

```json
{
  "id": "nightpaw",
  "name": "Nightpaw",
  "clips": [
    "idle",
    { "name": "run", "match": ["run", "walk"] },
    "jump", "fall", "land",
    { "name": "swipe", "match": ["attack"] }
  ],
  "loops": ["idle", "run", "fall"],
  "kinds": { "character": { "label": "Thief", "height": 1.2, "tris": 6000 } },
  "classes": [],
  "look": { "toon": true, "teamColor": "#2f7bf6" },
  "texture": 1024,
  "manifest": { "style": "generic", "folder": "models/" }
}
```

Clip kinds a `match` can use: idle, walk, run, jump, fall, land, fly, ski,
back, strafe, crouch, attack, shoot, throw, interact, hit, death, victory,
climb, swim.

## Offline libraries
three.js r160 is bundled into `js/vendor/` by the **Fetch offline libraries**
GitHub Action. It runs by itself the first time `.github/workflows/offline-libs.yml`
is pushed; you can run it again from the Actions tab. If it stops with a
permission error: Settings → Actions → General → Workflow permissions → **Read
and write permissions**, then run it again. Until then, PolyForge loads three.js
from the jsDelivr CDN.

## Files
```
index.html            the app
manifest.webmanifest  home-screen app details
sw.js                 offline cache
css/polyforge.css
js/boot.js            picks bundled or CDN three.js, then starts js/app.js
js/app.js             the app: panels, preview, export
js/profiles.js        game profiles and clip-name guessing
js/prepare.js         preview look and sizing (toon materials, outlines)
js/toon.js            cel shading and ink outlines
js/decimate.js        triangle reducer (quadric edge collapse)
js/autorig.js         auto-rig: voxels, marker guesses, skeleton fit, skin weights
js/rigui.js           auto-rig panel and copying clips onto the rig
js/retarget.js        bone matching and retargeting between skeletons
js/paint.js           part painting
js/objexport.js       OBJ + MTL writer
js/vendor/            three.js (filled in by the GitHub Action)
icons/
```

Copyright (c) 2026 Jacob Cooper. All rights reserved.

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
3. **Retopology** (like Blender's Voxel Remesh): rebuilds the whole surface as one clean, even, watertight mesh, cuts it to the triangle count you set, and bakes the original colours (textures and material colours) into a new texture. Use it on messy AI models, and on models the reducer can't shrink (many separate pieces, open edges). **Detail** sets the voxel size: thin parts (antennas, fingers) need more detail, and parts closer together than the voxel size join up. **UNDO REMESH** goes back until you rig.
4. **Fewer triangles:** tap the profile's target (for example *Trooper 8k*) and **REDUCE**. A quadric-error reducer keeps every surviving vertex as it was (UVs, normals, skin weights), so textures still fit and rigged models stay rigged. Corners that share a spot, UV and skin are treated as one, so "triangle soup" exports reduce too. If it stops early it says so: use Retopology first.
5. **Paint parts:** brush, fill-to-edge or whole piece. Colours can be Toon, **Team** (recolourable, material name `team_…`) or **Glow** (unlit, `glow_…`). Paint after reducing: on a 150k-triangle model each brush dab only covers a few tiny triangles.
6. **Auto-rig:** **CHOOSE RIG FILE** (a rigged character such as any Quaternius Universal Animation Library GLB), **PLACE MARKERS** (drag the neck, hips, shoulder, elbow, wrist and knee dots if they're off), **RIG IT**. T-pose and A-pose models both work. Where the model touches itself (a fist resting on a hip pouch) the joining triangles are cut, so the hand doesn't drag the hip along.
   **Fix weights:** shows which skin follows which bone as a heat map. **Pick bone** (or tap the model), then brush, fill an area or take a whole piece to make it follow that bone fully. **SOFTEN EDGES** blends where you painted; **UNDO** steps back. One finger paints, two fingers turn the view. Check with ▶ in Animations.
7. **Animations:** the rig file's clips open with the likely ones ticked for your profile. Same-skeleton clips copy exactly; other skeletons (Mixamo, mocap…) are retargeted and turned to face the same way. **Keep in place** removes root motion. Give clips the profile's names. **ADD ANIMATIONS** also opens **BVH** motion-capture files. **FREE ANIMATIONS…** lists free sources with their licences.
8. **Colour roles:** set any material to Toon, Team or Glow.
9. **Export:** texture size (1024 recommended), colour texture only, **EXPORT GLB**, **COPY SETUP ENTRY**. **EXPORT OBJ + MTL** for Blockbench and other apps (no skeleton).

## Free animations
Listed in the app under **7 · Animations → FREE ANIMATIONS…** (`js/sources.js`).
Check each page's licence before you ship, and credit the source.

| Source | Licence | Notes |
|---|---|---|
| Quaternius Universal Animation Library 1 and 2 | CC0 | Rig with one of its GLBs and every clip copies exactly. |
| KayKit Character Animations, Kenney Blocky Characters | CC0 | Retargeted. |
| CMU motion capture (BVH) | Free for any use; don't resell the raw data | 2,600 takes. Ship the retargeted clip. |
| Mixamo | Free with an Adobe account | Fine inside a game; don't share the raw files. Download FBX "Without Skin". |
| Rokoko Vision | Free tier, commercial use allowed | Film yourself; AI turns it into an animation (about 30 s of video a month free). |
| Rokoko Motion Library | 150 free moves, commercial use allowed | Needs the free Rokoko Studio app on a computer. |
| Anderson Rohr mocap packs | Commercial use, no credit needed | 130+ moves (FBX). |
| Bandai Namco Research Motion Dataset | **Non-commercial only** | For practice, not for store games. |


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
js/weightsui.js       Fix weights: heat map and weight brush
js/remesh.js          Retopology: voxel remesh and colour bake
js/sources.js         the free animation list
js/paint.js           part painting
js/objexport.js       OBJ + MTL writer
js/vendor/            three.js (filled in by the GitHub Action)
icons/
```

Copyright (c) 2026 Jacob Cooper. All rights reserved.

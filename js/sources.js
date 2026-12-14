// PolyForge — free animation sources, shown in the Animations panel.
// "fit": copy = same skeleton as the Quaternius rig PolyForge auto-rigs with
// (clips copy exactly); retarget = another skeleton (PolyForge converts it).
// "store": ok = fine inside a game you sell; no = not allowed in a game you sell.
// Checked December 2026: licences can change, so read the source's page.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

export const SOURCES = [
  {
    name: 'Quaternius Universal Animation Library',
    what: '120+ moves: idle, walk, jog, sprint in 8 directions, jumps, crouch, swim, climb, guns, melee, deaths.',
    licence: 'CC0 (free for anything)', store: 'ok', format: 'GLB / FBX', fit: 'copy',
    tip: 'The base set: rig with this file and its clips copy across exactly.',
    url: 'https://quaternius.itch.io/universal-animation-library',
  },
  {
    name: 'Quaternius Universal Animation Library 2',
    what: '130+ more (about 70% in the free version): combos, parkour, jump loop and land, throw, farming, zombie moves.',
    licence: 'CC0', store: 'ok', format: 'GLB / FBX', fit: 'copy',
    tip: 'Same skeleton as the first library, so the two mix freely.',
    url: 'https://quaternius.itch.io/universal-animation-library-2',
  },
  {
    name: 'Quaternius animation viewer',
    what: 'Watch every move from both libraries before downloading.',
    licence: '', store: 'ok', format: 'preview', fit: '',
    url: 'https://quaternius.com/animviewer.html',
  },
  {
    name: 'KayKit Character Animations',
    what: 'Stylised idle, walk, run, hop, jump, cheer, wave, defeat and more.',
    licence: 'CC0', store: 'ok', format: 'GLB / FBX', fit: 'retarget',
    url: 'https://opengameart.org/content/kaykit-character-animations',
  },
  {
    name: 'Kenney Blocky Characters',
    what: '27 animations on simple rigged characters.',
    licence: 'CC0', store: 'ok', format: 'GLB / FBX', fit: 'retarget',
    url: 'https://opengameart.org/content/blocky-characters',
  },
  {
    name: 'CMU Motion Capture Database',
    what: '2,600 motion-capture takes: walks, runs, jumps, sports, fights, dances, climbing, everyday moves.',
    licence: 'Free for any use; you may not resell the raw data', store: 'ok', format: 'BVH', fit: 'retarget',
    tip: 'Use the BVH versions (the GitHub copy below has them). Real mocap: lively but loose, so pick clean takes.',
    url: 'https://github.com/sfd158/cmu-mocap',
  },
  {
    name: 'Mixamo (Adobe)',
    what: 'Thousands of moves, free with an Adobe ID.',
    licence: 'Free in games; don\'t share the raw files', store: 'ok', format: 'FBX', fit: 'retarget',
    tip: 'Download "FBX Binary", "Without Skin", 30 fps. The site is easiest in a desktop-mode browser.',
    url: 'https://www.mixamo.com',
  },
  {
    name: 'Rokoko Vision (video to animation)',
    what: 'Film yourself doing a move; AI turns it into an animation. Free: about 30 seconds of video a month.',
    licence: 'Yours to use, commercial included', store: 'ok', format: 'FBX (BVH on paid plans)', fit: 'retarget',
    url: 'https://rokoko.com/products/video',
  },
  {
    name: 'Rokoko Motion Library',
    what: '150 free studio mocap moves (needs the free Rokoko Studio app on a computer).',
    licence: 'Commercial use allowed', store: 'ok', format: 'FBX / BVH', fit: 'retarget',
    url: 'https://rokoko.com/pricing/',
  },
  {
    name: 'Anderson Rohr free mocap packs',
    what: '130+ mocap moves (sports, action, everyday) on UE5, Rokoko and iClone skeletons.',
    licence: 'Commercial use, no credit needed', store: 'ok', format: 'FBX', fit: 'retarget',
    url: 'https://www.cgchannel.com/?p=178935',
  },
  {
    name: 'Bandai Namco Research motion dataset',
    what: '3,000 styled moves (happy, tired, angry walks, fights, dances).',
    licence: 'Non-commercial only (CC BY-NC)', store: 'no', format: 'BVH', fit: 'retarget',
    tip: 'Fine for testing and prototypes, not for a game you sell.',
    url: 'https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset',
  },
];

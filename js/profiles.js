// PolyForge — game profiles.
// A profile says what a game wants from a model: its clip names, how big things
// are, how many triangles to aim for, and how to write the setup entry the game
// reads. Built-in profiles can't be changed, but EDIT makes your own copy;
// your own profiles live on this phone (in the browser's storage).
// Copyright (c) 2026 Jacob Cooper. All rights reserved.

// What a library clip does, from its name. More specific rules come first.
export const INTENTS = [
  ['fall', /(jump|fall).*(loop|idle)|falling|in_?air|midair/],
  ['land', /land/],
  ['jump', /jump/],
  ['ski', /^ski|_ski|ski_|skiing/],
  ['fly', /jet|fly|hover/],
  ['back', /(back|bwd|backward)(?!pack)/, /(run|walk|jog)/],
  ['strafe', /strafe|(left|right).*(run|walk|jog)|(run|walk|jog).*(left|right)/],
  ['crouch', /crouch|sneak/],
  ['swim', /swim/],
  ['climb', /climb/],
  ['idle', /idle|stand/],
  ['walk', /walk/],
  ['run', /sprint|run|jog/],
  ['shoot', /shoot|fire|aim|pistol|rifle|gun/],
  ['attack', /attack|punch|slash|sword|melee|kick|cast|spell|swing|combo/],
  ['throw', /throw/],
  ['interact', /interact|pick|place|plant|use|open|harvest|consume|chop/],
  ['hit', /hit|hurt|damage|knock/],
  ['death', /death|die|dying|dead|defeat/],
  ['victory', /victory|cheer|dance|wave|yes|celebrat/],
];
export const INTENT_NAMES = INTENTS.map((r) => r[0]);
export function intentOf(name) {
  const n = String(name || '').toLowerCase();
  for (const [k, re, also] of INTENTS) if (re.test(n) && (!also || also.test(n))) return k;
  return '';
}

const clip = (name, match = [name]) => ({ name, match });

export const BUILT_IN = [
  {
    id: 'generic',
    name: 'Any game (generic)',
    builtIn: true,
    clips: ['idle', 'walk', 'run', 'jump', 'fall', 'land', 'crouch', 'attack', 'shoot', 'throw', 'interact', 'hit', 'death', 'victory', 'climb', 'swim'].map((n) => clip(n)),
    loops: ['idle', 'walk', 'run', 'fall', 'crouch', 'climb', 'swim'],
    kinds: {
      character: { label: 'Character', height: 1.8, tris: 10000 },
      weapon: { label: 'Weapon', height: 0, tris: 2500 },
      prop: { label: 'Prop', height: 0, tris: 4000 },
    },
    classes: [],
    look: { toon: false, teamColor: '#2f7bf6' },
    texture: 1024,
    manifest: { style: 'generic', folder: 'models/', hint: 'Keep it next to the GLB: it says what each clip is for.' },
  },
  {
    id: 'spires',
    name: 'Spires: Dead Overcast',
    builtIn: true,
    clips: [
      clip('idle'), clip('run', ['run', 'walk']), clip('back'), clip('strafe'), clip('ski'), clip('jet', ['fly']),
      clip('fall'), clip('land'), clip('fire', ['shoot', 'attack']), clip('throw'), clip('deploy', ['interact']),
      clip('death'), clip('victory'),
    ],
    loops: ['idle', 'run', 'back', 'strafe', 'ski', 'jet', 'fall'],
    kinds: {
      character: { label: 'Trooper', height: 1.85, tris: 8000, as: 'trooper' },
      weapon: { label: 'Weapon', height: 0, tris: 2000 },
      prop: { label: 'Prop', height: 0, tris: 3000 },
    },
    classes: ['assault', 'scout', 'engineer', 'heavy'],
    look: { toon: true, teamColor: '#2f7bf6' },
    texture: 1024,
    manifest: { style: 'spires', folder: 'models/', hint: 'Paste it inside "models" in assets/manifest.json, and put the GLB in assets/models/.' },
  },
];

const KEY = 'polyforge.profiles.v1';
const LAST = 'polyforge.profile.last';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
};

export function loadProfiles() {
  let mine = [];
  try { mine = JSON.parse(store.get(KEY) || '[]'); } catch { mine = []; }
  return [...BUILT_IN, ...mine.filter((p) => p && p.id && !BUILT_IN.some((b) => b.id === p.id)).map(normalize)];
}
export function saveCustom(list) {
  return store.set(KEY, JSON.stringify(list.filter((p) => !p.builtIn).map(({ builtIn, ...p }) => p)));
}
export function rememberProfile(id) { store.set(LAST, id); }
export function lastProfile() { return store.get(LAST); }

// Fill in anything a hand-edited profile left out.
export function normalize(p) {
  const base = BUILT_IN[0];
  const out = { ...base, ...p, builtIn: false };
  out.clips = (Array.isArray(p.clips) ? p.clips : base.clips).map((c) => (typeof c === 'string' ? clip(c) : { name: String(c.name), match: Array.isArray(c.match) ? c.match : [c.name] }));
  out.loops = Array.isArray(p.loops) ? p.loops : out.clips.filter((c) => base.loops.includes(c.name)).map((c) => c.name);
  out.kinds = { ...base.kinds, ...(p.kinds || {}) };
  for (const k of Object.keys(base.kinds)) out.kinds[k] = { ...base.kinds[k], ...(out.kinds[k] || {}) };
  out.classes = Array.isArray(p.classes) ? p.classes : [];
  out.look = { ...base.look, ...(p.look || {}) };
  out.manifest = { ...base.manifest, ...(p.manifest || {}) };
  return out;
}
// Check a profile typed in by hand. Returns an error message or ''.
export function validate(p) {
  if (!p || typeof p !== 'object') return 'It needs to be one { … } object.';
  if (!p.id || !/^[a-z0-9_-]+$/i.test(p.id)) return '"id" needs to be a short name with letters, numbers, - or _.';
  if (!p.name) return 'Give it a "name".';
  if (p.clips && !Array.isArray(p.clips)) return '"clips" needs to be a list, like ["idle", "run"].';
  return '';
}
// A fresh copy of a profile to edit.
export function editableCopy(p) {
  const { builtIn, ...rest } = p;
  return builtIn ? { ...JSON.parse(JSON.stringify(rest)), id: `${rest.id}-mine`, name: `${rest.name} (mine)` } : JSON.parse(JSON.stringify(rest));
}

// Which profile clip a library clip is probably for, and how good a match.
export function guessClip(name, profile) {
  const intent = intentOf(name);
  if (!intent) return { clip: '', score: 0 };
  let best = '', rank = Infinity;
  for (const c of profile.clips) {
    const i = c.match.indexOf(intent);
    if (i >= 0 && i < rank) { rank = i; best = c.name; }
  }
  if (!best) return { clip: '', score: 0 };
  const n = String(name).toLowerCase();
  let s = 10 - Math.min(9, n.length / 6) - rank * 3;
  if (profile.loops.includes(best)) { if (/loop/.test(n)) s += 6; if (/start|exit|end|enter|stop|land|break/.test(n) && intent !== 'land') s -= 8; }
  else if (/loop/.test(n)) s -= 3;
  if (intent === 'idle' && /^idle(_loop)?$/.test(n)) s += 8;
  if (/zombie|carry|phone|lantern|rail|shield|farm|_no_|call|talk/.test(n)) s -= 4;
  return { clip: best, score: s };
}
// For each profile clip, the best library clip. Returns Map(index -> clip name).
export function bestPicks(names, profile, taken = new Set()) {
  const best = new Map();
  names.forEach((nm, i) => {
    const { clip: g, score } = guessClip(nm, profile);
    if (!g || taken.has(g)) return;
    if (!best.has(g) || score > best.get(g).score) best.set(g, { i, score });
  });
  return new Map([...best].map(([g, v]) => [v.i, g]));
}

// The setup entry the game reads.
export function manifestEntry(profile, { name, kind, height, facing, classes, clips }) {
  const k = profile.kinds[kind] || {};
  const file = `${profile.manifest.folder || ''}${name}.glb`;
  if (profile.manifest.style === 'spires') {
    const e = { file, kind: k.as || kind, height: height || undefined, facing };
    if (kind === 'character' && classes.length) e.classes = classes;
    return { [name]: e };
  }
  return { [name]: { file, kind, height: height || undefined, facing, clips } };
}

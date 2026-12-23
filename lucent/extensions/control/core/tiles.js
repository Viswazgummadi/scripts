// SPDX-License-Identifier: GPL-3.0-or-later
// Which tiles exist, what they are called in the settings file, which Settings page each opens,
// and the rules for the order the user chose. Pure, so the rules are tested (tests/).
//
// A tile's id comes from the class GNOME (or an extension) built it from: stable across sessions
// and languages, unlike its title (Wi-Fi's title is the network's name).

// GNOME's own tiles (GNOME 51), and ours.
export const CATALOGUE = {
    NMWiredToggle: {id: 'wired', settings: ['network']},
    NMWirelessToggle: {id: 'wifi', settings: ['wifi']},
    LucentHotspotToggle: {id: 'hotspot', settings: ['wifi']},
    BluetoothToggle: {id: 'bluetooth', settings: ['bluetooth']},
    PowerProfilesToggle: {id: 'power-mode', settings: ['power']},
    NightLightToggle: {id: 'night-light', settings: ['display', 'night-light']},
    DarkModeToggle: {id: 'dark-style', settings: ['background']},
    DoNotDisturbToggle: {id: 'dnd', settings: ['notifications']},
    RfkillToggle: {id: 'airplane', settings: ['wifi']},
    NMVpnToggle: {id: 'vpn', settings: ['network']},
    NMModemToggle: {id: 'mobile', settings: ['wwan']},
    NMBluetoothToggle: {id: 'bt-network', settings: ['bluetooth']},
    RotationToggle: {id: 'rotation', settings: ['display']},
    KeyboardBrightnessToggle: {id: 'keyboard-light', settings: ['keyboard']},
    PowerToggle: {id: 'battery', settings: ['power']},
};

// Sliders and the header: not tiles, but they open a Settings page too.
export const SLIDER_SETTINGS = {
    OutputStreamSlider: ['sound'],
    InputStreamSlider: ['sound'],
    BrightnessItem: ['display'],
};

// Shown on a new machine, in this order (the ones a machine lacks are skipped).
export const DEFAULT_SHOWN = ['wired', 'wifi', 'hotspot', 'bluetooth', 'power-mode', 'night-light'];

// Every tile GNOME or we may offer: hidden unless chosen. A tile not in here that turns up (another
// extension's) is new, and new tiles are shown.
export const KNOWN = Object.values(CATALOGUE).map(c => c.id);

const GENERIC = new Set(['QuickToggle', 'QuickMenuToggle', 'QuickSettingsItem', '']);

// The id of a tile: its class's, or for another extension's tile, its class name (or, for a
// plain QuickToggle, its title or icon at first sight) behind "ext:".
export function tileId(className, title = '', iconName = '') {
    const known = CATALOGUE[className];
    if (known)
        return known.id;
    const name = GENERIC.has(className ?? '') ? (title || iconName || 'tile') : className;
    return `ext:${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

// The Settings page (gnome-control-center arguments) for a tile id, or null.
export function settingsFor(id) {
    return Object.values(CATALOGUE).find(c => c.id === id)?.settings ?? null;
}

// ---- the user's choice --------------------------------------------------------------------------
// saved: {tiles: [shown ids, in order], known: [every id seen]} (either may be missing).
// present: the ids of the tiles that exist right now.
// Returns {tiles, known, changed}: a tile seen for the first time is added to the shown ones (at
// the end), never hidden silently; ids that are not present stay in the lists (hardware that comes
// back keeps its place) but are not shown; duplicates go.
export function merge(saved, present) {
    const tiles = unique(Array.isArray(saved?.tiles) ? saved.tiles : DEFAULT_SHOWN);
    const known = unique([...KNOWN, ...(Array.isArray(saved?.known) ? saved.known : []), ...tiles]);
    let changed = !Array.isArray(saved?.tiles) || tiles.length !== (saved?.tiles?.length ?? 0);
    for (const id of present) {
        if (known.includes(id))
            continue;
        known.push(id);
        tiles.push(id);
        changed = true;
    }
    if (!Array.isArray(saved?.known) || known.length !== saved.known.length)
        changed = true;
    return {tiles, known, changed};
}

// The tiles to show, in order: the chosen ones that exist.
export function shown(tiles, present) {
    const here = new Set(present);
    return tiles.filter(id => here.has(id));
}

// The tiles to offer under "More tiles": those that exist and are not chosen, in GNOME's order.
export function more(tiles, present) {
    const chosen = new Set(tiles);
    return present.filter(id => !chosen.has(id));
}

// Move `id` so it lands at `index` among the SHOWN tiles (the ones present), keeping the absent
// ones where they were relative to their neighbours. Adds it when it was hidden.
export function moveTo(tiles, present, id, index) {
    const visible = shown(tiles, present).filter(t => t !== id);
    const at = Math.max(0, Math.min(index, visible.length));
    const rest = tiles.filter(t => t !== id);
    if (at >= visible.length) {
        // after the last shown one (or at the very end when none is shown)
        const last = visible.at(-1);
        const i = last ? rest.indexOf(last) + 1 : rest.length;
        rest.splice(i, 0, id);
    } else {
        rest.splice(rest.indexOf(visible[at]), 0, id);
    }
    return rest;
}

export function hide(tiles, id) {
    return tiles.filter(t => t !== id);
}

// Add a hidden tile at the end of the shown ones.
export function add(tiles, present, id) {
    return moveTo(tiles, present, id, Infinity);
}

// Back to a new machine's choice (tiles of other extensions are kept, at the end).
export function reset(present) {
    const ours = new Set(KNOWN);
    return [...DEFAULT_SHOWN, ...present.filter(id => !ours.has(id))];
}

// ---- how each one looks ---------------------------------------------------------------------------
// The tiles block has four columns; a size is how many of them a tile takes.
export const COLUMNS = 4;
export const SIZES = {small: 1, medium: 2, wide: 4};
// The disc behind an icon: its corner radius as a part of its size.
export const SHAPES = {circle: 0.5, soft: 0.32, square: 0.12};
export const ICON_SIZE = {min: 12, max: 28, usual: 18};
// GNOME's round buttons at the top right, by class.
export const BUTTONS = {ScreenshotItem: 'screenshot', SettingsItem: 'settings', LockItem: 'lock', ShutdownItem: 'power'};

// v: the settings ({shape, iconSize, look: {id: {size, shape, icon}}}); wide: GNOME made it full width.
// Whatever a hand-edited file holds, this is something that can be drawn.
export function lookOf(v, id, wide = false) {
    const own = (v?.look && typeof v.look === 'object' ? v.look[id] : null) ?? {};
    const pick = (set, ...names) => names.find(n => typeof n === 'string' && Object.hasOwn(set, n));
    const size = pick(SIZES, own.size, wide ? 'wide' : 'medium');
    const wanted = Number(v?.iconSize);
    return {
        size, span: SIZES[size], shape: pick(SHAPES, own.shape, v?.shape, 'circle'),
        icon: typeof own.icon === 'string' && own.icon ? own.icon : null,
        iconSize: Number.isFinite(wanted) && v?.iconSize !== null
            ? Math.round(Math.max(ICON_SIZE.min, Math.min(ICON_SIZE.max, wanted))) : ICON_SIZE.usual,
    };
}

// Ours: the pencil, that opens the Goldengate app where all this is arranged.
export const EDIT = 'edit';

// The header's buttons to show, in order: those at its left end and those at its right end.
export function buttonsOf(v) {
    const all = [...Object.values(BUTTONS), EDIT];
    const list = (given, usual) => (Array.isArray(given) ? unique(given).filter(b => all.includes(b)) : usual);
    const right = list(v?.buttons, Object.values(BUTTONS));
    return {left: list(v?.buttonsLeft, [EDIT]).filter(b => !right.includes(b)), right};
}

function unique(list) {
    return [...new Set(list.filter(x => typeof x === 'string' && x))];
}

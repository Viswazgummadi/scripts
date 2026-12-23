// SPDX-License-Identifier: GPL-3.0-or-later
// Which side of the top bar each item is on, and in what order. Pure, so the rules are tested (tests/).
export const SIDES = ['left', 'center', 'right'];
export const ZONES = [...SIDES, 'tray']; // tray: behind the arrow

// The names the settings use for items whose own name is long or changes from one login to the next.
const KEYS = {dateMenu: 'clock', 'lucent-tiles-system': 'system', 'lucent-tiles-drawer': 'drawer'};

// role: the item's name in the panel; appId: a tray icon's own id (its role has a bus address in it)
export function keyOf(role, appId = null) {
    return role.startsWith('appindicator-') ? `tray:${appId || 'icon'}` : KEYS[role] ?? role;
}

// The settings' `bar`, or null when it holds nothing usable (then the older `tiles` places count).
// An item named twice is where it is named first.
export function wanted(bar) {
    if (typeof bar !== 'object' || bar === null || !ZONES.some(z => Array.isArray(bar[z])))
        return null;
    const seen = new Set();
    return Object.fromEntries(ZONES.map(z => [z, (Array.isArray(bar[z]) ? bar[z] : [])
        .filter(k => typeof k === 'string' && k && !seen.has(k) && seen.add(k))]));
}

// now: {zone: [keys]} as the bar is; want: the same, as chosen. Items the choice does not name stay on
// their side: before the chosen ones on the right, after them elsewhere, so the outer end keeps what
// was put there. Items that are not here now are skipped.
export function arrange(now, want) {
    const here = new Set(ZONES.flatMap(z => now[z] ?? []));
    const named = new Set(ZONES.flatMap(z => want[z] ?? []));
    return Object.fromEntries(ZONES.map(z => {
        const chosen = (want[z] ?? []).filter(k => here.has(k)), rest = (now[z] ?? []).filter(k => !named.has(k));
        return [z, z === 'right' ? [...rest, ...chosen] : [...chosen, ...rest]];
    }));
}

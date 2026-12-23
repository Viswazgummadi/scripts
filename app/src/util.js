// SPDX-License-Identifier: GPL-3.0-or-later
// Rules without any window or file in them, so tests/ can check each one.

export function getPath(root, path) {
    return path.split('.').reduce((node, key) => (node === null || node === undefined ? undefined : node[key]), root);
}

// Sets a dotted path in place; anything in the way that is not an object is replaced by one.
export function setPath(root, path, value) {
    const keys = path.split('.');
    let node = root;
    for (const key of keys.slice(0, -1)) {
        if (typeof node[key] !== 'object' || node[key] === null || Array.isArray(node[key]))
            node[key] = {};
        node = node[key];
    }
    node[keys.at(-1)] = value;
    return root;
}

export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// The nearest step, without 0.30000000000000004.
export function snap(value, {min, max, step}) {
    const digits = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) + 1;
    return Number(clamp(min + Math.round((value - min) / step) * step, min, max).toFixed(digits));
}

// What a control may show for whatever a hand-edited file holds: the value when it makes sense,
// else the default. (Out-of-range numbers show at the end of the slider, and stay as they are in the file.)
export function coerce(setting, raw, fallback) {
    switch (setting.kind) {
    case 'toggle':
        return typeof raw === 'boolean' ? raw : Boolean(fallback);
    case 'range': {
        const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
        const f = Number(fallback);
        return clamp(Number.isFinite(n) ? n : Number.isFinite(f) ? f : setting.min, setting.min, setting.max);
    }
    case 'choice':
        return setting.choices.some(([id]) => id === raw) ? raw
            : setting.choices.some(([id]) => id === fallback) ? fallback : setting.choices[0][0];
    case 'data': // a list or a table: whoever uses it checks what is in it
        return raw ?? fallback;
    default:
        return typeof raw === 'string' ? raw : String(fallback ?? '');
    }
}

// ---- kitty.conf: "key value" lines, the last one wins, "#" starts a comment line ------------------
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function confGet(text, key) {
    const all = [...text.matchAll(new RegExp(`^[ \\t]*${escape(key)}[ \\t]+(.*?)[ \\t]*$`, 'gm'))];
    return all.length ? all.at(-1)[1] : undefined;
}

export function confSet(text, key, value) {
    const all = [...text.matchAll(new RegExp(`^([ \\t]*${escape(key)}[ \\t]+)(.*?)[ \\t]*$`, 'gm'))];
    if (!all.length)
        return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${key} ${value}\n`;
    const m = all.at(-1);
    return text.slice(0, m.index) + m[1] + value + text.slice(m.index + m[0].length);
}

// ---- micro's settings.json has // comments: change one string value, leave every other byte ------
export function jsoncGet(text, key) {
    return text.match(new RegExp(`^[ \\t]*"${escape(key)}"[ \\t]*:[ \\t]*"([^"]*)"`, 'm'))?.[1];
}

export function jsoncSet(text, key, value) {
    const re = new RegExp(`^([ \\t]*"${escape(key)}"[ \\t]*:[ \\t]*)"[^"]*"`, 'm');
    if (re.test(text))
        return text.replace(re, (m, head) => head + JSON.stringify(value));
    const brace = text.indexOf('{');
    if (brace < 0)
        return `{\n    ${JSON.stringify(key)}: ${JSON.stringify(value)}\n}\n`;
    const rest = text.slice(brace + 1);
    const empty = rest.replace(/\/\/.*$/gm, '').trim().startsWith('}');
    return `${text.slice(0, brace + 1)}\n    ${JSON.stringify(key)}: ${JSON.stringify(value)}${empty ? '' : ','}${rest}`;
}

// ---- colour -------------------------------------------------------------------------------------
const lin = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
// The accent, darkened only as far as white text on it needs (WCAG AA, 4.5).
export function accentFill(rgb) {
    let c = [...rgb];
    for (let i = 0; i < 40 && contrast(c, [1, 1, 1]) < 4.5; i++)
        c = c.map(v => v * 0.96);
    return c;
}
export function hex(text) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(text ?? '').trim());
    return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255) : null;
}

// ---- search ----------------------------------------------------------------------------------------
const words = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9+]+/).filter(Boolean);

// one letter wrong, missing, doubled or swapped still finds a word of five or more letters
function near(a, b) {
    if (a.length < 5 || Math.abs(a.length - b.length) > 1)
        return false;
    let i = 0;
    while (i < a.length && a[i] === b[i])
        i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) ||
        (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function wordScore(q, word) {
    if (word === q)
        return 10;
    if (word.startsWith(q))
        return 7;
    if (q.length > 2 && word.includes(q))
        return 3;
    return near(q, word) || (word.length > q.length && near(q, word.slice(0, q.length))) ? 2 : 0;
}

// Every word typed must be found somewhere; the name counts most, then its page, then the rest.
export function score(query, {label, part = '', hint = '', keywords = ''}) {
    const q = words(query);
    if (!q.length)
        return 0;
    const fields = [[words(label), 4], [words(part), 2.5], [words(keywords), 2], [words(hint), 1]];
    let total = 0;
    for (const w of q) {
        let best = 0;
        for (const [list, weight] of fields) {
            list.forEach((word, i) => {
                const s = wordScore(w, word) * weight;
                best = Math.max(best, s && i === 0 ? s + 1 : s);
            });
        }
        if (!best)
            return 0;
        total += best;
    }
    return total / q.length;
}

// ---- the dock's swell ------------------------------------------------------------------------------
// How much an icon `distance` icons from the pointer grows.
export function swell(distance, magnification, reach) {
    const d = Math.abs(distance) / Math.max(0.01, reach);
    return d >= 1 ? 1 : 1 + (magnification - 1) * (1 + Math.cos(Math.PI * d)) / 2;
}

// Lucent's rule for other monitors: sizes are drawn for 1440 px of height (lucent/shared/fit.js).
export const fit = height => clamp((height / 1440) ** 0.6, 0.6, 1.6);

// ---- the camera over the miniature -----------------------------------------------------------------
// Shows `region` (or the whole desktop, null) in a view of vw x vh, as {x, y, scale}: the desktop
// point in the middle of the view. Never closer than `closest`, never past the desktop's edges.
export function camera(region, desk, vw, vh, closest = 1) {
    const whole = Math.min(vw / desk.w, vh / desk.h);
    if (!region)
        return {x: desk.w / 2, y: desk.h / 2, scale: whole};
    const scale = clamp(Math.min(vw / region.w, vh / region.h), whole, Math.max(whole, closest));
    const axis = (at, size, view) => {
        const half = view / scale / 2;
        return half * 2 >= size ? size / 2 : clamp(at, half, size - half);
    };
    return {
        x: axis(region.x + region.w / 2, desk.w, vw),
        y: axis(region.y + region.h / 2, desk.h, vh),
        scale,
    };
}

export function ago(seconds) {
    const n = (v, unit) => `${v} ${unit}${v === 1 ? '' : 's'} ago`;
    if (seconds < 60)
        return 'just now';
    if (seconds < 3600)
        return n(Math.floor(seconds / 60), 'minute');
    if (seconds < 86400)
        return n(Math.floor(seconds / 3600), 'hour');
    return n(Math.floor(seconds / 86400), 'day');
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The rules of the drag-and-drop boards (board.js), without any window in them: how tiles flow into
// rows, which place a dragged one is nearest to, and the springs everything moves on.

export const COLUMNS = 4;
export const SIZES = {small: 1, medium: 2, wide: 4};
export const SHAPES = {circle: 0.5, soft: 0.32, square: 0.12};

// Lucent Control's packing (extensions/control/core/blocks.js; tests/run.js holds the two together):
// each tile goes in the first row with room for its span.
export function packRows(list, cols = COLUMNS) {
    const rows = [];
    for (const it of list) {
        const span = Math.max(1, Math.min(it.span ?? 1, cols));
        let row = rows.find(r => r.used + span <= cols);
        if (!row)
            rows.push(row = {used: 0, items: []});
        row.used += span;
        row.items.push({...it, span});
    }
    return rows.map(r => r.items);
}

// items: [{id, span}] -> {rects: {id: {x, y, w, h}}, order: as read, bottom}
export function flow(items, {x = 0, y = 0, width, height, gap = 8, cols = COLUMNS}) {
    const rects = {}, order = [];
    const edge = c => c * (width + gap) / cols;
    const rows = packRows(items, cols);
    rows.forEach((row, r) => {
        let col = 0;
        for (const {id, span} of row) {
            rects[id] = {x: x + edge(col), y: y + r * (height + gap), w: edge(col + span) - gap - edge(col), h: height};
            order.push(id);
            col += span;
        }
    });
    return {rects, order, bottom: y + Math.max(0, rows.length * (height + gap) - gap)};
}

// Lucent Tiles' rule for the top bar (extensions/tiles/bar.js; tests/run.js holds the two together).
export const SIDES = ['left', 'center', 'right'];
export const ZONES = [...SIDES, 'tray'];
export function arrangeBar(now, want) {
    const here = new Set(ZONES.flatMap(z => now[z] ?? []));
    const named = new Set(ZONES.flatMap(z => want[z] ?? []));
    return Object.fromEntries(ZONES.map(z => {
        const chosen = (want[z] ?? []).filter(k => here.has(k)), rest = (now[z] ?? []).filter(k => !named.has(k));
        return [z, z === 'right' ? [...rest, ...chosen] : [...chosen, ...rest]];
    }));
}

// The saved order again after a change to only those of it that can be seen: the unseen ones stay
// right after the one they followed, so they are back in their place when they can be seen.
export function weave(saved, order, unseen) {
    const next = [...order];
    saved.forEach((id, i) => {
        if (!unseen.includes(id) || next.includes(id))
            return;
        const before = saved.slice(0, i).reverse().find(b => next.includes(b));
        next.splice(before === undefined ? 0 : next.indexOf(before) + 1, 0, id);
    });
    return next;
}

export const without = (lists, id) =>
    Object.fromEntries(Object.entries(lists).map(([zone, ids]) => [zone, ids.filter(i => i !== id)]));

export function placed(lists, id, zone, index) {
    const next = without(lists, id);
    next[zone].splice(index, 0, id);
    return next;
}

// Where a thing held with its middle at (x, y) belongs: every place it could go is laid out for real,
// and the one whose middle is nearest wins. That is right for any mix of sizes. `now` is the place it
// has: another must be nearer by `stick` px, so it never flickers on a border.
export function nearestPlace(lists, id, zones, rectOf, x, y, now = null, stick = 8) {
    let best = null;
    const rest = without(lists, id);
    for (const zone of zones) {
        for (let index = 0; index <= rest[zone].length; index++) {
            const r = rectOf(placed(rest, id, zone, index));
            if (!r)
                continue;
            const own = now && now.zone === zone && now.index === index;
            const d = Math.hypot(r.x + r.w / 2 - x, r.y + r.h / 2 - y) - (own ? stick : 0);
            if (!best || d < best.d)
                best = {zone, index, d};
        }
    }
    return best && {zone: best.zone, index: best.index};
}

// The choice whose extent is nearest to `px`: choices [{value, extent}].
export const nearestSize = (choices, px) =>
    choices.reduce((a, b) => (Math.abs(b.extent - px) < Math.abs(a.extent - px) ? b : a));

// Past the ends a pull goes on, ever more slowly.
export function rubber(px, lo, hi, give = 26) {
    const over = d => give * (1 - Math.exp(-d / (give * 2)));
    return px < lo ? lo - over(lo - px) : px > hi ? hi + over(px - hi) : px;
}

// A damped spring. It keeps its speed when its target moves, so nothing ever starts or stops with a jerk.
export class Spring {
    constructor(value, {stiffness = 460, damping = 0.86} = {}) {
        this.v = this.to = value;
        this.speed = 0;
        this._k = stiffness;
        this._c = 2 * damping * Math.sqrt(stiffness);
    }

    get resting() {
        return this.v === this.to && this.speed === 0;
    }

    jump(value) {
        this.v = this.to = value;
        this.speed = 0;
    }

    // Returns whether it is still moving. near: how close counts as there.
    step(dt, near = 0.05) {
        if (this.resting)
            return false;
        const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
        for (let i = 0; i < n; i++) {
            this.speed += (this._k * (this.to - this.v) - this._c * this.speed) * h;
            this.v += this.speed * h;
        }
        if (Math.abs(this.to - this.v) < near && Math.abs(this.speed) < near * 12)
            this.jump(this.to);
        return !this.resting;
    }
}

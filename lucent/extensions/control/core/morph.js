// SPDX-License-Identifier: GPL-3.0-or-later
// One rounded rectangle changing into another: the glass under the notification list as it turns
// from the cards into the quiet "no notifications" block and back.
//
// The start is fixed when the change begins; the end is asked for again every frame, since the
// place it heads for can still be moving (a card that is still being laid out).

// Slow at both ends: the block leaves its start gently and settles into its end.
export function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function mix(a, b, k) {
    return a + (b - a) * k;
}

export class Morph {
    // from: {x, y, width, height, radius}; duration and start in ms
    constructor(from, duration, start) {
        this.from = {...from};
        this.duration = Math.max(0, duration);
        this.start = start;
    }

    progress(now) {
        if (this.duration <= 0)
            return 1;
        return Math.max(0, Math.min(1, (now - this.start) / this.duration));
    }

    done(now) {
        return this.progress(now) >= 1;
    }

    // The rectangle at `now`, on its way to `to` (or still at the start while `to` is unknown).
    at(now, to) {
        if (!to)
            return {...this.from};
        const k = easeInOutCubic(this.progress(now));
        return {
            x: Math.round(mix(this.from.x, to.x, k)),
            y: Math.round(mix(this.from.y, to.y, k)),
            width: Math.round(mix(this.from.width, to.width, k)),
            height: Math.round(mix(this.from.height, to.height, k)),
            radius: mix(this.from.radius, to.radius, k),
        };
    }
}

// The smallest rectangle around all of these (null when there are none).
export function union(rects) {
    let out = null;
    for (const r of rects) {
        if (!r || !(r.width > 0 && r.height > 0))
            continue;
        if (!out) {
            out = {x: r.x, y: r.y, width: r.width, height: r.height};
            continue;
        }
        const x1 = Math.min(out.x, r.x), y1 = Math.min(out.y, r.y);
        const x2 = Math.max(out.x + out.width, r.x + r.width), y2 = Math.max(out.y + out.height, r.y + r.height);
        out = {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
    }
    return out;
}

// The part of `r` inside `clip` (null when they do not meet).
export function intersect(r, clip) {
    if (!r || !clip)
        return r ?? null;
    const x1 = Math.max(r.x, clip.x), y1 = Math.max(r.y, clip.y);
    const x2 = Math.min(r.x + r.width, clip.x + clip.width), y2 = Math.min(r.y + r.height, clip.y + clip.height);
    return x2 > x1 && y2 > y1 ? {x: x1, y: y1, width: x2 - x1, height: y2 - y1} : null;
}

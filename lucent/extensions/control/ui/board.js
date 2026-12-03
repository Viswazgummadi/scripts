// SPDX-License-Identifier: GPL-3.0-or-later
// A board of glass: one actor, laid under a surface (Quick Settings, the clock menu, a banner),
// holding a piece of liquid glass with a soft shadow for each block or card on that surface. The
// surface's own widgets are not touched: the board is told where the pieces go, as rectangles in
// its own coordinates, and draws them underneath.
//
//   board ─┬ piece ─┬ shadow  (soft drop shadow, solid base hidden under the glass)
//          │        └ glass   (the screen behind, blurred; liquid.js)
//          └ piece …
//
// The board asks for no room (preferred size 0), so it never makes its parent bigger. While it is
// active it checks once per drawn frame whether a piece moved on screen (a menu sliding in, a list
// scrolling, a banner dropping down) and moves the picture behind each glass to match.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Glass} from '../liquid.js';

// GType names unique per loaded copy of this file (a development reload imports a fresh copy).
const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);

export const GlassBoard = GObject.registerClass({GTypeName: `LucentControlBoard_${SUFFIX}`},
class GlassBoard extends St.Widget {
    // params(radius) -> the glass recipe (ui/theme.js glassParams); track() -> the pieces now, or
    // null to keep them (called every frame while active, for surfaces that move on their own).
    _init({params, track = null, name = 'lc-board'}) {
        super._init({name, style_class: 'lc-board', reactive: false, x_expand: true, y_expand: true});
        this._params = params;
        this._track = track;
        this._pieces = new Map(); // key -> {actor, shadow, glass, rect, radius, origin}
        this._active = false;
        this._later = 0;
        this.connect('destroy', () => this._stop());
    }

    vfunc_get_preferred_width(_forHeight) {
        return [0, 0];
    }

    vfunc_get_preferred_height(_forWidth) {
        return [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        for (const p of this._pieces.values()) {
            const r = p.rect;
            p.actor.allocate(new Clutter.ActorBox({x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height}));
        }
    }

    // pieces: [{key, x, y, width, height, radius, opacity?}] in this actor's coordinates (opacity
    // 0-255, for a piece fading with what it is under).
    setPieces(pieces) {
        const seen = new Set();
        let changed = false;
        for (const it of pieces) {
            if (!(it.width > 0 && it.height > 0))
                continue;
            seen.add(it.key);
            let p = this._pieces.get(it.key);
            if (!p) {
                p = this._piece(it.radius);
                this._pieces.set(it.key, p);
                changed = true;
            }
            const r = {x: it.x, y: it.y, width: it.width, height: it.height};
            if (!same(p.rect, r)) {
                p.rect = r;
                changed = true;
            }
            if (p.radius !== it.radius) {
                p.radius = it.radius;
                p.shadow.set_style(`border-radius: ${it.radius}px;`);
                p.glass.configure(this._params(it.radius));
            }
            const opacity = Math.round(Math.max(0, Math.min(255, it.opacity ?? 255)));
            if (p.actor.opacity !== opacity)
                p.actor.opacity = opacity;
        }
        for (const [key, p] of this._pieces) {
            if (seen.has(key))
                continue;
            p.glass.teardown();
            p.actor.destroy();
            this._pieces.delete(key);
            changed = true;
        }
        // later pieces on top (a stack of cards: the front card last)
        const order = pieces.filter(it => seen.has(it.key)).map(it => this._pieces.get(it.key).actor);
        const now = this.get_children();
        if (order.some((actor, i) => now[i] !== actor)) {
            for (const actor of order)
                this.set_child_above_sibling(actor, null);
            changed = true;
        }
        if (changed)
            this.queue_relayout();
        return changed;
    }

    _piece(radius) {
        const actor = new St.Widget({style_class: 'lc-piece', layout_manager: new Clutter.BinLayout()});
        const shadow = new St.Widget({style_class: 'lc-shadow', x_expand: true, y_expand: true});
        shadow.set_style(`border-radius: ${radius}px;`);
        const glass = new Glass();
        glass.configure(this._params(radius));
        actor.add_child(shadow);
        actor.add_child(glass);
        this.add_child(actor);
        // built on the next frame, not here: a glass built from inside a layout pass keeps a
        // stale picture
        const p = {actor, shadow, glass, rect: {x: 0, y: 0, width: 0, height: 0}, radius, origin: null, fresh: true};
        if (this._active)
            this.queue_redraw();
        return p;
    }

    // The theme or the recipe changed.
    restyle() {
        for (const p of this._pieces.values())
            p.glass.configure(this._params(p.radius));
    }

    // Take fresh pictures of what is behind (on open) and follow the surface while it is shown.
    activate() {
        this._active = true;
        for (const p of this._pieces.values()) {
            p.glass.teardown();
            p.glass.build();
            p.fresh = false;
            p.origin = null;
        }
        this._start();
    }

    deactivate() {
        this._active = false;
        this._stop();
        for (const p of this._pieces.values())
            p.glass.teardown();
    }

    get active() {
        return this._active;
    }

    _start() {
        if (this._later)
            return;
        const laters = global.compositor.get_laters();
        this._later = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (!this._active)
                return false;
            this._frame();
            return true;
        });
        // a frame for the first sync even when nothing else is drawing
        this.queue_redraw();
    }

    _stop() {
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
    }

    _frame() {
        this._buildFresh();
        if (this._track) {
            const pieces = this._track(this);
            if (pieces)
                this.setPieces(pieces);
            // a piece that came now gets its glass in this same frame: we are before the redraw,
            // not inside a layout pass, and otherwise its solid base shows alone for one frame
            this._buildFresh();
        }
        this.syncOrigins();
    }

    _buildFresh() {
        for (const p of this._pieces.values()) {
            if (p.fresh) {
                p.fresh = false;
                p.glass.build();
                p.origin = null;
            }
        }
    }

    // Line up each glass's picture with the screen behind its piece.
    syncOrigins() {
        if (!this.mapped)
            return;
        const [bx, by] = this.get_transformed_position();
        if (!Number.isFinite(bx) || !Number.isFinite(by))
            return;
        for (const p of this._pieces.values()) {
            const x = bx + p.rect.x, y = by + p.rect.y;
            if (p.origin && p.origin[0] === x && p.origin[1] === y)
                continue;
            p.origin = [x, y];
            p.glass.setOrigin(x, y);
        }
    }

    // Where `actor` is, in this board's coordinates (scaled actors included), or null.
    rectOf(actor) {
        if (!actor?.mapped)
            return null;
        const [bx, by] = this.get_transformed_position();
        const e = actor.get_transformed_extents();
        const w = e.get_width(), h = e.get_height();
        if (!(w > 0.5 && h > 0.5))
            return null;
        return {x: Math.round(e.get_x() - bx), y: Math.round(e.get_y() - by), width: Math.round(w), height: Math.round(h)};
    }
});

function same(a, b) {
    return a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

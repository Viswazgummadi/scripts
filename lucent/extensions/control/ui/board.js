// SPDX-License-Identifier: GPL-3.0-or-later
// A board of glass: one actor, laid under a surface (Quick Settings, the clock menu, a banner),
// holding a piece of liquid glass with a soft shadow for each block or card on that surface. The
// surface's own widgets are not touched: the board is told where the pieces go, as rectangles in
// its own coordinates, and draws them underneath.
//
//   board ─┬ piece ─┬ shadow  (soft drop shadow, only outside the glass)
//          │        └ glass   (the screen behind, blurred; liquid.js)
//          └ piece …
//
// The board asks for no room (preferred size 0), so it never makes its parent bigger. While it is
// active it checks once per drawn frame whether a piece moved on screen (a menu sliding in, a list
// scrolling, a banner dropping down) and moves the picture behind each glass to match.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Glass, GlassShadow} from '../liquid.js';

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
        this._release = null; // {done, idle}: letting go once off screen
        this.connect('notify::mapped', () => this._maybeRelease());
        this.connect('destroy', () => {
            this._cancelRelease();
            this._stop();
        });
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
                p.shadow.radius = it.radius;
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
        const shadow = new GlassShadow({style_class: 'lc-shadow', radius});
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
        this._finishRelease();
        this._active = true;
        for (const p of this._pieces.values()) {
            p.glass.teardown();
            p.glass.build();
            p.fresh = false;
            p.origin = null;
        }
        this._start();
    }

    // The surface is closing: it fades out for a moment yet, and its glass with it. Let go (and
    // call done) once it is off the screen, or when it is opened again before that.
    release(done = null) {
        this._cancelRelease();
        this._release = {done, idle: 0};
        this._maybeRelease();
    }

    _maybeRelease() {
        if (!this._release || this._release.idle || this.mapped)
            return;
        // not from inside the unmapping itself, which is still walking over the pieces
        this._release.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._release.idle = 0;
            if (!this.mapped)
                this._finishRelease();
            return GLib.SOURCE_REMOVE;
        });
    }

    _finishRelease() {
        const done = this._release?.done;
        if (!this._release)
            return;
        this.deactivate();
        done?.();
    }

    _cancelRelease() {
        if (this._release?.idle)
            GLib.source_remove(this._release.idle);
        this._release = null;
    }

    deactivate() {
        this._cancelRelease();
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
        // Opening: the menu says it is open a moment before it is on the screen, when nothing on it
        // can be measured yet. Keep the pieces of last time until then: taking "nothing there" for
        // an answer threw them away and made them all anew, in the first frame of every opening.
        if (!this.mapped)
            return;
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

    // Where this board is on the screen; while its menu zooms open or shut, where it is at full size.
    // Following the zoom moved every picture by a few pixels in every frame, which nobody can see
    // under the blur, and each move had all the glass blurred again: about half of the GPU's
    // work for an opening menu. This way the picture is right from the first frame and stays.
    _restingPosition() {
        let zoomed = this.get_parent();
        while (zoomed && zoomed.scale_x === 1 && zoomed.scale_y === 1)
            zoomed = zoomed.get_parent();
        const around = zoomed?.get_parent();
        if (!around)
            return this.get_transformed_position();
        const inside = this.apply_relative_transform_to_point(zoomed, new Graphene.Point3D({x: 0, y: 0, z: 0}));
        const box = zoomed.get_allocation_box();
        const [x, y] = around.get_transformed_position();
        return [x + box.x1 + inside.x, y + box.y1 + inside.y];
    }

    // Line up each glass's picture with the screen behind its piece.
    syncOrigins() {
        if (!this.mapped)
            return;
        const [bx, by] = this._restingPosition();
        if (!Number.isFinite(bx) || !Number.isFinite(by))
            return;
        for (const p of this._pieces.values()) {
            const x = bx + p.rect.x, y = by + p.rect.y;
            // the zoom's arithmetic leaves the last decimals trembling: that is not a move
            if (p.origin && Math.abs(p.origin[0] - x) < 0.1 && Math.abs(p.origin[1] - y) < 0.1)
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
        // The board is drawn at some scale while its menu opens or closes (GNOME grows menus from
        // 96 %): undo it, or the pieces would be shrunk twice and slip off what they are under.
        const [bw, bh] = this.get_transformed_size();
        const own = this.get_allocation_box();
        const sx = bw > 0 && own.get_width() > 0 ? bw / own.get_width() : 1;
        const sy = bh > 0 && own.get_height() > 0 ? bh / own.get_height() : 1;
        const w = e.get_width() / sx, h = e.get_height() / sy;
        if (!(w > 0.5 && h > 0.5 && Number.isFinite(e.get_x() - bx) && Number.isFinite(e.get_y() - by)))
            return null;
        return {x: Math.round((e.get_x() - bx) / sx), y: Math.round((e.get_y() - by) / sy), width: Math.round(w), height: Math.round(h)};
    }
});

function same(a, b) {
    return a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

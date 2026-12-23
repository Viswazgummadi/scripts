// SPDX-License-Identifier: GPL-3.0-or-later
// The sidebar: the blocks (Calendar, Notes, Player, Downloads) one under the other along a side of the
// screen. This actor spans the screen and moves as one when the sidebar slides in or out; the
// blocks inside it are placed by core/stack.js, each as tall as its content.
//
// Sizes change with an ease. A block that starts or stops having something to show fades and
// slides in or out while the others move to their new places.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {onPixel} from '../liquid.js';
import {NOTES_MIN, arrangement, stack, union} from '../core/stack.js';
import {EASE_IN, SMOOTH, ms} from './theme.js';

const RESIZE_MS = 220;
const FADE_MS = 180;
const FADE_SHIFT = 24; // px a block comes in from (towards the edge)

export class Column {
    // blocks: [{key, block (GlassBlock), height(width) -> natural height, 0 when nothing to show}],
    // keys as in core/stack.js: calendar, notes, player, downloads.
    constructor({layer, config}) {
        this._layer = layer;
        this._config = config;
        this._blocks = [];
        this._resizeLater = 0;
        this._rects = {};
        this.actor = new St.Widget({name: 'lucent-shelf-column', reactive: false, x: 0, y: 0});
    }

    add(key, block, height) {
        const entry = {key, block, height, shown: false};
        this._blocks.push(entry);
        block.actor.hide();
        this.actor.add_child(block.actor);
        return entry;
    }

    get blocks() {
        return this._blocks.map(e => e.block);
    }

    // ---- geometry -----------------------------------------------------------------------------
    // Where every block belongs for its content as it is now ({key: rect|null}).
    geometry() {
        const room = this._layer.room();
        const how = arrangement(this._config.v);
        const width = Math.min(how.width, room.width);
        const sizes = {};
        for (const e of this._blocks)
            sizes[e.key] = Math.ceil(e.height(width));
        const notesMin = this._layer.notesOn ? NOTES_MIN : 0;
        const rects = stack(room, sizes, {edge: this._layer.edge, notesMin, ...how});
        const s = this._layer.scale;
        for (const [key, r] of Object.entries(rects)) {
            if (r)
                rects[key] = {x: onPixel(r.x, s), y: onPixel(r.y, s), width: onPixel(r.width, s), height: onPixel(r.height, s)};
        }
        return rects;
    }

    // The height a block is heading for (it may be easing there).
    targetHeight(key) {
        return this._rects[key]?.height ?? 0;
    }

    // Everything shown, as one rectangle (stage coordinates, without the slide).
    get bounds() {
        return union(this._blocks.filter(e => e.shown).map(e => this._rects[e.key]));
    }

    contains(actor) {
        return this._blocks.some(e => e.shown && e.block.actor.contains(actor));
    }

    // At once: before the sidebar comes out. Twice: St styles a widget only once it is shown, and a
    // block measured before that (its first time out) can come out the wrong height.
    place() {
        for (let pass = 0; pass < 2; pass++) {
            this._rects = this.geometry();
            for (const e of this._blocks) {
                const a = e.block.actor;
                const r = this._rects[e.key];
                a.remove_all_transitions();
                e.shown = Boolean(r);
                if (r)
                    a.set({...r, opacity: 255, translation_x: 0});
                a.visible = e.shown;
            }
        }
    }

    queueResize() {
        if (this._resizeLater)
            return;
        const laters = global.compositor.get_laters();
        this._resizeLater = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._resizeLater = 0;
            this._resize();
            return false;
        });
    }

    _resize() {
        if (!this.actor || !this._layer.shown)
            return; // placed afresh when it next comes out
        const v = this._config.v;
        const rects = this.geometry();
        this._rects = rects;
        const shift = this._layer.edge === 'left' ? -FADE_SHIFT : FADE_SHIFT;
        let came = false;
        for (const e of this._blocks) {
            const a = e.block.actor;
            const r = rects[e.key];
            if (r && !e.shown) {
                // coming: at its place, from a little towards the edge
                e.shown = true;
                came = true;
                a.remove_all_transitions();
                a.set({...r, opacity: 0, translation_x: shift});
                a.show();
                e.block.buildGlass();
                a.ease({opacity: 255, translation_x: 0, duration: ms(FADE_MS, v), mode: SMOOTH});
            } else if (!r && e.shown) {
                // going: towards the edge, then hidden
                e.shown = false;
                a.remove_all_transitions();
                a.ease({opacity: 0, translation_x: shift, duration: ms(FADE_MS, v), mode: EASE_IN,
                    onStopped: () => {
                        if (e.shown || !this.actor)
                            return;
                        a.hide();
                        e.block.teardownGlass();
                    }});
            } else if (r) {
                if (Math.abs(a.x - r.x) < 0.5 && Math.abs(a.y - r.y) < 0.5 &&
                    Math.abs(a.width - r.width) < 0.5 && Math.abs(a.height - r.height) < 0.5)
                    continue;
                a.ease({...r, duration: ms(RESIZE_MS, v), mode: SMOOTH});
            }
        }
        // measured unstyled (see place): once more, now that it is shown
        if (came)
            this.queueResize();
    }

    // The translation that puts every block just beyond the edge.
    away(extra) {
        const mon = this._layer.monitor();
        const b = this.bounds ?? this._rects.notes ?? {x: mon.x + mon.width, width: 0};
        if (this._layer.edge === 'left')
            return {translation_x: mon.x - (b.x + b.width) - extra, translation_y: 0};
        return {translation_x: mon.x + mon.width - b.x + extra, translation_y: 0};
    }

    // ---- glass ----------------------------------------------------------------------------------
    applyTheme(dark) {
        for (const e of this._blocks)
            e.block.applyTheme(dark);
    }

    buildGlass() {
        for (const e of this._blocks) {
            if (e.shown)
                e.block.buildGlass();
        }
    }

    teardownGlass() {
        for (const e of this._blocks)
            e.block.teardownGlass();
    }

    destroy() {
        if (this._resizeLater)
            global.compositor.get_laters().remove(this._resizeLater);
        this._resizeLater = 0;
        for (const e of this._blocks)
            e.block.actor?.remove_all_transitions();
        this._blocks = [];
        this.actor.destroy();
        this.actor = null;
        this._layer = null;
    }
}

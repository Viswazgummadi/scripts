// SPDX-License-Identifier: GPL-3.0-or-later
// The one block: a sheet of liquid glass holding every page, one under the other, scrolling when
// they are taller than the screen has room for.
//
//   panel ─┬ shadow     (soft drop shadow, solid base hidden under the glass)
//          ├ glass      (the screen behind it, blurred)
//          └ content ─┬ add line   (type a plan, Enter)
//                     └ scroll ── sections: Overdue, Today, Upcoming, Someday, Scratch
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {PAGES} from '../core/config.js';
import {Glass, edgeFade, onPixel, roundCorners} from '../liquid.js';
import {AddBar} from './addbar.js';
import {LEVEL} from './row.js';
import {Section} from './section.js';
import {SMOOTH, glassParams, ms} from './theme.js';

export const RADIUS = 28;
const MIN_HEIGHT = 240;

export class Panel {
    constructor({layer, config}) {
        this._layer = layer;
        this._config = config;
        this._resizeLater = 0;
        this._scrollLater = 0;
        this._originId = 0;

        this.actor = new St.Widget({style_class: 'ln-panel', reactive: true, layout_manager: new Clutter.BinLayout()});
        this._shadow = new St.Widget({style_class: 'ln-shadow', x_expand: true, y_expand: true});
        this.glass = new Glass();
        this._content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-content',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this._scroll = new St.ScrollView({style_class: 'ln-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, x_expand: true, y_expand: true,
            clip_to_allocation: true});
        this._list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-sections', x_expand: true});
        this._scroll.set_child(this._list);
        edgeFade(this._scroll, 18);
        this.addBar = new AddBar({layer});
        this._content.add_child(this.addBar.actor);
        this._content.add_child(this._scroll);

        // when every page is empty
        this._empty = new St.Label({style_class: 'ln-empty', text: 'All clear', x_align: Clutter.ActorAlign.CENTER,
            visible: false});
        this._list.add_child(this._empty);

        this._dividers = [];
        this.sections = PAGES.map((scope, i) => {
            if (i) {
                const divider = new St.Widget({style_class: 'ln-divider', x_expand: true});
                this._dividers[i] = divider;
                this._list.add_child(divider);
            }
            const section = new Section({panel: this, layer, config, scope});
            this._list.add_child(section.actor);
            return section;
        });

        for (const a of [this._shadow, this.glass, this._content])
            this.actor.add_child(a);
        roundCorners(this._content, RADIUS);

        // the glass shows what is behind it: follow the panel wherever it goes
        // not from inside the layout itself: moving the glass's picture there leaves it marked as
        // needing a layout it then never gets
        this.actor.connect('notify::allocation', () => this._laterSyncOrigin());
        this.actor.connect('notify::translation-x', () => this.syncOrigin());
        this.actor.connect('notify::translation-y', () => this.syncOrigin());
    }

    // A section came or went: a divider only between two that show, and a word when none does.
    sectionsChanged() {
        let before = false;
        this.sections?.forEach((section, i) => {
            const shown = section.actor.visible;
            if (this._dividers[i])
                this._dividers[i].visible = shown && before;
            before ||= shown;
        });
        if (this.sections)
            this._empty.visible = !before;
    }

    // ---- look ----------------------------------------------------------------------------------
    applyTheme(dark) {
        this.glass.configure(glassParams(this._config.v, dark, RADIUS));
    }

    // Take a fresh picture of what is behind (the windows may have changed).
    buildGlass() {
        this.glass.teardown();
        this.glass.build();
        this._originX = this._originY = null;
        this.syncOrigin();
    }

    _laterSyncOrigin() {
        if (this._originId)
            return;
        // an idle, not a "later": those wait for a next frame, and a panel at rest may draw none
        this._originId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._originId = 0;
            this.syncOrigin();
            return GLib.SOURCE_REMOVE;
        });
    }

    syncOrigin() {
        // before its first layout the panel has no place on screen; the allocation brings us back.
        // (has_allocation() will not do: it is also false while a new layout is merely pending.)
        if (!this.actor || this.actor.get_allocation_box().get_width() <= 0)
            return;
        const [x, y] = this.actor.get_transformed_position();
        // before its first layout an actor has no place on screen yet (NaN)
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        if (x === this._originX && y === this._originY)
            return;
        this._originX = x;
        this._originY = y;
        this.glass.setOrigin(x, y);
    }

    // ---- place and size -------------------------------------------------------------------------
    // Where the panel belongs for its content as it is now. `keepTop`: a panel on a side edge that
    // is being written in grows downwards instead of re-centring under the caret.
    geometry(keepTop = false) {
        const edge = this._layer.edge;
        const side = edge === 'left' || edge === 'right';
        const room = this._layer.room();
        const width = Math.min(side ? 380 : 440, room.width);
        const max = side ? room.height : Math.min(room.height, Math.round(room.height * 0.72));
        const [, natural] = this._content.get_preferred_height(width);
        const height = Math.min(max, Math.max(MIN_HEIGHT, natural));
        let x = room.x + (room.width - width) / 2;
        let y = room.y + (room.height - height) / 2;
        if (edge === 'left')
            x = room.x;
        else if (edge === 'right')
            x = room.x + room.width - width;
        else if (edge === 'top')
            y = room.y;
        else
            y = room.y + room.height - height;
        if (side && keepTop)
            y = Math.min(this.actor.y, room.y + room.height - height);
        const s = this._layer.scale;
        return {x: onPixel(x, s), y: onPixel(y, s), width: onPixel(width, s), height: onPixel(height, s)};
    }

    place() {
        const g = this.geometry();
        this.actor.remove_transition('x');
        this.actor.remove_transition('y');
        this.actor.remove_transition('height');
        this.actor.set(g);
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
        const g = this.geometry(true);
        const a = this.actor;
        if (Math.abs(a.x - g.x) < 0.5 && Math.abs(a.y - g.y) < 0.5 && Math.abs(a.height - g.height) < 0.5)
            return;
        a.ease({...g, duration: ms(220, this._config.v), mode: SMOOTH});
    }

    // ---- scrolling ------------------------------------------------------------------------------
    scrollToTop() {
        this._scroll.vadjustment.value = 0;
    }

    scrollTo(actor) {
        const laters = global.compositor.get_laters();
        if (this._scrollLater)
            laters.remove(this._scrollLater);
        this._scrollLater = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._scrollLater = 0;
            let top = 0;
            let a = actor;
            for (; a && a !== this._list; a = a.get_parent())
                top += a.get_allocation_box().y1;
            if (!a)
                return false; // gone meanwhile
            const bottom = top + actor.get_allocation_box().get_height();
            const adj = this._scroll.vadjustment;
            // the panel may still be growing: measure against the height it is heading for
            const page = Math.max(adj.page_size, this.geometry(true).height - (this.actor.height - adj.page_size));
            const margin = 24;
            let value = adj.value;
            if (top - margin < value)
                value = Math.max(0, top - margin);
            else if (bottom + margin > value + page)
                value = bottom + margin - page;
            if (value !== adj.value)
                adj.ease(value, {duration: ms(140, this._config.v), mode: SMOOTH});
            return false;
        });
    }

    // ---- dragging between pages -------------------------------------------------------------------
    // The stage heights the list is visible between.
    viewport() {
        const y = this._scroll.get_transformed_position()[1];
        return [y, y + this._scroll.height];
    }

    // The page whose part of the panel is at stage height `y` (the gap above a part is the one
    // before it).
    viewAt(y) {
        // nothing shown (or above the first): a new line goes to Today
        let found = this.sections.find(s => s.actor.visible) ?? this.sections.find(s => s.scope === 'today');
        for (const section of this.sections) {
            if (section.actor.visible && section.actor.get_transformed_position()[1] <= y)
                found = section;
        }
        return found.page?.loaded ? found.view : null;
    }

    // Scroll a step if something held at `y`, `height` tall, is against the top or bottom.
    autoScroll(y, height) {
        const [top, bottom] = this.viewport();
        const adj = this._scroll.vadjustment;
        const step = y < top + 12 ? -7 : y + height > bottom - 12 ? 7 : 0;
        const value = Math.max(0, Math.min(adj.upper - adj.page_size, adj.value + step));
        if (value === adj.value)
            return false;
        adj.value = value;
        return true;
    }

    // {y, depth}: a line in that gap, set in by the level; {row}: that row lit.
    showDrop(over, {y, depth, row}) {
        this._lit?.actor?.remove_style_class_name('ln-into');
        this._lit = row ?? null;
        if (row) {
            row.actor.add_style_class_name('ln-into');
            this._dropLine?.hide();
            return;
        }
        if (!this._dropLine) {
            this._dropLine = new St.Widget({style_class: 'ln-drop', reactive: false});
            this._layer.overlay(this._dropLine);
        }
        const [x] = over.get_transformed_position();
        const inset = 14 + (depth ?? 0) * LEVEL; // under the box at that level
        this._dropLine.show();
        this._dropLine.set({x: x + inset, y: Math.round(y) - 1, width: over.width - inset - 6, height: 2});
    }

    hideDrop() {
        this._lit?.actor?.remove_style_class_name('ln-into');
        this._lit = null;
        this._dropLine?.destroy();
        this._dropLine = null;
    }

    get scrollState() {
        const adj = this._scroll.vadjustment;
        return [adj.value, adj.page_size, adj.upper].map(Math.round);
    }

    destroy() {
        const laters = global.compositor.get_laters();
        for (const id of [this._resizeLater, this._scrollLater]) {
            if (id)
                laters.remove(id);
        }
        this._resizeLater = this._scrollLater = 0;
        if (this._originId)
            GLib.source_remove(this._originId);
        this._originId = 0;
        for (const section of this.sections)
            section.destroy();
        this.sections = [];
        this.addBar.destroy();
        this.hideDrop();
        this.glass.teardown();
        this.actor.destroy();
        this.actor = null;
        this._layer = null;
    }
}

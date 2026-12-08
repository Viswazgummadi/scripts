// SPDX-License-Identifier: GPL-3.0-or-later
// The Notes block, at the top of the sidebar: every page one under the other, scrolling when they
// are taller than the column leaves room for (ui/column.js decides the size).
//
//   block (ui/block.js: shadow, glass)
//     └ content ─┬ add line   (type a plan, Enter)
//                └ scroll ── sections: Overdue, Today, Upcoming, Someday, the lists, Scratch
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {PAGES} from '../core/config.js';
import {edgeFade} from '../liquid.js';
import {AddBar} from './addbar.js';
import {GlassBlock} from './block.js';
import {LEVEL} from './row.js';
import {Section} from './section.js';
import {SMOOTH, ms} from './theme.js';

export const RADIUS = 28;

export class Panel {
    constructor({layer, config}) {
        this._layer = layer;
        this._config = config;
        this._scrollLater = 0;

        this._content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-content',
            clip_to_allocation: true});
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

        // in the order shown; each but the first has a divider above it
        this.sections = [];
        for (const scope of PAGES)
            this._insert(new Section({panel: this, layer, config, scope}), this.sections.length);

        this.block = new GlassBlock({content: this._content, radius: RADIUS, styleClass: 'ln-panel', config,
            column: layer.column});
        this.actor = this.block.actor;
    }

    _insert(section, at) {
        section.divider = new St.Widget({style_class: 'ln-divider', x_expand: true});
        const next = this.sections[at];
        if (next) {
            this._list.insert_child_below(section.divider, next.divider);
            this._list.insert_child_below(section.actor, next.divider);
        } else {
            this._list.add_child(section.divider);
            this._list.add_child(section.actor);
        }
        this.sections.splice(at, 0, section);
    }

    // The store's lists as sections, before Scratch and in the store's order; a list gone (the
    // file edited elsewhere) loses its section.
    syncLists(store) {
        const wanted = store.lists;
        const scopes = new Set(wanted.map(p => p.scope));
        for (const section of this.sections.filter(s => s.list && !scopes.has(s.scope))) {
            if (this._layer.sessionWidget === section)
                this._layer.endSession({close: false});
            this.sections.splice(this.sections.indexOf(section), 1);
            section.divider.destroy();
            section.destroy();
        }
        for (const page of wanted) {
            if (this.sections.some(s => s.scope === page.scope))
                continue;
            const section = new Section({panel: this, layer: this._layer, config: this._config, scope: page.scope,
                name: page.title});
            this._insert(section, this.sections.findIndex(s => s.scope === 'scratch'));
            section.setPage(page);
            // made while writing (from the line at the top): it is part of the session
            if (this._layer.editing) {
                store.setBusy(page, true);
                section.view.syncMode();
            }
        }
        this.sectionsChanged();
    }

    // A section came or went: a divider only between two that show, and a word when none does.
    sectionsChanged() {
        let before = false;
        for (const section of this.sections ?? []) {
            const shown = section.actor.visible;
            section.divider.visible = shown && before;
            before ||= shown;
        }
        if (this.sections)
            this._empty.visible = !before;
    }

    // ---- size -----------------------------------------------------------------------------------
    // As tall as everything in it, at this width (the column caps it).
    naturalHeight(width) {
        return this._content.get_preferred_height(width)[1];
    }

    queueResize() {
        this._layer.column?.queueResize();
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
            const page = Math.max(adj.page_size, this._layer.column.targetHeight('notes') - (this.actor.height - adj.page_size));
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
        const inset = 8 + (depth ?? 0) * LEVEL; // under the words at that level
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
        if (this._scrollLater)
            global.compositor.get_laters().remove(this._scrollLater);
        this._scrollLater = 0;
        const sections = this.sections;
        this.sections = [];
        for (const section of sections)
            section.destroy();
        this.addBar.destroy();
        this.hideDrop();
        this.block.destroy();
        this.actor = null;
        this._layer = null;
    }
}

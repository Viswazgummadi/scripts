// SPDX-License-Identifier: GPL-3.0-or-later
// The small floating menu used for the / menu and a block's menu: rows with
// an icon, a title and a quiet hint on the right, grouped under section names. It is driven from
// the keyboard (move, activate) as well as the pointer. It lives in the widgets' own layer, so it
// stays inside the editing grab.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import {EASE, EASE_IN, icon, ms} from './theme.js';

const MAX_HEIGHT = 520;

export class Popover {
    constructor(parent, config) {
        this._config = config;
        this._items = [];
        this._rows = [];
        this._selected = -1;
        this._onActivate = null;
        this._onClose = null;
        this.owner = null;

        this.actor = new St.Widget({style_class: 'ln-pop', reactive: true, visible: false,
            layout_manager: new Clutter.BinLayout(), pivot_point: new Graphene.Point({x: 0.5, y: 0})});
        this._scroll = new St.ScrollView({style_class: 'ln-pop-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true});
        this._box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-pop-box', x_expand: true});
        this._scroll.set_child(this._box);
        this.actor.add_child(this._scroll);
        parent.add_child(this.actor);
    }

    get isOpen() {
        return this.actor.visible && this._open;
    }

    // items: [{id, title, hint?, icon?, section?, checked?, danger?}]
    // select: highlight the first row at once (menus typed into); off for menus opened by a click
    setItems(items, emptyText = 'No matches', select = true) {
        this._items = items;
        this._box.destroy_all_children();
        this._rows = [];
        let section = null;
        if (!items.length)
            this._box.add_child(new St.Label({text: emptyText, style_class: 'ln-pop-empty'}));
        items.forEach((item, i) => {
            if (item.section && item.section !== section) {
                section = item.section;
                this._box.add_child(new St.Label({text: section, style_class: 'ln-pop-section'}));
            }
            const row = new St.Button({style_class: `ln-pop-item${item.danger ? ' ln-danger' : ''}`, can_focus: false,
                x_expand: true, track_hover: true});
            const line = new St.BoxLayout({style_class: 'ln-pop-line', x_expand: true});
            const tile = new St.Bin({style_class: 'ln-pop-icon', y_align: Clutter.ActorAlign.CENTER});
            if (item.icon)
                tile.set_child(icon(item.icon, 14));
            line.add_child(tile);
            line.add_child(new St.Label({text: item.title, style_class: 'ln-pop-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            if (item.checked)
                line.add_child(icon('object-select-symbolic', 14, 'ln-pop-check'));
            else if (item.hint)
                line.add_child(new St.Label({text: item.hint, style_class: 'ln-pop-hint', y_align: Clutter.ActorAlign.CENTER}));
            row.set_child(line);
            row.connect('clicked', () => this._activate(i));
            row.connect('notify::hover', () => {
                if (row.hover)
                    this._select(i, false);
            });
            this._box.add_child(row);
            this._rows.push(row);
        });
        this._select(items.length && select ? 0 : -1, false);
    }

    /**
     * Show at (x, y) in the parent's coordinates, under that point; above it when there is no room
     * below (y is then the top of the line it belongs to, minus `lineHeight`).
     */
    open({x, y, lineHeight = 0, width = 240, owner = null, onActivate, onClose}) {
        this.owner = owner;
        this._onActivate = onActivate;
        this._onClose = onClose;
        this.actor.width = width;
        // measure the rows themselves: the scroll view keeps whatever height it was given last
        const chrome = this._chrome();
        const [, rowsH] = this._box.get_preferred_height(width - chrome);
        const h = Math.min(rowsH + chrome, MAX_HEIGHT);
        this._scroll.height = h - chrome;
        const parent = this.actor.get_parent();
        const [pw, ph] = [parent.width || global.stage.width, parent.height || global.stage.height];
        let top = y + 4;
        let fromTop = true;
        if (top + h > ph - 12) {
            top = Math.max(12, y - lineHeight - h - 4);
            fromTop = false;
        }
        const left = Math.max(12, Math.min(x, pw - width - 12));
        this.actor.set_position(Math.round(left), Math.round(top));
        parent.set_child_above_sibling(this.actor, null);
        const wasOpen = this.isOpen;
        this._open = true;
        this.actor.show();
        if (!wasOpen) {
            this.actor.pivot_point = new Graphene.Point({x: 0.5, y: fromTop ? 0 : 1});
            this.actor.opacity = 0;
            this.actor.scale_x = this.actor.scale_y = 0.96;
            this.actor.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: ms(140, this._config?.v), mode: EASE});
        }
    }

    // padding and border around the rows (the same on every side)
    _chrome() {
        const node = this.actor.get_theme_node();
        return node.get_vertical_padding() + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
    }

    close() {
        if (!this._open)
            return;
        this._open = false;
        const onClose = this._onClose;
        this._onActivate = this._onClose = null;
        this.owner = null;
        this.actor.remove_all_transitions();
        this.actor.ease({opacity: 0, duration: ms(90, this._config?.v), mode: EASE_IN,
            onStopped: () => {
                if (!this._open)
                    this.actor.hide();
            }});
        onClose?.();
    }

    move(delta) {
        if (!this._rows.length)
            return;
        const n = this._rows.length;
        const from = this._selected < 0 ? (delta > 0 ? -1 : 0) : this._selected;
        this._select(((from + delta) % n + n) % n, true);
    }

    activateSelected() {
        if (this._selected < 0)
            return false;
        this._activate(this._selected);
        return true;
    }

    get count() {
        return this._items.length;
    }

    _select(i, scroll) {
        this._rows[this._selected]?.remove_style_pseudo_class('selected');
        this._selected = i;
        const row = this._rows[i];
        if (!row)
            return;
        row.add_style_pseudo_class('selected');
        if (scroll) {
            const adj = this._scroll.vadjustment;
            const box = row.get_allocation_box();
            if (box.y1 < adj.value)
                adj.value = box.y1;
            else if (box.y2 > adj.value + adj.page_size)
                adj.value = box.y2 - adj.page_size;
        }
    }

    _activate(i) {
        const item = this._items[i];
        const fn = this._onActivate;
        if (!item || !fn)
            return;
        fn(item);
    }

    destroy() {
        this._onActivate = this._onClose = null;
        this.actor.destroy();
    }
}

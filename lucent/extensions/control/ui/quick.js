// SPDX-License-Identifier: GPL-3.0-or-later
// Quick Settings as separate blocks of liquid glass (header, tiles, sliders), with the tiles the
// user chose, in their order.
//
// GNOME's own menu and widgets stay (every toggle, list and slider keeps working, other
// extensions' tiles too); only the grid's layout manager is replaced by ours, which places the
// items block by block (core/blocks.js) and leaves out the tiles the user hid. A glass board
// (ui/board.js) under the grid draws one piece of glass per block.
//
// On a tile: tap the disc = switch it; tap the words = open its list (a tile without a list
// switches there too). Hold, right-click or Ctrl+click (Menu key / Shift+F10 from the keyboard)
// = open its page in Settings. Shift+Enter opens the list from the keyboard. A small tile is only
// its disc: tap = switch, hold = its page. Sizes, shapes and icons (ui/looks.js) are chosen in the
// Goldengate app and kept in the settings file.
// The pencil, one of the buttons in the header, opens the Goldengate app, where all of this is
// arranged. Right-click it (or have no app) = edit layout here: − hides a tile, + (or a click) adds it, drag to reorder
// or to hide; Ctrl+arrows move the focused tile, Delete hides it, Enter adds it; Done or Esc ends.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {layout as blockLayout, dropIndex, readingOrder} from '../core/blocks.js';
import {COLUMNS, SLIDER_SETTINGS, add, hide, lookOf, merge, more, moveTo, reset, settingsFor, shown, tileId} from '../core/tiles.js';
import {GlassBoard} from './board.js';
import {keepBlurMyShellOff} from './bms.js';
import {Looks} from './looks.js';
import {glassParams, ms} from './theme.js';

const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);

// What the app offers on its board: the tiles this computer has right now.
const NOW_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-control', 'quick.json']);

const WIDTH = 370; // the column, logical px (the mock-up's)
const PAD = 10; // inside a block
const GAP = 12; // between blocks (Lucent Shelf's)
const ROW_GAP = 8;
const COL_GAP = 8;
const RADIUS = 28; // Lucent Shelf's
const BADGE = 22;
const DRAG_START = 6; // px before a press on a tile in edit mode becomes a drag
const HOLD_SLOP = 10; // px a held pointer may wander before the hold is off
const RING_DELAY = 120; // ms before the hold ring starts (a tap never shows it)
const EDIT_EASE = 180;

const SpanMeta = GObject.registerClass({
    GTypeName: `LucentControlSpan_${SUFFIX}`,
    Properties: {
        'column-span': GObject.ParamSpec.int('column-span', null, null, GObject.ParamFlags.READWRITE, 1, GLib.MAXINT32, 1),
    },
}, class SpanMeta extends Clutter.LayoutMeta {});

// The grid's layout manager while Control is on: asks the control for sizes and places.
const BlockLayout = GObject.registerClass({GTypeName: `LucentControlBlockLayout_${SUFFIX}`},
class BlockLayout extends Clutter.LayoutManager {
    _init(control) {
        super._init();
        this._control = control;
    }

    vfunc_get_child_meta_type() {
        return SpanMeta.$gtype;
    }

    vfunc_get_preferred_width(_container, _forHeight) {
        const w = this._control?.width() ?? 0;
        return [w, w];
    }

    vfunc_get_preferred_height(_container, forWidth) {
        const h = this._control?.measure(forWidth >= 0 ? forWidth : this._control.width()).height ?? 0;
        return [h, h];
    }

    vfunc_allocate(container, box) {
        this._control?.allocate(container, box);
    }
});

// A ring that fills around a tile's disc while it is held.
const HoldRing = GObject.registerClass({GTypeName: `LucentControlHoldRing_${SUFFIX}`},
class HoldRing extends St.DrawingArea {
    _init() {
        super._init({style_class: 'lc-ring', reactive: false, visible: false});
        this._timeline = null;
    }

    run(duration) {
        this.stop();
        this.show();
        this._timeline = new Clutter.Timeline({actor: this, duration: Math.max(1, duration - RING_DELAY), delay: RING_DELAY});
        this._timeline.connect('new-frame', () => this.queue_repaint());
        this._timeline.start();
        this.queue_repaint();
    }

    stop() {
        this._timeline?.stop();
        this._timeline = null;
        this.hide();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const p = this._timeline?.get_progress() ?? 0;
        if (p > 0) {
            const node = this.get_theme_node();
            const c = node.get_foreground_color();
            const line = Math.max(2, node.get_length('-ring-width') || 3);
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255);
            cr.setLineWidth(line);
            cr.setLineCap(1); // round
            const r = Math.min(w, h) / 2 - line / 2;
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * p);
            cr.stroke();
        }
        cr.$dispose();
    }
});

export class QuickControl {
    constructor({config, dark}) {
        this._config = config;
        this._dark = dark;
        this._ids = new WeakMap(); // tile actor -> id (taken once: titles change)
        this._concealed = new Map(); // actor -> {opacity, focus: [[widget, can_focus]]}
        this._menuParts = new Map(); // QuickMenuToggle -> [[actor, width, opacity, can_focus]]
        this._badges = new Map(); // tile actor -> badge
        this._ours = new Set();
        this._editing = false;
        this._press = null;
        this._drag = null;
        this._holdId = 0;
        this._presentKey = '';
        this._looks = new Looks();
        this._enable();
    }

    // ---- set up and take down ----------------------------------------------------------------------
    _enable() {
        const qs = Main.panel.statusArea.quickSettings;
        this._menu = qs.menu;
        this._grid = this._menu._grid;
        const grid = this._grid;
        this._oldLayout = grid.layout_manager;
        this._placeholder = this._oldLayout._overlay;
        const spans = this._spans(this._oldLayout);

        this._layout = new BlockLayout(this);
        grid.layout_manager = this._layout;
        this._setSpans(this._layout, spans);

        this._menu.box.add_style_class_name('lc-qs');
        this._bmsOff = keepBlurMyShellOff(this._menu.box, this._menu.actor);
        // the tiles' lists live beside the box, in the menu's own actor
        this._menu.actor.add_style_class_name('lc-qs-root');
        grid.add_style_class_name('lc-grid');
        this._gridReactive = grid.reactive;
        grid.reactive = true;

        // our own actors in the grid (the layout places them; they are never tiles)
        this._board = new GlassBoard({params: r => glassParams(this._config.v, this._dark(), r)});
        grid.insert_child_at_index(this._board, 0);
        this._ours.add(this._board);

        this._pencil = new St.Button({style_class: 'icon-button lc-pencil', can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY, accessible_name: 'Edit Quick Settings',
            y_align: Clutter.ActorAlign.CENTER, child: new St.Icon({icon_name: 'document-edit-symbolic'})});
        this._pencil.connect('clicked', (b, button) => {
            if (button === Clutter.BUTTON_SECONDARY || !this._openApp())
                this._setEditing(true);
        });

        this._editBar = new St.BoxLayout({style_class: 'lc-edit-bar', visible: false});
        const resetBtn = new St.Button({style_class: 'button lc-chip', label: 'Reset', can_focus: true});
        resetBtn.connect('clicked', () => this._save(reset(this._present())));
        const done = new St.Button({style_class: 'button lc-chip lc-chip-strong', label: 'Done', can_focus: true});
        done.connect('clicked', () => this._setEditing(false));
        this._editBar.add_child(resetBtn);
        this._editBar.add_child(done);
        this._done = done;

        this._moreTitle = new St.Label({style_class: 'lc-more-title', text: 'More tiles', visible: false});
        this._ring = new HoldRing();
        for (const a of [this._editBar, this._moreTitle, this._ring]) {
            grid.add_child(a);
            this._ours.add(a);
        }

        this._ours.add(this._pencil); // (it sits in GNOME's row: ui/looks.js)
        for (const child of grid.get_children())
            this._prepare(child);
        grid.connectObject(
            'child-added', (g, child) => this._prepare(child),
            'child-removed', (g, child) => this._forget(child),
            'captured-event', (a, event) => this._onEvent(event),
            this);
        this._menu.connectObject('open-state-changed', (m, open) => this._onOpen(open), this);
        // a list opening (or closing) grows the tiles block with it, frame by frame
        this._menu._overlay.connectObject('notify::height', () => this._grid?.queue_relayout(), this);
        this._syncPresent();
        grid.queue_relayout();
    }

    destroy() {
        if (this._publishId)
            GLib.source_remove(this._publishId);
        this._publishId = 0;
        this._cancelPress();
        this._setEditing(false, false);
        const grid = this._grid;
        grid.disconnectObject(this);
        this._menu.disconnectObject(this);
        this._menu._overlay.disconnectObject(this);
        this._menu.actor.remove_style_class_name('lc-qs-root');
        for (const child of grid.get_children())
            child.disconnectObject?.(this);
        for (const actor of [...this._concealed.keys()])
            this._reveal(actor);
        for (const [, parts] of this._menuParts) {
            for (const [actor, width, opacity, canFocus] of parts) {
                actor.set_width(width);
                actor.opacity = opacity;
                if (actor instanceof St.Widget)
                    actor.can_focus = canFocus;
            }
        }
        this._menuParts.clear();
        this._looks.destroy();
        const spacer = this._systemItem?._desktopSpacer;
        if (spacer) {
            spacer.visible = !this._systemItem._powerToggle?.visible;
            // Clutter left the hidden spacer marked "expand to compute", and while marked it does
            // not tell its box to compute again, so the box would stay at its narrow width: compute
            // it now, then change x_expand to make the box compute too
            spacer.needs_expand(Clutter.Orientation.HORIZONTAL);
            spacer.x_expand = false;
            spacer.x_expand = true;
            spacer.get_parent()?.queue_relayout();
        }
        this._systemItem = null;
        if (this._headerMenu?.actor)
            this._headerMenu.actor.translation_y = 0;
        this._headerMenu = null;
        for (const badge of this._badges.values())
            badge.destroy();
        this._badges.clear();
        this._board.deactivate();
        for (const a of this._ours)
            a.destroy();
        this._ours.clear();

        const spans = this._spans(this._layout);
        grid.layout_manager = this._oldLayout;
        this._setSpans(this._oldLayout, spans);
        this._layout._control = null;
        grid.reactive = this._gridReactive;
        grid.remove_style_class_name('lc-grid');
        this._menu.box.remove_style_class_name('lc-qs');
        this._bmsOff.destroy();
        grid.queue_relayout();
        this._grid = this._menu = this._layout = this._oldLayout = this._placeholder = null;
    }

    _spans(layout) {
        const spans = new Map();
        for (const child of this._grid.get_children()) {
            if (child === this._placeholder || this._ours.has(child))
                continue;
            try {
                spans.set(child, layout.get_child_meta(this._grid, child).column_span);
            } catch {
                spans.set(child, 1);
            }
        }
        return spans;
    }

    _setSpans(layout, spans) {
        for (const [child, span] of spans) {
            if (child.get_parent() === this._grid)
                layout.child_set_property(this._grid, child, 'column-span', span);
        }
    }

    // A new item in the grid (GNOME's, an extension's, ours).
    _prepare(child) {
        // the glass stays under everything, whatever GNOME inserts below what
        if (this._board && this._grid.get_first_child() !== this._board)
            this._grid.set_child_below_sibling(this._board, null);
        if (this._isOwn(child))
            return;
        if (child.has_style_class_name?.('quick-settings-system-item') && child._desktopSpacer) {
            this._systemItem = child;
            this._looks.dressHeader(child, this._config.v, this._pencil);
        }
        if (child instanceof QuickMenuToggle && !this._menuParts.has(child)) {
            // the list opens from the words now: the arrow button and its separator go
            const box = child._box;
            const parts = [child._menuButton, box?.get_children()[1]].filter(Boolean)
                .map(a => [a, -1, a.opacity, a.can_focus ?? false]);
            for (const [a] of parts) {
                a.set_width(0);
                a.opacity = 0;
                if (a instanceof St.Widget)
                    a.can_focus = false;
            }
            this._menuParts.set(child, parts);
        }
        child.connectObject?.('notify::visible', () => this._syncPresent(), this);
        if (this._editing && this._kind(child) === 'tile')
            this._easeOn(child, true);
        this._syncPresent();
    }

    _forget(child) {
        child.disconnectObject?.(this);
        this._concealed.delete(child);
        this._menuParts.delete(child);
        this._looks.forget(child);
        this._badges.get(child)?.destroy();
        this._badges.delete(child);
        if (this._grid)
            this._syncPresent();
    }

    // ---- what is in the grid ---------------------------------------------------------------------
    _isOwn(child) {
        return this._ours.has(child) || child === this._placeholder || Boolean(child._lcBadge);
    }

    _kind(child) {
        if (this._isOwn(child))
            return 'ours';
        if (child.has_style_class_name?.('quick-settings-system-item'))
            return 'header';
        if (child instanceof QuickSlider)
            return 'slider';
        let span = 1;
        try {
            span = this._layout.get_child_meta(this._grid, child).column_span;
        } catch {}
        // full-width rows that are not switches (GNOME's background apps) go under the sliders
        const toggle = (child instanceof QuickToggle || child instanceof QuickMenuToggle) &&
            child.constructor.name !== 'BackgroundAppsToggle';
        return span >= 2 && !toggle ? 'extra' : 'tile';
    }

    idOf(tile) {
        let id = this._ids.get(tile);
        if (!id) {
            id = tileId(tile.constructor?.name ?? '', tile.title ?? '', tile.icon_name ?? tile.iconName ?? '');
            this._ids.set(tile, id);
        }
        return id;
    }

    _children(kind) {
        return this._grid.get_children().filter(c => c.visible && this._kind(c) === kind);
    }

    _tiles() {
        // the same id twice (two extensions' plain toggles with one title): keep each, suffixed
        const seen = new Map();
        this._idNow = new Map();
        return this._children('tile').map(t => {
            let id = this.idOf(t);
            const n = seen.get(id) ?? 0;
            seen.set(id, n + 1);
            if (n)
                id = `${id}~${n}`;
            this._idNow.set(t, id);
            return {actor: t, id};
        });
    }

    // How a tile is to look, by its id.
    _look(actor, id) {
        let wide = false;
        try {
            wide = this._layout.get_child_meta(this._grid, actor).column_span >= 2;
        } catch {}
        return lookOf(this._config.v, id, wide);
    }

    _dress() {
        for (const {actor, id} of this._tiles())
            this._looks.dress(actor, this._look(actor, id));
        if (this._systemItem)
            this._looks.dressHeader(this._systemItem, this._config.v, this._pencil);
    }

    // A tile's id as the layout knows it (with the suffix of a duplicate).
    _id(tile) {
        return this._idNow?.get(tile) ?? this.idOf(tile);
    }

    _present() {
        return this._tiles().map(t => t.id);
    }

    // A tile appeared or went: a tile never seen before is added to the shown ones (saved).
    _syncPresent() {
        if (!this._grid)
            return;
        this._dress(); // also when an id is the same but its actor is new
        const present = this._present();
        const key = present.join(',');
        if (key === this._presentKey)
            return;
        this._presentKey = key;
        this._publishSoon();
        const m = merge(this._config.saved, present);
        if (m.changed)
            this._config.saveTiles({tiles: m.tiles, known: m.known});
        this._grid.queue_relayout();
    }

    // GNOME hides a tile whose hardware or service is missing. Several come and go together (at login,
    // when the network restarts), so this waits until they have settled.
    _publishSoon() {
        if (this._publishId)
            GLib.source_remove(this._publishId);
        this._publishId = GLib.timeout_add(GLib.PRIORITY_LOW, 800, () => {
            this._publishId = 0;
            const text = JSON.stringify({tiles: this._present()});
            if (text === this._published)
                return GLib.SOURCE_REMOVE;
            this._published = text;
            try {
                GLib.mkdir_with_parents(GLib.path_get_dirname(NOW_FILE), 0o755);
                GLib.file_set_contents(NOW_FILE, new TextEncoder().encode(text));
            } catch (e) {
                console.warn(`[lucent-control] ${NOW_FILE}: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _chosen() {
        return merge(this._config.saved, this._present()).tiles;
    }

    _save(tiles) {
        const m = merge({tiles, known: this._config.saved.known}, this._present());
        // as the eye reads them, so that "one to the left" always means what is on the left
        const actors = new Map(this._tiles().map(t => [t.id, t.actor]));
        const read = readingOrder(shown(m.tiles, [...actors.keys()]), id => this._look(actors.get(id), id).span, COLUMNS);
        m.tiles = m.tiles.map(id => (actors.has(id) ? read.shift() : id));
        this._config.saveTiles({tiles: m.tiles, known: m.known});
        this._grid?.queue_relayout();
    }

    // The config file changed by hand (or by prefs): show it.
    configChanged() {
        this._board.restyle();
        this._presentKey = '';
        this._syncPresent();
        this._grid?.queue_relayout();
    }

    restyle() {
        this._board.restyle();
    }

    // ---- layout -------------------------------------------------------------------------------------
    _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    width() {
        return WIDTH * this._scale();
    }

    // Everything's place for the content as it is now (the dragged tile excluded when asked).
    measure(width, {exclude = null, dragTarget = null} = {}) {
        const s = this._scale();
        const tiles = this._tiles();
        const byId = new Map(tiles.map(t => [t.id, t.actor]));
        const present = tiles.map(t => t.id);
        const chosen = this._chosen();
        let order = shown(chosen, present);
        let hidden = more(chosen, present);
        if (exclude) {
            order = order.filter(id => id !== exclude);
            hidden = hidden.filter(id => id !== exclude);
            if (dragTarget?.where === 'tiles')
                order.splice(Math.min(dragTarget.index, order.length), 0, exclude);
        }
        const inner = width - 2 * PAD * s;
        const overlayH = this._placeholder.get_preferred_height(width)[1];
        const tileSpec = id => {
            const a = byId.get(id);
            const {span} = this._look(a, id);
            const w = Math.floor((inner + COL_GAP * s) * span / COLUMNS - COL_GAP * s);
            return {key: id, span, height: a.get_preferred_height(w)[1], menu: a.menu?.actor.visible ? overlayH : 0};
        };
        const itemSpec = (a, i) => ({key: `${a.constructor.name}#${i}`, actor: a, span: 1,
            height: a.get_preferred_height(width - 2 * PAD * s)[1], menu: a.menu?.actor.visible ? overlayH : 0});
        const sliders = this._children('slider').map(itemSpec);
        const extras = this._children('extra').map(itemSpec);
        const header = this._children('header')[0] ?? null;
        const headH = Math.max(header ? header.get_preferred_height(-1)[1] : 0,
            this._editing ? this._editBar.get_preferred_height(-1)[1] : 0);
        // the header's list is Power (Suspend, Restart, Power Off, Log Out): room for it in the header
        const headMenu = !this._editing && header?.menu?.actor.visible ? overlayH : 0;
        const spec = {
            width, pad: PAD * s, gap: GAP * s, rowGap: ROW_GAP * s, colGap: COL_GAP * s, columns: COLUMNS,
            header: {height: headH, menu: headMenu},
            tiles: order.map(tileSpec),
            sliders, extras,
            more: this._editing ? hidden.map(tileSpec) : [],
            moreTitle: this._moreTitle.get_preferred_height(-1)[1],
        };
        const l = blockLayout(spec);
        l.byId = byId;
        l.order = order;
        l.hidden = hidden;
        l.header = header;
        l.sliders = sliders;
        l.extras = extras;
        return l;
    }

    allocate(container, box) {
        const s = this._scale();
        const width = box.get_width();
        const drag = this._drag?.dragging ? this._drag : null;
        const l = this.measure(width, drag ? {exclude: drag.id, dragTarget: drag.target} : {});
        const place = (actor, r, dx = 0, dy = 0) => actor.allocate(new Clutter.ActorBox({
            x1: box.x1 + r.x + dx, y1: box.y1 + r.y + dy, x2: box.x1 + r.x + dx + r.width, y2: box.y1 + r.y + dy + r.height}));

        // the glass, one piece per block
        this._board.setPieces(Object.entries(l.blocks).map(([key, r]) => ({key, ...r, radius: RADIUS * s})));
        this._board.allocate(box);
        this._placeholder.allocate_available_size(0, 0, width, this._placeholder.get_preferred_height(width)[1]);

        // header: pencil left, GNOME's buttons (or Reset / Done) right
        const head = l.items.header;
        if (head) {
            const right = this._editing ? this._editBar : l.header;
            if (this._editing && l.header)
                this._conceal(l.header);
            else if (l.header)
                this._reveal(l.header);
            if (right) {
                const [, rw] = right.get_preferred_width(-1);
                const w = this._editing ? Math.min(rw, head.width) : head.width; // GNOME's row: end to end
                const [, rh] = right.get_preferred_height(w);
                place(right, {x: head.x + head.width - w, y: head.y + Math.floor((head.height - rh) / 2), width: w, height: rh});
            }
            if (this._editing && l.header)
                place(l.header, {x: 0, y: 0, width: 0, height: 0});
        }
        if (!this._editing)
            this._editBar.allocate(new Clutter.ActorBox());
        if (head && l.header)
            this._placeHeaderMenu(l.header, box.y1 + head.y + head.height);

        // tiles: chosen ones in their block, hidden ones away (or in More while editing)
        const inMore = new Set(l.hidden);
        for (const [id, actor] of l.byId) {
            const r = l.items[id];
            if (drag && id === drag.id) {
                this._reveal(actor);
                place(actor, {x: drag.x, y: drag.y, width: drag.width, height: drag.height});
                continue;
            }
            if (!r) {
                this._conceal(actor);
                actor.allocate(new Clutter.ActorBox());
                continue;
            }
            this._reveal(actor);
            place(actor, r);
            if (this._editing && actor.has_style_class_name('lc-more-tile') !== inMore.has(id))
                actor[inMore.has(id) ? 'add_style_class_name' : 'remove_style_class_name']('lc-more-tile');
        }
        for (const it of [...l.sliders, ...l.extras])
            place(it.actor, l.items[it.key]);

        // edit mode: the More title and a badge on each tile
        if (l.items.moreTitle && this._editing) {
            this._moreTitle.show();
            place(this._moreTitle, l.items.moreTitle);
        } else {
            this._moreTitle.hide();
        }
        for (const [actor, badge] of this._badges) {
            const id = this._id(actor);
            const r = drag && id === drag.id ? {x: drag.x, y: drag.y} : l.items[id];
            if (!this._editing || !r) {
                badge.hide();
                continue;
            }
            badge.show();
            const minus = !inMore.has(id);
            if (badge._lcMinus !== minus) {
                // only on a change: a new style or icon reloads the icon, which then misses frames
                badge._lcMinus = minus;
                badge.child.icon_name = minus ? 'list-remove-symbolic' : 'list-add-symbolic';
                badge.set_style_class_name(`lc-badge ${minus ? 'lc-badge-minus' : 'lc-badge-plus'}`);
            }
            place(badge, {x: r.x - 5 * s, y: r.y - 5 * s, width: BADGE * s, height: BADGE * s});
        }
        // the hold ring over the held tile's disc
        if (this._ring.visible && this._press?.item) {
            const icon = this._looks.iconOf(this._press.item);
            const rect = icon && this._board.rectOf(icon);
            if (rect) {
                const pad = 4 * s;
                place(this._ring, {x: rect.x - pad, y: rect.y - pad, width: rect.width + 2 * pad, height: rect.height + 2 * pad});
            }
        } else {
            this._ring.allocate(new Clutter.ActorBox());
        }
        this._last = l;
    }

    // GNOME hangs the Power list under the Power button (its y + height, in the button's parent,
    // which is GNOME's header row starting at 0): here the header sits inside its block, so move
    // the list down to the end of the header row by the difference.
    _placeHeaderMenu(header, bottom) {
        const menu = header.menu;
        const src = menu?.sourceActor;
        if (!menu?.actor || !src)
            return;
        this._headerMenu = menu;
        const dy = Math.round(bottom - (src.y + src.height));
        if (menu.actor.translation_y !== dy)
            menu.actor.translation_y = dy;
    }

    // Hide one of GNOME's actors without touching its visibility (GNOME owns that): nothing drawn,
    // no room, no keyboard focus.
    _conceal(actor) {
        if (this._concealed.has(actor))
            return;
        const focus = [];
        const walk = a => {
            if (a instanceof St.Widget && a.can_focus) {
                focus.push([a, true]);
                a.can_focus = false;
            }
            for (const c of a.get_children())
                walk(c);
        };
        walk(actor);
        this._concealed.set(actor, {opacity: actor.opacity, focus});
        actor.opacity = 0;
    }

    _reveal(actor) {
        const saved = this._concealed.get(actor);
        if (!saved)
            return;
        this._concealed.delete(actor);
        actor.opacity = saved.opacity || 255;
        for (const [a, f] of saved.focus)
            a.can_focus = f;
    }

    // ---- open and close -----------------------------------------------------------------------------
    _onOpen(open) {
        if (open) {
            this._board.activate();
            this._grid.queue_relayout();
        } else {
            this._cancelPress();
            // edit mode ends once the menu is gone: ending it now would reflow the tiles mid-fade
            this._board.release(() => this._setEditing(false));
        }
    }

    // ---- edit mode ----------------------------------------------------------------------------------
    _setEditing(on, animate = true) {
        if (!this._grid || on === this._editing)
            return;
        this._editing = on;
        this._drag = null;
        this._grid[on ? 'add_style_class_name' : 'remove_style_class_name']('lc-editing');
        this._editBar.visible = on;
        for (const tile of this._children('tile')) {
            if (on) {
                if (!this._badges.has(tile))
                    this._makeBadge(tile);
            } else {
                tile.remove_style_class_name('lc-more-tile');
                tile.remove_style_class_name('lc-lifted');
            }
            this._easeOn(tile, on && animate);
        }
        if (!on) {
            for (const b of this._badges.values())
                b.destroy();
            this._badges.clear();
        }
        // the open list (if any) closes: edit mode shows tiles only
        if (on)
            this._menu._activeMenu?.close();
        this._grid.queue_relayout();
        if (on)
            this._done.grab_key_focus();
    }

    // The Goldengate app at its Quick Settings page. False when it is not installed.
    _openApp() {
        const app = Shell.AppSystem.get_default().lookup_app('io.github.viswazgummadi.Goldengate.desktop');
        const program = app?.get_app_info()?.get_executable();
        if (!program || !GLib.find_program_in_path(program))
            return false;
        this._menu.close();
        try {
            Gio.AppInfo.create_from_commandline(`${GLib.shell_quote(program)} quick`, app.get_name(), Gio.AppInfoCreateFlags.SUPPORTS_STARTUP_NOTIFICATION)
                .launch([], global.create_app_launch_context(global.get_current_time(), -1));
            return true;
        } catch (e) {
            console.warn(`[lucent-control] cannot open Goldengate: ${e.message}`);
            return false;
        }
    }

    _easeOn(actor, on) {
        if (on && !actor._lcEasing) {
            actor.save_easing_state();
            actor.set_easing_duration(ms(EDIT_EASE, this._config.v));
            actor.set_easing_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
            actor._lcEasing = true;
        } else if (!on && actor._lcEasing) {
            actor.restore_easing_state();
            delete actor._lcEasing;
        }
    }

    _makeBadge(tile) {
        const badge = new St.Button({style_class: 'lc-badge', can_focus: false, reactive: true,
            child: new St.Icon({icon_name: 'list-remove-symbolic'})});
        badge._lcBadge = true;
        badge.connect('clicked', () => this._toggleShown(tile));
        this._badges.set(tile, badge);
        this._grid.add_child(badge);
        return badge;
    }

    // keyboard: the focus stays on the tile, wherever it moved
    _toggleShown(tile, keyboard = false) {
        const id = this._id(tile);
        const chosen = this._chosen();
        this._save(chosen.includes(id) ? hide(chosen, id) : add(chosen, this._present(), id));
        if (keyboard)
            tile.grab_key_focus();
    }

    // ---- events ------------------------------------------------------------------------------------
    _itemOf(actor) {
        for (let a = actor; a; a = a.get_parent()) {
            const parent = a.get_parent();
            if (parent === this._grid)
                return a;
        }
        return null;
    }

    _isOurs(actor) {
        for (let a = actor; a && a !== this._grid; a = a.get_parent()) {
            if (this._isOwn(a))
                return true;
        }
        return false;
    }

    _onEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            if (this._tab(event))
                return Clutter.EVENT_STOP;
            return this._editing ? this._editKey(event) : this._key(event);
        }
        const isPress = type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN;
        const isRelease = type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.TOUCH_END;
        const isMotion = type === Clutter.EventType.MOTION || type === Clutter.EventType.TOUCH_UPDATE;
        if (!isPress && !isRelease && !isMotion)
            return Clutter.EVENT_PROPAGATE;
        const src = global.stage.get_event_actor(event);
        if (this._editing)
            return this._editPointer(event, src, isPress, isRelease);
        return this._pointer(event, src, isPress, isRelease);
    }

    _settingsFor(item) {
        const kind = this._kind(item);
        if (kind === 'tile')
            return settingsFor(this.idOf(item));
        if (kind === 'slider')
            return SLIDER_SETTINGS[item.constructor.name] ?? ['sound'];
        return null;
    }

    _pointer(event, src, isPress, isRelease) {
        const gestures = this._config.v.gestures !== false;
        const [x, y] = event.get_coords();
        if (isPress) {
            this._cancelPress();
            if (this._isOurs(src))
                return Clutter.EVENT_PROPAGATE;
            const item = this._itemOf(src);
            const kind = item && this._kind(item);
            if (!item || (kind !== 'tile' && kind !== 'slider'))
                return Clutter.EVENT_PROPAGATE;
            const button = event.type() === Clutter.EventType.TOUCH_BEGIN ? 1 : event.get_button();
            const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
            const settings = gestures ? this._settingsFor(item) : null;
            if (settings && (button === 3 || (button === 1 && ctrl))) {
                this._press = {item, settings, instant: true};
                return Clutter.EVENT_STOP;
            }
            if (button !== 1 || kind !== 'tile')
                return Clutter.EVENT_PROPAGATE;
            const words = item instanceof QuickMenuToggle && item.menuEnabled && !this._looks.isSmall(item) &&
                !onDisc(this._looks.iconOf(item), x, y);
            this._press = {item, settings, words, x, y, held: false};
            if (settings && gestures) {
                const hold = Math.max(200, this._config.v.hold ?? 500);
                this._ring.run(hold);
                this._grid.queue_relayout();
                this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, hold, () => {
                    this._holdId = 0;
                    if (!this._press)
                        return GLib.SOURCE_REMOVE;
                    this._press.held = true;
                    this._ring.stop();
                    releaseButtons(this._press.item);
                    this._openSettings(this._press.settings);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return words ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        const p = this._press;
        if (!p)
            return Clutter.EVENT_PROPAGATE;
        if (!isRelease) {
            // moved too far: no hold (and no list from the words)
            if (!p.instant && !p.held && Math.hypot(x - p.x, y - p.y) > HOLD_SLOP * this._scale()) {
                this._stopHold();
                if (p.words) {
                    this._press = null;
                    return Clutter.EVENT_STOP;
                }
            }
            return p.words || p.instant ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        this._press = null;
        this._stopHold();
        const over = this._itemOf(src) === p.item;
        if (p.instant) {
            if (over)
                this._openSettings(p.settings);
            return Clutter.EVENT_STOP;
        }
        if (p.held)
            return Clutter.EVENT_STOP;
        if (p.words) {
            if (over)
                p.item.menu.open();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Tab and Shift+Tab go in the order on screen, not GNOME's child order (wrapping around).
    _tab(event) {
        const sym = event.get_key_symbol();
        if (![Clutter.KEY_Tab, Clutter.KEY_KP_Tab, Clutter.KEY_ISO_Left_Tab].includes(sym))
            return false;
        const list = this._focusOrder();
        const at = list.indexOf(global.stage.get_key_focus());
        if (at < 0)
            return false;
        const back = sym === Clutter.KEY_ISO_Left_Tab || (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
        list[(at + (back ? -1 : 1) + list.length) % list.length].grab_key_focus();
        return true;
    }

    _focusOrder() {
        const tiles = this._tiles();
        const byId = new Map(tiles.map(t => [t.id, t.actor]));
        const present = tiles.map(t => t.id);
        const chosen = this._chosen();
        const ids = [...shown(chosen, present), ...(this._editing ? more(chosen, present) : [])];
        const items = [this._editing ? this._editBar : this._children('header')[0],
            ...ids.map(id => byId.get(id)), ...this._children('slider'), ...this._children('extra')];
        const out = [];
        const walk = a => {
            if (!a?.visible)
                return;
            if (a instanceof St.Widget && a.can_focus)
                out.push(a);
            for (const c of a.get_children())
                walk(c);
        };
        items.forEach(walk);
        return out;
    }

    _key(event) {
        const item = this._itemOf(global.stage.get_key_focus());
        if (!item)
            return Clutter.EVENT_PROPAGATE;
        const sym = event.get_key_symbol();
        const shift = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
        if (sym === Clutter.KEY_Menu || (sym === Clutter.KEY_F10 && shift)) {
            const settings = this._config.v.gestures !== false ? this._settingsFor(item) : null;
            if (settings) {
                this._openSettings(settings);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (shift && (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) &&
            item instanceof QuickMenuToggle && item.menuEnabled) {
            item.menu.open();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _stopHold() {
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
        if (this._ring.visible) {
            this._ring.stop();
            this._grid?.queue_relayout();
        }
    }

    _cancelPress() {
        this._stopHold();
        this._press = null;
        this._drag = null;
    }

    _openSettings(args) {
        this._menu.close();
        try {
            Util.spawn(['gnome-control-center', ...args]);
        } catch (e) {
            console.warn(`[lucent-control] cannot open Settings: ${e.message}`);
        }
    }

    // ---- edit mode: pointer and keys ----------------------------------------------------------------
    _editPointer(event, src, isPress, isRelease) {
        if (this._isOurs(src) && !this._drag)
            return Clutter.EVENT_PROPAGATE;
        const [sx, sy] = event.get_coords();
        const [, gx, gy] = this._grid.transform_stage_point(sx, sy);
        if (isPress) {
            const item = this._itemOf(src);
            if (!item || this._kind(item) !== 'tile')
                return Clutter.EVENT_STOP; // nothing else works while editing
            const box = item.get_allocation_box();
            this._drag = {item, id: this._id(item), gx, gy, dx: gx - box.x1, dy: gy - box.y1,
                width: box.get_width(), height: box.get_height(), dragging: false, target: null, x: 0, y: 0};
            return Clutter.EVENT_STOP;
        }
        const d = this._drag;
        if (!d)
            return Clutter.EVENT_STOP;
        if (!isRelease) {
            if (!d.dragging && Math.hypot(gx - d.gx, gy - d.gy) > DRAG_START * this._scale()) {
                d.dragging = true;
                this._easeOn(d.item, false);
                d.item.add_style_class_name('lc-lifted');
                d.item.get_parent().set_child_above_sibling(d.item, null);
                this._badges.get(d.item)?.get_parent()?.set_child_above_sibling(this._badges.get(d.item), null);
            }
            if (d.dragging) {
                d.x = gx - d.dx;
                d.y = gy - d.dy;
                d.target = this._dropTarget(d, gx, gy);
                this._grid.queue_relayout();
            }
            return Clutter.EVENT_STOP;
        }
        // release
        this._drag = null;
        if (d.dragging) {
            d.item.remove_style_class_name('lc-lifted');
            this._easeOn(d.item, true);
            const chosen = this._chosen();
            const present = this._present();
            if (d.target?.where === 'tiles')
                this._save(moveTo(chosen, present, d.id, d.target.index));
            else
                this._save(hide(chosen, d.id));
        } else if (!this._chosen().includes(d.id)) {
            // a click on a tile under More adds it
            this._toggleShown(d.item);
        }
        this._grid.queue_relayout();
        return Clutter.EVENT_STOP;
    }

    // Where a dragged tile would land: among the shown tiles, or (over More, or below the tiles)
    // hidden.
    _dropTarget(d, gx, gy) {
        const width = this._grid.get_allocation_box().get_width();
        const l = this.measure(width, {exclude: d.id});
        const tiles = l.blocks.tiles;
        const moreBlock = l.blocks.more;
        const tilesBottom = tiles ? tiles.y + tiles.height : 0;
        if ((moreBlock && gy >= moreBlock.y - GAP * this._scale() / 2) || (!moreBlock && tiles && gy > tilesBottom + GAP * this._scale()))
            return {where: 'more'};
        const rects = l.order.map(id => l.items[id]).filter(Boolean);
        return {where: 'tiles', index: dropIndex(rects, gx, gy)};
    }

    // The place in `order` of the tile nearest above (-1) or below (1) the one at `i`.
    _beside(order, i, step) {
        const at = id => this._last?.items[id];
        const from = at(order[i]);
        const middle = r => r.x + r.width / 2;
        const rows = from ? order.map((id, n) => [at(id), n]).filter(([r]) => r && (r.y - from.y) * step > 0) : [];
        if (!rows.length)
            return i;
        rows.sort(([a], [b]) => (a.y - b.y) * step || Math.abs(middle(a) - middle(from)) - Math.abs(middle(b) - middle(from)));
        return rows[0][1];
    }

    _editKey(event) {
        const sym = event.get_key_symbol();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        if (sym === Clutter.KEY_Escape) {
            this._setEditing(false);
            if (this._systemItem)
                this._reveal(this._systemItem);
            (this._pencil.can_focus ? this._pencil : this._focusOrder()[0])?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        if (this._isOurs(focus))
            return Clutter.EVENT_PROPAGATE; // Reset, Done, the pencil: their own keys
        const item = this._itemOf(focus);
        if (!item || this._kind(item) !== 'tile')
            return [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(sym)
                ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        const id = this._id(item);
        const chosen = this._chosen();
        const present = this._present();
        const isShown = chosen.includes(id);
        if ([Clutter.KEY_Delete, Clutter.KEY_BackSpace, Clutter.KEY_minus, Clutter.KEY_KP_Subtract].includes(sym)) {
            if (isShown)
                this._toggleShown(item, true);
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space, Clutter.KEY_plus, Clutter.KEY_KP_Add].includes(sym)) {
            if (!isShown)
                this._toggleShown(item, true);
            return Clutter.EVENT_STOP;
        }
        if (ctrl && isShown) {
            const order = shown(chosen, present);
            const i = order.indexOf(id);
            const step = {[Clutter.KEY_Left]: -1, [Clutter.KEY_Up]: -1, [Clutter.KEY_Right]: 1, [Clutter.KEY_Down]: 1}[sym];
            if (step !== undefined) {
                const vertical = sym === Clutter.KEY_Up || sym === Clutter.KEY_Down;
                const to = vertical ? this._beside(order, i, step) : Math.max(0, Math.min(order.length - 1, i + step));
                if (to !== i)
                    this._save(moveTo(chosen, present, id, to));
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
}

// Is the point on a tile's disc?
function onDisc(icon, x, y) {
    if (!icon?.mapped)
        return false;
    const e = icon.get_transformed_extents();
    const slop = 6;
    return x >= e.get_x() - slop && x <= e.get_x() + e.get_width() + slop &&
        y >= e.get_y() - slop && y <= e.get_y() + e.get_height() + slop;
}

// A held tile opened Settings: its buttons must not stay pressed (or fire on release).
function releaseButtons(actor) {
    if (actor instanceof St.Button)
        actor.fake_release();
    for (const c of actor.get_children())
        releaseButtons(c);
}

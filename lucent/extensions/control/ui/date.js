// SPDX-License-Identifier: GPL-3.0-or-later
// The clock menu in the same glass, as two panes that end on one line:
//
//   left   the notifications, each its own card (an app's notifications stack, the cards behind
//          peeking out under the front one, as GNOME lays them out); under them two separate
//          buttons: Do Not Disturb (round, a minus, lit while on) and Clear. A card's ×
//          shows on hover or keyboard focus. Nothing to show: one quiet card fills the room.
//          The glass changes between the two instead of swapping: cleared cards leave over a block
//          that opens out from where they were into the quiet card; the first new card gathers
//          the quiet card into itself. Clear fades with it.
//   right  the calendar block: the date, the month, then Today: Lucent Shelf's plan for the day
//          (when the Shelf is there) in place of GNOME's empty "No Events". World clocks and
//          weather show only once they are set up; their "Add…" / "Select…" links are hidden.
//
// The media player is left out of the list (Lucent Shelf has one), unless the setting says
// otherwise.
//
// GNOME's widgets stay as they are; two glass boards are laid under them: one under the whole
// menu (calendar block, the two buttons, the "no notifications" card) and one under the list,
// clipped to where it scrolls. Blur my Shell's glass is kept off the menu (ui/bms.js).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {Morph, intersect, union} from '../core/morph.js';
import {GlassBoard} from './board.js';
import {keepBlurMyShellOff} from './bms.js';
import {glassParams, icon} from './theme.js';

const BLOCK_RADIUS = 28; // Lucent Shelf's
const CARD_RADIUS = 20;
const HEADER_RADIUS = 16;
const STACK_SHOWN = 2; // cards drawn behind a collapsed group's front card (GNOME shows 3 in all)
const LIST_ALONE = 420; // the list's height without the calendar block beside it
const AGENDA_ROWS = 4;
// The glass changing between the cards and the quiet card (ms): out = the list emptied, in = the
// first card came. FADE: the quiet card's bell and words, and the Clear button.
const MORPH_OUT = 380;
const MORPH_IN = 300;
const FADE = 180;
const AGENDA_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-shelf', 'agenda.json']);

export class DateControl {
    constructor({config, dark}) {
        this._config = config;
        this._dark = dark;
        this._mediaHidden = false;
        this._keys = new WeakMap(); // message (or list item) -> its card's key
        this._nextKey = 0;
        this._touched = new Set(); // the words of stacked messages we hid at some point
        this._morph = null; // {kind: 'out' | 'in', m: Morph, last: rect, ending: frames left}
        this._leaving = new Set(); // messages on their way out
        this._home = null; // where the settled cards are (outer board coordinates)
        this._enable();
    }

    _enable() {
        const dm = Main.panel.statusArea.dateMenu;
        this._dm = dm;
        this._menu = dm.menu;
        this._list = dm._messageList;
        this._view = this._list._messageView;
        this._scroll = this._list._scrollView;
        this._clear = this._list._clearButton;
        this._controls = this._clear.get_parent();
        this._placeholder = this._list._placeholder;
        this._calendarColumn = dm._calendar.get_parent();
        this._bin = this._menu.box.get_first_child();

        this._menu.box.add_style_class_name('lc-date');
        this._bmsOff = keepBlurMyShellOff(this._menu.box, this._menu.actor);

        // Do Not Disturb: a round button with a minus (lit while on), left; Clear: a pill, right
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._dnd = new St.Button({style_class: 'lc-dnd', can_focus: true, toggle_mode: false,
            y_align: Clutter.ActorAlign.CENTER, child: icon('list-remove-symbolic', 16)});
        this._dnd.connect('clicked', () =>
            this._notifications.set_boolean('show-banners', !this._notifications.get_boolean('show-banners')));
        this._notifications.connectObject('changed::show-banners', () => this._syncDnd(), this);
        this._syncDnd();
        this._controls.insert_child_at_index(this._dnd, 0);
        this._clearWas = {x_expand: this._clear.x_expand, x_align: this._clear.x_align};
        this._clear.set({x_expand: true, x_align: Clutter.ActorAlign.END});

        // nothing to show: one quiet card over the list's room, the bell and the words in its middle
        const ph = this._placeholder;
        this._placeholderWas = {x_align: ph.x_align, y_align: ph.y_align, x_expand: ph.x_expand, y_expand: ph.y_expand,
            icon: ph._icon ? [ph._icon.y_expand, ph._icon.y_align] : null,
            label: ph._label ? [ph._label.y_expand, ph._label.y_align] : null};
        ph.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, x_expand: true, y_expand: true});
        // GNOME ties Clear to the placeholder without syncing it at the start, so an empty list
        // shows a dead Clear until the first notification: keep it in step ourselves
        ph.connectObject('notify::visible', () => this._onEmptyChanged(), this);
        this._clear.visible = !ph.visible;
        this._watchLeaving();
        ph._icon?.set({y_expand: true, y_align: Clutter.ActorAlign.END});
        ph._label?.set({y_expand: true, y_align: Clutter.ActorAlign.START});

        // the calendar block: a line under the month, then Today
        this._displays = dm._displaysSection;
        this._divider = new St.Widget({style_class: 'lc-divider', x_expand: true});
        this._calendarColumn.insert_child_below(this._divider, this._displays);
        this._agenda = new St.BoxLayout({style_class: 'lc-agenda', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, visible: false});
        this._displays.child.insert_child_at_index(this._agenda, 0);
        this._sections = [dm._eventsItem, dm._clocksItem, dm._weatherItem].filter(Boolean);
        for (const section of this._sections)
            section.connectObject('notify::visible', () => this._syncSection(section), this);

        // the glass
        const params = r => glassParams(this._config.v, this._dark(), r);
        this._outer = new GlassBoard({params, name: 'lc-date-board', track: b => this._trackOuter(b)});
        this._bin.insert_child_at_index(this._outer, 0);
        this._cards = new GlassBoard({params, name: 'lc-cards-board', track: b => this._trackCards(b)});
        this._list.insert_child_at_index(this._cards, 0);

        this._menu.connectObject('open-state-changed', (m, open) => {
            this._settle();
            if (open)
                this._syncCalendarBlock();
            for (const b of [this._outer, this._cards])
                b[open ? 'activate' : 'release']();
        }, this);

        this.configChanged();
        this._syncCalendarBlock();
    }

    _syncDnd() {
        const on = !this._notifications.get_boolean('show-banners');
        this._dnd[on ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        this._dnd.accessible_name = on ? 'Do Not Disturb is on' : 'Do Not Disturb is off';
    }

    // The media player: in the list or not (setting hideMedia).
    _syncMedia() {
        const hide = this._config.v.hideMedia !== false;
        const view = this._view;
        if (hide === this._mediaHidden || !view._mediaSource)
            return;
        this._mediaHidden = hide;
        if (hide) {
            view._mediaSource.disconnectObject(view);
            for (const player of [...view._playerToMessage.keys()])
                view._removePlayer(player);
        } else {
            view._setupMpris();
        }
    }

    configChanged() {
        this._syncMedia();
        // the calendar block: there or not (setting hideCalendar)
        this._calendarColumn.visible = this._config.v.hideCalendar !== true;
        this.restyle();
    }

    restyle() {
        this._outer.restyle();
        this._cards.restyle();
    }

    // ---- the calendar block -----------------------------------------------------------------

    _syncCalendarBlock() {
        this._fillAgenda(readAgenda());
        for (const section of this._sections)
            this._syncSection(section);
        this._divider.visible = this._agenda.visible || this._sections.some(s => s.visible);
    }

    // GNOME sets a section's visibility itself; put ours back on top of it.
    _syncSection(section) {
        if (section.visible && this._unwanted(section))
            section.hide();
    }

    _unwanted(section) {
        const dm = this._dm;
        if (section === dm._eventsItem) // "No Events" while the Shelf's plan is shown
            return this._agenda.visible && onlyPlaceholder(section._eventsList);
        if (section === dm._clocksItem) // "Add World Clocks…"
            return hasClass(section, 'no-world-clocks');
        if (section === dm._weatherItem) // "Select Weather Location…"
            return !!section._titleLabel?.has_style_class_name('no-location');
        return false;
    }

    _fillAgenda(agenda) {
        const box = this._agenda;
        box.destroy_all_children();
        if (!agenda) {
            box.hide();
            return;
        }
        const title = agenda.overdue > 0 ? `Today · ${agenda.overdue} overdue` : 'Today';
        box.add_child(new St.Label({text: title, style_class: 'lc-agenda-title'}));
        const items = Array.isArray(agenda.today) ? agenda.today.filter(i => i?.title) : [];
        items.slice(0, AGENDA_ROWS).forEach((item, i) => {
            const row = new St.BoxLayout({style_class: 'lc-agenda-row', x_expand: true});
            // no y_expand: Clutter passes expand up to the box, and the rows would share the
            // column's spare height
            const bar = new St.Widget({style_class: `lc-agenda-bar${i === 0 || item.important ? ' lc-agenda-bar-lit' : ''}`});
            const words = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
                y_align: Clutter.ActorAlign.CENTER});
            words.add_child(new St.Label({text: String(item.title), style_class: 'lc-agenda-name'}));
            if (item.time)
                words.add_child(new St.Label({text: String(item.time), style_class: 'lc-agenda-time'}));
            row.add_child(bar);
            row.add_child(words);
            box.add_child(row);
        });
        if (items.length > AGENDA_ROWS)
            box.add_child(new St.Label({text: `${items.length - AGENDA_ROWS} more`, style_class: 'lc-agenda-more'}));
        if (items.length === 0)
            box.add_child(new St.Label({text: 'Nothing planned', style_class: 'lc-agenda-empty'}));
        const next = agenda.next;
        if (next?.title) {
            const when = [shortDay(next.date), next.time].filter(Boolean).join(', ');
            box.add_child(new St.Label({text: `Next: ${next.title}${when ? ` · ${when}` : ''}`,
                style_class: 'lc-agenda-next'}));
        }
        box.show();
    }

    // ---- the glass --------------------------------------------------------------------------

    // The calendar block, the two buttons, and (when empty) the "No Notifications" card.
    // (The outer board is activated first, so it runs first in each frame: the morph is decided
    // here and the cards board follows it in the same frame.)
    _trackOuter(board) {
        this._capList();
        const pieces = [];
        const cal = board.rectOf(this._calendarColumn);
        if (cal)
            pieces.push({key: 'calendar', ...cal, radius: BLOCK_RADIUS});
        if (this._list.visible) {
            const room = this._roomPiece(board);
            if (room)
                pieces.push({key: 'empty', ...room});
            for (const [key, button] of [['dnd', this._dnd], ['clear', this._clear]]) {
                const r = button.visible ? board.rectOf(button) : null;
                if (r)
                    pieces.push({key, ...r, radius: Math.floor(r.height / 2), opacity: button.opacity});
            }
        } else {
            this._morph = null;
        }
        return pieces;
    }

    // ---- the change between the cards and the quiet card ------------------------------------

    // The quiet card's glass now: steady while the list is empty, on its way while it changes,
    // none while there are cards. Also notes where the settled cards are, for the next change.
    _roomPiece(board) {
        if (this._morph?.kind !== 'out') {
            const home = this._cardsAt(board, true);
            if (home)
                this._home = home;
        }
        // a card came while the others were leaving: gather back into it
        if (this._morph?.kind === 'out' && !this._placeholder.visible && !this._allLeaving()) {
            this._startMorph('in');
            this._fade(this._clear, 255, 0);
        }

        const morph = this._morph;
        if (!morph)
            return this._placeholder.visible ? this._roomAt(board) : null;

        const now = GLib.get_monotonic_time() / 1000;
        const to = morph.kind === 'out' ? this._roomAt(board) : this._cardsAt(board, false);
        if (morph.ending > 0) {
            // the cards are drawn from this frame on; the block stays under them two more frames
            morph.ending--;
            if (morph.ending === 0)
                this._morph = null;
            return to ?? morph.last;
        }
        // not known (yet) where the block goes: it holds where it is, and moves on from there once
        // it is known (no jump when the place is found late or lost for a moment)
        if (!to) {
            morph.m.from = {...morph.last};
            morph.m.start = now;
            return morph.last;
        }
        const r = morph.m.at(now, to);
        morph.last = r;
        if (morph.m.done(now) && to) {
            if (morph.kind === 'in')
                morph.ending = 2;
            else if (this._placeholder.visible)
                this._morph = null;
            // (out, and the list not empty yet: the block waits where it ended for the last card
            // to go)
        }
        return r;
    }

    // The room the quiet card fills, as a piece; null when it cannot be told.
    _roomAt(board) {
        const ph = this._placeholder;
        const list = board.rectOf(this._list);
        let r = ph.visible ? board.rectOf(ph) : null;
        if (r && list) {
            // how far in from the list it sits, for when it is hidden
            this._roomInsets = [r.y - list.y, list.x + list.width - r.x - r.width, list.y + list.height - r.y - r.height, r.x - list.x];
        } else if (!r && list) {
            // hidden: it fills the list less its margins (its style may be gone while hidden)
            const node = ph.get_theme_node();
            const [t, rt, b, l] = this._roomInsets ??
                [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].map(side => node.get_margin(side));
            r = {x: list.x + l, y: list.y + t, width: list.width - l - rt, height: list.height - t - b};
        }
        return r && r.width > 0 && r.height > 0 ? {...r, radius: BLOCK_RADIUS} : null;
    }

    // Where the cards are, or will be once they have grown in (their resting place, whatever
    // their zoom), as one rectangle in the board's coordinates, cut to the part of the list in
    // view. settledOnly: only cards that are fully in (not arriving or leaving).
    _cardsAt(board, settledOnly) {
        const view = board.rectOf(this._scroll);
        if (!view)
            return null;
        const rects = [];
        for (const item of this._view.get_children()) {
            if (!item.visible || item === this._view._overlay)
                continue;
            if (settledOnly && !(item.opacity === 255 && item.translation_x === 0 &&
                item.scale_x === 1 && item.scale_y === 1))
                continue;
            for (const {actor, radius} of cardsOf(item)) {
                if (radius)
                    rects.push(this._restingRect(board, item, actor));
            }
        }
        const r = intersect(union(rects), view);
        return r ? {...r, radius: CARD_RADIUS} : null;
    }

    // A card of this list item, where it is when the item is at rest (no zoom, no slide). An item
    // growing in is laid out again every frame (so it has no settled allocation yet) and is given
    // only part of its height: its last box is used, at least as tall as the card wants to be.
    _restingRect(board, item, card) {
        if (!card)
            return null;
        const ib = item.get_allocation_box(), cb = card.get_allocation_box();
        const width = cb.get_width();
        if (!(width > 0))
            return null;
        // (the preferred height counts the card's margins; its box does not)
        const natural = card.get_preferred_height(width)[1] - card.margin_top - card.margin_bottom;
        cb.y2 = cb.y1 + Math.max(cb.get_height(), natural);
        const parent = card.get_parent();
        const point = (x, y) => {
            // into the item's own frame (its zoom and slide left out), then onto the screen
            const p = parent === item ? {x, y}
                : parent.apply_relative_transform_to_point(item, new Graphene.Point3D({x, y, z: 0}));
            return this._view.apply_relative_transform_to_point(null,
                new Graphene.Point3D({x: ib.x1 + p.x, y: ib.y1 + p.y, z: 0}));
        };
        const a = point(cb.x1, cb.y1), b = point(cb.x2, cb.y2);
        const [bx, by] = board.get_transformed_position();
        return {x: Math.round(a.x - bx), y: Math.round(a.y - by),
            width: Math.round(b.x - a.x), height: Math.round(b.y - a.y)};
    }

    _startMorph(kind) {
        const board = this._outer;
        let from = this._morph?.last ?? null;
        if (!from) {
            from = kind === 'out'
                ? this._home ?? this._roomAt(board)
                : this._roomAt(board);
        }
        if (!from) {
            this._morph = null;
            return false;
        }
        const now = GLib.get_monotonic_time() / 1000;
        const ms = adjustAnimationTime(kind === 'out' ? MORPH_OUT : MORPH_IN);
        this._morph = {kind, m: new Morph(from, ms, now), last: from, ending: 0};
        board.queue_redraw();
        return true;
    }

    // The list emptied, or its first card came.
    _onEmptyChanged() {
        const ph = this._placeholder;
        this._clear.visible = !ph.visible;
        if (!this._outer?.active || !this._menu.isOpen) {
            this._settle();
            return;
        }
        if (ph.visible) {
            this._leaving.clear();
            if (this._morph?.kind !== 'out')
                this._startMorph('out');
            // the bell and the words come in as the block opens out
            ph.opacity = 0;
            this._fade(ph, 255, 80);
        } else if (this._startMorph('in')) {
            // Clear comes in with the card (only when there is a change to show: the menu may be
            // opening this very moment, with nothing laid out yet)
            this._clear.opacity = 0;
            this._fade(this._clear, 255, MORPH_IN / 2);
        } else {
            this._settle();
        }
    }

    // GNOME's list says when messages go (one by one, or all at once by Clear); once every
    // message left is going, the quiet card starts to open out under them.
    _watchLeaving() {
        const view = this._view;
        const self = this;
        const clear = view.clear;
        const remove = view._removeMessage;
        this._wrapped = {
            clear(...args) {
                const going = this.messages.filter(m => m.canClose());
                const out = clear.apply(this, args);
                self._willLeave(going);
                return out;
            },
            _removeMessage(message, ...args) {
                const out = remove.call(this, message, ...args);
                self._willLeave([message]);
                return out;
            },
        };
        Object.assign(view, this._wrapped);
    }

    _unwatchLeaving() {
        const view = this._view;
        for (const [name, fn] of Object.entries(this._wrapped ?? {})) {
            if (Object.prototype.hasOwnProperty.call(view, name) && view[name] === fn)
                delete view[name];
        }
        this._wrapped = null;
    }

    _willLeave(messages) {
        for (const m of messages)
            this._leaving.add(m);
        if (!this._outer?.active || !this._menu.isOpen || !this._allLeaving() || this._morph?.kind === 'out')
            return;
        if (this._startMorph('out'))
            this._fade(this._clear, 0, 0);
    }

    _allLeaving() {
        const messages = this._view.messages ?? [];
        return messages.length > 0 && messages.every(m => this._leaving.has(m));
    }

    _fade(actor, to, delay) {
        actor.remove_transition('opacity');
        if (actor.opacity === to)
            return;
        actor.ease({opacity: to, duration: FADE, delay, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    // No change under way: everything where it rests (the menu opened or closed, or the list
    // changed while it was shut).
    _settle() {
        this._morph = null;
        this._leaving.clear();
        for (const actor of [this._placeholder, this._clear]) {
            actor.remove_transition('opacity');
            actor.opacity = 255;
        }
    }

    // One card per notification, clipped to the scrolled area. A collapsed group: the cards
    // behind first, the front card last (on top), and the words of the cards behind hidden, since
    // the glass shows what is under it.
    _trackCards(board) {
        const view = board.rectOf(this._scroll);
        if (!view || !this._list.visible) {
            board.remove_clip();
            this._showStacked(new Set());
            return [];
        }
        board.set_clip(view.x, view.y, view.width, view.height);
        const pieces = [];
        const hide = new Set();
        const shown = [];
        const add = (actor, radius) => {
            if (!actor?.visible || actor.opacity === 0)
                return;
            const r = board.rectOf(actor);
            if (!r || r.y + r.height <= view.y || r.y >= view.y + view.height)
                return;
            let key = this._keys.get(actor);
            if (!key) {
                key = `card${++this._nextKey}`;
                this._keys.set(actor, key);
            }
            // a card sliding out fades: its glass with it
            pieces.push({key, ...r, radius, opacity: opacityWithin(actor, this._view)});
        };
        for (const item of this._view.get_children()) {
            // the overlay GNOME lays over the rest while a group is open is not a card
            if (!item.visible || item.opacity === 0 || item === this._view._overlay)
                continue;
            for (const {actor, radius, words} of cardsOf(item)) {
                if (radius)
                    add(actor, radius);
                const content = actor.get_first_child?.();
                if (content && words === 'hide')
                    hide.add(content);
                else if (content && words === 'show')
                    shown.push(content);
            }
        }
        this._showStacked(hide, shown);
        // while the quiet card gathers into the first card, it is that card's glass
        if (this._morph?.kind === 'in' && !this._morph.ending)
            return [];
        return pieces;
    }

    // Hide the words of exactly these stacked cards; show the others'. Set every frame rather
    // than saved and restored: Blur my Shell hides the same words its own way (it saves and
    // restores them too), and whichever restored last would win.
    _showStacked(hide, shown = []) {
        for (const content of hide) {
            if (!this._touched.has(content)) {
                this._touched.add(content);
                // a card cleared away takes its words with it: forget them then (setting a
                // property on a destroyed actor logs a critical; it does not throw)
                content.connectObject('destroy', () => this._touched.delete(content), this);
            }
            if (content.opacity !== 0)
                content.opacity = 0;
        }
        for (const content of shown) {
            if (this._touched.has(content) && content.opacity !== 255)
                content.opacity = 255;
        }
        if (hide.size === 0 && shown.length === 0) {
            for (const content of this._touched) {
                content.disconnectObject(this);
                content.opacity = 255;
            }
            this._touched.clear();
        }
    }

    // The list may not make the menu taller than the calendar block: past that it scrolls, so
    // both panes end on one line.
    // Measured at the block's real width (text wraps), each frame while open; it only relayouts
    // when the number changes.
    _capList() {
        const column = this._calendarColumn;
        if (column.visible && !column.has_allocation())
            return;
        const natural = column.visible ? column.get_preferred_height(column.get_allocation_box().get_width())[1] : LIST_ALONE;
        if (natural > 0 && (!this._list.natural_height_set || Math.abs(this._list.natural_height - natural) > 0.5))
            this._list.natural_height = natural;
    }

    destroy() {
        this._unwatchLeaving();
        this._settle();
        this._menu.disconnectObject(this);
        this._notifications.disconnectObject(this);
        for (const section of this._sections) {
            section.disconnectObject(this);
            section._sync?.();
        }
        this._showStacked(new Set());
        this._list.natural_height_set = false;
        this._calendarColumn.show();
        this._outer.deactivate();
        this._cards.deactivate();
        this._outer.destroy();
        this._cards.destroy();
        this._dnd.destroy();
        this._agenda.destroy();
        this._divider.destroy();
        this._bmsOff.destroy();
        this._clear.set(this._clearWas);
        const ph = this._placeholder, was = this._placeholderWas;
        ph.disconnectObject(this);
        ph.set({x_align: was.x_align, y_align: was.y_align, x_expand: was.x_expand, y_expand: was.y_expand});
        if (was.icon)
            ph._icon.set({y_expand: was.icon[0], y_align: was.icon[1]});
        if (was.label)
            ph._label.set({y_expand: was.label[0], y_align: was.label[1]});
        if (this._mediaHidden && this._view._mediaSource) {
            this._view._setupMpris();
            this._mediaHidden = false;
        }
        this._menu.box.remove_style_class_name('lc-date');
        this._dm = this._menu = this._list = this._view = this._scroll = this._clear = this._controls = this._placeholder = null;
    }
}

// The opacity of `actor` as drawn inside `top` (0-255): its own and its parents' up to `top`.
function opacityWithin(actor, top) {
    let o = 1;
    for (let a = actor; a && a !== top; a = a.get_parent())
        o *= a.opacity / 255;
    return o * 255;
}

// The cards of one list item, in drawing order (the cards behind first): each with its corner
// radius (0: not drawn, only its words handled) and what to do with its words ('hide' for the
// stacked cards behind a folded group, whose glass shows what is under it; 'show' for the cards of
// an open group; undefined: leave them).
function cardsOf(item) {
    const group = item.get_first_child();
    const parts = group?.has_style_class_name?.('message-notification-group') ? groupParts(group) : null;
    if (!parts)
        return [{actor: group ?? item, radius: CARD_RADIUS}];
    const out = [];
    if (parts.collapsed) {
        const behind = parts.stack.slice(0, STACK_SHOWN);
        for (let i = behind.length - 1; i >= 0; i--)
            out.push({actor: behind[i], radius: CARD_RADIUS});
        for (const message of parts.stack.slice(STACK_SHOWN))
            out.push({actor: message, radius: 0, words: 'hide'});
        for (const entry of out)
            entry.words = 'hide';
        out.push({actor: parts.top, radius: CARD_RADIUS});
    } else {
        if (parts.header?.visible && parts.header.opacity > 0)
            out.push({actor: parts.header, radius: HEADER_RADIUS});
        for (const message of [parts.top, ...parts.stack])
            out.push({actor: message, radius: CARD_RADIUS, words: 'show'});
    }
    return out;
}

// A NotificationMessageGroup's children are [front, cover, ...stacked, header], each message in
// a bin. Its messages, and whether it is folded into a stack.
function groupParts(group) {
    const children = group.get_children();
    if (children.length < 3)
        return null;
    const [front, , ...rest] = children;
    const header = rest.pop();
    const top = front.get_first_child?.() ?? front;
    const stack = rest.map(bin => bin.get_first_child?.() ?? bin).filter(m => m?.visible);
    return {top, stack, header, collapsed: !group.expanded && stack.length > 0};
}

function onlyPlaceholder(list) {
    const children = list?.get_children() ?? [];
    return children.length === 0 ||
        (children.length === 1 && !!children[0].has_style_class_name?.('event-placeholder'));
}

function hasClass(actor, name, depth = 4) {
    if (actor.has_style_class_name?.(name))
        return true;
    return depth > 0 && actor.get_children().some(child => hasClass(child, name, depth - 1));
}

// Lucent Shelf's summary of today (see the Shelf's ui/reminders.js), or null when there is none
// for today.
function readAgenda() {
    try {
        const [, bytes] = GLib.file_get_contents(AGENDA_FILE);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        const now = GLib.DateTime.new_now_local();
        return data?.day === now.format('%Y-%m-%d') ? data : null;
    } catch {
        return null;
    }
}

// "2026-12-09" -> "Wed 9 Dec"; "" when it cannot be read.
function shortDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
    if (!m)
        return '';
    const d = GLib.DateTime.new_local(+m[1], +m[2], +m[3], 0, 0, 0);
    return d ? d.format('%a %-d %b') : '';
}

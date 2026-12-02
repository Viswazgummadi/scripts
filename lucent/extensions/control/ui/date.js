// SPDX-License-Identifier: GPL-3.0-or-later
// The clock menu in the same glass, as two panes that end on one line:
//
//   left   the notifications, each its own card (an app's notifications stack, the cards behind
//          peeking out under the front one, as GNOME lays them out); under them two separate
//          buttons: Do Not Disturb (round, a minus, lit while on) and Clear. A card's ×
//          shows on hover or keyboard focus. Nothing to show: one quiet card fills the room.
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
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {GlassBoard} from './board.js';
import {keepBlurMyShellOff} from './bms.js';
import {glassParams, icon} from './theme.js';

const BLOCK_RADIUS = 28; // Lucent Shelf's
const CARD_RADIUS = 20;
const HEADER_RADIUS = 16;
const STACK_SHOWN = 2; // cards drawn behind a collapsed group's front card (GNOME shows 3 in all)
const AGENDA_ROWS = 4;
const AGENDA_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-shelf', 'agenda.json']);

export class DateControl {
    constructor({config, dark}) {
        this._config = config;
        this._dark = dark;
        this._mediaHidden = false;
        this._keys = new WeakMap(); // message (or list item) -> its card's key
        this._nextKey = 0;
        this._touched = new Set(); // the words of stacked messages we hid at some point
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
        const syncClear = () => {
            this._clear.visible = !ph.visible;
        };
        ph.connectObject('notify::visible', syncClear, this);
        syncClear();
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
            if (open)
                this._syncCalendarBlock();
            for (const b of [this._outer, this._cards])
                b[open ? 'activate' : 'deactivate']();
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
    _trackOuter(board) {
        this._capList();
        const pieces = [];
        const cal = board.rectOf(this._calendarColumn);
        if (cal)
            pieces.push({key: 'calendar', ...cal, radius: BLOCK_RADIUS});
        if (this._list.visible) {
            if (this._placeholder.visible) {
                const empty = board.rectOf(this._placeholder);
                if (empty)
                    pieces.push({key: 'empty', ...empty, radius: BLOCK_RADIUS});
            }
            for (const [key, button] of [['dnd', this._dnd], ['clear', this._clear]]) {
                const r = button.visible ? board.rectOf(button) : null;
                if (r)
                    pieces.push({key, ...r, radius: Math.floor(r.height / 2)});
            }
        }
        return pieces;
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
            pieces.push({key, ...r, radius});
        };
        for (const item of this._view.get_children()) {
            // the overlay GNOME lays over the rest while a group is open is not a card
            if (!item.visible || item.opacity === 0 || item === this._view._overlay)
                continue;
            const group = item.get_first_child();
            const parts = group?.has_style_class_name?.('message-notification-group') ? groupParts(group) : null;
            if (!parts) {
                add(group ?? item, CARD_RADIUS);
                continue;
            }
            if (parts.collapsed) {
                const behind = parts.stack.slice(0, STACK_SHOWN);
                for (let i = behind.length - 1; i >= 0; i--)
                    add(behind[i], CARD_RADIUS);
                for (const message of parts.stack) {
                    const content = message.get_first_child();
                    if (content)
                        hide.add(content);
                }
                add(parts.top, CARD_RADIUS);
            } else {
                if (parts.header?.visible && parts.header.opacity > 0)
                    add(parts.header, HEADER_RADIUS);
                for (const message of [parts.top, ...parts.stack]) {
                    add(message, CARD_RADIUS);
                    const content = message.get_first_child();
                    if (content)
                        shown.push(content);
                }
            }
        }
        this._showStacked(hide, shown);
        return pieces;
    }

    // Hide the words of exactly these stacked cards; show the others'. Set every frame rather
    // than saved and restored: Blur my Shell hides the same words its own way (it saves and
    // restores them too), and whichever restored last would win.
    _showStacked(hide, shown = []) {
        for (const content of hide) {
            this._touched.add(content);
            if (content.opacity !== 0)
                content.opacity = 0;
        }
        for (const content of shown) {
            if (this._touched.has(content) && content.opacity !== 255)
                content.opacity = 255;
        }
        if (hide.size === 0 && shown.length === 0) {
            for (const content of this._touched) {
                try {
                    content.opacity = 255;
                } catch {} // the notification went away with its words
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
        if (!column.has_allocation())
            return;
        const [, natural] = column.get_preferred_height(column.get_allocation_box().get_width());
        if (natural > 0 && (!this._list.natural_height_set || Math.abs(this._list.natural_height - natural) > 0.5))
            this._list.natural_height = natural;
    }

    destroy() {
        this._menu.disconnectObject(this);
        this._notifications.disconnectObject(this);
        for (const section of this._sections) {
            section.disconnectObject(this);
            section._sync?.();
        }
        this._showStacked(new Set());
        this._list.natural_height_set = false;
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

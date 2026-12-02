// SPDX-License-Identifier: GPL-3.0-or-later
// The clock menu in the same glass: each notification (or app group) its own card, the calendar
// its own block, and a bottom row like GNOME's older one: Do Not Disturb on the left, Clear on the
// right. The media player is left out of the list (Lucent Shelf has one), unless the setting says
// otherwise.
//
// GNOME's widgets stay as they are; two glass boards are laid under them: one under the whole
// menu (calendar, bottom row, the "no notifications" card) and one under the list of
// notifications, clipped to where the list scrolls.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {GlassBoard} from './board.js';
import {glassParams} from './theme.js';

const BLOCK_RADIUS = 24;
const CARD_RADIUS = 20;

export class DateControl {
    constructor({config, dark}) {
        this._config = config;
        this._dark = dark;
        this._mediaHidden = false;
        this._keys = new WeakMap(); // list item -> its card's key
        this._nextKey = 0;
        this._enable();
    }

    _enable() {
        const dm = Main.panel.statusArea.dateMenu;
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

        // Do Not Disturb, left of Clear
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._switch = new PopupMenu.Switch(false);
        const label = new St.Label({text: 'Do Not Disturb', y_align: Clutter.ActorAlign.CENTER});
        const box = new St.BoxLayout({style_class: 'lc-dnd-box'});
        box.add_child(label);
        box.add_child(this._switch);
        this._dnd = new St.Button({style_class: 'lc-dnd', child: box, can_focus: true, x_expand: true,
            x_align: Clutter.ActorAlign.START, toggle_mode: false, label_actor: label});
        this._dnd.connect('clicked', () =>
            this._notifications.set_boolean('show-banners', !this._notifications.get_boolean('show-banners')));
        this._notifications.connectObject('changed::show-banners', () => this._syncDnd(), this);
        this._syncDnd();
        this._controls.insert_child_at_index(this._dnd, 0);
        this._clearWas = {x_expand: this._clear.x_expand, x_align: this._clear.x_align};
        this._clear.set({x_expand: false, x_align: Clutter.ActorAlign.END});

        // the glass
        const params = r => glassParams(this._config.v, this._dark(), r);
        this._outer = new GlassBoard({params, name: 'lc-date-board', track: b => this._trackOuter(b)});
        this._bin.insert_child_at_index(this._outer, 0);
        this._cards = new GlassBoard({params, name: 'lc-cards-board', track: b => this._trackCards(b)});
        this._list.insert_child_at_index(this._cards, 0);

        this._menu.connectObject('open-state-changed', (m, open) => {
            for (const b of [this._outer, this._cards])
                b[open ? 'activate' : 'deactivate']();
        }, this);

        this.configChanged();
    }

    _syncDnd() {
        const on = !this._notifications.get_boolean('show-banners');
        this._switch.state = on;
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

    // Calendar column, the bottom row, and (when empty) the "No Notifications" card.
    _trackOuter(board) {
        const pieces = [];
        const cal = board.rectOf(this._calendarColumn);
        if (cal)
            pieces.push({key: 'calendar', ...cal, radius: BLOCK_RADIUS});
        if (this._list.visible) {
            const row = board.rectOf(this._controls);
            if (row)
                pieces.push({key: 'controls', ...row, radius: CARD_RADIUS});
            if (this._placeholder.visible) {
                const empty = board.rectOf(this._placeholder);
                if (empty)
                    pieces.push({key: 'empty', ...empty, radius: CARD_RADIUS});
            }
        }
        return pieces;
    }

    // One card per notification (or app group), clipped to the scrolled area.
    _trackCards(board) {
        const view = board.rectOf(this._scroll);
        if (!view || !this._list.visible) {
            board.remove_clip();
            return [];
        }
        board.set_clip(view.x, view.y, view.width, view.height);
        const pieces = [];
        for (const item of this._view.get_children()) {
            if (!item.visible || item.opacity === 0)
                continue;
            const r = board.rectOf(item);
            if (!r || r.y + r.height <= view.y || r.y >= view.y + view.height)
                continue;
            let key = this._keys.get(item);
            if (!key) {
                key = `card${++this._nextKey}`;
                this._keys.set(item, key);
            }
            pieces.push({key, ...r, radius: CARD_RADIUS});
        }
        return pieces;
    }

    destroy() {
        this._menu.disconnectObject(this);
        this._notifications.disconnectObject(this);
        this._outer.deactivate();
        this._cards.deactivate();
        this._outer.destroy();
        this._cards.destroy();
        this._dnd.destroy();
        this._clear.set(this._clearWas);
        if (this._mediaHidden && this._view._mediaSource) {
            this._view._setupMpris();
            this._mediaHidden = false;
        }
        this._menu.box.remove_style_class_name('lc-date');
        this._menu = this._list = this._view = this._scroll = this._clear = this._controls = null;
    }
}

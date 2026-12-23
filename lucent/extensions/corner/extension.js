// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Corner: a hot corner for Quick Settings.
//
// A thin invisible strip lies along the top edge of the primary monitor, above the system menu
// button and on to the corner. Resting the pointer there opens Quick Settings; clicking toggles it.
// The strip is tracked chrome, so it is hidden while a fullscreen window covers that monitor.
//
// A menu the corner opened is a peek: once the pointer has left the menu (and the corner) for a
// moment, it closes again. Opened by a click (on the corner or the bar), it stays.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// The pointer is clamped to the screen edge, so a few pixels are enough to catch it.
const HOTSPOT_SIZE = 2;
// Without a system menu button to measure, the strip is this wide.
const FALLBACK_WIDTH = 48;
// The peek: how often the pointer is looked at, how far outside the menu it may stray, and for
// how long, before the menu closes.
const LEAVE_POLL = 60;
const LEAVE_MARGIN = 24;
const LEAVE_DELAY = 280;

export default class LucentCornerExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._dwellId = 0;
        this._leaveId = 0;
        this._placeId = 0;
        // One visit to the corner opens the menu once. The visit is used up when the dwell
        // fires and a new one starts when the pointer really leaves.
        this._armed = true;

        this._hotspot = new St.Widget({
            name: 'lucent-corner-hotspot',
            reactive: true,
            track_hover: true,
            width: HOTSPOT_SIZE,
            height: HOTSPOT_SIZE,
        });
        this._hotspot.connect('notify::hover', () => {
            if (this._hotspot.hover) {
                if (this._armed)
                    this._startDwell();
                return;
            }
            this._cancelDwell();
            // An open menu holds the pointer, which looks like the pointer leaving and, when the
            // menu closes, arriving again. Only a leave while the menu is closed is a real one;
            // otherwise the menu would reopen as soon as it is closed with the pointer resting here.
            if (!this._menu?.isOpen)
                this._armed = true;
        });
        // A click opens the menu too. (While the menu is open it takes the click and closes.)
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => {
            this._cancelDwell();
            this._stopLeave();
            this._menu?.toggle();
        });
        this._hotspot.add_action(click);

        Main.layoutManager.addTopChrome(this._hotspot, {trackFullscreen: true});
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        // the strip follows the button as the bar's other items come and go
        // (on the next idle: not from inside the bar's layout pass)
        Main.panel.statusArea.quickSettings?.connectObject('notify::allocation', () => this._queuePlace(), this);
        // the button may be moved within the bar, or its side of the bar grow: its own size says neither
        this._button = Main.panel.statusArea.quickSettings?.container ?? null;
        for (const a of [this._button, Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            a?.connectObject('notify::allocation', () => this._queuePlace(), this);
        this._place();
    }

    disable() {
        this._cancelDwell();
        this._stopLeave();
        Main.layoutManager.disconnectObject(this);
        Main.panel.statusArea.quickSettings?.disconnectObject(this);
        for (const a of [this._button, Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            a?.disconnectObject(this);
        this._button = null;
        if (this._placeId)
            GLib.source_remove(this._placeId);
        this._placeId = 0;
        Main.layoutManager.removeChrome(this._hotspot);
        this._hotspot.destroy();
        this._hotspot = null;
        this._settings = null;
    }

    get _menu() {
        return Main.panel.statusArea.quickSettings?.menu ?? null;
    }

    _queuePlace() {
        this._placeId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._placeId = 0;
            this._place();
            return GLib.SOURCE_REMOVE;
        });
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        // from the button's far edge to the screen's edge (the bar may be slid away: x still holds)
        const button = Main.panel.statusArea.quickSettings;
        let width = FALLBACK_WIDTH, left = null;
        if (button?.has_allocation() && button.width > 0) {
            const x = button.get_transformed_position()[0] - button.container.translation_x; // (where a slide will end)
            width = rtl ? x + button.width - monitor.x : monitor.x + monitor.width - x;
            // other items between it and the corner: they keep their clicks, the strip is over the button only
            if (width > button.width * 1.5 + 24) {
                width = button.width;
                left = x;
            }
        }
        width = Math.max(HOTSPOT_SIZE, Math.min(Math.round(width), monitor.width));
        this._hotspot.set_size(width, HOTSPOT_SIZE);
        this._hotspot.set_position(left !== null ? Math.round(left) : rtl ? monitor.x : monitor.x + monitor.width - width, monitor.y);
    }

    _startDwell() {
        this._cancelDwell();
        this._dwellId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._settings.get_int('dwell-time'), () => {
            this._dwellId = 0;
            this._armed = false;
            const menu = this._menu;
            const allowed = !Main.overview.visible || this._settings.get_boolean('open-in-overview');
            if (menu && !menu.isOpen && allowed) {
                menu.open();
                if (this._settings.get_boolean('close-on-leave'))
                    this._watchLeave(menu);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Close the menu once the pointer has been away from it (and from the corner) for a moment.
    // Not while a button is held (a slider or a tile being dragged).
    _watchLeave(menu) {
        this._stopLeave();
        let away = 0;
        menu.connectObject('open-state-changed', (m, open) => {
            if (!open)
                this._stopLeave();
        }, this);
        this._leaveMenu = menu;
        this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_POLL, () => {
            if (!menu.isOpen) {
                this._leaveId = 0;
                this._stopLeave();
                return GLib.SOURCE_REMOVE;
            }
            const [x, y, mods] = global.get_pointer();
            const held = mods & (Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK |
                Clutter.ModifierType.BUTTON3_MASK);
            // the menu's actor can have no size of its own (Quick Settings): look at what it holds
            const parts = [menu.box, ...menu.actor.get_children(), menu.actor, menu.sourceActor, this._hotspot];
            const inside = held || parts.some(a => near(a, x, y));
            away = inside ? 0 : away + LEAVE_POLL;
            if (away >= LEAVE_DELAY) {
                this._leaveId = 0;
                this._stopLeave();
                // the pointer is away from the corner too: the next visit opens it again
                this._armed = true;
                menu.close();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopLeave() {
        if (this._leaveId)
            GLib.source_remove(this._leaveId);
        this._leaveId = 0;
        this._leaveMenu?.disconnectObject(this);
        this._leaveMenu = null;
    }

    _cancelDwell() {
        if (this._dwellId)
            GLib.source_remove(this._dwellId);
        this._dwellId = 0;
    }
}

// Whether (x, y) is on the actor, or within LEAVE_MARGIN of it.
function near(actor, x, y) {
    if (!actor?.mapped)
        return false;
    const e = actor.get_transformed_extents();
    if (!(e.get_width() > 0 && e.get_height() > 0))
        return false;
    const m = LEAVE_MARGIN;
    return x >= e.get_x() - m && x <= e.get_x() + e.get_width() + m &&
        y >= e.get_y() - m && y <= e.get_y() + e.get_height() + m;
}

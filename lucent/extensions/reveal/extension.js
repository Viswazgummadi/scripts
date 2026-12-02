// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Reveal: the top bar slides away and comes back when the pointer pushes against the top edge.
//
// The bar box stops reserving space (it is tracked chrome without struts), so maximized windows
// take the full height and the bar slides in over them. A pressure barrier along the top edge of
// the primary monitor brings it back: a plain touch of the edge does not, so tabs and title bars
// at the top of a maximized window stay reachable.
//
// The bar stays while the pointer is on it, while one of its menus is open, while it has the
// keyboard focus and while the overview is shown. Otherwise it leaves after a short delay.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// Pressure older than this no longer counts towards the threshold (ms).
const PRESSURE_TIMEOUT = 1000;
// One motion event adds at most this much pressure (px): a single flick is not a push.
const PRESSURE_STEP = 25;
// How often the pointer is looked at while the bar is out (ms).
const POLL = 100;
// The pointer may stray this far below the bar before it counts as gone (px).
const MARGIN = 6;
// Hidden, the bar sits this much further up, so a shadow under it is not left on screen (px).
const SHADOW = 8;
const HELD = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

export default class LucentRevealExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._box = Main.layoutManager.panelBox;
        this._shown = true;
        this._pollId = 0;
        this._away = 0;

        this._patchOverview();
        // The bar keeps its fullscreen behaviour but no longer reserves space.
        Main.layoutManager.untrackChrome(this._box);
        Main.layoutManager.trackChrome(this._box, {affectsStruts: false, trackFullscreen: true});

        this._watchMenus();
        this._box.connectObject(
            'notify::height', () => this._onHeight(),
            // a menu that opened while the bar was away follows it in
            'notify::translation-y', () => Main.panel.menuManager.activeMenu?._boxPointer?.queue_relayout(),
            this);
        global.stage.connectObject('notify::key-focus', () => {
            if (this._hasFocus())
                this._show();
        }, this);
        Main.overview.connectObject(
            'showing', () => this._show(),
            'hidden', () => this._poll(),
            this);
        Main.layoutManager.connectObject('monitors-changed', () => this._buildBarrier(), this);
        this._settings.connectObject('changed::pressure-threshold', () => this._buildBarrier(), this);
        this._buildBarrier();

        // Out at first, so the bar is seen leaving; it goes once the pointer is elsewhere.
        this._poll();
    }

    disable() {
        this._stopPoll();
        this._destroyBarrier();
        this._unwatchMenus();
        this._box.remove_transition('translation-y');
        this._box.translation_y = 0;
        this._box.disconnectObject(this);
        global.stage.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);

        Main.layoutManager.untrackChrome(this._box);
        Main.layoutManager.trackChrome(this._box, {affectsStruts: true, trackFullscreen: true});
        this._unpatchOverview();

        this._box = null;
        this._settings = null;
    }

    // ------------------------------------------------------------ showing and hiding

    _show() {
        if (!this._shown) {
            this._shown = true;
            this._box.remove_transition('translation-y');
            this._box.ease({
                translation_y: 0,
                duration: this._settings.get_int('animation-time'),
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        this._poll();
    }

    _hide() {
        if (!this._shown)
            return;
        this._shown = false;
        this._box.remove_transition('translation-y');
        this._box.ease({
            translation_y: this._hiddenY(),
            duration: this._settings.get_int('animation-time'),
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
        });
    }

    _hiddenY() {
        return -(this._box.height + SHADOW);
    }

    _onHeight() {
        if (!this._shown && !this._box.get_transition('translation-y'))
            this._box.translation_y = this._hiddenY();
        if (this._layout) {
            this._layout._updateWorkAreaBox();
            this._layout.layout_changed();
        }
    }

    _hasFocus() {
        const focus = global.stage.get_key_focus();
        return Boolean(focus) && this._box.contains(focus);
    }

    // While the bar is out, look at the pointer; once nothing has held the bar for the hide delay,
    // it leaves.
    _poll() {
        this._away = 0;
        if (this._pollId)
            return;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL, () => {
            if (!this._shown) {
                this._pollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._away = this._held() ? 0 : this._away + POLL;
            if (this._away < this._settings.get_int('hide-delay'))
                return GLib.SOURCE_CONTINUE;
            this._pollId = 0;
            this._hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopPoll() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
    }

    // Whether something keeps the bar out right now.
    _held() {
        if (Main.overview.visible || Main.panel.menuManager.activeMenu)
            return true;
        if (this._hasFocus())
            return true;
        const [x, y, mods] = global.get_pointer();
        if (mods & HELD)
            return true;
        // where the bar is when it is out, whatever its translation is now
        const [bx, by] = this._box.get_position();
        const [bw, bh] = this._box.get_size();
        return x >= bx && x < bx + bw && y >= by && y < by + bh + MARGIN;
    }

    // ------------------------------------------------------------ the pressure barrier

    _buildBarrier() {
        this._destroyBarrier();
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._monitor = monitor;
        this._pushes = [];
        this._triggered = false;
        // Only a motion upwards is held. Mutter holds a motion if any of its directions is not
        // allowed, so a barrier that allowed only "down" also held down-left and down-right
        // motions that start on the top line: the pointer slid along the edge instead of leaving.
        this._barrier = new Meta.Barrier({
            backend: global.backend,
            x1: monitor.x, x2: monitor.x + monitor.width,
            y1: monitor.y, y2: monitor.y,
            directions: Meta.BarrierDirection.POSITIVE_Y |
                Meta.BarrierDirection.POSITIVE_X | Meta.BarrierDirection.NEGATIVE_X,
        });
        this._barrier.connectObject(
            'hit', (b, event) => this._onPush(event),
            'left', () => {
                this._pushes = [];
                this._triggered = false;
            },
            this);
    }

    _destroyBarrier() {
        this._barrier?.disconnectObject(this);
        this._barrier?.destroy();
        this._barrier = null;
        this._monitor = null;
    }

    // The bar comes back once the pointer has pushed up against the edge far enough within
    // PRESSURE_TIMEOUT. (GNOME's PressureBarrier drops every event that moves more sideways than
    // up, so a push into a top corner hardly counted.) Once triggered, the pointer has to leave
    // the edge before it counts again.
    _onPush(event) {
        if (this._triggered || !(Main.actionMode & Shell.ActionMode.NORMAL))
            return;
        // Not while a button is held: a window dragged to the top edge (to maximize it), a selection.
        // (The event's own "grabbed" is set for every push on Wayland, so it cannot tell.)
        if (global.get_pointer()[2] & HELD)
            return;
        const up = -event.dy;
        if (!(up > 0))
            return;
        // Sideways motion that the side of the screen swallows (a push into a corner) is not a
        // slide; a motion mostly along the edge (across tabs at the top of a window) is no push.
        const m = this._monitor;
        const atSide = (event.dx > 0 && event.x >= m.x + m.width - 1) || (event.dx < 0 && event.x <= m.x);
        if (!atSide && Math.abs(event.dx) > 2 * up)
            return;
        const now = event.time;
        this._pushes = this._pushes.filter(([time]) => now - time < PRESSURE_TIMEOUT);
        this._pushes.push([now, Math.min(up, PRESSURE_STEP)]);
        const pressure = this._pushes.reduce((sum, [, px]) => sum + px, 0);
        if (pressure < this._settings.get_int('pressure-threshold'))
            return;
        this._triggered = true;
        this._pushes = [];
        if (!this._monitor.inFullscreen)
            this._show();
    }

    // ------------------------------------------------------------ the bar's menus

    // A menu of the bar that opens while the bar is away (a shortcut, Lucent Corner) brings it back.
    _watchMenus() {
        const manager = Main.panel.menuManager;
        this._menus = new Set();
        for (const menu of manager._menus ?? [])
            this._watchMenu(menu);
        this._addMenu = (menu, position) => {
            Object.getPrototypeOf(manager).addMenu.call(manager, menu, position);
            this._watchMenu(menu);
        };
        manager.addMenu = this._addMenu;
    }

    _watchMenu(menu) {
        if (this._menus.has(menu))
            return;
        this._menus.add(menu);
        menu.connectObject(
            'open-state-changed', (m, open) => {
                if (open)
                    this._show();
            },
            'destroy', () => this._menus.delete(menu),
            this);
    }

    _unwatchMenus() {
        const manager = Main.panel.menuManager;
        if (manager.addMenu === this._addMenu)
            delete manager.addMenu;
        this._addMenu = null;
        for (const menu of this._menus)
            menu.disconnectObject(this);
        this._menus = null;
    }

    // ------------------------------------------------------------ the overview

    // The overview lays itself out in the work area, which now starts at the top of the screen.
    // The bar is out in the overview, so the overview starts below it, as it did before.
    _patchOverview() {
        const layout = Main.overview._overview?._controls?.layout_manager;
        if (!layout?._workAreaBox || typeof layout._updateWorkAreaBox !== 'function')
            return;
        const box = this._box;
        layout._updateWorkAreaBox = function () {
            Object.getPrototypeOf(this)._updateWorkAreaBox.call(this);
            const monitor = Main.layoutManager.primaryMonitor;
            if (!monitor)
                return;
            const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            const top = box.visible && area.y === monitor.y ? box.height : 0;
            if (!top)
                return;
            const [x, y] = this._workAreaBox.get_origin();
            const [w, h] = this._workAreaBox.get_size();
            this._workAreaBox.set_origin(x, y + top);
            this._workAreaBox.set_size(w, h - top);
        };
        this._layout = layout;
        layout._updateWorkAreaBox();
        layout.layout_changed();
    }

    _unpatchOverview() {
        if (!this._layout)
            return;
        delete this._layout._updateWorkAreaBox;
        this._layout._updateWorkAreaBox();
        this._layout.layout_changed();
        this._layout = null;
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// While a menu of the top bar is open, the desktop's own shortcuts keep working (Alt+Tab, Super,
// the switchers, screenshots...), and the menu gets out of the way as soon as one of them takes
// over: another surface takes the keyboard (the Alt+Tab popup), the overview shows, or a window
// is focused.
//
// GNOME's bar opens its menus with a grab that only lets the "popup" shortcuts through (volume,
// brightness). Its menu manager reads that setting at each open, so adding "normal" to it is all
// it takes; turning Control off puts GNOME's setting back.
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class MenuShortcuts {
    constructor() {
        this._manager = Main.panel.menuManager;
        this._was = this._manager._grabParams;
        if (this._was && typeof this._was.actionMode === 'number') {
            this._manager._grabParams = {...this._was,
                actionMode: this._was.actionMode | Shell.ActionMode.NORMAL};
        }
        this._idle = 0;
        this._always = false;
        global.stage.connectObject('notify::key-focus', () => {
            if (!this._ours(global.stage.get_key_focus()))
                this._later();
        }, this);
        global.display.connectObject('notify::focus-window', () => this._later(true), this);
        Main.overview.connectObject('showing', () => this._later(true), this);
    }

    // Whether the keyboard is on the bar or in one of its menus (or nowhere): moving from one
    // menu of the bar to the next is the bar's own business.
    _ours(focus) {
        if (!focus)
            return true;
        const menus = this._manager._menus ?? [this._manager.activeMenu];
        return Main.panel.contains(focus) ||
            menus.some(m => m && (m.actor.contains(focus) || m.sourceActor?.contains(focus)));
    }

    // Closed from an idle: these signals come from inside another surface's own grab. A keyboard
    // move is checked again then (the bar may have moved on to another of its menus).
    _later(always = false) {
        if (!this._manager.activeMenu)
            return;
        this._always ||= always;
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idle = 0;
            const always = this._always;
            this._always = false;
            if (always || !this._ours(global.stage.get_key_focus()))
                this._manager.activeMenu?.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        if (this._was)
            this._manager._grabParams = this._was;
        this._manager = null;
    }
}

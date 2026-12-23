// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Shelf: tasks planned in a line ("@dec 9 plan the demo") that come back on their day, on one
// sheet of liquid glass that slides in from a screen edge. This file wires the parts together:
// settings, the pages on disk, the panel's layer, reminders, the session-bus service and the
// keyboard shortcut. The parts themselves are in core/ and ui/.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Config, migrateFromNotes} from './core/config.js';
import {Service} from './core/service.js';
import {Store} from './core/store.js';
import {Layer} from './ui/layer.js';
import {Reminders} from './ui/reminders.js';
import {interfaceSettings} from './ui/theme.js';

// Mutter applies a changed key binding a moment later; one retry covers it.
const BIND_RETRY_MS = 700;

export default class LucentShelfExtension extends Extension {
    enable() {
        this._action = 0;
        this._retryId = 0;
        this._startId = 0;
        this._iface = interfaceSettings();
        migrateFromNotes();
        this._config = new Config(() => this._onConfigChanged());
        this._folder = this._config.folder;
        // The monitors and the top bar are still being set up while the shell starts; wait then.
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => this._start(), this);
            return;
        }
        this._start();
    }

    _start() {
        Main.layoutManager.disconnectObject(this);
        this._startParts();
        this._bind();
    }

    // Everything that works on the notes folder.
    _startParts() {
        const config = this._config;
        this._store = new Store(this._folder);
        this._store.tidy = config.v.tidy !== false;
        this._layer = new Layer({config, store: this._store, iface: this._iface});
        this._reminders = new Reminders({store: this._store, config, layer: this._layer});
        this._service = new Service({
            store: this._store,
            onShow: () => this._layer?.present(),
            // a line filed from elsewhere (the launcher, a terminal) says where it went
            onAdded: result => Main.osdWindowManager.showOne(Main.layoutManager.primaryIndex,
                new Gio.ThemedIcon({name: 'object-select-symbolic'}), `${result.when}: ${result.title}`),
        });
    }

    _stopParts() {
        this._service?.destroy();
        this._service = null;
        this._reminders?.destroy();
        this._reminders = null;
        this._layer?.destroy();
        this._layer = null;
        this._store?.destroy();
        this._store = null;
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        this._unbind();
        this._stopParts();
        this._config?.destroy();
        this._config = null;
        this._iface = null;
    }

    _onConfigChanged() {
        if (!this._layer)
            return;
        if (this._config.folder !== this._folder) {
            // another folder: start over on its pages
            this._folder = this._config.folder;
            this._stopParts();
            this._startParts();
        }
        this._store.tidy = this._config.v.tidy !== false;
        this._layer.configChanged();
        this._reminders.refresh();
        if (this._shortcut() !== this._accelerator) {
            this._unbind();
            this._bind();
        }
    }

    _shortcut() {
        return this._config.v.shortcut || '<Super>j';
    }

    // ---- the shortcut ---------------------------------------------------------------------------
    _bind(retry = true) {
        const accelerator = this._shortcut();
        this._accelerator = accelerator;
        const action = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
        if (action === Meta.KeyBindingAction.NONE) {
            if (retry) {
                this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, BIND_RETRY_MS, () => {
                    this._retryId = 0;
                    this._bind(false);
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                Main.notifyError('Lucent Shelf',
                    `Could not use ${accelerator}: another shortcut owns it. Choose another one in the preferences.`);
            }
            return;
        }
        this._action = action;
        this._bindingName = Meta.external_binding_name_for_action(action);
        Main.wm.allowKeybinding(this._bindingName, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
        global.display.connectObject('accelerator-activated', (display, activated) => {
            if (activated === this._action)
                this._layer?.togglePeek();
        }, this);
    }

    _unbind() {
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        global.display.disconnectObject(this);
        if (this._action) {
            Main.wm.allowKeybinding(this._bindingName, Shell.ActionMode.NONE);
            global.display.ungrab_accelerator(this._action);
        }
        this._action = 0;
        this._bindingName = null;
    }

    /**
     * For automated tests (the development probe): drive the panel without a pointer.
     *
     * @param {object} command - {do: 'peek'} | {do: 'edge'} | {do: 'end'} | {do: 'type', text} |
     *     {do: 'add', line} | {do: 'agenda'} | {do: 'calendar', turn, pick} | {do: 'tray'} (the notifications sent) | {do: 'state'}
     * @returns {object} the panel and what it shows
     */
    debug(command) {
        const layer = this._layer;
        if (!layer)
            return {error: 'not started'};
        switch (command.do) {
        case 'peek': layer.togglePeek(); break;
        case 'edge': layer.edgeTriggered(); break;
        case 'end': layer.endSession(); break;
        case 'calendar': layer.calendar.dev(command); break;
        case 'add': return this._store.add(command.line ?? '');
        case 'agenda': return this._store.agenda().map(({plan, ...item}) => item);
        case 'tray': return this._reminders?.sent() ?? [];
        case 'type': {
            const focus = global.stage.get_key_focus();
            if (focus?.insert_text)
                focus.insert_text(command.text ?? '', focus.cursor_position < 0 ? focus.text.length : focus.cursor_position);
            break;
        }
        }
        return layer.devState();
    }
}

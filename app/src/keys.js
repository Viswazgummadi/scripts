// SPDX-License-Identifier: GPL-3.0-or-later
// The keyboard shortcuts this setup uses, wherever each is kept, and who else has a key.
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {GsStore, findSchema} from './stores.js';

const MEDIA = 'org.gnome.settings-daemon.plugins.media-keys';
const CUSTOM = `${MEDIA}.custom-keybinding`;

// "<Primary><Super>K" and "<super><control>k" are one shortcut
export function normal(accel) {
    const [ok, key, mods] = Gtk.accelerator_parse(accel ?? '');
    return ok && key ? Gtk.accelerator_name(Gdk.keyval_to_lower(key), mods) : '';
}

export function caps(accel) {
    const [ok, key, mods] = Gtk.accelerator_parse(accel ?? '');
    if (!ok || !key)
        return [];
    const M = Gdk.ModifierType, out = [];
    for (const [mask, name] of [[M.SUPER_MASK, 'Super'], [M.CONTROL_MASK, 'Ctrl'], [M.ALT_MASK, 'Alt'], [M.SHIFT_MASK, 'Shift']])
        mods & mask && out.push(name);
    const text = Gtk.accelerator_get_label(key, 0);
    out.push(text.length === 1 ? text.toUpperCase() : text);
    return out;
}

// A shortcut needs a modifier, unless it is a key that types nothing (Print, F5 ...).
export function allowed(key, mods) {
    if (mods & (Gdk.ModifierType.SUPER_MASK | Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK))
        return true;
    const c = Gdk.keyval_to_unicode(key);
    return c === 0 && ![Gdk.KEY_Tab, Gdk.KEY_ISO_Left_Tab, Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_BackSpace, Gdk.KEY_Delete,
        Gdk.KEY_Escape, Gdk.KEY_Left, Gdk.KEY_Right, Gdk.KEY_Up, Gdk.KEY_Down, Gdk.KEY_Home, Gdk.KEY_End,
        Gdk.KEY_Page_Up, Gdk.KEY_Page_Down].includes(key);
}

export class Keys {
    constructor(model) {
        this._model = model;
        this._history = model.history;
        const media = this._media = new GsStore(MEDIA);
        const shell = new GsStore('org.gnome.shell.keybindings'), wm = new GsStore('org.gnome.desktop.wm.keybindings');
        this.list = [];
        const {launcher, shelf, clipboard} = model.stores;
        const json = (id, label, store) => this.list.push({id, label, required: true, store,
            get: () => store.get('shortcut') ?? '', put: a => store.set('shortcut', a), on: f => store.on(f)});
        const gs = (id, label, store, key) => store.has(key) && this.list.push({id, label, store,
            get: () => store.get(key)?.find(Boolean) ?? '', put: a => store.set(key, a ? [a] : []), on: f => store.on(f), at: `${store.settings.schema_id}:${key}`});
        if (model.settings.get('launcher.width').available)
            json('launcher', 'Launcher', launcher);
        if (model.settings.get('sidebar.edge').available)
            json('sidebar', 'Sidebar', shelf);
        gs('clipboard', 'Clipboard history', clipboard, 'toggle-menu');
        this._custom();
        gs('files', 'Home folder', media, 'home');
        gs('settings', 'GNOME Settings', media, 'control-center');
        gs('shot', 'Screenshot', shell, 'show-screenshot-ui');
        gs('desktop', 'Show the desktop', wm, 'show-desktop');
        gs('messages', 'Clock menu', shell, 'toggle-message-tray');
        gs('quicksettings', 'Quick Settings', shell, 'toggle-quick-settings');
        gs('close', 'Close the window', wm, 'close');
        gs('lock', 'Lock the screen', media, 'screensaver');
    }

    _custom() {
        const schema = findSchema(CUSTOM);
        if (!schema || !this._media.has('custom-keybindings'))
            return;
        for (const path of this._media.get('custom-keybindings') ?? []) {
            if (!/^\/.*\/$/.test(path) || path.includes('//'))
                continue; // Gio.Settings aborts on a malformed path
            const s = new Gio.Settings({settings_schema: schema, path});
            this.list.push({
                id: path, label: s.get_string('name') || s.get_string('command'), at: `${path}:binding`,
                get: () => s.get_string('binding'), put: a => s.set_string('binding', a),
                on: f => {
                    const id = s.connect('changed::binding', f);
                    return () => s.disconnect(id);
                },
            });
        }
    }

    set(item, accel) {
        const before = item.get();
        if (before === accel)
            return;
        item.put(accel);
        this._history.push({id: null, label: `${item.label} shortcut`, undo: () => item.put(before), redo: () => item.put(accel)});
    }

    // Who has this key already: {label, free()} with free null when it cannot be taken from here.
    owner(accel, except) {
        const want = normal(accel);
        const mine = this.list.find(i => i !== except && normal(i.get()) === want);
        if (mine)
            return {label: mine.label, free: mine.required ? null : () => this.set(mine, '')};
        for (const id of ['org.gnome.shell.keybindings', 'org.gnome.desktop.wm.keybindings', 'org.gnome.mutter.keybindings',
            'org.gnome.mutter.wayland.keybindings', MEDIA]) {
            const store = new GsStore(id);
            for (const key of store._schema?.list_keys() ?? []) {
                if (`${id}:${key}` === except?.at)
                    continue;
                const value = store.get(key);
                if (!Array.isArray(value) || !value.some(a => typeof a === 'string' && a && normal(a) === want))
                    continue;
                if (id === 'org.gnome.desktop.wm.keybindings' && key.startsWith('switch-input-source') && except?.id === 'launcher')
                    continue; // the launcher borrows this one by design
                const left = value.filter(a => normal(a) !== want);
                return {
                    label: store._schema.get_key(key).get_summary() || key.replace(/-/g, ' '),
                    free: store.writable(key) ? () => {
                        store.set(key, left);
                        this._history.push({id: null, label: 'shortcut', undo: () => store.set(key, value), redo: () => store.set(key, left)});
                    } : null,
                };
            }
        }
        return null;
    }
}

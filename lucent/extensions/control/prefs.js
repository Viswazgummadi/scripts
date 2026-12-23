// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences for Lucent Control.
//
// The extension keeps its settings (and the tile layout) in ~/.config/lucent-control/config.json
// and reloads that file whenever it is saved. This window edits it. The tiles can be arranged
// here too, the same as with the pencil in Quick Settings.
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {DEFAULTS, DIR} from './core/config.js';
import {DEFAULT_SHOWN, KNOWN, hide} from './core/tiles.js';

const FILE = GLib.build_filenamev([DIR, 'config.json']);

const NAMES = {
    'wired': 'Wired', 'wifi': 'Wi-Fi', 'hotspot': 'Hotspot', 'bluetooth': 'Bluetooth', 'power-mode': 'Power Mode',
    'night-light': 'Night Light', 'dark-style': 'Dark Style', 'dnd': 'Do Not Disturb', 'airplane': 'Airplane Mode',
    'vpn': 'VPN', 'mobile': 'Mobile Broadband', 'bt-network': 'Bluetooth Network', 'rotation': 'Auto Rotate',
    'keyboard-light': 'Keyboard Light', 'battery': 'Battery',
};

function nameOf(id) {
    if (NAMES[id])
        return _(NAMES[id]);
    const raw = id.replace(/^ext:/, '').replace(/-/g, ' ');
    return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** The settings file as an object, read and written whole. */
class Store {
    constructor() {
        this.data = {};
        this._read();
    }

    // Takes what the file says now: the Goldengate app, the extension or an editor may have written it
    // since this window opened. False when it is not valid JSON; then it is not written over either.
    _read() {
        let bytes;
        try {
            [, bytes] = GLib.file_get_contents(FILE);
        } catch {
            return true; // no file yet: start from the defaults
        }
        try {
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (typeof data !== 'object' || data === null || Array.isArray(data))
                return false;
            this.data = data;
            return true;
        } catch {
            return false;
        }
    }

    get(key) {
        return this.data[key] ?? DEFAULTS[key];
    }

    set(key, value) {
        if (!this._read()) {
            console.warn(`${FILE} is not valid JSON: left as it is`);
            return;
        }
        if (JSON.stringify(this.data[key]) === JSON.stringify(value))
            return;
        this.data[key] = value;
        this.data._help = DEFAULTS._help;
        GLib.mkdir_with_parents(DIR, 0o755);
        GLib.file_set_contents(FILE, `${JSON.stringify(this.data, null, 2)}\n`);
    }
}

export default class LucentControlPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const store = new Store();
        const page = new Adw.PreferencesPage({title: _('Control'), icon_name: 'emblem-system-symbolic'});
        window.add(page);

        const general = new Adw.PreferencesGroup({title: _('Behaviour')});
        page.add(general);
        const sw = (key, title, subtitle) => {
            const row = new Adw.SwitchRow({title, subtitle, active: store.get(key) !== false});
            row.connect('notify::active', () => store.set(key, row.active));
            general.add(row);
        };
        sw('gestures', _('Open a tile\'s settings'), _('Hold a tile, right-click it or Ctrl+click it (Menu key from the keyboard)'));
        const hold = new Adw.SpinRow({
            title: _('Hold time'), subtitle: _('Milliseconds before a held tile opens its settings'),
            adjustment: new Gtk.Adjustment({lower: 200, upper: 2000, step_increment: 50, value: Number(store.get('hold')) || 500}),
        });
        hold.connect('notify::value', () => store.set('hold', Math.round(hold.value)));
        general.add(hold);
        sw('banners', _('Glass pop-up notifications'), _('Banners get the same glass as the cards in the clock menu'));
        sw('swipe', _('Swipe pop-up notifications away'), _('Drag one sideways: it leaves the screen and stays in the clock menu'));
        sw('dots', _('Notification dots on app icons'), _('A dot instead of Dash to Dock\'s number'));
        sw('hideMedia', _('Leave the media player out of the clock menu'), _('Lucent Shelf has one'));
        sw('hideCalendar', _('Leave the calendar out of the clock menu'), _('Lucent Shelf can show one'));
        const themes = ['auto', 'dark', 'light'];
        const theme = new Adw.ComboRow({
            title: _('Theme'),
            model: Gtk.StringList.new([_('Follow the system'), _('Dark'), _('Light')]),
            selected: Math.max(0, themes.indexOf(store.get('theme'))),
        });
        theme.connect('notify::selected', () => store.set('theme', themes[theme.selected]));
        general.add(theme);

        // the tiles: shown ones in order (up, down, hide), then the hidden ones (show)
        const group = new Adw.PreferencesGroup({
            title: _('Quick Settings tiles'),
            description: _('The pencil in Quick Settings does the same, with every tile this computer offers. Tiles this computer lacks are skipped.'),
        });
        page.add(group);
        let rows = [];
        const render = () => {
            for (const r of rows)
                group.remove(r);
            rows = [];
            const tiles = Array.isArray(store.data.tiles) ? [...store.data.tiles] : [...DEFAULT_SHOWN];
            const known = [...new Set([...KNOWN, ...(store.data.known ?? []), ...tiles])];
            const save = next => {
                store.set('tiles', next);
                store.set('known', known);
                render();
            };
            const button = (icon, tip, onClick, sensitive = true) => {
                const b = new Gtk.Button({icon_name: icon, tooltip_text: tip, valign: Gtk.Align.CENTER, sensitive});
                b.add_css_class('flat');
                b.connect('clicked', onClick);
                return b;
            };
            tiles.forEach((id, i) => {
                const row = new Adw.ActionRow({title: nameOf(id), subtitle: _('Shown')});
                row.add_suffix(button('go-up-symbolic', _('Earlier'), () => {
                    const next = [...tiles];
                    [next[i - 1], next[i]] = [next[i], next[i - 1]];
                    save(next);
                }, i > 0));
                row.add_suffix(button('go-down-symbolic', _('Later'), () => {
                    const next = [...tiles];
                    [next[i + 1], next[i]] = [next[i], next[i + 1]];
                    save(next);
                }, i < tiles.length - 1));
                row.add_suffix(button('list-remove-symbolic', _('Hide'), () => save(hide(tiles, id))));
                group.add(row);
                rows.push(row);
            });
            for (const id of known.filter(k => !tiles.includes(k))) {
                const row = new Adw.ActionRow({title: nameOf(id), subtitle: _('Hidden')});
                row.add_suffix(button('list-add-symbolic', _('Show'), () => save([...tiles, id])));
                group.add(row);
                rows.push(row);
            }
            const reset = new Adw.ActionRow({title: _('Back to the default tiles')});
            reset.add_suffix(button('edit-undo-symbolic', _('Reset'), () => save([...DEFAULT_SHOWN])));
            group.add(reset);
            rows.push(reset);
        };
        render();
    }
}

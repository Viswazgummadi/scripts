// SPDX-License-Identifier: GPL-3.0-or-later
// Extensions to switch at the next login. Switching one in a running GNOME Shell makes it restart
// every extension enabled after it, which has crashed the desktop before; before the shell starts
// it is only a change to a list. goldengate-extensions.service runs apply() at that moment.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'goldengate', 'extensions-next-login.json']);

const strings = v => (Array.isArray(v) ? v.filter(s => typeof s === 'string') : []);

export function read() {
    try {
        const [, bytes] = GLib.file_get_contents(FILE);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        return {on: strings(data.on), off: strings(data.off)};
    } catch {
        return {on: [], off: []};
    }
}

export function write({on, off}) {
    if (!on.length && !off.length) {
        GLib.unlink(FILE);
        return;
    }
    GLib.mkdir_with_parents(GLib.path_get_dirname(FILE), 0o755);
    GLib.file_set_contents(FILE, `${JSON.stringify({on, off}, null, 2)}\n`);
}

// The new enabled list: order kept, new ones last, nothing twice.
export function merged(enabled, {on, off}) {
    return [...new Set([...enabled.filter(u => !off.includes(u)), ...on])];
}

export function apply() {
    const change = read();
    if (!change.on.length && !change.off.length)
        return;
    if (!Gio.SettingsSchemaSource.get_default()?.lookup('org.gnome.shell', true))
        return;
    const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
    shell.set_strv('enabled-extensions', merged(shell.get_strv('enabled-extensions'), change));
    // an extension on this list stays off even when it is enabled
    shell.set_strv('disabled-extensions', shell.get_strv('disabled-extensions').filter(u => !change.on.includes(u)));
    Gio.Settings.sync();
    write({on: [], off: []});
}

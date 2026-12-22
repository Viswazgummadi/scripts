// SPDX-License-Identifier: GPL-3.0-or-later
// What GNOME Shell says about its extensions, and the switches queued for the next login.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {EXTENSION_DIRS, Emitter, GsStore, extensionDir} from './stores.js';
import * as Pending from './pending.js';

const NAME = 'org.gnome.Shell.Extensions';
const PATH = '/org/gnome/Shell/Extensions';
export const STATE = {ACTIVE: 1, INACTIVE: 2, ERROR: 3, OUT_OF_DATE: 4};

// the probe is a tool for developing Lucent, not part of the desktop
export const isMine = uuid => (uuid.startsWith('lucent-') && !uuid.startsWith('lucent-probe')) || uuid.endsWith('@local');
const hidden = uuid => uuid.startsWith('lucent-probe');

export class Extensions extends Emitter {
    constructor() {
        super();
        this.list = new Map(); // uuid -> {uuid, name, about, on, state, error, prefs}
        this.connected = false;
        this.allOff = false;
        this.pending = Pending.read();
        this._shell = new GsStore('org.gnome.shell');
        this._bus = null;
        try {
            this._bus = Gio.DBus.session;
            for (const signal of ['ExtensionStateChanged'])
                this._bus.signal_subscribe(NAME, NAME, signal, PATH, null, Gio.DBusSignalFlags.NONE, () => this._soon());
        } catch (e) {
            console.warn(`goldengate: no session bus: ${e.message}`);
        }
        this._shell.on(key => {
            if (['enabled-extensions', 'disabled-extensions', 'disable-user-extensions'].includes(key))
                this._soon();
        });
        this._fromDisk();
        this.refresh();
    }

    _soon() {
        this._timer ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._timer = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Without a shell to ask (another desktop): the folders and the enabled list.
    _fromDisk() {
        const enabled = this._shell.get('enabled-extensions') ?? [];
        this.allOff = this._shell.get('disable-user-extensions') ?? false;
        const list = new Map();
        for (const base of EXTENSION_DIRS) {
            let entries;
            try {
                entries = Gio.File.new_for_path(base).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            } catch {
                continue;
            }
            for (const info of entries) {
                const uuid = info.get_name();
                if (list.has(uuid) || hidden(uuid))
                    continue;
                try {
                    const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([base, uuid, 'metadata.json']));
                    const meta = JSON.parse(new TextDecoder().decode(bytes));
                    const on = enabled.includes(uuid);
                    list.set(uuid, {
                        uuid, name: String(meta.name ?? uuid), about: String(meta.description ?? ''), on,
                        state: on ? STATE.ACTIVE : STATE.INACTIVE, error: '',
                        prefs: GLib.file_test(GLib.build_filenamev([base, uuid, 'prefs.js']), GLib.FileTest.EXISTS),
                    });
                } catch {}
            }
        }
        this.list = list;
    }

    _call(method, args = null) {
        return new Promise((resolve, reject) => {
            if (!this._bus) {
                reject(new Error('GNOME Shell is not reachable'));
                return;
            }
            this._bus.call(NAME, PATH, NAME, method, args, null, Gio.DBusCallFlags.NONE, 5000, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).recursiveUnpack());
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    async refresh() {
        try {
            const [found] = await this._call('ListExtensions');
            if (!Object.keys(found).length)
                throw new Error('no extensions listed');
            this.list = new Map(Object.values(found).filter(e => !hidden(e.uuid)).map(e => [e.uuid, {
                uuid: e.uuid, name: e.name ?? e.uuid, about: e.description ?? '', on: Boolean(e.enabled),
                state: e.state, error: e.error ?? '', prefs: Boolean(e.hasPrefs),
            }]));
            this.allOff = this._shell.get('disable-user-extensions') ?? false;
            this.connected = true;
        } catch (e) {
            this.connected = false;
            this._fromDisk();
        }
        this.emit();
    }

    get(uuid) {
        return this.list.get(uuid) ?? null;
    }

    installed(uuid) {
        return this.list.has(uuid) || extensionDir(uuid) !== null;
    }

    // on now?
    running(uuid) {
        const e = this.get(uuid);
        return Boolean(e?.on && e.state === STATE.ACTIVE && !this.allOff);
    }

    // on after the next login?
    wanted(uuid) {
        if (this.pending.on.includes(uuid))
            return true;
        if (this.pending.off.includes(uuid))
            return false;
        return this.get(uuid)?.on ?? false;
    }

    queued(uuid) {
        const e = this.get(uuid);
        return Boolean(e) && this.wanted(uuid) !== e.on;
    }

    get queue() {
        return [...this.list.keys()].filter(u => this.queued(u));
    }

    want(uuid, on) {
        const rest = list => list.filter(u => u !== uuid);
        const next = {on: rest(this.pending.on), off: rest(this.pending.off)};
        if ((this.get(uuid)?.on ?? false) !== on)
            next[on ? 'on' : 'off'].push(uuid);
        Pending.write(next); // may throw: the caller says so
        this.pending = next;
        this.emit();
    }

    turnAllOn() {
        this._shell.set('disable-user-extensions', false);
    }

    openPrefs(uuid) {
        return this._call('OpenExtensionPrefs', new GLib.Variant('(ssa{sv})', [uuid, '', {}]));
    }
}

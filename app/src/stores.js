// SPDX-License-Identifier: GPL-3.0-or-later
// Where settings live. The app keeps none of its own: every store reads and writes the place the
// extension or program itself uses, and notices when something else changes it.
//
//   get(path)  def(path)  set(path, value)  has(path)  flush()  on(callback) -> stop
//   problem    null, or why the store cannot be written ({file, message})
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {confGet, confSet, getPath, jsoncGet, jsoncSet, same, setPath} from './util.js';

const decoder = new TextDecoder('utf-8', {fatal: true});
const encoder = new TextEncoder();
export const CONFIG = GLib.get_user_config_dir();
export const EXTENSION_DIRS = [
    GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions']),
    '/usr/share/gnome-shell/extensions', '/usr/local/share/gnome-shell/extensions',
];

export function extensionDir(uuid) {
    return EXTENSION_DIRS.map(d => GLib.build_filenamev([d, uuid]))
        .find(d => GLib.file_test(GLib.build_filenamev([d, 'metadata.json']), GLib.FileTest.EXISTS)) ?? null;
}

export class Emitter {
    #callbacks = new Set();

    on(callback) {
        this.#callbacks.add(callback);
        return () => this.#callbacks.delete(callback);
    }

    emit(...args) {
        for (const callback of [...this.#callbacks]) {
            try {
                callback(...args);
            } catch (e) {
                logError(e);
            }
        }
    }
}

// ---- GSettings --------------------------------------------------------------------------------------
export function findSchema(id, uuid = null) {
    const base = Gio.SettingsSchemaSource.get_default();
    const dir = uuid ? extensionDir(uuid) : null;
    if (dir) {
        const schemas = GLib.build_filenamev([dir, 'schemas']);
        if (GLib.file_test(GLib.build_filenamev([schemas, 'gschemas.compiled']), GLib.FileTest.EXISTS)) {
            try {
                const found = Gio.SettingsSchemaSource.new_from_directory(schemas, base, false).lookup(id, true);
                if (found)
                    return found;
            } catch (e) {
                console.warn(`goldengate: ${schemas}: ${e.message}`);
            }
        }
    }
    return base?.lookup(id, true) ?? null;
}

export class GsStore extends Emitter {
    constructor(id, uuid = null) {
        super();
        this.problem = null;
        this._schema = findSchema(id, uuid);
        // Gio.Settings aborts the whole program for a schema that is not installed
        this.settings = this._schema?.get_path() ? new Gio.Settings({settings_schema: this._schema}) : null;
        this.settings?.connect('changed', (s, key) => this.emit(key));
    }

    has(key) {
        return Boolean(this.settings && this._schema.has_key(key));
    }

    writable(key) {
        return this.has(key) && this.settings.is_writable(key);
    }

    get(key) {
        return this.has(key) ? this.settings.get_value(key).recursiveUnpack() : undefined;
    }

    def(key) {
        return this.has(key) ? this.settings.get_default_value(key).recursiveUnpack() : undefined;
    }

    set(key, value) {
        if (!this.writable(key) || same(this.get(key), value))
            return;
        const info = this._schema.get_key(key);
        const type = info.get_value_type().dup_string();
        const variant = new GLib.Variant(type, 'iuxtnq'.includes(type) ? Math.round(value) : value);
        if (info.range_check(variant))
            this.settings.set_value(key, variant);
    }

    flush() {
        Gio.Settings.sync();
    }
}

// ---- files --------------------------------------------------------------------------------------------
// A change is written 120 ms after the last one, into the file as it is at that moment, so an edit
// made elsewhere meanwhile survives. A file that cannot be understood is never written.
class FileStore extends Emitter {
    constructor(path, {isPrivate = false} = {}) {
        super();
        this.path = path;
        this.problem = null;
        this._private = isPrivate;
        this._file = Gio.File.new_for_path(path);
        this._pending = new Map();
        this._writeId = 0;
        this._loadId = 0;
        this.state = this.decode(null);
        this.load();
        this._watch();
    }

    _watch() {
        const dir = this._file.get_parent();
        const name = this._file.get_basename();
        try {
            if (!dir.query_exists(null))
                return;
            this._monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', (m, file, other) => {
                if ((file.get_basename() !== name && other?.get_basename() !== name) || this._loadId)
                    return;
                this._loadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                    this._loadId = 0;
                    const before = JSON.stringify([this.state, this.problem]);
                    this.load();
                    if (JSON.stringify([this.state, this.problem]) !== before)
                        this.emit('*');
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            console.warn(`goldengate: not watching ${this.path}: ${e.message}`);
        }
    }

    _read() {
        try {
            const [, bytes] = this._file.load_contents(null);
            return decoder.decode(bytes);
        } catch (e) {
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return null;
            throw e;
        }
    }

    // Returns the text, or undefined when it cannot be used (then `problem` says why).
    load() {
        try {
            const text = this._read();
            this.state = this.decode(text);
            this.problem = null;
            return text;
        } catch (e) {
            this.problem = {file: this.path, message: e.message};
            return undefined;
        }
    }

    has() {
        return true;
    }

    writable() {
        return this.problem === null;
    }

    get(path) {
        return this._pending.has(path) ? this._pending.get(path) : this.read(this.state, path);
    }

    set(path, value) {
        if (this.problem || same(this.get(path), value))
            return;
        this._pending.set(path, value);
        if (this._writeId)
            GLib.source_remove(this._writeId);
        this._writeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._writeId = 0;
            this._write();
            return GLib.SOURCE_REMOVE;
        });
        this.emit(path);
    }

    flush() {
        if (this._writeId) {
            GLib.source_remove(this._writeId);
            this._writeId = 0;
        }
        this._write();
    }

    _write() {
        if (!this._pending.size)
            return;
        const text = this.load();
        const changes = this._pending;
        this._pending = new Map();
        if (text === undefined) {
            this.emit('*');
            return;
        }
        try {
            const next = this.encode(text, changes);
            if (next !== text) {
                const dir = this._file.get_parent().get_path();
                GLib.mkdir_with_parents(dir, this._private ? 0o700 : 0o755);
                // written beside it and renamed: a full disk or a crash leaves the old file whole
                this._file.replace_contents(encoder.encode(next), null, false,
                    this._private ? Gio.FileCreateFlags.PRIVATE : Gio.FileCreateFlags.NONE, null);
                if (!this._monitor)
                    this._watch();
            }
            this.state = this.decode(next);
            this.written?.();
        } catch (e) {
            this.problem = {file: this.path, message: e.message};
            this.emit('*');
        }
    }
}

export class JsonStore extends FileStore {
    constructor(path, defaults = {}) {
        super(path);
        this._defaults = defaults;
    }

    decode(text) {
        if (text === null || text.trim() === '')
            return {};
        const data = JSON.parse(text);
        if (typeof data !== 'object' || data === null || Array.isArray(data))
            throw new Error('the file should hold one { … } block');
        return data;
    }

    encode(text, changes) {
        const data = text === null || text.trim() === '' ? structured(this._defaults) : JSON.parse(text);
        for (const [path, value] of changes)
            setPath(data, path, value);
        return `${JSON.stringify(data, null, 2)}\n`;
    }

    read(state, path) {
        return getPath(state, path) ?? this.def(path);
    }

    def(path) {
        return getPath(this._defaults, path);
    }
}
const structured = o => JSON.parse(JSON.stringify(o));

const KITTY_DEFAULTS = {
    font_size: '11.0', cursor_shape: 'block', cursor_blink_interval: '-1', background_opacity: '1.0',
    scrollback_lines: '2000', copy_on_select: 'no', tab_bar_edge: 'bottom',
    foreground: '#dddddd', background: '#000000',
};

export class KittyStore extends FileStore {
    decode(text) {
        return {text: text ?? ''};
    }

    encode(text, changes) {
        let out = text ?? '';
        for (const [key, value] of changes)
            out = confSet(out, key, value);
        return out;
    }

    read(state, key) {
        return confGet(state.text, key) ?? this.def(key);
    }

    def(key) {
        return KITTY_DEFAULTS[key];
    }

    // Running windows re-read the file when asked through kitty's own control socket.
    written() {
        const kitten = GLib.find_program_in_path('kitten');
        if (!kitten)
            return;
        let sockets = [];
        try {
            const [, bytes] = GLib.file_get_contents('/proc/net/unix');
            sockets = [...new Set(new TextDecoder().decode(bytes).match(/@kitty-\d+/g) ?? [])];
        } catch {}
        for (const s of sockets) {
            if (GLib.file_test(`/proc/${s.slice(7)}`, GLib.FileTest.EXISTS)) {
                try {
                    Gio.Subprocess.new([kitten, '@', '--to', `unix:${s}`, 'load-config'],
                        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
                } catch {}
            }
        }
    }
}

export class MicroStore extends FileStore {
    decode(text) {
        return {text: text ?? ''};
    }

    encode(text, changes) {
        let out = text ?? '';
        for (const [key, value] of changes)
            out = jsoncSet(out, key, value);
        return out;
    }

    read(state, key) {
        return jsoncGet(state.text, key) ?? this.def(key);
    }

    def(key) {
        return {colorscheme: 'default'}[key];
    }
}

// Auto Unlock keeps one number: how long the password is. 0 is off.
export class LengthStore extends FileStore {
    constructor(path) {
        super(path, {isPrivate: true});
    }

    decode(text) {
        const n = parseInt((text ?? '').trim(), 10);
        return {length: Number.isInteger(n) && n > 0 ? n : 0};
    }

    encode(text, changes) {
        return `${Math.round(changes.get('length'))}\n`;
    }

    read(state) {
        return state.length;
    }

    def() {
        return 0;
    }
}

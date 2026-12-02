// SPDX-License-Identifier: GPL-3.0-or-later
// Downloads in progress, read from the Downloads folder. A browser writes a download into a partial
// file next to its final name (Firefox and Zen "x.part", Chrome "x.crdownload", others
// "x.download") and renames it when it is done. Partial files give the bytes so far, never the
// total, so there is no percentage: only the size, the speed, and whether it is still moving.
//
// No GNOME Shell here: the folder is read through the `fs` given (tests pass a fake one).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const PART_SUFFIXES = ['.part', '.crdownload', '.download'];
export const STALL_MS = 15000; // a partial file untouched this long is not downloading (paused, left over)
export const DONE_MS = 5000; // how long a finished download stays, as "Downloaded"
const RATE_MS = 1500; // the speed is measured over at least this long
const STILL_MS = 3000; // no write for this long: the speed shows 0

export function fmtBytes(n) {
    n = Math.max(0, n);
    if (n < 1e6)
        return `${Math.round(n / 1e3)} KB`;
    if (n < 1e9)
        return `${n < 1e8 ? (n / 1e6).toFixed(1) : Math.round(n / 1e6)} MB`;
    return `${(n / 1e9).toFixed(1)} GB`;
}

// "1.2 GB · 8.4 MB/s", or just the size while the speed is not known yet / nothing arrives.
export function describe(item) {
    return item.rate > 0 ? `${fmtBytes(item.size)} · ${fmtBytes(item.rate)}/s` : fmtBytes(item.size);
}

// The folder on this computer: names in it, and a file's size and last change (ms).
export const localFs = {
    list(dir) {
        let d;
        try {
            d = GLib.Dir.open(dir, 0);
        } catch {
            return null;
        }
        const names = [];
        for (let n = d.read_name(); n !== null; n = d.read_name())
            names.push(n);
        d.close();
        return names;
    },
    stat(path) {
        try {
            const info = Gio.File.new_for_path(path).query_info('standard::size,time::modified',
                Gio.FileQueryInfoFlags.NONE, null);
            return {size: info.get_size(), mtime: info.get_modification_date_time()?.to_unix() * 1000 || 0};
        } catch {
            return null;
        }
    },
};

export function downloadDir() {
    return GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
        GLib.build_filenamev([GLib.get_home_dir(), 'Downloads']);
}

export class DownloadWatch {
    constructor(dir = downloadDir(), fs = localFs) {
        this.dir = dir;
        this._fs = fs;
        // partial file name -> {id, name, size, rate, prevSize, prevAt, shown, done: until (ms) | 0}
        // in the order first seen, so rows keep their places
        this._seen = new Map();
    }

    // What to show now: [{id, name, path, size, rate, done}], in the order they started.
    // path: the partial file while downloading, the final file once done.
    scan(now) {
        const names = this._fs.list(this.dir) ?? [];
        const parts = new Map();
        for (const n of names) {
            const suffix = PART_SUFFIXES.find(s => n.endsWith(s) && n.length > s.length);
            if (suffix)
                parts.set(n, n.slice(0, -suffix.length));
        }

        for (const [part, name] of parts) {
            const st = this._fs.stat(this._path(part));
            if (!st)
                continue;
            let s = this._seen.get(part);
            if (!s || s.done) {
                this._seen.delete(part); // a new download under a finished one's name: start over
                s = {id: part, name, size: st.size, rate: 0, prevSize: st.size, prevAt: now, shown: false, done: 0};
                this._seen.set(part, s);
            }
            const dt = now - s.prevAt;
            if (dt >= RATE_MS) {
                const rate = Math.max(0, (st.size - s.prevSize) * 1000 / dt);
                s.rate = s.rate ? 0.6 * s.rate + 0.4 * rate : rate;
                s.prevSize = st.size;
                s.prevAt = now;
            }
            if (now - st.mtime > STILL_MS)
                s.rate = 0;
            s.size = st.size;
            s.shown = now - st.mtime <= STALL_MS;
        }

        for (const [part, s] of this._seen) {
            if (parts.has(part) && !s.done)
                continue;
            if (s.done) {
                if (now >= s.done)
                    this._seen.delete(part);
                continue;
            }
            // the partial file is gone: renamed to its final name (done), or cancelled
            const fin = s.shown ? this._fs.stat(this._path(s.name)) : null;
            if (fin && fin.size > 0) {
                Object.assign(s, {done: now + DONE_MS, size: fin.size, rate: 0, shown: true});
            } else {
                this._seen.delete(part);
            }
        }

        return [...this._seen.values()].filter(s => s.shown).map(s => ({
            id: s.id, name: s.name, size: s.size, rate: s.rate, done: Boolean(s.done),
            path: this._path(s.done ? s.name : s.id),
        }));
    }

    // Anything that will change without a new write (a "Downloaded" that has to go)?
    get busy() {
        return this._seen.size > 0;
    }

    _path(name) {
        return GLib.build_filenamev([this.dir, name]);
    }
}

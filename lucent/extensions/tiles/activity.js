// SPDX-License-Identifier: GPL-3.0-or-later
// "What am I doing right now": gathers live activities from a few cheap sources.
// Each activity is {id, kind, priority, icon, text}; the block shows the most important one.
//
//   download  browser downloads (Zen/Firefox ".part", Chrome ".crdownload") growing in ~/Downloads
//   media     the current player (MPRIS), playing or paused, lowest priority
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {MprisWatcher} from './mpris.js';

const FLASH_MS = 5000;   // how long "downloaded" stays
const PART_SUFFIXES = ['.part', '.crdownload', '.download'];

function shorten(s, max = 30) {
    return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function fmtBytes(n) {
    if (n < 1e6)
        return `${Math.max(0, Math.round(n / 1e3))} KB`;
    if (n < 1e9)
        return `${Math.round(n / 1e6)} MB`;
    return `${(n / 1e9).toFixed(1)} GB`;
}

// ---- downloads ---------------------------------------------------------------------------
class Downloads {
    constructor(dir = null) {
        this._dir = dir ?? GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
            GLib.build_filenamev([GLib.get_home_dir(), 'Downloads']);
        this._seen = new Map(); // part name -> {final, size, prevSize, prevAt, lastGrow}
        this.flashes = [];
    }

    scan(now) {
        const parts = new Map();
        let d;
        try {
            d = GLib.Dir.open(this._dir, 0);
        } catch {
            return [];
        }
        for (let e = d.read_name(); e !== null; e = d.read_name()) {
            const suffix = PART_SUFFIXES.find(s => e.endsWith(s));
            if (suffix)
                parts.set(e, e.slice(0, -suffix.length));
        }
        d.close();

        const out = [];
        for (const [part, final] of parts) {
            const size = fileSize(GLib.build_filenamev([this._dir, part]));
            if (size === null)
                continue;
            let s = this._seen.get(part);
            if (!s) {
                s = {final, size, prevSize: size, prevAt: now, lastGrow: now, rate: 0};
                this._seen.set(part, s);
            }
            const dt = (now - s.prevAt) / 1000;
            if (dt >= 1.5) {
                const rate = Math.max(0, (size - s.prevSize) / dt);
                s.rate = s.rate ? 0.6 * s.rate + 0.4 * rate : rate;
                if (size > s.prevSize)
                    s.lastGrow = now;
                s.prevSize = size;
                s.prevAt = now;
            }
            s.size = size;
            if (now - s.lastGrow > 15000)
                continue; // stalled / paused: don't claim we're downloading
            out.push({
                id: `dl:${part}`, kind: 'download', priority: 80, icon: 'folder-download-symbolic',
                text: `${shorten(final, 26)} · ${fmtBytes(size)}${s.rate > 0 ? ` · ${fmtBytes(s.rate)}/s` : ''}`,
            });
        }
        // finished (or cancelled) downloads
        for (const [part, s] of this._seen) {
            if (parts.has(part))
                continue;
            this._seen.delete(part);
            const finalSize = fileSize(GLib.build_filenamev([this._dir, s.final]));
            if (finalSize)
                this.flashes.push({until: now + FLASH_MS, item: {
                    id: `dl-done:${part}`, kind: 'download', priority: 85, icon: 'folder-download-symbolic',
                    text: `${shorten(s.final, 30)} downloaded`,
                }});
        }
        return out;
    }
}

function fileSize(path) {
    try {
        return Gio.File.new_for_path(path).query_info('standard::size', 0, null).get_size();
    } catch {
        return null;
    }
}

// ---- everything together -----------------------------------------------------------------
export class ActivityWatcher {
    // onChange(list sorted by priority)
    constructor({onChange, intervalSec = 2, downloadDir = null}) {
        this._onChange = onChange;
        this._flashes = [];
        this._downloads = new Downloads(downloadDir);
        this._scanned = [];
        // player changes show up at once (no waiting for the next scan)
        this.mpris = new MprisWatcher(() => this._emit(false));
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, intervalSec, () => {
            // most players never announce their position: re-read it, so the player is always
            // in sync (one tiny D-Bus call every 2 s, only while something plays)
            const cur = this.mpris?.current;
            if (cur?.status === 'Playing')
                this.mpris.syncPosition(cur);
            this._emit(true);
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Everything except media (for the popover's Activity section).
    get others() {
        return this._last?.filter(a => a.kind !== 'media') ?? [];
    }

    _emit(scan = true) {
        const now = Date.now();
        if (scan) {
            this._scanned = this._downloads.scan(now);
            this._flashes.push(...this._downloads.flashes.splice(0));
        }
        const list = [...this._scanned];
        const m = this.mpris?.current;
        if (m) {
            const paused = m.status !== 'Playing';
            list.push({id: `media:${m.name}`, kind: 'media', priority: 10, paused,
                icon: paused ? 'media-playback-pause-symbolic' : 'audio-x-generic-symbolic',
                // same text playing or paused; the icon and dimming tell the state
                text: shorten([m.title, m.artists.join(', ')].filter(Boolean).join(' · '), 140)});
        }
        this._flashes = this._flashes.filter(f => f.until > now);
        list.push(...this._flashes.map(f => f.item));
        list.sort((a, b) => b.priority - a.priority);
        this._last = list;
        this._onChange?.(list);
    }

    destroy() {
        GLib.source_remove(this._timer);
        this.mpris.destroy();
        this.mpris = null;
        this._onChange = null;
    }
}

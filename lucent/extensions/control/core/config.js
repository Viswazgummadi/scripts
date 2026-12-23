// SPDX-License-Identifier: GPL-3.0-or-later
// ~/.config/lucent-control/config.json: user settings over DEFAULTS, live-reloaded on save. The
// tile layout (edit mode) is saved here too, so a backup of this one file carries it to a new
// machine.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const DEFAULTS = {
    _help: [
        'Lucent Control settings. Saved changes apply immediately; the preferences window edits this file.',
        'tiles: the Quick Settings tiles shown, in order (edit them with the pencil in Quick Settings). known: every tile seen so far; a tile not in it is new and gets shown.',
        'look: how single tiles and header buttons differ, by id: {"wifi": {"size": "small" | "medium" | "wide", "shape": "circle" | "soft" | "square", "icon": an icon name or a picture file}}.',
        'shape, iconSize: the disc behind every icon, and the icon on it (12 to 28 px). buttonsLeft, buttons: the round buttons at the left and the right end of the top row, in order (edit, screenshot, settings, lock, power).',
        'hold: how long (ms) to hold a tile before its Settings page opens. gestures: false turns hold, right-click and Ctrl+click off.',
        'banners: pop-up notifications get the same glass. hideMedia: the clock menu leaves out the media player (Lucent Shelf has one). hideCalendar: it leaves out the calendar too (Lucent Shelf can show one) and is only the notifications.',
        'swipe: drag a pop-up notification sideways to put it away; it stays in the clock menu. dots: an app with notifications gets a dot on its dock icon instead of a number.',
        'theme: "auto" follows the system dark/light style; or "dark" / "light".',
        'glass.style: "liquid" (clear, with a bright rim) or "frosted". tint 0..1, blur in px, saturation >= 1, ceiling 0..1: the brightest dark glass may get over a bright window (lower: darker, text easier to read; 1: no limit). Left out: Lucent Shelf\'s glass, so the menus and the sidebar look the same.',
    ],
    shape: 'circle',
    iconSize: 18,
    look: {},
    buttonsLeft: ['edit'],
    buttons: ['screenshot', 'settings', 'lock', 'power'],
    hold: 500,
    gestures: true,
    banners: true,
    swipe: true,
    dots: true,
    hideMedia: true,
    hideCalendar: false,
    theme: 'auto',
    animations: true,
};

const GLASS = {style: 'liquid', tint: 0.36, blur: 18, saturation: 1.8, frostedTint: 0.5, frostedBlur: 48};

export const DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'lucent-control']);
const FILE = GLib.build_filenamev([DIR, 'config.json']);
const SHELF = GLib.build_filenamev([GLib.get_user_config_dir(), 'lucent-shelf', 'config.json']);

function readJson(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return JSON.parse(new TextDecoder().decode(bytes));
}

function tryRead(path) {
    try {
        return GLib.file_test(path, GLib.FileTest.EXISTS) ? readJson(path) : null;
    } catch (e) {
        console.warn(`[lucent-control] ${path} ignored: ${e.message}`);
        return undefined;
    }
}

export class Config {
    constructor(onChange) {
        this._onChange = onChange;
        this.v = {...DEFAULTS, glass: GLASS};
        this.saved = {}; // the file as read (tiles, known)
        this._timer = 0;
        this._writing = null; // the text we last wrote: its change event is ours, not the user's
        this._load();
        try {
            this._monitor = Gio.File.new_for_path(DIR).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', (m, f, other) => {
                // `other` is the new name when a program saves by writing a new file and renaming it
                if (f.get_basename() !== 'config.json' && other?.get_basename() !== 'config.json')
                    return;
                if (this._timer)
                    GLib.source_remove(this._timer);
                this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                    this._timer = 0;
                    if (this._load())
                        this._onChange?.(this.v);
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            console.warn(`[lucent-control] config monitor: ${e.message}`);
        }
    }

    // Returns whether anything changed.
    _load() {
        const file = tryRead(FILE);
        if (file === undefined)
            return false; // unreadable: keep what we have
        let text = null;
        try {
            text = file ? JSON.stringify(file) : null;
        } catch {}
        if (text !== null && text === this._writing)
            return false;
        const shelf = tryRead(SHELF);
        const over = file ?? {};
        // Lucent Shelf's glass, so the menus and the sidebar are one material
        const glass = {...GLASS, ...(shelf?.glass ?? {}), ...(over.glass ?? {})};
        const before = JSON.stringify([this.v, this.saved]);
        this.v = {...DEFAULTS, ...over, glass};
        delete this.v._help;
        this.saved = {tiles: over.tiles, known: over.known};
        return JSON.stringify([this.v, this.saved]) !== before;
    }

    // Save the tile choice (and keep everything else in the file as it is).
    saveTiles({tiles, known}) {
        const file = tryRead(FILE) ?? {};
        const out = {_help: DEFAULTS._help, ...file, tiles, known};
        out._help = DEFAULTS._help;
        this.saved = {tiles, known};
        this.v = {...this.v, tiles, known};
        try {
            GLib.mkdir_with_parents(DIR, 0o755);
            this._writing = JSON.stringify(out);
            Gio.File.new_for_path(FILE).replace_contents(new TextEncoder().encode(`${JSON.stringify(out, null, 2)}\n`),
                null, false, Gio.FileCreateFlags.NONE, null);
        } catch (e) {
            console.warn(`[lucent-control] config write: ${e.message}`);
        }
    }

    destroy() {
        this._monitor?.cancel();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._onChange = null;
    }
}

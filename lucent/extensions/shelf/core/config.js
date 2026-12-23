// SPDX-License-Identifier: GPL-3.0-or-later
// ~/.config/lucent-shelf/config.json: user settings over DEFAULTS, live-reloaded on save.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// The pages, in the order the panel shows them, and the screen sides the sidebar can come from
// (a column of blocks: "top" and "bottom", from older settings, mean the right side).
export const PAGES = ['overdue', 'today', 'upcoming', 'someday', 'scratch'];
export const EDGES = ['left', 'right'];

export const DEFAULTS = {
    _help: [
        'Lucent Shelf settings. Saved changes apply immediately; the preferences window edits this file.',
        'folder: where Notes.md (every page) and Done.md (completed tasks) are kept. "~" is your home folder.',
        'shortcut: brings the notes out with the caret in the line at the top, ready to plan something. A GTK accelerator.',
        'edge: the side of the screen the sidebar slides in from when the pointer pushes against it: "left" or "right".',
        'calendar: show the Calendar block: a month and what is on each day, from the calendars in Settings > Online Accounts.',
        'calendarApp: what a click on the day opens: "google" (Google Calendar), "notion" (Notion Calendar) or "system" (the default calendar app). Events typed in the block go to your online account; with "system", to this computer when there is none.',
        'notes: show the Notes block (tasks, lists, the line at the top). false leaves the other blocks only.',
        'player, downloads: show those blocks. order: the blocks from top to bottom ("calendar", "notes", "player", "downloads").',
        'width: of the sidebar, 300 to 560 px. align: where the blocks sit: "top", "center" or "bottom".',
        'notesHeight: the most of the screen the notes take, in percent (20 to 100; 100: as long as they need), then they scroll.',
        'playerSize: "small" (title and buttons), "medium" (and the seek line) or "large" (and where the sound goes). downloadRows: how many show at once, 1 to 8.',
        'tidy: when a new day starts, completed tasks move to Done.md under the day they were done.',
        'digest: once a day (at the first login, or at midnight) a notification lists what is overdue, due today and coming up.',
        'reminders: a task with a time ("@fri 10:00") notifies at that time, and at its heads-up ("^1h") before.',
        'theme: "auto" follows the system dark/light style; or "dark" / "light".',
        'glass.style: "liquid" (clear, with a bright rim) or "frosted". tint 0..1, blur in px, saturation >= 1.',
    ],
    folder: '~/Documents/Notes',
    shortcut: '<Super>j',
    edge: 'right',
    calendar: true,
    calendarApp: 'google',
    notes: true,
    player: true,
    downloads: true,
    order: ['calendar', 'notes', 'player', 'downloads'],
    width: 380,
    align: 'center',
    notesHeight: 100,
    playerSize: 'large',
    downloadRows: 3,
    tidy: true,
    digest: true,
    reminders: true,
    theme: 'auto',
    animations: true,
    glass: {style: 'liquid', tint: 0.36, blur: 18, saturation: 1.8, frostedTint: 0.5, frostedBlur: 48},
};

export const DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'lucent-shelf']);
const FILE = GLib.build_filenamev([DIR, 'config.json']);

// Lucent Shelf was called Lucent Notes: take over its settings, state and cache folders, once.
export function migrateFromNotes() {
    for (const base of [GLib.get_user_config_dir(), GLib.get_user_state_dir(), GLib.get_user_cache_dir()]) {
        const from = Gio.File.new_for_path(GLib.build_filenamev([base, 'lucent-notes']));
        const to = Gio.File.new_for_path(GLib.build_filenamev([base, 'lucent-shelf']));
        if (!from.query_exists(null) || to.query_exists(null))
            continue;
        try {
            from.move(to, Gio.FileCopyFlags.NONE, null, null);
        } catch (e) {
            console.warn(`[lucent-shelf] cannot move ${from.get_path()}: ${e.message}`);
        }
    }
}

export function expandHome(p) {
    return typeof p === 'string' ? p.replace(/^~(?=\/|$)/, GLib.get_home_dir()) : p;
}

function merge(base, over) {
    const out = {...base};
    for (const [k, v] of Object.entries(over ?? {})) {
        if (k === '_help')
            continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]))
            out[k] = {...base[k], ...v};
        else
            out[k] = v;
    }
    return out;
}

function readJson(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return JSON.parse(new TextDecoder().decode(bytes));
}

export class Config {
    constructor(onChange) {
        this._onChange = onChange;
        this.v = DEFAULTS;
        this._timer = 0;
        this._load(true);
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
                    this._load(false);
                    this._onChange?.(this.v);
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            console.warn(`[lucent-shelf] config monitor: ${e.message}`);
        }
    }

    _load(first) {
        if (!GLib.file_test(FILE, GLib.FileTest.EXISTS)) {
            if (first) {
                try {
                    GLib.mkdir_with_parents(DIR, 0o755);
                    Gio.File.new_for_path(FILE).replace_contents(new TextEncoder().encode(`${JSON.stringify(DEFAULTS, null, 2)}\n`),
                        null, false, Gio.FileCreateFlags.NONE, null);
                } catch (e) {
                    console.warn(`[lucent-shelf] config write: ${e.message}`);
                }
            }
            this.v = DEFAULTS;
            return;
        }
        try {
            this.v = merge(DEFAULTS, readJson(FILE));
        } catch (e) {
            console.warn(`[lucent-shelf] config.json ignored (${e.message}); using the previous settings`);
        }
    }

    get folder() {
        return expandHome(this.v.folder || DEFAULTS.folder);
    }

    destroy() {
        this._monitor?.cancel();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._onChange = null;
    }
}

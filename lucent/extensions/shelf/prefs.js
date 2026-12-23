// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences for Lucent Shelf.
//
// The extension keeps its settings in ~/.config/lucent-shelf/config.json and reloads that file
// whenever it is saved. This window edits it.
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {DEFAULTS, DIR, expandHome} from './core/config.js';
import {dayKey} from './core/dates.js';
import {DONE_FILE, FILE_NAME, addToDoneLog, archiveDoneInDoc} from './core/doc.js';

const FILE = GLib.build_filenamev([DIR, 'config.json']);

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

    get(path) {
        const walk = root => path.split('.').reduce((node, key) => node?.[key], root);
        return walk(this.data) ?? walk(DEFAULTS);
    }

    set(path, value) {
        if (!this._read()) {
            console.warn(`${FILE} is not valid JSON: left as it is`);
            return;
        }
        const keys = path.split('.');
        let node = this.data;
        for (const key of keys.slice(0, -1)) {
            if (typeof node[key] !== 'object' || node[key] === null)
                node[key] = {};
            node = node[key];
        }
        if (JSON.stringify(node[keys.at(-1)]) === JSON.stringify(value))
            return;
        node[keys.at(-1)] = value;
        GLib.mkdir_with_parents(DIR, 0o755);
        GLib.file_set_contents(FILE, `${JSON.stringify(this.data, null, 2)}\n`);
    }
}

function notesText(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return null;
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
}

// Completed tasks from Notes.md to Done.md, under today. Done.md is written first, so nothing is
// lost if the second write fails. The panel watches Notes.md and shows the change by itself.
function archiveCompleted(folder) {
    const path = GLib.build_filenamev([folder, FILE_NAME]);
    const text = notesText(path);
    const result = text === null ? null : archiveDoneInDoc(text);
    if (!result?.count)
        return _('No completed tasks');
    const donePath = GLib.build_filenamev([folder, DONE_FILE]);
    GLib.file_set_contents(donePath, addToDoneLog(notesText(donePath), dayKey(new Date()), result.done));
    GLib.file_set_contents(path, result.text);
    return `${_('Moved to Done.md')}: ${result.count}`;
}

export default class LucentShelfPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const store = new Store();
        window.set_default_size(620, 680);

        const switchRow = (path, title, subtitle = null) => {
            const row = new Adw.SwitchRow({title, subtitle, active: Boolean(store.get(path))});
            row.connect('notify::active', () => store.set(path, row.active));
            return row;
        };
        const spinRow = (path, title, subtitle, {lower, upper, step, digits = 0, scale = 1}) => {
            const row = new Adw.SpinRow({
                title, subtitle, digits,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 10}),
            });
            row.value = store.get(path) * scale;
            row.connect('notify::value', () =>
                store.set(path, Number((row.value / scale).toFixed(digits + Math.round(Math.log10(scale))))));
            return row;
        };
        const comboRow = (path, title, choices, subtitle = null) => {
            // a value no longer offered (an old setting) shows as the default, which the extension uses
            const index = value => choices.findIndex(([id]) => id === value);
            const found = index(store.get(path));
            const row = new Adw.ComboRow({
                title, subtitle,
                model: Gtk.StringList.new(choices.map(([, label]) => label)),
                selected: Math.max(0, found >= 0 ? found : index(path.split('.').reduce((o, k) => o?.[k], DEFAULTS))),
            });
            row.connect('notify::selected', () => store.set(path, choices[row.selected][0]));
            return row;
        };
        const entryRow = (path, title, validate = () => true) => {
            const row = new Adw.EntryRow({title, use_markup: false, text: String(store.get(path) ?? ''), show_apply_button: true});
            row.connect('apply', () => {
                if (validate(row.text)) {
                    row.remove_css_class('error');
                    store.set(path, row.text);
                } else {
                    row.add_css_class('error');
                }
            });
            return row;
        };
        const group = (page, title, description, rows) => {
            const g = new Adw.PreferencesGroup({title, description});
            for (const row of rows)
                g.add(row);
            page.add(g);
        };

        const general = new Adw.PreferencesPage({title: _('General'), icon_name: 'preferences-system-symbolic'});

        const clear = new Adw.ActionRow({title: _('Move completed tasks to Done.md'), subtitle: _('Now, instead of at the end of the day')});
        const button = new Gtk.Button({label: _('Move'), valign: Gtk.Align.CENTER});
        button.connect('clicked', () => {
            let message;
            try {
                // looked up on each click: the folder can change while the window is open
                message = archiveCompleted(expandHome(store.get('folder')));
            } catch (e) {
                message = e.message;
            }
            window.add_toast(new Adw.Toast({title: message}));
        });
        clear.add_suffix(button);
        group(general, _('Notes file'), _('Your pages are one Markdown file, Notes.md; completed tasks go to Done.md beside it.'), [
            entryRow('folder', _('Folder (~ is your home folder)'), text => text.trim().length > 0),
            switchRow('tidy', _('Each new day, move completed tasks to Done.md'),
                _('Under the day they were done, so the pages keep only what is still open')),
            clear,
        ]);
        group(general, _('Coming to you'), _('So the notes work without opening them.'), [
            switchRow('digest', _('Summary of the day'),
                _('Once a day, at the first login or at midnight: overdue, due today, and heads-ups')),
            switchRow('reminders', _('Reminders at the time'),
                _('A task with a time notifies then, and at its heads-up: "@fri 10:00 ^30m"')),
        ]);
        group(general, _('Where'), null, [
            switchRow('calendar', _('Calendar'),
                _('A month, and what is on each day. Events come from Settings, Online Accounts.')),
            comboRow('calendarApp', _('Calendar opens'), [['google', _('Google Calendar')], ['notion', _('Notion Calendar')],
                ['system', _('System calendar app')]], _('With a click on the day under the month')),
            switchRow('notes', _('Notes'),
                _('The Notes block: tasks and lists. Off leaves the other blocks.')),
            comboRow('edge', _('Slides in from'), [['left', _('Left edge')], ['right', _('Right edge')]],
                _('Push the pointer against that side of the screen, as for a hidden dock. Pick an edge your dock does not use.')),
        ]);
        group(general, _('Shortcut'), _('Brings the notes out with the caret in the line at the top. Escape sends them back.'), [
            entryRow('shortcut', _('Shortcut, for example <Super>j'), text => Gtk.accelerator_parse(text)[0]),
        ]);
        group(general, _('Look'), null, [
            comboRow('theme', _('Style'), [['auto', _('Follow the system')], ['dark', _('Dark')], ['light', _('Light')]]),
            comboRow('glass.style', _('Glass'), [['liquid', _('Liquid')], ['frosted', _('Frosted')]],
                _('Liquid is clear with a bright rim; frosted is softer and more opaque')),
            spinRow('glass.tint', _('Tint'), _('Percent; higher is more opaque'), {lower: 10, upper: 90, step: 2, scale: 100}),
            spinRow('glass.blur', _('Blur'), _('Radius in pixels'), {lower: 0, upper: 80, step: 2}),
            switchRow('animations', _('Animations')),
        ]);
        window.add(general);

        const words = new Adw.PreferencesPage({title: _('Planning'), icon_name: 'x-office-calendar-symbolic'});
        const example = (line, says) => new Adw.ActionRow({title: line, subtitle: says, title_selectable: true});
        group(words, _('One line plans a task'),
            _('Type it in the line at the top of the notes, in the launcher after "@", or in a terminal after "note". ' +
                'The plan can come first or last; the file keeps the date itself, so "@fri" does not slide.'), [
            example('@ buy milk', _('Today, no day attached')),
            example('@fri send slides', _('The coming Friday; also @tmr, @mon, @next fri, @eow (Friday), @eom')),
            example('@dec 9 plan the demo', _('A date; also @9 dec, @9/12, @2026-12-09, @15th, @+3, @+2w')),
            example('@tmr 6pm call the bank', _('With a time: a reminder then (10:00, 6:30pm, 18h, noon)')),
            example('review notes @thu ^2d', _('A heads-up 2 days before (d, w; h, m for a task with a time)')),
            example('standup @mon 9:30 every weekday', _('Repeats: ticking it off plans the next (day, week, month, mon, 15th, 2 weeks)')),
            example('renew passport @someday', _('No day: it waits in Someday')),
            example('fix the build !', _('Important: set in bold')),
        ]);
        window.add(words);
    }
}

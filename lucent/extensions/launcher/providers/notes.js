// SPDX-License-Identifier: GPL-3.0-or-later
// Tasks: "@" plans with Lucent Shelf, which keeps them (see its core/service.js).
//
//   @dec 9 plan the demo     ↩ files it (on Upcoming, the 9th)
//   @                        what is on: overdue, today, upcoming, someday
//   @demo                    the tasks with "demo" in them, and the line to add as one
//
// On a task: ↩ ticks it off, ⌃↩ puts it off to tomorrow, ⇧⌦ removes it. The notes do the work;
// this asks them over the session bus, so without Lucent Shelf it only says so.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS_NAME = 'org.gnome.Shell';
const BUS_PATH = '/io/github/viswazgummadi/LucentShelf';
const BUS_IFACE = 'io.github.viswazgummadi.LucentShelf';
const TIMEOUT_MS = 800;

// One method call; the reply's only value (or null when the notes are not there).
function call(method, args, cancellable = null) {
    const types = {Add: '(s)', Preview: '(s)', List: '(s)', Done: '(s)', Snooze: '(ss)', Remove: '(s)', Show: '()'};
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(BUS_NAME, BUS_PATH, BUS_IFACE, method, new GLib.Variant(types[method], args), null,
            Gio.DBusCallFlags.NONE, TIMEOUT_MS, cancellable, (conn, res) => {
                try {
                    const reply = conn.call_finish(res).deepUnpack();
                    resolve(reply.length ? reply[0] : true);
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        reject(e);
                    else
                        resolve(null); // no notes (not installed, turned off, or the screen is locked)
                }
            });
    });
}

const json = text => {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
};

const ICONS = {overdue: 'alarm-symbolic', today: 'object-select-symbolic', upcoming: 'x-office-calendar-symbolic',
    someday: 'document-open-recent-symbolic'};

export class NotesProvider {
    constructor(ctx) {
        this.id = 'notes';
        this.sync = false;
        this._ctx = ctx;
    }

    async search(q, cancellable) {
        if (q.prefix !== '@')
            return [];
        const words = q.raw.trim().replace(/^@\s*/, '');
        // "@dec 9 plan" names a day: the line goes as typed. "@demo" does not: the "@" was only the
        // launcher's, and the task is "demo" for today
        let line = q.raw.trim();
        let plan = words ? json(await call('Preview', [line], cancellable)) : null;
        if (words && !plan?.dated) {
            line = `@ ${words}`;
            plan = json(await call('Preview', [line], cancellable));
        }
        const listed = await call('List', [plan?.dated ? '' : words], cancellable);
        if (listed === null) {
            return [{
                id: 'notes:off', section: 'tasks', noLearn: true, score: 5000,
                title: 'Lucent Shelf is not running', subtitle: 'Turn it on to plan tasks from here',
                kind: 'Tasks', icon: {name: 'dialog-information-symbolic'},
            }];
        }
        // a line naming a day is meant to be added; plain words may be looking for a task first
        const tasks = plan?.dated ? [] : json(listed) ?? [];
        const out = [];
        if (plan?.ok) {
            out.push({
                id: 'notes:add', section: 'tasks', noLearn: true, score: plan.dated || !tasks.length ? 5000 : 200,
                title: `Add “${plan.title}”`, subtitle: plan.when, kind: 'New Task', icon: {name: 'list-add-symbolic'},
                activate: () => call('Add', [line]),
                secondary: () => call('Add', [line]).then(() => call('Show', [])),
                copy: () => ({text: plan.title}),
                hints: [['↩', 'Add'], ['⌃↩', 'Add and Open Notes']],
            });
        }
        tasks.forEach((t, i) => {
            out.push({
                id: `notes:${t.id}`, section: 'tasks', noLearn: true, noTopHit: !words, score: 1000 - i,
                title: t.important ? `${t.title} !` : t.title, subtitle: t.when, kind: 'Task',
                icon: {name: ICONS[t.scope] ?? 'object-select-symbolic'},
                activate: () => call('Done', [t.id]),
                secondary: () => call('Snooze', [t.id, 'tomorrow']),
                // the list is read again at once, after the notes have done it (calls keep their order)
                remove: () => call('Remove', [t.id]),
                copy: () => ({text: t.title}),
                hints: [['↩', 'Done'], ['⌃↩', 'Tomorrow'], ['⇧⌦', 'Delete']],
            });
        });
        return out;
    }

    destroy() {}
}

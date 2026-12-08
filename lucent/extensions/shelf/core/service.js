// SPDX-License-Identifier: GPL-3.0-or-later
// The notes on the session bus, so other things can plan without the panel: the launcher's "@" mode
// and the "note" command (tools/note in the source tree). The shell owns the name; the object is
//
//   org.gnome.Shell  /io/github/viswazgummadi/LucentShelf  io.github.viswazgummadi.LucentShelf
//
//   Add(line) -> json        file a typed line ("@dec 9 plan the demo", "/learn SSA form !")
//   Preview(line) -> json    what Add would do, without doing it
//   List(filter) -> json     the open tasks whose words contain `filter` ('' for all), as due
//   Done(id) -> ok           Snooze(id, how) -> ok     Remove(id) -> ok
//   Show()                   bring the panel out
//
// Results are JSON text: {ok, id, scope, title, when} for Add; a list of
// {id, scope, title, when, date, time, every, important} for List. Ids last until the file is next
// read from disk, so a caller lists again before acting. Only this user's session can call it.
import Gio from 'gi://Gio';
import {itemFromLine, listScope, listTitle} from './lists.js';
import {TASK_SCOPES, describe, taskFromLine} from './tasks.js';

export const BUS_NAME = 'org.gnome.Shell';
export const BUS_PATH = '/io/github/viswazgummadi/LucentShelf';
export const BUS_IFACE = 'io.github.viswazgummadi.LucentShelf';

const XML = `<node>
  <interface name="${BUS_IFACE}">
    <method name="Add"><arg type="s" direction="in" name="line"/><arg type="s" direction="out" name="result"/></method>
    <method name="Preview"><arg type="s" direction="in" name="line"/><arg type="s" direction="out" name="result"/></method>
    <method name="List"><arg type="s" direction="in" name="filter"/><arg type="s" direction="out" name="tasks"/></method>
    <method name="Done"><arg type="s" direction="in" name="id"/><arg type="b" direction="out" name="ok"/></method>
    <method name="Snooze"><arg type="s" direction="in" name="id"/><arg type="s" direction="in" name="how"/><arg type="b" direction="out" name="ok"/></method>
    <method name="Remove"><arg type="s" direction="in" name="id"/><arg type="b" direction="out" name="ok"/></method>
    <method name="Show"/>
  </interface>
</node>`;

const PAGE_NAMES = {overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', someday: 'Someday'};

// How a listed task's day reads: "Overdue · Mon 30 Nov (2 days ago)", "Today · 10:00", "Someday".
function whenOf(item, now) {
    if (item.scope === 'someday' || !item.plan.date)
        return PAGE_NAMES[item.scope];
    const words = describe(item.plan, now);
    return words.startsWith(PAGE_NAMES[item.scope]) ? words : `${PAGE_NAMES[item.scope]} · ${words}`;
}

export class Service {
    /**
     * @param {object} params - {store, onShow, onAdded: (result) shows that a line was filed}
     */
    constructor({store, onShow, onAdded}) {
        this._store = store;
        this._onShow = onShow;
        this._onAdded = onAdded;
        this._impl = Gio.DBusExportedObject.wrapJSObject(XML, this);
        this._impl.export(Gio.DBus.session, BUS_PATH);
    }

    Add(line) {
        const result = this._store.add(line);
        if (result.ok)
            this._onAdded?.(result);
        return JSON.stringify(result);
    }

    Preview(line) {
        // "/learn …": to a list (dated, so the launcher does not look for tasks with these words)
        const item = itemFromLine(line);
        if (item) {
            if (!item.title)
                return JSON.stringify({ok: false});
            const page = this._store.page(listScope(item.name));
            const where = page ? page.title : `New list ${listTitle(item.name)}`;
            return JSON.stringify({ok: true, scope: listScope(item.name), title: item.title, dated: true,
                when: item.important ? `${where} · important` : where});
        }
        const now = new Date();
        const t = taskFromLine(line, now);
        if (!t)
            return JSON.stringify({ok: false});
        const when = describe(t.plan, now);
        const page = PAGE_NAMES[t.scope];
        return JSON.stringify({ok: true, scope: t.scope, title: t.plan.title, dated: Boolean(t.plan.date || t.plan.someday),
            when: when.startsWith(page) ? when : `${page} · ${when}`});
    }

    List(filter) {
        const now = new Date();
        const words = (filter ?? '').trim().toLowerCase();
        const items = this._store.agenda(now).filter(i => TASK_SCOPES.includes(i.scope) &&
            (!words || i.title.toLowerCase().includes(words)));
        return JSON.stringify(items.map(i => ({id: i.id, scope: i.scope, title: i.title, when: whenOf(i, now),
            date: i.date, time: i.time, every: i.every, important: i.important})));
    }

    Done(id) {
        return this._store.done(id);
    }

    Snooze(id, how) {
        return this._store.snooze(id, how);
    }

    Remove(id) {
        return this._store.remove(id);
    }

    Show() {
        this._onShow?.();
    }

    destroy() {
        this._impl.unexport();
        this._impl = null;
        this._store = null;
        this._onShow = this._onAdded = null;
    }
}

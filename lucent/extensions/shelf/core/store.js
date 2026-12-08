// SPDX-License-Identifier: GPL-3.0-or-later
// The notes on disk: one Markdown file, Notes.md in the notes folder, holding Overdue, Today,
// Upcoming, Someday and Scratch (see doc.js), and Done.md, where completed tasks go.
//
// It is read once; changes are written a moment after they are made (at once when the extension
// stops). A change made by another program is read again, except for a page being edited here;
// ours wins on save.
//
// settle() keeps the task pages true to their dates (see tasks.js): it runs after loading, after
// editing, after a change on disk, after every operation below, and when a new day starts. A new
// day also sends the completed tasks to Done.md (when tidy is on). While a page is being edited it
// waits for the editing to end.
//
// The operations other parts use (the launcher, the "note" command, reminders) work on tasks by
// id: add a line, tick off, put off, remove, and list what is on.
//
// Lists (see lists.js) are pages too, after Someday: a line with "/name" in it is added to that
// list, made if it is new. They have no days, so settle() and Done.md leave them alone.
//
// Earlier versions kept a file per day and week. If there is no Notes.md yet, it starts from the
// latest of those and scratch.md; the old files are left where they are.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {parse, serialize, subtreeEnd, toggleDone} from './blocks.js';
import {dayKey} from './dates.js';
import {DONE_FILE, FILE_NAME, SECTIONS, addToDoneLog, joinDoc, splitDoc} from './doc.js';
import {addToList, isList, itemFromLine, listScope, listTitle, plainItems} from './lists.js';
import {Page} from './page.js';
import {TASK_SCOPES, agenda, arrive, describe, parseTask, reschedule, settle, takeDone, taskFromLine} from './tasks.js';

const SAVE_DELAY_MS = 500;

// The file's text, null when there is no such file; any other failure is thrown, so that a file
// that cannot be read is never written over.
function readText(file) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(null, (f, res) => {
            try {
                const [, bytes] = f.load_contents_finish(res);
                resolve(new TextDecoder().decode(bytes));
            } catch (e) {
                if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    resolve(null);
                else
                    reject(e);
            }
        });
    });
}

function listNames(dir) {
    return new Promise(resolve => {
        dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (d, res) => {
            let en;
            try {
                en = d.enumerate_children_finish(res);
            } catch {
                resolve([]);
                return;
            }
            const names = [];
            const next = () => en.next_files_async(64, GLib.PRIORITY_DEFAULT, null, (e, r) => {
                let infos = [];
                try {
                    infos = e.next_files_finish(r);
                } catch {
                    infos = [];
                }
                if (!infos.length) {
                    en.close_async(GLib.PRIORITY_DEFAULT, null, null);
                    resolve(names);
                    return;
                }
                names.push(...infos.map(i => i.get_name()));
                next();
            });
            next();
        });
    });
}

function writeText(file, text) {
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(text)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                try {
                    f.replace_contents_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export class Store {
    constructor(folder) {
        this._folder = folder;
        this._file = GLib.build_filenamev([folder, FILE_NAME]);
        this._pages = Object.fromEntries(SECTIONS.map(([scope, title]) =>
            [scope, new Page({scope, key: scope, title}, () => this._scheduleSave())]));
        this._lists = []; // the list pages, in the file's order
        this._todayKey = null; // the day Today was last brought up to date
        this._archiveKey = null; // a day whose completed tasks are still to go to Done.md
        this._busy = new Set(); // scopes being edited right now
        this._settleWanted = false;
        this._pending = 0;
        this._written = null; // the text we last wrote or read
        this._loaded = false; // nothing is written before the file has been read
        this._dead = false;
        this._doneQueue = Promise.resolve();
        this._listeners = new Map();
        this._nextListener = 1;
        this.tidy = true;
        this._watch();
        this._load().catch(e => console.error(`[lucent-shelf] load ${this._file}: ${e.message}`));
    }

    get folder() {
        return this._folder;
    }

    get loaded() {
        return this._loaded;
    }

    // ---- listeners: fn(why) with why 'loaded' | 'changed' | 'day' | 'lists' (one came or went) ----
    connect(fn) {
        const id = this._nextListener++;
        this._listeners.set(id, fn);
        return id;
    }

    disconnect(id) {
        this._listeners.delete(id);
    }

    _emit(why) {
        for (const fn of [...this._listeners.values()]) {
            try {
                fn(why);
            } catch (e) {
                console.error(`[lucent-shelf] ${e.message}\n${e.stack}`);
            }
        }
    }

    // ---- pages --------------------------------------------------------------------------------
    // The page for `scope` (loaded in the background; listen for 'reload').
    page(scope) {
        return this._pages[scope];
    }

    // The list pages, in order: [{scope, title, folded}] are on each.
    get lists() {
        return [...this._lists];
    }

    // The list page called `name`, made (empty, at the end) when there is none.
    list(name, {quiet = false} = {}) {
        const scope = listScope(name);
        let page = this._pages[scope];
        if (page)
            return page;
        page = new Page({scope, key: scope, title: listTitle(name), folded: false}, () => this._scheduleSave());
        page.setMarkdown('');
        this._pages[scope] = page;
        this._lists.push(page);
        if (!quiet)
            this._emit('lists');
        return page;
    }

    // Fold or unfold a list (only its title shows).
    setFolded(scope, folded) {
        const page = this._pages[scope];
        if (!page || !isList(scope) || page.folded === folded)
            return;
        page.folded = folded;
        this._scheduleSave();
    }

    // Lists read from the file: new ones made, ones no longer in it dropped (unless being edited).
    _readLists(lists, {external = false} = {}) {
        let changed = false;
        const seen = new Set();
        for (const l of lists) {
            seen.add(l.scope);
            let page = this._pages[l.scope];
            if (!page) {
                page = this.list(l.title, {quiet: true});
                changed = true;
            }
            page.folded = l.folded;
            if (this._busy.has(l.scope))
                continue;
            // items are plain lines (earlier versions wrote to-dos)
            const body = plainItems(l.body);
            if (!external || serialize(parse(body)) !== page.markdown())
                page.setMarkdown(body);
        }
        // a list taken out of the file goes (one being written in stays, and is saved back)
        for (const page of this._lists.filter(p => !seen.has(p.scope) && !this._busy.has(p.scope))) {
            this._lists.splice(this._lists.indexOf(page), 1);
            delete this._pages[page.scope];
            page.destroy();
            changed = true;
        }
        if (changed)
            this._emit('lists');
    }

    _parts() {
        return Object.fromEntries(TASK_SCOPES.map(s => [s, this._pages[s].blocks]));
    }

    async _load() {
        const text = await readText(Gio.File.new_for_path(this._file));
        const parts = text === null ? await this._oldPages() : splitDoc(text);
        if (this._dead)
            return;
        this._written = text;
        this._loaded = true;
        for (const [scope] of SECTIONS)
            this._pages[scope].setMarkdown(parts[scope].body);
        this._readLists(parts.lists ?? []);
        this._todayKey = parts.today.key;
        this.roll(new Date(), {quiet: true});
        this.settle();
        if (text === null)
            this._scheduleSave();
        this._emit('loaded');
    }

    // The pages of the file-per-day layout, as parts of the new file.
    async _oldPages() {
        const latest = async (sub, pattern) => {
            const dir = GLib.build_filenamev([this._folder, sub]);
            const name = (await listNames(Gio.File.new_for_path(dir))).filter(n => pattern.test(n)).sort().at(-1);
            if (!name)
                return {key: null, body: ''};
            const body = await readText(Gio.File.new_for_path(GLib.build_filenamev([dir, name])));
            return {key: name.slice(0, -3), body: body ?? ''};
        };
        const scratch = await readText(Gio.File.new_for_path(GLib.build_filenamev([this._folder, 'scratch.md'])));
        return {
            overdue: {key: null, body: ''},
            today: await latest('daily', /^\d{4}-\d{2}-\d{2}\.md$/),
            upcoming: await latest('weekly', /^\d{4}-W\d{2}\.md$/),
            someday: {key: null, body: ''},
            scratch: {key: null, body: scratch ?? ''},
        };
    }

    // ---- the day -------------------------------------------------------------------------------
    // Bring Today up to `now`: on a new day the tasks move on (settle) and the completed ones leave.
    roll(now = new Date(), {quiet = false} = {}) {
        if (!this._loaded)
            return;
        const key = dayKey(now);
        if (this._todayKey === key)
            return;
        const old = this._todayKey;
        this._todayKey = key;
        if (old && old < key)
            this._archiveKey ??= old;
        this._scheduleSave();
        if (quiet)
            return;
        this.settle();
        this._emit('day');
    }

    // Widgets call this while a page is being edited, so a change on disk does not pull the text
    // out from under the caret, and tasks do not move away while being written.
    setBusy(page, busy) {
        if (busy)
            this._busy.add(page.scope);
        else
            this._busy.delete(page.scope);
    }

    /**
     * Make the task pages true to their dates (see tasks.settle), and send completed tasks to
     * Done.md if a day has ended. Waits while a page is being edited.
     */
    settle() {
        if (!this._loaded || this._dead)
            return;
        if (this._busy.size) {
            this._settleWanted = true;
            return;
        }
        this._settleWanted = false;
        const now = new Date();
        let parts = this._parts();
        const touched = new Set();
        let archived = [];
        const archiveKey = this._archiveKey;
        this._archiveKey = null;
        if (archiveKey && this.tidy) {
            parts = {...parts};
            for (const scope of TASK_SCOPES) {
                const {left, done} = takeDone(parts[scope]);
                if (!done.length)
                    continue;
                parts[scope] = left;
                archived = archived.concat(done);
                touched.add(scope);
            }
        }
        const result = settle(parts, now);
        for (const scope of result.changed)
            touched.add(scope);
        for (const scope of touched)
            this._pages[scope].replace(result.parts[scope]);
        if (archived.length)
            this._appendDone(archiveKey, serialize(archived));
        if (touched.size)
            this._emit('changed');
    }

    // Completed tasks to Done.md, under the day they were done. One write at a time.
    _appendDone(key, markdown) {
        const file = Gio.File.new_for_path(GLib.build_filenamev([this._folder, DONE_FILE]));
        this._doneQueue = this._doneQueue.then(async () => {
            const text = await readText(file);
            await writeText(file, addToDoneLog(text, key, markdown));
        }).catch(e => console.error(`[lucent-shelf] ${DONE_FILE}: ${e.message}`));
    }

    // ---- operations on tasks -------------------------------------------------------------------
    // Where the open or done to-do with this id is: {page, i}, or null.
    _find(id) {
        for (const scope of TASK_SCOPES) {
            const page = this._pages[scope];
            const i = page.find(id);
            if (i >= 0 && page.blocks[i].type === 'todo')
                return {page, i};
        }
        return null;
    }

    /**
     * Add a task from one typed line ("@dec 9 plan the demo"; no day: Today).
     *
     * @param {string} line - what was typed
     * @returns {object} {ok, id, scope, title, when} or {ok: false, error}
     */
    add(line) {
        if (!this._loaded)
            return {ok: false, error: 'The notes are still being read'};
        const item = itemFromLine(line);
        if (item) {
            if (!item.block)
                return {ok: false, error: 'There are no words for the item'};
            const page = this.list(item.name);
            page.change(blocks => addToList(blocks, item.block, item.important));
            this._emit('changed');
            return {ok: true, id: item.block.id, scope: page.scope, title: item.title, when: page.title,
                list: page.title, important: item.important};
        }
        const now = new Date();
        const t = taskFromLine(line, now);
        if (!t)
            return {ok: false, error: 'There are no words for the task'};
        this._pages[t.scope].change(blocks => arrive(blocks, [t.block], t.scope, now));
        this._emit('changed');
        return {ok: true, id: t.block.id, scope: t.scope, title: t.plan.title, when: describe(t.plan, now)};
    }

    // Tick off. A repeating task is planned again (settle).
    done(id) {
        const f = this._find(id);
        if (!f)
            return false;
        if (!f.page.blocks[f.i].done)
            f.page.change(blocks => toggleDone(blocks, f.i));
        this.settle();
        this._emit('changed');
        return true;
    }

    // Put off: how is 'hour', 'today', 'tomorrow', 'next-week', 'someday' or a day ("fri").
    snooze(id, how) {
        const f = this._find(id);
        if (!f)
            return false;
        const text = reschedule(f.page.blocks[f.i].text, how, new Date());
        if (text === null)
            return false;
        f.page.change(blocks => {
            blocks[f.i].text = text;
        });
        this.settle();
        this._emit('changed');
        return true;
    }

    remove(id) {
        const f = this._find(id);
        if (!f)
            return false;
        f.page.change(blocks => {
            blocks.splice(f.i, subtreeEnd(blocks, f.i) - f.i);
        });
        this._emit('changed');
        return true;
    }

    // The open tasks, in the order they are due (see tasks.agenda).
    agenda(now = new Date()) {
        return this._loaded ? agenda(this._parts(), now) : [];
    }

    // The id of the first open task with this title (a reminder knows its task by its words).
    findByTitle(title) {
        const now = new Date();
        return this.agenda(now).find(item => item.title === title)?.id ?? null;
    }

    titleOf(id) {
        const f = this._find(id);
        return f ? parseTask(f.page.blocks[f.i].text, new Date()).title : null;
    }

    // ---- saving -------------------------------------------------------------------------------
    _text() {
        const parts = Object.fromEntries(SECTIONS.map(([scope]) =>
            [scope, {key: scope === 'today' ? this._todayKey : null, body: this._pages[scope].markdown()}]));
        parts.lists = this._lists.map(p => ({title: p.title, folded: p.folded, body: p.markdown()}));
        return joinDoc(parts);
    }

    _scheduleSave() {
        if (this._pending)
            GLib.source_remove(this._pending);
        this._pending = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._pending = 0;
            if (this._loaded) {
                this._write(this._text());
                this._emit('changed');
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _write(text, sync = false) {
        if (this._written === text)
            return;
        // notes that never had anything in them get no file
        const path = this._file;
        const empty = Object.values(this._pages).every(p => !p.markdown());
        if (empty && !GLib.file_test(path, GLib.FileTest.EXISTS))
            return;
        this._written = text;
        const file = Gio.File.new_for_path(path);
        const bytes = new TextEncoder().encode(text);
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        } catch (e) {
            console.warn(`[lucent-shelf] ${e.message}`);
        }
        if (sync) {
            try {
                file.replace_contents(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            } catch (e) {
                console.error(`[lucent-shelf] save ${path}: ${e.message}`);
            }
            return;
        }
        file.replace_contents_bytes_async(new GLib.Bytes(bytes), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (f, res) => {
                try {
                    f.replace_contents_finish(res);
                } catch (e) {
                    console.error(`[lucent-shelf] save ${path}: ${e.message}`);
                }
            });
    }

    // ---- changes made elsewhere -----------------------------------------------------------------
    _watch() {
        try {
            GLib.mkdir_with_parents(this._folder, 0o755);
            this._monitor = Gio.File.new_for_path(this._folder).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', (mon, file, other, event) => {
                if (event !== Gio.FileMonitorEvent.CHANGES_DONE_HINT && event !== Gio.FileMonitorEvent.RENAMED &&
                    event !== Gio.FileMonitorEvent.MOVED_IN)
                    return;
                const target = event === Gio.FileMonitorEvent.RENAMED ? other ?? file : file;
                if (target.get_basename() === FILE_NAME)
                    this._external().catch(e => console.warn(`[lucent-shelf] reload: ${e.message}`));
            });
        } catch (e) {
            console.warn(`[lucent-shelf] cannot watch ${this._folder}: ${e.message}`);
        }
    }

    async _external() {
        if (!this._loaded || this._pending)
            return;
        const text = await readText(Gio.File.new_for_path(this._file));
        if (this._dead || this._pending || text === null || text === this._written)
            return;
        this._written = text;
        const parts = splitDoc(text);
        for (const [scope] of SECTIONS) {
            const page = this._pages[scope];
            if (this._busy.has(scope))
                continue;
            // only the parts that really changed lose their undo history
            if (serialize(parse(parts[scope].body)) !== page.markdown())
                page.setMarkdown(parts[scope].body);
        }
        this._readLists(parts.lists ?? [], {external: true});
        this.settle();
        this._emit('changed');
    }

    // ---- the end ------------------------------------------------------------------------------
    destroy() {
        this._dead = true;
        if (this._pending) {
            GLib.source_remove(this._pending);
            this._pending = 0;
            if (this._loaded)
                this._write(this._text(), true);
        }
        this._monitor?.cancel();
        this._monitor = null;
        for (const page of Object.values(this._pages))
            page.destroy();
    }
}

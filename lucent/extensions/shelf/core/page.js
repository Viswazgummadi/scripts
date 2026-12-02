// SPDX-License-Identifier: GPL-3.0-or-later
// One page (a day, a week, the scratch pad) in memory: its blocks, who is showing it, and an undo
// history. Every change goes through change(); the store saves the page a moment later.
import {normalize, parse, serialize} from './blocks.js';

const UNDO_LIMIT = 200;
// Typing into the same block within this long is one step of undo.
const TYPING_MERGE_MS = 1200;

export class Page {
    /**
     * @param {object} info - {scope: 'today'|'week'|'scratch', key, title}
     * @param {Function} onDirty - called after every change (the store saves the page)
     */
    constructor(info, onDirty) {
        Object.assign(this, info);
        this.blocks = [];
        this.loaded = false;
        this._onDirty = onDirty;
        this._listeners = new Map();
        this._nextListener = 1;
        this._undo = [];
        this._redo = [];
        this._typing = null; // {id, at} of the last text change
    }

    connect(fn) {
        const id = this._nextListener++;
        this._listeners.set(id, fn);
        return id;
    }

    disconnect(id) {
        this._listeners.delete(id);
    }

    get watched() {
        return this._listeners.size > 0;
    }

    _emit(why, detail = {}) {
        for (const fn of [...this._listeners.values()]) {
            try {
                fn(why, detail);
            } catch (e) {
                console.error(`[lucent-shelf] ${e.message}\n${e.stack}`);
            }
        }
    }

    // Replace everything (first load, or the file changed on disk). Not undoable.
    setMarkdown(text) {
        this.blocks = parse(text);
        this.loaded = true;
        this._undo = [];
        this._redo = [];
        this._typing = null;
        this._emit('reload');
    }

    markdown() {
        return serialize(this.blocks);
    }

    find(id) {
        return this.blocks.findIndex(b => b.id === id);
    }

    _snapshot() {
        return this.blocks.map(b => ({...b}));
    }

    _remember() {
        this._undo.push(this._snapshot());
        if (this._undo.length > UNDO_LIMIT)
            this._undo.shift();
        this._redo = [];
    }

    /**
     * Change the page. `fn` receives the block list and edits it in place (or returns a new one).
     *
     * @param {Function} fn - (blocks) => blocks | undefined
     * @param {object} [opts] - {source: the widget making it (it does not redraw for its own
     *     change), focus: {id, at} where the caret should go, typing: id of a block being typed in}
     */
    change(fn, opts = {}) {
        const now = Date.now();
        const merging = opts.typing && this._typing?.id === opts.typing && now - this._typing.at < TYPING_MERGE_MS;
        if (!merging)
            this._remember();
        this._typing = opts.typing ? {id: opts.typing, at: now} : null;
        const out = fn(this.blocks);
        if (Array.isArray(out))
            this.blocks = out;
        normalize(this.blocks);
        this._onDirty?.(this);
        this._emit('change', opts);
    }

    // Replace the blocks for a reason of the store's own (tasks moving to the page their day
    // belongs on). Not undoable, and the history goes: undoing an older step could bring back a
    // task that now lives on another page.
    replace(blocks) {
        this.blocks = normalize(blocks);
        this._undo = [];
        this._redo = [];
        this._typing = null;
        this._onDirty?.(this);
        this._emit('change', {});
    }

    undo(opts = {}) {
        return this._step(this._undo, this._redo, opts);
    }

    redo(opts = {}) {
        return this._step(this._redo, this._undo, opts);
    }

    _step(from, to, opts) {
        if (!from.length)
            return false;
        to.push(this._snapshot());
        this.blocks = from.pop();
        this._typing = null;
        this._onDirty?.(this);
        this._emit('change', {...opts, history: true});
        return true;
    }

    destroy() {
        this._listeners.clear();
        this._onDirty = null;
    }
}

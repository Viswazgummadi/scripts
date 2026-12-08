// SPDX-License-Identifier: GPL-3.0-or-later
// The editable list of blocks in a widget, and everything typing does to it.
//
// Keys, as in Notion:
//   Enter              new block below (a to-do makes a to-do); on an empty list item, back to text
//   Shift+Enter        a line break inside the block
//   Backspace at start turns a block back into text, then joins it to the one above
//   Delete at end      joins the next block into this one
//   Up / Down          to the block above / below at the first / last line
//   Alt+Up / Down      move the block (Ctrl+Shift+Up / Down too)
//   Ctrl+Enter         tick the to-do (turns other blocks into one)
//   Ctrl+D             duplicate the block
//   Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y   undo, redo
//   /                  the block menu; [] - # > --- at the start of a block turn it into that kind
//   Escape             stop editing
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {ancestors, block, filterCommands, hasChildren, hiddenSet, indent, isItem, moveSibling, openInside, openPerSection, outdent, place,
    sectionEnd, shortcut, span, subtreeEnd, toggleDone} from '../core/blocks.js';
import {asItems, isList} from '../core/lists.js';
import {parseTask, reschedule, retarget} from '../core/tasks.js';
import {BlockRow, FullBox} from './row.js';
import {EASE, SMOOTH, ms} from './theme.js';

const STOP = Clutter.EVENT_STOP;
const PROPAGATE = Clutter.EVENT_PROPAGATE;

const PLACEHOLDER = {
    text: 'Text', todo: 'To-do', heading: 'Heading', bullet: 'List', quote: 'Quote', divider: '',
};

const GHOST_X = 28, GHOST_Y = 28; // px the dragged copy hangs off the pointer

const TURN_INTO = [
    {id: 'todo', title: 'To-do', icon: 'checkbox-checked-symbolic'},
    {id: 'text', title: 'Text', icon: 'format-justify-left-symbolic'},
    {id: 'heading', title: 'Heading', icon: 'format-text-bold-symbolic'},
    {id: 'bullet', title: 'Bulleted list', icon: 'view-list-bullet-symbolic'},
    {id: 'quote', title: 'Quote', icon: 'format-indent-more-symbolic'},
];

const MOVE_TITLES = {today: 'Today', upcoming: 'Upcoming', someday: 'Someday', scratch: 'Scratch'};
const PUT_OFF = [
    {id: 'due-tomorrow', title: 'Tomorrow', icon: 'alarm-symbolic'},
    {id: 'due-next-week', title: 'Next week', icon: 'alarm-symbolic'},
];
const DUE = {'due-today': 'today', 'due-tomorrow': 'tomorrow', 'due-next-week': 'next-week'};

export class PageView {
    /**
     * @param {object} params - {widget, layer, config}
     */
    constructor({widget, layer, config}) {
        this._widget = widget;
        this._layer = layer;
        this.config = config;
        this.page = null;
        this._pageId = 0;
        this._rows = new Map();
        this._slash = null; // {row, start}
        this._drag = null;
        this._sessionNew = new Set(); // blocks added while editing, removed again if left empty

        this.actor = new FullBox({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-blocks', x_expand: true});
        this._box = this.actor;
    }

    // ---- the page -------------------------------------------------------------------------------
    bind(page) {
        if (this.page === page)
            return;
        this._closeSlash();
        if (this.page)
            this.page.disconnect(this._pageId);
        this.page = page;
        this._pageId = page.connect((why, opts) => this._onPage(why, opts));
        for (const row of this._rows.values())
            row.destroy();
        this._rows.clear();
        this.render();
    }

    _onPage(why, opts = {}) {
        if (this._drag)
            this._cancelDrag();
        this.render();
        if (opts.focus && opts.source === this)
            this.focus(opts.focus.id, opts.focus.at);
        else if (opts.history && opts.source === this)
            this._refocusAfterHistory();
        this._widget.contentChanged();
    }

    get today() {
        return this._layer.today;
    }

    render() {
        const page = this.page;
        if (!page)
            return;
        const blocks = page.blocks;
        const hidden = hiddenSet(blocks);
        const open = openPerSection(blocks);
        const seen = new Set();
        let index = 0;
        for (const [i, b] of blocks.entries()) {
            seen.add(b.id);
            let row = this._rows.get(b.id);
            if (!row) {
                row = new BlockRow(this);
                this._rows.set(b.id, row);
                this._box.insert_child_at_index(row.actor, index);
                if (this._appearing) {
                    row.actor.opacity = 0;
                    row.actor.ease({opacity: 255, duration: ms(160, this.config.v), mode: EASE});
                }
            } else if (this._box.get_child_at_index(index) !== row.actor) {
                this._box.set_child_at_index(row.actor, index);
            }
            index++;
            const parent = isItem(b) && hasChildren(blocks, i);
            row.sync(b, {today: this.today, scope: page.scope, parent, open: parent ? openInside(blocks, i) : open.get(b.id) ?? 0,
                placeholder: PLACEHOLDER[b.type]});
            const show = !hidden.has(b.id);
            if (show && !row.actor.visible) {
                row.actor.opacity = 0;
                row.actor.show();
                row.actor.ease({opacity: 255, duration: ms(180, this.config.v), mode: EASE});
            } else if (!show) {
                row.actor.hide();
            }
        }
        for (const [id, row] of this._rows) {
            if (!seen.has(id)) {
                if (this._slash?.row === row)
                    this._closeSlash();
                row.destroy();
                this._rows.delete(id);
            }
        }
        this._appearing = true;
    }

    get editing() {
        return this._layer.editing;
    }

    // Editing began or ended.
    syncMode() {
        if (!this.editing)
            this._cancelDrag();
        for (const row of this._rows.values()) {
            row.syncGrip();
            row.syncCursor();
        }
    }

    get rows() {
        return this.page ? this.page.blocks.map(b => this._rows.get(b.id)).filter(Boolean) : [];
    }

    _visibleRows() {
        return this.rows.filter(r => r.actor.visible);
    }

    // ---- focus ----------------------------------------------------------------------------------
    focus(id, at = 'end') {
        const row = this._rows.get(id);
        if (!row)
            return;
        if (!row.actor.visible) {
            // inside something folded: open it first
            const i = this.page.find(id);
            this.page.change(blocks => {
                for (const a of ancestors(blocks, i))
                    blocks[a].folded = false;
                for (let j = i; j >= 0; j--) {
                    if (blocks[j].type === 'heading') {
                        blocks[j].folded = false;
                        break;
                    }
                }
            }, {source: this});
        }
        row.focus(at);
        this._scrollTo(row);
    }

    rowFor(id) {
        return this._rows.get(id) ?? null;
    }

    focusedRow() {
        return this.rows.find(r => r.focused) ?? null;
    }

    _scrollTo(row) {
        this._widget.reveal(row.actor);
    }

    _refocusAfterHistory() {
        const blocks = this.page.blocks;
        const want = this._lastFocus && this._rows.get(this._lastFocus) ? this._lastFocus : blocks.at(-1)?.id;
        if (want)
            this.focus(want, 'end');
    }

    // A new line at the end of the page (a double click on empty space), ready to
    // write in; it is dragged to its place afterwards.
    quickAdd() {
        this._layer.beginSession(this._widget);
        const kind = this.page.scope === 'scratch' ? 'bullet' : isList(this.page.scope) ? 'bullet' : 'todo';
        const last = this.page.blocks.at(-1);
        if (last && last.type === kind && !last.depth && !last.text.trim() && this._rows.get(last.id)?.actor.visible) {
            this.focus(last.id, 'end');
            return;
        }
        const b = block(kind);
        this._sessionNew.add(b.id);
        this.page.change(blocks => place(blocks, [b], blocks.length), {source: this, focus: {id: b.id, at: 'end'}});
    }

    onRowFocus(row) {
        this._lastFocus = row.id;
        this._layer.rowFocused(this._widget);
    }

    onRowBlur(row) {
        if (this._slash?.row === row)
            this._closeSlash();
    }

    // Leaving editing: blocks added and left empty go away again; empty to-dos and list items too
    // (they would show as a lone box or dot).
    commit() {
        this._closeSlash();
        if (!this.page)
            return;
        const stale = this.page.blocks.filter((b, i, all) => b.type !== 'divider' && !b.text.trim() &&
            !hasChildren(all, i) && (this._sessionNew.has(b.id) || b.type !== 'text'));
        this._sessionNew.clear();
        if (stale.length) {
            const ids = new Set(stale.map(b => b.id));
            this.page.change(blocks => blocks.filter(b => !ids.has(b.id)), {source: this});
        }
    }

    // ---- typing ---------------------------------------------------------------------------------
    onRowText(row, text) {
        const id = row.id;
        const i = this.page.find(id);
        if (i < 0)
            return;
        const b = this.page.blocks[i];
        const cursor = row.cursor;

        // "[] ", "# ", "- ", "> ", "---" at the very start, just typed
        const sc = b.type !== 'divider' ? shortcut(text) : null;
        if (sc && cursor === sc.cut && (b.type === 'text' || (b.type === 'bullet' && sc.type === 'todo'))) {
            this._closeSlash();
            if (sc.type === 'divider') {
                const next = block('text');
                this._sessionNew.add(next.id);
                this.page.change(blocks => {
                    blocks.splice(i, 1, {...b, type: 'divider', text: ''}, next);
                }, {source: this, focus: {id: next.id, at: 'start'}});
                return;
            }
            this.page.change(blocks => {
                Object.assign(blocks[i], {type: sc.type, text: sc.text, done: sc.done});
            }, {source: this, focus: {id, at: 'start'}});
            return;
        }

        this.page.change(blocks => {
            blocks[i].text = text;
        }, {source: this, typing: id});

        // the / menu: opened by a '/' typed at the start or after a space
        if (this._slash?.row === row) {
            this._updateSlash();
        } else if (cursor > 0 && text[cursor - 1] === '/' && (cursor === 1 || /\s/.test(text[cursor - 2]))) {
            this._slash = {row, start: cursor - 1, misses: 0, lastHit: 0};
            this._updateSlash();
        }
    }

    // ---- the / menu ------------------------------------------------------------------------------
    _slashQuery() {
        const s = this._slash;
        const text = s.row.text;
        const cursor = s.row.cursor;
        if (cursor <= s.start || text[s.start] !== '/')
            return null;
        return text.slice(s.start + 1, cursor);
    }

    _updateSlash() {
        const s = this._slash;
        const q = this._slashQuery();
        if (q === null || q.includes('\n') || /\s{2}/.test(q)) {
            this._closeSlash();
            return;
        }
        const items = filterCommands(q, [`move-${this.page.scope}`], this._listMoves('Move', true));
        if (items.length)
            s.lastHit = q.length;
        else if (q.length - s.lastHit > 2) {
            this._closeSlash();
            return;
        }
        const pop = this._layer.popover;
        pop.setItems(items, 'No matching blocks');
        const [x, y, lh] = s.row.caretPosition();
        pop.open({x: x - 12, y, lineHeight: lh, width: 248, owner: this,
            onActivate: item => this._applyCommand(item.id),
            onClose: () => {
                if (this._slash === s)
                    this._slash = null;
            }});
    }

    _closeSlash() {
        const pop = this._layer?.popover;
        this._slash = null;
        if (pop?.owner === this)
            pop.close();
    }

    _applyCommand(cmd) {
        const s = this._slash;
        if (!s)
            return;
        const row = s.row;
        const id = row.id;
        const i = this.page.find(id);
        const text = row.text;
        const cursor = row.cursor;
        const rest = text.slice(0, s.start) + text.slice(cursor);
        const caret = s.start;
        this._closeSlash();
        if (i < 0)
            return;
        this._run(cmd, i, rest, caret);
    }

    // Run a block command on block i, whose text becomes `text` with the caret at `caret`.
    // "Move to" a list, for each list but this page: [{id: 'move-list:learn', …}]. `words`: the
    // title says "Move to" (the / menu, where it is searched).
    _listMoves(section, words) {
        return (this._layer.store?.lists ?? []).filter(p => p.scope !== this.page.scope).map(p => ({
            id: `move-${p.scope}`, title: words ? `Move to ${p.title}` : p.title, hint: '', icon: 'view-list-bullet-symbolic',
            section, words: 'list send',
        }));
    }

    _run(cmd, i, text, caret) {
        const b = this.page.blocks[i];
        const id = b.id;
        let listScope = null;
        if (cmd.startsWith('move-list:')) {
            listScope = cmd.slice(5);
            cmd = 'move-list';
        }
        switch (cmd) {
        case 'todo': case 'text': case 'heading': case 'bullet': case 'quote':
            this.page.change(blocks => {
                Object.assign(blocks[i], {type: cmd, text, done: cmd === 'todo' ? blocks[i].done && b.type === 'todo' : false});
            }, {source: this, focus: {id, at: caret}});
            return;
        case 'divider': {
            const next = block('text');
            this._sessionNew.add(next.id);
            this.page.change(blocks => {
                if (text.trim()) {
                    blocks[i].text = text;
                    blocks.splice(i + 1, 0, block('divider'), next);
                } else {
                    blocks.splice(i, 1, {...blocks[i], type: 'divider', text: ''}, next);
                }
            }, {source: this, focus: {id: next.id, at: 'start'}});
            return;
        }
        case 'due-today': case 'due-tomorrow': case 'due-next-week': {
            // the plan is written out in full; the task moves to its page when editing ends
            const now = new Date();
            const planned = reschedule(text, DUE[cmd], now);
            this.page.change(blocks => {
                Object.assign(blocks[i], {type: 'todo', text: planned});
            }, {source: this, focus: {id, at: parseTask(planned, now).title.length}});
            return;
        }
        case 'move-today': case 'move-upcoming': case 'move-someday': case 'move-scratch': case 'move-list': {
            const scope = cmd === 'move-list' ? listScope : cmd.slice(5);
            const n = span(this.page.blocks, i);
            const moving = this.page.blocks.slice(i, i + n).map((x, k) => k ? x : {...x, text});
            this._remove(i, n);
            if (moving.length > 1 || moving[0].text.trim())
                this._layer.moveBlocks(moving, scope);
            return;
        }
        case 'delete':
            this._remove(i, span(this.page.blocks, i));
            return;
        case 'duplicate': {
            const n = span(this.page.blocks, i);
            const copy = this.page.blocks.slice(i, i + n).map(x => block(x.type, x.text, {done: x.done, folded: x.folded, depth: x.depth}));
            this.page.change(blocks => {
                blocks.splice(i + n, 0, ...copy);
            }, {source: this, focus: {id: copy[0].id, at: 'end'}});
        }
        }
    }

    // Take n blocks out from i; the caret goes to a neighbour.
    _remove(i, n) {
        const neighbour = this.page.blocks[i - 1] ?? this.page.blocks[i + n];
        this.page.change(blocks => {
            blocks.splice(i, n);
        }, {source: this, focus: neighbour ? {id: neighbour.id, at: 'end'} : null});
        if (!neighbour)
            this._layer.endSession();
    }

    // ---- the grip's menu ------------------------------------------------------------------------
    onGripMenu(row) {
        const b = row.block;
        if (!b)
            return;
        this._layer.beginSession(this._widget);
        const items = [];
        if (b.type !== 'divider') {
            for (const t of TURN_INTO)
                items.push({...t, section: 'Turn into', checked: t.id === b.type});
        }
        if (b.type === 'todo' && !b.done) {
            for (const t of PUT_OFF)
                items.push({...t, section: 'Put off'});
        }
        for (const scope of Object.keys(MOVE_TITLES)) {
            if (scope !== this.page.scope)
                items.push({id: `move-${scope}`, title: MOVE_TITLES[scope], icon: 'go-next-symbolic', section: 'Move to'});
        }
        items.push(...this._listMoves('Move to', false));
        items.push({id: 'duplicate', title: 'Duplicate', hint: 'Ctrl+D', icon: 'edit-copy-symbolic', section: 'Block'});
        items.push({id: 'delete', title: 'Delete', icon: 'user-trash-symbolic', section: 'Block', danger: true});
        const pop = this._layer.popover;
        pop.setItems(items, '', false);
        const [gx, gy] = row.grip.get_transformed_position();
        pop.open({x: gx - 4, y: gy + row.grip.height, lineHeight: row.grip.height, width: 220, owner: this,
            onActivate: item => {
                pop.close();
                const i = this.page.find(b.id);
                if (i < 0)
                    return;
                const current = this.page.blocks[i];
                if (item.id === current.type && item.section === 'Turn into')
                    return;
                this._run(item.id, i, current.text, current.text.length);
            }});
    }

    // ---- clicks on markers ----------------------------------------------------------------------
    onToggle(row) {
        const i = this.page.find(row.id);
        if (i < 0)
            return;
        this.page.change(blocks => toggleDone(blocks, i), {source: this});
    }

    onFold(row) {
        const i = this.page.find(row.id);
        if (i < 0)
            return;
        const folded = !this.page.blocks[i].folded;
        row.turnChevron(folded);
        this.page.change(blocks => {
            blocks[i].folded = folded;
        }, {source: this});
    }

    // ---- keys -----------------------------------------------------------------------------------
    onRowKey(row, keys) {
        try {
            return this._key(row, keys);
        } catch (e) {
            console.error(`[lucent-shelf] ${e.message}\n${e.stack}`);
            return PROPAGATE;
        }
    }

    _key(row, keys) {
        const [, sym] = keys.get_key();
        const [, pressed, latched, locked] = keys.get_state();
        const state = pressed | latched | locked;
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const K = Clutter;
        const page = this.page;
        const i = page.find(row.id);
        if (i < 0)
            return PROPAGATE;
        const b = page.blocks[i];

        // the / menu takes the arrows, Enter, Tab and Escape while it is open
        const pop = this._layer.popover;
        if (this._slash?.row === row && pop.isOpen) {
            switch (sym) {
            case K.KEY_Up: pop.move(-1); return STOP;
            case K.KEY_Down: pop.move(1); return STOP;
            case K.KEY_Return: case K.KEY_KP_Enter: case K.KEY_ISO_Enter: case K.KEY_Tab:
                if (pop.count) {
                    pop.activateSelected();
                    return STOP;
                }
                this._closeSlash();
                break;
            case K.KEY_Escape: this._closeSlash(); return STOP;
            }
        }

        if (ctrl && !alt) {
            switch (sym) {
            case K.KEY_z: case K.KEY_Z:
                this._closeSlash();
                if (shift)
                    page.redo({source: this});
                else
                    page.undo({source: this});
                return STOP;
            case K.KEY_y: case K.KEY_Y:
                this._closeSlash();
                page.redo({source: this});
                return STOP;
            case K.KEY_d: case K.KEY_D:
                this._run('duplicate', i, row.text, row.cursor);
                return STOP;
            case K.KEY_Return: case K.KEY_KP_Enter: case K.KEY_ISO_Enter:
                page.change(blocks => {
                    if (blocks[i].type === 'todo')
                        toggleDone(blocks, i);
                    else
                        Object.assign(blocks[i], {type: 'todo', done: false});
                }, {source: this, focus: {id: b.id, at: row.cursor}});
                return STOP;
            }
        }

        if ((alt && !ctrl) || (ctrl && shift)) {
            if (sym === K.KEY_Up || sym === K.KEY_Down) {
                const moved = moveSibling(page.blocks, i, sym === K.KEY_Up ? -1 : 1);
                if (moved)
                    page.change(() => moved, {source: this, focus: {id: b.id, at: row.cursor}});
                return STOP;
            }
        }

        switch (sym) {
        case K.KEY_Escape:
            this._layer.endSession({close: false});
            return STOP;
        case K.KEY_Tab: case K.KEY_ISO_Left_Tab:
            this._nest(i, row, shift || sym === K.KEY_ISO_Left_Tab ? outdent : indent);
            return STOP;
        case K.KEY_Return: case K.KEY_KP_Enter: case K.KEY_ISO_Enter:
            if (shift)
                return PROPAGATE;
            this._enter(i, row);
            return STOP;
        case K.KEY_BackSpace:
            if (row.cursor === 0 && !row.hasSelection)
                return this._backspace(i, row);
            return PROPAGATE;
        case K.KEY_Delete: case K.KEY_KP_Delete:
            if (row.cursor >= row.text.length && !row.hasSelection)
                return this._deleteForward(i, row);
            return PROPAGATE;
        case K.KEY_Up: case K.KEY_KP_Up:
            if (!shift && row.caretOnFirstLine())
                return this._step(row, -1);
            return PROPAGATE;
        case K.KEY_Down: case K.KEY_KP_Down:
            if (!shift && row.caretOnLastLine())
                return this._step(row, 1);
            return PROPAGATE;
        }
        return PROPAGATE;
    }

    // Tab and Shift+Tab: into the item above, or out of the one holding it.
    _nest(i, row, how) {
        const moved = how(this.page.blocks, i);
        if (moved)
            this.page.change(() => moved, {source: this, focus: {id: row.id, at: row.cursor}});
    }

    _enter(i, row) {
        const page = this.page;
        const b = page.blocks[i];
        const text = row.text;
        const pos = row.cursor;
        // Enter on an empty list item leaves the list (as Notion and every editor do)
        if (!text.trim() && b.depth > 0 && !hasChildren(page.blocks, i)) {
            this._nest(i, row, outdent);
            return;
        }
        if (!text.trim() && b.type !== 'text') {
            page.change(blocks => {
                Object.assign(blocks[i], {type: 'text', text: '', done: false});
            }, {source: this, focus: {id: b.id, at: 'start'}});
            return;
        }
        const nextType = b.type === 'todo' || b.type === 'bullet' ? b.type : 'text';
        // at the start of a block with words in it: a new empty block goes above, the caret stays
        if (pos === 0 && text.length) {
            const above = block(nextType, '', {depth: b.depth});
            this._sessionNew.add(above.id);
            page.change(blocks => {
                blocks.splice(i, 0, above);
            }, {source: this, focus: {id: b.id, at: 'start'}});
            return;
        }
        const before = text.slice(0, pos), after = text.slice(pos);
        // under an open parent the new line is its first subtask; past a folded one, its neighbour
        const open = !b.folded && hasChildren(page.blocks, i);
        const next = block(nextType, after, {depth: b.depth + (open ? 1 : 0)});
        this._sessionNew.add(next.id);
        // after something folded the new block goes past what is hidden
        const at = !b.folded ? i + 1 : b.type === 'heading' ? sectionEnd(page.blocks, i) : subtreeEnd(page.blocks, i);
        page.change(blocks => {
            blocks[i].text = before;
            blocks.splice(at, 0, next);
        }, {source: this, focus: {id: next.id, at: 'start'}});
    }

    _backspace(i, row) {
        const page = this.page;
        const b = page.blocks[i];
        if (b.depth > 0) {
            this._nest(i, row, outdent);
            return STOP;
        }
        if (b.type !== 'text') {
            page.change(blocks => {
                Object.assign(blocks[i], {type: 'text', done: false, folded: false});
            }, {source: this, focus: {id: b.id, at: 'start'}});
            return STOP;
        }
        const prevRow = this._neighbour(row, -1);
        if (!prevRow)
            return STOP;
        const j = page.find(prevRow.id);
        const prev = page.blocks[j];
        if (prev.type === 'divider') {
            page.change(blocks => {
                blocks.splice(j, 1);
            }, {source: this, focus: {id: b.id, at: 'start'}});
            return STOP;
        }
        const joinAt = prev.text.length;
        const text = row.text;
        page.change(blocks => {
            blocks[j].text = prev.text + text;
            blocks.splice(blocks.findIndex(x => x.id === b.id), 1);
        }, {source: this, focus: {id: prev.id, at: joinAt}});
        return STOP;
    }

    _deleteForward(i, row) {
        const page = this.page;
        const nextRow = this._neighbour(row, 1);
        if (!nextRow)
            return STOP;
        const j = page.find(nextRow.id);
        const next = page.blocks[j];
        const caret = row.text.length;
        page.change(blocks => {
            if (next.type !== 'divider')
                blocks[i].text = row.text + next.text;
            blocks.splice(j, 1);
        }, {source: this, focus: {id: row.id, at: caret}});
        return STOP;
    }

    // The visible block above (-1) or below (1) a row, skipping dividers when moving the caret.
    _neighbour(row, dir, skipRules = false) {
        const rows = this._visibleRows();
        let k = rows.indexOf(row) + dir;
        while (skipRules && rows[k] && rows[k].block.type === 'divider')
            k += dir;
        return rows[k] ?? null;
    }

    _step(row, dir) {
        const target = this._neighbour(row, dir, true);
        if (!target)
            return STOP;
        target.focus(dir < 0 ? 'end' : Math.min(row.cursor, target.text.length));
        this._scrollTo(target);
        return STOP;
    }

    // ---- dragging by the grip -----------------------------------------------------------------
    // A block goes with its subtasks. A line shows the gap it will drop into (set in to the
    // level it will take); a lit row shows the item it will go inside.
    onGripPan(row, phase, pan) {
        try {
            if (phase === 'begin')
                this._beginDrag(row);
            else if (phase === 'update')
                this._updateDrag(pan);
            else if (phase === 'end')
                this._endDrag();
            else
                this._cancelDrag();
        } catch (e) {
            console.error(`[lucent-shelf] ${e.message}\n${e.stack}`);
            this._cancelDrag();
        }
    }

    _beginDrag(row) {
        this._closeSlash();
        const i = this.page.find(row.id);
        const ids = this.page.blocks.slice(i, i + span(this.page.blocks, i)).map(b => b.id);
        const d = this._drag = {
            row, ids: new Set(ids),
            dimmed: ids.map(id => this._rows.get(id)).filter(Boolean),
            dy: 0,
            drop: null, // {view, before, depth} or {view, into}
        };
        // What moves is a copy on the top layer; the rows themselves stay behind, faded.
        const [x, y] = row.actor.get_transformed_position();
        d.ghostY = y;
        // sized like the row on screen (a clone otherwise takes the row's natural size, and
        // draws the row scaled to it)
        const [w, h] = row.actor.get_transformed_size();
        row.setDragging(true);
        d.ghost = new Clutter.Clone({source: row.actor, x, y, width: w, height: h, reactive: false});
        this._layer.overlay(d.ghost);
        for (const r of d.dimmed)
            r.actor.opacity = 70;
        // the copy hangs below and right of the pointer, so the row being aimed at stays in sight
        d.ghost.opacity = 210;
        d.ghost.set_position(x + GHOST_X, y + GHOST_Y);
        // holding near the top or bottom of the panel scrolls it, to reach the other pages
        d.scrollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            if (this._widget.panel.autoScroll(d.held ?? d.ghostY, d.ghost.height))
                this._placeDrag();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _updateDrag(pan) {
        const d = this._drag;
        if (!d)
            return;
        const delta = pan.get_accumulated_delta();
        d.dy = delta.get_y ? delta.get_y() : delta.y;
        this._placeDrag();
    }

    _placeDrag() {
        const d = this._drag;
        const panel = this._widget.panel;
        const [top, bottom] = panel.viewport();
        // where the dragged row's middle would be: this is what aims
        const held = Math.max(top - 6, Math.min(bottom - d.ghost.height + 6, d.ghostY + d.dy));
        d.held = held;
        d.ghost.y = held + GHOST_Y;
        const centre = held + d.ghost.height / 2;
        const view = panel.viewAt(centre) ?? this;
        const drop = view.dropAt(centre, view === this ? d.ids : new Set(), this.page.blocks[this.page.find(d.row.id)]);
        d.drop = {view, ...drop};
        panel.showDrop(view.actor, drop);
    }

    // Where `moving`, held at stage height `y`, would go on this page: {into: id, row} or
    // {before: id (null: the end), depth, y}. `skip` are the blocks being dragged.
    dropAt(y, skip, moving) {
        const blocks = this.page.blocks;
        const rows = this._visibleRows().filter(r => !skip.has(r.id));
        const gap = (i, depth, at) => ({before: blocks.slice(i).find(b => !skip.has(b.id))?.id ?? null, depth, y: at});
        for (const row of rows) {
            const top = row.actor.get_transformed_position()[1];
            const height = row.actor.height;
            if (y >= top + height)
                continue;
            const i = this.page.find(row.id);
            const b = blocks[i];
            const holds = moving.type !== 'heading' && moving.type !== 'divider' && (isItem(b) || b.type === 'heading');
            const edge = holds ? 0.28 : 0.5;
            if (y < top + height * edge)
                return gap(i, isItem(moving) || isItem(b) ? b.depth : 0, top);
            if (holds && y < top + height * (1 - edge))
                return {into: b.id, row};
            // below the row: inside it if its subtasks show, else after it and all it hides
            if (isItem(b) && !b.folded && hasChildren(blocks, i))
                return gap(i + 1, b.depth + 1, top + height);
            const end = b.folded ? (b.type === 'heading' ? sectionEnd(blocks, i) : subtreeEnd(blocks, i)) : i + 1;
            return gap(end, b.depth, top + height);
        }
        const last = rows.at(-1)?.actor;
        const end = last ? last.get_transformed_position()[1] + last.height : this._box.get_transformed_position()[1] + 4;
        return {before: null, depth: 0, y: end};
    }

    _endDrag() {
        const d = this._drag;
        if (!d)
            return;
        const drop = d.drop;
        this._cancelDrag();
        if (drop)
            this._drop(d, drop);
    }

    _drop(d, {view, before, depth, into}) {
        const from = this.page.find(d.row.id);
        if (from < 0)
            return;
        // a task dropped on another page takes that page's day (see tasks.retarget)
        let taken = this.page.blocks.slice(from, from + d.ids.size).map((b, k) =>
            k === 0 && b.type === 'todo' && view !== this ? {...b, text: retarget(b.text, view.page.scope, this.today)} : b);
        // a list holds bullets
        if (view !== this && isList(view.page.scope))
            taken = asItems(taken);
        const put = list => {
            if (into) {
                const i = list.findIndex(x => x.id === into);
                if (i < 0)
                    return list;
                const heading = list[i].type === 'heading';
                list[i] = {...list[i], folded: false};
                const end = heading ? sectionEnd(list, i) : subtreeEnd(list, i);
                return place(list, taken, end, heading ? 0 : list[i].depth + 1);
            }
            const i = before === null ? -1 : list.findIndex(x => x.id === before);
            return place(list, taken, i < 0 ? list.length : i, depth);
        };
        if (view === this) {
            this.page.change(list => put(list.filter(x => !d.ids.has(x.id))), {source: this});
            return;
        }
        view.page.change(put, {source: view});
        this.page.change(list => list.filter(x => !d.ids.has(x.id)), {source: this});
    }

    _cancelDrag() {
        const d = this._drag;
        if (!d)
            return;
        this._drag = null;
        if (d.scrollId)
            GLib.source_remove(d.scrollId);
        this._widget.panel.hideDrop();
        d.ghost.destroy();
        for (const r of d.dimmed)
            r.actor.opacity = 255;
        d.row.setDragging(false);
    }

    destroy() {
        this._cancelDrag();
        this._closeSlash();
        if (this.page)
            this.page.disconnect(this._pageId);
        this.page = null;
        for (const row of this._rows.values())
            row.destroy();
        this._rows.clear();
        this.actor.destroy();
        this._widget = this._layer = null;
    }
}


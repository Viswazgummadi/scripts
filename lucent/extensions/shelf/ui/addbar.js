// SPDX-License-Identifier: GPL-3.0-or-later
// The line at the top of the panel: type a plan, Enter files it on the page its day belongs on.
//
//   @  plan the C7 demo @dec 9 ·························
//       Upcoming · Wed 9 Dec (in 7 days)
//
// What the line will do shows under it while typing (see core/tasks.js for the words it reads), and
// then where the task went.
//
// "/name" sends the line to a list instead (core/lists.js). A "/" typed at the start or after a
// space opens a menu of the lists, narrowed as the name is typed: Tab or Enter completes it, and a
// name no list has offers a new list.
//
//   @  /learn register allocation !
//       Learn · important
//
// The keyboard shortcut brings the panel out with the caret here.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {completeToken, itemFromLine, listScope, listTitle, matchLists, typingToken} from '../core/lists.js';
import {describe, taskFromLine} from '../core/tasks.js';

const HINT = 'Plan: @fri call Sam   ·   List: /learn';
const FLASH_MS = 1800;
const PAGE_NAMES = {overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', someday: 'Someday'};

// "3 open" for the menu
function count(page) {
    const open = page.blocks.filter(b => b.type === 'todo' && !b.done && b.text.trim()).length;
    return open ? `${open} open` : '';
}

export class AddBar {
    constructor({layer}) {
        this._layer = layer;
        this._flashId = 0;

        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-add', x_expand: true,
            reactive: true});
        this.actor._lnAddBar = true;
        const line = new St.BoxLayout({style_class: 'ln-add-line', x_expand: true});
        // an "@", the word that plans
        const tile = new St.Label({style_class: 'ln-add-at', text: '@', y_align: Clutter.ActorAlign.CENTER});
        this.entry = new St.Entry({style_class: 'ln-add-entry', x_expand: true, can_focus: true, hint_text: HINT,
            y_align: Clutter.ActorAlign.CENTER});
        const ct = this.entry.clutter_text;
        ct.single_line_mode = true;
        ct.activatable = true;
        ct.connect('text-changed', () => {
            // typing again replaces a message about the last line
            if (this._flashId)
                GLib.source_remove(this._flashId);
            this._flashId = 0;
            this._preview();
            this._syncMenu();
        });
        // Enter reaches 'activate' before any key handler: with the menu open it picks from it
        ct.connect('activate', () => {
            if (this._menuOpen && this._layer.popover.count && !this._whole())
                this._layer.popover.activateSelected();
            else
                this._submit();
        });
        ct.connect('key-press-event', (a, event) => this._onKey(event));
        // the caret moving out of a "/name" closes its menu
        ct.connect('cursor-changed', () => this._syncMenu());
        ct.connect('key-focus-in', () => this.actor.add_style_pseudo_class('focus'));
        ct.connect('key-focus-out', () => {
            this.actor.remove_style_pseudo_class('focus');
            this._closeMenu();
        });
        line.add_child(tile);
        line.add_child(this.entry);

        // the line under it keeps its height when empty, so the pages never jump as it fills
        this._hint = new St.Label({style_class: 'ln-add-hint', text: ' ', x_expand: true});
        this._hint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.actor.add_child(line);
        this.actor.add_child(this._hint);
    }

    get text() {
        return this.entry.clutter_text.text;
    }

    focus() {
        const ct = this.entry.clutter_text;
        ct.grab_key_focus();
        ct.cursor_position = -1;
        ct.selection_bound = -1;
    }

    get focused() {
        return global.stage.get_key_focus() === this.entry.clutter_text;
    }

    _setHint(text, kind = '') {
        this._hint.text = text || ' ';
        this._hint.set_style_class_name(`ln-add-hint${kind ? ` ln-add-${kind}` : ''}`);
    }

    // What Enter would do with the line as it is.
    _preview() {
        const text = this.text.trim();
        if (!text) {
            this._setHint(null);
            return;
        }
        if (/(^|\s)\/$/.test(text)) {
            this._setHint('A list: pick one, or type a new name');
            return;
        }
        const item = itemFromLine(text);
        if (item) {
            const page = this._layer.store.page(listScope(item.name));
            const where = page ? page.title : `New list ${listTitle(item.name)}`;
            this._setHint(item.title ? `${where}${item.important ? ' · important' : ''}` : `${where} · words for it, then Enter`);
            return;
        }
        const now = new Date();
        const t = taskFromLine(text, now);
        if (!t) {
            this._setHint('Words for the task, then Enter');
            return;
        }
        const when = describe(t.plan, now);
        const page = PAGE_NAMES[t.scope];
        this._setHint(when.startsWith(page) ? when : `${page} · ${when}`);
    }

    _submit() {
        const text = this.text.trim();
        if (!text)
            return;
        this._closeMenu();
        const result = this._layer.store.add(text);
        if (!result.ok) {
            this._flash(result.error, 'error');
            return;
        }
        this.entry.clutter_text.text = '';
        this._flash(`Added to ${result.list ?? PAGE_NAMES[result.scope]}: ${result.title}`, 'done');
        this._layer.revealTask(result.scope, result.id);
    }

    // ---- the menu of lists ----------------------------------------------------------------------------
    // Open, narrow or close it for the "/name" just before the caret.
    _syncMenu() {
        const ct = this.entry.clutter_text;
        const pop = this._layer?.popover;
        if (!pop)
            return;
        const token = this.focused ? typingToken(ct.text, ct.cursor_position < 0 ? ct.text.length : ct.cursor_position) : null;
        if (!token) {
            this._closeMenu();
            return;
        }
        this._token = token;
        const lists = this._layer.store.lists.filter(p => p.blocks.length || p.scope === listScope(token.query || '-'));
        const found = matchLists(token.query, lists);
        const items = found.map(p => ({id: p.scope, name: p.title, title: p.title, icon: 'view-list-bullet-symbolic',
            hint: count(p)}));
        const exact = found.some(p => p.title.toLowerCase() === token.query.toLowerCase());
        if (token.query && !exact) {
            items.push({id: 'new', name: token.query, title: `New list “${listTitle(token.query)}”`,
                icon: 'list-add-symbolic'});
        }
        pop.setItems(items, 'Type a name for a new list');
        const [x, y, lh] = this._caretPosition(token.start);
        pop.open({x: x - 12, y, lineHeight: lh, width: 220, owner: this,
            onActivate: item => this._complete(item.name),
            onClose: () => {
                this._token = null;
            }});
    }

    _closeMenu() {
        const pop = this._layer?.popover;
        this._token = null;
        if (pop?.owner === this)
            pop.close();
    }

    get _menuOpen() {
        const pop = this._layer?.popover;
        return Boolean(pop?.isOpen && pop.owner === this);
    }

    // The "/na" being typed becomes "/name ", the caret after it.
    _complete(name) {
        const ct = this.entry.clutter_text;
        const token = this._token;
        if (!token)
            return;
        const cursor = ct.cursor_position < 0 ? ct.text.length : ct.cursor_position;
        const done = completeToken(ct.text, token.start, cursor, name);
        this._closeMenu();
        ct.text = done.text;
        ct.set_cursor_position(done.cursor);
        ct.set_selection_bound(done.cursor);
        this._closeMenu(); // the text change would have opened it again
    }

    // Where the character at `pos` is, in the layer's coordinates: [x, bottom, line height].
    _caretPosition(pos) {
        const ct = this.entry.clutter_text;
        const [ok, x, y, lh] = ct.position_to_coords(pos);
        const [sx, sy] = ct.get_transformed_position();
        const [lx, ly] = this._layer.actor.get_transformed_position();
        return ok ? [sx + x - lx, sy + y + lh - ly, lh] : [sx - lx, sy + ct.height - ly, ct.height];
    }

    _onKey(event) {
        if (!this._menuOpen)
            return Clutter.EVENT_PROPAGATE;
        const pop = this._layer.popover;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Up:
            pop.move(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
            pop.move(1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Tab: case Clutter.KEY_ISO_Left_Tab:
            if (pop.count)
                pop.activateSelected();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Escape:
            this._closeMenu();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // The name typed is already a list's whole name and the line has words: Enter adds it.
    _whole() {
        const t = this._token;
        if (!t?.query)
            return false;
        return this._layer.store.lists.some(p => p.title.toLowerCase() === t.query.toLowerCase()) &&
            Boolean(itemFromLine(this.text)?.title);
    }

    // A short message in place of the preview.
    _flash(text, kind) {
        if (this._flashId)
            GLib.source_remove(this._flashId);
        this._setHint(text, kind);
        this._flashId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLASH_MS, () => {
            this._flashId = 0;
            this._preview();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        this._closeMenu();
        if (this._flashId)
            GLib.source_remove(this._flashId);
        this._flashId = 0;
        this.actor.destroy();
        this._layer = null;
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The line at the top of the panel: type a plan, Enter files it on the page its day belongs on.
//
//   @  plan the C7 demo @dec 9 ·························
//       Upcoming · Wed 9 Dec (in 7 days)
//
// What the line will do shows under it while typing (see core/tasks.js for the words it reads), and
// then where the task went.
// The keyboard shortcut brings the panel out with the caret here.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {describe, taskFromLine} from '../core/tasks.js';

const HINT = 'Plan something:  @fri 10am call Sam';
const FLASH_MS = 1800;
const PAGE_NAMES = {overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', someday: 'Someday'};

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
        });
        ct.connect('activate', () => this._submit());
        ct.connect('key-focus-in', () => this.actor.add_style_pseudo_class('focus'));
        ct.connect('key-focus-out', () => this.actor.remove_style_pseudo_class('focus'));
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
        const result = this._layer.store.add(text);
        if (!result.ok) {
            this._flash(result.error, 'error');
            return;
        }
        this.entry.clutter_text.text = '';
        this._flash(`Added to ${PAGE_NAMES[result.scope]}: ${result.title}`, 'done');
        this._layer.revealTask(result.scope, result.id);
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
        if (this._flashId)
            GLib.source_remove(this._flashId);
        this._flashId = 0;
        this.actor.destroy();
        this._layer = null;
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The line at the foot of the Calendar block: type an event, Enter saves it on the day picked.
//
//   +  review 3-4pm ···············
//      Friday 25 December · 15:00 – 16:00
//
// core/events.js reads the words; writer.js, in a process of its own, saves the event through
// GNOME's calendar service, which takes it to the account online.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {eventText, parseEvent, spanText} from '../core/events.js';
import {dayTitle} from '../core/month.js';

const HINT = 'Add event: 3-4pm review';
const FLASH_MS = 4000;
const WRITER = GLib.filename_from_uri(GLib.uri_resolve_relative(import.meta.url, '../writer.js', GLib.UriFlags.NONE))[0];
const WHY = {
    'no-account': 'Connect Google in Settings, Online Accounts first',
    'read-only': 'None of your calendars can be written to',
};

export class EventLine {
    // day(): the day picked; h12(): the clock's style; online(): only an account's calendar will do;
    // write(): the keyboard is wanted; resized(): the block's height changed
    constructor({day, h12, online, write, resized}) {
        Object.assign(this, {_day: day, _h12: h12, _online: online, _write: write, _resized: resized});
        this._flashId = 0;
        this._saving = null;

        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-cal-add', x_expand: true,
            reactive: true});
        const line = new St.BoxLayout({style_class: 'ln-add-line', x_expand: true});
        line.add_child(new St.Label({style_class: 'ln-add-at', text: '+', y_align: Clutter.ActorAlign.CENTER}));
        this.entry = new St.Entry({style_class: 'ln-add-entry', x_expand: true, can_focus: true, hint_text: HINT,
            accessible_name: 'Add an event', y_align: Clutter.ActorAlign.CENTER});
        line.add_child(this.entry);
        this._hint = new St.Label({style_class: 'ln-add-hint', x_expand: true, visible: false});
        this._hint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.actor.add_child(line);
        this.actor.add_child(this._hint);

        const ct = this.entry.clutter_text;
        ct.single_line_mode = true;
        ct.activatable = true;
        ct.connect('text-changed', () => {
            this._endFlash();
            this.sync();
        });
        ct.connect('activate', () => this._submit());
        ct.connect('key-focus-in', () => this.actor.add_style_pseudo_class('focus'));
        ct.connect('key-focus-out', () => this.actor.remove_style_pseudo_class('focus'));
        // a press anywhere on the line is enough to type
        this.actor.connect('captured-event', (a, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN)
                this.focus();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    focus() {
        this._write();
        this.entry.clutter_text.grab_key_focus();
    }

    contains(actor) {
        return this.actor.contains(actor);
    }

    _setHint(text, kind = '') {
        const was = this._hint.visible;
        this._hint.text = text;
        this._hint.set_style_class_name(`ln-add-hint${kind ? ` ln-add-${kind}` : ''}`);
        this._hint.visible = Boolean(text);
        if (this._hint.visible !== was)
            this._resized();
    }

    // What Enter would do; the day picked may have changed.
    sync() {
        if (this._flashId || this._saving)
            return;
        const text = this.entry.clutter_text.text.trim();
        const event = text && parseEvent(text, this._day());
        this._setHint(!text ? '' : event ? `${dayTitle(event.start, new Date())} · ${spanText(event, this._h12())}`
            : 'Words for the event, then Enter');
    }

    _submit() {
        const typed = this.entry.clutter_text.text;
        const event = parseEvent(typed, this._day());
        if (!event || this._saving)
            return;
        this._endFlash();
        this._setHint('Saving…');
        let process;
        try {
            process = Gio.Subprocess.new(['gjs', '-m', WRITER, this._online() ? 'online' : 'any', eventText(event)],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._flash(`Not saved: ${e.message}`, 'error');
            return;
        }
        this._saving = process;
        process.communicate_utf8_async(null, null, (p, res) => {
            let result;
            try {
                result = JSON.parse(p.communicate_utf8_finish(res)[1]);
            } catch (e) {
                result = {ok: false, why: e.message};
            }
            if (this._saving !== process) // destroyed meanwhile
                return;
            this._saving = null;
            if (!result.ok) {
                this._flash(WHY[result.why] ?? `Not saved: ${result.why}`, 'error');
                return;
            }
            // (words typed while it was saving stay)
            if (this.entry.clutter_text.text === typed)
                this.entry.clutter_text.text = '';
            this._flash(`Added to ${result.calendar}`, 'done');
        });
    }

    _flash(text, kind) {
        this._endFlash();
        this._setHint(text, kind);
        this._flashId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLASH_MS, () => {
            this._flashId = 0;
            this.sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _endFlash() {
        if (this._flashId)
            GLib.source_remove(this._flashId);
        this._flashId = 0;
    }

    // For the development probe
    dev(text) {
        this.entry.clutter_text.text = text;
        this._submit();
    }

    get state() {
        return {text: this.entry.clutter_text.text, hint: this._hint.visible ? this._hint.text : '', saving: Boolean(this._saving)};
    }

    destroy() {
        this._endFlash();
        this._saving = null; // an event on its way is still saved
        this.actor.destroy();
    }
}

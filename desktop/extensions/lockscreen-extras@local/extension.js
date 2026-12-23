// Lockscreen Extras: adds a quote, now playing and system stats under the lock-screen clock.
// Runs in "user" too (only to cache today's calendar events, which the lock screen can't read).
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as UnlockDialog from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {EventCache} from './events.js';
import {QuoteBook} from './quotes.js';
import {SmoothLock} from './smooth.js';
import {LockExtras} from './widget.js';

export default class LockscreenExtras extends Extension {
    enable() {
        this._smooth = new SmoothLock();
        this._quotes = new QuoteBook(this.path);
        this._events = new EventCache();
        this._widgets = new Set();
        this._clocks = new WeakSet();

        const ext = this;
        this._injections = new InjectionManager();
        this._injections.overrideMethod(UnlockDialog.UnlockDialog.prototype, '_init', original => {
            return function (...args) {
                original.apply(this, args);
                ext._attach(this);
            };
        });

        // Enabled while already locked: decorate the existing dialog.
        const dialog = Main.screenShield?._dialog;
        if (dialog instanceof UnlockDialog.UnlockDialog)
            this._attach(dialog);
    }

    _attach(dialog) {
        const clock = dialog._clock;
        if (!clock || this._clocks.has(clock))
            return;
        let widget;
        try {
            widget = new LockExtras({quotes: this._quotes, events: this._events});
        } catch (e) {
            console.error(`lockscreen-extras: ${e.message}\n${e.stack}`);
            return;
        }
        this._clocks.add(clock);
        // Directly under the date line, above the "Click or press a key" hint.
        if (clock._date)
            clock.insert_child_above(widget, clock._date);
        else
            clock.add_child(widget);
        this._widgets.add(widget);
        widget.connect('destroy', () => this._widgets?.delete(widget));
    }

    disable() {
        this._smooth?.destroy();
        this._smooth = null;
        this._injections?.clear();
        this._injections = null;
        for (const w of [...this._widgets ?? []])
            w.destroy();
        this._widgets = null;
        this._clocks = null;
        this._events?.destroy();
        this._events = null;
        this._quotes = null;
    }
}

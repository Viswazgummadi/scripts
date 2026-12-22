// SPDX-License-Identifier: GPL-3.0-or-later
// Undo and redo for everything the app changes. Dragging one slider is one step.
import GLib from 'gi://GLib';
import {Emitter} from './stores.js';

const MERGE_US = 900000;
const MAX = 200;

export class History extends Emitter {
    constructor(now = () => GLib.get_monotonic_time()) {
        super();
        this._now = now;
        this._done = [];
        this._undone = [];
        this._quiet = false;
    }

    // step: {id, label, undo(), redo()}
    push(step) {
        if (this._quiet)
            return;
        const t = this._now();
        const last = this._done.at(-1);
        if (last && step.id && last.id === step.id && t - last.at < MERGE_US && !this._undone.length) {
            last.redo = step.redo;
            last.at = t;
        } else {
            this._done.push({...step, at: t});
            if (this._done.length > MAX)
                this._done.shift();
        }
        this._undone = [];
        this.emit();
    }

    // Several changes as one step.
    group(label, run) {
        const outer = this._done;
        this._done = [];
        const undone = this._undone;
        try {
            run();
        } finally {
            const steps = this._done;
            this._done = outer;
            this._undone = undone;
            if (steps.length) {
                this.push({
                    label,
                    undo: () => [...steps].reverse().forEach(s => s.undo()),
                    redo: () => steps.forEach(s => s.redo()),
                });
            }
        }
    }

    _move(from, to, what) {
        const step = from.pop();
        if (!step)
            return null;
        this._quiet = true;
        try {
            step[what]();
        } finally {
            this._quiet = false;
        }
        step.at = 0; // a later change of the same thing is a step of its own
        to.push(step);
        this.emit();
        return step;
    }

    undo() {
        return this._move(this._done, this._undone, 'undo');
    }

    redo() {
        return this._move(this._undone, this._done, 'redo');
    }

    get next() {
        return this._done.at(-1) ?? null;
    }

    get canRedo() {
        return this._undone.length > 0;
    }
}

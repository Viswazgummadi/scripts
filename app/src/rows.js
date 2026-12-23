// SPDX-License-Identifier: GPL-3.0-or-later
// One control for one Setting. The same setting can be on screen twice (its page and the search):
// each row listens to the store, so they always agree.
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

export function label(text, css = '', extra = {}) {
    return new Gtk.Label({label: text, xalign: 0, wrap: true, css_classes: css ? css.split(' ') : [], ...extra});
}

export function box(vertical, spacing, children = [], extra = {}) {
    const b = new Gtk.Box({orientation: vertical ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL, spacing, ...extra});
    for (const child of children)
        child && b.append(child);
    return b;
}

export function button(text, onClick, {css = 'pill', icon = null, tip = null} = {}) {
    const b = new Gtk.Button({css_classes: css.split(' '), valign: Gtk.Align.CENTER, tooltip_text: tip});
    if (icon && !text)
        b.icon_name = icon;
    else if (icon)
        b.child = box(false, 8, [new Gtk.Image({icon_name: icon}), new Gtk.Label({label: text})], {halign: Gtk.Align.CENTER});
    else
        b.label = text;
    if (icon && !text && tip)
        b.update_property([Gtk.AccessibleProperty.LABEL], [tip]);
    b.connect('clicked', onClick);
    return b;
}

export const Row = GObject.registerClass(
class GoldengateRow extends Gtk.Box {
    constructor(model, setting, {where = null} = {}) {
        super({orientation: Gtk.Orientation.VERTICAL, css_classes: ['row']});
        this.setting = setting;
        this._model = model;
        this._busy = false;
        this._stops = [];

        const name = this._name = label(setting.label, 'name', {hexpand: true});
        const words = box(true, 0, [name], {hexpand: true, valign: Gtk.Align.CENTER});
        const under = where ? [where, setting.hint].filter(Boolean).join(' · ') : setting.hint;
        if (under)
            words.append(label(under, 'hint'));

        // "back to the default", only when it is not the default
        this._back = new Gtk.Button({icon_name: 'edit-undo-symbolic', css_classes: ['back'], valign: Gtk.Align.CENTER});
        this._back.connect('clicked', () => setting.set(setting.standard));

        const head = box(false, 8, [words, this._back]);
        this.append(head);
        if (setting.kind === 'range') {
            this._text = label('', 'value', {valign: Gtk.Align.CENTER, wrap: false, xalign: 1});
            head.append(this._text);
            const {min, max, step} = setting;
            const adjustment = new Gtk.Adjustment({lower: min, upper: max, step_increment: step, page_increment: step * 5, value: setting.value});
            this._control = new Gtk.Scale({adjustment, draw_value: false, hexpand: true, round_digits: -1});
            // the wheel scrolls the page, it never changes a value under the pointer by accident
            const list = this._control.observe_controllers();
            const all = Array.from({length: list.get_n_items()}, (_, i) => list.get_item(i));
            all.filter(c => c instanceof Gtk.EventControllerScroll).forEach(c => this._control.remove_controller(c));
            this._control.connect('value-changed', () => {
                if (!this._busy)
                    setting.set(this._control.get_value());
            });
            this.append(this._control);
        } else if (setting.kind === 'toggle') {
            this._control = new Gtk.Switch({valign: Gtk.Align.CENTER, active: setting.value});
            this._control.connect('notify::active', () => {
                if (!this._busy)
                    setting.set(this._control.active);
            });
            head.append(this._control);
            const click = new Gtk.GestureClick(); // the whole line is the target
            click.connect('released', () => {
                if (this._control.is_sensitive())
                    this._control.active = !this._control.active;
            });
            words.add_controller(click);
            words.set_cursor_from_name('pointer');
        } else {
            this._buttons = new Map();
            this._control = new Gtk.Box({css_classes: ['choice'], homogeneous: true, accessible_role: Gtk.AccessibleRole.RADIO_GROUP});
            let first = null;
            for (const [id, text] of setting.choices) {
                const b = new Gtk.ToggleButton({child: new Gtk.Label({label: text, ellipsize: 3}), group: first, active: id === setting.value});
                first ??= b;
                b.connect('toggled', () => {
                    if (b.active && !this._busy)
                        setting.set(id);
                });
                this._buttons.set(id, b);
                this._control.append(b);
            }
            this.append(this._control);
        }
        this._control.update_property([Gtk.AccessibleProperty.LABEL], [setting.label]);
        this.connect('realize', () => {
            this._stops = [setting.on(() => this.sync())];
            this.sync();
        });
        this.connect('unrealize', () => {
            this._stops.forEach(stop => stop());
            this._stops = [];
        });
        this.sync();
    }

    sync() {
        const s = this.setting, v = s.value;
        this._busy = true;
        if (s.kind === 'range') {
            // while it is dragged the slider leads, and the value follows in steps
            if (Math.abs(this._control.get_value() - v) >= s.step * 0.75 || !this._held())
                this._control.set_value(v);
            this._text.label = s.text;
            this._control.update_property([Gtk.AccessibleProperty.VALUE_TEXT], [s.text]);
        } else if (s.kind === 'toggle') {
            this._control.active = v;
        } else {
            for (const [id, b] of this._buttons)
                b.active = id === v;
        }
        this._busy = false;
        const changed = s.changed;
        this._back.visible = changed;
        if (changed)
            this._back.tooltip_text = `Back to ${s.kind === 'range' ? s.format(s.standard) : 'the default'}`;
        this.set_sensitive(s.writable);
        this.tooltip_text = s.writable ? null : 'This one cannot be changed right now';
    }

    _held() {
        return Boolean(this._control.get_state_flags() & Gtk.StateFlags.ACTIVE) || this._control.has_css_class('dragging');
    }

    // arrow keys in the search: one step, off/on, the choice beside it
    nudge(by) {
        const s = this.setting;
        if (s.kind === 'range') {
            s.set(s.value + by * s.step);
        } else if (s.kind === 'toggle') {
            s.set(by > 0);
        } else {
            const ids = s.choices.map(([id]) => id);
            s.set(ids[Math.max(0, Math.min(ids.length - 1, ids.indexOf(s.value) + by))]);
        }
    }
});

// Rows under their headings; those that make no sense right now fold away.
export function settingRows(model, settings) {
    const out = box(true, 0);
    const folds = [];
    let group = null;
    for (const setting of settings) {
        if (setting.group && setting.group !== group)
            out.append(label(setting.group, 'group'));
        group = setting.group;
        const row = new Row(model, setting);
        if (setting.when) {
            const fold = new Gtk.Revealer({child: row, transition_type: Gtk.RevealerTransitionType.SLIDE_DOWN, transition_duration: 200,
                reveal_child: model.applies(setting), visible: true});
            folds.push([fold, setting]);
            out.append(fold);
        } else {
            out.append(row);
        }
    }
    if (folds.length) {
        let stop = null;
        const sync = () => folds.forEach(([fold, setting]) => {
            fold.reveal_child = model.applies(setting);
            fold.can_focus = fold.reveal_child;
        });
        out.connect('realize', () => {
            stop = model.on(sync);
            sync();
        });
        out.connect('unrealize', () => stop?.());
    }
    return out;
}

// A choice of a few, for something that is not a Setting. choices: [[id, text]]
export function picker(name, choices, now, onPick) {
    const row = new Gtk.Box({css_classes: ['choice'], homogeneous: true, accessible_role: Gtk.AccessibleRole.RADIO_GROUP});
    row.update_property([Gtk.AccessibleProperty.LABEL], [name]);
    let first = null;
    for (const [id, text] of choices) {
        const b = new Gtk.ToggleButton({child: new Gtk.Label({label: text, ellipsize: 3}), group: first, active: id === now, name: `keep-${name}-${id}`});
        first ??= b;
        b.connect('toggled', () => b.active && onPick(id));
        row.append(b);
    }
    return row;
}

export const later = fn => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    fn();
    return GLib.SOURCE_REMOVE;
});

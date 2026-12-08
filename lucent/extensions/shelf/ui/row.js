// SPDX-License-Identifier: GPL-3.0-or-later
// One block on screen:
//
//   indent [marker] text that wraps ……………… [⋮⋮] [chip] [n open] [fold]
//
// Viewing, a click on a to-do ticks it and a double click starts editing (see layer.js). A to-do
// is just its words, with no box to tick: the whole row is the button (the hand pointer and the
// hover show it). Ticked, it is struck through and faded. A list's items are bullets in the file
// but shown as bare words, set in by level, in tighter rows: no dot, no ticking; an important one
// ("… !") is set in bold.
// An item holding subtasks has a fold arrow. While editing, the grip shows on hover; drag it to
// move the block, click it for the block's menu. The marker depends on the kind: a dot (bullet),
// a chevron that folds the section (heading), a bar (quote); a to-do and plain text have none. A
// divider is a line and nothing else.
// A task's plan ("@2026-12-09 10:00 every mon !", see core/tasks.js) is shown as a chip while the
// block is not being edited: "Wed 9 Dec 10:00 ↻"; an important task is set in bold.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {importantText, isList, withoutMark} from '../core/lists.js';
import {chipOf, parseTask} from '../core/tasks.js';
import {EASE, icon, ms} from './theme.js';

// px a subtask is set in from its parent
export const LEVEL = 22;
const GAP = 10; // the row's spacing (see the stylesheet)

// A box that asks for all of its height, never less. A scrolled list is laid out at its minimum
// height once that is taller than the view (St.Viewport), so anything in it with a minimum below
// its natural height is flattened instead of scrolling: a row of plain text (whose minimum is
// nothing), or a box with a CSS min-height (St takes that as the minimum, whatever the children
// need). Used for the rows and for the list of rows. (The type name is unique per loaded copy,
// as in liquid.js.)
export const FullBox = GObject.registerClass({
    GTypeName: `LucentShelf_FullBox_${GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8)}`,
}, class FullBox extends St.BoxLayout {
    vfunc_get_preferred_height(forWidth) {
        const [, natural] = super.vfunc_get_preferred_height(forWidth);
        return [natural, natural];
    }
});

export class BlockRow {
    /**
     * @param {object} view - the PageView: onRowKey, onRowText, onRowFocus, onRowBlur, onToggle,
     *     onFold, onGripPan, onGripMenu, config
     */
    constructor(view) {
        this._view = view;
        this.block = null;
        this._type = null;
        this._setting = false;
        this._focused = false;

        this.actor = new FullBox({style_class: 'ln-row', x_expand: true, reactive: true, track_hover: true});
        this.actor._lnRow = this;

        // the grip: six dots, drawn
        this.grip = new St.Widget({style_class: 'ln-grip', reactive: true, opacity: 0, y_align: Clutter.ActorAlign.START,
            layout_manager: new Clutter.BinLayout()});
        const dots = new St.DrawingArea({style_class: 'ln-grip-dots', width: 8, height: 12,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        dots.connect('repaint', area => {
            const cr = area.get_context();
            cr.setSourceColor(area.get_theme_node().get_foreground_color());
            for (const [x, y] of [[2, 2], [6, 2], [2, 6], [6, 6], [2, 10], [6, 10]]) {
                cr.arc(x, y, 1.15, 0, 2 * Math.PI);
                cr.fill();
            }
            cr.$dispose();
        });
        this.grip.add_child(dots);
        this.grip._lnNoSession = true; // its own gestures: drag to move, click for the menu
        const pan = new Clutter.PanGesture({begin_threshold: 4});
        pan.connect('recognize', () => view.onGripPan(this, 'begin', pan));
        pan.connect('pan-update', () => view.onGripPan(this, 'update', pan));
        pan.connect('end', () => view.onGripPan(this, 'end', pan));
        pan.connect('cancel', () => view.onGripPan(this, 'cancel', pan));
        this.grip.add_action(pan);
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => view.onGripMenu(this));
        this.grip.add_action(click);

        // as wide as the item is deep
        this.indent = new St.Widget({visible: false});
        this.twisty = new St.Button({style_class: 'ln-chevron ln-twisty', can_focus: false, opacity: 0, reactive: false,
            y_align: Clutter.ActorAlign.START, accessible_name: 'Fold'});
        this._twistyIcon = icon('pan-end-symbolic', 12);
        this._twistyIcon.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
        this.twisty.set_child(this._twistyIcon);
        this.twisty.connect('clicked', () => view.onFold(this));

        this.markerBin = new St.Bin({style_class: 'ln-marker', y_align: Clutter.ActorAlign.START});

        this.entry = new St.Entry({style_class: 'ln-text', x_expand: true, can_focus: true, y_align: Clutter.ActorAlign.START});
        const ct = this.entry.clutter_text;
        ct.single_line_mode = false;
        ct.line_wrap = true;
        ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        ct.ellipsize = Pango.EllipsizeMode.NONE;
        ct.activatable = false;
        // Not editable until it is being edited (a press on it, or focus(), turns that on).
        ct.editable = false;
        ct.connect('text-changed', () => {
            if (!this._setting)
                view.onRowText(this, ct.text);
        });
        ct.connect('key-focus-in', () => {
            this._focused = true;
            this.actor.add_style_pseudo_class('focus');
            this._showRaw(true);
            view.onRowFocus(this);
        });
        ct.connect('key-focus-out', () => {
            this._focused = false;
            ct.editable = false;
            this.actor.remove_style_pseudo_class('focus');
            this._showRaw(false);
            view.onRowBlur(this);
        });
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => view.onRowKey(this, keys));
        this.entry.add_action_full('ln-keys', Clutter.EventPhase.CAPTURE, keys);

        this.chip = new St.Label({style_class: 'ln-chip', visible: false, y_align: Clutter.ActorAlign.START});
        this.rule = new St.Widget({style_class: 'ln-rule', x_expand: true, visible: false, y_align: Clutter.ActorAlign.CENTER});

        for (const a of [this.indent, this.markerBin, this.entry, this.rule, this.grip, this.chip])
            this.actor.add_child(a);

        this.inside = new St.Label({style_class: 'ln-count', y_align: Clutter.ActorAlign.CENTER, visible: false});
        // the fold arrow sits under the header's +. It and the grip keep their room when unseen,
        // so words never re-wrap under the pointer
        for (const a of [this.inside, this.twisty])
            this.actor.add_child(a);

        this.actor.connect('notify::hover', () => {
            this.syncGrip();
            this.syncTwisty(true);
        });
        // St puts the text pointer on an entry by itself: keep the one this mode wants
        for (const a of [this.entry, ct])
            a.connect('notify::cursor-type', () => this.syncCursor());
        this.syncGrip();
    }

    get id() {
        return this.block?.id;
    }

    get text() {
        return this.entry.clutter_text.text;
    }

    get focused() {
        return this._focused;
    }

    // The grip is there to be used only while editing.
    syncGrip() {
        const show = this._dragging || (this._view.editing && this.actor.hover);
        this.grip.reactive = this._view.editing;
        this.grip.ease({opacity: show ? 255 : 0, duration: ms(120, this._view.config?.v), mode: EASE});
    }

    // An item's fold arrow shows while the pointer is on the row, or while it is folded (so a
    // folded item says so); a long list is not a column of arrows.
    syncTwisty(animate) {
        const show = Boolean(this._ctx?.parent && (this.block?.folded || this.actor.hover));
        const opacity = show ? 255 : 0;
        if (!animate) {
            this.twisty.remove_transition('opacity');
            this.twisty.opacity = opacity;
        } else if (this.twisty.opacity !== opacity) {
            this.twisty.ease({opacity, duration: ms(120, this._view.config?.v), mode: EASE});
        }
    }

    // The pointer over the row. Viewing, a to-do shows the hand (a click ticks it) and no row
    // shows the text pointer; editing, the words do.
    syncCursor() {
        const editing = this._view.editing;
        const row = editing ? Clutter.CursorType.INHERIT
            : this.block?.type === 'todo' ? Clutter.CursorType.POINTER : Clutter.CursorType.DEFAULT;
        const words = editing ? Clutter.CursorType.TEXT : Clutter.CursorType.INHERIT;
        if (this.actor.cursor_type !== row)
            this.actor.cursor_type = row;
        for (const a of [this.entry, this.entry.clutter_text]) {
            if (a.cursor_type !== words)
                a.cursor_type = words;
        }
    }

    setDragging(on) {
        this._dragging = on;
        if (on)
            this.actor.add_style_class_name('ln-dragging');
        else
            this.actor.remove_style_class_name('ln-dragging');
        this.syncGrip();
    }

    // ---- what the row shows --------------------------------------------------------------------
    /**
     * @param {object} block - the block
     * @param {object} ctx - {today: Date, scope: the page, open: open tasks under a heading or
     *     inside an item, parent: whether it holds subtasks, placeholder}
     */
    sync(block, ctx) {
        const sameBlock = this.block?.id === block.id;
        this.block = block;
        if (this._type !== block.type) {
            this._buildMarker(block.type);
            this.syncCursor();
        }
        this._ctx = ctx;
        const isRule = block.type === 'divider';
        this.entry.visible = !isRule;
        this.rule.visible = isRule;
        const important = block.type === 'todo' ? this._plan().important
            : block.type === 'bullet' && isList(ctx.scope) && importantText(block.text);
        // a list's item: no dot, tighter rows (a list can be long); its level shows by indent alone
        const item = block.type === 'bullet' && isList(ctx.scope);
        if (block.type === 'bullet')
            this.markerBin.visible = !item;
        this.actor.set_style_class_name(`ln-row ln-${block.type === 'text' ? 'plain' : block.type}${block.type === 'todo' && block.done ? ' ln-done' : ''}${important ? ' ln-important' : ''}${item ? ' ln-item' : ''}`);

        if (block.type === 'todo') {
            // animate only a change seen on screen, not the first showing
            const animate = sameBlock && this._shownDone !== undefined && this._shownDone !== block.done;
            if (animate || this._shownDone !== block.done)
                this._syncDone(block.done, animate);
            this._shownDone = block.done;
        } else {
            this._shownDone = undefined;
            this.entry.opacity = 255;
        }
        if (block.type === 'heading') {
            this._chevronIcon.rotation_angle_z = block.folded ? 0 : 90;
            this._count.text = ctx.open ? `${ctx.open} open` : '';
            this._count.visible = Boolean(ctx.open);
        }

        this.indent.visible = block.depth > 0;
        this.indent.width = Math.max(0, block.depth * LEVEL - GAP);
        this.twisty.visible = block.type !== 'heading'; // a heading's count goes to the edge
        this.twisty.reactive = ctx.parent;
        this.syncTwisty(false);
        if (ctx.parent)
            this._twistyIcon.rotation_angle_z = block.folded ? 0 : 90;
        this.inside.text = ctx.parent && block.folded && ctx.open ? `${ctx.open} open` : '';
        this.inside.visible = Boolean(this.inside.text);

        this._applyText();
        this._syncChip();
        this._setHint(this._focused ? ctx.placeholder : null);
    }

    // The words shown: the raw text while editing, without the due token otherwise. (A done task
    // is struck through by the stylesheet: St sets text attributes from CSS and would undo ours.)
    _applyText() {
        const b = this.block;
        const ct = this.entry.clutter_text;
        const raw = this._focused;
        const text = raw ? b.text : this._display(b.text);
        const key = text;
        if (this._shown === key)
            return;
        this._shown = key;
        const pos = ct.cursor_position;
        this._setting = true;
        if (ct.text !== text)
            ct.set_text(text);
        this._setting = false;
        if (raw && pos >= 0)
            ct.cursor_position = Math.min(pos, text.length);
    }

    // The task's plan (its day, time, repeat), read from its words.
    _plan(text = this.block?.text) {
        return parseTask(text, this._ctx?.today ?? new Date());
    }

    _display(text) {
        if (this.block?.type === 'bullet' && isList(this._ctx?.scope))
            return withoutMark(text);
        if (this.block?.type !== 'todo')
            return text;
        const plan = this._plan(text);
        return plan.planned ? `${plan.title}${plan.rest}` : text;
    }

    _syncChip() {
        const b = this.block;
        const chip = b?.type === 'todo' && !b.done && !this._focused
            ? chipOf(this._plan(), this._ctx?.today ?? new Date(), this._ctx?.scope) : null;
        if (!chip) {
            this.chip.visible = false;
            return;
        }
        const {text, state} = chip;
        this.chip.text = text;
        this.chip.set_style_class_name(`ln-chip ln-chip-${state}`);
        this.chip.visible = true;
    }

    _showRaw(raw) {
        if (!this.block)
            return;
        this._applyText();
        this._setHint(raw ? this._ctx?.placeholder : null);
        this._syncChip();
    }

    // The placeholder of an empty block being edited. None at all otherwise: an empty hint still
    // makes the entry as tall as its own font, and rows would change height on first edit.
    _setHint(text) {
        const want = text || null;
        if ((this.entry.hint_text || null) !== want)
            this.entry.hint_text = want;
    }

    setPlaceholder(text) {
        if (this._ctx)
            this._ctx.placeholder = text;
        this._setHint(this._focused ? text : null);
    }

    _buildMarker(type) {
        this._type = type;
        this.markerBin.set_child(null);
        this._chevronIcon = this._count = null;
        // none for a to-do or plain text: their words line up with the page's title
        this.markerBin.visible = type === 'bullet' || type === 'heading' || type === 'quote';
        if (this._countActor) {
            this._countActor.destroy();
            this._countActor = null;
        }
        switch (type) {
        case 'bullet':
            this.markerBin.set_child(new St.Widget({style_class: 'ln-dot', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            break;
        case 'heading': {
            const b = new St.Button({style_class: 'ln-chevron', can_focus: false, x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Fold'});
            this._chevronIcon = icon('pan-end-symbolic', 12);
            this._chevronIcon.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
            b.set_child(this._chevronIcon);
            b.connect('clicked', () => this._view.onFold(this));
            this.markerBin.set_child(b);
            this._count = new St.Label({style_class: 'ln-count', y_align: Clutter.ActorAlign.CENTER, visible: false});
            this._countActor = this._count;
            this.actor.insert_child_below(this._count, this.twisty);
            break;
        }
        case 'quote':
            this.markerBin.set_child(new St.Widget({style_class: 'ln-quote-bar', y_expand: true}));
            this.markerBin.y_align = Clutter.ActorAlign.FILL;
            return;
        }
        this.markerBin.y_align = Clutter.ActorAlign.START;
    }

    // Ticked: the words dim (and the stylesheet strikes them through); unticked, they come back.
    _syncDone(done, animate) {
        const cfg = this._view.config?.v;
        this.entry.remove_transition('opacity');
        if (!animate)
            this.entry.opacity = done ? 130 : 255;
        else
            this.entry.ease({opacity: done ? 130 : 255, duration: ms(done ? 280 : 200, cfg), mode: EASE});
    }

    // Fold chevron turns with the section.
    turnChevron(folded) {
        (this._chevronIcon ?? this._twistyIcon)?.ease({rotation_angle_z: folded ? 0 : 90, duration: ms(160, this._view.config?.v), mode: EASE});
    }

    // ---- the caret -------------------------------------------------------------------------------
    // Called before a press reaches the text, so the press can place the caret.
    prepareEdit() {
        this.entry.clutter_text.editable = true;
    }

    focus(at = 'end') {
        const ct = this.entry.clutter_text;
        ct.editable = true;
        ct.grab_key_focus();
        const len = ct.text.length;
        const pos = at === 'start' ? 0 : at === 'end' ? len : Math.max(0, Math.min(len, at));
        ct.set_selection(pos, pos);
        ct.cursor_position = pos;
    }

    get cursor() {
        const ct = this.entry.clutter_text;
        const p = ct.cursor_position;
        return p < 0 ? ct.text.length : p;
    }

    get hasSelection() {
        const ct = this.entry.clutter_text;
        return ct.selection_bound !== ct.cursor_position && ct.selection_bound >= 0;
    }

    // Is the caret on the first (or last) line of the text?
    caretOnFirstLine() {
        const ct = this.entry.clutter_text;
        const [ok, , y] = ct.position_to_coords(this.cursor);
        return !ok || y < 2;
    }

    caretOnLastLine() {
        const ct = this.entry.clutter_text;
        const [ok, , y, lh] = ct.position_to_coords(this.cursor);
        const [okEnd, , yEnd] = ct.position_to_coords(ct.text.length);
        return !ok || !okEnd || y + lh / 2 >= yEnd;
    }

    // Where the caret is on the stage: [x, y, lineHeight]
    caretPosition() {
        const ct = this.entry.clutter_text;
        const [ok, x, y, lh] = ct.position_to_coords(this.cursor);
        const [sx, sy] = ct.get_transformed_position();
        return ok ? [sx + x, sy + y + lh, lh] : [sx, sy + ct.height, ct.height];
    }

    destroy() {
        this.actor.destroy();
        this._view = null;
    }
}

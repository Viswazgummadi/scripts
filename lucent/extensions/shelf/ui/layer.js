// SPDX-License-Identifier: GPL-3.0-or-later
// Where the sidebar lives: one actor spanning the screen, above the windows, hidden until asked for.
// The sidebar itself (ui/column.js) holds the blocks: Notes (ui/panel.js) and the ones under it.
//
// It comes out the way an auto-hiding dock does: push the pointer against the chosen edge of the
// screen (a pressure barrier) and the sidebar slides in; it slides back once the pointer has left
// it for a moment. The keyboard shortcut brings it out too, ready to write in.
//
// Editing ("a session") needs the keyboard, so it holds a modal grab like a menu does: it starts
// when a press lands on text (or a menu opens) and ends with Escape, a click anywhere outside the
// panel, another window taking focus, the overview opening, or the extension stopping. The panel
// leaves when the session ends, and the store then moves each task to the page its day belongs on.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';
import {newId, place} from '../core/blocks.js';
import {EDGES} from '../core/config.js';
import {msToNextDay} from '../core/dates.js';
import {asItems, isList} from '../core/lists.js';
import {TASK_SCOPES, arrive, retarget} from '../core/tasks.js';
import {Calendar} from './calendar.js';
import {Column} from './column.js';
import {Downloads} from './downloads.js';
import {Panel} from './panel.js';
import {Player} from './player.js';
import {Popover} from './popover.js';
import {EASE_IN, SMOOTH, isDark, ms} from './theme.js';

const MARGIN = 12; // between the sidebar and the screen's edge
const SLIDE_EXTRA = 70; // past the edge, so the shadow leaves too
const EDGE_PRESSURE = 100; // px pushed into the edge within EDGE_WINDOW ms
const EDGE_WINDOW = 1000;
const EDGE_POLL = 100; // ms between pointer checks while the panel is out
const EDGE_LEAVE = 450; // ms the pointer stays away before it slides back
const DOUBLE_REACH = 8; // px between the two presses of a double click
const EDGE_REACH = 24; // px around the sidebar that still count as on it

export class Layer {
    constructor({config, store, iface}) {
        this.config = config;
        this.store = store;
        this._iface = iface;
        this.today = new Date();
        this.sessionWidget = null; // the section being written in
        this.shown = false;
        this._byEdge = false; // out because of the edge (not the shortcut)
        this._grab = null;
        this._dayTimer = 0;
        this._barrier = null; // {pressure, barrier, line}
        this._kickId = 0;
        this._pollId = 0;
        this._awaySince = 0;
        this.edge = this._configuredEdge();

        this.actor = new St.Widget({style_class: 'ln-layer', reactive: false, visible: false, x: 0, y: 0,
            name: 'lucent-shelf-layer'});
        Main.layoutManager.uiGroup.add_child(this.actor);
        Main.layoutManager.uiGroup.set_child_above_sibling(this.actor, global.window_group);
        this._syncSize();

        this.column = new Column({layer: this, config});
        this.actor.add_child(this.column.actor);
        this._syncSize();
        this.calendar = new Calendar({layer: this, config, iface});
        this.column.add('calendar', this.calendar.block, width => this.calendar.naturalHeight(width));
        this.panel = new Panel({layer: this, config});
        this.column.add('notes', this.panel.block, width => this.notesOn ? this.panel.naturalHeight(width) : 0);
        this.player = new Player({layer: this, config});
        this.column.add('player', this.player.block, width => this.config.v.player !== false ? this.player.naturalHeight(width) : 0);
        this.downloads = new Downloads({layer: this, config});
        this.column.add('downloads', this.downloads.block, width => this.config.v.downloads !== false ? this.downloads.naturalHeight(width) : 0);
        this.popover = new Popover(this.actor, config);

        // Only reactive actors see events on their way down. The layer is reactive while editing
        // (it then catches clicks outside the panel); otherwise the panel watches its own.
        this.actor.connect('captured-event', (a, event) => this._onCaptured(event));
        this.panel.actor.connect('captured-event', (a, event) => this._grab ? Clutter.EVENT_PROPAGATE : this._onCaptured(event));
        this.actor.connect('queue-relayout', () => this._kickLayout());
        // Escape ends editing even when no text has the caret (the text normally handles it)
        this.actor.connect('key-press-event', (a, event) => {
            if (!this._grab || event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this.endSession({close: false});
            return Clutter.EVENT_STOP;
        });

        Main.layoutManager.connectObject('monitors-changed', () => this._monitorsChanged(), this);
        global.display.connectObject('workareas-changed', () => this._setupEdge(),
            'restacked', () => {
                if (this.shown)
                    this.column.buildGlass();
            }, this);
        Main.overview.connectObject('showing', () => this.endSession(), this);
        St.Settings.get().connectObject('notify::high-contrast', () => this.applyTheme(), this);
        this._iface.connectObject('changed::color-scheme', () => this.applyTheme(), this);

        for (const section of this.panel.sections)
            section.setPage(this.store.page(section.scope));
        // a list made (from the line at the top, the launcher, "note") or read from the file
        this.panel.syncLists(this.store);
        this._storeId = this.store.connect(why => {
            if (why === 'lists' || why === 'loaded')
                this.panel.syncLists(this.store);
            this.calendar.refresh();
        });
        this.applyTheme();
        this._scheduleDay();
        this._setupEdge();
    }

    // An actor changed while hidden can stay marked as needing a layout that never comes, and a
    // layout request stops at the first parent already marked: the panel would keep stale sizes and
    // the glass would show the wrong piece of the screen. So every request that reaches the layer,
    // and every showing of it, is repeated from the top, once per frame.
    _kickLayout() {
        if (this._kickId)
            return;
        const laters = global.compositor.get_laters();
        this._kickId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._kickId = 0;
            Main.layoutManager.uiGroup.queue_relayout();
            return false;
        });
    }

    // ---- geometry -------------------------------------------------------------------------------
    // The Notes block can be turned off (config "notes": false): the other blocks stay.
    get notesOn() {
        return this.config.v.notes !== false;
    }

    get scale() {
        return global.display.get_monitor_scale(Main.layoutManager.primaryIndex) || 1;
    }

    monitor() {
        return Main.layoutManager.primaryMonitor;
    }

    // The rectangle the sidebar may use: the work area below the top bar, a margin inside it.
    room() {
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        // below the top bar even if its space is not yet taken out of the work area (at login)
        const bar = Main.layoutManager.panelBox;
        const top = Math.max(wa.y, bar.visible ? bar.y + bar.height : 0);
        return {x: wa.x + MARGIN, y: top + MARGIN, width: wa.width - 2 * MARGIN, height: wa.y + wa.height - top - 2 * MARGIN};
    }

    _syncSize() {
        this.actor.set_size(global.stage.width, global.stage.height);
        this.column?.actor.set_size(global.stage.width, global.stage.height);
    }

    // Something drawn over the panel for a moment (a block being dragged).
    overlay(actor) {
        this.actor.add_child(actor);
        this.actor.set_child_below_sibling(actor, this.popover.actor);
    }

    // Blocks sent to another page (the / menu's "Move to"). A task takes that page's day (see
    // tasks.retarget) and goes where the page keeps such tasks.
    moveBlocks(taken, scope) {
        const page = this.store.page(scope);
        const today = new Date();
        let moving = taken.map((b, k) => ({...b, id: newId(),
            text: k === 0 && b.type === 'todo' ? retarget(b.text, scope, today) : b.text}));
        if (isList(scope))
            moving = asItems(moving); // a list holds bullets
        // (a list has no days: retarget dropped the task's)
        const add = () => page.change(blocks => TASK_SCOPES.includes(scope)
            ? arrive(blocks, moving, scope, today) : place(blocks, moving, blocks.length));
        if (page.loaded) {
            add();
            return;
        }
        const id = page.connect(why => {
            if (why !== 'reload')
                return;
            page.disconnect(id);
            add();
        });
    }

    // ---- look ---------------------------------------------------------------------------------
    applyTheme() {
        const dark = isDark(this.config.v, this._iface);
        this.actor.set_style_class_name(`ln-layer ${dark ? 'ln-dark' : 'ln-light'}`);
        this.column.applyTheme(dark);
    }

    configChanged() {
        if (!this.notesOn && this.editing)
            this.endSession({close: false});
        this.applyTheme();
        this._useEdge(this._configuredEdge());
        this.player.configChanged();
        this.downloads.configChanged();
        this.calendar.configChanged();
        this.column.queueResize();
    }

    _monitorsChanged() {
        this.endSession();
        this._syncSize();
        this._setupEdge();
    }

    // ---- days ---------------------------------------------------------------------------------
    _scheduleDay() {
        if (this._dayTimer)
            GLib.source_remove(this._dayTimer);
        this._dayTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, msToNextDay(new Date()) + 1500, () => {
            this._dayTimer = 0;
            this._newDay();
            this._scheduleDay();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Called at midnight, and whenever editing starts (the timer may have slept through a suspend).
    _newDay() {
        const now = new Date();
        const turned = now.toDateString() !== this.today.toDateString();
        this.today = now;
        if (!turned)
            return;
        this.store.roll(now);
        for (const section of this.panel.sections)
            section.contentChanged();
        this.calendar.refresh();
    }

    // Show a task just added: scroll the panel to it.
    revealTask(scope, id) {
        const section = this.panel.sections.find(s => s.scope === scope);
        const row = section?.view.rowFor(id);
        if (row)
            this.panel.scrollTo(row.actor);
    }

    // ---- editing sessions -------------------------------------------------------------------------
    _sectionOf(actor) {
        for (let a = actor; a && a !== this.actor; a = a.get_parent()) {
            if (a._lnSection)
                return a._lnSection;
        }
        return null;
    }

    _onCaptured(event) {
        const type = event.type();
        if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;
        // GNOME 51: the actor an event is for comes from the stage (event.get_source() is gone)
        const source = global.stage.get_event_actor?.(event) ?? event.get_source?.();
        if (this.popover.isOpen && this.popover.actor.contains(source))
            return Clutter.EVENT_PROPAGATE;
        // the calendar's line for a new event: writing goes on there
        if (this.calendar.line.contains(source))
            return Clutter.EVENT_PROPAGATE;
        // a press off the notes ends the writing; on another block (the player) it then does
        // what it is for
        if (this._grab && !this.panel.actor.contains(source)) {
            const onBlock = this.column.contains(source);
            this.endSession({close: false});
            return onBlock ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
        }
        if (this._grab && this.popover.isOpen)
            this.popover.close();
        // the line at the top is always ready to type in: one press is enough
        if (this.panel.addBar.actor.contains(source)) {
            this.beginSession(null);
            if (!(source instanceof Clutter.Text))
                this.panel.addBar.focus();
            return Clutter.EVENT_PROPAGATE;
        }
        // buttons (ticking, folding, +), the grips and the scroll bar work in both modes
        let row = null;
        for (let a = source; a && a !== this.panel.actor; a = a.get_parent()) {
            if (a instanceof St.Button || a instanceof St.ScrollBar || a._lnNoSession)
                return Clutter.EVENT_PROPAGATE;
            row ??= a._lnRow ?? null;
        }
        if (!this.panel.actor.contains(source))
            return Clutter.EVENT_PROPAGATE;
        const [, y] = event.get_coords();
        const section = this._sectionOf(source) ?? this.panel.sections.find(s => s.view === this.panel.viewAt(y));
        const double = this._isDouble(event);
        const text = row && row.block?.type !== 'divider' ? row : null;

        // viewing: a double click starts editing, a single one on a to-do ticks it (once the
        // double click's time is up, so the first half of a double click ticks nothing). No
        // press reaches the text.
        if (!this._grab) {
            this._cancelTick();
            if (!double && text?.block?.type === 'todo' && section?.page?.loaded && this._isPrimary(event))
                this._tickLater(section, text);
            if (double && section?.page?.loaded) {
                this.beginSession(section);
                if (text)
                    text.focus('end');
                else
                    section.view.quickAdd();
            }
            return Clutter.EVENT_STOP;
        }
        if (text) {
            // a press on the text places the caret; on the row around it, puts it at the end
            if (source instanceof Clutter.Text)
                text.prepareEdit();
            this.beginSession(section);
            if (source instanceof Clutter.Text)
                return Clutter.EVENT_PROPAGATE;
            text.focus('end');
            return Clutter.EVENT_STOP;
        }
        if (double && section?.page?.loaded) {
            section.view.quickAdd();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _isPrimary(event) {
        return event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() === Clutter.BUTTON_PRIMARY;
    }

    _doubleClickMs() {
        this._mouse ??= new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.mouse'});
        return this._mouse.get_int('double-click');
    }

    // Tick (or untick) the to-do on `row` unless a second press comes first.
    _tickLater(section, row) {
        const id = row.id;
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._doubleClickMs(), () => {
            this._tickId = 0;
            // the page may have changed meanwhile: tick only the same to-do, still on screen
            if (!this._grab && row.id === id && row.block?.type === 'todo' && section.view.rowFor(id) === row)
                section.view.onToggle(row);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelTick() {
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
    }

    // Is this press the second of two quick ones in the same place?
    _isDouble(event) {
        const last = this._lastPress;
        this._lastPress = null;
        if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() !== Clutter.BUTTON_PRIMARY)
            return false;
        const [x, y] = event.get_coords();
        const time = event.get_time();
        if (last && time - last.time <= this._doubleClickMs() && Math.hypot(x - last.x, y - last.y) <= DOUBLE_REACH)
            return true;
        this._lastPress = {x, y, time};
        return false;
    }

    beginSession(section) {
        this._cancelTick();
        this._newDay();
        // writing in a folded list opens it
        if (section?.folded)
            section.toggleFold();
        if (section && section !== this.sessionWidget) {
            const previous = this.sessionWidget;
            this.sessionWidget = section;
            if (previous && this._grab)
                previous.sessionEnded();
            previous?.syncShown();
            section.syncShown();
        }
        if (this._grab)
            return;
        // writing keeps the panel out, however it came
        this._byEdge = false;
        this._stopPoll();
        // pushModal moves the keyboard focus to the layer: give it back to the text that had it
        const focus = global.stage.get_key_focus();
        this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.NORMAL});
        if (focus && focus !== this.actor && this.actor.contains(focus))
            global.stage.set_key_focus(focus);
        this.actor.reactive = true;
        for (const s of this.panel.sections) {
            if (s.page)
                this.store.setBusy(s.page, true);
        }
        for (const s of this.panel.sections)
            s.view.syncMode();
        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            if (global.display.focus_window)
                this.endSession();
        });
    }

    rowFocused(section) {
        if (!this._grab || section !== this.sessionWidget)
            this.beginSession(section);
    }

    get editing() {
        return Boolean(this._grab);
    }

    // Back to viewing. The panel is put away too, unless `close` is false: then it stays while
    // the pointer is on it.
    endSession({close = true} = {}) {
        if (this._ending)
            return;
        this._ending = true;
        try {
            this.popover.close();
            if (this._focusWindowId) {
                global.display.disconnect(this._focusWindowId);
                this._focusWindowId = 0;
            }
            if (this._grab) {
                const grab = this._grab;
                this._grab = null;
                try {
                    Main.popModal(grab);
                } catch (e) {
                    console.warn(`[lucent-shelf] ${e.message}`);
                }
            }
            this.actor.reactive = false;
            const focus = global.stage.get_key_focus();
            if (focus && this.actor.contains(focus))
                global.stage.set_key_focus(null);
            this.sessionWidget = null;
            for (const s of this.panel.sections) {
                s.sessionEnded();
                if (s.page)
                    this.store.setBusy(s.page, false);
            }
            // what was written may name a day: tasks go to their pages now
            this.store.settle();
            for (const s of this.panel.sections) {
                s.view.syncMode();
                s.syncShown();
            }
            if (close) {
                this._hide();
            } else if (this.shown) {
                this._byEdge = true;
                this._awaySince = 0;
                this._startPoll();
            }
        } finally {
            this._ending = false;
        }
    }

    // ---- in and out -------------------------------------------------------------------------------
    // The shortcut: out, with the caret in the line at the top; once more puts it away.
    togglePeek() {
        if (!this.notesOn) {
            // nothing to write in: the shortcut only brings the sidebar out and puts it away
            if (this.shown) {
                this._hide();
            } else if (!Main.overview.visible) {
                this._show();
                this._byEdge = false;
            }
            return;
        }
        if (this.shown && this.editing) {
            this.endSession();
            return;
        }
        this.present();
    }

    // Out and ready to write (a reminder or the top bar asked for it).
    present() {
        if (!this.notesOn) {
            if (!this.shown)
                this.togglePeek();
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        if (!this.shown)
            this._show();
        this.beginSession(null);
        this.panel.addBar.focus();
    }

    _show() {
        const a = this.column.actor;
        const leaving = this.actor.visible; // caught on its way out: turn round from where it is
        a.remove_all_transitions();
        this.shown = true;
        this.actor.show();
        this.downloads.active = true; // read the folder before the column is placed
        this.calendar.active = true;
        if (!leaving) {
            this.panel.scrollToTop();
            this.column.place();
            a.set({...this.column.away(SLIDE_EXTRA), opacity: 0});
        }
        this.column.buildGlass();
        this.player.active = true;
        this._kickLayout();
        a.ease({translation_x: 0, translation_y: 0, opacity: 255, duration: ms(320, this.config.v), mode: SMOOTH});
    }

    _hide() {
        if (!this.shown)
            return;
        this.shown = false;
        this._byEdge = false;
        this._stopPoll();
        this.column.actor.ease({...this.column.away(SLIDE_EXTRA), opacity: 0, duration: ms(260, this.config.v), mode: EASE_IN,
            onStopped: () => {
                if (this.shown || !this.actor)
                    return;
                this.actor.hide();
                this.column.teardownGlass();
                this.player.active = false;
                this.downloads.active = false;
                this.calendar.active = false;
            }});
    }

    // ---- the edge ---------------------------------------------------------------------------------
    _configuredEdge() {
        return EDGES.includes(this.config.v.edge) ? this.config.v.edge : 'right';
    }

    _useEdge(edge) {
        if (edge === this.edge)
            return;
        this.edge = edge;
        this._setupEdge();
        if (!this.shown)
            return;
        // out already: come in again from the new side
        const a = this.column.actor;
        a.remove_all_transitions();
        this.column.place();
        a.set({...this.column.away(SLIDE_EXTRA), opacity: 0});
        a.ease({translation_x: 0, translation_y: 0, opacity: 255, duration: ms(320, this.config.v), mode: SMOOTH});
    }

    // A barrier along the chosen side of the primary monitor, below the top bar; none when another
    // monitor continues the screen there (the pointer must be free to cross to it).
    _setupEdge() {
        this._teardownEdge();
        const mon = this.monitor();
        if (!mon)
            return;
        const {edge} = this;
        const right = mon.x + mon.width, bottom = mon.y + mon.height;
        const overlapsY = m => m.y < bottom && m.y + m.height > mon.y;
        const beyond = edge === 'left'
            ? m => m.x + m.width === mon.x && overlapsY(m)
            : m => m.x === right && overlapsY(m);
        if (Main.layoutManager.monitors.some(m => m !== mon && beyond(m)))
            return;
        const bar = Main.layoutManager.panelBox;
        const top = mon.y + (bar.visible ? bar.height : 0);
        const [line, directions] = edge === 'left'
            ? [{x1: mon.x, y1: top, x2: mon.x, y2: bottom}, Meta.BarrierDirection.POSITIVE_X]
            : [{x1: right, y1: top, x2: right, y2: bottom}, Meta.BarrierDirection.NEGATIVE_X];
        const pressure = new PressureBarrier(EDGE_PRESSURE, EDGE_WINDOW, Shell.ActionMode.NORMAL);
        // not while a button is held (a window being dragged to the edge to tile it), nor over a
        // full-screen window (a video, a game)
        pressure.setEventFilter(() => {
            const [, , mods] = global.get_pointer();
            return Boolean(mods & Clutter.ModifierType.BUTTON1_MASK) || Boolean(mon.inFullscreen);
        });
        const barrier = new Meta.Barrier({backend: global.backend, ...line, directions});
        pressure.addBarrier(barrier);
        pressure.connect('trigger', () => this.edgeTriggered());
        this._barrier = {pressure, barrier, line};
    }

    _teardownEdge() {
        if (!this._barrier)
            return;
        const {pressure, barrier} = this._barrier;
        this._barrier = null;
        pressure.removeBarrier(barrier);
        pressure.destroy();
        barrier.destroy();
    }

    edgeTriggered() {
        if (this.shown || Main.overview.visible)
            return;
        this._show();
        this._byEdge = true;
        this._startPoll();
    }

    _startPoll() {
        this._stopPoll();
        this._awaySince = 0;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EDGE_POLL, () => {
            if (this._byEdge && this._pointerAway()) {
                this._pollId = 0;
                this.endSession();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPoll() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
    }

    // Has the pointer been off the sidebar (and off its edge) long enough? Never while a button is
    // held (the scroll bar being dragged).
    _pointerAway() {
        const [px, py, mods] = global.get_pointer();
        const a = this.column.bounds ?? {x: 0, y: 0, width: 0, height: 0};
        const mon = this.monitor();
        const {edge} = this;
        // every block, stretched to the edge so the strip between them counts
        const x1 = edge === 'left' ? mon.x : a.x - EDGE_REACH;
        const x2 = edge === 'right' ? mon.x + mon.width : a.x + a.width + EDGE_REACH;
        const y1 = a.y - EDGE_REACH;
        const y2 = a.y + a.height + EDGE_REACH;
        const onPanel = px >= x1 && px <= x2 && py >= y1 && py <= y2;
        const line = this._barrier?.line;
        const onEdge = Boolean(line) && px >= line.x1 - 2 && px <= line.x2 + 2 && py >= line.y1 - 2 && py <= line.y2 + 2;
        if (onPanel || onEdge || Boolean(mods & Clutter.ModifierType.BUTTON1_MASK)) {
            this._awaySince = 0;
            return false;
        }
        const now = GLib.get_monotonic_time() / 1000;
        this._awaySince ||= now;
        return now - this._awaySince >= EDGE_LEAVE;
    }

    // For the development probe: what is on screen, without looking.
    devState() {
        const focus = global.stage.get_key_focus();
        const a = this.panel.actor;
        return {
            editing: this.editing, shown: this.shown, byEdge: this._byEdge, edge: this.edge,
            barrier: this._barrier?.line ?? null, visible: this.actor.visible,
            focus: focus ? `${focus.constructor.name}:${focus.text ?? ''}` : null,
            addBar: this.panel.addBar.text, addBarFocused: this.panel.addBar.focused,
            popover: this.popover.isOpen ? this.popover.count : 0,
            rect: [a.x, a.y, a.width, a.height, a.translation_x, a.translation_y, a.opacity].map(Math.round),
            column: this.column.blocks.map(b => [b.actor.visible, b.actor.x, b.actor.y, b.actor.width, b.actor.height,
                b.actor.opacity].map(v => typeof v === 'number' ? Math.round(v) : v)),
            calendar: this.calendar.devState(),
            player: this.player.devState(),
            downloads: this.downloads.devState(),
            slide: [this.column.actor.translation_x, this.column.actor.opacity].map(Math.round),
            scroll: this.panel.scrollState,
            sections: this.panel.sections.map(s => ({
                page: s.scope, shown: s.actor.visible,
                blocks: (s.page?.blocks ?? []).map(b => `${b.type}${b.done ? '+' : ''}${b.folded ? '>' : ''}:${b.text}`),
                rows: s.view.rows.filter(r => r.actor.mapped).map(r => {
                    const [x, y] = r.entry.get_transformed_position();
                    const cursor = [r.actor, r.entry, r.entry.clutter_text].map(c => c.cursor_type).join('/');
                    return [Math.round(x), Math.round(y), Math.round(r.entry.width), Math.round(r.entry.height), r.text.slice(0, 24), cursor];
                }),
            })),
        };
    }

    // ---- the end ------------------------------------------------------------------------------
    destroy() {
        this._cancelTick();
        this.endSession();
        if (this._storeId)
            this.store.disconnect(this._storeId);
        this._storeId = 0;
        this._stopPoll();
        this._teardownEdge();
        if (this._dayTimer)
            GLib.source_remove(this._dayTimer);
        this._dayTimer = 0;
        if (this._kickId)
            global.compositor.get_laters().remove(this._kickId);
        this._kickId = 0;
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._iface.disconnectObject(this);
        this.column.actor.remove_all_transitions();
        this.calendar.destroy();
        this.panel.destroy();
        this.player.destroy();
        this.downloads.destroy();
        this.column.destroy();
        this.popover.destroy();
        this.actor.destroy();
        this.actor = null;
    }
}


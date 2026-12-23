// SPDX-License-Identifier: GPL-3.0-or-later
// The Calendar block, at the top of the sidebar: a month, and what is on the day picked.
//
//   ╭────────────────────────────────────────╮
//   │ December 2026                     ‹  › │  the title goes back to today; scrolling turns months
//   │  M    T    W    T    F    S    S       │
//   │ ...  22  (23)  24   25   26   27  ...  │  today filled; a short line under a day with something on
//   │ ────────────────────────────────────── │
//   │ Today                  Nothing planned │  click it: the day opens in Google Calendar
//   │ ▎Stand-up                        09:30 │  the day's events, then the Shelf's tasks for it
//   │ +  Add event: 3-4pm review            │  a line for a new event (ui/eventline.js)
//   ╰────────────────────────────────────────╯
//
// Events come from the calendars GNOME knows (Settings, Online Accounts; the Calendar app), read
// through GNOME Shell's own calendar service, only while this block is on.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {DBusEventSource} from 'resource:///org/gnome/shell/ui/calendar.js';
import {addDays, dayKey, startOfDay} from '../core/dates.js';
import {calendarPlace, webAppCommand} from '../core/links.js';
import {WEEKS, dayTitle, eventTime, monthGrid, monthTitle, shiftMonth, weekLetters} from '../core/month.js';
import {GlassBlock} from './block.js';
import {EventLine} from './eventline.js';
import {icon} from './theme.js';

export const RADIUS = 28;
const MAX_ROWS = 4;

const row = (styleClass, homogeneous = false) => {
    const box = new St.BoxLayout({style_class: styleClass, x_expand: true});
    box.layout_manager.homogeneous = homogeneous;
    return box;
};

export class Calendar {
    constructor({layer, config, iface}) {
        this._layer = layer;
        this._config = config;
        this._iface = iface;
        this._active = false;
        this._source = null;
        this._scroll = 0;
        this._today = startOfDay(new Date());
        this._picked = this._today;
        this._month = shiftMonth(this._today, 0);

        this._box = new St.BoxLayout({style_class: 'ln-cal', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, reactive: true});
        this._buildHead();
        this._buildDays();
        this._box.add_child(new St.Widget({style_class: 'ln-cal-divider', x_expand: true}));
        this._buildAgenda();
        this.line = new EventLine({
            day: () => this._picked,
            h12: () => this._iface.get_string('clock-format') === '12h',
            online: () => this._config.v.calendarApp !== 'system',
            write: () => this._layer.beginSession(null),
            resized: () => this._layer.column.queueResize(),
        });
        this._box.add_child(this.line.actor);
        this._box.connect('scroll-event', (a, event) => this._onScroll(event));

        this.block = new GlassBlock({content: this._box, radius: RADIUS, styleClass: 'ln-cal-block', config,
            column: layer.column});
        this.actor = this.block.actor;
        this._iface.connectObject('changed::clock-format', () => this._sync(), this);
        this._sync();
    }

    get on() {
        return this._config.v.calendar !== false;
    }

    naturalHeight(width) {
        return this.on ? this.block.content.get_preferred_height(width)[1] : 0;
    }

    // ---- the parts --------------------------------------------------------------------------------
    _buildHead() {
        const head = row('ln-cal-head');
        this._title = new St.Button({style_class: 'ln-cal-title', can_focus: true, x_expand: true,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER});
        this._title.connect('clicked', () => this._toToday());
        head.add_child(this._title);
        for (const [name, by, says] of [['go-previous-symbolic', -1, 'Previous month'], ['go-next-symbolic', 1, 'Next month']]) {
            const b = new St.Button({style_class: 'ln-cal-turn', can_focus: true, accessible_name: says,
                y_align: Clutter.ActorAlign.CENTER, child: icon(name, 14)});
            b.connect('clicked', () => this._turn(by));
            head.add_child(b);
        }
        this._box.add_child(head);
    }

    _buildDays() {
        const cell = child => new St.Bin({x_expand: true, child});
        const letters = row('ln-cal-letters', true);
        this._letters = Array.from({length: 7}, () => {
            const l = new St.Label({style_class: 'ln-cal-letter', x_align: Clutter.ActorAlign.CENTER});
            letters.add_child(cell(l));
            return l;
        });
        this._box.add_child(letters);
        this._days = [];
        for (let w = 0; w < WEEKS; w++) {
            const week = row('ln-cal-week', true);
            for (let d = 0; d < 7; d++) {
                const face = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
                const number = new St.Label({x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
                const mark = new St.Widget({style_class: 'ln-cal-mark', x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END});
                face.add_child(number);
                face.add_child(mark);
                const button = new St.Button({style_class: 'ln-cal-day', can_focus: true, child: face,
                    x_align: Clutter.ActorAlign.CENTER});
                const day = {button, number, mark, date: null};
                button.connect('clicked', () => this._pick(day.date));
                week.add_child(cell(button));
                this._days.push(day);
            }
            this._box.add_child(week);
        }
    }

    _buildAgenda() {
        const line = row('ln-cal-line');
        this._dayName = new St.Label({style_class: 'ln-cal-dayname', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._detail = new St.Label({style_class: 'ln-cal-detail', y_align: Clutter.ActorAlign.CENTER});
        line.add_child(this._dayName);
        line.add_child(this._detail);
        this._rows = new St.BoxLayout({style_class: 'ln-cal-rows', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const both = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        both.add_child(line);
        both.add_child(this._rows);
        this._agenda = new St.Button({style_class: 'ln-cal-agenda', can_focus: true, x_expand: true, child: both});
        this._agenda.connect('clicked', () => this._openApp());
        this._box.add_child(this._agenda);
    }

    // ---- moving about -----------------------------------------------------------------------------
    _toToday() {
        this._today = startOfDay(new Date());
        this._picked = this._today;
        this._month = shiftMonth(this._today, 0);
        this._sync();
    }

    _turn(by) {
        this._month = shiftMonth(this._month, by);
        // the day picked is always on the page (only its days are read): today, or else the 1st
        this._picked = dayKey(shiftMonth(this._today, 0)) === dayKey(this._month) ? this._today : this._month;
        this._sync();
    }

    _pick(date) {
        this._picked = date;
        this._month = shiftMonth(date, 0); // a day of the month before or after turns to it
        this._sync();
    }

    _onScroll(event) {
        let by = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP: by = -1; break;
        case Clutter.ScrollDirection.DOWN: by = 1; break;
        case Clutter.ScrollDirection.SMOOTH: {
            // a touchpad sends many small steps: a month for each full one
            this._scroll += event.get_scroll_delta()[1];
            if (Math.abs(this._scroll) >= 1) {
                by = Math.sign(this._scroll);
                this._scroll = 0;
            }
            break;
        }
        }
        if (by)
            this._turn(by);
        return Clutter.EVENT_STOP;
    }

    // The day picked, in the calendar chosen (calendarApp): in its web app when that is installed, else
    // in the browser. "system" is the default calendar app.
    _openApp() {
        const context = global.create_app_launch_context(0, -1);
        const place = calendarPlace(this._config.v.calendarApp, this._picked);
        try {
            if (place) {
                const app = Gio.AppInfo.get_all().find(a => a.get_name() === place.name);
                const command = webAppCommand(app?.get_commandline(), place.url);
                if (command)
                    Gio.AppInfo.create_from_commandline(command, place.name, Gio.AppInfoCreateFlags.NONE).launch([], context);
                else
                    Gio.AppInfo.launch_default_for_uri(place.url, context);
            } else {
                const app = Gio.AppInfo.get_default_for_type('text/calendar', false);
                if (!app)
                    return;
                app.launch([], context);
            }
            this._layer.endSession();
        } catch (e) {
            console.warn(`[lucent-shelf] cannot open the calendar: ${e.message}`);
        }
    }

    // ---- what is on ---------------------------------------------------------------------------------
    // {time, title} for everything on `day`: the calendars' events, then the Shelf's open tasks
    // (only while its notes are on).
    _itemsOn(day, tasks) {
        const h12 = this._iface.get_string('clock-format') === '12h';
        const events = this._source?.getEvents(day, addDays(day, 1)) ?? [];
        return [
            ...events.map(e => ({time: eventTime(e, day, h12), title: e.summary || 'Untitled event'})),
            ...(tasks.get(dayKey(day)) ?? []).map(t => ({time: t.time ?? '', title: t.title, task: true})),
        ];
    }

    _tasks() {
        const byDay = new Map();
        if (!this._layer.notesOn)
            return byDay;
        for (const item of this._layer.store.agenda()) {
            if (item.date)
                byDay.set(item.date, [...byDay.get(item.date) ?? [], item]);
        }
        return byDay;
    }

    _sync() {
        const weekStart = Shell.util_get_week_start();
        const grid = monthGrid(this._month, weekStart);
        this._source?.requestRange(grid[0], addDays(grid.at(-1), 1));
        const tasks = this._tasks();
        this._title.label = monthTitle(this._month);
        weekLetters(weekStart).forEach((l, i) => (this._letters[i].text = l));
        const today = dayKey(this._today), picked = dayKey(this._picked);
        grid.forEach((date, i) => {
            const day = this._days[i], key = dayKey(date);
            const busy = this._itemsOn(date, tasks).length > 0;
            day.date = date;
            day.number.text = String(date.getDate());
            day.mark.opacity = busy ? 255 : 0;
            day.button.accessible_name = `${dayTitle(date, this._today)}${busy ? ', something planned' : ''}`;
            for (const [name, on] of [['ln-cal-other', date.getMonth() !== this._month.getMonth()],
                ['ln-cal-weekend', date.getDay() % 6 === 0], ['ln-cal-today', key === today],
                ['ln-cal-picked', key === picked && key !== today]])
                day.button[on ? 'add_style_class_name' : 'remove_style_class_name'](name);
        });
        this._syncAgenda(this._itemsOn(this._picked, tasks));
        this.line.sync();
    }

    _syncAgenda(items) {
        this._dayName.text = dayTitle(this._picked, this._today);
        const more = items.length - MAX_ROWS;
        this._detail.text = !items.length ? 'Nothing planned' : more > 0 ? `${more} more` : '';
        this._rows.destroy_all_children();
        for (const item of items.slice(0, MAX_ROWS)) {
            const line = row('ln-cal-item');
            line.add_child(new St.Widget({style_class: `ln-cal-bar${item.task ? ' ln-cal-bar-task' : ''}`}));
            line.add_child(new St.Label({style_class: 'ln-cal-name', text: item.title, x_expand: true,
                y_align: Clutter.ActorAlign.CENTER}));
            line.add_child(new St.Label({style_class: 'ln-cal-time', text: item.time, y_align: Clutter.ActorAlign.CENTER}));
            this._rows.add_child(line);
        }
        this._rows.visible = items.length > 0;
        this._agenda.accessible_name = `${this._dayName.text}: ${items.map(i => `${i.title} ${i.time}`.trim()).join(', ') || 'nothing planned'}`;
        this._layer.column.queueResize();
    }

    // ---- in and out -----------------------------------------------------------------------------------
    // The sidebar comes out (always on today) or has gone.
    set active(on) {
        this._active = on;
        this.configChanged();
        if (on && this.on)
            this._toToday();
    }

    // The block was turned on or off, or the notes were (their tasks show here).
    configChanged() {
        if (!this.on) {
            this._dropSource();
        } else if (this._active) {
            if (!this._source) {
                this._source = new DBusEventSource();
                this._source.connectObject('changed', () => this._active && this._sync(), this);
            }
            this._sync();
        }
    }

    // Midnight passed, or the tasks changed.
    refresh() {
        if (!this._active || !this.on)
            return;
        const now = startOfDay(new Date());
        if (dayKey(now) !== dayKey(this._today))
            this._toToday();
        else
            this._sync();
    }

    _dropSource() {
        this._source?.disconnectObject(this);
        this._source?.destroy();
        this._source = null;
    }

    devState() {
        return {on: this.on, active: this._active, source: Boolean(this._source), calendars: this._source?.hasCalendars ?? false,
            line: this.line.state, month: this._title.label, day: this._dayName.text, detail: this._detail.text,
            rows: this._rows.get_children().map(r => r.get_children().slice(1).map(l => l.text).join(' | ')),
            marked: this._days.filter(d => d.mark.opacity).map(d => dayKey(d.date))};
    }

    // For the development probe: {turn: n} | {pick: 'YYYY-MM-DD' on the page} | {add: 'an event'}
    dev({turn, pick, add}) {
        if (turn)
            this._turn(turn);
        const day = pick && this._days.find(d => dayKey(d.date) === pick);
        if (day)
            this._pick(day.date);
        if (add)
            this.line.dev(add);
    }

    destroy() {
        this._active = false;
        this.line.destroy();
        this._dropSource();
        this._iface.disconnectObject(this);
        this.block.destroy();
        this.actor = null;
        this._layer = null;
    }
}

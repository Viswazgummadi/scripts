// SPDX-License-Identifier: GPL-3.0-or-later
// The notes come to you, so they work without opening the panel:
//
//   - once a day (at the first login, or when the day turns while logged in) a summary of what is
//     overdue, due today, and coming up with a heads-up ("^2d");
//   - a task with a time ("@fri 10:00") notifies at that time, and at its heads-up ("^30m") before,
//     with buttons: Done, +1 hour, Tomorrow.
//
// What was sent is remembered in ~/.local/state/lucent-shelf/state.json, so locking the screen
// (which stops and restarts extensions) or logging in again sends nothing twice. A reminder missed by
// more than LATE_MS (the machine was asleep or off) is not sent late: the summary covers it.
//
// It also keeps ~/.cache/lucent-shelf/agenda.json, a small summary of today that the lock screen
// can show without the extension running there.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {dayKey} from '../core/dates.js';
import {chipOf, digestOf, longDay, reminderTimes} from '../core/tasks.js';

const STATE_DIR = GLib.build_filenamev([GLib.get_user_state_dir(), 'lucent-shelf']);
const STATE_FILE = GLib.build_filenamev([STATE_DIR, 'state.json']);
const AGENDA_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-shelf']);
const AGENDA_FILE = GLib.build_filenamev([AGENDA_DIR, 'agenda.json']);

const LATE_MS = 2 * 3600e3;
const MAX_WAIT_MS = 6 * 3600e3; // look again at least this often (a suspend stretches timers)
const QUIET_MS = 700; // after a burst of changes, look once
const DIGEST_LINES = 8;
const KEEP_FIRED_DAYS = 3;

function readJson(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        return data && typeof data === 'object' ? data : {};
    } catch {
        return {};
    }
}

function writeJson(dir, path, data) {
    try {
        GLib.mkdir_with_parents(dir, 0o700);
        Gio.File.new_for_path(path).replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(`${JSON.stringify(data)}\n`)),
            null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                try {
                    f.replace_contents_finish(res);
                } catch (e) {
                    console.warn(`[lucent-shelf] ${path}: ${e.message}`);
                }
            });
    } catch (e) {
        console.warn(`[lucent-shelf] ${path}: ${e.message}`);
    }
}

export class Reminders {
    constructor({store, config, layer}) {
        this._store = store;
        this._config = config;
        this._layer = layer;
        this._timer = 0;
        this._quiet = 0;
        this._source = null;
        this._agendaText = null;
        const state = readJson(STATE_FILE);
        this._state = {digest: state.digest ?? null, fired: state.fired && typeof state.fired === 'object' ? state.fired : {}};
        this._storeId = store.connect(why => this._onStore(why));
        if (store.loaded)
            this._onStore('loaded');
    }

    _onStore(why) {
        if (why === 'loaded' || why === 'day')
            this._maybeDigest();
        this.refresh();
    }

    // Look again soon (the tasks or the settings changed).
    refresh() {
        if (this._quiet)
            GLib.source_remove(this._quiet);
        this._quiet = GLib.timeout_add(GLib.PRIORITY_DEFAULT, QUIET_MS, () => {
            this._quiet = 0;
            this._tick();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveState() {
        writeJson(STATE_DIR, STATE_FILE, this._state);
    }

    // Send what is due, keep the lock screen's summary, and wake up for the next reminder.
    _tick() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        if (!this._store.loaded)
            return;
        const now = new Date();
        const items = this._store.agenda(now);
        const times = reminderTimes(items);
        this._send(times, now);
        this._writeAgenda(items, now);
        const next = times.find(r => r.at > now && !this._state.fired[r.key]);
        const wait = Math.min(MAX_WAIT_MS, next ? next.at - now : MAX_WAIT_MS);
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1000, wait + 250), () => {
            this._timer = 0;
            this._maybeDigest(); // the day may have turned while asleep
            this._tick();
            return GLib.SOURCE_REMOVE;
        });
    }

    _send(times, now) {
        const on = this._config.v.reminders !== false && this._config.v.notes !== false;
        let changed = false;
        for (const r of times) {
            if (r.at > now || this._state.fired[r.key])
                continue;
            this._state.fired[r.key] = dayKey(now);
            changed = true;
            if (on && now - r.at <= LATE_MS)
                this._notifyTask(r);
        }
        const oldest = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_FIRED_DAYS));
        for (const [key, day] of Object.entries(this._state.fired)) {
            if (day < oldest) {
                delete this._state.fired[key];
                changed = true;
            }
        }
        if (changed)
            this._saveState();
    }

    // ---- notifications ----------------------------------------------------------------------------
    _getSource() {
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'Notes', iconName: 'object-select-symbolic'});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        return this._source;
    }

    // Run `fn(id)` on the task a notification was about, if it is still there.
    _act(title, fn) {
        const id = this._store?.findByTitle(title);
        if (id)
            fn(id);
    }

    _notifyTask(r) {
        const {item, kind} = r;
        const now = new Date();
        const day = item.plan.date;
        const when = dayKey(day) === dayKey(now) ? item.time : `${longDay(day, now)}, ${item.time}`;
        const source = this._getSource();
        const notification = new MessageTray.Notification({
            source,
            title: kind === 'due' ? item.title : `Coming up: ${item.title}`,
            body: kind === 'due' ? `Now · ${item.time}` : `At ${when}`,
            urgency: kind === 'due' ? MessageTray.Urgency.HIGH : MessageTray.Urgency.NORMAL,
        });
        notification.addAction('Done', () => this._act(item.title, id => this._store.done(id)));
        notification.addAction('+1 hour', () => this._act(item.title, id => this._store.snooze(id, 'hour')));
        notification.addAction('Tomorrow', () => this._act(item.title, id => this._store.snooze(id, 'tomorrow')));
        notification.connect('activated', () => this._layer?.present());
        source.addNotification(notification);
    }

    // The day's summary, once a day.
    _maybeDigest() {
        if (!this._store.loaded || this._config.v.digest === false || this._config.v.notes === false)
            return;
        const now = new Date();
        const key = dayKey(now);
        if (this._state.digest === key)
            return;
        this._state.digest = key;
        this._saveState();
        const d = digestOf(this._store.agenda(now), now);
        const lines = [
            ...d.overdue.map(i => `Overdue · ${i.title} (${chipOf(i.plan, now, 'overdue')?.text ?? ''})`),
            ...d.today.map(i => `${i.time ? `${i.time} · ` : ''}${i.title}`),
            ...d.soon.map(({item, days}) => `In ${days === 1 ? '1 day' : `${days} days`} · ${item.title}`),
        ];
        if (!lines.length)
            return;
        const parts = [];
        if (d.today.length)
            parts.push(`${d.today.length} today`);
        if (d.overdue.length)
            parts.push(`${d.overdue.length} overdue`);
        if (d.soon.length)
            parts.push(`${d.soon.length} coming up`);
        const shown = lines.slice(0, DIGEST_LINES);
        if (lines.length > shown.length)
            shown.push(`and ${lines.length - shown.length} more`);
        const source = this._getSource();
        const notification = new MessageTray.Notification({
            source, title: `Your day: ${parts.join(', ')}`, body: shown.join('\n'),
        });
        notification.addAction('Open notes', () => this._layer?.present());
        notification.connect('activated', () => this._layer?.present());
        source.addNotification(notification);
    }

    // ---- the lock screen's summary ------------------------------------------------------------------
    _writeAgenda(items, now) {
        const today = items.filter(i => i.scope === 'today').map(i => ({title: i.title, time: i.time, important: i.important}));
        const next = items.find(i => i.scope === 'upcoming');
        const data = {
            day: dayKey(now),
            overdue: items.filter(i => i.scope === 'overdue').length,
            today,
            next: next ? {title: next.title, date: next.date, time: next.time} : null,
        };
        const text = JSON.stringify(data);
        if (text === this._agendaText)
            return;
        this._agendaText = text;
        writeJson(AGENDA_DIR, AGENDA_FILE, data);
    }

    // For the development probe: the notifications still in the tray.
    sent() {
        return (this._source?.notifications ?? []).map(n => ({title: n.title, body: n.body, urgency: n.urgency,
            actions: n.actions.map(a => a.label)}));
    }

    destroy() {
        this._store?.disconnect(this._storeId);
        for (const id of [this._timer, this._quiet]) {
            if (id)
                GLib.source_remove(id);
        }
        this._timer = this._quiet = 0;
        this._source?.destroy();
        this._source = null;
        this._store = this._layer = null;
    }
}

// The box that sits under the lock-screen clock: quote, today's plan, now playing, system stats.
// Today's plan comes from Lucent Shelf, which keeps a small summary in ~/.cache/lucent-shelf/agenda.json
// (it does not run on the lock screen itself).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Soup from 'gi://Soup?version=3.0';

import {MprisWatcher} from './mpris.js';
import {Stats, formatUptime} from './stats.js';

const TICK_SECONDS = 2;
const ART_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lockscreen-extras', 'art']);
const AGENDA = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-shelf', 'agenda.json']);
const PLAN_TICKS = 30; // re-read the plan once a minute
const PLAN_SHOWN = 3;

let _soup = null;

function fmtTime(us) {
    const s = Math.max(0, Math.floor(us / 1e6));
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

function iconButton(iconName, onClick) {
    const b = new St.Button({
        style_class: 'lsx-media-button',
        can_focus: false,
        child: new St.Icon({icon_name: iconName, style_class: 'lsx-media-button-icon'}),
    });
    b.connect('clicked', () => {
        onClick();
        return Clutter.EVENT_STOP;
    });
    return b;
}

export const LockExtras = GObject.registerClass(
class LockExtras extends St.BoxLayout {
    _init({quotes, events}) {
        super._init({
            style_class: 'lsx-box',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._quotes = quotes;
        this._events = events;
        this._artFor = null;
        this._artCancel = null;

        // Quote
        this._quoteBox = new St.BoxLayout({
            style_class: 'lsx-quote',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._quoteText = new St.Label({style_class: 'lsx-quote-text', x_align: Clutter.ActorAlign.CENTER});
        this._quoteBy = new St.Label({style_class: 'lsx-quote-by', x_align: Clutter.ActorAlign.CENTER});
        for (const l of [this._quoteText, this._quoteBy]) {
            l.clutter_text.line_wrap = true;
            l.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE
            l.clutter_text.line_alignment = 1; // Pango.Alignment.CENTER
        }
        this._quoteBox.add_child(this._quoteText);
        this._quoteBox.add_child(this._quoteBy);
        this.add_child(this._quoteBox);

        // Today's plan
        this._plan = new St.Label({style_class: 'lsx-plan', x_align: Clutter.ActorAlign.CENTER, visible: false});
        this._plan.clutter_text.line_wrap = true;
        this._plan.clutter_text.line_alignment = 1; // Pango.Alignment.CENTER
        this.add_child(this._plan);

        // Now playing
        this._media = new St.BoxLayout({style_class: 'lsx-media', x_align: Clutter.ActorAlign.CENTER, visible: false});
        this._art = new St.Bin({style_class: 'lsx-media-art'});
        this._artIcon = new St.Icon({icon_name: 'audio-x-generic-symbolic', style_class: 'lsx-media-art-icon'});
        this._art.set_child(this._artIcon);
        const info = new St.BoxLayout({
            style_class: 'lsx-media-info',
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._title = new St.Label({style_class: 'lsx-media-title'});
        this._artist = new St.Label({style_class: 'lsx-media-artist'});
        this._trough = new St.Widget({style_class: 'lsx-progress-trough', x_expand: true});
        this._fill = new St.Widget({style_class: 'lsx-progress-fill'});
        this._trough.add_child(this._fill);
        this._timeLabel = new St.Label({style_class: 'lsx-media-time'});
        info.add_child(this._title);
        info.add_child(this._artist);
        info.add_child(this._trough);
        info.add_child(this._timeLabel);
        const controls = new St.BoxLayout({style_class: 'lsx-media-controls', y_align: Clutter.ActorAlign.CENTER});
        this._prev = iconButton('media-skip-backward-symbolic', () => this._mpris?.previous());
        this._play = iconButton('media-playback-start-symbolic', () => this._mpris?.playPause());
        this._next = iconButton('media-skip-forward-symbolic', () => this._mpris?.next());
        controls.add_child(this._prev);
        controls.add_child(this._play);
        controls.add_child(this._next);
        this._media.add_child(this._art);
        this._media.add_child(info);
        this._media.add_child(controls);
        this.add_child(this._media);

        // Stats
        this._statsBox = new St.BoxLayout({style_class: 'lsx-stats', x_align: Clutter.ActorAlign.CENTER});
        this._chips = {};
        for (const key of ['cpu', 'mem', 'disk', 'up']) {
            const chip = new St.Label({style_class: 'lsx-stat', visible: false});
            this._chips[key] = chip;
            this._statsBox.add_child(chip);
        }
        this.add_child(this._statsBox);

        this._stats = new Stats();
        this._stats.sample(); // prime the CPU delta
        this._mpris = new MprisWatcher(() => this._updateMedia());

        this._quoteHour = -1;
        this._tick = 0;
        this._updateQuote();
        this._updatePlan();
        this._updateStats();
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, TICK_SECONDS, () => {
            this._tick++;
            this._updateStats();
            this._updateMedia();
            if (this._tick % 3 === 0)
                this._mpris?.syncPosition();
            if (new Date().getHours() !== this._quoteHour)
                this._updateQuote();
            if (this._tick % PLAN_TICKS === 0)
                this._updatePlan();
            return GLib.SOURCE_CONTINUE;
        });

        this.connect('destroy', () => this._onDestroy());
    }

    _updateQuote() {
        this._quoteHour = new Date().getHours();
        let q = null;
        try {
            q = this._quotes.pick(new Date(), this._events?.today() ?? []);
        } catch (e) {
            console.warn(`lockscreen-extras: quote: ${e.message}`);
        }
        this._quoteBox.visible = Boolean(q);
        if (!q)
            return;
        this._quoteText.text = q.by ? `“${q.text}”` : q.text;
        this._quoteBy.text = q.by ? `— ${q.by}` : '';
        this._quoteBy.visible = Boolean(q.by);
    }

    // "Today · 10:00 sync · plan the demo  (+2)   ·   1 overdue", or the next planned day.
    _updatePlan() {
        let data = null;
        try {
            const [ok, bytes] = GLib.file_get_contents(AGENDA);
            data = ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
        } catch {
            data = null;
        }
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const parts = [];
        if (data?.day === today) {
            const items = (data.today ?? []).map(t => (t.time ? `${t.time} ${t.title}` : t.title));
            if (items.length) {
                const more = items.length > PLAN_SHOWN ? `  (+${items.length - PLAN_SHOWN})` : '';
                parts.push(`Today · ${items.slice(0, PLAN_SHOWN).join(' · ')}${more}`);
            } else if (data.next) {
                parts.push(`Next · ${data.next.title} (${data.next.date.slice(5).replace('-', '/')})`);
            }
            if (data.overdue)
                parts.push(`${data.overdue} overdue`);
        }
        this._plan.visible = parts.length > 0;
        this._plan.text = parts.join('   ·   ');
    }

    _updateStats() {
        const s = this._stats.sample();
        const set = (key, text) => {
            this._chips[key].visible = Boolean(text);
            if (text)
                this._chips[key].text = text;
        };
        const cpu = [s.cpu !== null ? `${s.cpu}%` : null, s.cpuTemp !== null ? `${s.cpuTemp}°C` : null]
            .filter(Boolean).join(' · ');
        set('cpu', cpu ? `CPU  ${cpu}` : null);
        set('mem', s.mem ? `RAM  ${s.mem.usedGiB.toFixed(1)} / ${Math.round(s.mem.totalGiB)} GB` : null);
        set('disk', s.diskTemp !== null ? `NVMe  ${s.diskTemp}°C` : null);
        const up = formatUptime(s.uptime);
        set('up', up ? `Up  ${up}` : null);
    }

    _updateMedia() {
        const st = this._mpris?.current;
        this._media.visible = Boolean(st);
        if (!st)
            return;
        this._title.text = st.title;
        this._artist.text = [st.artists.join(', '), st.identity].filter(Boolean).join('  ·  ');
        this._play.child.icon_name = st.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._prev.visible = st.canPrev;
        this._next.visible = st.canNext;

        const pos = this._mpris.positionOf(st);
        if (st.length > 0) {
            this._trough.visible = true;
            const w = this._trough.width;
            if (w > 0)
                this._fill.width = Math.round(w * Math.min(1, pos / st.length));
            this._timeLabel.text = `${fmtTime(pos)} / ${fmtTime(st.length)}`;
        } else {
            this._trough.visible = false;
            this._timeLabel.text = st.status === 'Paused' ? 'Paused' : '';
        }
        this._setArt(st.artUrl);
    }

    _setArt(url) {
        if (url === this._artFor)
            return;
        this._artFor = url;
        this._artCancel?.cancel();
        this._artCancel = null;
        this._showArt(null);
        if (!url)
            return;
        if (url.startsWith('file://')) {
            this._showArt(Gio.File.new_for_uri(url).get_path());
        } else if (url.startsWith('http://') || url.startsWith('https://')) {
            const path = GLib.build_filenamev([ART_DIR,
                GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, url, -1)]);
            if (GLib.file_test(path, GLib.FileTest.EXISTS))
                this._showArt(path);
            else
                this._download(url, path);
        }
    }

    _download(url, path) {
        const msg = Soup.Message.new('GET', url);
        if (!msg)
            return;
        _soup ??= new Soup.Session({timeout: 10});
        const cancel = new Gio.Cancellable();
        this._artCancel = cancel;
        _soup.send_and_read_async(msg, GLib.PRIORITY_LOW, cancel, (session, res) => {
            try {
                const bytes = session.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK || cancel.is_cancelled())
                    return;
                GLib.mkdir_with_parents(ART_DIR, 0o755);
                GLib.file_set_contents(path, bytes.toArray());
                if (this._artFor === url)
                    this._showArt(path);
            } catch {
                // offline / cancelled: keep the placeholder icon
            }
        });
    }

    _showArt(path) {
        if (path && GLib.file_test(path, GLib.FileTest.EXISTS)) {
            const uri = Gio.File.new_for_path(path).get_uri().replace(/"/g, '%22');
            this._art.style = `background-image: url("${uri}");`;
            this._artIcon.visible = false;
        } else {
            this._art.style = null;
            this._artIcon.visible = true;
        }
    }

    _onDestroy() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._artCancel?.cancel();
        this._mpris?.destroy();
        this._mpris = null;
    }
});

// SPDX-License-Identifier: GPL-3.0-or-later
// The live miniature: this computer's desktop, drawn from the real settings at true proportions.
// Everything is placed in desktop pixels; a camera moves over it, so choosing a part glides there.
// Every number that is drawn goes through ease(): it moves to its new value instead of jumping, and
// can be redirected half-way. When nothing moves, nothing is redrawn.
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import {COLUMNS, SHAPES, SIZES, flow} from './arrange.js';
import {CONFIG, Emitter} from './stores.js';
import {camera, clamp, fit, hex, swell} from './util.js';

export const rgba = (r, g, b, a = 1) => new Gdk.RGBA({red: r, green: g, blue: b, alpha: a});
const white = a => rgba(1, 1, 1, a);
const black = a => rgba(0, 0, 0, a);
export const rect = (x, y, w, h) => new Graphene.Rect().init(x, y, Math.max(0, w), Math.max(0, h));
export function rounded(x, y, w, h, r) {
    const box = new Gsk.RoundedRect();
    box.init_from_rect(rect(x, y, w, h), Math.max(0, Math.min(r, w / 2, h / 2)));
    return box;
}
const BAR = 32;
// Sunday where the week starts then (GJS has no Intl week data; the real sidebar asks GNOME)
const WEEK_START = /_(US|CA|MX|BR|IN|JP|KR|TW|HK|IL|ZA|PH)\b/.test(GLib.getenv('LC_TIME') || GLib.getenv('LANG') || '') ? 0 : 1;
const CAL_H = 340; // the sidebar's calendar with nothing planned

// Words at a place; returns their size. Without a snapshot they are only measured.
export function drawText(widget, s, string, x, y, size, {weight = 500, colour = white(1), align = 0, mono = false, width = 0, middle = false, lines = 1} = {}) {
    const layout = widget.create_pango_layout(string);
    const font = Pango.FontDescription.from_string(mono ? 'Adwaita Mono, monospace' : 'Adwaita Sans, Inter, sans-serif');
    font.set_absolute_size(size * Pango.SCALE);
    font.set_weight(weight);
    layout.set_font_description(font);
    if (width) {
        layout.set_width(width * Pango.SCALE);
        layout.set_ellipsize(Pango.EllipsizeMode.END);
        if (lines > 1) {
            layout.set_wrap(Pango.WrapMode.WORD);
            layout.set_height(-lines);
            layout.set_line_spacing(0.95);
        }
    }
    let [w, h] = layout.get_pixel_size();
    if (width && w >= width - 1)
        w = width;
    if (!s)
        return [w, h];
    s.save();
    s.translate(new Graphene.Point({x: x - w * align, y: middle ? y - h / 2 : y}));
    s.append_layout(layout, colour);
    s.restore();
    return [w, h];
}

export function drawIcon(s, paintable, x, y, size, symbolic = null) {
    if (!paintable)
        return;
    s.save();
    s.translate(new Graphene.Point({x, y}));
    if (symbolic && paintable.snapshot_symbolic)
        paintable.snapshot_symbolic(s, size, size, [symbolic, symbolic, symbolic, symbolic]);
    else
        paintable.snapshot(s, size, size);
    s.restore();
}

// The icon chosen (a name, or a picture file that is still there), else the usual one. Looked up once.
const looked = new Map();
export function iconFor(widget, chosen, usual, size) {
    const theme = Gtk.IconTheme.get_for_display(widget.get_display());
    if (!looked.size)
        looked.watch ??= theme.connect('changed', () => looked.clear());
    const key = `${chosen ?? ''}\n${usual}\n${size}`;
    let found = looked.get(key);
    if (!found) {
        const path = chosen?.replace(/^~(?=\/)/, GLib.get_home_dir());
        if (path?.startsWith('/') && GLib.file_test(path, GLib.FileTest.EXISTS))
            found = theme.lookup_by_gicon(Gio.icon_new_for_string(path), size, 2, Gtk.TextDirection.NONE, 0);
        else if (path && theme.has_icon(path))
            found = theme.lookup_icon(path, null, size, 2, Gtk.TextDirection.NONE, 0);
        else
            found = theme.lookup_icon(usual, null, size, 2, Gtk.TextDirection.NONE, Gtk.IconLookupFlags.FORCE_SYMBOLIC);
        looked.set(key, found);
    }
    return found;
}

// A very soft copy: 96 pixels across, blurred three times each way, which no eye tells from a real
// blur once it is drawn large. Done once per wallpaper, so the window's glass costs nothing.
function soften(pixbuf) {
    const w = 96, h = clamp(Math.round(96 * pixbuf.get_height() / pixbuf.get_width()), 8, 384), R = 6;
    const small = pixbuf.scale_simple(w, h, GdkPixbuf.InterpType.BILINEAR);
    const n = small.get_n_channels(), stride = small.get_rowstride(), from = small.get_pixels();
    let a = new Float32Array(w * h * 3), b = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            for (let c = 0; c < 3; c++)
                a[(y * w + x) * 3 + c] = from[y * stride + x * n + c];
        }
    }
    const pass = (count, length, at) => {
        for (let i = 0; i < count; i++) {
            for (let c = 0; c < 3; c++) {
                const get = k => a[at(i, clamp(k, 0, length - 1)) + c];
                let sum = 0;
                for (let k = -R; k <= R; k++)
                    sum += get(k);
                for (let k = 0; k < length; k++) {
                    b[at(i, k) + c] = sum / (2 * R + 1);
                    sum += get(k + R + 1) - get(k - R);
                }
            }
        }
        [a, b] = [b, a];
    };
    for (let i = 0; i < 3; i++) {
        pass(h, w, (y, x) => (y * w + x) * 3);
        pass(w, h, (x, y) => (y * w + x) * 3);
    }
    const bytes = new GLib.Bytes(Uint8Array.from(a, v => Math.round(v)));
    const soft = GdkPixbuf.Pixbuf.new_from_bytes(bytes, GdkPixbuf.Colorspace.RGB, false, 8, w, h, w * 3);
    return Gdk.Texture.new_for_pixbuf(soft.scale_simple(w * 8, h * 8, GdkPixbuf.InterpType.HYPER));
}

// ---- the wallpaper, shared by the miniature and the window's glass ----------------------------------
export class Wallpaper extends Emitter {
    constructor(store) {
        super();
        this._store = store;
        this.texture = null; // for the miniature
        this.soft = null; // a few blurred pixels, for the window
        this.colour = rgba(0.12, 0.12, 0.13);
        store.on(key => {
            if (/^picture-|^primary/.test(key) || key === '*')
                this.load();
        });
        this._scheme = Gio.SettingsSchemaSource.get_default()?.lookup('org.gnome.desktop.interface', true)
            ? new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}) : null;
        this._scheme?.connect('changed::color-scheme', () => this.load());
        this.load();
    }

    get uri() {
        const dark = this._scheme?.get_string('color-scheme') === 'prefer-dark';
        return this._store.get(dark ? 'picture-uri-dark' : 'picture-uri') || this._store.get('picture-uri') || '';
    }

    load() {
        this._cancel?.cancel();
        const cancel = this._cancel = new Gio.Cancellable();
        const primary = new Gdk.RGBA();
        if (primary.parse(this._store.get('primary-color') ?? ''))
            this.colour = primary;
        const uri = this._store.get('picture-options') === 'none' ? '' : this.uri;
        const file = uri ? Gio.File.new_for_uri(uri) : null;
        this._monitor?.cancel();
        this._monitor = null;
        if (!file) {
            this._take(null);
            return;
        }
        try {
            this._monitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', () => {
                this._again ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    this._again = 0;
                    this.load();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch {}
        file.read_async(GLib.PRIORITY_DEFAULT, cancel, (f, r) => {
            try {
                const stream = f.read_finish(r);
                // an 8K picture is decoded off the main thread and kept at the size it is drawn
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 2560, 2560, true, cancel, (s, r2) => {
                    try {
                        this._take(GdkPixbuf.Pixbuf.new_from_stream_finish(r2));
                    } catch (e) {
                        this._failed(e, cancel);
                    }
                });
            } catch (e) {
                this._failed(e, cancel);
            }
        });
    }

    // a slideshow (.xml), a missing file, a format nobody here reads: the plain colour
    _failed(e, cancel) {
        if (!cancel.is_cancelled()) {
            console.warn(`goldengate: wallpaper: ${e.message}`);
            this._take(null);
        }
    }

    _take(pixbuf) {
        this.texture = pixbuf ? Gdk.Texture.new_for_pixbuf(pixbuf) : null;
        this.soft = null;
        if (pixbuf)
            this.soft = soften(pixbuf);
        this.emit();
    }

    draw(snapshot, w, h, texture = this.texture) {
        snapshot.append_color(this.colour, rect(0, 0, w, h));
        if (!texture)
            return;
        const s = Math.max(w / texture.get_width(), h / texture.get_height());
        const tw = texture.get_width() * s, th = texture.get_height() * s;
        snapshot.push_clip(rect(0, 0, w, h));
        snapshot.append_scaled_texture(texture, Gsk.ScalingFilter.TRILINEAR, rect((w - tw) / 2, (h - th) / 2, tw, th));
        snapshot.pop();
    }
}

// The window's own glass: the wallpaper, blurred to almost nothing, under a tint.
export const Backdrop = GObject.registerClass(
class GoldengateBackdrop extends Gtk.Widget {
    constructor(wallpaper, style) {
        super({hexpand: true, vexpand: true, can_target: false});
        this._wallpaper = wallpaper;
        this._style = style;
        wallpaper.on(() => this.queue_draw());
        style.connect('notify::dark', () => this.queue_draw());
        style.connect('notify::high-contrast', () => this.queue_draw());
    }

    vfunc_snapshot(snapshot) {
        const w = this.get_width(), h = this.get_height();
        this._wallpaper.draw(snapshot, w, h, this._wallpaper.soft);
        const strong = this._style.high_contrast;
        snapshot.append_color(this._style.dark ? rgba(0.1, 0.1, 0.11, strong ? 0.97 : 0.78) : rgba(0.965, 0.965, 0.975, strong ? 0.98 : 0.84),
            rect(0, 0, w, h));
    }
});

// ---- the miniature -------------------------------------------------------------------------------------
export const BUTTON_ICONS = {
    edit: 'document-edit-symbolic', screenshot: 'screenshooter-symbolic', settings: 'org.gnome.Settings-symbolic',
    lock: 'system-lock-screen-symbolic', power: 'system-shutdown-symbolic',
};
export const TILE_ICONS = {
    'wired': 'network-wired-symbolic', 'wifi': 'network-wireless-signal-excellent-symbolic', 'hotspot': 'network-wireless-hotspot-symbolic',
    'bluetooth': 'bluetooth-active-symbolic', 'power-mode': 'power-profile-balanced-symbolic', 'night-light': 'night-light-symbolic',
    'dark-style': 'dark-mode-symbolic', 'dnd': 'notifications-disabled-symbolic', 'airplane': 'airplane-mode-symbolic',
    'vpn': 'network-vpn-symbolic', 'mobile': 'network-cellular-signal-excellent-symbolic', 'bt-network': 'bluetooth-active-symbolic',
    'rotation': 'rotation-allowed-symbolic', 'keyboard-light': 'keyboard-brightness-symbolic', 'battery': 'battery-good-symbolic',
};
export const TILE_NAMES = {
    'wired': 'Wired', 'wifi': 'Wi-Fi', 'hotspot': 'Hotspot', 'bluetooth': 'Bluetooth', 'power-mode': 'Power Mode',
    'night-light': 'Night Light', 'dark-style': 'Dark Style', 'dnd': 'Do Not Disturb', 'airplane': 'Airplane Mode',
    'vpn': 'VPN', 'mobile': 'Mobile Data', 'bt-network': 'Bluetooth Network', 'rotation': 'Auto Rotate',
    'keyboard-light': 'Keyboard Light', 'battery': 'Battery',
};
export const tileName = id => TILE_NAMES[id] ??
    id.replace(/^ext:/, '').replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());

export const Stage = GObject.registerClass({
    Signals: {'picked': {param_types: [GObject.TYPE_STRING]}},
}, class GoldengateStage extends Gtk.Widget {
    constructor(model, wallpaper, style) {
        super({hexpand: true, overflow: Gtk.Overflow.HIDDEN, accessible_role: Gtk.AccessibleRole.IMG});
        this.add_css_class('stage');
        this.update_property([Gtk.AccessibleProperty.LABEL], ['A live picture of your desktop']);
        this._m = model;
        this._wallpaper = wallpaper;
        this._style = style;
        this._part = null;
        this._eased = new Map();
        this._regions = [];
        this._hover = null;
        this._pointer = null; // in desktop pixels
        this._demo = null; // a closing window: {start, seeds}
        this._desk = {w: 2560, h: 1440};
        this._icons = {dock: [], trash: null, drive: null};
        this._cpu = null;
        this._load = {cpu: null, mem: null};
        this._quote = null;
        this.barState = null; // () -> {lists, items}: what is on the bar (window.js)
        this.barSide = 'right'; // the part of the bar shown while it is chosen
        this._names = ['Files'];

        model.on(() => this.queue_draw());
        model.previewed.on(() => this.queue_draw());
        wallpaper.on(() => this.queue_draw());
        style.connect('notify::accent-color', () => this.queue_draw());

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (c, x, y) => this._move(x, y));
        motion.connect('leave', () => this._move(null, null));
        this.add_controller(motion);
        const click = new Gtk.GestureClick();
        click.connect('released', (g, n, x, y) => {
            const hit = this._at(x, y);
            if (hit)
                this.emit('picked', hit);
        });
        this.add_controller(click);

        this.connect('map', () => {
            this._monitor();
            this._loadIcons();
            this._sample();
            this._timer ||= GLib.timeout_add(GLib.PRIORITY_LOW, 1000, () => {
                if (this._sample())
                    this.queue_draw();
                return GLib.SOURCE_CONTINUE;
            });
        });
        this.connect('unmap', () => {
            if (this._timer)
                GLib.source_remove(this._timer);
            this._timer = 0;
        });
        this._apps = Gio.AppInfoMonitor.get();
        this._apps.connect('changed', () => this._loadIcons());
        const theme = Gtk.IconTheme.get_for_display(Gdk.Display.get_default());
        theme.connect('changed', () => this._loadIcons());
        if (Gio.SettingsSchemaSource.get_default()?.lookup('org.gnome.shell', true)) {
            this._shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
            this._shell.connect('changed::favorite-apps', () => this._loadIcons());
        }
    }

    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    // the most height it asks for
    set most(px) {
        if (px === this._most)
            return;
        this._most = px;
        this.queue_resize();
    }

    // As tall as this monitor's shape asks for, within reason (an upright monitor stays a picture).
    vfunc_measure(orientation, across) {
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [240, 760, -1, -1];
        const shape = clamp(this._desk.w / this._desk.h, 1.5, 2.1);
        return [150, clamp(Math.round((across > 0 ? across : 760) / shape), 150, Math.max(150, this._most ?? Infinity)), -1, -1];
    }

    // ---- what is really here ----
    _monitor() {
        const surface = this.get_native()?.get_surface();
        if (!surface)
            return;
        const read = () => {
            const g = this.get_display().get_monitor_at_surface(surface)?.get_geometry();
            if (g && g.width > 0 && g.height > 0) {
                this._desk = {w: g.width, h: g.height};
                this.queue_resize();
            }
        };
        read();
        if (!this._watching) {
            this._watching = true;
            surface.connect('enter-monitor', read);
        }
    }

    _loadIcons() {
        const theme = Gtk.IconTheme.get_for_display(this.get_display());
        const look = icon => theme.lookup_by_gicon(icon, 128, 1, Gtk.TextDirection.NONE, 0);
        const named = name => theme.lookup_icon(name, null, 128, 1, Gtk.TextDirection.NONE, 0);
        const favourites = this._shell?.get_strv('favorite-apps') ?? [];
        const dock = [], names = [];
        for (const id of favourites) {
            let app = null;
            try {
                app = GioUnix.DesktopAppInfo.new(id);
            } catch {}
            app ??= Gio.AppInfo.get_all().find(a => a.get_id() === id) ?? null;
            if (app) { // the dock leaves out apps that are gone; so does this
                dock.push(look(app.get_icon() ?? Gio.ThemedIcon.new('application-x-executable')));
                names.push(app.get_name());
            }
        }
        this._names = names.length ? names : ['Files'];
        this._icons = {
            dock: dock.length ? dock.slice(0, 14) : ['system-file-manager', 'org.gnome.Settings', 'utilities-terminal'].map(named),
            trash: named('user-trash'), drive: named('drive-harddisk'),
        };
        this.queue_draw();
    }

    // CPU and memory, as the top bar's own tile shows them. Returns whether to draw again.
    _sample() {
        const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
        this._ticks = (this._ticks ?? -1) + 1;
        let changed = this._m.v('bar.seconds') || GLib.DateTime.new_now_local().get_second() === 0;
        if (this._ticks % 2 === 0) {
            try {
                const t = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
                const idle = t[3] + t[4], all = t.slice(0, 8).reduce((a, b) => a + b, 0);
                const cpu = this._cpu && all > this._cpu.all
                    ? Math.round(100 * (1 - (idle - this._cpu.idle) / (all - this._cpu.all))) : null;
                this._cpu = {idle, all};
                const info = read('/proc/meminfo');
                const kb = k => Number(info.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))[1]);
                const mem = Math.round(100 * (1 - kb('MemAvailable') / kb('MemTotal')));
                changed ||= cpu !== this._load.cpu || mem !== this._load.mem;
                this._load = {cpu, mem};
            } catch {}
        }
        return changed;
    }

    // a line of the real lock-screen quotes
    get _lockQuote() {
        if (this._quote === null) {
            this._quote = '';
            try {
                const path = GLib.build_filenamev([CONFIG, 'lockscreen-extras', 'quotes.json']);
                const {rules = []} = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
                const quotes = rules.filter(r => !r.when || !Object.keys(r.when).length).flatMap(r => r.quotes ?? []);
                const texts = quotes.map(q => (typeof q === 'string' ? q : q.text)).filter(q => q && !q.includes('{') && q.length < 70);
                this._quote = texts[new Date().getDate() % Math.max(1, texts.length)] ?? '';
            } catch {}
        }
        return this._quote;
    }

    // ---- choosing ----
    get part() {
        return this._part;
    }

    show(part) {
        if (part === this._part)
            return;
        this._part = part;
        this._demo = null;
        this.queue_draw();
    }

    // Plays the closing effect once, on a sample window.
    demoClose() {
        if (this._part !== 'windows' || !this._moves)
            return;
        const styles = ['mist', 'pixels', 'fade'];
        const style = this._m.v('windows.close');
        this._demo = {start: null, style: style === 'random' ? styles[Math.floor(Math.random() * 3)] : style};
        this._run();
    }

    _view(x, y) {
        const c = this._camera;
        return c ? {x: c.x + (x - this.get_width() / 2) / c.scale, y: c.y + (y - this.get_height() / 2) / c.scale} : null;
    }

    _at(x, y) {
        const p = this._view(x, y);
        return p && ([...this._regions].reverse().find(r =>
            p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)?.part ?? null);
    }

    _move(x, y) {
        this._pointer = x === null ? null : this._view(x, y);
        const hit = x === null ? null : this._at(x, y);
        if (hit !== this._hover) {
            this._hover = hit;
            this.set_cursor_from_name(hit ? 'pointer' : null);
        }
        this.queue_draw();
    }

    // ---- motion ----
    get _moves() {
        return this.get_settings().gtk_enable_animations;
    }

    ease(name, target, speed = 11) {
        const e = this._eased.get(name);
        if (!e) {
            this._eased.set(name, {v: target, t: target, speed});
            return target;
        }
        e.t = target;
        e.speed = speed;
        if (e.v !== target) {
            if (this._moves)
                this._run();
            else
                e.v = target;
        }
        return e.v;
    }

    _run() {
        if (this._tick)
            return;
        this._last = null;
        this._tick = this.add_tick_callback((w, clock) => {
            const now = clock.get_frame_time() / 1e6;
            const dt = this._last === null ? 1 / 60 : clamp(now - this._last, 0.001, 0.05);
            this._last = now;
            let busy = false;
            for (const e of this._eased.values()) {
                if (e.v === e.t)
                    continue;
                e.v += (e.t - e.v) * (1 - Math.exp(-e.speed * dt));
                if (Math.abs(e.t - e.v) < Math.max(1e-4, Math.abs(e.t) * 2e-4))
                    e.v = e.t;
                else
                    busy = true;
            }
            if (this._demo) {
                this._demo.start ??= now;
                const total = 0.45 + (this._m.v('windows.closetime') ?? 600) / 1000 + 0.35;
                this._demo.t = now - this._demo.start;
                if (this._demo.t > total)
                    this._demo = null;
                busy = true;
            }
            this.queue_draw();
            if (busy)
                return GLib.SOURCE_CONTINUE;
            this._tick = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- drawing ----
    vfunc_snapshot(s) {
        const vw = this.get_width(), vh = this.get_height();
        if (!vw || !vh)
            return;
        const D = this._desk;
        const dock = this._dockShape();
        const region = this._region(dock);
        const goal = camera(region, D, vw, vh, 1.15);
        const zoom = Math.exp(this.ease('zoom', Math.log(goal.scale), 7));
        const c = this._camera = {x: this.ease('camx', goal.x, 7), y: this.ease('camy', goal.y, 7), scale: zoom};
        this._regions = [];

        this._wallpaper.draw(s, vw, vh, this._wallpaper.soft); // beside a desktop of another shape
        s.append_color(black(0.35), rect(0, 0, vw, vh));
        s.save();
        s.translate(new Graphene.Point({x: vw / 2, y: vh / 2}));
        s.scale(zoom, zoom);
        s.translate(new Graphene.Point({x: -c.x, y: -c.y}));
        s.push_clip(rect(0, 0, D.w, D.h));
        this._wallpaper.draw(s, D.w, D.h);

        const lock = this.ease('lock', this._part === 'lock' ? 1 : 0, 8);
        if (lock < 1) {
            this._terminal(s);
            this._windows(s);
            this._sidebar(s);
            this._launcher(s);
            this._dock(s, dock);
            this._quick(s);
            this._bar(s);
        }
        if (lock > 0)
            this._lock(s, lock);
        if (lock < 0.5)
            this._outline(s);
        s.pop();
        s.restore();
    }

    _region(dock) {
        const D = this._desk, f = fit(D.h);
        switch (this._part) {
        case 'dock': {
            const w = Math.max(dock.width * 1.3, 700 * f);
            return {x: D.w / 2 - w / 2, y: D.h - w * 0.5, w, h: w * 0.5};
        }
        case 'bar': return {x: {left: 0, center: D.w / 2 - 490}[this.barSide] ?? D.w - 980, y: 0, w: 980, h: 300};
        case 'launcher': {
            const w = this._launcherWidth() * 1.35;
            return {x: D.w / 2 - w / 2, y: D.h * this._m.v('launcher.top') - 90, w, h: 460};
        }
        case 'sidebar': {
            const pack = this._sidebarPack(), h = clamp(pack.total + 90, 420, D.h), w = Math.max(760, pack.width * 1.7);
            return {x: this._m.v('sidebar.edge') === 'left' ? 0 : D.w - w, y: clamp(pack.top - 45, 0, D.h - h), w, h};
        }
        case 'quick': return {x: D.w - 880, y: 0, w: 880, h: Math.max(500, this._quickEnd ?? 0)};
        case 'windows': return {x: D.w / 2 - 640, y: D.h / 2 - 400, w: 1280, h: 760};
        case 'terminal': return {x: D.w / 2 - 400, y: D.h / 2 - 240, w: 800, h: 460};
        default: return null;
        }
    }

    // The sidebar's widgets where the real one puts them (Lucent Shelf's core/stack.js), with a
    // few notes, music playing and downloads running.
    _sidebarPack() {
        const m = this._m, gap = 12, room = {y: BAR + gap, h: this._desk.h - BAR - 2 * gap};
        const saved = m.v('sidebar.order'), all = ['calendar', 'notes', 'player', 'downloads'];
        const order = [...new Set([...(Array.isArray(saved) ? saved.filter(k => all.includes(k)) : []), ...all])];
        const rows = m.v('sidebar.rows') ?? 3;
        const heights = {
            calendar: CAL_H,
            notes: 0,
            player: {small: 110, medium: 155, large: 187}[m.v('sidebar.playersize')] ?? 187,
            downloads: 18 + rows * 35,
        };
        let shown = order.filter(k => m.v(`sidebar.${k}`) !== false);
        // what the notes may take beside the others; too little of it, and the calendar goes first
        const left = () => room.h - shown.reduce((n, k) => n + (k === 'notes' ? 0 : heights[k] + gap), shown.includes('notes') ? 0 : -gap);
        if (left() < (shown.includes('notes') ? 110 : 0))
            shown = shown.filter(k => k !== 'calendar');
        heights.notes = Math.max(110, Math.min(420, room.h * (m.v('sidebar.notesheight') ?? 100) / 100, left()));
        const total = Math.max(0, shown.reduce((n, k) => n + heights[k] + gap, -gap)), spare = Math.max(0, room.h - total);
        let y = room.y + (({top: 0, bottom: spare})[m.v('sidebar.align')] ?? spare / 2);
        const top = y, places = {};
        for (const k of order) {
            places[k] = {y, h: heights[k], on: shown.includes(k)};
            y += shown.includes(k) ? heights[k] + gap : 0;
        }
        return {places, top, total, rows, width: m.v('sidebar.width') ?? 380};
    }

    // the shape of a part that can be pointed at
    _spot(part, x, y, w, h, r) {
        this._regions.push({part, x, y, w, h, r});
    }

    _outline(s) {
        const target = this._regions.findLast?.(r => r.part === this._hover && r.part !== this._part);
        const a = this.ease('hover', target ? 1 : 0, 16);
        if (target)
            this._outlined = target;
        const r = this._outlined;
        if (!r || a < 0.01)
            return;
        const line = 2 / this._camera.scale, pad = 4 / this._camera.scale;
        s.append_border(rounded(r.x - pad, r.y - pad, r.w + 2 * pad, r.h + 2 * pad, r.r + pad), [line, line, line, line], Array(4).fill(white(0.9 * a)));
    }

    text(s, string, x, y, size, how) {
        return drawText(this, s, string, x, y, size, how);
    }

    icon(s, paintable, x, y, size, symbolic = null) {
        drawIcon(s, paintable, x, y, size, symbolic);
    }

    // Glass over the wallpaper, the way the extensions draw it: blur, colour, tint, a lit rim.
    glass(s, x, y, w, h, r, {blur = 18, tint = 0.36, sat = 1.8, light = false, alpha = 1, shadow = true} = {}) {
        if (alpha < 0.005 || w < 1 || h < 1)
            return;
        const D = this._desk, box = rounded(x, y, w, h, r);
        s.push_opacity(alpha);
        if (shadow)
            s.append_outset_shadow(box, black(0.26), 0, 6, 0, 22);
        s.push_rounded_clip(box);
        const k = Math.max(0, sat), lr = 0.2126 * (1 - k), lg = 0.7152 * (1 - k), lb = 0.0722 * (1 - k);
        s.push_color_matrix(new Graphene.Matrix().init_from_float([
            lr + k, lr, lr, 0, lg, lg + k, lg, 0, lb, lb, lb + k, 0, 0, 0, 0, 1]), new Graphene.Vec4().init(0, 0, 0, 0));
        if (blur >= 0.5)
            s.push_blur(blur);
        const m = blur * 2;
        s.push_clip(rect(x - m, y - m, w + 2 * m, h + 2 * m));
        this._wallpaper.draw(s, D.w, D.h);
        s.pop();
        if (blur >= 0.5)
            s.pop();
        s.pop();
        // dark glass over something bright is eased down, as the real one is (glass.ceiling)
        s.append_color(light ? rgba(0.97, 0.97, 0.98, clamp(tint + 0.2, 0, 1)) : rgba(0.11, 0.11, 0.12, clamp(tint * 0.85 + 0.14, 0, 1)), rect(x, y, w, h));
        s.append_linear_gradient(rect(x, y, w, h), new Graphene.Point({x, y}), new Graphene.Point({x, y: y + h}),
            [new Gsk.ColorStop({offset: 0, color: white(0.07)}), new Gsk.ColorStop({offset: 0.4, color: white(0)})]);
        s.pop();
        const top = white(light ? 0.9 : 0.42), side = white(light ? 0.5 : 0.16);
        s.append_border(box, [1.2, 1.2, 1.2, 1.2], [top, side, side, side]);
        s.pop();
    }

    get _accent() {
        const c = this._style.accent_color_rgba;
        return c ?? rgba(0.13, 0.56, 0.64);
    }

    _isLight(theme) {
        return theme === 'light' || (theme !== 'dark' && !this._style.dark);
    }

    // ---- the dock ----
    _dockShape() {
        const size = this.ease('dock.size', (this._m.v('dock.size') ?? 48) * fit(this._desk.h));
        const items = [{apps: true}, ...this._icons.dock.map(icon => ({icon}))];
        const drives = this.ease('dock.drives', this._m.v('dock.drives') ? 1 : 0), trash = this.ease('dock.trash', this._m.v('dock.trash') ? 1 : 0);
        if (drives > 0.01)
            items.push({icon: this._icons.drive, part: drives});
        if (trash > 0.01)
            items.push({icon: this._icons.trash, part: trash});
        const gap = size * 0.14;
        const rest = items.reduce((w, i) => w + (size + gap) * (i.part ?? 1), 0) - gap;

        // the pointer when it is over the dock, else a resting place that shows the swell
        const D = this._desk, left = D.w / 2 - rest / 2;
        const p = this._pointer;
        const over = p && p.y > D.h - size * 2 && p.x > left - size / 2 && p.x < left + rest + size / 2;
        const chosen = this._part === 'dock';
        const at = this.ease('dock.at', over ? clamp((p.x - left) / (size + gap) - 0.5, -0.5, items.length - 0.5) : Math.min(3, items.length - 1), 18);
        const amount = this.ease('dock.amount', this._m.settings.get('dock.mag')?.available && (chosen || over) ? 1 : 0, 9);
        const mag = 1 + (this.ease('dock.mag', this._m.v('dock.mag') ?? 1) - 1) * amount;
        const reach = this.ease('dock.reach', this._m.v('dock.reach') ?? 2.5);
        items.forEach((item, i) => {
            item.size = size * swell(i - at, mag, reach) * (item.part ?? 1);
        });
        const width = items.reduce((w, i) => w + i.size + gap * (i.part ?? 1), 0) - gap;
        return {items, size, gap, width: width + size * 0.36, pad: size * 0.18};
    }

    _dock(s, {items, size, gap, width, pad}) {
        const D = this._desk;
        const h = size + pad * 2 + 6, x = D.w / 2 - width / 2, y = D.h - h - 8;
        this.glass(s, x, y, width, h, h * 0.3, {blur: 14, tint: 0.2, sat: 1.4});
        let at = x + pad;
        for (const item of items) {
            const by = y + pad + size - item.size;
            if (item.apps) {
                const u = item.size / 16;
                for (const [i, j] of [[2.5, 2.5], [8.5, 2.5], [2.5, 8.5], [8.5, 8.5]])
                    this._fill(s, at + i * u, by + j * u, 5 * u, 5 * u, 1.5 * u, white(0.96));
            } else {
                this.icon(s, item.icon, at, by, item.size);
            }
            at += item.size + gap * (item.part ?? 1);
        }
        // a dot under the first app: it is running
        this._fill(s, x + pad + items[0].size + gap + items[1].size / 2 - 2, y + h - 6, 4, 4, 2, white(0.85));
        this._spot('dock', x, y, width, h, h * 0.3);
    }

    _fill(s, x, y, w, h, r, colour) {
        s.push_rounded_clip(rounded(x, y, w, h, r));
        s.append_color(colour, rect(x, y, w, h));
        s.pop();
    }

    // ---- the top bar ----
    _bar(s) {
        const D = this._desk, m = this._m;
        const smoke = this.ease('bar.smoke', {none: 0, light: 0.3, medium: 0.45, heavy: 0.6}[m.v('bar.smoke')] ?? 0);
        const shadow = this.ease('bar.shadow', m.v('bar.shadow') ? 1 : 0);
        s.append_color(black(smoke), rect(0, 0, D.w, BAR));
        const write = (text, x, align, weight = 700) => {
            if (shadow > 0.01) {
                s.push_blur(2);
                this.text(s, text, x, BAR / 2 + 1, 14.5, {weight, align, middle: true, colour: black(0.7 * shadow)});
                s.pop();
            }
            return this.text(s, text, x, BAR / 2, 14.5, {weight, align, middle: true})[0];
        };
        const now = GLib.DateTime.new_now_local();
        const twelve = m.stores.interface.get('clock-format') === '12h';
        const clock = now.format(`${m.v('bar.weekday') ? '%a ' : ''}%-d %b  ${twelve ? '%-I' : '%H'}:%M${m.v('bar.seconds') ? ':%S' : ''}${twelve ? ' %p' : ''}`);
        const {cpu, mem} = this._load;

        // every item where it is on the real bar (or where a drag would put it), with the real padding and gap
        const pad = this.ease('bar.pad', m.v('bar.pad') ?? 12), gap = this.ease('bar.gap', m.v('bar.gap') ?? 0);
        const {lists, items} = this.barState?.() ?? {lists: {left: [], center: ['clock'], right: ['system', 'quickSettings']}, items: {}};
        const mid = BAR / 2, small = (name, own, x, size = 16) => this.icon(s, iconFor(this, own ?? null, name, size), x, mid - size / 2, size, white(1));
        const draws = {
            clock: x => write(clock, x, 0),
            system: x => (write(`CPU ${cpu ?? '–'}%   MEM ${mem ?? '–'}%`, x, 0, 600), 0),
            quickSettings: x => ['network-wired-symbolic', 'audio-volume-high-symbolic', 'system-shutdown-symbolic'].forEach((n, i) => small(n, null, x + i * 24)),
            drawer: x => small('pan-start-symbolic', null, x, 14),
        };
        const size = key => ({clock: drawText(this, null, clock, 0, 0, 14.5, {weight: 700})[0], system: 148, quickSettings: 64, drawer: 14})[key] ??
            (/space.?bar/i.test(key) ? 74 : 16);
        const total = zone => lists[zone].reduce((n, k) => n + size(k) + 2 * pad + gap, -gap);
        const starts = {left: 6, center: D.w / 2 - total('center') / 2, right: D.w - 6 - total('right')};
        const chips = this._part === 'bar' ? this.ease('bar.chips', 1, 6) : 0;
        let quick = null;
        for (const zone of ['left', 'center', 'right']) {
            let at = starts[zone];
            for (const key of lists[zone]) {
                const w = size(key) + 2 * pad, x = this.ease(`bar.x.${key}`, at, 10);
                at += w + gap;
                if (chips > 0.01)
                    this._fill(s, x, 4, w, BAR - 8, 8, white(0.1 * chips));
                if (key === 'quickSettings')
                    quick = {x, w};
                if (draws[key])
                    draws[key](x + pad);
                else if (/space.?bar/i.test(key))
                    write('Desktop 1', x + pad, 0);
                else
                    small(items[key]?.icon ?? 'application-x-addon-symbolic', items[key]?.own, x + pad);
            }
        }
        this._spot('bar', 0, 0, D.w, BAR, 0);
        if (quick)
            this._spot('quick', quick.x, 0, quick.w, BAR, 6);
    }

    // a part that slides or grows in when it is chosen
    _open(part, speed = 9) {
        return this.ease(`open.${part}`, this._part === part ? 1 : 0, speed);
    }

    _launcherWidth() {
        return this.ease('launcher.width', this._m.v('launcher.width') ?? 760) * Math.max(0.8, fit(this._desk.h));
    }

    _launcher(s) {
        const a = this._open('launcher');
        if (a < 0.01)
            return;
        const m = this._m, D = this._desk;
        const w = this._launcherWidth(), full = 232, h = 58 + (full - 58) * a;
        const x = D.w / 2 - w / 2, y = D.h * this.ease('launcher.top', m.v('launcher.top') ?? 0.2);
        const light = this._isLight(m.v('launcher.theme')), ink = al => (light ? black(al) : white(al));
        this.glass(s, x, y, w, h, 28, {
            blur: this.ease('launcher.blur', m.v('launcher.blur') ?? 40), tint: this.ease('launcher.tint', m.v('launcher.tint') ?? 0.5),
            sat: this.ease('launcher.sat', m.v('launcher.sat') ?? 1.7), light, alpha: Math.min(1, a * 2),
        });
        s.push_opacity(a);
        s.push_clip(rect(x, y, w, h));
        const name = this._names[0];
        const [tw] = this.text(s, name.slice(0, 3).toLowerCase(), x + 54, y + 29, 22, {weight: 300, middle: true, colour: ink(1)});
        this.text(s, `${name.slice(3)} — Application`, x + 54 + tw, y + 29, 22, {weight: 300, middle: true, colour: ink(0.5)});
        this._fill(s, x + 24, y + 22, 13, 13, 7, ink(0.75));
        this._fill(s, x + 26, y + 24, 9, 9, 5, light ? white(0.9) : rgba(0.17, 0.17, 0.18, 1));
        s.append_color(ink(0.1), rect(x + 16, y + 57, w - 32, 1));
        this._fill(s, x + 8, y + 68, w - 16, 58, 14, this._accent);
        this.icon(s, this._icons.dock[0], x + 20, y + 79, 36);
        this.text(s, name, x + 68, y + 78, 16, {weight: 700});
        this.text(s, 'Application', x + 68, y + 99, 13, {colour: white(0.85)});
        this.text(s, 'budget 2026.ods', x + 68, y + 142, 15, {colour: ink(0.95)});
        this.text(s, 'browser notes.md', x + 68, y + 180, 15, {colour: ink(0.95)});
        for (const dy of [142, 180])
            this._fill(s, x + 29, y + dy, 17, 21, 3, ink(0.3));
        s.pop();
        s.pop();
        this._spot('launcher', x, y, w, h, 28);
    }

    // The sidebar's and Quick Settings' glass is one material.
    _shelfGlass(theme) {
        const m = this._m, frosted = m.v('sidebar.style') === 'frosted';
        return {
            blur: this.ease('shelf.blur', (frosted ? m.v('sidebar.fblur') : m.v('sidebar.blur')) ?? 18),
            tint: this.ease('shelf.tint', (frosted ? m.v('sidebar.ftint') : m.v('sidebar.tint')) ?? 0.36),
            sat: this.ease('shelf.sat', frosted ? 1.6 : m.v('sidebar.sat') ?? 1.8), light: this._isLight(theme),
        };
    }

    // The sidebar's calendar: this month, today filled.
    _month(s, x, y, w, ink) {
        const now = new Date(), first = new Date(now.getFullYear(), now.getMonth(), 1), lead = (first.getDay() - WEEK_START + 7) % 7;
        const col = (w - 32) / 7;
        this.text(s, first.toLocaleDateString('en-GB', {month: 'long', year: 'numeric'}), x + 24, y + 18, 15, {weight: 700, colour: ink(1)});
        for (let i = 0; i < 42; i++) {
            const d = new Date(now.getFullYear(), now.getMonth(), 1 + i - lead), cx = x + 16 + col * (i % 7 + 0.5), cy = y + 70 + Math.floor(i / 7) * 36;
            const today = d.toDateString() === now.toDateString();
            if (today)
                this._fill(s, cx - 17, cy - 17, 34, 34, 17, this._accent);
            this.text(s, String(d.getDate()), cx, cy, 13, {middle: true, align: 0.5, weight: today ? 700 : 500,
                colour: today ? white(1) : ink(d.getMonth() === now.getMonth() ? 0.94 : 0.34)});
        }
        this.text(s, 'Today', x + 24, y + CAL_H - 28, 13, {middle: true, weight: 700, colour: ink(0.95)});
        this.text(s, 'Nothing planned', x + w - 24, y + CAL_H - 28, 12, {middle: true, align: 1, colour: ink(0.62)});
    }

    _sidebar(s) {
        const a = this._open('sidebar');
        const m = this._m, D = this._desk, pad = 12, pack = this._sidebarPack();
        const side = this.ease('sidebar.edge', m.v('sidebar.edge') === 'left' ? 0 : 1, 7), W = this.ease('sidebar.width', pack.width);
        if (a < 0.01)
            return;
        const g = this._shelfGlass(m.v('sidebar.theme')), ink = al => (g.light ? black(al) : white(al));
        const away = (1 - a) * (W + pad * 2) * (side > 0.5 ? 1 : -1);
        const x = pad + (D.w - W - pad * 2) * side + away;
        const draw = {
            calendar: y => this._month(s, x, y, W, ink),
            notes: (y, h) => {
                this.text(s, 'Today', x + 20, y + 18, 15, {weight: 700, colour: ink(1)});
                ['Send the slides', 'Buy milk', 'Call the bank at 18:00', 'Book the train', 'Water the plants', 'Reply to Asha'].forEach((t, i) =>
                    this.text(s, t, x + 20, y + 48 + i * 28, 14, {colour: ink(0.9)}));
                this.text(s, 'Upcoming', x + 20, y + 232, 15, {weight: 700, colour: ink(1)});
                ['Plan the demo', 'Renew the passport', 'Dentist on Friday', 'Call home', 'Pay the rent'].forEach((t, i) =>
                    this.text(s, t, x + 20, y + 262 + i * 28, 14, {colour: ink(0.9)}));
            },
            player: (y, h) => {
                const top = this.ease('player.top', m.v('sidebar.playersize') === 'large' ? 1 : 0), seek = this.ease('player.seek', m.v('sidebar.playersize') === 'small' ? 0 : 1);
                this.text(s, 'Speakers', x + 24, y + 18, 12.5, {colour: ink(0.7 * top)});
                const line = y + 18 + 26 * top;
                this.text(s, 'Golden Hour', x + 24, line, 16, {weight: 700, colour: ink(1)});
                this._fill(s, x + 24, line + 42, W - 48, 4, 2, ink(0.22 * seek));
                this._fill(s, x + 24, line + 42, (W - 48) * 0.42, 4, 2, ink(0.95 * seek));
                this._fill(s, x + 24 + (W - 48) * 0.42 - 8, line + 36, 16, 16, 8, ink(seek));
                for (const [dx, d] of [[-62, 34], [0, 44], [62, 34]])
                    this._fill(s, x + W / 2 + dx - d / 2, y + h - 38 - d / 2, d, d, d / 2, ink(dx ? 0.12 : 0.95));
            },
            downloads: (y, h) => {
                const files = ['slides-final.pdf', 'fedora-45.iso', 'photos.zip', 'talk.mp4', 'fonts.tar.xz', 'notes.epub', 'map.png', 'song.flac'];
                for (let i = 0; i < 8 && 26 + i * 35 < h; i++) {
                    this.text(s, files[i], x + 20, y + 26 + i * 35, 13, {middle: true, width: W - 170, colour: ink(1)});
                    this.text(s, i ? '8.4 MB/s' : 'Downloaded · Show', x + W - 20, y + 26 + i * 35, 13, {middle: true, align: 1, weight: 600, colour: ink(0.85)});
                }
            },
        };
        let top = Infinity, bottom = 0;
        for (const [k, p] of Object.entries(pack.places)) {
            const on = this.ease(`widget.${k}`, p.on ? 1 : 0, 9), y = this.ease(`widget.y.${k}`, p.y, 10), h = this.ease(`widget.h.${k}`, p.h, 10);
            if (on < 0.01)
                continue;
            this.glass(s, x, y, W, h, k === 'downloads' ? 20 : 28, {...g, alpha: on});
            s.push_opacity(on);
            s.push_clip(rect(x, y, W, h - 6));
            draw[k](y, h);
            s.pop();
            s.pop();
            top = Math.min(top, y);
            bottom = Math.max(bottom, y + h);
        }
        if (bottom)
            this._spot('sidebar', x, top, W, bottom - top, 28);
    }

    _quick(s) {
        const a = this._open('quick');
        if (a < 0.01)
            return;
        const m = this._m, D = this._desk, W = 370, gap = 10, x = D.w - W - 10, y = BAR + 8 - (1 - a) * 14;
        const g = {...this._shelfGlass(m.v('quick.theme')), alpha: a}, ink = al => (g.light ? black(al) : white(al));
        const theme = Gtk.IconTheme.get_for_display(this.get_display());
        const sym = name => theme.lookup_icon(name, null, 18, 2, Gtk.TextDirection.NONE, Gtk.IconLookupFlags.FORCE_SYMBOLIC);
        const table = v => (typeof v === 'object' && v ? v : {}), looks = table(m.v('quick.look'));
        const shapeOf = id => SHAPES[looks[id]?.shape] ?? SHAPES[m.v('quick.shape')] ?? 0.5;
        const iconAt = (id, usual, cx, cy, size, al = 1) => this.icon(s, iconFor(this, typeof looks[id]?.icon === 'string' ? looks[id].icon : null, usual, size), cx - size / 2, cy - size / 2, size, ink(al));
        const ids = (v, otherwise) => [...new Set((Array.isArray(v) ? v : otherwise).filter(t => typeof t === 'string'))];
        const buttons = ids(m.v('quick.buttons'), ['screenshot', 'settings', 'lock', 'power']).filter(id => BUTTON_ICONS[id]);
        const first = ids(m.v('quick.buttonsleft'), ['edit']).filter(id => BUTTON_ICONS[id] && !buttons.includes(id));
        for (const id of Object.keys(BUTTON_ICONS)) {
            const i = buttons.indexOf(id), j = first.indexOf(id), on = this.ease(`button.${id}`, i >= 0 || j >= 0 ? 1 : 0), round = 40 * this.ease(`shape.${id}`, shapeOf(id));
            const bx = this.ease(`button.x.${id}`, j >= 0 ? x + j * 50 : x + W - 40 - (buttons.length - 1 - Math.max(0, i)) * 50);
            if (on > 0.01) {
                this.glass(s, bx, y, 40, 40, round, {...g, alpha: a * on});
                iconAt(id, BUTTON_ICONS[id], bx + 20, y + 20, 18, a * on);
            }
        }
        const tiles = ids(m.v('quick.tiles'), m.tileIds.shown).filter(id => m.hasTile(id));
        const top = y + 50, size = this.ease('quick.iconsize', m.v('quick.iconsize') ?? 18);
        const spans = tiles.map(id => ({id, span: SIZES[looks[id]?.size] ?? SIZES.medium}));
        const places = flow(spans, {x, y: top, width: W, height: 60, gap, cols: COLUMNS});
        s.push_opacity(a);
        for (const id of tiles) {
            // tiles glide to their new places when they are rearranged
            const p = places.rects[id];
            const tx = this.ease(`tile.x.${id}`, p.x), ty = this.ease(`tile.y.${id}`, p.y), w = this.ease(`tile.w.${id}`, p.w), wide = clamp((w - 100) / 50, 0, 1);
            const dx = tx + 11 * wide + (w - 38) / 2 * (1 - wide);
            this.glass(s, tx, ty, w, 60, 20, {...g, alpha: 1});
            this._fill(s, dx, ty + 11, 38, 38, 38 * this.ease(`shape.${id}`, shapeOf(id)), ink(0.16));
            iconAt(id, TILE_ICONS[id] ?? 'application-x-addon-symbolic', dx + 19, ty + 30, size);
            if (wide > 0.02)
                this.text(s, tileName(id), tx + 58, ty + 30, 14, {weight: 600, middle: true, width: Math.max(1, w - 68), colour: ink(wide)});
        }
        const sy = this.ease('quick.slider', (tiles.length ? places.bottom : top - gap) + gap);
        this.glass(s, x, sy, W, 56, 20, {...g, alpha: 1});
        this._fill(s, x + 52, sy + 25, W - 74, 6, 3, ink(0.2));
        this._fill(s, x + 52, sy + 25, (W - 74) * 0.62, 6, 3, ink(0.95));
        this.icon(s, sym('audio-volume-high-symbolic'), x + 19, sy + 19, 18, ink(1));
        s.pop();
        // a notification beside it, glass or GNOME's own
        const glassy = this.ease('quick.banner', m.v('quick.banners') ? 1 : 0), nx = x - 430, ny = y;
        s.push_opacity(a);
        if (glassy < 1) {
            s.push_opacity(1 - glassy);
            this._fill(s, nx, ny, 410, 84, 20, g.light ? rgba(0.98, 0.98, 0.98, 1) : rgba(0.21, 0.21, 0.22, 1));
            s.pop();
        }
        this.glass(s, nx, ny, 410, 84, 20, {...g, alpha: glassy});
        this.icon(s, this._icons.dock[1] ?? this._icons.dock[0], nx + 18, ny + 24, 36);
        this.text(s, 'Meeting in 10 minutes', nx + 70, ny + 20, 14.5, {weight: 700, colour: ink(1)});
        this.text(s, 'Room 2, bring the slides', nx + 70, ny + 44, 13.5, {colour: ink(0.8)});
        s.pop();
        this._quickEnd = (tiles.length ? places.bottom : top) + 100;
        this._spot('quick', x, y, W, sy + 56 - y, 20);
    }

    _windows(s) {
        const a = this._open('windows');
        if (a < 0.01)
            return;
        const m = this._m, D = this._desk;
        const size = this.ease('windows.tab', m.v('windows.tabsize') ?? 64);
        const liquid = this.ease('windows.liquid', m.v('windows.liquid') ? 1 : 0);
        const icons = this._icons.dock.slice(0, 5), cell = size + 32;
        const w = cell * icons.length + 24, h = cell + 50, x = D.w / 2 - w / 2, y = D.h / 2 - 330 + (1 - a) * 16;

        const W = 620, H = 330, wx = D.w / 2 - W / 2, wy = D.h / 2 + 10;
        this._sample1(s, wx, wy, W, H, a);

        s.push_opacity(a);
        if (liquid < 1) {
            s.push_opacity(1 - liquid);
            this._fill(s, x, y, w, h, 24, rgba(0.17, 0.17, 0.18, 0.98));
            s.pop();
        }
        this.glass(s, x, y, w, h, 24, {blur: 18, tint: 0.36, sat: 1.8, alpha: liquid});
        this._fill(s, x + 12, y + 12, cell, h - 24, 16, white(0.18));
        icons.forEach((icon, i) => this.icon(s, icon, x + 12 + i * cell + 16, y + 24, size));
        this.text(s, this._names[0], x + 12 + cell / 2, y + size + 34, 13, {align: 0.5, weight: 600, width: cell - 8});
        s.pop();
    }

    // The sample window, and the way it closes.
    _sample1(s, x, y, w, h, alpha) {
        const body = () => {
            s.append_outset_shadow(rounded(x, y, w, h, 16), black(0.4), 0, 12, 0, 34);
            this._fill(s, x, y, w, h, 16, rgba(0.13, 0.13, 0.14, 1));
            s.append_color(white(0.06), rect(x + 1, y + 44, w - 2, 1));
            for (const [i, c] of [[1, 0.42, 0.38], [1, 0.75, 0.25], [0.35, 0.82, 0.4]].entries())
                this._fill(s, x + 18 + i * 22, y + 16, 13, 13, 7, rgba(...c, 1));
            for (const [i, len] of [0.55, 0.82, 0.7, 0.35].entries())
                this._fill(s, x + 28, y + 76 + i * 34, (w - 56) * len, 12, 6, white(i ? 0.16 : 0.34));
        };
        const d = this._demo, run = d?.t ?? 0, time = (this._m.v('windows.closetime') ?? 600) / 1000;
        const p = d ? clamp((run - 0.45) / time, 0, 1) : 0;
        const back = d && run > 0.45 + time ? clamp((run - 0.45 - time) / 0.35, 0, 1) : 0;
        s.push_opacity(alpha);
        if (back > 0) {
            s.push_opacity(back);
            body();
            s.pop();
        } else if (p === 0) {
            body();
        } else if (p < 1 && d.style === 'pixels') {
            const cell = 22;
            body();
            // cells go one by one: what is behind shows again
            const D = this._desk;
            for (let i = 0; i * cell < w; i++) {
                for (let j = 0; j * cell < h; j++) {
                    const seed = Math.abs(Math.sin(i * 12.9898 + j * 78.233) * 43758.5453) % 1;
                    if (seed < p * 1.05) {
                        s.push_clip(rect(x + i * cell, y + j * cell, Math.min(cell, w - i * cell), Math.min(cell, h - j * cell)));
                        this._wallpaper.draw(s, D.w, D.h);
                        s.pop();
                    }
                }
            }
        } else if (p < 1) {
            const mist = d.style === 'mist';
            s.push_opacity((1 - p) ** (mist ? 1.4 : 1));
            s.push_blur(p * (mist ? 34 : 12));
            s.save();
            const grow = mist ? 1 + p * 0.06 : 1;
            s.translate(new Graphene.Point({x: x + w / 2, y: y + h / 2 - (mist ? p * 26 : 0)}));
            s.scale(grow, grow);
            s.translate(new Graphene.Point({x: -(x + w / 2), y: -(y + h / 2)}));
            body();
            s.restore();
            s.pop();
            s.pop();
        }
        s.pop();
    }

    _terminal(s) {
        const a = this._open('terminal');
        if (a < 0.01)
            return;
        const kitty = this._m.stores.kitty, D = this._desk;
        const W = 740, H = 420, x = D.w / 2 - W / 2, y = D.h / 2 - H / 2 + (1 - a) * 18;
        const colour = (key, al = 1) => {
            const c = hex(kitty.get(key));
            return c ? rgba(...c, al) : white(al);
        };
        const bg = hex(kitty.get('background')) ?? [0.11, 0.11, 0.12];
        const size = this.ease('term.size', (this._m.v('terminal.size') ?? 11) * 96 / 72), line = size * 1.42;
        s.push_opacity(a);
        s.append_outset_shadow(rounded(x, y, W, H, 14), black(0.45), 0, 14, 0, 40);
        this._fill(s, x, y, W, H, 14, rgba(...bg, this.ease('term.opacity', this._m.v('terminal.opacity') ?? 1)));
        s.append_border(rounded(x, y, W, H, 14), [1, 1, 1, 1], Array(4).fill(white(0.12)));
        s.push_clip(rect(x, y, W, H));
        let at = y + 18;
        const put = (...pieces) => {
            let cx = x + 18;
            for (const [text, key, weight = 400] of pieces)
                cx += this.text(s, text, cx, at, size, {mono: true, weight, colour: colour(key)})[0];
            at += line;
            return cx;
        };
        put(['~/goldengate ', 'color12', 700], ['main ', 'color5'], ['❯ ', 'color10'], ['ls', 'foreground']);
        put(['app  desktop  lucent  terminal', 'color12']);
        put(['~/goldengate ', 'color12', 700], ['main ', 'color5'], ['❯ ', 'color10'], ['git status', 'foreground']);
        put(['nothing to commit, ', 'foreground'], ['working tree clean', 'color2']);
        const cx = put(['~/goldengate ', 'color12', 700], ['main ', 'color5'], ['❯ ', 'color10']);
        const shape = this._m.v('terminal.cursor'), cw = size * 0.6, top = at - line;
        const bw = this.ease('term.cw', shape === 'beam' ? 2 : cw), bh = this.ease('term.ch', shape === 'underline' ? 2.5 : size * 1.25);
        s.append_color(colour('cursor'), rect(cx, top + size * 1.3 - bh, bw, bh));
        s.pop();
        s.pop();
        this._spot('terminal', x, y, W, H, 14);
    }

    _lock(s, a) {
        const D = this._desk, soft = this._wallpaper.soft;
        s.push_opacity(a);
        this._wallpaper.draw(s, D.w, D.h, soft);
        s.append_color(black(0.28), rect(0, 0, D.w, D.h));
        const now = GLib.DateTime.new_now_local(), y = D.h * 0.26 - (1 - a) * 40;
        this.text(s, now.format('%H:%M'), D.w / 2, y, 150, {weight: 700, align: 0.5});
        this.text(s, now.format('%A %-d %B'), D.w / 2, y + 190, 34, {weight: 500, align: 0.5});
        if (this._m.lockExtras && this._lockQuote)
            this.text(s, `“${this._lockQuote}”`, D.w / 2, y + 268, 26, {weight: 400, align: 0.5, colour: white(0.86)});
        const auto = this.ease('lock.auto', (this._m.v('lock.length') ?? 0) > 0 ? 1 : 0);
        const w = 380, h = 62, x = D.w / 2 - w / 2, fy = D.h * 0.68;
        this._fill(s, x, fy, w, h, h / 2, white(0.16));
        for (let i = 0; i < 6; i++)
            this._fill(s, x + 34 + i * 24, fy + h / 2 - 5, 10, 10, 5, white(0.95));
        this.text(s, 'Enter', x + w - 28, fy + h / 2, 20, {middle: true, align: 1, colour: white(0.7 * (1 - auto))});
        this.text(s, 'Unlocks by itself', D.w / 2, fy + h + 20, 20, {align: 0.5, colour: white(0.8 * auto)});
        s.pop();
    }
});

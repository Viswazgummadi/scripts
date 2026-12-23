// SPDX-License-Identifier: GPL-3.0-or-later
// The Player block, under the notes: the music that is playing (or paused), to control it without
// going to the app. There while a player has a track open; gone when none has. Laid out like the
// media card of One UI's notification shade: the album art is the card.
//
//   ╭──────────────────────────────────────────╮  behind it all: the album art, filling the card,
//   │  Speakers                            ♫   │  under an even scrim. Top: where the sound goes,
//   │  Title  •  Artist  •  Album  ♫  Title…   │  the app (click: its window). One line scrolls
//   │  ∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿●────────────────────    │  title, artists and album, the app's icon at
//   │  01:42                           03:58   │  the seam. The played part ripples while the
//   │   ⤨      (⏮)      (⏸)      (⏭)     ⟲    │  music plays and lies flat while paused or
//   ╰──────────────────────────────────────────╯  dragged; it and the dot take the art's colour.
//
// The players come from mpris.js (shared with Lucent Tiles), the art and its colour from art.js,
// what a player really supports from caps.js; the title scrolls with marquee.js.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {accentColor, artPath, artStyle} from '../art.js';
import {markUnsupported, supports} from '../caps.js';
import {Marquee} from '../marquee.js';
import {MprisWatcher} from '../mpris.js';
import {arrangement} from '../core/stack.js';
import {GlassBlock} from './block.js';
import {EASE, SMOOTH, EASE_IN, ms} from './theme.js';

export const RADIUS = 34;
const TICK_MS = 250; // the time, while the sidebar is out
const SYNC_S = 2; // most players never announce their position: ask, while one plays
const VERIFY_MS = 900; // how long a player gets to apply shuffle/repeat before we call it unsupported
const BACKDROP = {playing: 255, paused: 190}; // the art behind the block
const PAD_X = 24; // the card's padding left and right (ln-player-box)
const SEP = '  •  ';

const two = n => String(n).padStart(2, '0');
function fmt(us) {
    const s = Math.max(0, Math.floor(us / 1e6));
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

// Where the sound goes, in a word or two: the output's port ("Headphones", "Speakers") or device.
function outputName(control) {
    const sink = control?.get_default_sink?.();
    if (!sink)
        return 'This computer';
    const port = sink.get_ports?.().length ? sink.get_port?.() : null;
    return port?.human_port || sink.get_description() || 'This computer';
}

function appOf(st) {
    return st?.desktopEntry ? Shell.AppSystem.get_default().lookup_app(`${st.desktopEntry}.desktop`) : null;
}

// GType names unique per loaded copy (a development reload imports a fresh one).
const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);
const tn = name => `LucentShelf_${name}_${SUFFIX}`;

// The art behind the block, under an even scrim (a little darker on the left, where the words
// start), the same all the way down: the card ends where the block ends, as on a phone.
const ArtScrim = GObject.registerClass({GTypeName: tn('ArtScrim')},
class ArtScrim extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', null);
        s.set_replace(`
            vec4 c = texture2D(cogl_sampler0, cogl_tex_coord_in[0].st);
            float x = cogl_tex_coord_in[0].s;
            c.rgb *= mix(0.44, 0.58, smoothstep(0.0, 1.0, x));
            cogl_color_out = c * cogl_color_in.a;`);
        return s;
    }
});

// GNOME's slider (drag, click, scroll, keys), drawn the way Android's media card draws its seek
// bar: the played part is a wave that travels while the music plays (with a soft glow under it),
// the rest a flat line, and a round dot with a light ring marks where it is. The wave lies down
// (eases flat) while paused or dragged. Colours: played part and dot in
// -barlevel-active-background-color, the rest in -barlevel-background-color, the ring in
// -thumb-ring-color; sizes in -barlevel-height (the stroke), -wave-amplitude, -wave-length,
// -slider-handle-radius (the dot) and -thumb-ring (the ring's width).
const WaveBar = GObject.registerClass({GTypeName: tn('WaveBar')},
class WaveBar extends Slider.Slider {
    _init() {
        super._init(0);
        this.add_style_class_name('ln-seek');
        this.x_expand = true;
        this.y_align = Clutter.ActorAlign.CENTER;
        this._amp = 0; // 0 flat .. 1 full wave
        this._ampTo = 0;
        this._phase = 0; // in wave lengths
        this._motion = false;
        this._timeline = new Clutter.Timeline({actor: this, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._frame());
        this.connect('destroy', () => {
            this._timeline?.stop();
            this._timeline = null;
        });
    }

    // on: the wave is up (playing, not dragged); motion: it may move (someone looks, animations on)
    setWave(on, motion) {
        this._ampTo = on ? 1 : 0;
        this._motion = motion;
        if (!this._timeline)
            return;
        if (!motion) {
            this._timeline.stop();
            this._amp = this._ampTo;
            this.queue_repaint();
        } else if (!this._timeline.is_playing() && (this._amp !== this._ampTo || this._ampTo > 0)) {
            this._timeline.start();
        }
    }

    _frame() {
        const dt = Math.min(0.1, this._timeline.get_delta() / 1000);
        this._amp += (this._ampTo - this._amp) * (1 - Math.exp(-dt / 0.09));
        if (Math.abs(this._amp - this._ampTo) < 0.01)
            this._amp = this._ampTo;
        if (this._amp > 0)
            this._phase = (this._phase + dt * 0.55) % 1;
        else if (this._ampTo === 0)
            this._timeline.stop();
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const node = this.get_theme_node();
        const [w, h] = this.get_surface_size();
        const len = (name, min) => Math.max(min, node.get_length(name));
        const stroke = len('-barlevel-height', 1);
        const amp = len('-wave-amplitude', 0) * this._amp;
        const wl = len('-wave-length', 4);
        const ringW = len('-thumb-ring', 0);
        const rest = node.get_color('-barlevel-background-color');
        const played = node.get_color('-barlevel-active-background-color');
        const ring = node.get_color('-thumb-ring-color');
        const r = this._handleRadius; // the slider maps the pointer on [r, w - r]: draw on the same
        const x = r + (w - 2 * r) * (this._maxValue > 0 ? this._value / this._maxValue : 0);
        const y = h / 2;
        if (this.get_text_direction() === Clutter.TextDirection.RTL) {
            cr.translate(w, 0);
            cr.scale(-1, 1);
        }
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        // the rest: a flat line from the dot to the end
        if (w - stroke / 2 > x) {
            cr.setLineWidth(stroke);
            cr.setSourceColor(rest);
            cr.moveTo(x, y);
            cr.lineTo(w - stroke / 2, y);
            cr.stroke();
        }
        // the played part: a wave that grows out of a flat start and lands flat at the dot,
        // drawn twice: wide and faint (the glow), then the line itself
        const x0 = stroke / 2, x1 = x;
        if (x1 > x0) {
            const taper = wl / 2;
            const path = () => {
                cr.moveTo(x0, y);
                for (let px = x0 + 1; px <= x1; px += 1) {
                    const env = amp ? Math.min(1, (px - x0) / taper, (x1 - px) / taper) : 0;
                    cr.lineTo(px, y + amp * Math.max(0, env) * Math.sin(2 * Math.PI * ((px - x0) / wl - this._phase)));
                }
                cr.lineTo(x1, y);
            };
            for (const [width, alpha] of [[stroke * 3.2, 0.16], [stroke * 2, 0.22], [stroke, 1]]) {
                cr.setLineWidth(width);
                cr.setSourceRGBA(played.red / 255, played.green / 255, played.blue / 255, played.alpha / 255 * alpha);
                path();
                cr.stroke();
            }
        }
        // where it is: a dot with a light ring
        cr.newSubPath();
        cr.arc(x, y, r, 0, 2 * Math.PI);
        cr.setSourceColor(ring);
        cr.fill();
        cr.newSubPath();
        cr.arc(x, y, Math.max(1, r - ringW), 0, 2 * Math.PI);
        cr.setSourceColor(played);
        cr.fill();
        cr.$dispose();
    }
});

function button(icon, cls, label, onClick) {
    const b = new St.Button({style_class: `ln-pbtn ${cls}`, can_focus: true, accessible_name: label,
        child: new St.Icon({icon_name: icon}), y_align: Clutter.ActorAlign.CENTER});
    b.child.x_align = b.child.y_align = Clutter.ActorAlign.CENTER;
    b.set_pivot_point(0.5, 0.5);
    b.connect('clicked', () => onClick(b));
    return b;
}

// [r, g, b] 0..1 -> css
const css = (c, a = 1) => `rgba(${c.map(v => Math.round(v * 255)).join(', ')}, ${a})`;

export class Player {
    constructor({layer, config}) {
        this._layer = layer;
        this._config = config;
        this._name = null; // the player shown
        this._active = false; // the sidebar is out
        this._dragging = false;
        this._remaining = false;
        this._shownTitle = null;
        this._artUrl = undefined;
        this._artFile = null;
        this._accent = null;
        this._playing = false;
        this._tickId = 0;
        this._syncId = 0;
        this._verifyIds = new Set();

        // layers: two backdrops (cross-fade on a new track), the content
        this._content = new St.Widget({style_class: 'ln-player', layout_manager: new Clutter.BinLayout()});
        const content = this._content;
        this._bgs = [0, 1].map(() => {
            const bg = new St.Bin({style_class: 'ln-player-bg', x_expand: true, y_expand: true, opacity: 0});
            bg.add_effect(new ArtScrim());
            content.add_child(bg);
            return bg;
        });
        this._bgOn = 0;
        const box = new St.BoxLayout({style_class: 'ln-player-box', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true});
        content.add_child(box);

        // Speakers                         ♫      (where the sound goes; the app: click for its window)
        const top = new St.BoxLayout({style_class: 'ln-player-top'});
        this._output = new St.Label({style_class: 'ln-player-output', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._output.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        top.add_child(this._output);
        this._appIcon = new St.Icon({style_class: 'ln-player-app-icon'});
        this._appBtn = new St.Button({style_class: 'ln-player-app-btn', child: this._appIcon, can_focus: true,
            accessible_name: 'Show the player', y_align: Clutter.ActorAlign.CENTER});
        this._appBtn.connect('clicked', () => this._appMenuToggle());
        top.add_child(this._appBtn);
        box.add_child(top);
        this._top = top;

        // Title  •  Artist  •  Album   ♫   Title …   (scrolls while it plays)
        this._seamIcon = new St.Icon({style_class: 'ln-player-seam'});
        this._title = new Marquee({width: this._lineRoom(), styleClass: 'ln-player-title', seam: this._seamIcon});
        this._title.textWidth = this._lineRoom();
        this._title.add_style_class_name('ln-player-line');
        box.add_child(this._title);

        // ∿∿∿∿●────, the times under the line's ends (the total, clicked: time left)
        this._progress = new St.BoxLayout({style_class: 'ln-player-progress', orientation: Clutter.Orientation.VERTICAL});
        this._seek = new WaveBar();
        const times = new St.BoxLayout({style_class: 'ln-player-times'});
        this._elapsed = new St.Label({style_class: 'ln-player-time', x_expand: true});
        this._total = new St.Label({style_class: 'ln-player-time'});
        const totalBtn = new St.Button({style_class: 'ln-player-time-btn', child: this._total, can_focus: false});
        totalBtn.connect('clicked', () => {
            this._remaining = !this._remaining;
            this.tick();
        });
        times.add_child(this._elapsed);
        times.add_child(totalBtn);
        this._progress.add_child(this._seek);
        this._progress.add_child(times);
        box.add_child(this._progress);

        // ⤨  (⏮)  (⏯)  (⏭)  ⟲     five even slots; a mode the player cannot do leaves its slot empty
        this._shuffle = button('media-playlist-shuffle-symbolic', 'ln-pbtn-mode', 'Shuffle', b => {
            this._bounce(b);
            this._toggleVerified('shuffle', st => this._mpris.setShuffle(st, !st.shuffle), st => st.shuffle);
        });
        this._prev = button('media-skip-backward-symbolic', 'ln-pbtn-round', 'Previous', b => {
            this._bounce(b);
            this._mpris.previous(this._st());
        });
        this._play = button('media-playback-start-symbolic', 'ln-pbtn-round ln-pbtn-play', 'Play', b => {
            this._bounce(b);
            this._mpris.playPause(this._st());
        });
        this._next = button('media-skip-forward-symbolic', 'ln-pbtn-round', 'Next', b => {
            this._bounce(b);
            this._mpris.next(this._st());
        });
        this._repeat = button('media-playlist-repeat-symbolic', 'ln-pbtn-mode', 'Repeat', b => {
            this._bounce(b);
            this._toggleVerified('loop', st => this._mpris.setLoop(st,
                {None: 'Playlist', Playlist: 'Track', Track: 'None'}[st.loop] ?? 'None'), st => st.loop);
        });
        const controls = new St.BoxLayout({style_class: 'ln-player-controls'});
        controls.layout_manager.homogeneous = true;
        for (const b of [this._shuffle, this._prev, this._play, this._next, this._repeat]) {
            b.x_align = Clutter.ActorAlign.CENTER;
            controls.add_child(new St.Bin({child: b, x_expand: true}));
        }
        box.add_child(controls);

        this._seek.connect('drag-begin', () => {
            this._dragging = true;
            const st = this._st();
            this._dragTrack = st ? `${st.name}|${st.trackId}|${st.title}` : null;
            this._syncWave();
        });
        this._seek.connect('drag-end', () => {
            this._dragging = false;
            const st = this._st();
            if (st && `${st.name}|${st.trackId}|${st.title}` === this._dragTrack)
                this._mpris.setPosition(st, this._seek.value * st.length);
            this._dragTrack = null;
            this._syncWave();
            this.tick();
        });
        this._seek.connect('notify::value', () => {
            if (this._dragging)
                this.tick();
        });

        this.block = new GlassBlock({content, radius: RADIUS, styleClass: 'ln-player-block', config,
            column: layer.column});
        this.actor = this.block.actor;
        this.actor.connect('notify::mapped', () => this._syncWave());

        this._mixer = Volume.getMixerControl();
        this._mixer.connectObject('default-sink-changed', () => this._watchSink(), this);
        this._watchSink();

        this._mpris = new MprisWatcher(() => this._changed());
        this.configChanged();
    }

    // The title's room: the block less its padding.
    _lineRoom() {
        return arrangement(this._config.v).width - 2 * PAD_X;
    }

    // The size chosen: small keeps the title and the buttons, medium the seek line too.
    configChanged() {
        this._size = arrangement(this._config.v).playerSize;
        this._top.visible = this._size === 'large';
        this._title.textWidth = this._lineRoom();
        this._progress.visible = this._size !== 'small' && (this._st()?.length ?? 0) > 0;
        this.tick();
    }

    // The output's name on top, kept up to date (another sink, or headphones plugged in).
    _watchSink() {
        this._sink?.disconnectObject(this);
        this._sink = this._mixer.get_default_sink();
        this._sink?.connectObject('notify::port', () => this._syncOutput(),
            'notify::description', () => this._syncOutput(), this);
        this._syncOutput();
    }

    _syncOutput() {
        this._output.text = outputName(this._mixer);
    }

    _st() {
        return this._name ? this._mpris.get(this._name) : null;
    }

    // ---- size and presence ----------------------------------------------------------------------
    naturalHeight(width) {
        return this._name ? this.block.content.get_preferred_height(width)[1] : 0;
    }

    _changed() {
        const cur = this._mpris.current;
        const was = this._name;
        if (cur) {
            if (cur.name !== this._name)
                this._shownTitle = null;
            this._name = cur.name;
            this._show(cur);
        } else {
            this._name = null;
        }
        if (Boolean(was) !== Boolean(this._name))
            this._layer.column.queueResize();
        this._syncTimers();
    }

    // The sidebar came out or went away: the time only moves while someone can see it.
    set active(on) {
        if (on === this._active)
            return;
        this._active = on;
        this._title.paused = !on;
        if (on) {
            const st = this._st();
            this._mpris.syncPosition(st);
            this.tick();
        }
        this._syncTimers();
        this._syncWave();
    }

    _syncTimers() {
        const run = this._active && Boolean(this._name);
        if (run && !this._tickId) {
            this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
                this.tick();
                return GLib.SOURCE_CONTINUE;
            });
            this._syncId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SYNC_S, () => {
                const st = this._st();
                if (st?.status === 'Playing')
                    this._mpris.syncPosition(st);
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!run && this._tickId) {
            this._stopTimers();
        }
    }

    _stopTimers() {
        for (const id of [this._tickId, this._syncId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._tickId = this._syncId = 0;
    }

    // ---- what it shows --------------------------------------------------------------------------
    _show(st) {
        const playing = st.status === 'Playing';
        const app = appOf(st);
        for (const icon of [this._appIcon, this._seamIcon]) {
            if (app)
                icon.gicon = app.get_icon();
            else
                icon.icon_name = 'audio-x-generic-symbolic';
        }
        this._appName = app?.get_name() ?? st.identity;
        this._appBtn.accessible_name = `${this._appName} menu`;
        const state = st.status === 'Stopped' ? 'stopped' : playing ? '' : 'paused';
        this._setTitle([st.title, st.artists.join(', '), st.album, state].filter(Boolean).join(SEP));
        this._title.still = !playing;
        this._setArt(st.artUrl);
        this._applyDim(playing);

        this._play.child.icon_name = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._play.accessible_name = playing ? 'Pause' : 'Play';
        this._play.child.translation_x = playing ? 0 : 1;
        for (const [b, can] of [[this._prev, st.canPrev], [this._next, st.canNext],
            [this._play, st.canControl && (playing || st.canPlay)]]) {
            b.reactive = can;
            b.opacity = can ? 255 : 90;
        }
        // shuffle and repeat, the outer slots; one the player cannot do is not there (its slot stays)
        const canShuffle = st.shuffle !== null && st.canControl && supports(st.identity, 'shuffle') !== false;
        const canLoop = st.loop !== null && st.canControl && supports(st.identity, 'loop') !== false;
        for (const [b, can] of [[this._shuffle, canShuffle], [this._repeat, canLoop]]) {
            b.opacity = can ? 255 : 0;
            b.reactive = b.can_focus = can;
        }
        this._shuffle.checked = canShuffle && Boolean(st.shuffle);
        this._repeat.child.icon_name = st.loop === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
        this._repeat.checked = canLoop && (st.loop === 'Playlist' || st.loop === 'Track');
        this._syncWave();
        this.tick();
    }

    // The wave is up while the music plays (not while the line is dragged), and only moves while
    // the sidebar is out and animations are on.
    _syncWave() {
        const st = this._st();
        this._seek.setWave(Boolean(st) && st.status === 'Playing' && !this._dragging,
            this._active && this.actor.mapped && ms(1000, this._config.v) > 0);
    }

    tick() {
        const st = this._st();
        if (!st)
            return;
        const has = st.length > 0 && this._size !== 'small';
        this._progress.visible = has;
        if (!has)
            return;
        const pos = this._dragging ? this._seek.value * st.length : this._mpris.positionOf(st);
        if (!this._dragging)
            this._seek.value = Math.min(1, pos / st.length);
        this._seek.reactive = st.canSeek;
        this._elapsed.text = fmt(pos);
        this._total.text = this._remaining ? `-${fmt(st.length - pos)}` : fmt(st.length);
    }

    // The app's corner icon opens a small menu, like its tray icon: Open (its window) or Quit (the app).
    _appMenuToggle() {
        if (!this._appMenu) {
            this._appMenu = new PopupMenu.PopupMenu(this._appBtn, 0.5, St.Side.TOP);
            this._appMenu.addAction('Open', () => this._bringForward());
            this._appMenu.addAction('Quit', () => this._quitApp());
            Main.uiGroup.add_child(this._appMenu.actor);
            this._appMenu.actor.hide();
            this._appMenuManager = new PopupMenu.PopupMenuManager(this._appBtn);
            this._appMenuManager.addMenu(this._appMenu);
        }
        this._appMenu.toggle();
    }

    _quitApp() {
        const st = this._st();
        if (st?.canQuit)
            this._mpris.quit(st);
        else
            appOf(st)?.request_quit();
    }

    _bringForward() {
        const st = this._st();
        const app = appOf(st);
        if (app)
            app.activate();
        else
            this._mpris.raise(st);
    }

    _bounce(actor) {
        const d = ms(260, this._config.v);
        if (!d)
            return;
        actor.remove_transition('scale-x');
        actor.remove_transition('scale-y');
        actor.set({scale_x: 0.86, scale_y: 0.86});
        actor.ease({scale_x: 1, scale_y: 1, duration: d, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    // Shuffle / repeat: some players accept a change and ignore it (Spotify). Check, and if nothing
    // happened, remember it and hide the button (keeping its space, so nothing jumps).
    _toggleVerified(feature, apply, read) {
        const st = this._st();
        if (!st)
            return;
        const before = read(st);
        apply(st);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VERIFY_MS, () => {
            this._verifyIds.delete(id);
            const now = this._mpris.get(st.name);
            if (now && read(now) === before) {
                markUnsupported(now.identity, feature);
                if (this._st() === now)
                    this._show(now);
            }
            return GLib.SOURCE_REMOVE;
        });
        this._verifyIds.add(id);
    }

    // A new title: fade out, swap, slide up into place.
    _setTitle(title) {
        const d = this.actor.mapped ? ms(120, this._config.v) : 0;
        if (this._shownTitle === null || !d) {
            this._title.remove_all_transitions();
            this._title.set({opacity: 255, translation_y: 0});
            this._title.text = title;
            this._shownTitle = title;
            return;
        }
        if (title === this._shownTitle)
            return;
        this._shownTitle = title;
        this._title.remove_all_transitions();
        this._title.ease({
            opacity: 0, translation_y: -4, duration: d, mode: EASE_IN,
            onStopped: () => {
                this._title.text = title;
                this._title.translation_y = 8;
                this._title.ease({opacity: 255, translation_y: 0, duration: ms(260, this._config.v), mode: SMOOTH});
            },
        });
    }

    _setArt(url) {
        url ||= null;
        if (url === this._artUrl)
            return;
        this._artUrl = url;
        artPath(url).then(path => {
            if (this._artUrl !== url || !this.actor)
                return;
            this._artFile = path;
            this._accent = path ? accentColor(path) : null;
            this._content.remove_style_class_name('ln-player-art');
            if (path)
                this._content.add_style_class_name('ln-player-art');
            this._paintAccent();
            this._setBackdrop(path);
        });
    }

    // The art's colour on the wave and its dot (One UI); without art or with no colour in it,
    // the block's own ink.
    _paintAccent() {
        const c = this._accent;
        this._seek.style = c ? `-barlevel-active-background-color: ${css(c)};` : null;
    }

    // Playing or paused: how strongly the art shows.
    _applyDim(playing) {
        this._playing = playing;
        const d = this.actor.mapped ? ms(320, this._config.v) : 0;
        const bg = this._bgs[this._bgOn];
        if (this._bgKey)
            bg.ease({opacity: playing ? BACKDROP.playing : BACKDROP.paused, duration: d, mode: EASE});
    }

    _setBackdrop(path) {
        const style = path ? artStyle(path) : null;
        const key = style ?? '';
        if (key === this._bgKey)
            return;
        this._bgKey = key;
        const d = this.actor.mapped ? ms(320, this._config.v) : 0;
        const next = this._bgs[1 - this._bgOn], cur = this._bgs[this._bgOn];
        this._bgOn = 1 - this._bgOn;
        next.remove_all_transitions();
        cur.remove_all_transitions();
        if (style) {
            next.style = style;
            next.opacity = 0;
            next.ease({opacity: this._playing ? BACKDROP.playing : BACKDROP.paused, duration: d, mode: EASE});
        }
        cur.ease({opacity: 0, duration: d, mode: EASE});
    }

    devState() {
        const st = this._st();
        return {
            name: this._name, active: this._active, status: st?.status ?? null, title: this._title.text,
            output: this._output.text, app: this._appName, elapsed: this._elapsed.text, total: this._total.text,
            art: this._artFile, accent: this._accent, timers: Boolean(this._tickId),
            wave: {amp: this._seek._amp, to: this._seek._ampTo, moving: this._seek._timeline?.is_playing() ?? false},
        };
    }

    destroy() {
        this._appMenu?.destroy();
        this._appMenuManager = null;
        this._appMenu = null;
        this._stopTimers();
        for (const id of this._verifyIds)
            GLib.source_remove(id);
        this._verifyIds.clear();
        this._mixer.disconnectObject(this);
        this._sink?.disconnectObject(this);
        this._sink = this._mixer = null;
        this._mpris.destroy();
        this._mpris = null;
        this.block.destroy();
        this.actor = null;
        this._layer = null;
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The Player block, under the notes: the music that is playing (or paused), to control it without
// going to the app. There while a player has a track open; gone when none has.
//
//   ╭────────────────────────────────────────╮  behind it all: the album art, darkened, fading
//   │ ┌────┐ Track title (scrolls)   Spotify │  out towards the bottom (fainter while paused)
//   │ │art │ Artist · paused                 │  click the art: the player's window
//   │ └────┘                                 │
//   │ 1:42 ━━━━━━━━━◯──────────────── 3:58   │  drag or click to seek
//   │      ⤨   (⏮)   (⏸)   (⏭)   ⟲          │  a control the player lacks keeps its slot
//   ╰────────────────────────────────────────╯
//
// The players come from mpris.js (shared with Lucent Tiles), the art from art.js, what a player
// really supports from caps.js; the title scrolls with marquee.js.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import {artPath, artStyle, thumbPath} from '../art.js';
import {markUnsupported, supports} from '../caps.js';
import {Marquee} from '../marquee.js';
import {MprisWatcher} from '../mpris.js';
import {WIDTH} from '../core/stack.js';
import {GlassBlock} from './block.js';
import {EASE, SMOOTH, EASE_IN, ms} from './theme.js';

export const RADIUS = 24;
const TICK_MS = 250; // the time and the ring, while the sidebar is out
const SYNC_S = 2; // most players never announce their position: ask, while one plays
const VERIFY_MS = 900; // how long a player gets to apply shuffle/repeat before we call it unsupported
const BACKDROP = {playing: 140, paused: 102}; // the art behind the block: 0.55 / 0.4
const ART_PAUSED = 204; // the cover while paused: 0.8
// the title's room: the block less its padding, the cover and the gaps around the app's name
const TITLE_ROOM = WIDTH - 2 * 16 - 56 - 2 * 12;

function fmt(us) {
    const s = Math.max(0, Math.floor(us / 1e6));
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function appOf(st) {
    return st?.desktopEntry ? Shell.AppSystem.get_default().lookup_app(`${st.desktopEntry}.desktop`) : null;
}

// GType names unique per loaded copy (a development reload imports a fresh one).
const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);
const tn = name => `LucentShelf_${name}_${SUFFIX}`;

// The art behind the block fades out towards the bottom (opaque to 10 %, gone at 85 %), so it
// melts into the glass instead of ending in an edge.
const ArtFade = GObject.registerClass({GTypeName: tn('ArtFade')},
class ArtFade extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', null);
        s.set_replace(`
            vec4 c = texture2D(cogl_sampler0, cogl_tex_coord_in[0].st);
            float a = 1.0 - smoothstep(0.1, 0.85, cogl_tex_coord_in[0].t);
            cogl_color_out = c * a * cogl_color_in.a;`);
        return s;
    }
});

// GNOME's slider (drag, click, scroll, keys), drawn as a thin track with a ring for the handle:
// the played part and the ring's stroke in -barlevel-active-background-color, the rest and the
// ring's fill in -barlevel-background-color.
const SeekBar = GObject.registerClass({GTypeName: tn('SeekBar')},
class SeekBar extends Slider.Slider {
    _init() {
        super._init(0);
        this.add_style_class_name('ln-seek');
        this.x_expand = true;
        this.y_align = Clutter.ActorAlign.CENTER;
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const node = this.get_theme_node();
        const [w, h] = this.get_surface_size();
        const track = Math.max(1, node.get_length('-barlevel-height'));
        const r = this._handleRadius;
        const stroke = Math.max(1, node.get_length('-slider-handle-border-width'));
        const rest = node.get_color('-barlevel-background-color');
        const played = node.get_color('-barlevel-active-background-color');
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        let x = r + (w - 2 * r) * (this._maxValue > 0 ? this._value / this._maxValue : 0);
        if (rtl)
            x = w - x;
        const y = h / 2;
        const bar = (x1, x2, color) => {
            if (x2 - x1 <= 0)
                return;
            const rr = track / 2;
            cr.setSourceColor(color);
            cr.newSubPath();
            cr.arc(x1 + rr, y, rr, Math.PI / 2, 3 * Math.PI / 2);
            cr.arc(x2 - rr, y, rr, -Math.PI / 2, Math.PI / 2);
            cr.closePath();
            cr.fill();
        };
        const [lo, hi] = rtl ? [x, w] : [0, x];
        bar(0, w, rest);
        bar(lo, hi, played);
        // the ring: an opaque fill would hide the track's ends under it; a ring shows the time
        cr.setSourceColor(rest);
        cr.arc(x, y, r - stroke / 2, 0, 2 * Math.PI);
        cr.fillPreserve();
        cr.setSourceColor(played);
        cr.setLineWidth(stroke);
        cr.stroke();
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
        this._thumbFor = undefined;
        this._thumbIdle = 0;
        this._tickId = 0;
        this._syncId = 0;
        this._verifyIds = new Set();

        // layers: two backdrops (cross-fade on a new track), the content
        const content = new St.Widget({style_class: 'ln-player', layout_manager: new Clutter.BinLayout()});
        this._bgs = [0, 1].map(() => {
            const bg = new St.Bin({style_class: 'ln-player-bg', x_expand: true, y_expand: true, opacity: 0});
            bg.add_effect(new ArtFade());
            content.add_child(bg);
            return bg;
        });
        this._bgOn = 0;
        const box = new St.BoxLayout({style_class: 'ln-player-box', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true});
        content.add_child(box);

        // [cover]  title / artist  app
        const head = new St.BoxLayout({style_class: 'ln-player-head'});
        this._cover = new St.Button({style_class: 'ln-cover', can_focus: true, accessible_name: 'Show the player',
            y_align: Clutter.ActorAlign.CENTER});
        const coverLayers = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._appIcon = new St.Icon({style_class: 'ln-cover-icon', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._thumbs = [0, 1].map(() => new St.Bin({style_class: 'ln-cover-img', x_expand: true, y_expand: true, opacity: 0}));
        this._thumbOn = 0;
        coverLayers.add_child(this._appIcon);
        for (const t of this._thumbs)
            coverLayers.add_child(t);
        this._cover.set_child(coverLayers);
        this._cover.connect('clicked', () => this._bringForward());
        // the thumbnail is made for the cover's exact device pixels, known once it is on stage
        // (later, not from inside a layout pass)
        const queueThumb = () => {
            if (this._thumbIdle || !this._cover.mapped)
                return;
            this._thumbIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._thumbIdle = 0;
                this._applyThumb();
                return GLib.SOURCE_REMOVE;
            });
        };
        this._cover.connect('notify::mapped', queueThumb);
        this._cover.connect('notify::allocation', queueThumb);

        this._info = new St.BoxLayout({style_class: 'ln-player-info', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._title = new Marquee({width: TITLE_ROOM - 50, styleClass: 'ln-player-title'});
        this._artist = new St.Label({style_class: 'ln-player-artist'});
        this._artist.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        this._info.add_child(this._title);
        this._info.add_child(this._artist);
        this._app = new St.Label({style_class: 'ln-player-app', y_align: Clutter.ActorAlign.START});
        head.add_child(this._cover);
        head.add_child(this._info);
        head.add_child(this._app);
        box.add_child(head);

        // 1:42 ━━━━◯──── 3:58 (the total, clicked: time left)
        this._progress = new St.BoxLayout({style_class: 'ln-player-progress'});
        this._elapsed = new St.Label({style_class: 'ln-player-time', y_align: Clutter.ActorAlign.CENTER});
        this._seek = new SeekBar();
        this._total = new St.Label({style_class: 'ln-player-time'});
        const totalBtn = new St.Button({style_class: 'ln-player-time-btn', child: this._total, can_focus: false,
            y_align: Clutter.ActorAlign.CENTER});
        totalBtn.connect('clicked', () => {
            this._remaining = !this._remaining;
            this.tick();
        });
        this._progress.add_child(this._elapsed);
        this._progress.add_child(this._seek);
        this._progress.add_child(totalBtn);
        box.add_child(this._progress);
        this._seek.connect('drag-begin', () => {
            this._dragging = true;
            const st = this._st();
            this._dragTrack = st ? `${st.name}|${st.trackId}|${st.title}` : null;
        });
        this._seek.connect('drag-end', () => {
            this._dragging = false;
            const st = this._st();
            if (st && `${st.name}|${st.trackId}|${st.title}` === this._dragTrack)
                this._mpris.setPosition(st, this._seek.value * st.length);
            this._dragTrack = null;
            this.tick();
        });
        this._seek.connect('notify::value', () => {
            if (this._dragging)
                this.tick();
        });

        // shuffle · previous · play · next · repeat, mirror-symmetric round play
        const controls = new St.BoxLayout({style_class: 'ln-player-controls', x_align: Clutter.ActorAlign.CENTER});
        this._shuffle = button('media-playlist-shuffle-symbolic', 'ln-pbtn-side', 'Shuffle', b => {
            this._bounce(b);
            this._toggleVerified('shuffle', st => this._mpris.setShuffle(st, !st.shuffle), st => st.shuffle);
        });
        this._prev = button('media-skip-backward-symbolic', 'ln-pbtn-skip', 'Previous', b => {
            this._bounce(b);
            this._mpris.previous(this._st());
        });
        this._play = button('media-playback-start-symbolic', 'ln-pbtn-play', 'Play', b => {
            this._bounce(b);
            this._mpris.playPause(this._st());
        });
        this._next = button('media-skip-forward-symbolic', 'ln-pbtn-skip', 'Next', b => {
            this._bounce(b);
            this._mpris.next(this._st());
        });
        this._repeat = button('media-playlist-repeat-symbolic', 'ln-pbtn-side', 'Repeat', b => {
            this._bounce(b);
            this._toggleVerified('loop', st => this._mpris.setLoop(st,
                {None: 'Playlist', Playlist: 'Track', Track: 'None'}[st.loop] ?? 'None'), st => st.loop);
        });
        for (const b of [this._shuffle, this._prev, this._play, this._next, this._repeat])
            controls.add_child(b);
        box.add_child(controls);

        this.block = new GlassBlock({content, radius: RADIUS, styleClass: 'ln-player-block', config,
            column: layer.column});
        this.actor = this.block.actor;

        this._mpris = new MprisWatcher(() => this._changed());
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
        if (app)
            this._appIcon.gicon = app.get_icon();
        else
            this._appIcon.icon_name = 'audio-x-generic-symbolic';
        this._app.text = app?.get_name() ?? st.identity;
        this._title.textWidth = Math.max(80, TITLE_ROOM - Math.ceil(this._app.get_preferred_width(-1)[1]));
        this._setTitle(st.title);
        this._title.still = !playing;
        const artist = st.artists.join(', ') || st.album || '';
        const state = st.status === 'Stopped' ? 'stopped' : 'paused';
        this._artist.text = playing ? artist : [artist, state].filter(Boolean).join(' · ');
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
        // shuffle left, repeat right; one the player cannot do keeps its slot (invisible)
        const canShuffle = st.shuffle !== null && st.canControl && supports(st.identity, 'shuffle') !== false;
        const canLoop = st.loop !== null && st.canControl && supports(st.identity, 'loop') !== false;
        for (const [btn, can] of [[this._shuffle, canShuffle], [this._repeat, canLoop]]) {
            btn.reactive = can;
            btn.opacity = can ? 255 : 0;
        }
        this._shuffle.checked = canShuffle && Boolean(st.shuffle);
        this._repeat.child.icon_name = st.loop === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
        this._repeat.checked = canLoop && (st.loop === 'Playlist' || st.loop === 'Track');
        this.tick();
    }

    tick() {
        const st = this._st();
        if (!st)
            return;
        const has = st.length > 0;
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
            this._info.remove_all_transitions();
            this._info.set({opacity: 255, translation_y: 0});
            this._title.text = title;
            this._shownTitle = title;
            return;
        }
        if (title === this._shownTitle)
            return;
        this._shownTitle = title;
        this._info.remove_all_transitions();
        this._info.ease({
            opacity: 0, translation_y: -4, duration: d, mode: EASE_IN,
            onStopped: () => {
                this._title.text = title;
                this._info.translation_y = 8;
                this._info.ease({opacity: 255, translation_y: 0, duration: ms(260, this._config.v), mode: SMOOTH});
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
            this._applyThumb();
            this._setBackdrop(path);
        });
    }

    // Playing or paused: how strongly the art shows.
    _applyDim(playing) {
        this._playing = playing;
        const d = this.actor.mapped ? ms(320, this._config.v) : 0;
        const bg = this._bgs[this._bgOn];
        if (this._bgKey)
            bg.ease({opacity: playing ? BACKDROP.playing : BACKDROP.paused, duration: d, mode: EASE});
        this._cover.ease({opacity: playing ? 255 : ART_PAUSED, duration: d, mode: EASE});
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

    // The cover: cross-fade to the new track's art (or back to the app's icon).
    _applyThumb() {
        const path = this._artFile ?? null;
        let px = 0;
        if (path && this._cover.mapped)
            px = Math.ceil(this._cover.width * this._cover.get_resource_scale());
        if (path && !px)
            return; // not on stage yet: done when it is
        const key = path ? `${path}@${px}` : null;
        if (key === this._thumbFor)
            return;
        const first = this._thumbFor === undefined;
        this._thumbFor = key;
        const file = path ? thumbPath(path, px) : null;
        const d = this.actor.mapped && !first ? ms(320, this._config.v) : 0;
        const next = this._thumbs[1 - this._thumbOn], cur = this._thumbs[this._thumbOn];
        this._thumbOn = 1 - this._thumbOn;
        if (file) {
            next.style = artStyle(file);
            next.remove_all_transitions();
            next.opacity = 0;
            next.ease({opacity: 255, duration: d, mode: EASE});
        }
        cur.remove_all_transitions();
        cur.ease({opacity: 0, duration: d, mode: EASE});
        this._appIcon.ease({opacity: file ? 0 : 255, duration: d, mode: EASE});
    }

    devState() {
        const st = this._st();
        return {
            name: this._name, active: this._active, status: st?.status ?? null, title: this._title.text,
            artist: this._artist.text, app: this._app.text, elapsed: this._elapsed.text, total: this._total.text,
            art: this._artFile, timers: Boolean(this._tickId),
        };
    }

    destroy() {
        this._stopTimers();
        if (this._thumbIdle)
            GLib.source_remove(this._thumbIdle);
        this._thumbIdle = 0;
        for (const id of this._verifyIds)
            GLib.source_remove(id);
        this._verifyIds.clear();
        this._mpris.destroy();
        this._mpris = null;
        this.block.destroy();
        this.actor = null;
        this._layer = null;
    }
}

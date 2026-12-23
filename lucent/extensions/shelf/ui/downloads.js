// SPDX-License-Identifier: GPL-3.0-or-later
// The Downloads block, pinned to the bottom of the sidebar: what the browser is downloading right
// now. There only while something downloads (and for a moment after, to say it is done).
//
//   ╭────────────────────────────────────────╮
//   │ ⤓  file-name.iso       1.2 GB · 8.4 MB/s│  one row per download, at most three
//   │ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │  no total is known: a light moves along the bar
//   │ ✓  other.zip           Downloaded · Show│  done: a full bar for a few seconds
//   │ +2 more                                 │
//   ╰────────────────────────────────────────╯
//
// Click a row: Files opens with the file selected. The folder is read every 2 s, only while the
// sidebar is out (core/downloads.js).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {DownloadWatch, describe} from '../core/downloads.js';
import {arrangement} from '../core/stack.js';
import {GlassBlock} from './block.js';
import {ms} from './theme.js';

export const RADIUS = 20;
const SCAN_S = 2;
const GLOW = 0.3; // the moving light, as a part of the bar
const GLOW_MS = 1600; // one pass along the bar

const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);
const tn = name => `LucentShelf_${name}_${SUFFIX}`;

// The moving light fades in and out at its ends instead of ending in edges.
const GlowFade = GObject.registerClass({GTypeName: tn('GlowFade')},
class GlowFade extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', null);
        s.set_replace(`
            vec4 c = texture2D(cogl_sampler0, cogl_tex_coord_in[0].st);
            float a = smoothstep(0.0, 1.0, 1.0 - abs(2.0 * cogl_tex_coord_in[0].s - 1.0));
            cogl_color_out = c * a * cogl_color_in.a;`);
        return s;
    }
});

// Files, with this file selected (as "Show in folder" does); the folder itself if Files will not.
function reveal(path) {
    const file = Gio.File.new_for_path(path);
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[file.get_uri()], '']),
        null, Gio.DBusCallFlags.NONE, 3000, null, (c, res) => {
            try {
                c.call_finish(res);
            } catch {
                try {
                    Gio.AppInfo.launch_default_for_uri(file.get_parent().get_uri(), global.create_app_launch_context(0, -1));
                } catch (e) {
                    console.warn(`[lucent-shelf] cannot show ${path}: ${e.message}`);
                }
            }
        });
}

class Row {
    constructor(onClick) {
        this.actor = new St.Button({style_class: 'ln-dl-row', can_focus: true, x_expand: true});
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-dl-rowbox',
            x_expand: true});
        const line = new St.BoxLayout({style_class: 'ln-dl-line', x_expand: true});
        this._icon = new St.Icon({style_class: 'ln-dl-icon', y_align: Clutter.ActorAlign.CENTER});
        this._name = new St.Label({style_class: 'ln-dl-name', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._name.clutter_text.ellipsize = 2; // Pango.EllipsizeMode.MIDDLE: keeps the extension
        this._meta = new St.Label({style_class: 'ln-dl-meta', y_align: Clutter.ActorAlign.CENTER});
        this._show = new St.Label({style_class: 'ln-dl-show', text: 'Show', y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        const tail = new St.BoxLayout({style_class: 'ln-dl-tail', y_align: Clutter.ActorAlign.CENTER});
        tail.add_child(this._meta);
        tail.add_child(this._show);
        for (const a of [this._icon, this._name, tail])
            line.add_child(a);
        this._track = new St.Widget({style_class: 'ln-dl-track', x_expand: true, clip_to_allocation: true});
        this._glow = new St.Widget({style_class: 'ln-dl-glow'});
        this._glow.add_effect(new GlowFade());
        this._track.add_child(this._glow);
        box.add_child(line);
        box.add_child(this._track);
        this.actor.set_child(box);
        this.actor.connect('clicked', () => onClick(this.item));
        this._track.connect('notify::width', () => this._laterGlow());
        this._glowIdle = 0;
        this._running = false;
        this.item = null;
    }

    set(item) {
        this.item = item;
        this._name.text = item.name;
        this._icon.icon_name = item.done ? 'object-select-symbolic' : 'folder-download-symbolic';
        this._meta.text = item.done ? 'Downloaded ·' : describe(item);
        this._show.visible = item.done;
        this.actor.accessible_name = item.done ? `${item.name}, downloaded. Show in folder` : `${item.name}, downloading`;
        if (item.done)
            this._track.add_style_class_name('ln-dl-track-done');
        else
            this._track.remove_style_class_name('ln-dl-track-done');
        this._glow.visible = !item.done;
    }

    // The light runs while the sidebar is out and this is still downloading.
    run(on, config) {
        on &&= !this.item?.done;
        this._config = config;
        if (on === this._running)
            return;
        this._running = on;
        this._laterGlow();
    }

    _laterGlow() {
        if (this._glowIdle)
            return;
        // not from inside a layout (the width just changed)
        this._glowIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._glowIdle = 0;
            this._applyGlow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _applyGlow() {
        const w = this._track.width;
        if (!this.actor || w <= 0)
            return;
        const g = this._glow;
        const gw = Math.round(w * GLOW);
        g.remove_all_transitions();
        g.set_size(gw, this._track.height);
        const d = this._running ? ms(GLOW_MS, this._config) : 0;
        if (!d) {
            g.translation_x = Math.round((w - gw) / 2); // still: a light in the middle
            return;
        }
        g.translation_x = -gw;
        g.ease({translation_x: w, duration: d, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1});
    }

    destroy() {
        if (this._glowIdle)
            GLib.source_remove(this._glowIdle);
        this._glowIdle = 0;
        this._glow.remove_all_transitions();
        this.actor.destroy();
        this.actor = null;
    }
}

export class Downloads {
    constructor({layer, config, dir = undefined}) {
        this._layer = layer;
        this._config = config;
        this._watch = new DownloadWatch(dir);
        this._items = [];
        this._rows = new Map(); // id -> Row
        this._active = false;
        this._timer = 0;

        this._box = new St.BoxLayout({style_class: 'ln-dl', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._more = new St.Label({style_class: 'ln-dl-more', visible: false});
        this._box.add_child(this._more);
        this.block = new GlassBlock({content: this._box, radius: RADIUS, styleClass: 'ln-dl-block', config,
            column: layer.column});
        this.actor = this.block.actor;
    }

    naturalHeight(width) {
        return this._items.length ? this.block.content.get_preferred_height(width)[1] : 0;
    }

    // The sidebar came out (read the folder now, so the column is placed with it) or went away.
    set active(on) {
        if (on === this._active)
            return;
        this._active = on;
        if (on) {
            this.scan();
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SCAN_S, () => {
                this.scan();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        for (const r of this._rows.values())
            r.run(on, this._config.v);
    }

    configChanged() {
        if (this._active)
            this.scan();
    }

    scan() {
        const items = this._watch.scan(Date.now());
        const was = this._items.length;
        this._items = items;
        const shown = items.slice(0, arrangement(this._config.v).downloadRows);
        const ids = new Set(shown.map(i => i.id));
        for (const [id, row] of this._rows) {
            if (!ids.has(id)) {
                row.destroy();
                this._rows.delete(id);
            }
        }
        shown.forEach((item, i) => {
            let row = this._rows.get(item.id);
            if (!row) {
                row = new Row(it => it && reveal(it.path));
                this._rows.set(item.id, row);
                this._box.insert_child_at_index(row.actor, i);
            } else {
                this._box.set_child_at_index(row.actor, i);
            }
            row.set(item);
            row.run(this._active, this._config.v);
        });
        const more = items.length - shown.length;
        this._more.visible = more > 0;
        this._more.text = more > 0 ? `+${more} more` : '';
        if (was !== items.length || was)
            this._layer.column.queueResize();
    }

    devState() {
        return {active: this._active, items: this._items.map(i => `${i.done ? '+' : ''}${i.name}:${describe(i)}`),
            rows: this._rows.size, more: this._more.visible ? this._more.text : null};
    }

    destroy() {
        this.active = false;
        for (const r of this._rows.values())
            r.destroy();
        this._rows.clear();
        this.block.destroy();
        this.actor = null;
        this._layer = null;
    }
}

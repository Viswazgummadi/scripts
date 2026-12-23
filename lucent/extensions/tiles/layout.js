// SPDX-License-Identifier: GPL-3.0-or-later
// Where the tiles live and how they look, from ~/.config/lucent-tiles/layout.json (defaults in settings.js)
// (created on first run, re-read whenever you save it: moved tiles shrink away and grow back
// in at their new spot).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SIDES, arrange, keyOf, wanted} from './bar.js';
import {goHome, move} from './move.js';
import {timing} from './tile.js';
import {DEFAULTS, DIR, FILE} from './settings.js';


const ROLE = {
    clock: 'dateMenu', system: 'lucent-tiles-system', drawer: 'lucent-tiles-drawer',
};
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function boxFor(name) {
    return {left: Main.panel._leftBox, center: Main.panel._centerBox, right: Main.panel._rightBox}[name] ??
        Main.panel._rightBox;
}

// What the app shows on its board: what is on the bar right now, by side.
const NOW_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-tiles', 'bar.json']);
const SLIDE_MS = 320;

export class Layout {
    constructor(tiles) {
        this._tiles = tiles; // {system, drawer}
        this._before = SIDES.map(s => boxFor(s).get_children()); // to put back when turned off
        this._now = null;
        this._dir = DIR;
        this.file = FILE;
        this._clock = Main.panel.statusArea.dateMenu;
        this._clockStyle = this._clock?.container.style ?? null;
        this._ensureFile();
        this._cfg = this._read();
        this._applyLook();
        for (const [name, tile] of Object.entries(this._tiles)) {
            Main.panel.addToStatusArea(ROLE[name], tile, 0, 'right');
            this._placeTile(name, tile);
        }
        this._arrange(false);
        this._tiles.drawer.onPoll = () => this._publish();
        // another item came (an app started, an extension was turned on), or GNOME put its own back
        for (const s of SIDES)
            boxFor(s).connectObject('child-added', () => this._arrangeSoon(), this);
        Main.sessionMode.connectObject('updated', () => this._arrangeSoon(), this);

        this._monitor = Gio.File.new_for_path(this.file).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', (m, f, o, type) => {
            if (type !== Gio.FileMonitorEvent.CHANGES_DONE_HINT && type !== Gio.FileMonitorEvent.CREATED)
                return;
            if (this._reloadId)
                GLib.source_remove(this._reloadId);
            this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                this._reloadId = 0;
                this._reload();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _ensureFile() {
        if (GLib.file_test(this.file, GLib.FileTest.EXISTS))
            return;
        try {
            GLib.mkdir_with_parents(this._dir, 0o755);
            GLib.file_set_contents(this.file, encoder.encode(`${JSON.stringify(DEFAULTS, null, 2)}\n`));
        } catch (e) {
            console.warn(`lucent-tiles: ${this.file}: ${e.message}`);
        }
    }

    _read() {
        let user = {};
        try {
            const [ok, bytes] = GLib.file_get_contents(this.file);
            if (ok)
                user = JSON.parse(decoder.decode(bytes));
        } catch (e) {
            console.warn(`lucent-tiles: ${this.file}: ${e.message} (using defaults)`);
        }
        return {
            ...DEFAULTS, ...user,
            tiles: {...DEFAULTS.tiles, ...(user.tiles ?? {})},
            drawer: {...DEFAULTS.drawer, ...(user.drawer ?? {})},
        };
    }

    _applyLook() {
        const c = this._cfg;
        timing.resizeMs = Number(c.resizeMs) || 0;
        timing.revealMs = Number(c.revealMs) || 0;
        const tiles = c.style !== 'plain'; // "tile" (an old "pill" value means the same)
        if (tiles)
            Main.panel.add_style_class_name('lt-tiles');
        else
            Main.panel.remove_style_class_name('lt-tiles');
        if (this._cssFile)
            St.ThemeContext.get_for_stage(global.stage).get_theme().unload_stylesheet(this._cssFile);
        this._cssFile = null;
        this._applyCss(tiles);
        const half = Math.max(0, Number(c.gap) || 0) / 2;
        const margin = `margin: 0 ${half}px;`;
        for (const tile of Object.values(this._tiles))
            tile.container.style = margin;
        if (this._clock)
            this._clock.container.style = margin;
    }

    // Padding is a theme property (-natural-hpadding), so it goes into a small generated stylesheet.
    _applyCss(tiles) {
        const c = this._cfg;
        const px = (v, d) => Math.max(0, Math.round(Number.isFinite(Number(v)) ? Number(v) : d));
        const hp = px(c.hpadding, 8), tray = px(c.trayHpadding ?? hp, hp);
        const css = [
            tiles ? `#panel.lt-tiles .panel-button { -natural-hpadding: ${hp}px; -minimum-hpadding: ${Math.min(hp, 4)}px; }` : '',
            `#panel .lt-drawer-row .panel-button { -natural-hpadding: ${tray}px; -minimum-hpadding: ${Math.min(tray, 3)}px; }`,
        ].join('\n');
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        if (this._cssFile)
            theme.unload_stylesheet(this._cssFile);
        const path = GLib.build_filenamev([GLib.get_user_cache_dir(), 'lucent-tiles', 'spacing.css']);
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
            GLib.file_set_contents(path, encoder.encode(`${css}\n`));
            this._cssFile = Gio.File.new_for_path(path);
            theme.load_stylesheet(this._cssFile);
        } catch (e) {
            this._cssFile = null;
            console.warn(`lucent-tiles: spacing.css: ${e.message}`);
        }
    }

    // Insert the tile's container where the config says.
    _place(name, tile) {
        const spec = this._cfg.tiles[name] ?? DEFAULTS.tiles[name];
        const c = tile.container;
        const anchorName = spec.after ?? spec.before;
        const anchor = anchorName ? Main.panel.statusArea[ROLE[anchorName] ?? anchorName]?.container : null;
        c.get_parent()?.remove_child(c);
        if (anchor?.get_parent() && anchor !== c) {
            const parent = anchor.get_parent();
            if (spec.after)
                parent.insert_child_above(c, anchor);
            else
                parent.insert_child_below(c, anchor);
            return;
        }
        const box = boxFor(spec.box);
        const n = box.get_n_children();
        let i = Number.isInteger(spec.index) ? spec.index : 0;
        if (i < 0)
            i = n + 1 + i;
        box.insert_child_at_index(c, Math.max(0, Math.min(n, i)));
    }

    _placeTile(name, tile) {
        this._place(name, tile);
        tile.afterPlace?.();
    }

    get drawerConfig() {
        return {...this._cfg.drawer, bar: this._cfg.bar};
    }

    // ---- the whole bar ----
    // {zone: [[key, indicator]]}, as it is
    _items() {
        const out = {left: [], center: [], right: [], tray: []};
        const byActor = new Map(Object.entries(Main.panel.statusArea).filter(([, ind]) => ind?.container)
            .map(([role, ind]) => [ind.container, [keyOf(role, ind._indicator?.id), ind]]));
        for (const s of SIDES)
            out[s] = boxFor(s).get_children().map(c => byActor.get(c)).filter(Boolean);
        out.tray = this._tiles.drawer.held.map(([role, ind]) => [keyOf(role, ind._indicator?.id), ind]);
        return out;
    }

    _arrangeSoon() {
        if (this._placing || this._arrangeId)
            return;
        this._arrangeId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._arrangeId = 0;
            // another extension may insist on a place of its own: do not wrestle with it for ever
            const now = GLib.get_monotonic_time() / 1e6;
            this._tries = (this._tries ?? []).filter(t => now - t < 5);
            if (this._tries.length < 6) {
                this._tries.push(now);
                this._arrange(false);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Put every item where the settings say. Those that move slide there from where they were.
    _arrange(animate) {
        const want = wanted(this._cfg.bar);
        if (!want)
            return;
        this._placing = true;
        try {
            this._tiles.drawer.applyBar();
            const items = this._items();
            const keys = Object.fromEntries(Object.entries(items).map(([z, list]) => [z, list.map(([k]) => k)]));
            const goal = arrange(keys, want);
            if (SIDES.every(s => JSON.stringify(goal[s]) === JSON.stringify(keys[s])))
                return;
            const all = new Map(); // key -> containers (two icons of one app share a key)
            for (const [key, ind] of SIDES.flatMap(s => items[s]))
                all.set(key, [...all.get(key) ?? [], ind.container]);
            const from = new Map([...all.values()].flat().map(c => [c, c.visible && c.mapped ? c.get_transformed_position()[0] - c.translation_x : null]));
            for (const s of SIDES) {
                const box = boxFor(s);
                for (const key of new Set(goal[s])) {
                    for (const c of all.get(key) ?? [])
                        move(c, box);
                }
            }
            this._tiles.drawer.afterPlace(); // its strip goes with the arrow
            if (!animate || !St.Settings.get().enable_animations)
                return;
            Main.panel.get_allocation_box(); // laid out now, so each knows where it ends up
            for (const [c, x] of from) {
                if (x === null)
                    continue;
                const d = x - c.get_transformed_position()[0] + c.translation_x;
                if (!Number.isFinite(d) || Math.abs(d) < 1)
                    continue;
                c.translation_x = d;
                c.ease({translation_x: 0, duration: SLIDE_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            }
        } finally {
            this._placing = false;
            this._publish();
        }
    }

    // Tell the app, when something changed.
    _publish() {
        const icon = actor => {
            if (actor instanceof St.Icon && actor.gicon)
                return actor.gicon.names?.[0] ?? actor.gicon.file?.get_path?.() ?? null;
            for (const c of actor.get_children()) {
                const hit = c.visible && icon(c);
                if (hit)
                    return hit;
            }
            return null;
        };
        const now = Object.fromEntries(Object.entries(this._items()).map(([z, list]) => [z, list
            .filter(([key, ind]) => (z === 'tray' || (ind.container.visible && ind.visible)) || key === 'system' || key === 'drawer')
            .map(([key, ind]) => ({key, name: ind._indicator?.title || ind.accessible_name || null, icon: icon(ind)}))]));
        const text = JSON.stringify(now);
        if (text === this._now)
            return;
        this._now = text;
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(NOW_FILE), 0o755);
            GLib.file_set_contents(NOW_FILE, encoder.encode(text));
        } catch (e) {
            console.warn(`lucent-tiles: ${NOW_FILE}: ${e.message}`);
        }
    }

    async _reload() {
        const before = this._cfg.tiles, hadBar = Boolean(wanted(this._cfg.bar));
        this._cfg = this._read();
        this._applyLook();
        for (const tile of Object.values(this._tiles))
            tile.applyConfig?.();
        this._tries = [];
        if (wanted(this._cfg.bar)) {
            this._arrange(true);
            return;
        }
        if (hadBar) { // the choice was taken back
            this._tiles.drawer.applyBar();
            this._putBack();
            for (const [name, tile] of Object.entries(this._tiles))
                this._placeTile(name, tile);
            this._publish();
            return;
        }
        // Move only the tiles whose place changed: shrink away, move, grow back in.
        for (const [name, tile] of Object.entries(this._tiles)) {
            if (JSON.stringify(before[name]) === JSON.stringify(this._cfg.tiles[name]))
                continue;
            if (tile.container.visible)
                await tile.setShown(false, tile._box);
            if (!tile.alive)
                return;
            this._placeTile(name, tile);
            if (tile.active ?? true)
                await tile.setShown(true, tile._box);
            else
                tile.container.hide();
        }
    }

    // Every item that is not ours back on the side and in the order it was found.
    _putBack() {
        const alive = new Set(Object.values(Main.panel.statusArea).map(i => i?.container).filter(Boolean));
        const ours = new Set(Object.values(this._tiles).map(t => t.container));
        const behind = new Set(this._tiles.drawer.held.map(([, ind]) => ind.container));
        this._placing = true;
        this._before.forEach((children, i) => {
            const box = boxFor(SIDES[i]);
            children.filter(c => alive.has(c) && !ours.has(c) && !behind.has(c)).forEach((c, at) => {
                goHome(c);
                move(c, box, at);
            });
        });
        // those that came after we did (an app's icon) have only the place they came to
        const known = new Set(this._before.flat());
        for (const c of alive) {
            if (!known.has(c) && !ours.has(c) && !behind.has(c))
                goHome(c);
        }
        this._placing = false;
    }

    destroy() {
        for (const s of SIDES)
            boxFor(s).disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        if (this._arrangeId)
            GLib.source_remove(this._arrangeId);
        this._arrangeId = 0;
        this._tiles.drawer.onPoll = null;
        if (wanted(this._cfg.bar))
            this._putBack();
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this._monitor?.cancel();
        Main.panel.remove_style_class_name('lt-tiles');
        if (this._cssFile)
            St.ThemeContext.get_for_stage(global.stage).get_theme().unload_stylesheet(this._cssFile);
        this._cssFile = null;
        if (this._clock)
            this._clock.container.style = this._clockStyle;
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Dock: magnification for Dash to Dock.
//
// How it works. Each dock Dash to Dock puts on screen is an actor named "dashtodockContainer".
// While the pointer is over one, its icons are drawn by live clones in a layer inside the dock's
// own dash, on top of its glass, scaled around the edge the dock sits on and spread apart along it;
// the real icons stay exactly where they are but become transparent. So:
//   - the dock is one object: the grown icons and the glass are children of the same box, so when
//     Dash to Dock slides, clips or fades that box they cannot come apart, not even for a frame;
//   - everything magnified (icons, glass, separators, labels) is drawn by one function, _render(),
//     from two numbers: where the pointer is and how strong the swell is (0 to 1). Only the
//     strength is animated, so all of it grows and settles in step;
//   - nothing in the dock's layout is changed: clicks, hover labels, drag and drop and hiding all
//     work on the real icons as before; only its background is stretched (a transform) to hold
//     the wider row, and a glass that follows the background, like Blur my Shell's, goes with it;
//   - the grown icons are not cut off by the dock's scroll area, which clips what it paints;
//   - Dash to Dock keeps the dock out while the pointer is on its box, and the grown icons reach
//     past that box (at both ends, and above it): an invisible reactive actor inside the dock,
//     under its icons, covers what the magnified dock looks like, so pointing at a grown icon
//     still counts as being on the dock.
// It also fits the dock to its monitor: Dash to Dock's icon size is one number for every screen, so
// it is taken as the size on a 2560 x 1440 one and follows the monitor the dock is on (fit.js).
// The setting itself is never written.
//
// When the pointer leaves, the strength eases back to 0, which puts the clones exactly on the icons,
// and the real icons are shown again.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {fit} from './fit.js';
import {layout} from './magnifier.js';

const DOCK_NAME = 'dashtodockContainer';
const DOCK_UUIDS = ['dash-to-dock@micxgx.gmail.com', 'ubuntu-dock@ubuntu.com'];
const DOCK_SCHEMA = 'org.gnome.shell.extensions.dash-to-dock'; // Ubuntu Dock's too
// How far past the magnified dock the pointer may stray before the dock counts it as gone (px).
// Without it, sliding along the screen edge a little past the last icon hid the dock and the push
// against the edge showed it again at once: the dock blinked. Over a dark window the dock's glass
// is hard to see, so where the dock ends is easy to overshoot.
const REACH_MARGIN = 16;
const PARTS_AGE = 200000; // us, see _parts()
const BARE = 'lucent-dock-bare'; // style class, see Sizing
const GROW_TIME = 160; // ms for the icons to swell when the pointer arrives

// For each side the dock can sit on: the axis icons run along, and the pivot (the edge they grow from).
const SIDES = {
    bottom: {vertical: false, pivot: [0.5, 1]},
    top: {vertical: false, pivot: [0.5, 0]},
    left: {vertical: true, pivot: [0, 0.5]},
    right: {vertical: true, pivot: [1, 0.5]},
};

export default class LucentDockExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._docks = new Map(); // dock -> see _attach()
        Main.uiGroup.connectObject(
            'child-added', (group, actor) => this._attach(actor),
            'child-removed', (group, actor) => this._detach(actor), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            for (const {sizing} of this._docks.values())
                sizing?.apply();
        }, this);
        for (const actor of Main.uiGroup.get_children())
            this._attach(actor);
    }

    disable() {
        Main.uiGroup.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        for (const [dock, {sizing}] of [...this._docks]) {
            this._detach(dock);
            sizing?.restore();
        }
        this._docks = null;
        this._settings = null;
    }

    _attach(dock) {
        if (dock.name !== DOCK_NAME || this._docks.has(dock))
            return;
        // The dock's outer actor is not reactive and gets no pointer events; Dash to Dock tracks
        // the pointer on an inner box. Listen on the outermost reactive actor inside the dock.
        const target = reactiveInside(dock);
        if (!target)
            return;
        const controller = new Clutter.MotionController();
        const entry = {
            controller, target,
            sizing: Sizing.of(dock),
            layer: null, // holds the clones, inside the dash
            stretch: null,
            reach: null, // {dash, holder, catcher}
            clones: new Map(), // icon -> {clone, destroyId}
            labels: new Moved(),
            separators: new Moved(),
            hovered: false,
            pointer: 0, // along the dock, on the stage
            lag: 0, // how far behind the pointer a new hover starts, gone once fully grown
            strength: 0, // of the swell, 0 to 1
            ramp: null, // the timeline moving it
            clearIdle: 0,
            parts: null, // what the dock is made of, see partsOf()
        };
        // 'enter' too: the dock can slide in under a pointer that is not moving
        controller.connect('enter', () => this._hover(dock, entry));
        controller.connect('motion', () => this._hover(dock, entry));
        controller.connect('leave', () => this._leave(dock, entry));
        target.add_action(controller);
        dock.connectObject('destroy', () => this._detach(dock), this);
        this._docks.set(dock, entry);
        entry.sizing?.apply();
    }

    _detach(dock) {
        const entry = this._docks?.get(dock);
        if (!entry)
            return;
        this._docks.delete(dock);
        dock.disconnectObject(this);
        entry.sizing?.release();
        entry.target.remove_action(entry.controller);
        this._clear(entry);
    }

    _hover(dock, entry) {
        const [px, py] = global.get_pointer();
        const pointer = dockSide(dock).vertical ? py : px;
        if (!entry.hovered) {
            // Coming back while the last hover still settles: glide from there, do not jump.
            entry.hovered = true;
            entry.lag = entry.strength > 0 ? entry.pointer - pointer : 0;
            this._ramp(dock, entry, 1, GROW_TIME);
        }
        entry.pointer = pointer;
        if (!entry.ramp) // while growing, the ramp draws every frame anyway
            this._render(dock, entry);
    }

    // The pointer left: back to the icons' own size and place, then hand over to them. The dock may
    // start to slide away meanwhile; the clones are inside it and go along.
    _leave(dock, entry) {
        if (!entry.hovered)
            return;
        entry.hovered = false;
        this._dropReach(entry); // the dock may go now: what kept it out past its box goes first
        this._ramp(dock, entry, 0, this._settings.get_int('settle-time'));
    }

    // Move the strength to `to`; `ms` is for the whole way, a part of it takes a part of that.
    _ramp(dock, entry, to, ms) {
        this._stopRamp(entry);
        const from = entry.strength;
        const lag = entry.lag;
        const duration = Math.round(ms * Math.abs(to - from));
        const st = St.Settings.get();
        if (duration < 1 || !st.enable_animations || st.reducedMotion === St.ReducedMotion.REDUCE) {
            entry.strength = to;
            entry.lag = 0;
            this._rampDone(dock, entry);
            return;
        }
        const ramp = new Clutter.Timeline({actor: dock, duration, progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        entry.ramp = ramp;
        ramp.connect('new-frame', () => {
            if (entry.ramp !== ramp)
                return;
            const t = ramp.get_progress();
            entry.strength = from + (to - from) * t;
            if (to > 0)
                entry.lag = lag * (1 - t);
            this._render(dock, entry);
        });
        ramp.connect('completed', () => {
            if (entry.ramp !== ramp)
                return;
            entry.ramp = null;
            entry.strength = to;
            entry.lag = 0;
            this._rampDone(dock, entry);
        });
        ramp.start();
    }

    _rampDone(dock, entry) {
        this._render(dock, entry);
        if (entry.strength > 0)
            return;
        // Hand over from the main loop, never from inside an animation's callback: clearing destroys
        // actors, and doing that while Clutter is in the middle of its own work can abort the shell.
        entry.clearIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            entry.clearIdle = 0;
            this._clear(entry);
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopRamp(entry) {
        const ramp = entry.ramp;
        entry.ramp = null;
        ramp?.stop();
        if (entry.clearIdle) {
            GLib.source_remove(entry.clearIdle);
            entry.clearIdle = 0;
        }
    }

    // What the dock is made of. Finding it takes a walk through the whole dock, several times over:
    // once per hover frame that was most of the magnifier's work. It is kept until the dock's row of
    // icons changes or is laid out anew, and for PARTS_AGE at most (for what sends no signal).
    _parts(dock, entry) {
        const now = GLib.get_monotonic_time();
        if (entry.parts && now - entry.parts.at < PARTS_AGE)
            return entry.parts;
        this._forgetParts(entry);
        const icons = dockIcons(dock);
        const parts = {at: now, icons, side: dockSide(dock), background: dockBackground(dock),
            separators: dockSeparators(dock), boxes: null, watched: new Set()};
        const forget = () => this._forgetParts(entry);
        const watch = actor => {
            if (!actor || parts.watched.has(actor))
                return;
            parts.watched.add(actor);
            actor.connectObject('child-added', forget, 'child-removed', forget, 'notify::allocation', forget,
                'destroy', () => {
                    parts.watched.delete(actor);
                    forget();
                }, parts);
        };
        for (const actor of [...icons.map(i => i.container), ...parts.separators, parts.background])
            watch(actor?.get_parent());
        entry.parts = parts;
        return parts;
    }

    _forgetParts(entry) {
        const parts = entry.parts;
        entry.parts = null;
        for (const actor of parts?.watched ?? [])
            actor.disconnectObject(parts);
    }

    // Draw the magnified dock as it is now: the only place that does.
    _render(dock, entry) {
        const parts = this._parts(dock, entry);
        const {icons, side, background} = parts;
        const dash = background?.get_parent();
        if (!icons.length || !dash)
            return;
        const magnification = 1 + (this._settings.get_double('magnification') - 1) * entry.strength;
        const layer = this._layer(entry, dash);
        // Where the layer is on the stage. Icons are placed relative to it: both slide together, so
        // the difference is right at any point of a slide.
        const [ox, oy] = layer.get_transformed_position();
        if (!Number.isFinite(ox) || !Number.isFinite(oy))
            return;
        // Clones for icons that appeared, none for icons that went.
        if (!parts.boxes) {
            const live = new Set(icons.map(i => i.icon));
            for (const icon of [...entry.clones.keys()]) {
                if (!live.has(icon))
                    this._drop(entry, icon, true);
            }
            // Where each icon is laid out, from the layer: they slide together and the icons
            // themselves are never moved, so this holds until the dock is laid out anew.
            parts.boxes = icons.map(({icon}) => {
                const [x, y] = icon.get_transformed_position();
                const [w, h] = icon.get_transformed_size();
                return {x: x - ox, y: y - oy, w, h};
            });
        }
        // An icon that was just added has no place yet (NaN), and one such number spreads to every icon:
        // draw nothing from it, and measure again next time.
        if (!parts.boxes.every(b => [b.x, b.y, b.w, b.h].every(Number.isFinite))) {
            parts.boxes = null;
            return;
        }
        const boxes = parts.boxes.map(b => ({x: b.x + ox, y: b.y + oy, w: b.w, h: b.h}));
        const along = b => (side.vertical ? b.y + b.h / 2 : b.x + b.w / 2);
        const length = b => (side.vertical ? b.h : b.w);
        const result = layout(boxes.map(along), boxes.map(length), entry.pointer + entry.lag,
            magnification, this._settings.get_double('reach'));
        const grown = result.reduce((sum, r, i) => sum + (r.scale - 1) * length(boxes[i]), 0);
        this._stretch(background, entry, side, grown);
        this._moveSeparators(parts.separators, entry, side, boxes.map(along), boxes.map(length), result);
        this._reach(entry, side, boxes, result);

        const steady = (actor, key, value) => { // only what changed: setting a position asks for a new layout
            if (Math.abs(actor[key] - value) > 0.01)
                actor[key] = value;
        };
        icons.forEach(({icon, container}, i) => {
            let clone = entry.clones.get(icon)?.clone;
            if (!clone) {
                clone = new Clutter.Clone({source: icon});
                entry.layer.add_child(clone);
                // the dock may rebuild its icons at any time, even while they settle
                const destroyId = icon.connect('destroy', () => this._drop(entry, icon, false));
                entry.clones.set(icon, {clone, destroyId});
                clone._pivot = null;
                clone._box = null;
            }
            const b = boxes[i];
            if (clone._box !== parts.boxes[i]) {
                clone._box = parts.boxes[i];
                steady(clone, 'x', clone._box.x);
                steady(clone, 'y', clone._box.y);
                steady(clone, 'width', b.w);
                steady(clone, 'height', b.h);
            }
            if (clone._pivot !== side.pivot) {
                clone._pivot = side.pivot;
                clone.set_pivot_point(...side.pivot);
            }
            const {scale, shift} = result[i];
            if (clone._scale !== scale) {
                clone._scale = scale;
                clone.set_scale(scale, scale);
            }
            if (clone._shift !== shift) {
                clone._shift = shift;
                clone[side.vertical ? 'translation_y' : 'translation_x'] = shift;
                clone[side.vertical ? 'translation_x' : 'translation_y'] = 0;
            }
            if (icon.opacity !== 0)
                icon.opacity = 0;

            // The dock shows an icon's name just beyond its normal size: move it out by what the
            // icon gained. Set directly, without touching transitions: the dock fades labels.
            const label = container.label;
            if (label) {
                entry.labels.track(label);
                const grown = (result[i].scale - 1) * (side.vertical ? b.w : b.h);
                label.translation_x = side.vertical ? grown * (side.pivot[0] === 0 ? 1 : -1) : result[i].shift;
                label.translation_y = side.vertical ? result[i].shift : grown * (side.pivot[1] === 0 ? 1 : -1);
            }
        });
    }

    // Widen the dock's background by what the grown icons add, about its centre, as the row grows
    // equally on both sides. A transform, not a new size: the dock's layout and input stay as they
    // are, and a glass drawn behind the dock from the background's transformed box (Blur my Shell
    // does this) grows with it.
    _stretch(background, entry, side, grown) {
        if (entry.stretch?.background !== background) {
            entry.stretch?.release();
            entry.stretch = background ? new Stretch(background, side.vertical) : null;
        }
        entry.stretch?.set(grown);
    }

    // A separator (between pinned and running apps) stays in the dock: move it to the middle of
    // the gap between the grown icons on either side of it.
    _moveSeparators(separators, entry, side, centers, sizes, result) {
        for (const separator of separators) {
            const [x, y] = separator.get_transformed_position();
            const [w, h] = separator.get_transformed_size();
            // where it is laid out, without the move already made
            const at = side.vertical ? y + h / 2 - separator.translation_y : x + w / 2 - separator.translation_x;
            const i = centers.findLastIndex(c => c < at);
            if (i < 0 || i + 1 >= centers.length)
                continue;
            const before = centers[i] + result[i].shift + sizes[i] * result[i].scale / 2;
            const after = centers[i + 1] + result[i + 1].shift - sizes[i + 1] * result[i + 1].scale / 2;
            const was = (centers[i] + sizes[i] / 2 + centers[i + 1] - sizes[i + 1] / 2) / 2;
            const move = (before + after) / 2 - was;
            entry.separators.track(separator);
            separator.set({translation_x: side.vertical ? 0 : move, translation_y: side.vertical ? move : 0});
        }
    }

    // What the magnified dock covers on screen (the grown icons and the stretched background)
    // keeps the dock out, as its own box does. Dash to Dock hides the dock once the pointer is
    // off its box, and the grown icons reach past it: without this, pointing at a grown icon at
    // either end, or at the top of one, let the dock slide away, the icons shrank back under the
    // pointer, and the dock came back, again and again.
    //
    // The catcher is an invisible reactive actor inside the dash, so the box still counts the
    // pointer as on it. It sits in a holder of no size placed first in the dash (a BinLayout,
    // whose children overlap): the dash keeps its size and the icons stay above it, so clicks and
    // hover labels still go to them. The box clips what it picks; the clip is widened to match.
    _reach(entry, side, boxes, result) {
        const background = entry.stretch?.background;
        const dash = background?.get_parent();
        if (!dash)
            return;
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        const add = (ax, ay, aw, ah) => {
            x1 = Math.min(x1, ax);
            y1 = Math.min(y1, ay);
            x2 = Math.max(x2, ax + aw);
            y2 = Math.max(y2, ay + ah);
        };
        boxes.forEach((b, i) => {
            const {scale, shift} = result[i];
            add(b.x + side.pivot[0] * b.w * (1 - scale) + (side.vertical ? 0 : shift),
                b.y + side.pivot[1] * b.h * (1 - scale) + (side.vertical ? shift : 0),
                b.w * scale, b.h * scale);
        });
        add(...background.get_transformed_position(), ...background.get_transformed_size());
        const m = REACH_MARGIN;
        const rect = {x1: Math.floor(x1) - m, y1: Math.floor(y1) - m, x2: Math.ceil(x2) + m, y2: Math.ceil(y2) + m};

        if (entry.hovered && entry.reach?.dash !== dash) {
            this._dropReach(entry);
            const holder = new Clutter.Actor({name: 'lucent-dock-reach', width: 0, height: 0});
            const catcher = new Clutter.Actor({reactive: true});
            holder.add_child(catcher);
            dash.insert_child_at_index(holder, 0);
            const reach = {dash, holder, catcher, gone: false};
            // the dock may rebuild its dash at any time
            holder.connect('destroy', () => {
                reach.gone = true;
                if (entry.reach === reach)
                    entry.reach = null;
            });
            entry.reach = reach;
        }
        entry.stretch.reach(rect, side); // room to paint the grown icons, until they are back
        if (!entry.hovered)
            return;
        const {holder, catcher} = entry.reach;
        // Where the holder is: laid out at the dash's content corner (before its first layout,
        // that is where it will be).
        const [ox, oy] = holder.has_allocation() ? holder.get_transformed_position() : dash.get_transformed_position();
        catcher.set_position(rect.x1 - ox, rect.y1 - oy);
        catcher.set_size(rect.x2 - rect.x1, rect.y2 - rect.y1);
    }

    _dropReach(entry) {
        const reach = entry.reach;
        if (!reach)
            return;
        entry.reach = null;
        if (!reach.gone)
            reach.holder.destroy();
    }

    // The clones' layer: last in the dash (a BinLayout, whose children overlap), so above the glass and
    // the icons, and of no size, so the dash keeps its own.
    _layer(entry, dash) {
        if (entry.layer?.get_parent() === dash)
            return entry.layer;
        this._dropLayer(entry);
        const layer = new Clutter.Actor({name: 'lucent-dock-icons', reactive: false, width: 0, height: 0});
        dash.add_child(layer);
        layer.get_allocation_box(); // lay it out now: its place is needed in this frame
        // the dock may rebuild its dash at any time; the clones are destroyed with the layer
        layer.connect('destroy', () => {
            if (entry.layer !== layer)
                return;
            entry.layer = null;
            for (const [icon, {destroyId}] of entry.clones) {
                icon.disconnect(destroyId);
                icon.opacity = 255;
            }
            entry.clones.clear();
        });
        entry.layer = layer;
        return layer;
    }

    _dropLayer(entry) {
        for (const icon of [...entry.clones.keys()])
            this._drop(entry, icon, true);
        const layer = entry.layer;
        entry.layer = null;
        layer?.destroy();
    }

    // Forget one icon's clone. `alive` is false when the icon itself is being destroyed.
    _drop(entry, icon, alive) {
        const it = entry.clones.get(icon);
        if (!it)
            return;
        if (!alive)
            this._forgetParts(entry);
        entry.clones.delete(icon);
        icon.disconnect(it.destroyId);
        it.clone.destroy();
        if (alive)
            icon.opacity = 255;
    }

    // Everything is taken off the entry before anything is destroyed, and a call made while one
    // runs does nothing: whatever a destruction sets off can find nothing left to destroy again.
    _clear(entry) {
        if (entry.clearing)
            return;
        entry.clearing = true;
        this._stopRamp(entry);
        entry.hovered = false;
        entry.strength = entry.lag = 0;
        this._forgetParts(entry);
        this._dropReach(entry);
        const stretch = entry.stretch;
        entry.stretch = null;
        this._dropLayer(entry);
        entry.labels.reset();
        stretch?.release();
        entry.separators.reset();
        entry.clearing = false;
    }
}

/**
 * What this takes from Dash to Dock's settings. Whether the dock's own background is set to nothing:
 * then the stylesheet decides, and draws one when Blur my Shell's glass is not there. Dash to Dock
 * writes that "nothing" onto the background itself, over any stylesheet: it is taken out of what it
 * writes, through that one actor's set_style(), wrapped like the method below.
 * And the dock's largest icon size, fitted to its monitor. Dash to Dock hands its setting to the dash
 * through dash.setIconSize(), now and whenever the setting changes: that one dash's method is
 * wrapped, so the size passes through fit() on its way.
 */
class Sizing {
    // null when this dock has no such method, or its settings cannot be read
    static of(dock) {
        const dash = dock.dash;
        if (typeof dash?.setIconSize !== 'function')
            return null;
        for (const uuid of DOCK_UUIDS) {
            try {
                const settings = Main.extensionManager.lookup(uuid)?.stateObj?.getSettings(DOCK_SCHEMA);
                if (settings?.settings_schema.has_key('dash-max-icon-size'))
                    return new Sizing(dock, dash, settings);
            } catch (e) {
                // the size stays the dock's own; magnification does not need it
                console.warn(`[lucent-dock] ${uuid}: no settings: ${e.message}`);
            }
        }
        return null;
    }

    constructor(dock, dash, settings) {
        this._dock = dock;
        this._dash = dash;
        this._settings = settings;
        dash.setIconSize = (size, ...rest) => {
            const monitor = Main.layoutManager.monitors[dock.monitorIndex] ?? Main.layoutManager.primaryMonitor;
            Object.getPrototypeOf(dash).setIconSize.call(dash, Math.round(size * fit(monitor)), ...rest);
        };
        this._changed = ['transparency-mode', 'background-opacity'].filter(key => settings.settings_schema.has_key(key))
            .map(key => settings.connect(`changed::${key}`, () => this._mark()));
        this._mark();
    }

    _mark() {
        const bare = this._changed.length === 2 && this._settings.get_string('transparency-mode') === 'FIXED' &&
            this._settings.get_double('background-opacity') < 0.01;
        const ground = this._dash._background;
        if (!ground || bare === Boolean(this._ground))
            return;
        if (bare) {
            this._ground = ground;
            this._written = ground.get_style();
            ground.set_style = style => {
                this._written = style;
                St.Widget.prototype.set_style.call(ground, style?.replace(/(background-color|border-color)\s*:[^;]*;?/g, '') ?? null);
            };
            this._dock.add_style_class_name(BARE);
            ground.set_style(this._written);
        } else {
            this._unmark();
        }
    }

    _unmark() {
        if (!this._ground)
            return;
        delete this._ground.set_style;
        this._ground.set_style(this._written);
        this._ground = null;
        this._dock.remove_style_class_name(BARE);
    }

    apply() {
        this._dash.setIconSize(this._settings.get_int('dash-max-icon-size'));
    }

    // Dash to Dock's own method again; the size stays until it next sets one (the dock may be going).
    release() {
        delete this._dash.setIconSize;
        for (const id of this._changed)
            this._settings.disconnect(id);
        this._changed = [];
    }

    // After release(), with the dock staying: its own size again.
    restore() {
        this.apply();
        this._unmark();
    }
}

/**
 * Actors of the dock's own (labels, separators) that this moves with translation, to be put back.
 * Dash to Dock may destroy any of them at any time (it rebuilds its icons), so each is forgotten
 * the moment it is destroyed instead of being touched afterwards.
 */
class Moved {
    constructor() {
        this._actors = new Map(); // actor -> destroy handler id
    }

    track(actor) {
        if (!this._actors.has(actor))
            this._actors.set(actor, actor.connect('destroy', () => this._actors.delete(actor)));
    }

    // Back to no translation now, and forget them.
    reset() {
        for (const [actor, id] of this._actors) {
            actor.disconnect(id);
            actor.set({translation_x: 0, translation_y: 0});
        }
        this._actors.clear();
    }
}

/**
 * The dock's background, stretched along the dock about its centre.
 *
 * Dash to Dock clips the box that holds the background (and Blur my Shell's glass beside it) to
 * that box's own size, and sets the clip again whenever it lays the box out. While the background
 * is stretched, the clip is widened along the dock by the same amount, every time Dash to Dock
 * sets it, so the wider glass is not cut off at the old ends. Across the dock the clip is left
 * alone: it is what slides the dock out of view when it hides.
 */
class Stretch {
    constructor(background, vertical) {
        this.background = background;
        this._vertical = vertical;
        this._box = background.get_parent()?.get_parent() ?? null; // dash-background < dash < box
        this._own = null; // the clip this sets, to tell it from Dash to Dock's
        this._base = null; // Dash to Dock's clip
        this._reach = null; // {rect (in the box), side}: what the magnified dock covers (see _reach)
        background.set_pivot_point(0.5, 0.5);
        background.connectObject(
            'notify::scale-x', () => this._clip(),
            'notify::scale-y', () => this._clip(),
            'destroy', () => this.release(), this);
        this._box?.connectObject('notify::clip-rect', () => this._dockClipped(), 'destroy', () => {
            this._box = null;
        }, this);
        this._dockClipped();
    }

    // Grow the background by `grown` pixels along the dock, at once.
    set(grown) {
        const length = this._vertical ? this.background.height : this.background.width;
        if (length <= 0)
            return;
        const scale = (length + grown) / length;
        this.background.set_scale(this._vertical ? 1 : scale, this._vertical ? scale : 1);
    }

    // Let the box also pick (and paint) over `rect`, a rectangle on the stage: along the dock, and
    // across it only away from the screen edge, never towards it. Across, Dash to Dock's clip is
    // what slides the dock out of view; reaching away from the edge cannot keep the dock in view,
    // as nothing in the box paints there. null: back to Dash to Dock's clip (widened as before).
    // The rectangle is kept in the box's own coordinates: the box slides when the dock shows.
    reach(rect, side) {
        this._reach = null;
        if (rect && this._box) {
            const [ox, oy] = this._box.get_transformed_position();
            this._reach = {rect: {x1: rect.x1 - ox, y1: rect.y1 - oy, x2: rect.x2 - ox, y2: rect.y2 - oy}, side};
        }
        this._clip();
    }

    release() {
        if (!this.background)
            return;
        const background = this.background;
        this.background = null;
        background.disconnectObject(this);
        background.set_scale(1, 1);
        if (this._box) {
            this._box.disconnectObject(this);
            if (this._own && this._base)
                this._box.set_clip(...this._base);
        }
        this._box = null;
    }

    _dockClipped() {
        if (!this._box?.has_clip)
            return;
        const rect = this._box.get_clip();
        if (this._own && rect.every((v, i) => v === this._own[i]))
            return;
        this._base = rect;
        this._own = null;
        this._clip();
    }

    _clip() {
        if (!this._box || !this._base || !this.background)
            return;
        const [x, y, w, h] = this._base;
        const length = this._vertical ? this.background.height : this.background.width;
        const scale = this._vertical ? this.background.scale_y : this.background.scale_x;
        const half = Math.ceil(Math.max(0, scale - 1) * length / 2);
        let [x1, y1, x2, y2] = this._vertical ? [x, y - half, x + w, y + h + half] : [x - half, y, x + w + half, y + h];
        if (this._reach) {
            const {rect: r, side} = this._reach;
            if (this._vertical) {
                y1 = Math.min(y1, r.y1);
                y2 = Math.max(y2, r.y2);
                if (side.pivot[0] === 0)
                    x2 = Math.max(x2, r.x2);
                else
                    x1 = Math.min(x1, r.x1);
            } else {
                x1 = Math.min(x1, r.x1);
                x2 = Math.max(x2, r.x2);
                if (side.pivot[1] === 0)
                    y2 = Math.max(y2, r.y2);
                else
                    y1 = Math.min(y1, r.y1);
            }
        }
        // as the actor keeps them, in single precision: _dockClipped() must know them again, or this
        // would take its own clip for Dash to Dock's and widen it over and over (at 125 %, the shell hung)
        const clip = [x1, y1, x2 - x1, y2 - y1].map(Math.fround);
        if (!clip.every(Number.isFinite)) // never equal to itself: the same endless loop
            return;
        this._own = clip;
        this._box.set_clip(...this._own);
    }
}

// The side of the screen the dock is on: one of SIDES.
function dockSide(dock) {
    return SIDES[Object.keys(SIDES).find(s => dock.has_style_class_name(s)) ?? 'bottom'];
}

/**
 * The separators shown in the dock.
 *
 * @param {Clutter.Actor} dock
 * @returns {Clutter.Actor[]}
 */
function dockSeparators(dock) {
    const out = [];
    const walk = actor => {
        for (const child of actor.get_children()) {
            if (child.has_style_class_name?.('dash-separator')) {
                if (child.visible && child.mapped)
                    out.push(child);
            } else if (!child.has_style_class_name?.('dash-item-container')) {
                walk(child);
            }
        }
    };
    walk(dock);
    return out;
}

/**
 * The dock's background: Dash to Dock's dash keeps it in a "dash-background" widget, a sibling of
 * the scroll view, so it is not clipped with the icons.
 *
 * @param {Clutter.Actor} dock
 * @returns {Clutter.Actor|null}
 */
function dockBackground(dock) {
    const queue = [dock];
    while (queue.length) {
        const actor = queue.shift();
        if (actor.has_style_class_name?.('dash-background'))
            return actor;
        if (!actor.has_style_class_name?.('dash-item-container'))
            queue.push(...actor.get_children());
    }
    return null;
}

/**
 * The first reactive actor inside the dock, breadth first.
 *
 * @param {Clutter.Actor} dock
 * @returns {Clutter.Actor|null}
 */
function reactiveInside(dock) {
    const queue = [dock];
    while (queue.length) {
        const actor = queue.shift();
        if (actor.reactive)
            return actor;
        queue.push(...actor.get_children());
    }
    return null;
}

/**
 * The dock's icons in order (the "show applications" button and every app), each with the
 * dash item container that holds it.
 *
 * @param {Clutter.Actor} dock
 * @returns {{icon: Clutter.Actor, container: Clutter.Actor}[]}
 */
function dockIcons(dock) {
    const out = [];
    const walk = actor => {
        for (const child of actor.get_children()) {
            if (child.has_style_class_name?.('dash-item-container')) {
                const icon = child.get_first_child();
                if (icon && child.visible && child.mapped)
                    out.push({icon, container: child});
            } else {
                walk(child);
            }
        }
    };
    walk(dock);
    return out;
}

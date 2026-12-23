// SPDX-License-Identifier: GPL-3.0-or-later
// A board of things that can be picked up, dropped anywhere, pulled to another size, or put away.
// While one is held, the others make room for it at once; whatever moves, moves on a spring.
//
// The board knows nothing of tiles or widgets. A plan tells it:
//   zones                 names of the lists, e.g. ['shown', 'hidden']; tray: the one for things put away
//   away                  what a screen reader says of those there ('not shown'); home: where they come back to
//   still                 true: there is nothing to choose, a click only gives the focus
//   read()                {lists: {zone: [id]}, sizes: {id: value}} as the settings are now
//   writable()            may anything be changed
//   layout(state, width)  {rects: {id: {x, y, w, h}}, decor: [{x, y, w, h, r} | {text, x, y}], height}
//   accepts(id, zone)     may it go there
//   sizes(id, width)      null, or {axis: 'x' | 'y', choices: [{value, label, extent in px}]}
//   name(id)              what it is called
//   draw(face, s, w, h)   draws one (face: id, board, zone)
//   commit(label, state)  keep this
//   preview(state)        this is what letting go now would do; null: nothing is held any more
//
// Pointer: drag to move, pull the far edge to resize, click to choose (or, in the tray, to add).
// Keys on a focused one: arrows go to its neighbours, Ctrl+arrows move it, + and - resize it, Delete
// puts it away, Enter chooses (or adds) it, Esc lets go of a drag.
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk';
import Gtk from 'gi://Gtk';
import {Spring, nearestPlace, nearestSize, placed, rubber} from './arrange.js';
import {drawText, rect, rgba, rounded} from './stage.js';
import {clamp, same} from './util.js';

const START = 5; // px before a press becomes a drag
const GRIP = 16; // px of the far edge that resize
const EDGE = 48; // px from the end of the page where a held one scrolls it
const BOX = ['x', 'y', 'w', 'h'];
const point = (x, y) => new Graphene.Point({x, y});

const Face = GObject.registerClass(
class GoldengateFace extends Gtk.Widget {
    constructor(board, id) {
        super({focusable: true, css_classes: ['face'], accessible_role: Gtk.AccessibleRole.BUTTON, can_target: false});
        this.board = board;
        this.id = id;
        this.zone = null;
        this.spring = null; // {x, y, w, h, scale, alpha}: made when it first gets a place
    }

    vfunc_measure() {
        return [0, 0, -1, -1];
    }

    vfunc_snapshot(s) {
        const w = this.get_width(), h = this.get_height();
        if (w > 0 && h > 0)
            this.board.plan.draw(this, s, w, h);
    }
});

export const Board = GObject.registerClass({
    // chosen: another one is; placed: things have new places
    Signals: {'chosen': {}, 'placed': {}},
}, class GoldengateBoard extends Gtk.Widget {
    constructor(plan, title) {
        super({css_classes: ['board'], hexpand: true, accessible_role: Gtk.AccessibleRole.GROUP});
        this.update_property([Gtk.AccessibleProperty.LABEL], [title]);
        this.plan = plan;
        this.chosen = null;
        this.hover = null; // {id, part: 'body' | 'grip' | 'badge'}
        this._faces = new Map();
        this._width = 0;
        this._tall = null; // the height, a spring
        this._ghost = null; // where the held one will land
        this._held = null;
        this._state = plan.read();
        this._decor = [];

        const drag = this._drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (g, x, y) => this._press(x, y));
        drag.connect('drag-update', (g, dx, dy) => this._pull(dx, dy));
        drag.connect('drag-end', () => this._drop());
        drag.connect('cancel', () => this.letGo());
        this.add_controller(drag);
        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (c, x, y) => this._over(x, y));
        motion.connect('leave', () => this._over(null));
        this.add_controller(motion);
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (c, key, code, mods) => this._key(key, mods));
        this.add_controller(keys);
        // GTK wants a widget's children gone before it is: they are made again if it comes back
        this.connect('unrealize', () => {
            for (const f of this._faces.values())
                f.unparent();
            this._faces.clear();
            this._width = 0;
        });
        this.connect('unmap', () => this.letGo());
        this._place(true);
    }

    get moves() {
        return this.get_settings().gtk_enable_animations;
    }

    // the id being dragged or pulled right now
    get held() {
        return this._held?.moved ? this._held.id : null;
    }

    get state() {
        return this._state;
    }

    sizeOf(id) {
        return this._state.sizes[id];
    }

    // The settings changed (by us, an undo, the desktop itself): go there.
    sync() {
        if (this._held) {
            this._late = true;
            return;
        }
        this._state = this.plan.read();
        if (this.chosen && this._zoneOf(this.chosen) === null)
            this.choose(null);
        this._place();
        for (const f of this._faces.values())
            f.queue_draw();
    }

    choose(id) {
        if (id === this.chosen)
            return;
        this.chosen = id;
        for (const f of this._faces.values())
            f.queue_draw();
        this.emit('chosen');
    }

    _zoneOf(id) {
        return this.plan.zones.find(z => this._state.lists[z].includes(id)) ?? null;
    }

    // Where one is heading, for something that points at it.
    placeOf(id) {
        const s = this._faces.get(id)?.spring;
        return s ? {x: s.x.to, y: s.y.to, w: s.w.to, h: s.h.to} : null;
    }

    // ---- places ----
    // Everything's target for the state as it is; `jump`: be there at once.
    _place(jump = false) {
        const width = this._width || 342;
        jump ||= !this._width || !this.moves;
        const l = this.plan.layout(this._state, width);
        this._decor = l.decor;
        const h = this._held;
        for (const zone of this.plan.zones) {
            this._state.lists[zone].forEach((id, i, all) => {
                let f = this._faces.get(id);
                if (!f) {
                    if (!this.get_realized())
                        return; // made when it is
                    f = new Face(this, id);
                    f.set_parent(this);
                    this._faces.set(id, f);
                }
                f.zone = zone;
                const r = l.rects[id];
                const size = this.plan.sizes(id, width)?.choices.find(c => c.value === this.sizeOf(id))?.label;
                f.update_property([Gtk.AccessibleProperty.LABEL], [[this.plan.name(id), size,
                    zone === this.plan.tray ? this.plan.away ?? 'not shown' : `${i + 1} of ${all.length}`].filter(Boolean).join(', ')]);
                f.spring ??= {
                    ...Object.fromEntries(BOX.map(k => [k, new Spring(r[k])])),
                    scale: new Spring(jump ? 1 : 0.8, {stiffness: 600, damping: 0.7}), alpha: new Spring(jump ? 1 : 0),
                };
                const s = f.spring;
                const lifted = h?.moved && h.id === id;
                for (const k of BOX) {
                    // what the hand has hold of is not ours to move
                    if (!(lifted && (h.kind === 'move' ? k === 'x' || k === 'y' : k === h.axisSize)))
                        s[k].to = r[k];
                }
                s.scale.to = lifted && h.kind === 'move' ? 1.05 : 1;
                s.alpha.to = 1;
                if (jump && !lifted)
                    Object.values(s).forEach(v => v.jump(v.to));
            });
        }
        const here = new Set(this.plan.zones.flatMap(z => this._state.lists[z]));
        for (const [id, f] of this._faces) {
            if (!here.has(id)) {
                f.unparent();
                this._faces.delete(id);
            }
        }
        const target = h?.moved && h.kind === 'move' ? l.rects[h.id] : null;
        if (target) {
            this._ghost ??= {...Object.fromEntries(BOX.map(k => [k, new Spring(target[k])])), alpha: new Spring(0)};
            for (const k of BOX)
                this._ghost[k].to = target[k];
        }
        if (this._ghost)
            this._ghost.alpha.to = target ? 1 : 0;
        this._tall ??= new Spring(l.height, {damping: 1});
        this._tall.to = l.height;
        if (jump)
            this._tall.jump(l.height);
        this.queue_resize();
        this._run();
        this.plan.preview(h?.moved ? this._state : null);
        this.emit('placed');
    }

    _run() {
        if (this._tick)
            return;
        this._last = null;
        this._tick = this.add_tick_callback((w, clock) => {
            const now = clock.get_frame_time() / 1e6;
            const dt = this._last === null ? 1 / 60 : clamp(now - this._last, 0.001, 0.05);
            this._last = now;
            const still = !this.moves;
            let busy = false;
            const go = (spring, near) => {
                if (still)
                    spring.jump(spring.to);
                else if (spring.step(dt, near))
                    busy = true;
            };
            for (const f of this._faces.values()) {
                BOX.forEach(k => go(f.spring[k], 0.05));
                go(f.spring.scale, 0.001);
                go(f.spring.alpha, 0.004);
            }
            if (this._ghost) {
                BOX.forEach(k => go(this._ghost[k], 0.05));
                go(this._ghost.alpha, 0.004);
                if (this._ghost.alpha.resting && this._ghost.alpha.v === 0)
                    this._ghost = null;
            }
            const before = Math.round(this._tall.v);
            go(this._tall, 0.3);
            if (this._held?.moved) {
                this._scroll(dt);
                this._follow();
                busy = true;
            }
            if (Math.round(this._tall.v) !== before)
                this.queue_resize();
            else
                this.queue_allocate();
            this.queue_draw();
            if (busy)
                return GLib.SOURCE_CONTINUE;
            this._tick = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(orientation, across) {
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [240, 342, -1, -1];
        const h = Math.round(across > 0 && across !== this._width ? this.plan.layout(this._state, across).height : this._tall.v);
        return [h, h, -1, -1];
    }

    vfunc_size_allocate(width) {
        if (width !== this._width) {
            this._width = width;
            this._place(true);
        }
        for (const f of this._faces.values()) {
            const s = f.spring, w = Math.max(1, s.w.v), h = Math.max(1, s.h.v), k = s.scale.v;
            f.measure(Gtk.Orientation.HORIZONTAL, -1);
            f.allocate(Math.round(w), Math.round(h), -1,
                new Gsk.Transform().translate(point(s.x.v + w / 2 * (1 - k), s.y.v + h / 2 * (1 - k))).scale(k, k));
        }
    }

    vfunc_snapshot(s) {
        const ink = this.get_color(), tone = a => rgba(ink.red, ink.green, ink.blue, a);
        const fill = (x, y, w, h, r, a) => {
            s.push_rounded_clip(rounded(x, y, w, h, r));
            s.append_color(tone(a), rect(x, y, w, h));
            s.pop();
        };
        for (const d of this._decor) {
            if (d.text)
                drawText(this, s, d.text, d.x, d.y, d.size ?? 12, {weight: d.weight ?? 600, colour: tone(d.tone ?? 0.72), width: d.w ?? 0, middle: true});
            else
                fill(d.x, d.y, d.w, d.h, d.r, d.tone ?? 0.06);
        }
        const g = this._ghost;
        if (g && g.alpha.v > 0.01) {
            const a = clamp(g.alpha.v, 0, 1);
            fill(g.x.v, g.y.v, g.w.v, g.h.v, 18, 0.07 * a);
            s.append_border(rounded(g.x.v, g.y.v, g.w.v, g.h.v, 18), [1.5, 1.5, 1.5, 1.5], Array(4).fill(tone(0.28 * a)));
        }
        // the held one over the others, whatever its place in the list (and still while it settles)
        const top = this._faces.get(this._held?.id ?? this._lately);
        for (const f of this._faces.values()) {
            if (f !== top)
                this._paint(s, f);
        }
        if (top)
            this._paint(s, top);
        if (top && this._held?.moved && this._held.kind === 'size')
            this._bubble(s, top);
    }

    _paint(s, f) {
        const p = f.spring, a = clamp(p.alpha.v, 0, 1), lift = clamp((p.scale.v - 1) / 0.05, 0, 1);
        if (a < 0.01)
            return;
        s.push_opacity(a);
        if (lift > 0.01) {
            const k = p.scale.v, w = p.w.v * k, h = p.h.v * k, r = Math.min(18, w / 2) * k, box = rounded(p.x.v - (w - p.w.v) / 2, p.y.v - (h - p.h.v) / 2, w, h, r);
            s.append_outset_shadow(box, rgba(0, 0, 0, 0.34 * lift), 0, 10 * lift, 0, 26 * lift);
            // in the air it is solid: what it passes over does not show through
            const light = this.get_color().red < 0.5;
            s.push_rounded_clip(box);
            s.append_color(light ? rgba(0.95, 0.95, 0.96, 0.94 * lift) : rgba(0.23, 0.23, 0.25, 0.94 * lift), box.bounds);
            s.pop();
        }
        this.snapshot_child(f, s);
        s.pop();
    }

    // the size it will have, said on the one being pulled
    _bubble(s, f) {
        const label = this._sizes(f.id)?.choices.find(c => c.value === this.sizeOf(f.id))?.label;
        if (!label)
            return;
        const w = drawText(this, null, label, 0, 0, 13, {weight: 600})[0] + 24, p = f.spring;
        const x = clamp(p.x.v + p.w.v / 2 - w / 2, 0, Math.max(0, this._width - w)), y = Math.max(0, p.y.v - 34);
        s.push_rounded_clip(rounded(x, y, w, 28, 14));
        s.append_color(rgba(0.08, 0.08, 0.09, 0.92), rect(x, y, w, 28));
        s.pop();
        drawText(this, s, label, x + w / 2, y + 14, 13, {weight: 600, align: 0.5, middle: true});
    }

    // ---- the pointer ----
    _sizes(id) {
        return this._zoneOf(id) === this.plan.tray ? null : this.plan.sizes(id, this._width);
    }

    _hit(x, y) {
        for (const f of [...this._faces.values()].reverse()) {
            const p = f.spring, dx = x - p.x.to, dy = y - p.y.to, w = p.w.to, h = p.h.to;
            // the badge, on the corner of the one pointed at
            if (this.hover?.id === f.id && this.canGo(f) && Math.hypot(dx - 9, dy - 9) < 11)
                return {id: f.id, part: 'badge'};
            if (dx < 0 || dy < 0 || dx > w || dy > h)
                continue;
            const axis = this._sizes(f.id)?.axis;
            const grip = axis === 'x' ? dx > w - Math.min(GRIP, w / 3) : axis === 'y' ? dy > h - Math.min(GRIP, h / 3) : false;
            return {id: f.id, part: grip ? 'grip' : 'body', axis};
        }
        return null;
    }

    _over(x, y) {
        if (this._held)
            return;
        const hit = x === null || !this.plan.writable() ? null : this._hit(x, y);
        if (!same(hit, this.hover)) {
            this.hover = hit;
            this._faces.forEach(f => f.queue_draw());
        }
        this.set_cursor_from_name(!hit ? null : hit.part === 'badge' ? 'pointer'
            : hit.part === 'grip' ? hit.axis === 'x' ? 'ew-resize' : 'ns-resize' : 'grab');
    }

    _press(x, y) {
        const hit = this.plan.writable() ? this._hit(x, y) : null;
        if (!hit) {
            this._drag.set_state(Gtk.EventSequenceState.DENIED);
            this.choose(null);
            return;
        }
        const f = this._faces.get(hit.id), s = f.spring;
        this._lately = hit.id;
        f.grab_focus();
        this._held = {
            id: hit.id, part: hit.part, kind: hit.part === 'grip' ? 'size' : 'move', moved: false, before: this._state,
            x0: x, y0: y, x, y, fx: (x - s.x.v) / s.w.v, fy: (y - s.y.v) / s.h.v, // where on it the hand is, 0 to 1
            axis: hit.axis, axisSize: hit.axis === 'x' ? 'w' : 'h', from: hit.axis === 'x' ? s.w.v : s.h.v,
        };
    }

    _pull(dx, dy) {
        const h = this._held;
        if (!h)
            return;
        h.x = h.x0 + dx;
        h.y = h.y0 + dy;
        if (!h.moved) {
            if (h.part === 'badge' || Math.hypot(dx, dy) < START)
                return;
            h.moved = true;
            this._drag.set_state(Gtk.EventSequenceState.CLAIMED);
            this.set_cursor_from_name(h.kind === 'move' ? 'grabbing' : h.axis === 'x' ? 'ew-resize' : 'ns-resize');
            this._place();
        }
        this._follow();
        this._run();
    }

    // The held one is where the hand is; the others make room for where that would put it.
    _follow() {
        const h = this._held, s = this._faces.get(h.id).spring;
        if (h.kind === 'size') {
            const {choices} = this.plan.sizes(h.id, this._width);
            const ends = choices.map(c => c.extent);
            const px = rubber(h.from + (h.axis === 'x' ? h.x - h.x0 : h.y - h.y0), Math.min(...ends), Math.max(...ends));
            s[h.axisSize].jump(px);
            const {value} = nearestSize(choices, px);
            if (value !== this.sizeOf(h.id)) {
                this._state = {...this._state, sizes: {...this._state.sizes, [h.id]: value}};
                this._place();
            }
            return;
        }
        s.x.jump(h.x - h.fx * s.w.v);
        s.y.jump(h.y - h.fy * s.h.v);
        const zone = this._zoneOf(h.id);
        const now = {zone, index: this._state.lists[zone].indexOf(h.id)};
        const next = nearestPlace(this._state.lists, h.id, this.plan.zones.filter(z => this.plan.accepts(h.id, z)),
            lists => this.plan.layout({...this._state, lists}, this._width).rects[h.id],
            s.x.v + s.w.v / 2, s.y.v + s.h.v / 2, now);
        if (next && !same(next, now)) {
            this._state = {...this._state, lists: placed(this._state.lists, h.id, next.zone, next.index)};
            this._place();
        }
    }

    // Held near the end of the page: the page comes along.
    _scroll(dt) {
        const view = this.get_ancestor(Gtk.ScrolledWindow), h = this._held;
        const [ok, at] = view ? this.compute_point(view, point(h.x, h.y)) : [false];
        if (!ok)
            return;
        const height = view.get_height(), adj = view.vadjustment;
        const push = at.y < EDGE ? at.y - EDGE : at.y > height - EDGE ? at.y - height + EDGE : 0;
        if (!push)
            return;
        const was = adj.value;
        adj.value = was + clamp(push / EDGE, -1, 1) * 620 * dt;
        h.y += adj.value - was; // the board moved under a still hand; the next motion says the same
    }

    _drop() {
        const h = this._held;
        this._held = null;
        if (!h)
            return;
        this.set_cursor_from_name(null);
        if (h.moved)
            this._commit(h.before, h.kind === 'size' ? 'Resized' : this._zoneOf(h.id) === this.plan.tray ? 'Put away' : 'Moved', h.id);
        else if (h.part === 'badge')
            this.putAway(h.id);
        else if (this._zoneOf(h.id) === this.plan.tray)
            this.bringBack(h.id);
        else if (!this.plan.still)
            this.choose(this.chosen === h.id ? null : h.id);
        this._settle();
    }

    // Esc, or the page went away: everything back. Returns whether something was on the move.
    letGo() {
        const h = this._held;
        this._held = null;
        if (!h)
            return false;
        this._state = h.before;
        this.set_cursor_from_name(null);
        this._settle();
        return h.moved;
    }

    _settle() {
        this._place();
        if (this._late) {
            this._late = false;
            this.sync();
        }
    }

    // ---- what can be done to one ----
    // Can this one be put away from where it is?
    canGo(face) {
        return face.zone !== this.plan.tray && this.plan.accepts(face.id, this.plan.tray);
    }

    _commit(before, what, id) {
        if (!same(before, this._state))
            this.plan.commit(`${what} ${this.plan.name(id)}`, this._state);
    }

    _change(id, what, state) {
        const before = this._state;
        this._state = state;
        this._place();
        this._commit(before, what, id);
        // (a screen reader hears the new label of the focused one. Gtk.Accessible.announce would say
        // more, but GTK 4.24 crashes in it when the session has no accessibility bus.)
    }

    putAway(id) {
        if (this._zoneOf(id) === this.plan.tray || !this.plan.accepts(id, this.plan.tray) || !this.plan.writable())
            return;
        if (this.chosen === id)
            this.choose(null);
        this._change(id, 'Put away', {...this._state, lists: placed(this._state.lists, id, this.plan.tray, 0)});
    }

    bringBack(id) {
        const zone = this.plan.home ?? this.plan.zones.find(z => z !== this.plan.tray && this.plan.accepts(id, z));
        if (this._zoneOf(id) === this.plan.tray && this.plan.writable())
            this._change(id, 'Added', {...this._state, lists: placed(this._state.lists, id, zone, this._state.lists[zone].length)});
    }

    resize(id, value) {
        if (value !== this.sizeOf(id) && this.plan.writable())
            this._change(id, 'Resized', {...this._state, sizes: {...this._state.sizes, [id]: value}});
    }

    // ---- keys ----
    // The nearest other in a direction, by where things are on the board.
    _beside(id, dx, dy) {
        const mid = f => [f.spring.x.to + f.spring.w.to / 2, f.spring.y.to + f.spring.h.to / 2];
        const [x, y] = mid(this._faces.get(id));
        let best = null;
        for (const f of this._faces.values()) {
            const [fx, fy] = mid(f), along = (fx - x) * dx + (fy - y) * dy;
            const across = Math.abs((fx - x) * dy) + Math.abs((fy - y) * dx);
            if (f.id === id || along < 4 || (dx && across > 20))
                continue;
            const d = along + across * 0.4;
            if (!best || d < best.d)
                best = {f, d};
        }
        return best?.f ?? null;
    }

    _key(key, mods) {
        if (key === Gdk.KEY_Escape) {
            if (this._held)
                this.letGo();
            else if (this.chosen)
                this.choose(null);
            else
                return false;
            return true;
        }
        const f = this.get_focus_child();
        if (!f || this._held)
            return false;
        const {id} = f;
        const [dx, dy] = {[Gdk.KEY_Left]: [-1, 0], [Gdk.KEY_Right]: [1, 0], [Gdk.KEY_Up]: [0, -1], [Gdk.KEY_Down]: [0, 1]}[key] ?? [0, 0];
        if (dx || dy) {
            const next = this._beside(id, dx, dy);
            if (!(mods & Gdk.ModifierType.CONTROL_MASK)) {
                next?.grab_focus();
                return Boolean(next);
            }
            if (next && this.plan.writable() && this.plan.accepts(id, next.zone)) {
                const {lists} = this._state;
                this._change(id, 'Moved', {...this._state, lists: placed(lists, id, next.zone, lists[next.zone].indexOf(next.id))});
            }
            return true;
        }
        const by = {[Gdk.KEY_plus]: 1, [Gdk.KEY_equal]: 1, [Gdk.KEY_KP_Add]: 1, [Gdk.KEY_minus]: -1, [Gdk.KEY_KP_Subtract]: -1}[key];
        const sizes = by && this._sizes(id);
        if (sizes) {
            const values = sizes.choices.map(c => c.value);
            this.resize(id, values[clamp(values.indexOf(this.sizeOf(id)) + by, 0, values.length - 1)]);
        } else if (key === Gdk.KEY_Delete || key === Gdk.KEY_BackSpace) {
            this.putAway(id);
        } else if ([Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space].includes(key)) {
            if (f.zone === this.plan.tray)
                this.bringBack(id);
            else if (!this.plan.still)
                this.choose(this.chosen === id ? null : id);
        } else {
            return false;
        }
        return true;
    }
});

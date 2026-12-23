// SPDX-License-Identifier: GPL-3.0-or-later
// The two boards (board.js): Quick Settings' tiles and buttons, and the sidebar's widgets.
import {COLUMNS, SHAPES, SIZES, flow} from './arrange.js';
import {Board} from './board.js';
import {TILE_ICONS, drawIcon, drawText, iconFor, rect, rgba, rounded, tileName} from './stage.js';
import {clamp} from './util.js';

const mix = (a, b, t) => a + (b - a) * t;
const strings = v => (Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x))] : []);
const object = v => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});

export const BUTTONS = {
    screenshot: ['Screenshot', 'screenshooter-symbolic'], settings: ['Settings', 'org.gnome.Settings-symbolic'],
    lock: ['Lock', 'system-lock-screen-symbolic'], power: ['Power', 'system-shutdown-symbolic'],
};
export const isButton = id => Object.hasOwn(BUTTONS, id);
export const itemName = id => (isButton(id) ? `${BUTTONS[id][0]} button` : tileName(id));

// Quick Settings as the settings have it, whatever a hand-edited file holds.
export function quickState(model) {
    const look = object(model.saved('quick.look')), known = strings(model.saved('quick.known'));
    const saved = model.saved('quick.tiles'); // not a list: Lucent Control shows the usual ones
    const tiles = strings(Array.isArray(saved) ? saved : model.tileIds.shown).filter(t => !isButton(t)), chosen = model.saved('quick.buttons');
    const buttons = strings(Array.isArray(chosen) ? chosen : Object.keys(BUTTONS)).filter(isButton);
    const all = [...new Set([...model.tileIds.known, ...known, ...tiles])];
    const sizes = Object.fromEntries(all.map(id => [id, Object.hasOwn(SIZES, look[id]?.size) ? look[id].size : 'medium']));
    return {tiles, buttons, all, look, sizes};
}

// What one looks like: its own shape and icon, else the usual ones.
export function lookOf(model, id) {
    const own = object(object(model.saved('quick.look'))[id]);
    return {
        shape: Object.hasOwn(SHAPES, own.shape) ? own.shape : model.saved('quick.shape') ?? 'circle',
        ownShape: Object.hasOwn(SHAPES, own.shape) ? own.shape : null,
        icon: typeof own.icon === 'string' && own.icon ? own.icon : null,
        usual: isButton(id) ? BUTTONS[id][1] : TILE_ICONS[id] ?? 'application-x-addon-symbolic',
    };
}

// Changes what one looks like; null takes a choice away again. Only what differs is kept.
export function changeLook(all, id, what) {
    const look = {...object(all)};
    const own = Object.fromEntries(Object.entries({...object(look[id]), ...what}).filter(([, v]) => v !== null));
    if (Object.keys(own).length)
        look[id] = own;
    else
        delete look[id];
    return look;
}

// The parts every plan shares: what is chosen, pointed at, or can be pulled.
function frame(face, s, w, h, r, tone, {fill = 0.09} = {}) {
    const {board} = face, on = board.chosen === face.id, over = board.hover?.id === face.id && !board.held, tray = face.zone === board.plan.tray;
    const box = rounded(0, 0, w, h, r);
    s.push_rounded_clip(box);
    s.append_color(tone(fill + (over ? 0.05 : 0) + (on ? 0.05 : 0)), rect(0, 0, w, h));
    s.pop();
    if (tray)
        s.append_border(box, [1, 1, 1, 1], Array(4).fill(tone(0.2)));
    if (on)
        s.append_border(box, [2, 2, 2, 2], Array(4).fill(tone(0.85)));
}

function marks(face, s, w, h, tone) {
    const {board} = face, over = board.hover?.id === face.id && !board.held;
    const pulled = board.held === face.id;
    if (!over && !pulled)
        return;
    if (face.zone === board.plan.tray) {
        if (over)
            badge(s, tone, false);
        return;
    }
    const axis = board.plan.sizes(face.id, board.get_width())?.axis, strong = pulled || board.hover?.part === 'grip' ? 0.9 : 0.4;
    const [gw, gh] = axis === 'x' ? [4, 22] : [30, 4];
    if (axis) {
        const x = axis === 'x' ? w - 9 : w / 2 - gw / 2, y = axis === 'x' ? h / 2 - gh / 2 : h - 8;
        s.push_rounded_clip(rounded(x, y, gw, gh, 2));
        s.append_color(tone(strong), rect(x, y, gw, gh));
        s.pop();
    }
    if (over)
        badge(s, tone, true);
}

function badge(s, tone, minus) {
    const c = tone(1), dark = c.red + c.green + c.blue > 1.5;
    s.push_rounded_clip(rounded(0, 0, 18, 18, 9));
    s.append_color(tone(0.95), rect(0, 0, 18, 18));
    s.pop();
    const ink = dark ? rgba(0.1, 0.1, 0.1) : rgba(1, 1, 1);
    s.append_color(ink, rect(5, 8, 8, 2));
    if (!minus)
        s.append_color(ink, rect(8, 5, 2, 8));
}

const toneOf = face => {
    const c = face.get_color();
    return a => rgba(c.red, c.green, c.blue, a);
};

// ---- Quick Settings ---------------------------------------------------------------------------------
const PAD = 10, TILE = 58, GAP = 8, ROUND = 38;

export function quickBoard(app) {
    const {model} = app;
    let trayOrder = []; // the tray's own order lasts as long as the window
    const tileWidth = (span, width) => (width - 2 * PAD + GAP) * span / COLUMNS - GAP;
    const plan = {
        zones: ['buttons', 'tiles', 'tray'], tray: 'tray',
        writable: () => model.stores.control.writable(),
        name: itemName,
        accepts: (id, zone) => zone === 'tray' || zone === (isButton(id) ? 'buttons' : 'tiles'),
        read() {
            const q = quickState(model);
            const hidden = [...q.all.filter(id => !q.tiles.includes(id)), ...Object.keys(BUTTONS).filter(id => !q.buttons.includes(id))];
            const at = id => trayOrder.indexOf(id) >>> 0; // not in it: last
            const tray = hidden.map((id, i) => [id, i]).sort(([a, i], [b, j]) => at(a) - at(b) || i - j).map(([id]) => id);
            return {lists: {buttons: q.buttons, tiles: q.tiles, tray}, sizes: q.sizes};
        },
        layout({lists, sizes}, width) {
            const inner = width - 2 * PAD, rects = {}, decor = [];
            const head = ROUND + 2 * PAD;
            decor.push({x: 0, y: 0, w: width, h: head, r: 24});
            decor.push({text: 'Buttons', x: PAD + 8, y: head / 2});
            lists.buttons.forEach((id, i) => {
                rects[id] = {x: width - PAD - (lists.buttons.length - i) * (ROUND + GAP) + GAP, y: PAD, w: ROUND, h: ROUND};
            });
            const top = head + 10;
            const tiles = flow(lists.tiles.map(id => ({id, span: SIZES[sizes[id]]})), {x: PAD, y: top + PAD, width: inner, height: TILE, gap: GAP});
            const end = Math.max(tiles.bottom, top + PAD + TILE) + PAD;
            decor.push({x: 0, y: top, w: width, h: end - top, r: 24});
            if (!lists.tiles.length)
                decor.push({text: 'No tiles. Drag some up from below.', x: PAD + 8, y: (top + end) / 2, w: inner - 16});
            const title = end + 22;
            decor.push({text: 'Not shown', x: PAD, y: title});
            const tray = flow(lists.tray.map(id => ({id, span: isButton(id) ? 1 : 2})), {x: 0, y: title + 16, width, height: 48, gap: GAP});
            const low = Math.max(tray.bottom, title + 16 + 48);
            if (!lists.tray.length)
                decor.push({x: 0, y: title + 16, w: width, h: 48, r: 18, tone: 0.04}, {text: 'Drag here what you do not need', x: PAD + 8, y: title + 40, w: inner - 16});
            Object.assign(rects, tiles.rects, tray.rects);
            return {rects, decor, height: Math.ceil(low + 4)};
        },
        sizes: (id, width) => (isButton(id) ? null : {axis: 'x', choices: [['small', 'Small'], ['medium', 'Medium'], ['wide', 'Wide']]
            .map(([value, label]) => ({value, label, extent: tileWidth(SIZES[value], width)}))}),
        draw(face, s, w, h) {
            const tone = toneOf(face), look = lookOf(model, face.id), button = isButton(face.id), tray = face.zone === 'tray';
            const disc = button && !tray ? Math.min(w, h) : Math.min(36, h - 14), size = button ? 17 : model.v('quick.iconsize') ?? 18;
            if (!button || tray)
                frame(face, s, w, h, 18, tone, {fill: tray ? 0.03 : 0.08});
            // from only a disc to a disc with words, as wide as it is right now
            const words = button ? 0 : clamp((w - 96) / 40, 0, 1);
            const x = mix((w - disc) / 2, 9, words), y = (h - disc) / 2;
            const box = rounded(x, y, disc, disc, disc * SHAPES[look.shape]), on = button && !tray && face.board.chosen === face.id;
            s.push_rounded_clip(box);
            s.append_color(tone(button && !tray && face.board.hover?.id === face.id ? 0.24 : 0.16), rect(x, y, disc, disc));
            s.pop();
            if (on)
                s.append_border(box, [2, 2, 2, 2], Array(4).fill(tone(0.85)));
            drawIcon(s, iconFor(face, look.icon, look.usual, size), x + (disc - size) / 2, y + (disc - size) / 2, size, tone(tray ? 0.75 : 1));
            if (words > 0.02) {
                s.push_opacity(words);
                drawText(face, s, tileName(face.id), x + disc + 9, h / 2, 13, {weight: 600, middle: true, lines: 2, width: Math.max(1, w - x - disc - 19), colour: tone(tray ? 0.75 : 1)});
                s.pop();
            }
            if (!button || tray)
                marks(face, s, w, h, tone);
        },
        // the settings that make it look like this
        values({lists, sizes}) {
            const q = quickState(model);
            let look = q.look;
            for (const id of q.all) {
                if (sizes[id] !== q.sizes[id])
                    look = changeLook(look, id, {size: sizes[id] === 'medium' ? null : sizes[id]});
            }
            // saved as the eye reads them, so the list means what is on screen
            const {order} = flow(lists.tiles.map(id => ({id, span: SIZES[sizes[id]]})), {width: 342, height: TILE});
            return {'quick.tiles': order, 'quick.known': q.all, 'quick.buttons': lists.buttons, 'quick.look': look};
        },
        preview: state => model.preview(state && plan.values(state)),
        commit(label, state) {
            trayOrder = [...state.lists.tray];
            keep(app, label, plan.values(state));
        },
    };
    return follow(new Board(plan, 'Your tiles and buttons'), model.stores.control);
}

// ---- the sidebar -------------------------------------------------------------------------------------
export const WIDGETS = {notes: ['Notes', 'view-list-symbolic'], player: ['Player', 'audio-x-generic-symbolic'], downloads: ['Downloads', 'folder-download-symbolic']};
const CHIP = 48;
const range = (from, to, step) => Array.from({length: Math.round((to - from) / step) + 1}, (_, i) => from + i * step);
const WIDGET_SIZES = {
    notes: range(20, 100, 5).map(value => ({value, label: value === 100 ? 'As long as they need' : `Up to ${value}% of the screen`, extent: 66 + value * 1.2})),
    player: [['small', 'Small', 66], ['medium', 'Medium', 92], ['large', 'Large', 124]].map(([value, label, extent]) => ({value, label, extent})),
    downloads: range(1, 8, 1).map(value => ({value, label: value === 1 ? '1 at a time' : `${value} at a time`, extent: 36 + value * 24})),
};
const SIZE_SETTING = {notes: 'sidebar.notesheight', player: 'sidebar.playersize', downloads: 'sidebar.rows'};

export function widgetOrder(model) {
    const all = Object.keys(WIDGETS);
    return [...new Set([...strings(model.saved('sidebar.order')).filter(k => all.includes(k)), ...all])];
}

export function sidebarBoard(app) {
    const {model} = app;
    const plan = {
        zones: ['shown', 'tray'], tray: 'tray',
        writable: () => model.stores.shelf.writable(),
        name: id => WIDGETS[id][0],
        accepts: () => true,
        read() {
            const order = widgetOrder(model);
            const snapTo = (id, v) => WIDGET_SIZES[id].reduce((a, b) => (Math.abs(b.value - v) < Math.abs(a.value - v) ? b : a)).value;
            return {
                lists: {shown: order.filter(id => model.saved(`sidebar.${id}`)), tray: order.filter(id => !model.saved(`sidebar.${id}`))},
                sizes: Object.fromEntries(Object.keys(WIDGETS).map(id => {
                    const v = model.saved(SIZE_SETTING[id]);
                    return [id, typeof v === 'number' ? snapTo(id, v) : v];
                })),
            };
        },
        layout({lists, sizes}, width) {
            const rects = {}, decor = [];
            let y = PAD;
            for (const id of lists.shown) {
                const h = WIDGET_SIZES[id].find(c => c.value === sizes[id]).extent;
                rects[id] = {x: PAD, y, w: width - 2 * PAD, h};
                y += h + 10;
            }
            const end = Math.max(y - 10, PAD + CHIP) + PAD;
            decor.push({x: 0, y: 0, w: width, h: end, r: 24});
            if (!lists.shown.length)
                decor.push({text: 'An empty sidebar. Drag something up from below.', x: PAD + 8, y: end / 2, w: width - 2 * PAD - 16});
            const title = end + 22;
            decor.push({text: 'Not shown', x: PAD, y: title});
            const tray = flow(lists.tray.map(id => ({id, span: 2})), {x: 0, y: title + 16, width, height: CHIP, gap: GAP});
            if (!lists.tray.length)
                decor.push({x: 0, y: title + 16, w: width, h: CHIP, r: 18, tone: 0.04}, {text: 'Drag here what you do not need', x: PAD + 8, y: title + 40, w: width - 2 * PAD - 16});
            Object.assign(rects, tray.rects);
            return {rects, decor, height: Math.ceil(Math.max(tray.bottom, title + 16 + CHIP) + 4)};
        },
        sizes: id => ({axis: 'y', choices: WIDGET_SIZES[id]}),
        draw(face, s, w, h) {
            const tone = toneOf(face), tray = face.zone === 'tray', open = clamp((h - CHIP) / 16, 0, 1);
            frame(face, s, w, h, 18, tone, {fill: tray ? 0.03 : 0.09});
            const [name, icon] = WIDGETS[face.id];
            const top = mix(h / 2, 17, open);
            drawIcon(s, iconFor(face, null, icon, 16), 14, top - 8, 16, tone(0.8));
            drawText(face, s, name, 40, top, 13, {weight: 600, middle: true, width: w - 60, colour: tone(tray ? 0.75 : 1)});
            if (open > 0.02) {
                s.push_opacity(open);
                s.push_clip(rect(0, 0, w, h - 10));
                WIDGET_ART[face.id](face, s, w, h, tone);
                s.pop();
                s.pop();
            }
            marks(face, s, w, h, tone);
        },
        values({lists, sizes}) {
            const out = {'sidebar.order': [...lists.shown, ...lists.tray]}, now = plan.read().sizes;
            for (const id of Object.keys(WIDGETS)) {
                out[`sidebar.${id}`] = lists.shown.includes(id);
                if (now[id] !== sizes[id]) // one set by hand between two steps stays as it is
                    out[SIZE_SETTING[id]] = sizes[id];
            }
            return out;
        },
        preview: state => model.preview(state && plan.values(state)),
        commit: (label, state) => keep(app, label, plan.values(state)),
    };
    return follow(new Board(plan, 'The sidebar’s widgets'), model.stores.shelf);
}

const bar = (s, x, y, w, h, colour) => {
    s.push_rounded_clip(rounded(x, y, w, h, h / 2));
    s.append_color(colour, rect(x, y, w, h));
    s.pop();
};
// Enough of each widget to know it by; it fills whatever height it is given.
const WIDGET_ART = {
    notes(face, s, w, h, tone) {
        [0.62, 0.44, 0.7, 0.36, 0.56, 0.48, 0.66].forEach((len, i) => bar(s, 40, 38 + i * 21, (w - 60) * len, 7, tone(0.26)));
    },
    player(face, s, w, h, tone) {
        const line = clamp((h - 66) / 26, 0, 1), foot = h - 25;
        bar(s, 40, 34 + 6 * line, (w - 80) * 0.5, 7, tone(0.4 * clamp((h - 66) / 20, 0, 1)));
        if (line > 0.02) {
            const y = foot - 26;
            bar(s, 14, y, w - 28, 4, tone(0.2 * line));
            bar(s, 14, y, (w - 28) * 0.42, 4, tone(0.85 * line));
        }
        for (const [dx, d] of [[-38, 18], [0, 24], [38, 18]])
            bar(s, w / 2 + dx - d / 2, foot - d / 2, d, d, tone(dx ? 0.22 : 0.8));
    },
    downloads(face, s, w, h, tone) {
        for (let y = 36, i = 0; y + 16 < h - 4; y += 24, i++) {
            bar(s, 40, y, (w - 130) * [0.9, 0.7, 0.8, 0.6][i % 4], 7, tone(0.32));
            bar(s, w - 74, y, 56, 7, tone(0.18));
        }
    },
};

// Several settings, one step to undo.
function keep(app, label, values) {
    app.history.group(label, () => Object.entries(values).forEach(([id, value]) => app.model.set(id, value)));
}

function follow(board, store) {
    let stop = null;
    board.connect('realize', () => {
        stop = store.on(() => board.sync());
        board.sync();
    });
    board.connect('unrealize', () => stop?.());
    return board;
}

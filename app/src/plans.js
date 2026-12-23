// SPDX-License-Identifier: GPL-3.0-or-later
// The two boards (board.js): Quick Settings' tiles and buttons, and the sidebar's widgets.
import {COLUMNS, SHAPES, SIDES, SIZES, ZONES, arrangeBar, flow, weave} from './arrange.js';
import {Board} from './board.js';
import {BUTTON_ICONS, TILE_ICONS, drawIcon, drawText, iconFor, rect, rgba, rounded, tileName} from './stage.js';
import {clamp} from './util.js';

const mix = (a, b, t) => a + (b - a) * t;
const strings = v => (Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x))] : []);
const object = v => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});

export const BUTTONS = {
    edit: ['Edit', BUTTON_ICONS.edit], screenshot: ['Screenshot', BUTTON_ICONS.screenshot], settings: ['Settings', BUTTON_ICONS.settings],
    lock: ['Lock', BUTTON_ICONS.lock], power: ['Power', BUTTON_ICONS.power],
};
export const isButton = id => Object.hasOwn(BUTTONS, id);
export const itemName = id => (isButton(id) ? `${BUTTONS[id][0]} button` : tileName(id));

// Quick Settings as the settings have it, whatever a hand-edited file holds.
export function quickState(model) {
    const look = object(model.saved('quick.look')), known = strings(model.saved('quick.known'));
    const saved = model.saved('quick.tiles'); // not a list: Lucent Control shows the usual ones
    const tiles = strings(Array.isArray(saved) ? saved : model.tileIds.shown).filter(t => !isButton(t)), chosen = model.saved('quick.buttons');
    const buttons = strings(Array.isArray(chosen) ? chosen : ['screenshot', 'settings', 'lock', 'power']).filter(isButton);
    const first = model.saved('quick.buttonsleft');
    const left = strings(Array.isArray(first) ? first : ['edit']).filter(b => isButton(b) && !buttons.includes(b));
    const all = [...new Set([...model.tileIds.known, ...known, ...tiles])];
    const sizes = Object.fromEntries(all.map(id => [id, Object.hasOwn(SIZES, look[id]?.size) ? look[id].size : 'medium']));
    return {tiles, left, buttons, all, look, sizes};
}

// Why GNOME leaves a tile out.
const WHY = {
    'keyboard-light': 'Linux has found no keyboard whose light it can change. Many wireless keyboards have a light but do not offer it to the computer.',
    'battery': 'GNOME shows the battery in the top row by itself, on computers that have one.',
    'airplane': 'GNOME offers Airplane Mode only on portable computers.',
    'rotation': 'This needs a screen that knows which way up it is.',
    'mobile': 'This needs a mobile modem.',
    'bt-network': 'This needs a paired phone that shares its connection over Bluetooth.',
    'vpn': 'No VPN is set up. Add one in Settings, under Network.',
    'wired': 'No network cable socket was found.',
    'wifi': 'No Wi-Fi adapter was found.',
    'hotspot': 'No Wi-Fi adapter that can make a hotspot was found.',
    'bluetooth': 'No Bluetooth adapter was found.',
    'power-mode': 'The power mode service is not running.',
};
export const whyNot = id => WHY[id] ?? 'What it belongs to is not here or not running now.';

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
    if (over && board.canGo(face))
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
    const here = id => isButton(id) || model.hasTile(id);
    const tileWidth = (span, width) => (width - 2 * PAD + GAP) * span / COLUMNS - GAP;
    const plan = {
        zones: ['left', 'buttons', 'tiles', 'tray', 'gone'], tray: 'tray', // gone: this computer does not have them
        writable: () => model.stores.control.writable(),
        name: itemName,
        accepts: (id, zone) => zone !== 'gone' && here(id) && (zone === 'tray' || (isButton(id) ? zone === 'left' || zone === 'buttons' : zone === 'tiles')),
        read() {
            const q = quickState(model);
            const hidden = [...q.all.filter(id => !q.tiles.includes(id) && here(id)), ...Object.keys(BUTTONS).filter(id => !q.buttons.includes(id) && !q.left.includes(id))];
            const at = id => trayOrder.indexOf(id) >>> 0; // not in it: last
            const tray = hidden.map((id, i) => [id, i]).sort(([a, i], [b, j]) => at(a) - at(b) || i - j).map(([id]) => id);
            return {lists: {left: q.left, buttons: q.buttons, tiles: q.tiles.filter(here), tray, gone: q.all.filter(id => !here(id))}, sizes: q.sizes};
        },
        layout({lists, sizes}, width) {
            const inner = width - 2 * PAD, rects = {}, decor = [];
            const head = ROUND + 2 * PAD;
            decor.push({x: 0, y: 0, w: width, h: head, r: 24});
            lists.left.forEach((id, i) => {
                rects[id] = {x: PAD + i * (ROUND + GAP), y: PAD, w: ROUND, h: ROUND};
            });
            if (!lists.left.length && !lists.buttons.length)
                decor.push({text: 'No buttons', x: PAD + 8, y: head / 2});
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
            if (!lists.gone.length)
                return {rects, decor, height: Math.ceil(low + 4)};
            decor.push({text: 'Not available on this computer', x: PAD, y: low + 22});
            const gone = flow(lists.gone.map(id => ({id, span: 2})), {x: 0, y: low + 38, width, height: 48, gap: GAP});
            Object.assign(rects, gone.rects);
            return {rects, decor, height: Math.ceil(gone.bottom + 4)};
        },
        sizes: (id, width) => (isButton(id) || !here(id) ? null : {axis: 'x', choices: [['small', 'Small'], ['medium', 'Medium'], ['wide', 'Wide']]
            .map(([value, label]) => ({value, label, extent: tileWidth(SIZES[value], width)}))}),
        draw(face, s, w, h) {
            const tone = toneOf(face), look = lookOf(model, face.id), button = isButton(face.id), gone = face.zone === 'gone', tray = face.zone === 'tray' || gone;
            const strong = gone ? 0.5 : tray ? 0.75 : 1;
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
            drawIcon(s, iconFor(face, look.icon, look.usual, size), x + (disc - size) / 2, y + (disc - size) / 2, size, tone(strong));
            if (words > 0.02) {
                s.push_opacity(words);
                drawText(face, s, tileName(face.id), x + disc + 9, h / 2, 13, {weight: 600, middle: true, lines: 2, width: Math.max(1, w - x - disc - 19), colour: tone(strong)});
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
            return {'quick.tiles': weave(q.tiles, order, q.tiles.filter(id => !here(id))), 'quick.known': q.all, 'quick.buttonsleft': lists.left, 'quick.buttons': lists.buttons, 'quick.look': look};
        },
        preview: state => model.preview(state && plan.values(state)),
        commit(label, state) {
            trayOrder = [...state.lists.tray];
            keep(app, label, plan.values(state));
        },
    };
    return follow(new Board(plan, 'Your tiles and buttons'), model.stores.control, model.quickNow);
}

// ---- the top bar --------------------------------------------------------------------------------------
const CORE = {clock: ['Clock', 'preferences-system-time-symbolic'], system: ['CPU and memory', 'utilities-system-monitor-symbolic'],
    drawer: ['Tray arrow', 'pan-start-symbolic'], quickSettings: ['Quick Settings', 'emblem-system-symbolic']};
const KNOWN_ITEMS = {LogoMenu: ['Logo menu', 'start-here-symbolic'], clipboardIndicator: ['Clipboard', 'edit-paste-symbolic'],
    activities: ['Activities', 'view-grid-symbolic'], keyboard: ['Keyboard layout', 'input-keyboard-symbolic'], a11y: ['Accessibility', 'preferences-desktop-accessibility-symbolic']};
const nice = text => text.replace(/^tray:/, '').replace(/[-_.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().replace(/^./, c => c.toUpperCase());

// live: with a drag that is going on.
// {lists: {zone: [key]}, items: {key: {name, icon}}, rest: {zone: [chosen, but not here now]}}
export function barState(model, live = false) {
    const now = {left: [], center: [], right: [], tray: []}, items = {};
    for (const zone of ZONES) {
        const said = model.barNow.get(zone);
        for (const it of Array.isArray(said) ? said : []) {
            if (typeof it?.key !== 'string' || items[it.key])
                continue;
            const [name, icon] = CORE[it.key] ?? KNOWN_ITEMS[it.key] ?? (/space.?bar/i.test(it.key) ? ['Workspaces', 'view-paged-symbolic'] : [null, null]);
            items[it.key] = {name: name ?? nice(it.name || it.key), icon: icon ?? it.icon ?? 'application-x-addon-symbolic', own: icon ? null : it.icon};
            now[zone].push(it.key);
        }
    }
    // before the bar has said anything: what is on every bar
    for (const [key, zone] of [['clock', 'center'], ['system', 'right'], ['drawer', 'right'], ['quickSettings', 'right']]) {
        if (!items[key]) {
            items[key] = {name: CORE[key][0], icon: CORE[key][1]};
            now[zone].push(key);
        }
    }
    const saved = object(live ? model.v('bar.items') : model.saved('bar.items')), seen = new Set(), want = {}, rest = {};
    for (const zone of ZONES) {
        want[zone] = strings(saved[zone]).filter(k => !seen.has(k) && seen.add(k) && !(zone === 'tray' && CORE[k]));
        rest[zone] = want[zone].filter(k => !items[k]);
    }
    return {lists: arrangeBar(now, want), items, rest};
}

export function barBoard(app) {
    const {model} = app, widths = new Map();
    let state = barState(model);
    const item = id => state.items[id] ?? {name: nice(id), icon: 'application-x-addon-symbolic'};
    const chip = id => {
        const {name} = item(id);
        if (!widths.has(name))
            widths.set(name, Math.min(190, drawText(app.window, null, name, 0, 0, 13, {weight: 600})[0] + 54));
        return widths.get(name);
    };
    const titles = {left: 'Left', center: 'Middle', right: 'Right', tray: 'In the tray, behind the arrow'};
    const plan = {
        zones: ZONES, tray: 'tray', home: 'right', away: 'in the tray', still: true,
        writable: () => model.stores.tiles.writable(),
        name: id => item(id).name,
        accepts: (id, zone) => zone !== 'tray' || !CORE[id],
        read() {
            state = barState(model);
            return {lists: state.lists, sizes: {}};
        },
        layout({lists}, width) {
            const rects = {}, decor = [], H = 38, gap = 8;
            let y = 0;
            for (const zone of ZONES) {
                decor.push({text: titles[zone], x: PAD, y: y + 9});
                y += 22;
                // chips one after the other, on a new line when the line is full
                let x = PAD, line = y + PAD;
                for (const id of lists[zone]) {
                    const w = Math.min(chip(id), width - 2 * PAD);
                    if (x > PAD && x + w > width - PAD) {
                        x = PAD;
                        line += H + gap;
                    }
                    rects[id] = {x, y: line, w, h: H};
                    x += w + gap;
                }
                const end = line + H + PAD;
                decor.push({x: 0, y, w: width, h: end - y, r: 22, tone: zone === 'tray' ? 0.035 : 0.06});
                if (!lists[zone].length)
                    decor.push({text: zone === 'tray' ? 'Icons of apps, like Spotify, wait here' : 'Nothing here. Drag something in.', x: PAD + 8, y: (y + end) / 2, w: width - 2 * PAD - 16});
                y = end + 14;
            }
            return {rects, decor, height: Math.ceil(y - 10)};
        },
        sizes: () => null,
        draw(face, s, w, h) {
            const tone = toneOf(face), {name, icon, own} = item(face.id);
            frame(face, s, w, h, 14, tone, {fill: 0.1});
            drawIcon(s, iconFor(face, own ?? null, icon, 16), 14, h / 2 - 8, 16, tone(1));
            drawText(face, s, name, 38, h / 2, 13, {weight: 600, middle: true, width: Math.max(1, w - 48), colour: tone(1)});
            marks(face, s, w, h, tone);
        },
        values: ({lists}) => ({'bar.items': Object.fromEntries(ZONES.map(z => [z, [...lists[z], ...state.rest[z].filter(k => !lists[z].includes(k))]]))}),
        preview(next) {
            const held = board?.held, zone = held && ZONES.find(z => next?.lists[z].includes(held));
            if (zone)
                app.stage.barSide = SIDES.includes(zone) ? zone : 'right'; // the picture looks where it goes
            model.preview(next && plan.values(next));
        },
        commit: (label, next) => keep(app, label, plan.values(next)),
    };
    let board = null;
    board = new Board(plan, 'What is on the top bar');
    return follow(board, model);
}

// ---- the sidebar -------------------------------------------------------------------------------------
export const WIDGETS = {calendar: ['Calendar', 'x-office-calendar-symbolic'], notes: ['Notes', 'view-list-symbolic'], player: ['Player', 'audio-x-generic-symbolic'], downloads: ['Downloads', 'folder-download-symbolic']};
const CHIP = 48;
const range = (from, to, step) => Array.from({length: Math.round((to - from) / step) + 1}, (_, i) => from + i * step);
const CALENDAR_H = 150; // on the board; the calendar has one size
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
                sizes: Object.fromEntries(Object.keys(SIZE_SETTING).map(id => {
                    const v = model.saved(SIZE_SETTING[id]);
                    return [id, typeof v === 'number' ? snapTo(id, v) : v];
                })),
            };
        },
        layout({lists, sizes}, width) {
            const rects = {}, decor = [];
            let y = PAD;
            for (const id of lists.shown) {
                const h = WIDGET_SIZES[id]?.find(c => c.value === sizes[id]).extent ?? CALENDAR_H;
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
        sizes: id => (WIDGET_SIZES[id] ? {axis: 'y', choices: WIDGET_SIZES[id]} : null),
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
                if (SIZE_SETTING[id] && now[id] !== sizes[id]) // one set by hand between two steps stays as it is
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
    calendar(face, s, w, h, tone) {
        const col = (w - 60) / 7;
        for (let i = 0; i < 35; i++)
            bar(s, 40 + col * (i % 7), 40 + Math.floor(i / 7) * 20, 9, 9, tone(i === 17 ? 0.85 : 0.24));
    },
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

function follow(board, ...stores) {
    let stops = [];
    board.connect('realize', () => {
        stops = stores.map(store => store.on(() => board.sync()));
        board.sync();
    });
    board.connect('unrealize', () => stops.splice(0).forEach(stop => stop()));
    return board;
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Where each block of the sidebar goes. Pure arithmetic, so the rules are tested (tests/).
//
//   room ┌──────────┐
//        │ Calendar │
//        ├── GAP ───┤  The blocks are packed one under the other (in the order chosen, GAP between
//        │  Notes   │  them) and the pack sits in the middle of the room, or at its top or bottom:
//        ├── GAP ───┤  when a block grows, shrinks, comes or goes, the whole pack moves with it.
//        │  Player  │
//        ├── GAP ───┤  Notes are as tall as their content, up to what the other blocks leave
//        │ Downloads│  free (then they scroll); the others take their own height.
//        │          │
//        └──────────┘
//
// A block with nothing to show has height 0 and gets no place (null). When the room is too short
// for everything, the calendar goes first, then the downloads, then the player, wherever they are in
// the order: the notes always keep NOTES_MIN.
// With the notes turned off (notesMin 0, height 0) they get no place either.

export const WIDTH = 380;
export const WIDTHS = {min: 300, max: 560};
export const GAP = 12;
export const NOTES_MIN = 110; // the add line and "All clear"
export const ORDER = ['calendar', 'notes', 'player', 'downloads'];
export const PLAYER_SIZES = ['small', 'medium', 'large'];
export const ROWS = {min: 1, max: 8, usual: 3};

const number = (v, {min, max}, usual) => (typeof v === 'number' && Number.isFinite(v)
    ? Math.round(Math.max(min, Math.min(max, v))) : usual);

// The layout part of the settings, whatever a hand-edited file holds:
//   order       every block once (one the file does not name comes after those it does)
//   width       px; align: 'top' | 'center' | 'bottom'
//   notesHeight the most of the room the notes may take, in percent (100: all their content)
//   playerSize  'small' (title, buttons), 'medium' (and the seek line), 'large' (and output, app)
//   downloadRows how many downloads show at once
export function arrangement(v) {
    const named = Array.isArray(v?.order) ? v.order.filter(k => ORDER.includes(k)) : [];
    return {
        order: [...new Set([...named, ...ORDER])],
        width: number(v?.width, WIDTHS, WIDTH),
        align: ['top', 'center', 'bottom'].includes(v?.align) ? v.align : 'center',
        notesHeight: number(v?.notesHeight, {min: 20, max: 100}, 100),
        playerSize: PLAYER_SIZES.includes(v?.playerSize) ? v.playerSize : 'large',
        downloadRows: number(v?.downloadRows, ROWS, ROWS.usual),
    };
}

// room: {x, y, width, height}; sizes: {calendar, notes, player, downloads}, natural heights (0 = hidden).
// Returns {calendar, notes, player, downloads}: {x, y, width, height} each, or null for one not shown.
export function stack(room, sizes, {edge = 'right', width = WIDTH, gap = GAP, notesMin = NOTES_MIN,
    order = ORDER, align = 'center', notesHeight = 100} = {}) {
    const w = Math.min(width, room.width);
    const x = edge === 'left' ? room.x : room.x + room.width - w;
    const min = Math.min(notesMin, room.height);
    let calendar = Math.max(0, sizes.calendar ?? 0);
    let player = Math.max(0, sizes.player ?? 0);
    let downloads = Math.max(0, sizes.downloads ?? 0);
    const used = () => (calendar ? calendar + gap : 0) + (player ? player + gap : 0) + (downloads ? downloads + gap : 0);
    // (the last block needs no gap after it; with no notes there is one gap fewer than counted)
    const free = () => room.height - used() + (min ? 0 : gap);
    if (calendar && free() < min)
        calendar = 0;
    if (downloads && free() < min)
        downloads = 0;
    if (player && free() < min)
        player = 0;
    const notesMax = Math.max(min, Math.min(room.height - used(), Math.round(room.height * notesHeight / 100)));
    const notes = Math.max(min, Math.min(Math.max(0, sizes.notes ?? 0), notesMax));
    // (a gap between blocks only: none above the first when the notes are off)
    const total = notes ? notes + used() : Math.max(0, used() - gap);
    const spare = Math.max(0, room.height - total);
    let y = room.y + {top: 0, center: Math.floor(spare / 2), bottom: spare}[align];
    const next = height => {
        const r = {x, y, width: w, height};
        y += height + gap;
        return r;
    };
    const heights = {calendar, notes, player, downloads};
    const placed = {};
    for (const key of order)
        placed[key] = heights[key] ? next(heights[key]) : null;
    return {calendar: placed.calendar, notes: placed.notes, player: placed.player, downloads: placed.downloads};
}

// The smallest rectangle holding every rect given (nulls skipped), or null.
export function union(rects) {
    const shown = rects.filter(Boolean);
    if (!shown.length)
        return null;
    const x1 = Math.min(...shown.map(r => r.x)), y1 = Math.min(...shown.map(r => r.y));
    const x2 = Math.max(...shown.map(r => r.x + r.width)), y2 = Math.max(...shown.map(r => r.y + r.height));
    return {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
}

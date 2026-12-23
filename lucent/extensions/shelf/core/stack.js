// SPDX-License-Identifier: GPL-3.0-or-later
// Where each block of the sidebar goes. Pure arithmetic, so the rules are tested (tests/).
//
//   room ┌──────────┐
//        │ Calendar │
//        ├── GAP ───┤  The blocks are packed one under the other (Calendar, Notes, Player, Downloads,
//        │  Notes   │  GAP between them) and the pack is centred in the room: when a block
//        ├── GAP ───┤  grows, shrinks, comes or goes, the whole pack re-centres.
//        │  Player  │
//        ├── GAP ───┤  Notes are as tall as their content, up to what the other blocks leave
//        │ Downloads│  free (then they scroll); the others take their own height.
//        │          │
//        └──────────┘
//
// A block with nothing to show has height 0 and gets no place (null). When the room is too short
// for everything, the calendar goes first, then the downloads, then the player: the notes always keep NOTES_MIN.
// With the notes turned off (notesMin 0, height 0) they get no place either.

export const WIDTH = 380;
export const GAP = 12;
export const NOTES_MIN = 110; // the add line and "All clear"

// room: {x, y, width, height}; sizes: {calendar, notes, player, downloads}, natural heights (0 = hidden).
// Returns {calendar, notes, player, downloads}: {x, y, width, height} each, or null for one not shown.
export function stack(room, sizes, {edge = 'right', width = WIDTH, gap = GAP, notesMin = NOTES_MIN} = {}) {
    const w = Math.min(width, room.width);
    const x = edge === 'left' ? room.x : room.x + room.width - w;
    const min = Math.min(notesMin, room.height);
    let calendar = Math.max(0, sizes.calendar ?? 0);
    let player = Math.max(0, sizes.player ?? 0);
    let downloads = Math.max(0, sizes.downloads ?? 0);
    const used = () => (calendar ? calendar + gap : 0) + (player ? player + gap : 0) + (downloads ? downloads + gap : 0);
    // (the last block needs no gap after it; with no notes there is one gap fewer than counted)
    const spare = () => room.height - used() + (min ? 0 : gap);
    if (calendar && spare() < min)
        calendar = 0;
    if (downloads && spare() < min)
        downloads = 0;
    if (player && spare() < min)
        player = 0;
    const notesMax = room.height - used();
    const notes = Math.max(min, Math.min(Math.max(0, sizes.notes ?? 0), notesMax));
    // (a gap between blocks only: none above the first when the notes are off)
    const total = notes ? notes + used() : Math.max(0, used() - gap);
    let y = room.y + Math.max(0, Math.floor((room.height - total) / 2));
    const next = height => {
        const r = {x, y, width: w, height};
        y += height + gap;
        return r;
    };
    return {
        calendar: calendar ? next(calendar) : null,
        notes: notes ? next(notes) : null,
        player: player ? next(player) : null,
        downloads: downloads ? next(downloads) : null,
    };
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

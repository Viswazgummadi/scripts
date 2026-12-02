// SPDX-License-Identifier: GPL-3.0-or-later
// Where each block of the sidebar goes. Pure arithmetic, so the rules are tested (tests/).
//
//   room ┌──────────┐  Notes at the top, as tall as their content, up to what the other
//        │  Notes   │  blocks leave free (then they scroll).
//        ├── GAP ───┤
//        │  Player  │  right under the notes, following them as they grow; its own height.
//        │          │
//        │          │
//        │ Downloads│  pinned to the bottom of the room.
//        └──────────┘
//
// A block with nothing to show has height 0 and gets no place (null). When the room is too short
// for everything, the downloads go first, then the player: the notes always keep NOTES_MIN.

export const WIDTH = 380;
export const GAP = 12;
export const NOTES_MIN = 110; // the add line and "All clear"

// room: {x, y, width, height}; sizes: {notes, player, downloads}, natural heights (0 = hidden).
// Returns {notes, player, downloads}: {x, y, width, height} each, or null for one not shown.
export function stack(room, sizes, {edge = 'right', width = WIDTH, gap = GAP, notesMin = NOTES_MIN} = {}) {
    const w = Math.min(width, room.width);
    const x = edge === 'left' ? room.x : room.x + room.width - w;
    const min = Math.min(notesMin, room.height);
    let player = Math.max(0, sizes.player ?? 0);
    let downloads = Math.max(0, sizes.downloads ?? 0);
    const used = () => (player ? player + gap : 0) + (downloads ? downloads + gap : 0);
    if (downloads && room.height - used() < min)
        downloads = 0;
    if (player && room.height - used() < min)
        player = 0;
    const notesMax = room.height - used();
    const notes = Math.max(min, Math.min(Math.max(0, sizes.notes ?? 0), notesMax));
    const rect = (y, height) => ({x, y, width: w, height});
    return {
        notes: rect(room.y, notes),
        player: player ? rect(room.y + notes + gap, player) : null,
        downloads: downloads ? rect(room.y + room.height - downloads, downloads) : null,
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

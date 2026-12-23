// SPDX-License-Identifier: GPL-3.0-or-later
// The sidebar's layout: where Notes, Player and Downloads go for a given room and content.
import {equal} from '../../../tools/assert.js';
import {GAP, NOTES_MIN, WIDTH, arrangement, stack, union} from '../core/stack.js';

// a 1080p work area below a 40 px top bar, 12 px margin
const room = {x: 12, y: 52, width: 1896, height: 1016};
const right = room.x + room.width - WIDTH;
const box = (x, y, height) => ({x, y, width: WIDTH, height});

// centred: the pack's top for a pack this tall
const top = total => 52 + Math.floor((1016 - total) / 2);

export const tests = {
    'few tasks: notes as tall as their content, centred in the room'() {
        equal(stack(room, {notes: 300}), {calendar: null, notes: box(right, top(300), 300), player: null, downloads: null});
    },

    'notes turned off: no place for them, the player alone is centred'() {
        equal(stack(room, {notes: 0, player: 170}, {notesMin: 0}),
            {calendar: null, notes: null, player: box(right, top(170), 170), downloads: null});
    },

    'notes turned off and nothing playing: nothing shown'() {
        equal(stack(room, {notes: 0}, {notesMin: 0}), {calendar: null, notes: null, player: null, downloads: null});
    },

    'empty notes keep their minimum'() {
        equal(stack(room, {notes: 40}).notes, box(right, top(NOTES_MIN), NOTES_MIN));
    },

    'many tasks: notes stop at the room and scroll'() {
        equal(stack(room, {notes: 5000}).notes, box(right, 52, 1016));
    },

    'the player follows the notes, a gap below; the pair is centred'() {
        const s = stack(room, {notes: 300, player: 170});
        const t = top(300 + GAP + 170);
        equal([s.notes.y, s.player], [t, box(right, t + 300 + GAP, 170)]);
    },

    'the pack re-centres when the notes grow'() {
        const a = stack(room, {notes: 300, player: 170});
        const b = stack(room, {notes: 400, player: 170});
        equal(b.notes.y, a.notes.y - 50);
        equal(b.player.y + b.player.height, a.player.y + a.player.height + 50);
    },

    'with the player, long notes leave it its room'() {
        const s = stack(room, {notes: 5000, player: 170});
        equal(s.notes, box(right, 52, 1016 - 170 - GAP));
        equal(s.player.y + s.player.height, 52 + 1016);
    },

    'downloads come right under the player, no gap left open'() {
        const s = stack(room, {notes: 300, player: 170, downloads: 90});
        const t = top(300 + 170 + 90 + 2 * GAP);
        equal(s.notes.y, t);
        equal(s.player.y, t + 300 + GAP);
        equal(s.downloads, box(right, s.player.y + 170 + GAP, 90));
    },

    'long notes stop above the player and the downloads'() {
        const s = stack(room, {notes: 5000, player: 170, downloads: 90});
        equal(s.notes.height, 1016 - 170 - 90 - 2 * GAP);
        equal(s.player.y + s.player.height + GAP, s.downloads.y);
        equal(s.downloads.y + 90, 52 + 1016);
    },

    'downloads without a player'() {
        const s = stack(room, {notes: 5000, downloads: 90});
        equal(s.notes.height, 1016 - 90 - GAP);
        equal(s.player, null);
        equal(s.downloads.y, 52 + 1016 - 90);
    },

    'the calendar comes first, above the notes and the player'() {
        const s = stack(room, {calendar: 340, notes: 300, player: 170});
        const t = top(340 + 300 + 170 + 2 * GAP);
        equal([s.calendar, s.notes.y, s.player.y], [box(right, t, 340), t + 340 + GAP, t + 340 + 300 + 2 * GAP]);
    },

    'the calendar alone is centred'() {
        equal(stack(room, {calendar: 340}, {notesMin: 0}),
            {calendar: box(right, top(340), 340), notes: null, player: null, downloads: null});
    },

    'too short for everything: the calendar goes first'() {
        const s = stack({...room, height: 500}, {calendar: 340, notes: 300, player: 170});
        equal([s.calendar, s.player.height], [null, 170]);
        // no notes: it just fits, with one gap between the two
        const fits = {...room, height: 340 + GAP + 170};
        equal(stack(fits, {calendar: 340, player: 170}, {notesMin: 0}).calendar.y, room.y);
        equal(stack({...fits, height: fits.height - 1}, {calendar: 340, player: 170}, {notesMin: 0}).calendar, null);
    },

    'the left edge mirrors the right'() {
        equal(stack(room, {notes: 300}, {edge: 'left'}).notes.x, room.x);
    },

    'a narrow room narrows every block'() {
        const s = stack({x: 0, y: 0, width: 300, height: 800}, {notes: 200, player: 170});
        equal([s.notes.width, s.player.width, s.notes.x], [300, 300, 0]);
    },

    'tiny screen: downloads go first, then the player; the notes keep their minimum'() {
        const tiny = {x: 0, y: 0, width: 400, height: 320};
        let s = stack(tiny, {notes: 500, player: 170, downloads: 90});
        equal([s.notes.height, s.player?.height, s.downloads], [320 - 170 - GAP, 170, null]);
        s = stack({...tiny, height: 200}, {notes: 500, player: 170, downloads: 90});
        equal([s.notes.height, s.player, s.downloads], [200, null, null]);
        s = stack({...tiny, height: 60}, {notes: 500});
        equal(s.notes, {x: 400 - WIDTH, y: 0, width: WIDTH, height: 60});
    },

    'union covers every shown block'() {
        const s = stack(room, {notes: 300, player: 170, downloads: 90});
        const t = top(300 + 170 + 90 + 2 * GAP);
        equal(union([s.notes, s.player, s.downloads]), box(right, t, 300 + 170 + 90 + 2 * GAP));
        equal(union([s.notes, null]), s.notes);
        equal(union([null]), null);
    },

    'any order: the same blocks, one under the other'() {
        const s = stack(room, {notes: 300, player: 170, downloads: 90}, {order: ['downloads', 'notes', 'player']});
        const t = top(300 + 170 + 90 + 2 * GAP);
        equal([s.downloads.y, s.notes.y, s.player.y], [t, t + 90 + GAP, t + 90 + 300 + 2 * GAP]);
    },

    'the calendar can be moved like any other block'() {
        const s = stack(room, {calendar: 340, notes: 300, player: 170}, {order: ['player', 'notes', 'calendar']});
        const t = top(340 + 300 + 170 + 2 * GAP);
        equal([s.player.y, s.notes.y, s.calendar.y], [t, t + 170 + GAP, t + 170 + 300 + 2 * GAP]);
    },

    'at the top or the bottom of the room'() {
        equal(stack(room, {notes: 300, player: 170}, {align: 'top'}).notes.y, 52);
        const s = stack(room, {notes: 300, player: 170}, {align: 'bottom'});
        equal(s.player.y + s.player.height, 52 + 1016);
    },

    'notes held to a part of the room, never under their minimum'() {
        equal(stack(room, {notes: 5000}, {notesHeight: 50}).notes.height, 508);
        equal(stack(room, {notes: 200}, {notesHeight: 50}).notes.height, 200);
        equal(stack({...room, height: 300}, {notes: 5000}, {notesHeight: 20}).notes.height, NOTES_MIN);
        equal(stack(room, {notes: 0, player: 170}, {notesMin: 0, notesHeight: 50}).notes, null);
    },

    'the arrangement: usual without settings, and whatever the file holds'() {
        const usual = {order: ['calendar', 'notes', 'player', 'downloads'], width: 380, align: 'center', notesHeight: 100,
            playerSize: 'large', downloadRows: 3};
        equal(arrangement({}), usual);
        equal(arrangement({order: 'x', width: 'wide', align: 'constructor', notesHeight: null, playerSize: 1, downloadRows: NaN}), usual);
        const a = arrangement({order: ['player', 'x', 'player'], width: 9000, notesHeight: 3, downloadRows: 2.4});
        equal([a.order, a.width, a.notesHeight, a.downloadRows], [['player', 'calendar', 'notes', 'downloads'], 560, 20, 2]);
    },
};

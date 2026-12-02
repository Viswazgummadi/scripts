// SPDX-License-Identifier: GPL-3.0-or-later
// The sidebar's layout: where Notes, Player and Downloads go for a given room and content.
import {equal} from '../../../tools/assert.js';
import {GAP, NOTES_MIN, WIDTH, stack, union} from '../core/stack.js';

// a 1080p work area below a 40 px top bar, 12 px margin
const room = {x: 12, y: 52, width: 1896, height: 1016};
const right = room.x + room.width - WIDTH;
const box = (x, y, height) => ({x, y, width: WIDTH, height});

export const tests = {
    'few tasks: notes as tall as their content, at the top of the room'() {
        equal(stack(room, {notes: 300}), {notes: box(right, 52, 300), player: null, downloads: null});
    },

    'empty notes keep their minimum'() {
        equal(stack(room, {notes: 40}).notes.height, NOTES_MIN);
    },

    'many tasks: notes stop at the room and scroll'() {
        equal(stack(room, {notes: 5000}).notes, box(right, 52, 1016));
    },

    'the player follows the notes, a gap below'() {
        const s = stack(room, {notes: 300, player: 170});
        equal(s.player, box(right, 52 + 300 + GAP, 170));
    },

    'with the player, long notes leave it its room'() {
        const s = stack(room, {notes: 5000, player: 170});
        equal(s.notes.height, 1016 - 170 - GAP);
        equal(s.player.y + s.player.height, 52 + 1016);
    },

    'downloads sit at the bottom of the room'() {
        const s = stack(room, {notes: 300, player: 170, downloads: 90});
        equal(s.downloads, box(right, 52 + 1016 - 90, 90));
        equal(s.player.y, 52 + 300 + GAP);
    },

    'long notes stop above the player and the downloads'() {
        const s = stack(room, {notes: 5000, player: 170, downloads: 90});
        equal(s.notes.height, 1016 - 170 - 90 - 2 * GAP);
        equal(s.player.y + s.player.height + GAP, s.downloads.y);
    },

    'downloads without a player'() {
        const s = stack(room, {notes: 5000, downloads: 90});
        equal(s.notes.height, 1016 - 90 - GAP);
        equal(s.player, null);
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
        equal(s.notes.height, 60);
    },

    'union covers every shown block'() {
        const s = stack(room, {notes: 300, player: 170, downloads: 90});
        equal(union([s.notes, s.player, s.downloads]), box(right, 52, 1016));
        equal(union([s.notes, null]), s.notes);
        equal(union([null]), null);
    },
};

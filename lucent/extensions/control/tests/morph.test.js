// SPDX-License-Identifier: GPL-3.0-or-later
// The glass under the notification list changing between cards and the quiet block.
import {equal} from '../../../tools/assert.js';
import {Morph, easeInOutCubic, intersect, union} from '../core/morph.js';

const CARD = {x: 0, y: 0, width: 300, height: 80, radius: 20};
const ROOM = {x: 0, y: 0, width: 300, height: 400, radius: 28};

export const tests = {
    'the easing starts at 0, ends at 1 and is symmetric about the middle'() {
        equal(easeInOutCubic(0), 0);
        equal(easeInOutCubic(1), 1);
        equal(easeInOutCubic(0.5), 0.5);
        equal(Math.round((easeInOutCubic(0.25) + easeInOutCubic(0.75)) * 1000), 1000);
    },

    'a morph begins at its start and ends exactly on its target'() {
        const m = new Morph(CARD, 300, 1000);
        equal(m.at(1000, ROOM), {...CARD});
        equal(m.at(1300, ROOM), {...ROOM});
        equal(m.at(5000, ROOM), {...ROOM});
        equal(m.done(1299), false);
        equal(m.done(1300), true);
    },

    'half way, the rectangle and the radius are half way'() {
        const m = new Morph(CARD, 300, 0);
        const r = m.at(150, ROOM);
        equal(r.height, 240);
        equal(r.radius, 24);
    },

    'a target that moves is followed: the end is where the target is now'() {
        const m = new Morph(ROOM, 200, 0);
        equal(m.at(200, {...CARD, y: 30}).y, 30);
        equal(m.at(200, {...CARD, y: 40}).y, 40);
    },

    'without a target yet, it waits at its start'() {
        const m = new Morph(ROOM, 200, 0);
        equal(m.at(100, null), {...ROOM});
    },

    'no time to animate (animations off): it is at its end at once'() {
        const m = new Morph(CARD, 0, 0);
        equal(m.done(0), true);
        equal(m.at(0, ROOM), {...ROOM});
    },

    'union covers every card, skipping empty ones'() {
        equal(union([]), null);
        equal(union([{x: 10, y: 10, width: 100, height: 50}, null, {x: 10, y: 70, width: 100, height: 0},
            {x: 10, y: 72, width: 120, height: 60}]), {x: 10, y: 10, width: 120, height: 122});
    },

    'intersect keeps the part inside the clip'() {
        equal(intersect({x: 0, y: -20, width: 100, height: 100}, {x: 0, y: 0, width: 50, height: 50}),
            {x: 0, y: 0, width: 50, height: 50});
        equal(intersect({x: 0, y: 100, width: 10, height: 10}, {x: 0, y: 0, width: 50, height: 50}), null);
    },
};

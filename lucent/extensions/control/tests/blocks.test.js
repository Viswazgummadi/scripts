// SPDX-License-Identifier: GPL-3.0-or-later
// Quick Settings as separate blocks: where each block and item goes.
import {equal} from '../../../tools/assert.js';
import {dropIndex, layout, packRows, readingOrder} from '../core/blocks.js';

const BASE = {width: 370, pad: 10, gap: 10, rowGap: 8, colGap: 8, columns: 2};
const tile = (key, extra = {}) => ({key, span: 1, height: 60, ...extra});
const COL = Math.floor((370 - 20 - 8) / 2); // 171

export const tests = {
    'header, tiles and sliders stack with a gap; tiles in two columns'() {
        const l = layout({...BASE, header: {height: 44}, tiles: [tile('a'), tile('b'), tile('c')],
            sliders: [{key: 'vol', height: 40}, {key: 'mic', height: 40}]});
        equal(l.blocks.header, {x: 0, y: 0, width: 370, height: 64});
        equal(l.blocks.tiles, {x: 0, y: 74, width: 370, height: 10 + 60 + 8 + 60 + 10});
        equal(l.items.a, {x: 10, y: 84, width: COL, height: 60});
        equal(l.items.b, {x: 10 + COL + 8, y: 84, width: COL, height: 60});
        equal(l.items.c, {x: 10, y: 84 + 68, width: COL, height: 60});
        equal(l.blocks.sliders.y, 74 + 148 + 10);
        equal(l.items.mic, {x: 10, y: 232 + 10 + 48, width: 350, height: 40});
        equal(l.height, 232 + 10 + 40 + 8 + 40 + 10);
    },

    'an empty block is left out with its gap'() {
        const l = layout({...BASE, header: null, tiles: [tile('a')], sliders: []});
        equal(Object.keys(l.blocks), ['tiles']);
        equal(l.blocks.tiles.y, 0);
        equal(l.height, 80);
    },

    'a two-column tile takes its own row, and the next that fits fills the gap before it'() {
        const l = layout({...BASE, tiles: [tile('a'), tile('w', {span: 2}), tile('b'), tile('c')]});
        equal(l.items.w, {x: 10, y: 10 + 68, width: 350, height: 60});
        equal([l.items.b.x, l.items.b.y], [10 + COL + 8, 10]);
        equal(l.items.c.y, 10 + 68 + 68);
    },

    'four columns: medium tiles stay where two columns had them, every row ends on one pixel'() {
        const four = {...BASE, columns: 4};
        const l = layout({...four, tiles: [tile('m', {span: 2}), tile('n', {span: 2}), tile('w', {span: 4}),
            ...['p', 'q', 'r', 's'].map(k => tile(k))]});
        equal([l.items.m.x, l.items.m.width, l.items.n.x, l.items.n.width], [10, COL, 10 + COL + 8, COL]);
        equal(l.items.w.width, 350);
        equal(l.items.s.x + l.items.s.width, 360);
        for (const [a, b] of [['p', 'q'], ['q', 'r'], ['r', 's']])
            equal(l.items[b].x - l.items[a].x - l.items[a].width, 8);
    },

    'the reading order packs to the same picture'() {
        const spans = {a: 2, b: 4, c: 1, d: 1, e: 2, f: 1};
        const order = readingOrder(Object.keys(spans), id => spans[id], 4);
        equal(order, ['a', 'c', 'd', 'b', 'e', 'f']);
        equal(readingOrder(order, id => spans[id], 4), order);
        equal(packRows(order.map(id => ({id, span: spans[id]})), 4).map(r => r.length), [3, 1, 2]);
    },

    'the Power list opens inside the header block and pushes the tiles down'() {
        const l = layout({...BASE, header: {height: 44, menu: 180}, tiles: [tile('a')]});
        equal(l.menus, {header: 10 + 44});
        equal(l.blocks.header, {x: 0, y: 0, width: 370, height: 10 + 44 + 180 + 10});
        equal(l.blocks.tiles.y, 244 + 10);
        equal(l.items.a.y, 254 + 10);
    },

    'an open list opens under its row and pushes the rest down'() {
        const l = layout({...BASE, tiles: [tile('a'), tile('b', {menu: 200}), tile('c')]});
        equal(l.menus, {b: 10 + 60});
        equal(l.items.c.y, 10 + 60 + 200 + 8);
        equal(l.blocks.tiles.height, 10 + 60 + 200 + 8 + 60 + 10);
    },

    'edit mode: More tiles under everything, a title row first'() {
        const l = layout({...BASE, tiles: [tile('a')], more: [tile('x'), tile('y')], moreTitle: 20});
        equal(l.items.moreTitle, {x: 10, y: 80 + 10 + 10, width: 350, height: 20});
        equal(l.items.x.y, 100 + 20 + 8);
        equal(l.blocks.more, {x: 0, y: 90, width: 370, height: 10 + 20 + 8 + 60 + 10});
    },

    'dropping: nearest slot, then which half'() {
        const rects = [{x: 0, y: 0, width: 100, height: 60}, {x: 108, y: 0, width: 100, height: 60},
            {x: 0, y: 68, width: 100, height: 60}];
        equal(dropIndex(rects, 20, 30), 0);
        equal(dropIndex(rects, 90, 30), 1);
        equal(dropIndex(rects, 200, 30), 2);
        equal(dropIndex(rects, 90, 100), 3);
        equal(dropIndex([], 5, 5), 0);
    },
};

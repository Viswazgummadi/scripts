// SPDX-License-Identifier: GPL-3.0-or-later
// Lists: "/name" on the line at the top, completing it, where an item goes, and lists in the file.
import {equal, ok} from '../../../tools/assert.js';
import * as B from '../core/blocks.js';
import * as Doc from '../core/doc.js';
import * as L from '../core/lists.js';
import * as T from '../core/tasks.js';

const texts = blocks => blocks.map(b => b.text);

export const tests = {
    // ---- the line ----
    'a "/name" anywhere in the line names the list'() {
        equal(L.listToken('/learn register allocation'), {name: 'learn', rest: 'register allocation'});
        equal(L.listToken('register allocation /learn'), {name: 'learn', rest: 'register allocation'});
        equal(L.listToken('SSA /read-later form'), {name: 'read-later', rest: 'SSA form'});
    },
    'a slash inside a word or a date is not a list'() {
        equal(L.listToken('@9/12 call Sam'), null);
        equal(L.listToken('read /usr/include/stdio.h'), null);
        equal(L.listToken('a / b'), null);
        equal(L.listToken('and/or'), null);
    },
    'an item: its words, and "!" makes it important'() {
        const i = L.itemFromLine('/learn SSA form !');
        equal([i.name, i.title, i.important, i.block.type, i.block.text], ['learn', 'SSA form', true, 'bullet', 'SSA form !']);
        const j = L.itemFromLine('/learn  SSA form');
        equal([j.title, j.important, j.block.text], ['SSA form', false, 'SSA form']);
        equal(L.itemFromLine('/learn').block, null);
        equal(L.itemFromLine('/learn !').title, '');
        equal(L.itemFromLine('plan the demo @fri'), null);
        // from the launcher's "@" mode
        equal(L.itemFromLine('@ /learn SSA form').title, 'SSA form');
        equal(L.itemFromLine('@ /learn').title, '');
    },
    'an important item reads as important to the rows'() {
        ok(T.parseTask(L.itemFromLine('/learn SSA form !').block.text, new Date()).important);
    },
    'list names: the page id and how it is shown'() {
        equal(L.listScope('Learn'), 'list:learn');
        equal(L.listTitle('learn'), 'Learn');
        equal(L.listTitle('CUDA'), 'CUDA');
        equal(L.listTitle('readLater'), 'readLater');
        ok(L.isList('list:learn') && !L.isList('today') && !L.isList(undefined));
    },

    // ---- completing ----
    'the "/name" being typed is found before the caret'() {
        equal(L.typingToken('/', 1), {start: 0, query: ''});
        equal(L.typingToken('SSA /le', 7), {start: 4, query: 'le'});
        equal(L.typingToken('/learn SSA', 10), null);
        equal(L.typingToken('@9/1', 4), null);
    },
    'completing replaces the name and puts the caret after a space'() {
        equal(L.completeToken('/le', 0, 3, 'Learn'), {text: '/learn ', cursor: 7});
        equal(L.completeToken('SSA /le form', 4, 7, 'Learn'), {text: 'SSA /learn form', cursor: 11});
        // typed in front of words already there: they stay
        equal(L.completeToken('/lealiveness', 0, 4, 'Learn'), {text: '/learn liveness', cursor: 7});
    },
    'lists matching what was typed, starts first'() {
        const lists = [{title: 'Read'}, {title: 'Learn'}, {title: 'Ideas'}];
        equal(L.matchLists('', lists).map(l => l.title), ['Read', 'Learn', 'Ideas']);
        equal(L.matchLists('le', lists).map(l => l.title), ['Learn']);
        equal(L.matchLists('ea', lists).map(l => l.title), ['Read', 'Learn', 'Ideas']);
        equal(L.matchLists('id', lists).map(l => l.title), ['Ideas']);
    },

    // ---- where an item goes ----
    'an item goes last, an important one after the important ones at the top'() {
        let blocks = B.parse('- [ ] a !\n- [ ] b\n  - [ ] b1\n- [ ] c\n');
        blocks = L.addToList(blocks, B.block('todo', 'd'), false);
        equal(texts(blocks), ['a !', 'b', 'b1', 'c', 'd']);
        blocks = L.addToList(blocks, B.block('todo', 'e !'), true);
        equal(texts(blocks), ['a !', 'e !', 'b', 'b1', 'c', 'd']);
        equal(texts(L.addToList([], B.block('todo', 'x !'), true)), ['x !']);
        // a ticked important one no longer holds the top
        blocks = L.addToList(B.parse('- [x] done !\n- [ ] b\n'), B.block('todo', 'n !'), true);
        equal(texts(blocks), ['n !', 'done !', 'b']);
    },
    'a dated task moved to a list loses its day'() {
        const now = new Date(2026, 11, 8);
        equal(T.retarget('SSA form @2026-12-11 !', 'list:learn', now), 'SSA form !');
        equal(T.retarget('SSA form', 'list:learn', now), 'SSA form');
    },

    // ---- the file ----
    'lists are parts of the file, after Someday and before Scratch'() {
        const text = Doc.joinDoc({today: {key: '2026-12-08', body: '- [ ] t\n'}, scratch: {body: 'notes\n'},
            someday: {body: '- [ ] s\n'},
            lists: [{title: 'Learn', folded: false, body: '- [ ] SSA form !\n- [x] dominators\n'},
                {title: 'Read', folded: true, body: '- [ ] the RISC-V spec\n'},
                {title: 'Empty', folded: false, body: ''}]});
        equal(text.match(/^# .*$/gm), ['# Today <!--2026-12-08-->', '# Upcoming', '# Someday', '# Learn <!--list-->',
            '# Read <!--list folded-->', '# Scratch']);
        const parts = Doc.splitDoc(text);
        equal(parts.lists.map(l => [l.scope, l.title, l.folded]), [['list:learn', 'Learn', false], ['list:read', 'Read', true]]);
        equal(texts(B.parse(parts.lists[0].body)), ['SSA form !', 'dominators']);
        equal(texts(B.parse(parts.scratch.body)), ['notes']);
        equal(Doc.joinDoc(parts), text);
    },
    'a file without lists reads as before'() {
        const parts = Doc.splitDoc('# Today\n- [ ] a\n# Scratch\nb\n');
        equal(parts.lists, []);
        equal(texts(B.parse(parts.today.body)), ['a']);
    },
    'a list written twice is joined; Done.md leaves lists alone'() {
        const parts = Doc.splitDoc('# Learn <!--list-->\n- [ ] a\n# Today\n- [x] t\n# learn <!--list-->\n- [x] b\n');
        equal(parts.lists.length, 1);
        equal(texts(B.parse(parts.lists[0].body)), ['a', 'b']);
        const {text, count} = Doc.archiveDoneInDoc('# Today\n- [x] t\n# Learn <!--list-->\n- [x] b\n');
        equal(count, 1);
        ok(text.includes('- [x] b') && !text.includes('- [x] t'));
    },
    'list items are bullets; to-dos from older files become bullets'() {
        equal(L.plainItems('- [ ] a\n- [x] b !\n  - [ ] c\n'), '- a\n- b !\n  - c\n');
        equal(L.plainItems('a\n- b\n'), 'a\n- b\n');
        equal(L.asItems([B.block('todo', 'x', {done: true})]).map(x => [x.type, x.done]), [['bullet', false]]);
        equal(L.withoutMark('graphs !'), 'graphs');
        equal(texts(L.addToList(B.parse('- top !\n- b\n'), B.block('bullet', 'n !'), true)), ['top !', 'n !', 'b']);
    },
    'a note that looks like a list stays a note'() {
        const parts = Doc.splitDoc(Doc.joinDoc({scratch: {body: '# Fake <!--list-->\n'}}));
        equal(parts.lists, []);
        ok(parts.scratch.body.includes('Fake'));
    },
};

// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Notes' pure logic: Markdown in and out, typing shortcuts, the / menu, the one file,
// dates, and tasks planned in words.
import {equal, ok} from '../../../tools/assert.js';
import * as B from '../core/blocks.js';
import * as D from '../core/dates.js';
import * as Doc from '../core/doc.js';
import * as T from '../core/tasks.js';

const shape = blocks => blocks.map(b => [b.type, b.text, b.done, b.folded]);
const page = `## Vishwa
- [ ] C7: next gap @thu
- [x] Runtime lesson 3
- a point
  that wraps

> quoted

---

Plain words.

## Lucent <!--folded-->
- [ ] Tiles warnings
`;

export const tests = {
    // ---- Markdown ----
    'parses every kind of block'() {
        equal(shape(B.parse(page)), [
            ['heading', 'Vishwa', false, false],
            ['todo', 'C7: next gap @thu', false, false],
            ['todo', 'Runtime lesson 3', true, false],
            ['bullet', 'a point\nthat wraps', false, false],
            ['quote', 'quoted', false, false],
            ['divider', '', false, false],
            ['text', 'Plain words.', false, false],
            ['heading', 'Lucent', false, true],
            ['todo', 'Tiles warnings', false, false],
        ]);
    },
    'serialize gives the same blocks back'() {
        const once = B.parse(page);
        equal(shape(B.parse(B.serialize(once))), shape(once));
        equal(B.serialize(B.parse(B.serialize(once))), B.serialize(once));
    },
    'lists stay tight, other blocks get blank lines'() {
        equal(B.serialize([B.block('heading', 'H'), B.block('todo', 'a'), B.block('bullet', 'b'), B.block('text', 'c')]),
            '## H\n\n- [ ] a\n- b\n\nc\n');
    },
    'other people\'s Markdown is read sensibly'() {
        equal(shape(B.parse('# Title\n* [X] done\n+ item\n[ ] bare\n***\n')), [
            ['heading', 'Title', false, false], ['todo', 'done', true, false], ['bullet', 'item', false, false],
            ['todo', 'bare', false, false], ['divider', '', false, false],
        ]);
    },
    'empty paragraphs are not written'() {
        equal(B.serialize([B.block('text', ''), B.block('todo', 'x'), B.block('todo', ' '), B.block('heading', '')]), '- [ ] x\n');
        equal(B.serialize([]), '');
    },

    // ---- shortcuts ----
    'typing shortcuts turn a block into another kind'() {
        equal(B.shortcut('[] buy milk')?.type, 'todo');
        equal(B.shortcut('[] buy milk')?.text, 'buy milk');
        equal(B.shortcut('[x] done')?.done, true);
        equal(B.shortcut('- [ ] x')?.type, 'todo');
        equal(B.shortcut('# Title')?.type, 'heading');
        equal(B.shortcut('- point')?.type, 'bullet');
        equal(B.shortcut('> q')?.type, 'quote');
        equal(B.shortcut('---')?.type, 'divider');
        equal(B.shortcut('plain'), null);
        equal(B.shortcut('#nospace'), null);
    },

    // ---- / menu ----
    'the / menu ranks title prefixes first'() {
        equal(B.filterCommands('to')[0].id, 'todo');
        equal(B.filterCommands('head')[0].id, 'heading');
        equal(B.filterCommands('task')[0].id, 'todo');
        equal(B.filterCommands('del')[0].id, 'delete');
        ok(B.filterCommands('zzzz').length === 0, 'nothing matches zzzz');
        equal(B.filterCommands('').length, B.COMMANDS.length);
    },
    'the / menu can hide a page\'s own move'() {
        ok(!B.filterCommands('move', ['move-today']).some(c => c.id === 'move-today'), 'own page hidden');
    },

    // ---- sections ----
    'folded headings hide their section'() {
        const blocks = B.parse(page);
        const hidden = B.hiddenSet(blocks);
        equal(blocks.filter(b => hidden.has(b.id)).map(b => b.text), ['Tiles warnings']);
    },
    'progress counts to-dos with words only'() {
        equal(B.progress([B.block('todo', 'a', {done: true}), B.block('todo', 'b'), B.block('todo', '  ')]), {done: 1, total: 2, open: 1});
    },
    'open tasks per section'() {
        const blocks = B.parse(page);
        equal([...B.openPerSection(blocks).values()], [1, 1]);
    },

    // ---- the one file ----
    'the file splits into its parts and joins back'() {
        const text = Doc.joinDoc({today: {key: '2026-12-01', body: '- [ ] a\n'}, upcoming: {key: null, body: '- [ ] u @2026-12-09\n'},
            scratch: {key: null, body: page}});
        const parts = Doc.splitDoc(text);
        equal([parts.today.key, parts.today.body], ['2026-12-01', '- [ ] a\n']);
        equal(parts.upcoming.body, '- [ ] u @2026-12-09\n');
        equal(shape(B.parse(parts.scratch.body)), shape(B.parse(page)));
        equal(Doc.joinDoc(parts), text);
    },
    'empty Overdue and Someday are not written'() {
        const text = Doc.joinDoc({today: {key: '2026-12-01', body: ''}, overdue: {body: ''}, someday: {body: ''}});
        equal(text.match(/^# \w+/gm), ['# Today', '# Upcoming', '# Scratch']);
        ok(Doc.joinDoc({overdue: {body: '- [ ] late @2026-11-30\n'}}).startsWith('# Overdue'));
    },
    'the old weekly part is read as Upcoming'() {
        const parts = Doc.splitDoc('# Today <!--2026-12-01-->\n- [ ] a\n# This week <!--2026-W49-->\n- [ ] w\n# Scratch\n');
        equal(B.parse(parts.upcoming.body).map(b => b.text), ['w']);
        equal(parts.today.key, '2026-12-01');
        equal(parts.upcoming.key, null);
    },
    'nothing written by hand is dropped'() {
        const parts = Doc.splitDoc('loose\n# Today\n- [ ] a\n# Scratch\nb\n# Today\n- [ ] c\n');
        equal(B.parse(parts.today.body).map(b => b.text), ['a', 'c']);
        equal(B.parse(parts.scratch.body).map(b => b.text), ['loose', 'b']);
    },
    'a note that looks like a part name stays a note'() {
        const parts = Doc.splitDoc(Doc.joinDoc({scratch: {body: '# Today\n# Upcoming\n'}}));
        equal(parts.today.body, '');
        equal(parts.upcoming.body, '');
        ok(parts.scratch.body.includes('# Today') && parts.scratch.body.includes('# Upcoming'));
    },
    'completed tasks leave every task page for Done.md'() {
        const {text, done, count} = Doc.archiveDoneInDoc('# Today\n- [x] a\n- [ ] b\n# Upcoming\n- [x] u\n# Scratch\n- [x] s\n');
        equal(count, 2);
        ok(text.includes('- [ ] b') && text.includes('- [x] s') && !text.includes('- [x] a'));
        equal(done, '- [x] a\n- [x] u\n');
    },
    'the done log keeps the newest day first'() {
        let log = Doc.addToDoneLog(null, '2026-12-01', '- [x] a\n');
        equal(log, '# Done\n\n## 2026-12-01\n\n- [x] a\n');
        log = Doc.addToDoneLog(log, '2026-12-02', '- [x] b\n');
        equal(log.match(/^## .*/gm), ['## 2026-12-02', '## 2026-12-01']);
        log = Doc.addToDoneLog(log, '2026-12-01', '- [x] c\n');
        ok(/## 2026-12-01\n\n- \[x\] a\n- \[x\] c/.test(log), log);
        equal(Doc.addToDoneLog(log, '2026-12-03', ''), log);
    },

    // ---- folders ----
    'nested items survive the file'() {
        const text = '- [ ] a <!--folded-->\n  - [x] b\n    - c\n      wraps\n      \\- not a child\n- [ ] d\n';
        const blocks = B.parse(text);
        equal(blocks.map(b => b.depth), [0, 1, 2, 0]);
        equal(blocks[2].text, 'c\nwraps\n- not a child');
        equal(B.serialize(blocks), text);
        equal(B.hiddenSet(blocks).size, 2);
    },
    'ticking goes down, and up once all inside is done'() {
        const b = B.parse('- [ ] p\n  - [ ] x\n  - [ ] y\n');
        equal(B.toggleDone(b, 1).map(t => t.done), [false, true, false]);
        equal(B.toggleDone(b, 2).map(t => t.done), [true, true, true]);
        equal(B.toggleDone(b, 0).map(t => t.done), [false, false, false]);
        equal(B.toggleDone(b, 0).map(t => t.done), [true, true, true]);
    },
    'clearing takes whole finished folders only'() {
        const b = B.parse('- [x] p\n  - [x] x\n- [ ] q\n  - [x] y\n  - [ ] z\n');
        equal(B.clearDone(b).map(t => t.text), ['q', 'z']);
    },
    'putting inside opens the folders on the way'() {
        const list = B.parse('- [ ] p <!--folded-->\n  - [ ] x\n');
        const out = B.place(list, [B.block('text', 'note')], 2, 1);
        equal(out.map(t => [t.type, t.depth]), [['todo', 0], ['todo', 1], ['bullet', 1]]);
        equal(B.hiddenSet(out).size, 0);
    },
    'indent, outdent and moving among neighbours'() {
        const b = B.parse('- a\n- b\n  - c\n- d\n');
        const inside = B.indent(b, 1);
        equal(inside.map(t => t.depth), [0, 1, 2, 0]);
        equal(B.indent(b, 0), null);
        equal(B.outdent(inside, 1).map(t => [t.text, t.depth]), [['a', 0], ['b', 0], ['c', 1], ['d', 0]]);
        equal(B.moveSibling(b, 1, 1).map(t => t.text), ['a', 'd', 'b', 'c']);
        equal(B.moveSibling(b, 3, -1).map(t => t.text), ['a', 'd', 'b', 'c']);
        equal(B.moveSibling(b, 2, -1), null);
    },

    // ---- dates ----
    'day and ISO week keys'() {
        equal(D.dayKey(new Date(2026, 11, 1)), '2026-12-01');
        equal(D.weekKey(new Date(2026, 11, 1)), '2026-W49');
        equal(D.weekKey(new Date(2027, 0, 1)), '2026-W53');
        equal(D.weekKey(new Date(2026, 0, 1)), '2026-W01');
        equal(D.weekKey(new Date(2024, 11, 30)), '2025-W01');
    },
    'labels'() {
        equal(D.dayLabel(new Date(2026, 11, 1)), 'Tue 1 Dec');
        equal(D.weekLabel(new Date(2026, 11, 1)), '30 Nov – 6 Dec');
        equal(D.weekLabel(new Date(2026, 11, 9)), '7 – 13 Dec');
    },
    'due labels'() {
        const today = new Date(2026, 11, 1);
        equal(D.dueLabel(new Date(2026, 11, 1), today), {text: 'Today', state: 'today'});
        equal(D.dueLabel(new Date(2026, 11, 2), today), {text: 'Tomorrow', state: 'soon'});
        equal(D.dueLabel(new Date(2026, 11, 3), today), {text: 'Thu', state: 'soon'});
        equal(D.dueLabel(new Date(2026, 10, 30), today).state, 'overdue');
        equal(D.dueLabel(new Date(2026, 11, 20), today), {text: '20 Dec', state: 'later'});
    },

    // ---- tasks planned in words (core/tasks.js); 2 Dec 2026 is a Wednesday ----
    'days typed after @'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const day = w => {
            const d = T.parseDay(w, today);
            return d?.someday ? 'someday' : d ? D.dayKey(d.date) : null;
        };
        equal(day('today'), '2026-12-02');
        equal(day('tmr'), '2026-12-03');
        equal(day('fri'), '2026-12-04');
        equal(day('wed'), '2026-12-02');
        equal(day('thursday'), '2026-12-03');
        equal(day('next fri'), '2026-12-11');
        equal(day('next week'), '2026-12-07');
        equal(day('dec 9'), '2026-12-09');
        equal(day('9 dec'), '2026-12-09');
        equal(day('december 9th'), '2026-12-09');
        equal(day('dec9'), '2026-12-09');
        equal(day('9/12'), '2026-12-09');
        equal(day('9/12/27'), '2027-12-09');
        equal(day('dec 9 2027'), '2027-12-09');
        equal(day('2026-12-24'), '2026-12-24');
        equal(day('jan 5'), '2027-01-05');
        equal(day('nov 20'), '2026-11-20');
        equal(day('15th'), '2026-12-15');
        equal(day('1st'), '2027-01-01');
        equal(day('+3'), '2026-12-05');
        equal(day('+2w'), '2026-12-16');
        equal(day('+1m'), '2027-01-02');
        equal(day('eow'), '2026-12-04');
        equal(day('eom'), '2026-12-31');
        equal(day('someday'), 'someday');
        equal(day('feb 30'), null);
        equal(day('bob'), null);
        equal(day('may'), null);
    },
    'the day at the weekend'() {
        const saturday = new Date(2026, 11, 5);
        equal(D.dayKey(T.parseDay('eow', saturday).date), '2026-12-11');
        equal(D.dayKey(T.parseDay('sat', saturday).date), '2026-12-05');
        equal(D.dayKey(T.parseDay('next mon', saturday).date), '2026-12-07');
    },
    'times, heads-ups and repeats'() {
        equal(T.parseTime('10:00'), {h: 10, m: 0});
        equal(T.parseTime('9.30'), {h: 9, m: 30});
        equal(T.parseTime('6pm'), {h: 18, m: 0});
        equal(T.parseTime('12am'), {h: 0, m: 0});
        equal(T.parseTime('6:30PM'), {h: 18, m: 30});
        equal(T.parseTime('18h'), {h: 18, m: 0});
        equal(T.parseTime('noon'), {h: 12, m: 0});
        equal(T.parseTime('25:00'), null);
        equal(T.parseTime('10'), null);
        equal(T.parseLead('^2d'), {n: 2, unit: 'd'});
        equal(T.parseLead('^0d'), null);
        equal(T.parseEvery(['weekday']), 'weekday');
        equal(T.parseEvery(['Monday']), 'mon');
        equal(T.parseEvery(['1', 'week']), 'week');
        equal(T.parseEvery(['2', 'weeks']), '2 weeks');
        equal(T.parseEvery(['22nd']), '22nd');
        equal(T.parseEvery(['3', 'th']), null);
    },
    'a line is written back with its plan in full at the end'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const write = text => T.canonical(text, today);
        equal(write('@dec 9 plan the C7 demo'), 'plan the C7 demo @2026-12-09');
        equal(write('send slides @fri'), 'send slides @2026-12-04');
        equal(write('@tmr 6pm call the bank'), 'call the bank @2026-12-03 18:00');
        equal(write('@tmr at 6pm call'), 'call @2026-12-03 18:00');
        equal(write('@dec 24 buy gifts 6pm'), 'buy gifts @2026-12-24 18:00');
        equal(write('@dec 24 dinner at 8pm ^1d'), 'dinner @2026-12-24 20:00 ^1d');
        equal(write('buy gifts 6pm'), 'buy gifts 6pm');
        equal(write('call @thu at 10am ^1h !'), 'call @2026-12-03 10:00 ^1h !');
        equal(write('standup every weekday'), 'standup @2026-12-02 every weekday');
        equal(write('rent every 1st'), 'rent @2027-01-01 every 1st');
        equal(write('x @next fri\nmore words'), 'x @2026-12-11\nmore words');
        equal(write('learn rust @someday'), 'learn rust @someday');
        // left alone: no plan, or one in the middle, or an address
        equal(write('mail bob@x.com'), 'mail bob@x.com');
        equal(write('@fri in the middle @bob'), 'in the middle @bob @2026-12-04');
        equal(write('meet @fri 2'), 'meet @fri 2');
        equal(write('plain words'), 'plain words');
        // the written form reads the same again
        const full = 'x @2026-12-09 10:00 ^2d every mon !';
        equal(write(full), full);
    },
    'what a plan reads like'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const say = text => T.describe(T.parseTask(text, today), today);
        equal(say('x @dec 9'), 'Wed 9 Dec (in 7 days)');
        equal(say('x @tmr 6pm'), 'Tomorrow · 18:00');
        equal(say('x'), 'Today');
        equal(say('x @someday'), 'Someday');
        equal(say('x @mon every week'), 'Mon 7 Dec (in 5 days) · every week');
        const chip = (text, scope) => T.chipOf(T.parseTask(text, today), today, scope);
        equal(chip('x @2026-12-02', 'today'), null);
        equal(chip('x @2026-12-02 10:00', 'today'), {text: '10:00', state: 'today'});
        equal(chip('x @2026-12-04', 'upcoming'), {text: 'Fri', state: 'soon'});
        equal(chip('x @2026-11-30', 'overdue'), {text: '30 Nov', state: 'overdue'});
        equal(chip('x @2026-12-02 every day', 'today'), {text: '↻', state: 'today'});
    },
    'each task settles on the page its day belongs on'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const parts = {
            today: B.parse('- [ ] stays\n- [ ] later @fri\n  - [ ] its subtask\n- [ ] gone by @2026-11-30\n- [x] done late @2026-11-29\n' +
                '- [ ] park it @someday\n## Heading\n- [ ] under heading\n'),
            upcoming: B.parse('- [ ] first @2026-12-03\n- [ ] last @2026-12-20\n- [ ] today now @2026-12-02\n'),
        };
        const {parts: out, changed} = T.settle(parts, today);
        const texts = scope => out[scope].map(b => `${b.depth ? '  ' : ''}${b.text}`);
        equal(texts('today'), ['stays', 'done late @2026-11-29', 'today now @2026-12-02', '## Heading'.slice(3), 'under heading']
            .map(t => t));
        equal(texts('upcoming'), ['first @2026-12-03', 'later @2026-12-04', '  its subtask', 'last @2026-12-20']);
        equal(texts('overdue'), ['gone by @2026-11-30']);
        equal(texts('someday'), ['park it']);
        ok(['today', 'upcoming', 'overdue', 'someday'].every(s => changed.has(s)), [...changed].join());
        // settled pages stay as they are
        equal(T.settle(out, today).changed.size, 0);
    },
    'a repeating task ticked off comes back'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const parts = {today: B.parse('- [x] standup @2026-12-02 09:30 every weekday\n  - [x] notes\n')};
        const {parts: out} = T.settle(parts, today);
        equal(out.today.map(b => [b.text, b.done]), [['standup @2026-12-02 09:30', true], ['notes', true]]);
        equal(out.upcoming.map(b => [b.text, b.done, b.depth]), [['standup @2026-12-03 09:30 every weekday', false, 0],
            ['notes', false, 1]]);
        // missed days are skipped
        const late = T.settle({overdue: B.parse('- [x] water plants @2026-11-20 every week\n')}, today).parts;
        equal(late.upcoming.map(b => b.text), ['water plants @2026-12-04 every week']);
    },
    'next occurrences'() {
        const today = new Date(2026, 11, 2);
        const next = (every, from) => D.dayKey(T.nextOccurrence(every, from, today));
        equal(next('weekday', new Date(2026, 11, 4)), '2026-12-07');
        equal(next('mon', new Date(2026, 11, 7)), '2026-12-14');
        equal(next('month', new Date(2026, 0, 31)), '2026-12-31');
        equal(next('31st', new Date(2026, 10, 30)), '2026-12-31');
        equal(next('2 weeks', new Date(2026, 11, 2)), '2026-12-16');
        equal(next('year', new Date(2024, 1, 29)), '2027-02-28');
    },
    'moving and putting off by hand'() {
        const today = new Date(2026, 11, 2, 9, 30);
        equal(T.retarget('x @2026-12-09 10:00', 'today', today), 'x @2026-12-02 10:00');
        equal(T.retarget('x', 'today', today), 'x');
        equal(T.retarget('x', 'upcoming', today), 'x @2026-12-03');
        equal(T.retarget('x @2026-12-09', 'upcoming', today), 'x @2026-12-09');
        equal(T.retarget('x @2026-12-09 every mon', 'someday', today), 'x');
        equal(T.reschedule('x @2026-12-02 10:00', 'tomorrow', today), 'x @2026-12-03 10:00');
        equal(T.reschedule('x', 'next-week', today), 'x @2026-12-07');
        equal(T.reschedule('x @2026-12-02', 'hour', today), 'x @2026-12-02 10:30');
        equal(T.reschedule('x @2026-12-02', 'fri', today), 'x @2026-12-04');
        equal(T.reschedule('x @2026-12-02', 'someday', today), 'x @someday');
        equal(T.reschedule('x', 'nonsense', today), null);
    },
    'a typed line becomes a task on its page'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const line = text => {
            const t = T.taskFromLine(text, today);
            return t && [t.scope, t.block.text];
        };
        equal(line('@dec 9 plan the demo'), ['upcoming', 'plan the demo @2026-12-09']);
        equal(line('@ buy milk'), ['today', 'buy milk']);
        equal(line('buy milk'), ['today', 'buy milk']);
        equal(line('@today 5pm gym'), ['today', 'gym @2026-12-02 17:00']);
        equal(line('@someday learn rust'), ['someday', 'learn rust']);
        equal(line('@nov 30 forgot'), ['overdue', 'forgot @2026-11-30']);
        equal(line('@fri'), null);
        equal(line('  '), null);
    },
    'reminders, the summary and the agenda'() {
        const today = new Date(2026, 11, 2, 9, 30);
        const {parts} = T.settle({today: B.parse('- [ ] a @2026-12-02 10:00 ^15m\n- [ ] b\n- [x] c @2026-12-02 11:00\n'),
            upcoming: B.parse('- [ ] d @2026-12-04 ^3d\n- [ ] e @2026-12-20 ^2d\n'),
            overdue: B.parse('- [ ] f @2026-11-30\n')}, today);
        const items = T.agenda(parts, today);
        equal(items.map(i => `${i.scope}:${i.title}`), ['overdue:f', 'today:a', 'today:b', 'upcoming:d', 'upcoming:e']);
        const times = T.reminderTimes(items);
        equal(times.map(r => [r.kind, r.item.title, `${r.at.getHours()}:${r.at.getMinutes()}`]),
            [['heads-up', 'a', '9:45'], ['due', 'a', '10:0']]);
        const d = T.digestOf(items, today);
        equal([d.overdue.length, d.today.length, d.soon.map(s => [s.item.title, s.days])], [1, 2, [['d', 2]]]);
    },
    'done tasks leave with what is inside them'() {
        const {left, done} = T.takeDone(B.parse('- [x] p\n  - [x] q\n- [ ] r\n  - [x] s\n'));
        equal(left.map(b => b.text), ['r']);
        equal(done.map(b => [b.text, b.depth]), [['p', 0], ['q', 1], ['s', 0]]);
    },
};

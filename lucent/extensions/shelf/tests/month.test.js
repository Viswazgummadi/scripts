// SPDX-License-Identifier: GPL-3.0-or-later
// The Calendar block: the days on a month's page and how events read.
import {equal} from '../../../tools/assert.js';
import {dayKey} from '../core/dates.js';
import * as M from '../core/month.js';

const ends = grid => [dayKey(grid[0]), dayKey(grid.at(-1)), grid.length];

export const tests = {
    'a page is six whole weeks from the one holding the 1st'() {
        equal(ends(M.monthGrid(new Date(2026, 11, 23), 1)), ['2026-11-30', '2027-01-10', 42]);
        equal(ends(M.monthGrid(new Date(2026, 11, 23), 0)), ['2026-11-29', '2027-01-09', 42]);
        // the 1st on the first day of the week: no days before it
        equal(ends(M.monthGrid(new Date(2027, 1, 1), 1)), ['2027-02-01', '2027-03-14', 42]);
    },
    'months turn over the year, whatever the day'() {
        equal(dayKey(M.shiftMonth(new Date(2026, 11, 31), 1)), '2027-01-01');
        equal(dayKey(M.shiftMonth(new Date(2027, 0, 31), 1)), '2027-02-01');
        equal(dayKey(M.shiftMonth(new Date(2027, 0, 31), -1)), '2026-12-01');
    },
    'the letters follow the first day of the week'() {
        equal(M.weekLetters(1).join(''), 'MTWTFSS');
        equal(M.weekLetters(0).join(''), 'SMTWTFS');
        equal(M.weekLetters(6).join(''), 'SSMTWTF');
    },
    'a day by its name'() {
        const today = new Date(2026, 11, 23, 15);
        equal(M.dayTitle(new Date(2026, 11, 23), today), 'Today');
        equal(M.dayTitle(new Date(2026, 11, 24), today), 'Tomorrow');
        equal(M.dayTitle(new Date(2026, 11, 25), today), 'Friday 25 December');
        equal(M.dayTitle(new Date(2027, 0, 1), today), 'Friday 1 January 2027');
        equal(M.monthTitle(today), 'December 2026');
    },
    'an event by its time on the day'() {
        const day = new Date(2026, 11, 23);
        const at = (d, h, m = 0) => new Date(2026, 11, d, h, m);
        equal(M.eventTime({date: at(23, 9, 5), end: at(23, 10)}, day), '09:05');
        equal(M.eventTime({date: at(23, 0), end: at(24, 0)}, day), 'All day');
        equal(M.eventTime({date: at(22, 0), end: at(26, 0)}, day), 'All day');
        equal(M.eventTime({date: at(22, 20), end: at(23, 14)}, day), 'Until 14:00');
        equal(M.eventTime({date: at(23, 22), end: at(24, 2)}, day), '22:00');
        equal([0, 12, 18].map(h => M.clock(at(23, h, 30), true)), ['12:30 AM', '12:30 PM', '6:30 PM']);
    },
};

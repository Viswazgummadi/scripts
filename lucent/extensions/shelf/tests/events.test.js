// SPDX-License-Identifier: GPL-3.0-or-later
// The Calendar block: an event typed in one line.
import {equal} from '../../../tools/assert.js';
import {eventText, parseEvent, spanText} from '../core/events.js';

const day = new Date(2026, 11, 25);
const read = line => {
    const e = parseEvent(line, day);
    return e && `${e.title} | ${spanText(e)}`;
};

export const tests = {
    'a time in front or at the end'() {
        equal(read('10:30 stand-up'), 'stand-up | 10:30 – 11:30');
        equal(read('call Sam at 6pm'), 'call Sam | 18:00 – 19:00');
        equal(read('noon lunch'), 'lunch | 12:00 – 13:00');
    },
    'from one time to another'() {
        equal(read('review 3-4:30pm'), 'review | 15:00 – 16:30');
        equal(read('3pm to 4pm review'), 'review | 15:00 – 16:00');
        equal(read('10:00 - 11:15 review'), 'review | 10:00 – 11:15');
        equal(read('lunch 11-1pm'), 'lunch | 11:00 – 13:00');
        equal(read('party from 10pm-1am'), 'party | 22:00 – 01:00');
        equal(parseEvent('party 10pm-1am', day).end.getDate(), 26);
    },
    'for a length'() {
        equal(read('call Sam 6pm for 20m'), 'call Sam | 18:00 – 18:20');
        equal(read('9:00 exam for 1h30'), 'exam | 09:00 – 10:30');
        equal(read('run for 20m'), 'run for 20m | All day');
    },
    'no time: all day'() {
        equal(read('Trip home'), 'Trip home | All day');
        equal(read('chapters 1-2'), 'chapters 1-2 | All day');
        equal(read('buy 3 lamps'), 'buy 3 lamps | All day');
        equal([read(''), read('  '), read('10:30')], [null, null, null]);
    },
    'as iCalendar'() {
        equal(eventText(parseEvent('Trip; home, late', day)).split('\r\n').slice(1, 4),
            ['SUMMARY:Trip\\; home\\, late', 'DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261226']);
        const e = parseEvent('10:30 x', day);
        equal(eventText(e).split('\r\n')[2], `DTSTART:${e.start.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`);
    },
};

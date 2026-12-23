// SPDX-License-Identifier: GPL-3.0-or-later
// An event written in one line, for the day picked in the Calendar block. Pure functions, no GNOME
// imports, so the tests run them as they are.
//
//   10:30 stand-up            an hour from 10:30
//   review 3-4:30pm           from 15:00 to 16:30 ("3pm to 4:30pm" too)
//   call Sam at 6pm for 20m   (also 2h, 1h30)
//   Trip home                 all day
import {addDays, dayKey, startOfDay} from './dates.js';
import {clock} from './month.js';
import {parseTime} from './tasks.js';

const HOUR = 3600e3;

// "10:30-11", "3-4:30pm", "10am–noon": {from, to}, or null
function parseSpan(text) {
    const m = /^([^\s–-]+)\s*[–-]\s*([^\s–-]+)$/.exec(text) ?? /^(\S+)\s+to\s+(\S+)$/i.exec(text);
    if (!m)
        return null;
    const half = /(am|pm|a|p)$/i.exec(m[2])?.[1];
    const plain = w => /^([01]?\d|2[0-3])$/.test(w) ? {h: Number(w), m: 0} : parseTime(w);
    // two bare numbers ("1-2") are not a time
    if (!half && !parseTime(m[1]) && !parseTime(m[2]))
        return null;
    let from = half && !/[a-z]/i.test(m[1]) ? parseTime(m[1] + half) ?? plain(m[1]) : plain(m[1]);
    const to = plain(m[2]);
    if (!from || !to)
        return null;
    // "11-1pm" starts in the morning
    if (half && !/[a-z]/i.test(m[1]) && from.h >= 12 && from.h * 60 + from.m >= to.h * 60 + to.m)
        from = {h: from.h - 12, m: from.m};
    return {from, to};
}

// "20m", "2h", "1h30": milliseconds, or null
function parseLength(word) {
    const m = /^(?:(\d{1,2})h(?:([0-5]?\d)m?)?|(\d{1,3})m(?:in)?)$/i.exec(word);
    const ms = m ? (Number(m[1] ?? 0) * 60 + Number(m[2] ?? m[3] ?? 0)) * 60e3 : 0;
    return ms || null;
}

/**
 * @param {string} line - the words typed
 * @param {Date} day - the day picked
 * @returns {object|null} {title, start, end, allDay}; `end` of an all-day event is the day after.
 *     Null when there are no words for the title.
 */
export function parseEvent(line, day) {
    let words = (line ?? '').trim().split(/\s+/).filter(Boolean);
    let length = null;
    if (words.length > 2 && words.at(-2).toLowerCase() === 'for' && (length = parseLength(words.at(-1))))
        words = words.slice(0, -2);
    let when = null;
    // the time stands in front or at the end, one to three words of it
    for (const front of [true, false]) {
        for (let k = Math.min(3, words.length); k >= 1 && !when; k--) {
            const text = (front ? words.slice(0, k) : words.slice(-k)).join(' ');
            const time = k === 1 ? parseTime(text) : null;
            const span = parseSpan(text) ?? (time && {from: time, to: null});
            if (!span)
                continue;
            when = span;
            words = front ? words.slice(k) : words.slice(0, -k);
            if (!front && /^(at|from)$/i.test(words.at(-1) ?? ''))
                words = words.slice(0, -1);
        }
    }
    if (!when && length)
        words = line.trim().split(/\s+/); // a length with no start is part of the title
    const title = words.join(' ');
    if (!title)
        return null;
    if (!when)
        return {title, start: startOfDay(day), end: addDays(day, 1), allDay: true};
    const at = (t, n = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + n, t.h, t.m);
    const start = at(when.from);
    let end = when.to ? at(when.to) : new Date(start.getTime() + (length ?? HOUR));
    if (end <= start) // over midnight
        end = at(when.to, 1);
    return {title, start, end, allDay: false};
}

// "10:30 – 11:30" or "All day"
export function spanText({start, end, allDay}, h12 = false) {
    return allDay ? 'All day' : `${clock(start, h12)} – ${clock(end, h12)}`;
}

const escape = s => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

// The event as iCalendar. Timed events are in UTC, so no time zone has to travel with them.
export function eventText({title, start, end, allDay}) {
    const stamp = d => allDay ? `;VALUE=DATE:${dayKey(d).replaceAll('-', '')}`
        : `:${d.toISOString().replace(/[-:]|\.\d+/g, '')}`;
    return ['BEGIN:VEVENT', `SUMMARY:${escape(title)}`, `DTSTART${stamp(start)}`, `DTEND${stamp(end)}`, 'END:VEVENT', '']
        .join('\r\n');
}

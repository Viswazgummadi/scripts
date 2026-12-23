// SPDX-License-Identifier: GPL-3.0-or-later
// The Calendar block's arithmetic: which days a month's page shows, and how an event reads on a
// day. Pure functions, no GNOME imports, so the tests run them as they are.
import {addDays, startOfDay} from './dates.js';

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKS = 6; // always, so the block keeps its height from month to month

// The days on the page of the month `first` is in: whole weeks, the first one holding the 1st.
// weekStart: 0 Sunday .. 6 Saturday.
export function monthGrid(first, weekStart = 1) {
    const one = new Date(first.getFullYear(), first.getMonth(), 1);
    const lead = (one.getDay() - weekStart + 7) % 7;
    return Array.from({length: WEEKS * 7}, (_, i) => addDays(one, i - lead));
}

// The 1st of the month `n` months from the one d is in.
export function shiftMonth(d, n) {
    return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

// ['M', 'T', ...] from the first day of the week
export function weekLetters(weekStart = 1) {
    return Array.from({length: 7}, (_, i) => WEEKDAYS[(weekStart + i) % 7][0]);
}

export function monthTitle(d) {
    return `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

// 'Today', 'Tomorrow', or 'Friday 25 December' (with the year when it is another one)
export function dayTitle(d, today) {
    const n = Math.round((startOfDay(d) - startOfDay(today)) / 864e5);
    if (n === 0 || n === 1)
        return n ? 'Tomorrow' : 'Today';
    const year = d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`;
    return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}${year}`;
}

export function clock(d, h12 = false) {
    const h = d.getHours(), m = String(d.getMinutes()).padStart(2, '0');
    return h12 ? `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}` : `${String(h).padStart(2, '0')}:${m}`;
}

// What an event {date, end} says about its time on `day`: when it starts; when it ends, if it
// began on an earlier day; nothing to say for one that fills the day.
export function eventTime({date, end}, day, h12 = false) {
    const from = startOfDay(day), to = addDays(from, 1);
    if (date <= from && end >= to)
        return 'All day';
    if (date < from)
        return `Until ${clock(end, h12)}`;
    return clock(date, h12);
}

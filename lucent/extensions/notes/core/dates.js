// SPDX-License-Identifier: GPL-3.0-or-later
// Days and weeks: the key Today is filed under, the labels the panel shows, and how a due date
// reads next to today. Pure functions over Date; no GNOME imports, so the tests run them as they are.

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 24 * 60 * 60 * 1000;

const pad = n => String(n).padStart(2, '0');

// Midnight at the start of d's day, local time.
export function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d, n) {
    // through the calendar, not milliseconds: a day with a clock change is not 24 hours long
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

// Whole days from a to b (both taken at midnight).
export function daysBetween(a, b) {
    return Math.round((startOfDay(b) - startOfDay(a)) / DAY_MS);
}

// '2026-12-01'
export function dayKey(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// '2026-12-01' -> a Date at local midnight, or null
export function parseDayKey(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? '');
    if (!m)
        return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.getMonth() === Number(m[2]) - 1 ? d : null;
}

// Monday of d's ISO week.
export function weekStart(d) {
    const day = (d.getDay() + 6) % 7; // Monday 0 .. Sunday 6
    return addDays(startOfDay(d), -day);
}

// ISO 8601 week: the week belongs to the year its Thursday is in. '2026-W49'
export function weekKey(d) {
    const thursday = addDays(weekStart(d), 3);
    const year = thursday.getFullYear();
    const firstThursday = addDays(weekStart(new Date(year, 0, 4)), 3);
    const week = 1 + Math.round(daysBetween(firstThursday, thursday) / 7);
    return `${year}-W${pad(week)}`;
}

// Milliseconds from now until the next local midnight (at least one second).
export function msToNextDay(now) {
    return Math.max(1000, addDays(startOfDay(now), 1) - now);
}

// 'Tue 1 Dec'
export function dayLabel(d) {
    return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// '1 – 7 Dec', or '29 Dec – 4 Jan' across months
export function weekLabel(d) {
    const a = weekStart(d), b = addDays(a, 6);
    return a.getMonth() === b.getMonth()
        ? `${a.getDate()} – ${b.getDate()} ${MONTHS[b.getMonth()]}`
        : `${a.getDate()} ${MONTHS[a.getMonth()]} – ${b.getDate()} ${MONTHS[b.getMonth()]}`;
}

// ---- due dates ---------------------------------------------------------------------------------
// The grammar of "@when" lives in tasks.js; this is how a due date reads.

// How a due date reads next to today: {text, state} with state overdue | today | soon | later.
export function dueLabel(date, today) {
    const n = daysBetween(today, date);
    if (n < 0)
        return {text: n === -1 ? 'Yesterday' : `${date.getDate()} ${MONTHS[date.getMonth()]}`, state: 'overdue'};
    if (n === 0)
        return {text: 'Today', state: 'today'};
    if (n === 1)
        return {text: 'Tomorrow', state: 'soon'};
    if (n < 7)
        return {text: DAY_NAMES[date.getDay()], state: 'soon'};
    return {text: `${date.getDate()} ${MONTHS[date.getMonth()]}`, state: 'later'};
}

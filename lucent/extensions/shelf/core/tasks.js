// SPDX-License-Identifier: GPL-3.0-or-later
// What a task says about when: a plan written in plain words on its first line.
//
//   plan the C7 demo @2026-12-09 10:00 ^2d every mon !
//
//   @day       the day it is due: @today @tmr @fri @next fri @dec 9 @9 dec @9/12 @15th @+3 @+2w
//              @eow (Friday) @eom @2026-12-09, or @someday (no day; it waits in Someday). The file
//              keeps the date itself, so "@fri" written on a Monday does not slide to every next
//              Friday.
//   10:00      a time of day, after the day (also 6pm, 6:30pm, 18h, noon, "at 6pm")
//   ^2d        a heads-up that long before (d, w; h, m for a task with a time)
//   every mon  it repeats: ticking it off plans the next one (day, weekday, week, month, year,
//              a weekday, the 15th, 2 weeks)
//   !          important
//
// A line may carry the plan in front instead ("@dec 9 plan the C7 demo"); it is written back at
// the end. The pages Overdue, Today, Upcoming and Someday follow from the plan: settle() moves
// every task to the page its day belongs on. Pure functions only: the tests run this file as it is.
import {block, isItem, openInside, place, subtreeEnd} from './blocks.js';
import {DAYS, DAY_NAMES, MONTHS, addDays, dayKey, daysBetween, dueLabel, startOfDay, weekStart} from './dates.js';

// The pages whose tasks are filed by day, in the order the panel shows them.
export const TASK_SCOPES = ['overdue', 'today', 'upcoming', 'someday'];

// A day and month without a year more than this far back means next year's.
const PAST_DAYS = 30;

const pad = n => String(n).padStart(2, '0');
const FULL_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october',
    'november', 'december'];
const FULL_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// ---- words ---------------------------------------------------------------------------------------

function monthOf(word) {
    const w = word.toLowerCase();
    const i = w.length >= 3 ? FULL_MONTHS.findIndex(m => m.startsWith(w)) : -1;
    return i;
}

function weekdayOf(word) {
    const w = word.toLowerCase();
    if (w === 'weds')
        return 3;
    return w.length >= 3 ? FULL_DAYS.findIndex(d => d.startsWith(w)) : -1;
}

export function addMonths(d, n) {
    const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
}

function validDate(y, m, d) {
    const x = new Date(y, m, d);
    return x.getFullYear() === y && x.getMonth() === m && x.getDate() === d ? x : null;
}

// Day `n` of a month, or its last day when the month is shorter (the 31st of a 30-day month).
function clampDay(y, m, n) {
    const first = new Date(y, m, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return new Date(first.getFullYear(), first.getMonth(), Math.min(n, last));
}

// A day and month with no year: this year's, unless that is well past.
function guessYear(m, d, base) {
    const y = base.getFullYear();
    const x = validDate(y, m, d);
    if (x && daysBetween(x, base) <= PAST_DAYS)
        return x;
    return validDate(y + 1, m, d) ?? (x ? null : validDate(y + 4 - (y % 4), m, d));
}

function ordinal(n) {
    const tens = n % 100;
    const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
    return `${n}${suffix}`;
}

/**
 * The day a phrase names, as typed after "@" (without it).
 *
 * @param {string} phrase - "fri", "next fri", "dec 9", "9/12", "+3", "2026-12-09", "someday"...
 * @param {Date} today - what "today" is
 * @returns {object|null} {date} or {someday: true}, null when it names no day
 */
export function parseDay(phrase, today) {
    const p = (phrase ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const base = startOfDay(today);
    let m;
    switch (p) {
    case 'today': case 'tod': case 'tdy':
        return {date: base};
    case 'tomorrow': case 'tmr': case 'tmrw': case 'tom':
        return {date: addDays(base, 1)};
    case 'yesterday':
        return {date: addDays(base, -1)};
    case 'someday': case 'sometime': case 'later':
        return {someday: true};
    case 'eow': // the end of the working week; at the weekend, the next one
        return {date: addDays(base, (5 - base.getDay() + 7) % 7)};
    case 'eom':
        return {date: new Date(base.getFullYear(), base.getMonth() + 1, 0)};
    case 'next week':
        return {date: addDays(weekStart(base), 7)};
    case 'next month':
        return {date: new Date(base.getFullYear(), base.getMonth() + 1, 1)};
    }
    if ((m = /^\+(\d{1,3}) ?(d|days?|w|wks?|weeks?|m|mo|mos|months?)?$/.exec(p))) {
        const n = Number(m[1]);
        const unit = (m[2] ?? 'd')[0];
        return {date: unit === 'w' ? addDays(base, 7 * n) : unit === 'm' ? addMonths(base, n) : addDays(base, n)};
    }
    if ((m = /^(?:(this|next) )?([a-z]+)$/.exec(p))) {
        const w = weekdayOf(m[2]);
        if (w >= 0) {
            if (m[1] === 'next') // in next week (weeks start on Monday)
                return {date: addDays(weekStart(base), 7 + (w + 6) % 7)};
            return {date: addDays(base, (w - base.getDay() + 7) % 7)}; // the next one, today included
        }
    }
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(p))) {
        const d = validDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        return d ? {date: d} : null;
    }
    if ((m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}|\d{2}))?$/.exec(p))) { // day/month[/year]
        const day = Number(m[1]), month = Number(m[2]) - 1;
        let d;
        if (m[3]) {
            const y = Number(m[3]);
            d = validDate(y < 100 ? 2000 + y : y, month, day);
        } else {
            d = guessYear(month, day, base);
        }
        return d ? {date: d} : null;
    }
    if ((m = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(p))) { // the next 15th
        const n = Number(m[1]);
        if (n < 1 || n > 31)
            return null;
        let d = clampDay(base.getFullYear(), base.getMonth(), n);
        if (d < base)
            d = clampDay(base.getFullYear(), base.getMonth() + 1, n);
        return {date: d};
    }
    const named = /^([a-z]+)\.? ?(\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(p) ?? // dec 9, dec 9th 2027
        /^(\d{1,2})(?:st|nd|rd|th)? ?([a-z]+)\.?(?:,? (\d{4}))?$/.exec(p); // 9 dec, 9th december
    if (named) {
        const [word, day] = /^\d/.test(named[1]) ? [named[2], named[1]] : [named[1], named[2]];
        const month = monthOf(word);
        if (month < 0)
            return null;
        const d = named[3] ? validDate(Number(named[3]), month, Number(day)) : guessYear(month, Number(day), base);
        return d ? {date: d} : null;
    }
    return null;
}

/**
 * A time of day: "10:00", "9.30", "18h", "18h30", "6pm", "6:30pm", "noon".
 *
 * @param {string} word - one word
 * @returns {object|null} {h, m}
 */
export function parseTime(word) {
    const w = (word ?? '').toLowerCase();
    let m;
    if (w === 'noon')
        return {h: 12, m: 0};
    if ((m = /^([01]?\d|2[0-3])[:.h]([0-5]\d)$/.exec(w)))
        return {h: Number(m[1]), m: Number(m[2])};
    if ((m = /^([01]?\d|2[0-3])h$/.exec(w)))
        return {h: Number(m[1]), m: 0};
    if ((m = /^(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?(am|pm|a|p)$/.exec(w)))
        return {h: Number(m[1]) % 12 + (m[3][0] === 'p' ? 12 : 0), m: Number(m[2] ?? 0)};
    return null;
}

export function timeText(t) {
    return t ? `${pad(t.h)}:${pad(t.m)}` : '';
}

// "^2d" -> {n: 2, unit: 'd'}
export function parseLead(word) {
    const m = /^\^(\d{1,3})([mhdw])$/.exec((word ?? '').toLowerCase());
    return m && Number(m[1]) > 0 ? {n: Number(m[1]), unit: m[2]} : null;
}

// Milliseconds a heads-up comes early.
export function leadMs(lead) {
    return lead.n * {m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3}[lead.unit];
}

/**
 * What follows "every", in its written form.
 *
 * @param {string[]} words - one or two words: ["mon"], ["2", "weeks"], ["15th"]
 * @returns {string|null} 'day' | 'weekday' | 'week' | 'month' | 'year' | 'mon'..'sun' | '15th' |
 *     '2 weeks'
 */
export function parseEvery(words) {
    const p = words.join(' ').toLowerCase();
    const plain = {
        day: 'day', days: 'day', daily: 'day', weekday: 'weekday', weekdays: 'weekday', workday: 'weekday',
        week: 'week', weekly: 'week', month: 'month', monthly: 'month', year: 'year', yearly: 'year',
    };
    if (plain[p])
        return plain[p];
    const w = p.includes(' ') ? -1 : weekdayOf(p);
    if (w >= 0)
        return DAYS[w];
    let m;
    if ((m = /^(\d{1,2})(st|nd|rd|th)$/.exec(p)) && Number(m[1]) >= 1 && Number(m[1]) <= 31)
        return ordinal(Number(m[1]));
    if ((m = /^(\d{1,3}) (days?|weeks?|months?)$/.exec(p)) && Number(m[1]) >= 1) {
        const n = Number(m[1]);
        const unit = m[2].replace(/s$/, '');
        return n === 1 ? unit : `${n} ${unit}s`;
    }
    return null;
}

// ---- a task's line -------------------------------------------------------------------------------

/**
 * Read the plan out of a task's text.
 *
 * @param {string} text - the task's words (its first line carries the plan)
 * @param {Date} today - what "today" is
 * @returns {object} {title, rest, date, time, lead, every, important, someday, bare, planned}: title
 *     is the first line without the plan, rest the lines after it ("\n..." or ''), bare a lone "@" in
 *     front ("@ buy milk": today, no day), planned whether any plan was found
 */
export function parseTask(text, today = new Date()) {
    const src = text ?? '';
    const nl = src.indexOf('\n');
    const line = nl < 0 ? src : src.slice(0, nl);
    const plan = {title: '', rest: nl < 0 ? '' : src.slice(nl), date: null, time: null, lead: null, every: null,
        important: false, someday: false, bare: false, planned: false};
    const t = [...line.matchAll(/\S+/g)].map(m => ({w: m[0], s: m.index, e: m.index + m[0].length}));
    let lo = 0, hi = t.length;
    // the day named by k words from i, the first of them starting with "@"
    const dayOf = (i, k) => {
        if (!t[i].w.startsWith('@') || t[i].w.length < 2)
            return null;
        const words = t.slice(i, i + k).map(x => x.w);
        words[0] = words[0].slice(1);
        return parseDay(words.join(' '), today);
    };
    const setDay = d => {
        if (d.someday)
            plan.someday = true;
        else
            plan.date = d.date;
    };

    // in front: "@", or "@day [at] [time]"
    if (lo < hi && t[lo].w === '@') {
        plan.bare = true;
        lo++;
    } else if (lo < hi) {
        for (let k = Math.min(3, hi - lo); k >= 1; k--) {
            const d = dayOf(lo, k);
            if (!d)
                continue;
            setDay(d);
            lo += k;
            const at = lo + 1 < hi && t[lo].w.toLowerCase() === 'at' && parseTime(t[lo + 1].w);
            if (at) {
                plan.time = at;
                lo += 2;
            } else if (lo < hi && parseTime(t[lo].w)) {
                plan.time = parseTime(t[lo].w);
                lo++;
            }
            break;
        }
    }

    // at the end, in any order: !, ^lead, every ..., @day [at] [time]
    for (let found = true; found && hi > lo;) {
        found = false;
        const last = t[hi - 1].w;
        if (!plan.important && /^!{1,3}$/.test(last)) {
            plan.important = true;
            hi--;
            found = true;
            continue;
        }
        const lead = !plan.lead && parseLead(last);
        if (lead) {
            plan.lead = lead;
            hi--;
            found = true;
            continue;
        }
        if (!plan.every) {
            for (const k of [1, 2]) {
                if (hi - k - 1 < lo || t[hi - k - 1].w.toLowerCase() !== 'every')
                    continue;
                const every = parseEvery(t.slice(hi - k, hi).map(x => x.w));
                if (every) {
                    plan.every = every;
                    hi -= k + 1;
                    found = true;
                    break;
                }
            }
            if (found)
                continue;
        }
        // the day came in front ("@dec 24 buy gifts 6pm"): a time may still end the line
        if (plan.date && !plan.time && parseTime(last)) {
            plan.time = parseTime(last);
            hi--;
            if (hi - 1 > lo && t[hi - 1].w.toLowerCase() === 'at')
                hi--;
            found = true;
            continue;
        }
        if (!plan.date && !plan.someday) {
            let end = hi, time = null;
            if (!plan.time && parseTime(last)) {
                time = parseTime(last);
                end = hi - 1;
                if (end - 1 > lo && t[end - 1].w.toLowerCase() === 'at')
                    end--;
            }
            for (let k = 3; k >= 1; k--) {
                const i = end - k;
                const d = i >= lo ? dayOf(i, k) : null;
                if (!d)
                    continue;
                setDay(d);
                if (time)
                    plan.time = time;
                hi = i;
                found = true;
                break;
            }
        }
    }

    plan.title = lo < hi ? line.slice(t[lo].s, t[hi - 1].e) : '';
    // a task that repeats is always planned for a day: the first one from today
    if (plan.every && !plan.date && !plan.someday)
        plan.date = firstOccurrence(plan.every, today);
    if (!plan.date)
        plan.time = null;
    plan.planned = Boolean(plan.date || plan.someday || plan.lead || plan.every || plan.important);
    return plan;
}

/**
 * A plan back into words, the way the file keeps it: "title @2026-12-09 10:00 ^2d every mon !".
 *
 * @param {object} plan - as parseTask returns it (title and rest are kept as they are)
 * @returns {string} the task's text
 */
export function formatTask(plan) {
    const bits = [plan.title.trim()];
    if (plan.date) {
        bits.push(`@${dayKey(plan.date)}`);
        if (plan.time)
            bits.push(timeText(plan.time));
    } else if (plan.someday) {
        bits.push('@someday');
    }
    if (plan.lead)
        bits.push(`^${plan.lead.n}${plan.lead.unit}`);
    if (plan.every && plan.date)
        bits.push(`every ${plan.every}`);
    if (plan.important)
        bits.push('!');
    return bits.filter(Boolean).join(' ') + (plan.rest ?? '');
}

// The task's text with its plan written out in full (dates, not "@fri"), or as it is.
export function canonical(text, today) {
    const plan = parseTask(text, today);
    return plan.planned ? formatTask(plan) : text;
}

// The page a plan belongs on: overdue | today | upcoming | someday, null when it names no day.
export function bucketOf(plan, today) {
    if (plan.someday)
        return 'someday';
    if (!plan.date)
        return null;
    const n = daysBetween(today, plan.date);
    return n < 0 ? 'overdue' : n === 0 ? 'today' : 'upcoming';
}

// ---- repeating ------------------------------------------------------------------------------------

// The next day after d on which `every` falls (null for something unknown).
function step(every, d) {
    switch (every) {
    case 'day': return addDays(d, 1);
    case 'week': return addDays(d, 7);
    case 'month': return addMonths(d, 1);
    case 'year': return addMonths(d, 12);
    case 'weekday': {
        let x = addDays(d, 1);
        while (x.getDay() === 0 || x.getDay() === 6)
            x = addDays(x, 1);
        return x;
    }
    }
    const w = DAYS.indexOf(every);
    if (w >= 0)
        return addDays(d, (w - d.getDay() + 7) % 7 || 7);
    let m;
    if ((m = /^(\d+)(?:st|nd|rd|th)$/.exec(every))) {
        const n = Number(m[1]);
        const x = clampDay(d.getFullYear(), d.getMonth(), n);
        return x > d ? x : clampDay(d.getFullYear(), d.getMonth() + 1, n);
    }
    if ((m = /^(\d+) (day|week|month)s$/.exec(every))) {
        const n = Number(m[1]);
        return m[2] === 'day' ? addDays(d, n) : m[2] === 'week' ? addDays(d, 7 * n) : addMonths(d, n);
    }
    return null;
}

// The day after `from` the task comes back, never before today (missed ones are skipped).
export function nextOccurrence(every, from, today) {
    const floor = startOfDay(today);
    // by months: counted from `from` each time, so the 31st does not shrink to the 28th on the way
    const months = every === 'month' ? 1 : every === 'year' ? 12 : Number(/^(\d+) months$/.exec(every)?.[1] ?? 0);
    if (months) {
        for (let k = 1; k < 2000; k++) {
            const d = addMonths(startOfDay(from), months * k);
            if (d >= floor)
                return d;
        }
    }
    let d = step(every, startOfDay(from));
    for (let i = 0; d && d < floor && i < 2000; i++)
        d = step(every, d);
    return d;
}

// The first day on or after today a new repeating task falls on.
export function firstOccurrence(every, today) {
    const base = startOfDay(today);
    if (['day', 'week', 'month', 'year'].includes(every) || /^\d+ \w+s$/.test(every))
        return base;
    return step(every, addDays(base, -1)) ?? base;
}

// ---- how a plan reads --------------------------------------------------------------------------------

// 'Tue 9 Dec', with the year when it is not this one
export function longDay(date, today) {
    const year = date.getFullYear() !== today.getFullYear() ? ` ${date.getFullYear()}` : '';
    return `${DAY_NAMES[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}${year}`;
}

function relative(date, today) {
    const n = daysBetween(today, date);
    if (n === 0)
        return 'today';
    if (n === 1)
        return 'tomorrow';
    if (n === -1)
        return 'yesterday';
    return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/**
 * The plan in words, for a preview: "Tue 9 Dec (in 7 days) · 10:00 · every mon".
 *
 * @param {object} plan - as parseTask returns it
 * @param {Date} today - what "today" is
 * @returns {string} where and when the task goes ("Today" for one with no day)
 */
export function describe(plan, today) {
    if (plan.someday)
        return 'Someday';
    if (!plan.date)
        return 'Today';
    const n = daysBetween(today, plan.date);
    const day = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${longDay(plan.date, today)} (${relative(plan.date, today)})`;
    const lead = plan.lead ? `heads-up ${plan.lead.n}${{m: ' min', h: ' h', d: ' d', w: ' wk'}[plan.lead.unit]} before` : null;
    return [day, plan.time ? timeText(plan.time) : null, plan.every ? `every ${plan.every}` : null, lead]
        .filter(Boolean).join(' · ');
}

/**
 * The chip a task shows on a page: {text, state} (state overdue | today | soon | later), or null.
 * On Today a task due today needs no "Today", only its time.
 *
 * @param {object} plan - as parseTask returns it
 * @param {Date} today - what "today" is
 * @param {string} scope - the page it is on
 * @returns {object|null} the chip
 */
export function chipOf(plan, today, scope) {
    if (!plan.date)
        return null;
    const label = dueLabel(plan.date, today);
    const day = label.state === 'today' && scope === 'today' ? null : label.text;
    const text = [day, plan.time ? timeText(plan.time) : null, plan.every ? '↻' : null].filter(Boolean).join(' ');
    return text ? {text, state: label.state} : null;
}

// ---- moving between pages ----------------------------------------------------------------------------

// The order tasks are kept in on Upcoming and Overdue: by day, then time (none last).
function sortKey(plan) {
    return `${plan.date ? dayKey(plan.date) : '9999-99-99'} ${plan.time ? timeText(plan.time) : '99:99'}`;
}

// The start and end of each top-level block of a page (a to-do or list item with what is inside it).
function groups(blocks) {
    const out = [];
    for (let i = 0; i < blocks.length;) {
        const end = isItem(blocks[i]) ? subtreeEnd(blocks, i) : i + 1;
        out.push([i, end]);
        i = end;
    }
    return out;
}

/**
 * Where a task arriving on a page goes: on Upcoming and Overdue in order of its day; elsewhere after
 * the loose tasks at the top (before the first heading).
 *
 * @param {object[]} list - the page's blocks
 * @param {object[]} taken - the task and what is inside it
 * @param {string} scope - the page
 * @param {Date} today - what "today" is
 * @returns {object[]} a new list
 */
export function arrive(list, taken, scope, today) {
    let at = list.length;
    const head = parseTask(taken[0].text, today);
    if ((scope === 'upcoming' || scope === 'overdue') && head.date) {
        const key = sortKey(head);
        for (const [i] of groups(list)) {
            const b = list[i];
            if (b.type !== 'todo')
                continue;
            const p = parseTask(b.text, today);
            if (p.date && sortKey(p) > key) {
                at = i;
                break;
            }
        }
    } else {
        const h = list.findIndex(b => b.type === 'heading');
        if (h >= 0)
            at = h;
    }
    return place(list, taken, at, 0);
}

/**
 * Bring the task pages up to date: plans written out in full, a repeating task that was ticked
 * off planned again, and every open task with a day on the page that day belongs on. Done tasks
 * stay where they are (they leave with the next day, see takeDone).
 *
 * @param {object} parts - {overdue, today, upcoming, someday}: each page's blocks
 * @param {Date} today - what "today" is
 * @returns {object} {parts: new block lists, changed: Set of the pages that changed}
 */
export function settle(parts, today) {
    const out = Object.fromEntries(TASK_SCOPES.map(s => [s, (parts[s] ?? []).map(b => ({...b}))]));
    const changed = new Set();
    const target = new Map(); // id -> page

    for (const scope of TASK_SCOPES) {
        const list = out[scope];
        for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (b.type !== 'todo')
                continue;
            const plan = parseTask(b.text, today);
            if (!plan.planned)
                continue;
            if (b.done && plan.every && plan.date && b.depth === 0) {
                // ticked off: the next one is planned, with what was inside it open again; this one
                // stops repeating
                const next = nextOccurrence(plan.every, plan.date, today);
                const end = subtreeEnd(list, i);
                const copy = list.slice(i, end).map((x, k) => block(x.type,
                    k ? x.text : formatTask({...plan, date: next, someday: false}), {depth: x.depth, folded: x.folded}));
                list[i] = {...b, text: formatTask({...plan, every: null, someday: false})};
                list.splice(end, 0, ...copy);
                changed.add(scope);
                i = end - 1;
                continue;
            }
            if (!b.done && b.depth === 0) {
                const page = bucketOf(plan, today);
                if (page)
                    target.set(b.id, page);
            }
            const text = formatTask({...plan, someday: false});
            if (text !== b.text) {
                list[i] = {...b, text};
                changed.add(scope);
            }
        }
    }

    const moving = [];
    for (const scope of TASK_SCOPES) {
        const list = out[scope];
        for (let i = 0; i < list.length;) {
            const end = isItem(list[i]) ? subtreeEnd(list, i) : i + 1;
            const page = target.get(list[i].id);
            if (page && page !== scope) {
                moving.push({page, taken: list.splice(i, end - i)});
                changed.add(scope);
                continue;
            }
            i = end;
        }
    }
    for (const {page, taken} of moving) {
        out[page] = arrive(out[page], taken, page, today);
        changed.add(page);
    }
    return {parts: out, changed};
}

/**
 * A task's text for the page it is being moved to by hand, so that settle() leaves it there: on
 * Today it is due today, on Upcoming tomorrow at the earliest, on Someday it has no day.
 *
 * @param {string} text - the task's text
 * @param {string} scope - the page it goes to
 * @param {Date} today - what "today" is
 * @returns {string} the text
 */
export function retarget(text, scope, today) {
    const plan = parseTask(text, today);
    const base = startOfDay(today);
    if (scope === 'today' && plan.date)
        return formatTask({...plan, date: base, someday: false});
    if (scope === 'upcoming' && (!plan.date || plan.date <= base))
        return formatTask({...plan, date: addDays(base, 1), someday: false});
    // a list has no days either (see lists.js)
    if ((scope === 'someday' || scope.startsWith('list:')) && (plan.date || plan.someday))
        return formatTask({...plan, date: null, time: null, every: null, lead: null, someday: false});
    return text;
}

/**
 * A task put off. `how`: 'hour' (an hour from now), 'today', 'tomorrow', 'next-week', 'someday', or
 * a day as typed after "@" ("fri", "dec 9"). For Someday the text keeps "@someday", which settle()
 * acts on and then drops.
 *
 * @param {string} text - the task's text
 * @param {string} how - see above
 * @param {Date} now - the moment it is put off
 * @returns {string|null} the new text, null when `how` names no day
 */
export function reschedule(text, how, now) {
    const plan = parseTask(text, now);
    const base = startOfDay(now);
    const someday = () => formatTask({...plan, date: null, time: null, every: null, lead: null, someday: true});
    switch (how) {
    case 'hour': {
        const t = new Date(Math.ceil((now.getTime() + 3600e3) / 300e3) * 300e3); // to the next 5 minutes
        return formatTask({...plan, date: startOfDay(t), time: {h: t.getHours(), m: t.getMinutes()}, someday: false});
    }
    case 'today': return formatTask({...plan, date: base, someday: false});
    case 'tomorrow': return formatTask({...plan, date: addDays(base, 1), someday: false});
    case 'next-week': return formatTask({...plan, date: addDays(weekStart(base), 7), someday: false});
    case 'someday': return someday();
    }
    const d = parseDay(String(how).replace(/^@/, ''), now);
    if (!d)
        return null;
    return d.someday ? someday() : formatTask({...plan, date: d.date, someday: false});
}

/**
 * A line typed to add a task ("@dec 9 plan the demo", "@ buy milk", "buy milk"): the new to-do and
 * the page it goes on. A line naming no day goes on Today.
 *
 * @param {string} line - what was typed
 * @param {Date} today - what "today" is
 * @returns {object|null} {block, scope, plan}, null when there are no words for the task
 */
export function taskFromLine(line, today) {
    const plan = parseTask((line ?? '').trim(), today);
    if (!plan.title.trim())
        return null;
    const scope = bucketOf(plan, today) ?? 'today';
    return {block: block('todo', formatTask({...plan, someday: false})), scope, plan};
}

// ---- the end of a day -----------------------------------------------------------------------------

/**
 * Completed tasks out of a page: {left, done}. A done task goes with what is inside it, once all of
 * that is done; a done subtask under an open task goes on its own.
 *
 * @param {object[]} blocks - a page's blocks
 * @returns {object} {left, done}: the blocks kept, and those taken (set out to the left)
 */
export function takeDone(blocks) {
    const left = [], done = [];
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b.type === 'todo' && b.done && !openInside(blocks, i)) {
            const end = subtreeEnd(blocks, i);
            done.push(...blocks.slice(i, end).map(x => ({...x, depth: Math.max(0, x.depth - b.depth)})));
            i = end - 1;
        } else {
            left.push(b);
        }
    }
    return {left, done};
}

// ---- what is on, for reminders, the top bar and the launcher ---------------------------------------

/**
 * The open tasks of the task pages, in the order they are due.
 *
 * @param {object} parts - {overdue, today, upcoming, someday}: each page's blocks
 * @param {Date} today - what "today" is
 * @returns {object[]} [{id, scope, text, title, date, time, every, lead, important, plan}]
 */
export function agenda(parts, today) {
    const items = [];
    for (const scope of TASK_SCOPES) {
        for (const b of parts[scope] ?? []) {
            if (b.type !== 'todo' || b.done || b.depth !== 0 || !b.text.trim())
                continue;
            const plan = parseTask(b.text, today);
            items.push({
                id: b.id, scope, text: b.text, title: plan.title || b.text.split('\n')[0],
                date: plan.date ? dayKey(plan.date) : null, time: plan.time ? timeText(plan.time) : null,
                every: plan.every, lead: plan.lead ? `${plan.lead.n}${plan.lead.unit}` : null, important: plan.important, plan,
            });
        }
    }
    return items;
}

/**
 * The moments to remind at: a task with a time, when it is due, and its heads-up before then.
 *
 * @param {object[]} items - as agenda() gives them
 * @returns {object[]} [{key, at: Date, kind: 'due'|'heads-up', item}], soonest first
 */
export function reminderTimes(items) {
    const out = [];
    for (const item of items) {
        const {date, time, lead} = item.plan;
        if (!date || !time)
            continue;
        const due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), time.h, time.m);
        out.push({key: `due ${dayKey(date)} ${timeText(time)} ${item.title}`, at: due, kind: 'due', item});
        if (lead) {
            const at = new Date(due.getTime() - leadMs(lead));
            out.push({key: `lead ${dayKey(date)} ${timeText(time)} ${item.title}`, at, kind: 'heads-up', item});
        }
    }
    return out.sort((a, b) => a.at - b.at);
}

/**
 * The morning summary: what is overdue, what is due today, and the heads-ups for days coming up.
 *
 * @param {object[]} items - as agenda() gives them
 * @param {Date} today - what "today" is
 * @returns {object} {overdue, today, soon}: lists of items (soon: [{item, days}])
 */
export function digestOf(items, today) {
    const base = startOfDay(today);
    const overdue = items.filter(i => i.scope === 'overdue');
    const due = items.filter(i => i.scope === 'today');
    const soon = [];
    for (const item of items) {
        const {date, lead} = item.plan;
        if (item.scope !== 'upcoming' || !date || !lead || (lead.unit !== 'd' && lead.unit !== 'w'))
            continue;
        const days = daysBetween(base, date);
        if (days > 0 && days <= lead.n * (lead.unit === 'w' ? 7 : 1))
            soon.push({item, days});
    }
    return {overdue, today: due, soon};
}

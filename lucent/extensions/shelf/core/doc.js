// SPDX-License-Identifier: GPL-3.0-or-later
// All the notes are one Markdown file with a part for each page:
//
//   # Overdue                        (only while something is)
//   # Today <!--2026-12-01-->        the day Today was last brought up to date
//   - [ ] ...
//   # Upcoming
//   # Someday                        (only while something is)
//   # Scratch
//
// Headings inside a part are "##" (see blocks.js), so a lone "#" with one of these names always
// starts a part. Earlier versions had "# This week": it is read as Upcoming.
//
// Completed tasks leave for a second file, Done.md, under the day they were done:
//
//   # Done
//   ## 2026-12-01
//   - [x] ...
//
// Pure functions only: the tests run this file as it is.
import {parse, serialize} from './blocks.js';
import {TASK_SCOPES, takeDone} from './tasks.js';

export const FILE_NAME = 'Notes.md';
export const DONE_FILE = 'Done.md';
export const SECTIONS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['someday', 'Someday'],
    ['scratch', 'Scratch']];
// Parts written only while they hold something.
const OPTIONAL = new Set(['overdue', 'someday']);
const NAMES = 'Overdue|Today|Upcoming|Someday|Scratch|This week';

const MARKER = new RegExp(`^# (${NAMES})(?:[ \\t]+<!--([\\w-]*)-->)?[ \\t]*$`, 'i');
const LOOKS_LIKE_PART = new RegExp(`^(?=# (?:${NAMES})(?:[ \\t]|$))`, 'gim');

function scopeOf(name) {
    const n = name.toLowerCase();
    if (n === 'this week')
        return 'upcoming';
    return SECTIONS.find(([, title]) => title.toLowerCase() === n)[0];
}

// {overdue: {key, body}, today: …}. Nothing is dropped: text above the first part goes to Scratch,
// and a part written twice is joined.
export function splitDoc(text) {
    const parts = Object.fromEntries(SECTIONS.map(([scope]) => [scope, {key: null, lines: []}]));
    let scope = 'scratch';
    for (const line of (text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        const m = MARKER.exec(line);
        if (!m) {
            parts[scope].lines.push(line);
            continue;
        }
        scope = scopeOf(m[1]);
        // only Today's day matters (the old weekly part kept its week there)
        if (scope === 'today')
            parts[scope].key ||= m[2] || null;
        parts[scope].lines.push(''); // two bodies joined must not run into one block
    }
    return Object.fromEntries(Object.entries(parts).map(([s, {key, lines}]) => {
        const body = lines.join('\n').replace(/^\n+|\n+$/g, '');
        return [s, {key, body: body ? `${body}\n` : ''}];
    }));
}

// The file's text from {scope: {key, body}}.
export function joinDoc(parts) {
    return SECTIONS.filter(([scope]) => !OPTIONAL.has(scope) || parts[scope]?.body?.trim()).map(([scope, title]) => {
        const {key, body = ''} = parts[scope] ?? {};
        // a line of a note that looks like a part's name is set in by a space, so it stays a note
        const safe = body.replace(LOOKS_LIKE_PART, ' ');
        return `# ${title}${key ? ` <!--${key}-->` : ''}\n${safe ? `\n${safe}` : ''}`;
    }).join('\n');
}

/**
 * Done.md with `markdown` (completed tasks) added under the day `key`, newest day first.
 *
 * @param {string|null} text - Done.md as it is (null: no file yet)
 * @param {string} key - the day, '2026-12-01'
 * @param {string} markdown - the tasks, as serialize() writes them
 * @returns {string} the new text
 */
export function addToDoneLog(text, key, markdown) {
    const add = (markdown ?? '').replace(/\n+$/, '');
    const current = (text ?? '').replace(/\r\n?/g, '\n');
    if (!add)
        return current;
    const lines = current.trim() ? current.replace(/\n+$/, '').split('\n') : ['# Done'];
    const head = `## ${key}`;
    const at = lines.findIndex(l => l.trim() === head);
    if (at >= 0) {
        let end = at + 1;
        while (end < lines.length && !/^#{1,2} /.test(lines[end]))
            end++;
        while (end > at + 1 && !lines[end - 1].trim())
            end--;
        lines.splice(end, 0, ...add.split('\n'));
        return `${lines.join('\n')}\n`;
    }
    // a new day goes above the older ones, under the title
    let first = lines.findIndex(l => /^## /.test(l));
    if (first < 0)
        first = lines.length;
    const block = [head, '', ...add.split('\n'), ''];
    if (first > 0 && lines[first - 1].trim())
        block.unshift('');
    lines.splice(first, 0, ...block);
    return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '')}\n`;
}

/**
 * The whole file without its completed tasks (all task pages): {text, done, count}, done being
 * those tasks as Markdown for Done.md.
 *
 * @param {string} text - Notes.md
 * @returns {object} {text, done, count}
 */
export function archiveDoneInDoc(text) {
    const parts = splitDoc(text);
    const taken = [];
    let count = 0;
    for (const scope of TASK_SCOPES) {
        const blocks = parse(parts[scope].body);
        const {left, done} = takeDone(blocks);
        count += done.filter(b => b.type === 'todo' && b.done).length;
        taken.push(...done);
        parts[scope].body = serialize(left);
    }
    return {text: joinDoc(parts), done: serialize(taken), count};
}

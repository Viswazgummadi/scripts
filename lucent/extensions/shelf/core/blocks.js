// SPDX-License-Identifier: GPL-3.0-or-later
// A page is a list of blocks, kept on disk as plain Markdown so any editor can open it:
//
//   - [ ] parent                 to-dos and list items nest like folders, two spaces a level:
//     - [ ] subtask              "depth" is the level; a folded parent hides what is inside
//   ## Vishwa                    heading (a section; "<!--folded-->" after it remembers it is closed)
//   - [ ] C7: next gap @thu      to-do, open, due Thursday
//   - [x] Runtime lesson 3       to-do, done
//   - a point                    bullet
//   > something quoted           quote
//   ---                          divider
//   Anything else is text.
//
// A block's own line breaks are continuation lines indented by two spaces. Pure functions only:
// the tests run this file as it is.

export const TYPES = ['text', 'todo', 'heading', 'bullet', 'quote', 'divider'];
const FOLDED = '<!--folded-->';

let counter = 0;
export function newId() {
    counter = (counter + 1) % 1e9;
    return `b${Date.now().toString(36)}${counter.toString(36)}`;
}

export function block(type = 'text', text = '', extra = {}) {
    return {id: newId(), type, text, done: false, folded: false, depth: 0, ...extra};
}

// ---- Markdown ----------------------------------------------------------------------------------

// "<!--folded-->" at the end of a heading or a list item: [text without it, was it there]
function unfoldMark(text) {
    return text.endsWith(FOLDED) ? [text.slice(0, -FOLDED.length).trimEnd(), true] : [text, false];
}

const ITEM = /^( *)(?:(?:[-*+]\s+)?\[([ xX])\]\s?(.*)|[-*+]\s+(.*))$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;

function parseLine(line) {
    let m;
    if ((m = /^\s{0,3}#{1,6}\s+(.*?)\s*$/.exec(line))) {
        const [text, folded] = unfoldMark(m[1]);
        return block('heading', text, {folded});
    }
    if (RULE.test(line))
        return block('divider');
    if ((m = ITEM.exec(line))) {
        const [text, folded] = unfoldMark(m[3] ?? m[4]);
        const depth = Math.floor(m[1].length / 2);
        return m[2] === undefined ? block('bullet', text, {folded, depth}) : block('todo', text, {done: m[2] !== ' ', folded, depth});
    }
    if ((m = /^\s{0,3}>\s?(.*)$/.exec(line)))
        return block('quote', m[1]);
    return block('text', line.trim());
}

export const isItem = b => b?.type === 'todo' || b?.type === 'bullet';

export function parse(markdown) {
    const blocks = [];
    let last = null;
    for (const raw of (markdown ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        if (!raw.trim()) {
            last = null; // a blank line ends a block: an indented line after it is a new one
            continue;
        }
        const nested = isItem(last) && ITEM.test(raw) && !RULE.test(raw);
        if (last && !nested && /^ {2,}\S/.test(raw) && last.type !== 'divider' && last.type !== 'heading') {
            const indent = new RegExp(`^ {0,${2 * (last.depth + 1)}}`);
            // "\- x": a line of the block's own that would otherwise read as an item inside it
            last.text += `\n${raw.replace(indent, '').replace(/^\\(?=[-*+[])/, '')}`;
            continue;
        }
        last = parseLine(raw);
        blocks.push(last);
    }
    return normalize(blocks);
}

function lineOf(b) {
    const pad = '  '.repeat(b.depth ?? 0);
    const body = (b.text ?? '').replace(/\n(?=([-*+]\s|\[[ xX]\])?)/g, (all, marker) => `\n${pad}  ${marker ? '\\' : ''}`);
    const fold = b.folded ? ` ${FOLDED}` : '';
    switch (b.type) {
    case 'heading': return `## ${body}${fold}`;
    case 'todo': return `${pad}- [${b.done ? 'x' : ' '}] ${body}${fold}`;
    case 'bullet': return `${pad}- ${body}${fold}`;
    case 'quote': return `> ${body}`;
    case 'divider': return '---';
    default: return body;
    }
}

// Blocks back to Markdown. Lists stay tight; everything else gets a blank line around it, as a
// person would write it, so parse(serialize(x)) gives the same blocks back.
export function serialize(blocks) {
    const out = [];
    let prev = null;
    for (const [i, b] of blocks.entries()) {
        // an empty block (a line just opened for typing) is not worth a line in the file, unless
        // it holds others
        if (b.type !== 'divider' && !b.text.trim() && !hasChildren(blocks, i))
            continue;
        if (prev && !(isItem(prev) && isItem(b)) && !(prev.type === 'quote' && b.type === 'quote'))
            out.push('');
        out.push(lineOf(b));
        prev = b;
    }
    return out.length ? `${out.join('\n')}\n` : '';
}

// ---- the tree -----------------------------------------------------------------------------------
// The list stays flat; an item's children are the items after it that are deeper.

// Keep the list a proper tree (in place): only items nest, one level at a time, and a to-do with
// something still open inside it is not done.
export function normalize(blocks) {
    let deepest = -1; // the deepest level the next block may take, less one
    for (const b of blocks) {
        const depth = isItem(b) ? Math.max(0, Math.min(b.depth ?? 0, deepest + 1)) : 0;
        if (b.depth !== depth)
            b.depth = depth;
        deepest = isItem(b) ? depth : -1;
    }
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b.type === 'todo' && b.done && openInside(blocks, i))
            b.done = false;
        if (isItem(b) && b.folded && !hasChildren(blocks, i))
            b.folded = false;
    }
    return blocks;
}

// The index after block i and everything inside it.
export function subtreeEnd(blocks, i) {
    let j = i + 1;
    while (isItem(blocks[i]) && j < blocks.length && isItem(blocks[j]) && blocks[j].depth > blocks[i].depth)
        j++;
    return j;
}

export function hasChildren(blocks, i) {
    return subtreeEnd(blocks, i) > i + 1;
}

export function openInside(blocks, i) {
    return blocks.slice(i + 1, subtreeEnd(blocks, i)).filter(b => b.type === 'todo' && !b.done && b.text.trim()).length;
}

// The indices of the items block i is inside, nearest first.
export function ancestors(blocks, i) {
    const found = [];
    let depth = blocks[i].depth;
    for (let j = i - 1; j >= 0 && depth > 0; j--) {
        if (blocks[j].depth < depth) {
            found.push(j);
            depth = blocks[j].depth;
        }
    }
    return found;
}

// What block i takes with it when moved: itself and its subtasks, or a folded heading's section.
export function span(blocks, i) {
    const b = blocks[i];
    if (b.type === 'heading')
        return b.folded ? sectionEnd(blocks, i) - i : 1;
    return subtreeEnd(blocks, i) - i;
}

// Tick or untick to-do i: what is inside follows, and a parent is done when all inside it is.
export function toggleDone(blocks, i) {
    const done = !blocks[i].done;
    for (let j = i; j < subtreeEnd(blocks, i); j++) {
        if (blocks[j].type === 'todo')
            blocks[j].done = done;
    }
    for (const a of ancestors(blocks, i)) {
        if (blocks[a].type === 'todo')
            blocks[a].done = !openInside(blocks, a);
    }
    return blocks;
}

// Without completed tasks. A done task goes with what is inside it, once all of that is done.
export function clearDone(blocks) {
    const left = [];
    for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].type === 'todo' && blocks[i].done && !openInside(blocks, i))
            i = subtreeEnd(blocks, i) - 1;
        else
            left.push(blocks[i]);
    }
    return left;
}

// A copy of `list` with `taken` (a block and what it carries) put in at `at`, its first block at
// level `depth`. Folds that would hide what has just arrived are opened.
export function place(list, taken, at, depth = 0) {
    const result = list.map(b => ({...b}));
    const added = taken.map(b => ({...b}));
    if (!added.length)
        return result;
    // text and quotes put inside an item become list items
    if (depth > 0 && !isItem(added[0]))
        added[0].type = 'bullet';
    const shift = depth - (added[0].depth ?? 0);
    for (const b of added) {
        if (isItem(b))
            b.depth = Math.max(0, (b.depth ?? 0) + shift);
    }
    result.splice(at, 0, ...added);
    if (added[0].type === 'heading') {
        const next = result[at + added.length];
        if (next && next.type !== 'heading')
            result[at].folded = false;
    } else {
        for (const a of ancestors(result, at))
            result[a].folded = false;
        for (let i = at - 1; i >= 0; i--) {
            if (result[i].type === 'heading') {
                result[i].folded = false;
                break;
            }
        }
    }
    return normalize(result);
}

// Tab: block i goes inside the item above it at its level. null when there is none.
export function indent(blocks, i) {
    const b = blocks[i];
    if (b.type === 'heading' || b.type === 'divider')
        return null;
    let j = i - 1;
    while (j >= 0 && isItem(blocks[j]) && blocks[j].depth > b.depth)
        j--;
    if (j < 0 || !isItem(blocks[j]) || blocks[j].depth !== (b.depth ?? 0))
        return null;
    const end = subtreeEnd(blocks, i);
    const rest = [...blocks.slice(0, i), ...blocks.slice(end)];
    return place(rest, blocks.slice(i, end), i, blocks[j].depth + 1);
}

// Shift+Tab: block i leaves its parent and follows it. null when it is not inside anything.
export function outdent(blocks, i) {
    const [parent] = ancestors(blocks, i);
    if (parent === undefined)
        return null;
    const end = subtreeEnd(blocks, i);
    const taken = blocks.slice(i, end);
    const rest = [...blocks.slice(0, i), ...blocks.slice(end)];
    return place(rest, taken, subtreeEnd(rest, parent), blocks[parent].depth);
}

// Move block i past its neighbour at the same level (dir -1 up, 1 down). null when there is none.
export function moveSibling(blocks, i, dir) {
    const depth = blocks[i].depth ?? 0;
    const end = i + span(blocks, i);
    let from;
    if (dir > 0) {
        if (end >= blocks.length || (blocks[end].depth ?? 0) < depth)
            return null;
        const after = end + span(blocks, end);
        return [...blocks.slice(0, i), ...blocks.slice(end, after), ...blocks.slice(i, end), ...blocks.slice(after)];
    }
    for (from = i - 1; from >= 0 && (blocks[from].depth ?? 0) > depth; from--)
        ;
    if (from < 0 || (blocks[from].depth ?? 0) < depth)
        return null;
    // under a folded heading the neighbour above is the whole section
    for (let h = from; h >= 0; h--) {
        if (blocks[h].type === 'heading') {
            if (blocks[h].folded && blocks[i].type !== 'heading')
                return null;
            if (blocks[h].folded)
                from = h;
            break;
        }
    }
    return [...blocks.slice(0, from), ...blocks.slice(i, end), ...blocks.slice(from, i), ...blocks.slice(end)];
}

// ---- typing shortcuts -------------------------------------------------------------------------
// Typed at the very start of a block, these turn it into another kind (as in Notion).

const SHORTCUTS = [
    [/^\[\]\s/, 'todo'], [/^\[ \]\s/, 'todo'], [/^\[[xX]\]\s/, 'todo', true],
    [/^[-*+]\s\[\]\s/, 'todo'], [/^[-*+]\s\[ \]\s/, 'todo'],
    [/^#{1,3}\s/, 'heading'], [/^[-*+]\s/, 'bullet'], [/^>\s/, 'quote'], [/^"\s/, 'quote'],
];

// {type, text, done, cut} when `text` (just typed) starts with a shortcut, else null.
export function shortcut(text) {
    if (/^(---|\*\*\*|___)$/.test(text))
        return {type: 'divider', text: '', done: false, cut: text.length};
    for (const [re, type, done = false] of SHORTCUTS) {
        const m = re.exec(text);
        if (m)
            return {type, text: text.slice(m[0].length), done, cut: m[0].length};
    }
    return null;
}

// ---- the / menu -------------------------------------------------------------------------------

export const COMMANDS = [
    {id: 'todo', title: 'To-do', hint: '[ ]', icon: 'checkbox-checked-symbolic', section: 'Blocks', words: 'task check checkbox list'},
    {id: 'text', title: 'Text', hint: '', icon: 'format-justify-left-symbolic', section: 'Blocks', words: 'plain paragraph'},
    {id: 'heading', title: 'Heading', hint: '#', icon: 'format-text-bold-symbolic', section: 'Blocks', words: 'title section toggle h2'},
    {id: 'bullet', title: 'Bulleted list', hint: '-', icon: 'view-list-bullet-symbolic', section: 'Blocks', words: 'bullet point unordered'},
    {id: 'quote', title: 'Quote', hint: '>', icon: 'format-indent-more-symbolic', section: 'Blocks', words: 'quotation'},
    {id: 'divider', title: 'Divider', hint: '---', icon: 'view-continuous-symbolic', section: 'Blocks', words: 'line separator rule hr'},
    {id: 'due-today', title: 'Due today', hint: '@today', icon: 'alarm-symbolic', section: 'Dates', words: 'date reminder deadline when'},
    {id: 'due-tomorrow', title: 'Due tomorrow', hint: '@tmr', icon: 'alarm-symbolic', section: 'Dates', words: 'date reminder deadline when snooze'},
    {id: 'due-next-week', title: 'Due next week', hint: '@next week', icon: 'alarm-symbolic', section: 'Dates', words: 'date reminder deadline when snooze later'},
    {id: 'move-today', title: 'Move to Today', hint: '', icon: 'go-next-symbolic', section: 'Move', words: 'daily send'},
    {id: 'move-upcoming', title: 'Move to Upcoming', hint: '', icon: 'go-next-symbolic', section: 'Move', words: 'later next send'},
    {id: 'move-someday', title: 'Move to Someday', hint: '@someday', icon: 'go-next-symbolic', section: 'Move', words: 'maybe later backlog send'},
    {id: 'move-scratch', title: 'Move to Scratch', hint: '', icon: 'go-next-symbolic', section: 'Move', words: 'temp send'},
    {id: 'delete', title: 'Delete', hint: '', icon: 'user-trash-symbolic', section: 'Actions', words: 'remove'},
];

// Commands matching what follows the '/', best first: whole-title prefix, then word starts, then
// the extra words, then letters in order. `exclude` hides ids (moving a block to its own page);
// `extra` adds commands (moving to a list).
export function filterCommands(query, exclude = [], extra = []) {
    const q = (query ?? '').toLowerCase().trim();
    // extra commands (moves to the lists) go with the other moves
    const at = COMMANDS.findIndex(c => c.id === 'delete');
    const pool = [...COMMANDS.slice(0, at), ...extra, ...COMMANDS.slice(at)].filter(c => !exclude.includes(c.id));
    if (!q)
        return pool;
    const scored = [];
    for (const c of pool) {
        const title = c.title.toLowerCase();
        let score = 0;
        if (title.startsWith(q))
            score = 4;
        else if (title.split(/\s+/).some(w => w.startsWith(q)))
            score = 3;
        else if (c.words.split(' ').some(w => w.startsWith(q)) || c.hint.toLowerCase() === q)
            score = 2;
        else if (subsequence(q, title))
            score = 1;
        if (score)
            scored.push([score, c]);
    }
    return scored.sort((a, b) => b[0] - a[0]).map(([, c]) => c);
}

function subsequence(q, text) {
    let i = 0;
    for (const ch of text) {
        if (ch === q[i])
            i++;
        if (i === q.length)
            return true;
    }
    return false;
}

// ---- sections -----------------------------------------------------------------------------------

// Index just past the section a heading at `i` owns (up to the next heading).
export function sectionEnd(blocks, i) {
    let j = i + 1;
    while (j < blocks.length && blocks[j].type !== 'heading')
        j++;
    return j;
}

// Which blocks are hidden because a heading or an item above them is folded.
export function hiddenSet(blocks) {
    const hidden = new Set();
    let section = false; // inside a folded heading
    let level = Infinity; // inside a folded item at this depth
    for (const b of blocks) {
        if (b.type === 'heading') {
            section = b.folded;
            level = Infinity;
            continue;
        }
        if (isItem(b) && b.depth > level) {
            hidden.add(b.id);
            continue;
        }
        level = isItem(b) && b.folded ? b.depth : Infinity;
        if (section)
            hidden.add(b.id);
    }
    return hidden;
}

export function progress(blocks) {
    let done = 0, total = 0;
    for (const b of blocks) {
        if (b.type !== 'todo' || !b.text.trim())
            continue;
        total++;
        if (b.done)
            done++;
    }
    return {done, total, open: total - done};
}

// Open to-dos under each heading: Map heading id -> count.
export function openPerSection(blocks) {
    const counts = new Map();
    let heading = null;
    for (const b of blocks) {
        if (b.type === 'heading') {
            heading = b.id;
            counts.set(heading, 0);
        } else if (heading && b.type === 'todo' && !b.done && b.text.trim()) {
            counts.set(heading, counts.get(heading) + 1);
        }
    }
    return counts;
}

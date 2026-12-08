// SPDX-License-Identifier: GPL-3.0-or-later
// Lists: pages of things to keep track of that have no day (topics to learn, things to read). A
// line typed with "/name" in it goes to that list instead of being planned:
//
//   /learn register allocation !      → the list Learn, set in bold (important) at the top
//
// The word after "/" names the list (letters, digits, "-" and "_"); a name no list has yet makes a
// new list. In the file each list is a part of its own (see doc.js):
//
//   # Learn <!--list-->
//   - register allocation !
//
// An item is a bullet, not a task: nothing to tick, it stays until it is deleted by hand. (Lists
// written by earlier versions had to-dos: they are read as bullets, see plainItems.)
//
// Pure functions only: the tests run this file as it is.
import {block, parse, place, serialize, subtreeEnd} from './blocks.js';

export const LIST_PREFIX = 'list:';

// "/name" at the start or after a space, ending at a space or the end.
const TOKEN = /(^|\s)\/([\p{L}\p{N}][\p{L}\p{N}_-]*)(?=\s|$)/u;
// "/na" just before the caret, still being typed ("/" alone included).
const TYPING = /(^|\s)\/([\p{L}\p{N}_-]*)$/u;
const IMPORTANT = /\s*!{1,3}$/;

export const isList = scope => typeof scope === 'string' && scope.startsWith(LIST_PREFIX);

// The page id of the list called `name` ("Learn" → "list:learn").
export const listScope = name => `${LIST_PREFIX}${name.toLowerCase()}`;

// How a list's name is shown: as typed, with a capital first letter when typed all in lower case.
export function listTitle(name) {
    return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

/**
 * The list a typed line names, and the rest of its words.
 *
 * @param {string} line - what was typed
 * @returns {object|null} {name, rest}, null when it names no list
 */
export function listToken(line) {
    const m = TOKEN.exec(line ?? '');
    if (!m)
        return null;
    const start = m.index + m[1].length;
    const rest = `${line.slice(0, start)} ${line.slice(start + 1 + m[2].length)}`.replace(/\s+/g, ' ').trim();
    return {name: m[2], rest};
}

/**
 * The "/name" being typed just before the caret, for completing it.
 *
 * @param {string} text - the line
 * @param {number} cursor - the caret's place in it
 * @returns {object|null} {start (where the "/" is), query (what follows it)}
 */
export function typingToken(text, cursor) {
    const m = TYPING.exec((text ?? '').slice(0, cursor));
    return m ? {start: m.index + m[1].length, query: m[2]} : null;
}

/**
 * An item for a list from a typed line.
 *
 * @param {string} line - what was typed ("/learn SSA form !")
 * @returns {object|null} {name, title, important, block}; null when it names no list or has no words
 */
export function itemFromLine(line) {
    const t = listToken(line);
    if (!t)
        return null;
    // a lone "@" in front is the launcher's (its tasks mode), not part of the item
    const rest = t.rest.replace(/^@(\s+|$)/, '');
    const important = IMPORTANT.test(rest);
    const title = rest.replace(IMPORTANT, '').trim();
    if (!title)
        return {name: t.name, title: '', important, block: null};
    return {name: t.name, title, important, block: block('bullet', important ? `${title} !` : title)};
}

// Is the item marked important ("… !")? And its words without the mark, as shown.
export const importantText = text => /(^|\s)!{1,3}$/.test(text.trim());
export const withoutMark = text => (importantText(text) ? text.trim().replace(/\s*!{1,3}$/, '') : text);

/**
 * A list's Markdown with its to-dos made bullets (ticked or not), the rest as it is.
 *
 * @param {string} markdown - the list's part of the file
 * @returns {string} the Markdown
 */
export function plainItems(markdown) {
    const blocks = parse(markdown);
    if (!blocks.some(b => b.type === 'todo'))
        return markdown;
    return serialize(blocks.map(b => (b.type === 'todo' ? {...b, type: 'bullet', done: false} : b)));
}

// Items to go into a list: to-dos become bullets.
export function asItems(blocks) {
    return blocks.map(b => (b.type === 'todo' ? {...b, type: 'bullet', done: false} : b));
}

/**
 * The list with `item` added: an important one after the important ones at the top, any other at
 * the end.
 *
 * @param {object[]} blocks - the list's blocks
 * @param {object} item - the block to add
 * @param {boolean} important - put it at the top
 * @returns {object[]} the new blocks
 */
export function addToList(blocks, item, important) {
    if (!important)
        return place(blocks, [item], blocks.length);
    let at = 0;
    for (let i = 0; i < blocks.length; i = subtreeEnd(blocks, i)) {
        const b = blocks[i];
        if (b.depth || (b.type !== 'todo' && b.type !== 'bullet') || b.done || !importantText(b.text))
            break;
        at = subtreeEnd(blocks, i);
    }
    return place(blocks, [item], at);
}

/**
 * The lists to offer for what follows a "/", best first: the names starting with it, then those
 * with the letters in order.
 *
 * @param {string} query - what was typed after "/"
 * @param {object[]} lists - [{scope, title}]
 * @returns {object[]} the matching lists
 */
export function matchLists(query, lists) {
    const q = (query ?? '').toLowerCase();
    if (!q)
        return [...lists];
    const starts = [];
    const loose = [];
    for (const l of lists) {
        const t = l.title.toLowerCase();
        if (t.startsWith(q))
            starts.push(l);
        else if (inOrder(q, t))
            loose.push(l);
    }
    return [...starts, ...loose];
}

function inOrder(q, text) {
    let j = 0;
    for (const ch of text) {
        if (ch === q[j])
            j++;
        if (j === q.length)
            return true;
    }
    return false;
}

/**
 * The line with the "/name" being typed (at `start`, up to `cursor`) replaced by the whole name.
 *
 * @param {string} text - the line
 * @param {number} start - where the "/" is
 * @param {number} cursor - the caret
 * @param {string} name - the list's name
 * @returns {object} {text, cursor}
 */
export function completeToken(text, start, cursor, name) {
    // what follows the caret stays (a name typed in front of words already there)
    const word = `/${name.toLowerCase()} `;
    const tail = text.slice(cursor).replace(/^\s+/, '');
    return {text: text.slice(0, start) + word + tail, cursor: start + word.length};
}

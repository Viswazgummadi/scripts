// SPDX-License-Identifier: GPL-3.0-or-later
// Several style classes changed as one.
//
// Every single add_style_class_name() or remove_style_class_name() on the UI group makes the shell
// look up the style of everything on screen again (tens of ms each). A screen lock takes all of
// ours off and an unlock puts them back, so they are written together: one look-up, not a dozen.

/**
 * Take the `off` classes off an actor and put the `on` classes there, in one change.
 *
 * @param {St.Widget} actor
 * @param {string[]} off
 * @param {string[]} on
 */
export function swapClasses(actor, off, on = []) {
    const was = (actor.style_class ?? '').split(/\s+/).filter(Boolean);
    const keep = was.filter(c => on.includes(c) || !off.includes(c));
    const next = [...keep, ...on.filter(c => !keep.includes(c))];
    if (next.length !== was.length || next.some((c, i) => c !== was[i]))
        actor.style_class = next.join(' ');
}

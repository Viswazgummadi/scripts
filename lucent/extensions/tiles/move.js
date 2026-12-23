// SPDX-License-Identifier: GPL-3.0-or-later
// Moving other people's items about the bar, and home again.
const homes = new WeakMap(); // container -> {parent, index}: where it was before we first moved it

// Into `parent` at `index` (null: at the end). A hidden one stays hidden: Clutter shows whatever is
// given a new parent.
export function move(actor, parent, index = null) {
    const from = actor.get_parent();
    if (!homes.has(actor) && from)
        homes.set(actor, {parent: from, index: from.get_children().indexOf(actor)});
    if (from === parent) {
        if (index === null)
            parent.set_child_above_sibling(actor, null);
        else
            parent.set_child_at_index(actor, Math.min(index, parent.get_n_children() - 1));
        return;
    }
    const {visible} = actor;
    from?.remove_child(actor);
    if (index === null)
        parent.add_child(actor);
    else
        parent.insert_child_at_index(actor, Math.max(0, Math.min(index, parent.get_n_children())));
    if (!visible)
        actor.hide();
}

export function goHome(actor) {
    const home = homes.get(actor);
    if (!home)
        return;
    actor.remove_transition('translation-x');
    actor.translation_x = 0;
    move(actor, home.parent, home.index);
    homes.delete(actor);
}

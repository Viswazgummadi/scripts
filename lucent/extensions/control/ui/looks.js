// SPDX-License-Identifier: GPL-3.0-or-later
// How single tiles and header buttons look: the disc's shape, the icon's size, another icon, a tile
// small enough to be only its disc. GNOME's own icon is never changed, only hidden behind ours, so it
// goes on following the network or the battery and is right again the moment ours is taken away.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {BUTTONS, EDIT, SHAPES, buttonsOf, lookOf} from '../core/tiles.js';

const DISC = 40; // px across, whatever the icon on it

// "starred-symbolic", "/home/me/a.svg" or "~/a.svg" -> GIcon, null when there is no such file
export function iconFrom(name) {
    if (!name)
        return null;
    const path = name.replace(/^~(?=\/)/, GLib.get_home_dir());
    if (path.startsWith('/') && !GLib.file_test(path, GLib.FileTest.EXISTS))
        return null;
    try {
        return Gio.icon_new_for_string(path);
    } catch {
        return null;
    }
}

function discStyle(look) {
    const pad = Math.max(0, (DISC - look.iconSize) / 2);
    return `icon-size: ${look.iconSize}px; padding: ${pad}px; border-radius: ${Math.round(DISC * SHAPES[look.shape])}px;`;
}

// GNOME's icon of a tile: QuickToggle's, or the one inside a QuickMenuToggle.
function ownIcon(tile) {
    return tile._icon ?? tile._box?.get_first_child()?._icon ?? null;
}

export class Looks {
    constructor() {
        this._tiles = new Map(); // tile -> {icon, words, ours, key, before}
        this._header = null; // {item, order, buttons: Map(button -> {child, canFocus, ours})}
    }

    // The disc of a tile as it is shown now.
    iconOf(tile) {
        return this._tiles.get(tile)?.ours ?? ownIcon(tile);
    }

    isSmall(tile) {
        return this._tiles.get(tile)?.small ?? false;
    }

    // ---- tiles ----
    dress(tile, look) {
        const icon = ownIcon(tile);
        if (!icon)
            return; // another extension's own kind of tile: left as it is
        let t = this._tiles.get(tile);
        if (!t) {
            const words = icon.get_next_sibling();
            t = {icon, words, ours: null, key: null, small: false,
                before: {style: icon.style, expand: icon.x_expand, align: icon.x_align, words: words?.visible ?? false}};
            this._tiles.set(tile, t);
        }
        const key = JSON.stringify(look);
        if (key === t.key)
            return;
        t.key = key;
        const gicon = iconFrom(look.icon);
        if (gicon && !t.ours) {
            t.ours = new St.Icon({style_class: 'quick-toggle-icon'});
            icon.get_parent().insert_child_above(t.ours, icon);
        } else if (!gicon && t.ours) {
            t.ours.destroy();
            t.ours = null;
        }
        if (gicon)
            t.ours.gicon = gicon;
        icon.visible = !gicon;
        t.small = look.size === 'small';
        if (t.words)
            t.words.visible = !t.small && t.before.words;
        for (const a of [icon, t.ours]) {
            if (!a)
                continue;
            a.style = discStyle(look);
            a.x_expand = t.small;
            a.x_align = t.small ? Clutter.ActorAlign.CENTER : t.before.align;
        }
    }

    // The tile is gone (its actors with it).
    forget(tile) {
        this._tiles.delete(tile);
    }

    _undress(tile) {
        const t = this._tiles.get(tile);
        this._tiles.delete(tile);
        t.ours?.destroy();
        t.icon.visible = true;
        t.icon.style = t.before.style;
        t.icon.x_expand = t.before.expand;
        t.icon.x_align = t.before.align;
        if (t.words)
            t.words.visible = t.before.words;
    }

    // ---- the header's round buttons ----
    // pencil: our own button, that lives in GNOME's row with the others
    dressHeader(item, v, pencil) {
        const box = item?.child;
        if (!box)
            return;
        if (this._header?.item !== item) {
            const order = box.get_children();
            box.add_child(pencil);
            const buttons = new Map([[EDIT, {actor: pencil, child: pencil.child, style: pencil.style, focus: true, ours: null, hidden: false}]]);
            for (const b of order) {
                const id = BUTTONS[b.constructor.name];
                if (id)
                    buttons.set(id, {actor: b, child: b.child, style: b.style, focus: b.can_focus, ours: null, hidden: false});
            }
            this._header = {item, order, buttons, key: null, pencil};
        }
        const h = this._header;
        // GNOME ties its two gaps to the battery button: here one gap parts the left end from the right
        item._laptopSpacer?.hide();
        item._desktopSpacer?.show();
        const {left, right} = buttonsOf(v), shown = [...left, ...right];
        const looks = [...h.buttons.keys()].map(id => [id, lookOf(v, id)]);
        const key = JSON.stringify([left, right, looks]);
        if (key === h.key)
            return;
        h.key = key;
        // Hidden ones go beside the gap: they take no width, but the row still keeps its spacing
        // around them, and both ends stay flush.
        const actors = ids => ids.filter(id => h.buttons.has(id)).map(id => h.buttons.get(id).actor);
        for (const a of [...actors(left), ...actors([...h.buttons.keys()].filter(id => !shown.includes(id))), item._desktopSpacer, ...actors(right)])
            a && box.set_child_above_sibling(a, null);
        for (const [id, look] of looks) {
            const b = h.buttons.get(id), hide = !shown.includes(id);
            // GNOME owns `visible` (locking may not be allowed): hidden here means no width, not drawn
            if (hide !== b.hidden) {
                b.hidden = hide;
                b.actor.set_width(hide ? 0 : -1);
                b.actor.opacity = hide ? 0 : 255;
                b.actor.can_focus = hide ? false : b.focus;
                b.actor.reactive = !hide;
            }
            const gicon = iconFrom(look.icon);
            if (gicon) {
                b.ours ??= new St.Icon();
                b.ours.gicon = gicon;
                b.actor.child = b.ours;
            } else if (b.ours) {
                b.actor.child = b.child;
                b.ours = null;
            }
            b.actor.style = look.shape === 'circle' ? b.style : `border-radius: ${Math.round(DISC * SHAPES[look.shape])}px;`;
        }
    }

    _undressHeader() {
        const h = this._header;
        this._header = null;
        if (!h)
            return;
        for (const b of h.buttons.values()) {
            if (b.hidden) {
                b.actor.set_width(-1);
                b.actor.opacity = 255;
                b.actor.can_focus = b.focus;
                b.actor.reactive = true;
            }
            if (b.ours)
                b.actor.child = b.child;
            b.actor.style = b.style;
        }
        h.item.child.remove_child(h.pencil);
        h.order.forEach((a, i) => h.item.child.set_child_at_index(a, i));
        const battery = h.item._powerToggle?.visible ?? false;
        h.item._laptopSpacer.visible = battery;
    }

    destroy() {
        for (const tile of [...this._tiles.keys()])
            this._undress(tile);
        this._undressHeader();
    }
}
